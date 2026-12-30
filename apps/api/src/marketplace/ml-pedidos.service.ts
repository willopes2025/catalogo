import { BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { AuditoriaService } from '../comum/auditoria.service';
import { DB, type Db } from '../comum/db.module';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { mlAnuncios, mlPedidos, notasFiscais, pessoas, produtos, vendas, type ItemPedidoMl } from '../db/schema';
import { lancarTarifaDaVenda } from '../financeiro/taxa-maquininha';
import { FiscalService, type DestinatarioNota } from '../fiscal/fiscal.service';
import { VendasService } from '../vendas/vendas.service';
import { CANAL_ML } from './marketplace.service';
import { MlAnunciosService } from './ml-anuncios.service';
import { MlClienteService } from './ml-cliente.service';

interface PedidoMl {
  id: number; status: string; date_created: string; pack_id?: number | null;
  order_items: { item: { id: string; title: string; seller_sku?: string | null; seller_custom_field?: string | null }; quantity: number; unit_price: number; sale_fee?: number | null }[];
  buyer?: { id?: number; nickname?: string; first_name?: string; last_name?: string; billing_info?: { id?: string | number } };
  seller?: { id?: number }; shipping?: { id?: number | null };
}
const cent = (v: number) => Math.round(v * 100);
const UF: Record<string, string> = { acre: 'AC', alagoas: 'AL', amapa: 'AP', amazonas: 'AM', bahia: 'BA', ceara: 'CE', 'distrito federal': 'DF', 'espirito santo': 'ES', goias: 'GO', maranhao: 'MA', 'mato grosso': 'MT', 'mato grosso do sul': 'MS', 'minas gerais': 'MG', para: 'PA', paraiba: 'PB', parana: 'PR', pernambuco: 'PE', piaui: 'PI', 'rio de janeiro': 'RJ', 'rio grande do norte': 'RN', 'rio grande do sul': 'RS', rondonia: 'RO', roraima: 'RR', 'santa catarina': 'SC', 'sao paulo': 'SP', sergipe: 'SE', tocantins: 'TO' };
export function ufDe(s: { code?: string; name?: string } | undefined) {
  const c = (s?.code ?? '').replace(/^BR-/, '').toUpperCase();
  if (Object.values(UF).includes(c)) return c;
  return UF[(s?.name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()] ?? '';
}

/** Pedidos do Mercado Livre: viram venda (baixa do estoque e financeiro), nota e etiqueta. */
@Injectable()
export class MlPedidosService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Mercado Livre · pedidos');
  private relogio: NodeJS.Timeout | null = null;
  private readonly fila = new Set<string>();
  private andando = false;
  private rotinaAndando = false;

  constructor(@Inject(DB) private readonly db: Db, private readonly ml: MlClienteService, private readonly anuncios: MlAnunciosService, private readonly vendas: VendasService, private readonly fiscal: FiscalService, private readonly config: ConfiguracoesService, private readonly auditoria: AuditoriaService) {}

  onModuleInit() {
    // Servidor reiniciou no meio de um lançamento: solta a trava (a venda, se foi gravada, é achada pelo número).
    void this.db.update(mlPedidos).set({ lancando: false }).where(eq(mlPedidos.lancando, true)).catch(() => undefined);
    const ms = Number(process.env.ML_ROTINA_MS ?? 5 * 60_000);
    if (ms > 0) this.relogio = setInterval(() => void this.rotina().catch((e) => this.log.warn((e as Error).message)), ms);
    this.relogio?.unref?.();
  }
  onModuleDestroy() { if (this.relogio) clearInterval(this.relogio); }

  /** Recebe o aviso e responde na hora; o conteúdo é sempre buscado no Mercado Livre, nunca lido do aviso. */
  receberAviso(b: { topic?: unknown; resource?: unknown; user_id?: unknown; application_id?: unknown }) {
    if (!this.ml.conectado || String(b.user_id) !== this.ml.vendedorId || String(b.application_id) !== this.ml.appId) return;
    const rec = String(b.resource ?? '');
    if (!/^\/(orders\/\d{5,20}|shipments\/\d{5,20}|items\/MLB\d{5,20})$/.test(rec) || this.fila.size > 2000) return;
    this.fila.add(rec);
    void this.andarFila();
  }

  private async andarFila() {
    if (this.andando) return;
    this.andando = true;
    try {
      while (this.fila.size) {
        const rec = this.fila.values().next().value as string;
        this.fila.delete(rec);
        try {
          const id = rec.split('/')[2];
          if (rec.startsWith('/orders/')) await this.importar(id);
          else if (rec.startsWith('/items/')) await this.anuncios.atualizarDoMl(id);
          else await this.atualizarEnvio(id);
        } catch (e) { this.log.warn(`${rec}: ${(e as Error).message}`); }
      }
    } finally { this.andando = false; }
  }

  /** A cada 5 minutos: pedidos que o aviso perdeu, notas a enviar e estoque/preço. */
  async rotina() {
    if (!this.ml.conectado || this.rotinaAndando) return;
    this.rotinaAndando = true;
    try {
      await this.buscarNovos().catch((e) => this.log.warn(`Busca de pedidos: ${(e as Error).message}`));
      await this.lancarPendentes();
      await this.cuidarDasNotas();
      await this.anuncios.sincronizar();
    } finally { this.rotinaAndando = false; }
  }

  async buscarNovos() {
    const doisDias = new Date(Date.now() - 2 * 86400_000);
    const desde = this.ml.desde && this.ml.desde > doisDias ? this.ml.desde : doisDias;
    let n = 0;
    for (let offset = 0; offset < 500; offset += 50) {
      const q = new URLSearchParams({ seller: this.ml.vendedorId!, sort: 'date_desc', limit: '50', offset: String(offset), 'order.date_last_updated.from': desde.toISOString() });
      const r = await this.ml.chamar<{ results?: PedidoMl[] }>('GET', `/orders/search?${q}`);
      for (const p of r.results ?? []) {
        try { await this.importar(String(p.id)); n++; } catch (e) { this.log.warn(`Pedido ${p.id}: ${(e as Error).message}`); }
      }
      if ((r.results ?? []).length < 50) break;
    }
    return n;
  }

  async importar(pedidoId: string) {
    const o = await this.ml.chamar<PedidoMl>('GET', `/orders/${pedidoId}`);
    if (o.seller?.id && String(o.seller.id) !== this.ml.vendedorId) return;
    if (this.ml.desde && new Date(o.date_created) < this.ml.desde) return;
    let todos = [o];
    if (o.pack_id) {
      const pack = await this.ml.chamar<{ orders?: { id: number }[] }>('GET', `/packs/${o.pack_id}`);
      const ids = [...new Set([o.id, ...(pack.orders ?? []).map((x) => x.id)])].sort((a, b) => a - b);
      todos = await Promise.all(ids.map((id) => (id === o.id ? o : this.ml.chamar<PedidoMl>('GET', `/orders/${id}`))));
    }
    // Carrinho com um pedido cancelado: vale o que ficou.
    const validos = todos.filter((x) => x.status !== 'cancelled' && x.status !== 'invalid');
    const status = !validos.length ? 'cancelado' : validos.every((x) => x.status === 'paid') ? 'pago' : 'aguardando';
    const base = validos.length ? validos : todos;
    const itens: ItemPedidoMl[] = [];
    let total = 0; let tarifa = 0;
    for (const x of base) for (const i of x.order_items) {
      const sku = i.item.seller_sku ?? i.item.seller_custom_field ?? null;
      itens.push({ itemId: i.item.id, sku, titulo: i.item.title, quantidade: i.quantity, preco: cent(i.unit_price), produtoId: await this.produtoDo(i.item.id, sku) });
      total += cent(i.unit_price) * i.quantity;
      tarifa += cent(i.sale_fee ?? 0) * i.quantity;
    }
    const chave = String(o.pack_id ?? o.id);
    const envioId = base.find((x) => x.shipping?.id)?.shipping?.id;
    const b = base[0].buyer;
    const v = { pedidosMl: todos.map((x) => String(x.id)), status, comprador: [b?.first_name, b?.last_name].filter(Boolean).join(' ') || b?.nickname || null, billingId: b?.billing_info?.id ? String(b.billing_info.id) : null, itens, total, tarifa, envioId: envioId ? String(envioId) : null, compradoEm: new Date(base[0].date_created), atualizadoEm: new Date() };
    const [ant] = await this.db.select().from(mlPedidos).where(eq(mlPedidos.chave, chave));
    const [p] = await this.db.insert(mlPedidos).values({ chave, ...v }).onConflictDoUpdate({ target: mlPedidos.chave, set: v }).returning();
    if (p.envioId) await this.atualizarEnvio(p.envioId).catch(() => undefined);
    if (p.vendaId && (status === 'cancelado' || (ant && ant.total !== total))) {
      const [venda] = await this.db.select({ numero: vendas.numero, status: vendas.status }).from(vendas).where(eq(vendas.id, p.vendaId));
      if (venda?.status === 'concluida') await this.db.update(mlPedidos).set({ erro: status === 'cancelado' ? `Cancelado no Mercado Livre: confira se a peça voltou e cancele a venda nº ${venda.numero}.` : `O valor mudou no Mercado Livre: confira a venda nº ${venda.numero}.` }).where(eq(mlPedidos.id, p.id));
    }
    if (status === 'pago' && !p.vendaId && (await this.config.ler('mercado_livre')).vendaAutomatica) await this.lancarVenda(p.id).catch(() => undefined);
  }

  private async produtoDo(itemId: string, sku: string | null) {
    const [a] = await this.db.select({ id: mlAnuncios.produtoId }).from(mlAnuncios).where(eq(mlAnuncios.itemId, itemId));
    if (a) return a.id;
    if (!sku) return null;
    const [c] = await this.db.select({ id: produtos.id }).from(produtos).where(eq(produtos.codigoBarras, sku)).limit(1);
    if (c) return c.id;
    const r = await this.db.select({ id: produtos.id }).from(produtos).where(eq(produtos.referencia, sku)).limit(2);
    return r.length === 1 ? r[0].id : null;
  }

  /** Pagos que ainda não viraram venda (sem estoque, anúncio sem peça ligada…): tenta de novo. */
  private async lancarPendentes() {
    if (!(await this.config.ler('mercado_livre')).vendaAutomatica) return;
    const l = await this.db.select({ id: mlPedidos.id }).from(mlPedidos).where(and(eq(mlPedidos.status, 'pago'), isNull(mlPedidos.vendaId), eq(mlPedidos.lancando, false))).limit(50);
    for (const p of l) await this.lancarVenda(p.id).catch(() => undefined);
  }

  async lancarVenda(id: string, usuario?: string) {
    const [p] = await this.db.update(mlPedidos).set({ lancando: true }).where(and(eq(mlPedidos.id, id), eq(mlPedidos.lancando, false), isNull(mlPedidos.vendaId), eq(mlPedidos.status, 'pago'))).returning();
    if (!p) throw new BadRequestException('Este pedido já virou venda, não está pago ou está sendo lançado agora.');
    const usuarioId = usuario ?? this.ml.usuarioId!;
    try {
      const obs = `Mercado Livre nº ${p.chave}`;
      // Lançada antes de o servidor cair: só liga de novo.
      let [venda] = await this.db.select().from(vendas).where(and(eq(vendas.tipo, 'avulsa'), eq(vendas.status, 'concluida'), sql`(${vendas.observacao} = ${obs} or ${vendas.observacao} like ${obs + ' %'})`)).limit(1);
      if (!venda) {
        const local = await this.anuncios.local();
        if (!local) throw new BadRequestException('Escolha o local de estoque do Mercado Livre.');
        const itens = [];
        // O anúncio pode ter sido ligado à peça depois que o pedido chegou.
        const comPeca = await Promise.all(p.itens.map(async (i) => ({ ...i, produtoId: i.produtoId ?? (await this.produtoDo(i.itemId, i.sku)) })));
        const solto = comPeca.find((i) => !i.produtoId);
        if (solto) throw new BadRequestException(`O anúncio ${solto.itemId} ("${solto.titulo}") não está ligado a nenhuma peça.`);
        const ps = await this.db.select({ id: produtos.id, codigo: produtos.codigoBarras }).from(produtos).where(inArray(produtos.id, comPeca.map((i) => i.produtoId!)));
        const porPeca = new Map<string, { quantidade: number; total: number }>();
        for (const i of comPeca) { const a = porPeca.get(i.produtoId!) ?? { quantidade: 0, total: 0 }; porPeca.set(i.produtoId!, { quantidade: a.quantidade + i.quantidade, total: a.total + i.preco * i.quantidade }); }
        for (const [pid, x] of porPeca) {
          // Mesma peça por preços diferentes no carrinho: o maior preço unitário com a diferença em desconto fecha o total.
          const preco = Math.ceil(x.total / x.quantidade);
          itens.push({ codigoBarras: ps.find((q) => q.id === pid)!.codigo, quantidade: x.quantidade, preco, desconto: preco * x.quantidade - x.total });
        }
        await this.db.update(mlPedidos).set({ itens: comPeca }).where(eq(mlPedidos.id, p.id));
        const dia = new Date(p.compradoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
        venda = await this.vendas.registrar({ localId: local.id, tipo: 'avulsa', dataVenda: dia, itens, pagamentos: [{ forma: 'credito', valor: p.total, maquininha: CANAL_ML }], observacao: obs }, usuarioId, true);
        // Ninguém da equipe vendeu: não conta comissão nem meta de quem conectou a conta.
        if (!usuario) await this.db.update(vendas).set({ vendedorId: null }).where(eq(vendas.id, venda.id));
      }
      await this.db.update(mlPedidos).set({ vendaId: venda.id, lancando: false, erro: null, atualizadoEm: new Date() }).where(eq(mlPedidos.id, p.id));
      await lancarTarifaDaVenda(this.db, venda.id, CANAL_ML, p.tarifa);
      await this.auditoria.registrar({ usuarioId, acao: 'ml_venda', entidade: 'venda', entidadeId: venda.id, dados: { pedido: p.chave, total: p.total, tarifa: p.tarifa } });
      void this.anuncios.sincronizar().catch(() => undefined);
      return { vendaId: venda.id, numero: venda.numero };
    } catch (e) {
      await this.db.update(mlPedidos).set({ lancando: false, erro: `Não virou venda: ${(e as Error).message}`.slice(0, 600) }).where(and(eq(mlPedidos.id, p.id), isNull(mlPedidos.vendaId)));
      throw e;
    }
  }

  async atualizarEnvio(envioId: string) {
    const [p] = await this.db.select({ id: mlPedidos.id }).from(mlPedidos).where(eq(mlPedidos.envioId, envioId)).limit(1);
    if (!p) return;
    const s = await this.ml.chamar<{ status?: string; substatus?: string | null }>('GET', `/shipments/${envioId}`);
    await this.db.update(mlPedidos).set({ envioStatus: s.status ?? null, envioSubstatus: s.substatus ?? null, atualizadoEm: new Date() }).where(eq(mlPedidos.id, p.id));
  }

  async listar(f: { situacao?: string; pagina?: number }) {
    // Cancelado lá e a venda já cancelada aqui: não precisa mais de atenção.
    await this.db.update(mlPedidos).set({ erro: null }).where(and(eq(mlPedidos.status, 'cancelado'), isNotNull(mlPedidos.erro), sql`(${mlPedidos.vendaId} is null or exists (select 1 from vendas v where v.id = ${mlPedidos.vendaId} and v.status <> 'concluida'))`));
    const w = f.situacao === 'atencao' ? isNotNull(mlPedidos.erro) : f.situacao === 'enviar' ? and(eq(mlPedidos.status, 'pago'), sql`coalesce(${mlPedidos.envioStatus}, '') not in ('shipped', 'delivered', 'cancelled', 'not_delivered')`) : undefined;
    const pg = Math.max(1, f.pagina ?? 1);
    const l = await this.db.select({ p: mlPedidos, vendaNumero: vendas.numero, vendaStatus: vendas.status }).from(mlPedidos).leftJoin(vendas, eq(vendas.id, mlPedidos.vendaId)).where(w).orderBy(desc(mlPedidos.compradoEm)).limit(51).offset((pg - 1) * 50);
    const ids = l.map((x) => x.p.vendaId).filter((x): x is string => !!x);
    const notas = ids.length ? await this.db.select({ id: notasFiscais.id, vendaId: notasFiscais.origemId, modelo: notasFiscais.modelo, numero: notasFiscais.numero, status: notasFiscais.status, mensagem: notasFiscais.mensagem }).from(notasFiscais).where(and(eq(notasFiscais.origemTipo, 'venda'), inArray(notasFiscais.origemId, ids))).orderBy(desc(notasFiscais.criadoEm)) : [];
    return { itens: l.slice(0, 50).map((x) => ({ ...x.p, vendaNumero: x.vendaNumero, vendaStatus: x.vendaStatus, nota: notas.find((n) => n.vendaId === x.p.vendaId) ?? null })), temMais: l.length > 50, pagina: pg };
  }

  private async pedido(id: string) {
    const [p] = await this.db.select().from(mlPedidos).where(eq(mlPedidos.id, id));
    if (!p) throw new NotFoundException('Pedido não encontrado.');
    return p;
  }

  /** Dados fiscais de quem comprou, no recurso atual do Mercado Livre. */
  private async destinatario(p: typeof mlPedidos.$inferSelect): Promise<DestinatarioNota> {
    if (!p.billingId) throw new BadRequestException('O Mercado Livre não mandou os dados fiscais desta compra. Emita a nota pela tela da venda.');
    const r = await this.ml.chamar<{ buyer?: { billing_info?: { name?: string; last_name?: string; identification?: { type?: string; number?: string }; taxes?: { inscriptions?: { state_registration?: string } }; address?: { street_name?: string; street_number?: string; city_name?: string; comment?: string; neighborhood?: string; state?: { code?: string; name?: string }; zip_code?: string } } } }>('GET', `/orders/billing-info/MLB/${encodeURIComponent(p.billingId)}`);
    const b = r.buyer?.billing_info; const e = b?.address;
    const documento = (b?.identification?.number ?? '').replace(/\D/g, '');
    const uf = ufDe(e?.state);
    if (!b?.name || !documento || !e?.street_name || !e.city_name || !uf || !e.zip_code) throw new BadRequestException('Os dados fiscais desta compra vieram incompletos do Mercado Livre. Emita a nota pela tela da venda.');
    const [ja] = await this.db.select({ email: pessoas.email, ie: pessoas.inscricaoEstadual }).from(pessoas).where(eq(pessoas.documento, documento)).limit(1);
    return { nome: [b.name, b.last_name].filter(Boolean).join(' '), documento, inscricaoEstadual: b.taxes?.inscriptions?.state_registration ?? ja?.ie ?? null, email: ja?.email ?? null, cep: e.zip_code, logradouro: e.street_name, numero: e.street_number ?? null, complemento: e.comment ?? null, bairro: e.neighborhood || 'Centro', cidade: e.city_name, uf };
  }

  async emitirNota(id: string, usuarioId: string) {
    const p = await this.pedido(id);
    if (!p.vendaId) throw new BadRequestException('Lance a venda antes de emitir a nota.');
    if (p.status === 'cancelado') throw new BadRequestException('Este pedido foi cancelado no Mercado Livre.');
    const nota = await this.fiscal.emitirNfeVenda(p.vendaId, usuarioId, await this.destinatario(p));
    await this.db.update(mlPedidos).set({ notaErro: null, notaTentativas: 0, notaEnviadaEm: null }).where(eq(mlPedidos.id, p.id));
    return { id: nota.id, status: nota.status, mensagem: nota.mensagem };
  }

  /** Nota emitida: espera a Sefaz autorizar e manda o XML para o Mercado Livre liberar a etiqueta. */
  private async cuidarDasNotas() {
    const l = await this.db.select({ id: mlPedidos.id }).from(mlPedidos).innerJoin(notasFiscais, and(eq(notasFiscais.origemTipo, 'venda'), eq(notasFiscais.origemId, mlPedidos.vendaId), eq(notasFiscais.modelo, 'nfe'), inArray(notasFiscais.status, ['processando', 'autorizada']))).where(and(isNull(mlPedidos.notaEnviadaEm), isNotNull(mlPedidos.envioId), eq(mlPedidos.status, 'pago'), lt(mlPedidos.notaTentativas, 5))).limit(50);
    for (const x of l) await this.enviarNota(x.id).catch(() => undefined);
  }

  async enviarNota(id: string) {
    const p = await this.pedido(id);
    if (!p.vendaId || !p.envioId) throw new BadRequestException('Este pedido ainda não tem venda ou envio pelo Mercado Livre.');
    let [n] = await this.db.select().from(notasFiscais).where(and(eq(notasFiscais.origemTipo, 'venda'), eq(notasFiscais.origemId, p.vendaId), eq(notasFiscais.modelo, 'nfe'), inArray(notasFiscais.status, ['processando', 'autorizada']))).orderBy(desc(notasFiscais.criadoEm)).limit(1);
    if (!n) throw new BadRequestException('Emita a NF-e desta venda primeiro.');
    if (n.status === 'processando') n = await this.fiscal.consultar(n.id);
    if (n.status === 'processando') throw new BadRequestException('A nota ainda está sendo autorizada. O sistema manda sozinho em alguns minutos.');
    if (n.status !== 'autorizada') throw new BadRequestException(`A nota não foi autorizada: ${n.mensagem ?? n.status}`);
    try {
      const xml = await this.fiscal.baixarXml(n.id);
      await this.ml.chamar('POST', `/shipments/${p.envioId}/invoice_data/?siteId=MLB`, xml, { 'content-type': 'application/xml' });
      await this.db.update(mlPedidos).set({ notaEnviadaEm: new Date(), notaErro: null }).where(eq(mlPedidos.id, p.id));
      await this.atualizarEnvio(p.envioId).catch(() => undefined);
      return { ok: true };
    } catch (e) {
      await this.db.update(mlPedidos).set({ notaErro: (e as Error).message.slice(0, 600), notaTentativas: sql`${mlPedidos.notaTentativas} + 1` }).where(eq(mlPedidos.id, p.id));
      throw e;
    }
  }

  async etiqueta(id: string) {
    const p = await this.pedido(id);
    if (!p.envioId) throw new BadRequestException('Este pedido não tem envio pelo Mercado Livre.');
    return this.ml.arquivo(`/shipment_labels?shipment_ids=${encodeURIComponent(p.envioId)}&response_type=pdf`);
  }
}
