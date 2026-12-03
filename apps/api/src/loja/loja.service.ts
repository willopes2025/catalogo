import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { normalizarBusca } from '../comum/busca-nome';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { categorias, crmCanais, crmFunis, lojaPedidos, lojaVistas, produtos, saldos } from '../db/schema';
import { CanaisService } from '../crm/canais.service';
import { CrmService } from '../crm/crm.service';
import { VendasService, type Forma } from '../vendas/vendas.service';
import { PedidosLinkService, reservasDaLoja, reservasLinkMatriz } from '../catalogo/pedidos.service';

export type PedidoLoja = typeof lojaPedidos.$inferSelect;
export const ORDENS = ['relevancia', 'menor_preco', 'maior_preco', 'novidades', 'nome'] as const;
const ABERTOS = ['novo', 'confirmado'];
const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const preencher = (m: string, v: Record<string, string>) => m.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => v[k] ?? '');

/** Endereço amigável da peça: "anel-solitario-zirconia--<id>". */
export function slugPeca(descricao: string, id: string) {
  const s = descricao.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
  return `${s || 'peca'}--${id}`;
}

/**
 * Loja online da Aritana: as peças liberadas no catálogo com estoque na matriz, carrinho enviado pelo WhatsApp
 * (com reserva por algumas horas) e os pedidos para a equipe confirmar e faturar.
 */
@Injectable()
export class LojaService {
  private readonly log = new Logger('Loja online');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly config: ConfiguracoesService,
    private readonly pedidosLink: PedidosLinkService,
    private readonly crm: CrmService,
    private readonly canais: CanaisService,
    private readonly vendas: VendasService,
    private readonly auditoria: AuditoriaService,
  ) {}

  cfg() {
    return this.config.ler('loja');
  }

  /** Quanto de cada peça está livre na matriz (saldo menos o que pedidos em aberto seguram). */
  private async reservas() {
    const a = await reservasDaLoja(this.db);
    for (const [k, v] of await reservasLinkMatriz(this.db)) a.set(k, (a.get(k) ?? 0) + v);
    return a;
  }

  private async local() {
    const l = await this.pedidosLink.localMatriz();
    if (!l) throw new NotFoundException('A loja está sem estoque configurado.');
    return l;
  }

  /** Categorias com peças à venda (para o menu). */
  async inicio() {
    const cfg = await this.cfg();
    const local = await this.pedidosLink.localMatriz();
    const cats = local
      ? (
          await this.db.execute<{ id: string; nome: string; n: number }>(sql`
            select c.id, c.nome, count(*)::int as n from produtos p join categorias c on c.id = p.categoria_id
            join saldos s on s.produto_id = p.id and s.local_id = ${local.id} and s.quantidade > 0
            where p.ativo and p.exibe_catalogo and p.preco > 0 group by c.id, c.nome order by c.nome`)
        ).rows
      : [];
    return { ativo: cfg.ativo, whatsapp: cfg.whatsapp, telefone: cfg.telefone, reservaHoras: cfg.reservaHoras, textoCarrinho: cfg.textoCarrinho, perguntasFrequentes: cfg.perguntasFrequentes, categorias: cats };
  }

  private campos(diasNovo: number) {
    return {
      id: produtos.id,
      referencia: produtos.referencia,
      codigo: produtos.codigoBarras,
      descricao: produtos.descricao,
      categoria: categorias.nome,
      categoriaId: produtos.categoriaId,
      cor: produtos.cor,
      tamanho: produtos.tamanho,
      preco: produtos.preco,
      fotos: produtos.fotos,
      saldo: saldos.quantidade,
      novo: sql<boolean>`${produtos.criadoEm} > now() - make_interval(days => ${diasNovo})`,
    };
  }

  private async montar(linhas: { id: string; descricao: string; saldo: number; fotos: string[] }[]) {
    const res = await this.reservas();
    return linhas
      .map(({ saldo, fotos, ...p }) => ({ ...p, foto: fotos?.[0] ?? null, slug: slugPeca(p.descricao, p.id), disponivel: Math.max(0, saldo - (res.get(p.id) ?? 0)) }))
      .filter((p) => p.disponivel > 0);
  }

  async produtos(f: { busca?: string; categoriaId?: string; ordem?: (typeof ORDENS)[number]; pagina?: number; precoMin?: number; precoMax?: number; porPagina?: number }) {
    const cfg = await this.cfg();
    const local = await this.local();
    const w: SQL[] = [eq(produtos.ativo, true), eq(produtos.exibeCatalogo, true), sql`${produtos.preco} > 0`, sql`${saldos.quantidade} > 0`];
    const b = normalizarBusca(f.busca ?? '');
    if (b) w.push(sql`(busca_norm(${produtos.descricao}) like ${'%' + b + '%'} or ${produtos.referencia} ilike ${'%' + b + '%'} or ${produtos.codigoBarras} = ${b})`);
    if (f.categoriaId) w.push(eq(produtos.categoriaId, f.categoriaId));
    if (f.precoMin) w.push(sql`${produtos.preco} >= ${f.precoMin}`);
    if (f.precoMax) w.push(sql`${produtos.preco} <= ${f.precoMax}`);
    const ordem =
      f.ordem === 'menor_preco' ? [asc(produtos.preco)] : f.ordem === 'maior_preco' ? [desc(produtos.preco)] : f.ordem === 'nome' ? [asc(produtos.descricao)] : f.ordem === 'novidades' ? [desc(produtos.criadoEm)] : [sql`coalesce((select v.visitas from loja_vistas v where v.produto_id = ${produtos.id}), 0) desc`, desc(produtos.criadoEm)];
    const porPagina = Math.min(60, f.porPagina ?? 30);
    const pagina = Math.max(1, Math.min(500, f.pagina ?? 1));
    const linhas = await this.db
      .select(this.campos(cfg.diasNovo))
      .from(produtos)
      .innerJoin(saldos, and(eq(saldos.produtoId, produtos.id), eq(saldos.localId, local.id)))
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...w))
      .orderBy(...ordem, asc(produtos.id))
      .limit(porPagina + 1)
      .offset((pagina - 1) * porPagina);
    const [{ total }] = await this.db.select({ total: sql<number>`count(*)::int` }).from(produtos).innerJoin(saldos, and(eq(saldos.produtoId, produtos.id), eq(saldos.localId, local.id))).where(and(...w));
    return { itens: await this.montar(linhas.slice(0, porPagina)), temMais: linhas.length > porPagina, total, pagina, porPagina };
  }

  /** Vitrine da página inicial: novidades e mais vistos. */
  async destaques() {
    const [novidades, maisVistos] = await Promise.all([this.produtos({ ordem: 'novidades', porPagina: 15 }), this.produtos({ ordem: 'relevancia', porPagina: 15 })]);
    return { novidades: novidades.itens, maisVistos: maisVistos.itens };
  }

  async produto(id: string) {
    const cfg = await this.cfg();
    const local = await this.local();
    const [p] = await this.db
      .select({ ...this.campos(cfg.diasNovo), descricaoCompleta: produtos.descricaoCompleta, ativo: produtos.ativo, exibe: produtos.exibeCatalogo })
      .from(produtos)
      .leftJoin(saldos, and(eq(saldos.produtoId, produtos.id), eq(saldos.localId, local.id)))
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(eq(produtos.id, id));
    if (!p || !p.ativo || !p.exibe || p.preco <= 0) throw new NotFoundException('Peça não encontrada.');
    const res = await this.reservas();
    const disponivel = Math.max(0, (p.saldo ?? 0) - (res.get(p.id) ?? 0));
    await this.db
      .insert(lojaVistas)
      .values({ produtoId: id, visitas: 1 })
      .onConflictDoUpdate({ target: lojaVistas.produtoId, set: { visitas: sql`${lojaVistas.visitas} + 1`, atualizadoEm: new Date() } })
      .catch(() => undefined);
    const relacionados = p.categoriaId ? (await this.produtos({ categoriaId: p.categoriaId, porPagina: 16 })).itens.filter((x) => x.id !== id).slice(0, 15) : [];
    return { id: p.id, referencia: p.referencia, codigo: p.codigo, descricao: p.descricao, descricaoCompleta: p.descricaoCompleta, categoria: p.categoria, categoriaId: p.categoriaId, cor: p.cor, tamanho: p.tamanho, preco: p.preco, fotos: p.fotos ?? [], novo: p.novo, disponivel, slug: slugPeca(p.descricao, p.id), relacionados };
  }

  /** Confere o carrinho com o estoque de agora (preço e quantidade que ainda dá para levar). */
  async conferirCarrinho(itens: { produtoId: string; quantidade: number }[]) {
    if (!itens.length) return [];
    const local = await this.local();
    const ids = [...new Set(itens.map((i) => i.produtoId))];
    const ps = await this.db
      .select({ id: produtos.id, referencia: produtos.referencia, descricao: produtos.descricao, preco: produtos.preco, fotos: produtos.fotos, ativo: produtos.ativo, exibe: produtos.exibeCatalogo, saldo: saldos.quantidade })
      .from(produtos)
      .leftJoin(saldos, and(eq(saldos.produtoId, produtos.id), eq(saldos.localId, local.id)))
      .where(inArray(produtos.id, ids));
    const res = await this.reservas();
    return ids.map((id) => {
      const p = ps.find((x) => x.id === id);
      const pedida = itens.filter((i) => i.produtoId === id).reduce((a, i) => a + i.quantidade, 0);
      const livre = p && p.ativo && p.exibe && p.preco > 0 ? Math.max(0, (p.saldo ?? 0) - (res.get(id) ?? 0)) : 0;
      return { produtoId: id, referencia: p?.referencia ?? '', descricao: p?.descricao ?? 'Peça indisponível', preco: p?.preco ?? 0, foto: p?.fotos?.[0] ?? null, slug: p ? slugPeca(p.descricao, p.id) : '', pedida, disponivel: livre, quantidade: Math.min(pedida, livre) };
    });
  }

  async criarPedido(d: { itens: { produtoId: string; quantidade: number }[]; nome: string; telefone: string; email?: string | null; cidade?: string | null; entrega: 'retirar' | 'entregar' | 'combinar'; endereco?: string | null; observacao?: string | null }, utm: Record<string, string>) {
    const cfg = await this.cfg();
    if (!cfg.ativo) throw new BadRequestException('A loja não está recebendo pedidos agora. Fale com a gente pelo WhatsApp.');
    if (d.entrega === 'entregar' && !d.endereco?.trim()) throw new BadRequestException({ mensagem: 'Informe o endereço para a entrega.', campos: { endereco: 'Obrigatório para entrega' } });
    const conf = await this.conferirCarrinho(d.itens);
    const faltou = conf.filter((c) => c.quantidade < c.pedida);
    if (faltou.length) throw new BadRequestException({ mensagem: `Algumas peças acabaram ou têm menos unidades agora: ${faltou.map((f) => `${f.descricao} (${f.disponivel} disponível)`).join(', ')}. Ajuste o carrinho e envie de novo.`, faltou });
    const itens = conf.map((c) => ({ produtoId: c.produtoId, referencia: c.referencia, descricao: c.descricao, preco: c.preco, quantidade: c.quantidade }));
    const total = itens.reduce((a, i) => a + i.preco * i.quantidade, 0);
    const [p] = await this.db
      .insert(lojaPedidos)
      .values({
        token: randomBytes(16).toString('base64url'),
        clienteNome: d.nome,
        clienteTelefone: d.telefone,
        clienteEmail: d.email ?? null,
        clienteCidade: d.cidade ?? null,
        entrega: d.entrega,
        endereco: d.endereco ?? null,
        observacao: d.observacao ?? null,
        itens,
        total,
        reservaAte: new Date(Date.now() + cfg.reservaHoras * 3600_000),
        origemUtm: utm,
      })
      .returning();
    void this.depoisDoPedido(p, cfg).catch((e) => this.log.warn(`Pedido ${p.numero}: ${(e as Error).message}`));
    const resumo = [`Olá! Acabei de fazer o pedido nº ${p.numero} no site:`, ...itens.map((i) => `• ${i.quantidade}x ${i.descricao} (${reais(i.preco)})`), `Total: ${reais(total)}`, `Nome: ${d.nome}`].join('\n');
    return { numero: p.numero, token: p.token, total, reservaHoras: cfg.reservaHoras, whatsapp: cfg.whatsapp ? `https://wa.me/55${cfg.whatsapp.replace(/\D/g, '').replace(/^55/, '')}?text=${encodeURIComponent(resumo)}` : null };
  }

  /** Card no CRM (funil de clientes) e mensagem de confirmação pelo WhatsApp do sistema. */
  private async depoisDoPedido(p: PedidoLoja, cfg: Awaited<ReturnType<LojaService['cfg']>>) {
    const contato = await this.crm.garantirContato({ telefone: p.clienteTelefone, nome: p.clienteNome, email: p.clienteEmail });
    const [funil] = await this.db.select({ id: crmFunis.id }).from(crmFunis).where(and(eq(crmFunis.tipo, 'clientes'), eq(crmFunis.ativo, true))).orderBy(asc(crmFunis.ordem)).limit(1);
    if (funil) {
      const lead = (await this.crm.leadAberto(contato.id, funil.id)) ?? (await this.crm.criarLead({ funilId: funil.id, contatoId: contato.id, titulo: p.clienteNome, valor: p.total, origem: { ...p.origemUtm, utm_source: p.origemUtm.utm_source ?? 'site' } }));
      await this.db.update(lojaPedidos).set({ leadId: lead.id }).where(eq(lojaPedidos.id, p.id));
      await this.crm.adicionarEtiqueta(lead.id, 'Pedido no site');
      await this.crm.evento(lead.id, 'sistema', `🛍 Pedido nº ${p.numero} no site: ${p.itens.map((i) => `${i.quantidade}× ${i.descricao}`).join(', ')} · ${reais(p.total)}. Peças reservadas até ${p.reservaAte.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`);
    }
    if (!cfg.mensagemPedido.trim()) return;
    const cs = await this.db.select({ id: crmCanais.id, tipo: crmCanais.tipo }).from(crmCanais).where(and(eq(crmCanais.ativo, true), isNull(crmCanais.excluidoEm))).orderBy(asc(crmCanais.criadoEm));
    const canal = cs.find((c) => c.tipo !== 'oficial' && c.tipo !== 'instagram');
    if (!canal) return;
    const texto = preencher(cfg.mensagemPedido, { primeiro_nome: p.clienteNome.split(' ')[0], nome: p.clienteNome, numero: String(p.numero), total: reais(p.total), horas: String(cfg.reservaHoras) });
    await this.canais.enviarParaTelefone({ canalId: canal.id, telefone: p.clienteTelefone, nome: p.clienteNome, texto }).catch(() => undefined);
  }

  async verPedido(token: string) {
    if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw new NotFoundException('Pedido não encontrado.');
    const [p] = await this.db.select().from(lojaPedidos).where(eq(lojaPedidos.token, token));
    if (!p) throw new NotFoundException('Pedido não encontrado.');
    return { numero: p.numero, status: p.status, itens: p.itens, total: p.total, reservaAte: p.reservaAte, criadoEm: p.criadoEm };
  }

  // ───── Equipe ─────

  async listar(status?: string) {
    const w = status === 'abertos' ? inArray(lojaPedidos.status, ABERTOS) : status ? eq(lojaPedidos.status, status) : undefined;
    const ps = await this.db.select().from(lojaPedidos).where(w).orderBy(desc(lojaPedidos.criadoEm)).limit(300);
    const agora = Date.now();
    return ps.map((p) => ({ ...p, reservaVencida: p.status === 'novo' && p.reservaAte.getTime() < agora }));
  }

  private async obter(id: string) {
    const [p] = await this.db.select().from(lojaPedidos).where(eq(lojaPedidos.id, id));
    if (!p) throw new NotFoundException('Pedido não encontrado.');
    return p;
  }

  async confirmar(id: string, usuarioId: string) {
    const [p] = await this.db.update(lojaPedidos).set({ status: 'confirmado', confirmadoEm: new Date(), atualizadoEm: new Date() }).where(and(eq(lojaPedidos.id, id), eq(lojaPedidos.status, 'novo'))).returning();
    if (!p) throw new BadRequestException('Este pedido já foi confirmado ou encerrado.');
    if (p.leadId) await this.crm.evento(p.leadId, 'sistema', `Pedido nº ${p.numero} do site confirmado: peças seguradas até faturar.`, usuarioId);
    await this.auditoria.registrar({ usuarioId, acao: 'confirmar', entidade: 'pedido_loja', entidadeId: id });
    return p;
  }

  async faturar(id: string, pagamentos: { forma: Forma; valor: number; parcelas?: number }[], usuarioId: string) {
    const p = await this.obter(id);
    if (!ABERTOS.includes(p.status)) throw new BadRequestException('Este pedido já foi encerrado.');
    const local = await this.local();
    const ps = await this.db.select({ id: produtos.id, codigoBarras: produtos.codigoBarras, preco: produtos.preco }).from(produtos).where(inArray(produtos.id, p.itens.map((i) => i.produtoId)));
    const porId = new Map(ps.map((x) => [x.id, x]));
    const itens = p.itens.map((i) => {
      const x = porId.get(i.produtoId);
      if (!x?.codigoBarras) throw new BadRequestException(`"${i.descricao}" está sem código de barras.`);
      // Vale o preço do pedido: se a etiqueta subiu depois, a diferença vira desconto.
      return { codigoBarras: x.codigoBarras, quantidade: i.quantidade, desconto: Math.max(0, (x.preco - i.preco) * i.quantidade) };
    });
    const [trava] = await this.db.update(lojaPedidos).set({ status: 'faturado', atualizadoEm: new Date() }).where(and(eq(lojaPedidos.id, id), inArray(lojaPedidos.status, ABERTOS))).returning({ id: lojaPedidos.id });
    if (!trava) throw new BadRequestException('Este pedido já foi faturado ou cancelado.');
    let venda: Awaited<ReturnType<VendasService['registrar']>>;
    try {
      venda = await this.vendas.registrar({ localId: local.id, tipo: 'avulsa', itens, pagamentos, observacao: `Pedido nº ${p.numero} do site` }, usuarioId, true);
    } catch (e) {
      await this.db.update(lojaPedidos).set({ status: p.status, atualizadoEm: new Date() }).where(eq(lojaPedidos.id, id));
      throw e;
    }
    const [n] = await this.db.update(lojaPedidos).set({ vendaId: venda.id, faturadoEm: new Date(), confirmadoEm: p.confirmadoEm ?? new Date(), atualizadoEm: new Date() }).where(eq(lojaPedidos.id, id)).returning();
    if (n.leadId) await this.crm.evento(n.leadId, 'sistema', `Pedido nº ${n.numero} do site faturado (venda nº ${venda.numero}).`, usuarioId);
    await this.auditoria.registrar({ usuarioId, acao: 'faturar', entidade: 'pedido_loja', entidadeId: id, dados: { vendaId: venda.id } });
    return { ...n, venda: { id: venda.id, numero: venda.numero } };
  }

  async cancelar(id: string, motivo: string | null, usuarioId: string) {
    const [n] = await this.db.update(lojaPedidos).set({ status: 'cancelado', motivoCancelamento: motivo, atualizadoEm: new Date() }).where(and(eq(lojaPedidos.id, id), inArray(lojaPedidos.status, ABERTOS))).returning();
    if (!n) throw new BadRequestException('Este pedido já foi encerrado.');
    if (n.leadId) await this.crm.evento(n.leadId, 'sistema', `Pedido nº ${n.numero} do site cancelado${motivo ? `: ${motivo}` : ''}.`, usuarioId);
    await this.auditoria.registrar({ usuarioId, acao: 'cancelar', entidade: 'pedido_loja', entidadeId: id, dados: { motivo } });
    return n;
  }

  // ───── Gestão do catálogo ─────

  async pecasCatalogo(f: { busca?: string; categoriaId?: string; situacao?: 'liberadas' | 'fora' | 'todas'; estoque?: 'com' | 'sem' | 'todos'; pagina?: number }) {
    const local = await this.pedidosLink.localMatriz();
    const saldoSql = local ? sql<number>`coalesce((select s.quantidade from saldos s where s.produto_id = ${produtos.id} and s.local_id = ${local.id}), 0)::int` : sql<number>`0`;
    const w: SQL[] = [eq(produtos.ativo, true)];
    const b = normalizarBusca(f.busca ?? '');
    if (b) w.push(sql`(busca_norm(${produtos.descricao}) like ${'%' + b + '%'} or ${produtos.referencia} ilike ${'%' + b + '%'} or ${produtos.codigoBarras} = ${b})`);
    if (f.categoriaId === 'sem') w.push(sql`${produtos.categoriaId} is null`);
    else if (f.categoriaId) w.push(eq(produtos.categoriaId, f.categoriaId));
    if (f.situacao === 'liberadas') w.push(eq(produtos.exibeCatalogo, true));
    if (f.situacao === 'fora') w.push(eq(produtos.exibeCatalogo, false));
    if (f.estoque === 'com') w.push(sql`${saldoSql} > 0`);
    if (f.estoque === 'sem') w.push(sql`${saldoSql} <= 0`);
    const porPagina = 60;
    const pagina = Math.max(1, f.pagina ?? 1);
    const itens = await this.db
      .select({ id: produtos.id, codigo: produtos.codigoBarras, referencia: produtos.referencia, descricao: produtos.descricao, categoria: categorias.nome, preco: produtos.preco, foto: sql<string | null>`${produtos.fotos}->>0`, exibeCatalogo: produtos.exibeCatalogo, alteradoEm: produtos.catalogoAlteradoEm, alteradoPor: sql<string | null>`(select u.nome from usuarios u where u.id = ${produtos.catalogoAlteradoPor})`, saldo: saldoSql, criadoEm: produtos.criadoEm })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...w))
      .orderBy(desc(produtos.criadoEm), asc(produtos.id))
      .limit(porPagina)
      .offset((pagina - 1) * porPagina);
    const [{ total, liberadas }] = await this.db.select({ total: sql<number>`count(*)::int`, liberadas: sql<number>`count(*) filter (where ${produtos.exibeCatalogo})::int` }).from(produtos).where(and(...w));
    return { itens, total, liberadas, pagina, porPagina, local: local?.nome ?? null };
  }

  /** Libera ou tira peças do catálogo: as escolhidas ou todas as do filtro. */
  async liberar(d: { ids?: string[]; filtro?: { busca?: string; categoriaId?: string; situacao?: 'liberadas' | 'fora' | 'todas'; estoque?: 'com' | 'sem' | 'todos' }; liberar: boolean }, usuarioId: string) {
    let ids = d.ids ?? [];
    if (!ids.length && d.filtro) {
      const todos: string[] = [];
      for (let pg = 1; pg < 400; pg++) {
        const r = await this.pecasCatalogo({ ...d.filtro, pagina: pg });
        todos.push(...r.itens.map((i) => i.id));
        if (r.itens.length < r.porPagina) break;
      }
      ids = todos;
    }
    if (!ids.length) throw new BadRequestException('Escolha as peças.');
    const r = await this.db.update(produtos).set({ exibeCatalogo: d.liberar, catalogoAlteradoEm: new Date(), catalogoAlteradoPor: usuarioId, atualizadoEm: new Date() }).where(and(inArray(produtos.id, ids), eq(produtos.exibeCatalogo, !d.liberar))).returning({ id: produtos.id });
    await this.auditoria.registrar({ usuarioId, acao: d.liberar ? 'liberar_catalogo' : 'tirar_catalogo', entidade: 'produto', entidadeId: null, dados: { quantidade: r.length, ids: r.map((x) => x.id).slice(0, 500) } });
    return { alteradas: r.length };
  }
}
