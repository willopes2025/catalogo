import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { aplicarPercentual, somarDias } from '@aritana/regras';
import { DB, type Db } from '../comum/db.module';
import type { Tx } from '../db/client';
import { AuditoriaService } from '../comum/auditoria.service';
import { EstoqueService } from '../estoque/estoque.service';
import { caixaMovimentos, caixas, configuracoes, contas, creditos, maquininhas, freelancers, usuarios, locaisEstoque, movimentos, notasFiscais, pessoas, produtos, saldos, titulos, vendaItens, vendaPagamentos, vendas } from '../db/schema';
import { hoje } from '../maletas/maletas.service';
import { PlanoContasService } from '../financeiro/plano.service';
import { acharMaquininha, cancelarTaxasDosRecebiveis, lancarTaxaPrevista, prazoDa, taxaDa } from '../financeiro/taxa-maquininha';

export const FORMAS = ['dinheiro', 'pix', 'debito', 'credito', 'credito_loja', 'boleto'] as const;
export type Forma = (typeof FORMAS)[number];
export const NOME_FORMA: Record<Forma, string> = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Cartão de débito', credito: 'Cartão de crédito', credito_loja: 'Crédito da cliente', boleto: 'Boleto / crediário' };

export interface RegrasVenda {
  /** Desconto máximo sem autorização (pontos-base). Quem pode editar configurações passa do limite. */
  descontoMaximoPb: number;
  /** Prazo para troca ou devolução em dias. */
  prazoTrocaDias: number;
  /** Dias até o dinheiro do cartão cair, para previsão no financeiro. */
  prazoDebitoDias: number;
  prazoCreditoDias: number;
  /** Maquininhas usadas nas vendas (cartão e QR do Pix). */
  maquininhas: string[];
}
export const REGRAS_VENDA_PADRAO: RegrasVenda = { descontoMaximoPb: 1000, prazoTrocaDias: 30, prazoDebitoDias: 1, prazoCreditoDias: 30, maquininhas: ['PagBank', 'Stone', 'InfinitePay'] };

export interface DadosVenda {
  localId: string;
  caixaId?: string | null;
  /** Venda de outro dia lançada agora (AAAA-MM-DD). */
  dataVenda?: string;
  tipo: 'balcao' | 'avulsa' | 'revenda';
  clienteId?: string | null;
  /** Freelancer que fez a venda. */
  freelancerId?: string | null;
  /** Vendedor(a) da equipe (padrão: quem lança). */
  vendedorId?: string | null;
  /** `preco`: preço unitário vendido fora daqui (marketplace), no lugar do preço de etiqueta. */
  itens: { codigoBarras: string; quantidade: number; desconto?: number; preco?: number }[];
  descontoTotal?: number;
  /** Frete cobrado da cliente (pedido enviado); quem retira na loja fica sem frete. */
  frete?: number;
  /** Acréscimo no fechamento (ex.: arredondar o total). */
  acrescimo?: number;
  pagamentos: { forma: Forma; valor: number; parcelas?: number; maquininha?: string | null; autorizacao?: string | null; contaId?: string | null; bandeira?: string | null }[];
  observacao?: string | null;
  semEstoque?: boolean;
}

/** Dia (AAAA-MM-DD) no horário de Brasília. */
const diaBrasilia = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

@Injectable()
export class VendasService {
  constructor(@Inject(DB) private readonly db: Db, private readonly estoque: EstoqueService, private readonly auditoria: AuditoriaService, private readonly plano: PlanoContasService) {}

  async regras(tx?: Tx | Db): Promise<RegrasVenda> {
    const db = tx ?? this.db;
    const [c] = await db.select().from(configuracoes).where(eq(configuracoes.chave, 'regras_venda'));
    // As maquininhas vêm do cadastro delas (Configurações › Maquininhas), não mais da lista separada por vírgula.
    const maqs = await db.select({ nome: maquininhas.nome }).from(maquininhas).where(eq(maquininhas.ativo, true)).orderBy(asc(maquininhas.nome));
    return { ...REGRAS_VENDA_PADRAO, ...((c?.valor as Partial<RegrasVenda>) ?? {}), maquininhas: maqs.map((m) => m.nome) };
  }

  // ───────── Caixa ─────────

  async caixaAberto(localId: string, tx?: Tx | Db) {
    const [c] = await (tx ?? this.db).select().from(caixas).where(and(eq(caixas.localId, localId), eq(caixas.status, 'aberto'), isNull(caixas.dataRetroativa)));
    return c ?? null;
  }

  /** Caixas de dias que já passaram, abertos para lançar as vendas daquele dia. */
  caixasRetroativos(localId: string) {
    return this.db.select().from(caixas).where(and(eq(caixas.localId, localId), eq(caixas.status, 'aberto'), isNotNull(caixas.dataRetroativa))).orderBy(caixas.dataRetroativa);
  }

  async abrirCaixa(localId: string, valorAbertura: number, usuarioId: string, data?: string) {
    return this.db.transaction(async (tx) => {
      const [local] = await tx.select().from(locaisEstoque).where(eq(locaisEstoque.id, localId));
      if (!local || !['loja', 'evento'].includes(local.tipo)) throw new BadRequestException('O caixa só abre em loja ou evento.');
      const retro = data && data < hoje() ? data : null;
      if (data && data > hoje()) throw new BadRequestException('O caixa não pode ser de um dia no futuro.');
      if (retro && retro < somarDias(hoje(), -90)) throw new BadRequestException('Dá para abrir caixa de até 90 dias atrás.');
      if (retro) {
        const [ja] = await tx.select({ id: caixas.id }).from(caixas).where(and(eq(caixas.localId, localId), eq(caixas.status, 'aberto'), eq(caixas.dataRetroativa, retro)));
        if (ja) throw new BadRequestException(`Já existe um caixa de ${retro.split('-').reverse().join('/')} aberto neste ponto de venda.`);
        // O caixa normal daquele dia ainda está aberto (feira que passou da meia-noite): um segundo dividiria a conferência.
        const normal = await this.caixaAberto(localId, tx);
        if (normal && diaBrasilia(normal.abertoEm) === retro) throw new BadRequestException(`O caixa de ${retro.split('-').reverse().join('/')} ainda está aberto. Lance as vendas nele, com a data da venda desse dia, e feche no final.`);
      } else if (await this.caixaAberto(localId, tx)) throw new BadRequestException('Já existe um caixa aberto neste ponto de venda.');
      const [c] = await tx.insert(caixas).values({ empresaId: local.empresaId, localId, valorAbertura, abertoPor: usuarioId, ...(retro ? { dataRetroativa: retro, abertoEm: new Date(`${retro}T08:00:00-03:00`) } : {}) }).returning();
      if (valorAbertura > 0) await tx.insert(caixaMovimentos).values({ caixaId: c.id, tipo: 'abertura', forma: 'dinheiro', valor: valorAbertura, descricao: 'Troco inicial', usuarioId });
      await this.auditoria.registrar({ usuarioId, acao: 'abrir_caixa', entidade: 'caixa', entidadeId: c.id, dados: { valorAbertura, dataRetroativa: retro } }, tx);
      return c;
    });
  }

  /**
   * Dois caixas abertos do mesmo dia (o normal, que ficou aberto, e um retroativo): passa tudo do retroativo para o normal.
   * As vendas, o estoque e o financeiro não mudam; só o caixa em que são conferidas.
   */
  async juntarCaixas(retroId: string, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [r] = await tx.select().from(caixas).where(eq(caixas.id, retroId)).for('update');
      if (!r || r.status !== 'aberto' || !r.dataRetroativa) throw new BadRequestException('Escolha um caixa de outro dia que esteja aberto.');
      const n = await this.caixaAberto(r.localId, tx);
      if (!n || diaBrasilia(n.abertoEm) !== r.dataRetroativa) throw new BadRequestException('Não há outro caixa aberto desse mesmo dia para juntar.');
      await tx.select({ id: caixas.id }).from(caixas).where(eq(caixas.id, n.id)).for('update');
      const movs = await tx.update(caixaMovimentos).set({ caixaId: n.id }).where(eq(caixaMovimentos.caixaId, r.id)).returning({ id: caixaMovimentos.id });
      const vs = await tx.update(vendas).set({ caixaId: n.id }).where(eq(vendas.caixaId, r.id)).returning({ id: vendas.id });
      await tx.update(caixas).set({ status: 'fechado', fechadoEm: new Date(), fechadoPor: usuarioId, contado: {}, esperado: {}, diferenca: 0, observacao: 'Juntado ao caixa do mesmo dia que ainda estava aberto.' }).where(eq(caixas.id, r.id));
      await this.auditoria.registrar({ usuarioId, acao: 'juntar_caixas', entidade: 'caixa', entidadeId: n.id, dados: { de: r.id, vendas: vs.length, movimentos: movs.length, trocoDoOutro: r.valorAbertura } }, tx);
      return { caixaId: n.id, vendas: vs.length, trocoDobrado: r.valorAbertura > 0 && n.valorAbertura > 0 ? r.valorAbertura : 0 };
    });
  }

  async movimentarCaixa(caixaId: string, tipo: 'sangria' | 'reforco', valor: number, descricao: string, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [c] = await tx.select().from(caixas).where(eq(caixas.id, caixaId)).for('update');
      if (!c || c.status !== 'aberto') throw new BadRequestException('Caixa não está aberto.');
      if (tipo === 'sangria') {
        const resumo = await this.resumoCaixa(caixaId, tx);
        if (valor > (resumo.porForma.dinheiro ?? 0)) throw new BadRequestException('A sangria é maior que o dinheiro no caixa.');
      }
      await tx.insert(caixaMovimentos).values({ caixaId, tipo, forma: 'dinheiro', valor: tipo === 'sangria' ? -valor : valor, descricao, usuarioId });
      await this.auditoria.registrar({ usuarioId, acao: tipo, entidade: 'caixa', entidadeId: caixaId, dados: { valor, descricao } }, tx);
      return { ok: true };
    });
  }

  async resumoCaixa(caixaId: string, tx?: Tx | Db) {
    const db = tx ?? this.db;
    const movs = await db.select().from(caixaMovimentos).where(eq(caixaMovimentos.caixaId, caixaId)).orderBy(caixaMovimentos.criadoEm);
    const porForma: Record<string, number> = {};
    for (const m of movs) porForma[m.forma] = (porForma[m.forma] ?? 0) + m.valor;
    const [v] = await db
      .select({ qtd: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${vendas.total}),0)::int` })
      .from(vendas)
      .where(and(eq(vendas.caixaId, caixaId), eq(vendas.status, 'concluida')));
    return { porForma, movimentos: movs, vendas: v.qtd, totalVendas: v.total };
  }

  /** Fecha o caixa comparando o contado com o esperado, forma por forma. */
  async fecharCaixa(caixaId: string, contado: Record<string, number>, observacao: string | null, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [c] = await tx.select().from(caixas).where(eq(caixas.id, caixaId)).for('update');
      if (!c || c.status !== 'aberto') throw new BadRequestException('Caixa não está aberto.');
      const { porForma } = await this.resumoCaixa(caixaId, tx);
      const formas = new Set([...Object.keys(porForma), ...Object.keys(contado)]);
      let diferenca = 0;
      for (const f of formas) diferenca += (contado[f] ?? 0) - (porForma[f] ?? 0);
      const [r] = await tx
        .update(caixas)
        .set({ status: 'fechado', fechadoEm: new Date(), fechadoPor: usuarioId, contado, esperado: porForma, diferenca, observacao })
        .where(eq(caixas.id, caixaId))
        .returning();
      await this.auditoria.registrar({ usuarioId, acao: 'fechar_caixa', entidade: 'caixa', entidadeId: caixaId, dados: { diferenca } }, tx);
      return r;
    });
  }

  // ───────── Venda ─────────

  private aoVenderFns: ((venda: { id: string; clienteId: string | null; total: number; numero: number }) => Promise<void>)[] = [];
  /** O CRM ouve as vendas para mover a cliente no funil de clientes. */
  aoVender(fn: (venda: { id: string; clienteId: string | null; total: number; numero: number }) => Promise<void>) {
    this.aoVenderFns.push(fn);
  }

  async registrar(d: DadosVenda, usuarioId: string, podePassarDesconto: boolean) {
    const venda = await this.registrarNaTransacao(d, usuarioId, podePassarDesconto);
    for (const fn of this.aoVenderFns) void fn(venda).catch(() => undefined);
    return venda;
  }

  private async registrarNaTransacao(d: DadosVenda, usuarioId: string, podePassarDesconto: boolean) {
    return this.db.transaction(async (tx) => {
      const regras = await this.regras(tx);
      const [local] = await tx.select().from(locaisEstoque).where(eq(locaisEstoque.id, d.localId));
      if (!local || local.tipo === 'maleta') throw new BadRequestException('Local de venda inválido.');
      // Venda de outro dia lançada agora: vale a data dela no financeiro e nos relatórios, e não entra no caixa de hoje.
      // Caixa retroativo escolhido: a venda entra nele, com a data daquele dia.
      let caixaRetro: typeof caixas.$inferSelect | null = null;
      if (d.caixaId) {
        [caixaRetro] = await tx.select().from(caixas).where(eq(caixas.id, d.caixaId));
        if (!caixaRetro || caixaRetro.localId !== d.localId || caixaRetro.status !== 'aberto') throw new BadRequestException('Este caixa não está aberto neste ponto de venda.');
        if (!caixaRetro.dataRetroativa) caixaRetro = null;
      }
      const dataPedida = caixaRetro?.dataRetroativa ?? d.dataVenda;
      const dataVenda = dataPedida && dataPedida < hoje() ? dataPedida : null;
      if (dataPedida && dataPedida > hoje()) throw new BadRequestException('A data da venda não pode ser no futuro.');
      if (dataVenda && !caixaRetro && dataVenda < somarDias(hoje(), -90)) throw new BadRequestException('Dá para lançar venda de até 90 dias atrás.');
      let caixaId: string | null = caixaRetro?.id ?? null;
      if (d.tipo === 'balcao' && !dataVenda) {
        const c = await this.caixaAberto(d.localId, tx);
        if (!c) throw new BadRequestException('Abra o caixa antes de vender.');
        caixaId = c.id;
      } else if (d.tipo === 'balcao' && dataVenda && !caixaId) {
        // Data de outro dia, sem escolher caixa: entra no caixa daquele dia que ainda estiver aberto
        // (o retroativo do dia, ou o caixa aberto antes dessa data e ainda não fechado).
        caixaId = (await this.caixaDoDia(tx, d.localId, dataVenda))?.id ?? null;
      }
      let cliente: typeof pessoas.$inferSelect | null = null;
      if (d.clienteId) {
        [cliente] = await tx.select().from(pessoas).where(eq(pessoas.id, d.clienteId));
        if (!cliente) throw new NotFoundException('Cliente não encontrado.');
      }
      if (d.tipo === 'revenda' && cliente?.tipo !== 'representante') throw new BadRequestException('Venda de revenda precisa de uma representante como compradora.');

      // Itens: junta leituras repetidas e calcula preço (revenda usa o preço de atacado).
      const codigos = [...new Set(d.itens.map((i) => i.codigoBarras))];
      const ps = await tx.select().from(produtos).where(inArray(produtos.codigoBarras, codigos));
      const mapa = new Map(ps.map((p) => [p.codigoBarras, p]));
      const faltando = codigos.filter((c) => !mapa.has(c));
      if (faltando.length) throw new NotFoundException(`Código(s) não cadastrado(s): ${faltando.join(', ')}`);
      const agrupado = new Map<string, { quantidade: number; desconto: number }>();
      for (const i of d.itens) {
        const a = agrupado.get(i.codigoBarras) ?? { quantidade: 0, desconto: 0 };
        agrupado.set(i.codigoBarras, { quantidade: a.quantidade + i.quantidade, desconto: a.desconto + (i.desconto ?? 0) });
      }
      const precoFora = new Map(d.itens.filter((i) => i.preco !== undefined).map((i) => [i.codigoBarras, i.preco!]));
      const linhas = [...agrupado].map(([codigo, x]) => {
        const p = mapa.get(codigo)!;
        const preco = precoFora.get(codigo) ?? (d.tipo === 'revenda' ? p.precoAtacado ?? p.preco : p.preco);
        const bruto = preco * x.quantidade;
        if (x.desconto > bruto) throw new BadRequestException(`Desconto maior que o valor de ${p.descricao}.`);
        return { produto: p, quantidade: x.quantidade, preco, desconto: x.desconto, total: bruto - x.desconto };
      });
      const subtotal = linhas.reduce((a, l) => a + l.preco * l.quantidade, 0);
      const descontoItens = linhas.reduce((a, l) => a + l.desconto, 0);
      const descontoTotal = d.descontoTotal ?? 0;
      const desconto = descontoItens + descontoTotal;
      const frete = Math.max(0, d.frete ?? 0);
      if (subtotal - desconto < 0) throw new BadRequestException('Desconto maior que o total da venda.');
      const acrescimo = Math.max(0, d.acrescimo ?? 0);
      const total = subtotal - desconto + frete + acrescimo;
      if (d.tipo !== 'revenda' && desconto > aplicarPercentual(subtotal, regras.descontoMaximoPb) && !podePassarDesconto) {
        throw new ForbiddenException(`Desconto acima do limite de ${regras.descontoMaximoPb / 100}%. Peça autorização da gerência.`);
      }

      // Pagamentos
      const pago = d.pagamentos.reduce((a, p) => a + p.valor, 0);
      const dinheiro = d.pagamentos.filter((p) => p.forma === 'dinheiro').reduce((a, p) => a + p.valor, 0);
      if (pago < total) throw new BadRequestException(`Falta receber ${((total - pago) / 100).toFixed(2).replace('.', ',')}.`);
      const troco = pago - total;
      if (troco > dinheiro) throw new BadRequestException('Só há troco para pagamento em dinheiro.');
      const creditoLoja = d.pagamentos.filter((p) => p.forma === 'credito_loja').reduce((a, p) => a + p.valor, 0);
      if (creditoLoja > 0) {
        if (!cliente) throw new BadRequestException('Para usar crédito, identifique a cliente.');
        const [s] = await tx.select({ saldo: sql<number>`coalesce(sum(${creditos.valor}),0)::int` }).from(creditos).where(eq(creditos.pessoaId, cliente.id));
        if (creditoLoja > s.saldo) throw new BadRequestException(`A cliente tem só ${(s.saldo / 100).toFixed(2).replace('.', ',')} de crédito.`);
      }
      if (d.pagamentos.some((p) => p.forma === 'boleto') && !cliente) throw new BadRequestException('Para vender no boleto ou crediário, identifique a cliente.');

      const [venda] = await tx
        .insert(vendas)
        .values({ empresaId: local.empresaId, localId: local.id, caixaId, tipo: d.tipo, clienteId: cliente?.id ?? null, vendedorId: d.freelancerId ? null : await vendedorValido(tx, d.vendedorId, usuarioId), cadastradoPor: usuarioId, freelancerId: await freelancerValido(tx, d.freelancerId), subtotal, desconto, frete, acrescimo, total, troco, observacao: [d.observacao, dataVenda ? `Venda de ${dataVenda.split('-').reverse().join('/')} lançada em ${hoje().split('-').reverse().join('/')}.` : null].filter(Boolean).join(' ') || null, ...(dataVenda ? { criadoEm: new Date(`${dataVenda}T12:00:00-03:00`) } : {}) })
        .returning();

      for (const l of linhas) {
        await tx.insert(vendaItens).values({ vendaId: venda.id, produtoId: l.produto.id, quantidade: l.quantidade, preco: l.preco, custo: l.produto.custo, desconto: l.desconto, total: l.total });
        await this.estoque.mover(tx, { produtoId: l.produto.id, origemId: local.id, quantidade: l.quantidade, tipo: 'venda', motivo: `Venda nº ${venda.numero}${d.semEstoque ? ' · vendida sem estoque (acertar no inventário)' : ''}`, referenciaTipo: 'venda', referenciaId: venda.id, usuarioId, permitirNegativo: !!d.semEstoque });
      }

      await this.registrarPagamentos(tx, { venda, empresaId: local.empresaId, caixaId, clienteId: cliente?.id ?? null, tipo: d.tipo, pagamentos: d.pagamentos, troco, dia: dataVenda ?? hoje(), regras, usuarioId });
      await this.auditoria.registrar({ usuarioId, acao: 'venda', entidade: 'venda', entidadeId: venda.id, dados: { total, desconto, frete, acrescimo, itens: linhas.length, dataVenda } }, tx);
      return venda;
    });
  }

  /** Grava os pagamentos da venda: caixa (se houver), crédito da cliente e títulos no financeiro. */
  private async registrarPagamentos(
    tx: Tx,
    o: { venda: { id: string; numero: number }; empresaId: string; caixaId: string | null; clienteId: string | null; tipo: string; pagamentos: { forma: Forma; valor: number; parcelas?: number; maquininha?: string | null; autorizacao?: string | null; contaId?: string | null; bandeira?: string | null }[]; troco: number; dia: string; regras: Awaited<ReturnType<VendasService['regras']>>; usuarioId: string },
  ) {
    for (const p of o.pagamentos) {
      const liquido = p.forma === 'dinheiro' ? p.valor - Math.min(o.troco, p.valor) : p.valor;
      // Maquininha cadastrada: prazos de recebimento e taxa prevista dela (cartão e Pix por QR).
      const maq = p.forma === 'debito' || p.forma === 'credito' || p.forma === 'pix' ? await acharMaquininha(tx, p.maquininha) : null;
      const contaPix = p.forma === 'pix' ? (!p.contaId && maq?.contaId ? maq.contaId : await contaDoPix(tx, o.empresaId, p.contaId, p.maquininha)) : null;
      await tx.insert(vendaPagamentos).values({ vendaId: o.venda.id, forma: p.forma, valor: liquido, parcelas: p.parcelas ?? 1, maquininha: p.maquininha ?? null, autorizacao: p.autorizacao ?? null, contaId: contaPix, bandeira: p.forma === 'debito' || p.forma === 'credito' ? p.bandeira || null : null });
      if (o.caixaId) await tx.insert(caixaMovimentos).values({ caixaId: o.caixaId, tipo: 'venda', forma: p.forma, valor: liquido, descricao: `Venda nº ${o.venda.numero}`, vendaId: o.venda.id, usuarioId: o.usuarioId });
      if (p.forma === 'credito_loja') {
        await tx.insert(creditos).values({ pessoaId: o.clienteId!, valor: -liquido, descricao: `Usado na venda nº ${o.venda.numero}`, origemTipo: 'venda', origemId: o.venda.id, usuarioId: o.usuarioId });
        continue;
      }
      // Títulos: dinheiro e Pix entram pagos (na conta configurada para cada um); cartão vira previsão de recebimento da maquininha; boleto fica com a cliente.
      const contaRecebe = p.forma === 'pix' ? contaPix ?? (await contaDaVenda(tx, o.empresaId, 'pix')) : p.forma === 'dinheiro' ? await contaDaVenda(tx, o.empresaId, 'dinheiro') : null;
      const n = p.forma === 'boleto' || p.forma === 'credito' ? Math.max(1, p.parcelas ?? 1) : 1;
      const base = Math.floor(liquido / n);
      for (let i = 0; i < n; i++) {
        const valor = base + (i === 0 ? liquido - base * n : 0);
        const prazoMaq = prazoDa(maq, p.forma, i);
        const venc =
          prazoMaq !== null ? somarDias(o.dia, prazoMaq)
          : p.forma === 'debito' ? somarDias(o.dia, o.regras.prazoDebitoDias) : p.forma === 'credito' ? somarDias(o.dia, o.regras.prazoCreditoDias * (i + 1)) : p.forma === 'boleto' ? somarDias(o.dia, 30 * (i + 1)) : o.dia;
        const pago = p.forma === 'dinheiro' || p.forma === 'pix';
        const [rec] = await tx.insert(titulos).values({
          empresaId: o.empresaId,
          tipo: 'receber',
          // Cartão: quem paga é a operadora da maquininha, não a cliente.
          pessoaId: p.forma === 'debito' || p.forma === 'credito' ? null : o.clienteId,
          descricao: `Venda nº ${o.venda.numero} · ${NOME_FORMA[p.forma]}${n > 1 ? ` (${i + 1}/${n})` : ''}${p.maquininha ? ` · ${p.maquininha}` : ''}${p.bandeira && (p.forma === 'debito' || p.forma === 'credito') ? ` · ${p.bandeira}` : ''}`,
          categoria: o.tipo === 'revenda' ? 'Revenda' : 'Venda loja',
          ...(await this.plano.daChave('recebimentos')),
          valor,
          vencimento: venc,
          parcela: i + 1,
          totalParcelas: n,
          formaPagamento: p.forma,
          status: pago ? 'pago' : 'aberto',
          pagoEm: pago ? o.dia : null,
          valorPago: pago ? valor : null,
          contaId: pago ? contaRecebe : null,
          origemTipo: 'venda',
          origemId: o.venda.id,
        }).returning();
        const taxaPb = taxaDa(maq, p.forma, n);
        if (maq && taxaPb > 0) await lancarTaxaPrevista(tx, rec, maq, taxaPb);
      }
    }
  }

  /**
   * Corrige como uma forma de pagamento foi recebida (maquininha, bandeira, conta do Pix) numa venda já lançada,
   * para a conciliação bater. Não muda valores nem a forma: isso continua sendo cancelar e lançar de novo.
   */
  async corrigirPagamento(vendaId: string, pagamentoId: string, d: { maquininha?: string | null; bandeira?: string | null; contaId?: string | null }, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, vendaId));
      if (!v) throw new NotFoundException('Venda não encontrada.');
      if (v.status === 'cancelada') throw new BadRequestException('Venda cancelada não muda.');
      const pags = await tx.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, vendaId));
      const p = pags.find((x) => x.id === pagamentoId);
      if (!p) throw new NotFoundException('Pagamento não encontrado nesta venda.');
      const cartao = p.forma === 'debito' || p.forma === 'credito';
      if (!cartao && p.forma !== 'pix') throw new BadRequestException('Só pagamentos em cartão ou Pix têm maquininha, bandeira ou conta para corrigir.');
      const [local] = await tx.select({ empresaId: locaisEstoque.empresaId }).from(locaisEstoque).where(eq(locaisEstoque.id, v.localId));
      let maquininha = d.maquininha !== undefined ? d.maquininha?.trim() || null : p.maquininha;
      // Trocar para outra maquininha: tem que estar no cadastro (Configurações › Maquininhas); fica com o nome de lá.
      if (maquininha && maquininha.toLowerCase() !== (p.maquininha ?? '').toLowerCase()) {
        const m = await acharMaquininha(tx, maquininha);
        if (!m) {
          const ativas = await tx.select({ nome: maquininhas.nome }).from(maquininhas).where(eq(maquininhas.ativo, true)).orderBy(asc(maquininhas.nome));
          throw new BadRequestException(`A maquininha "${maquininha}" não está cadastrada. Cadastre em Configurações › Regras do consignado › Maquininhas. Cadastradas: ${ativas.map((x) => x.nome).join(', ') || 'nenhuma'}.`);
        }
        maquininha = m.nome;
      }
      const avisos = await this.avisosPagamento(tx, v.caixaId, vendaId, p.forma, pags.filter((x) => x.forma === p.forma).length);
      const bandeira = cartao ? (d.bandeira !== undefined ? d.bandeira?.trim() || null : p.bandeira) : null;
      let contaId = p.contaId;
      if (p.forma === 'pix' && (d.contaId !== undefined || d.maquininha !== undefined)) {
        contaId = (await contaDoPix(tx, local.empresaId, d.contaId ?? null, d.contaId ? null : maquininha)) ?? (await contaDaVenda(tx, local.empresaId, 'pix'));
      }
      await tx.update(vendaPagamentos).set({ maquininha, bandeira, contaId }).where(eq(vendaPagamentos.id, p.id));
      // As parcelas desta forma no financeiro levam a mesma correção (só dá para saber quais são quando a forma aparece uma vez na venda).
      if (pags.filter((x) => x.forma === p.forma).length === 1) {
        const ts = await tx.select().from(titulos).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, vendaId), eq(titulos.formaPagamento, p.forma)));
        const trocouMaq = (maquininha ?? '').toLowerCase() !== (p.maquininha ?? '').toLowerCase();
        const maq = trocouMaq ? await acharMaquininha(tx, maquininha) : null;
        const dia = new Date(new Date(v.criadoEm).getTime() - 3 * 3600_000).toISOString().slice(0, 10);
        for (const t of ts) {
          const n = t.totalParcelas ?? 1;
          const descricao = `Venda nº ${v.numero} · ${NOME_FORMA[p.forma as Forma]}${n > 1 ? ` (${t.parcela}/${n})` : ''}${maquininha ? ` · ${maquininha}` : ''}${bandeira ? ` · ${bandeira}` : ''}`;
          // Outra maquininha: prazo e taxa prevista passam a ser os dela (só no que ainda não caiu).
          const prazo = trocouMaq && t.status === 'aberto' && cartao ? prazoDa(maq, p.forma, (t.parcela ?? 1) - 1) : null;
          const [novo] = await tx.update(titulos).set({ descricao, ...(prazo !== null ? { vencimento: somarDias(dia, prazo) } : {}), ...(p.forma === 'pix' && t.status === 'pago' ? { contaId } : {}) }).where(eq(titulos.id, t.id)).returning();
          if (trocouMaq && (t.status === 'aberto' || p.forma === 'pix')) {
            await cancelarTaxasDosRecebiveis(tx, [t.id]);
            const pb = taxaDa(maq, p.forma, n);
            if (maq && pb > 0) await lancarTaxaPrevista(tx, novo, maq, pb);
          }
        }
      }
      await this.auditoria.registrar({ usuarioId, acao: 'corrigir_pagamento_venda', entidade: 'venda', entidadeId: vendaId, dados: { forma: p.forma, antes: { maquininha: p.maquininha, bandeira: p.bandeira, contaId: p.contaId }, depois: { maquininha, bandeira, contaId }, avisos } }, tx);
      return { ok: true, maquininha, avisos };
    });
  }

  /** Avisos antes/depois de corrigir um pagamento: caixa já fechado e recebível de cartão já conciliado (pago). */
  async avisosPagamento(db: Db | Tx, caixaId: string | null, vendaId: string, forma: string, mesmaForma: number) {
    const avisos: string[] = [];
    if (caixaId) {
      const [c] = await db.select({ status: caixas.status, fechadoEm: caixas.fechadoEm }).from(caixas).where(eq(caixas.id, caixaId));
      if (c?.status === 'fechado') avisos.push(`O caixa desta venda já foi fechado${c.fechadoEm ? ` em ${new Date(c.fechadoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10).split('-').reverse().join('/')}` : ''}: a conferência dele continua com a maquininha antiga.`);
    }
    if ((forma === 'debito' || forma === 'credito') && mesmaForma === 1) {
      const [t] = await db.select({ n: sql<number>`count(*)::int` }).from(titulos).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, vendaId), eq(titulos.formaPagamento, forma), eq(titulos.status, 'pago')));
      if (t.n > 0) avisos.push(`${t.n === 1 ? 'O recebível já foi conciliado' : `${t.n} parcelas já foram conciliadas`} (marcado como recebido): prazo e taxa já lançados não mudam.`);
    }
    return avisos;
  }

  async obter(id: string) {
    const [v] = await this.db
      .select({ v: vendas, cliente: pessoas.nome, clienteDocumento: pessoas.documento, local: locaisEstoque.nome, freelancer: freelancers.nome, vendedor: sql<string | null>`(select nome from usuarios where id = ${vendas.vendedorId})`, cadastradoPor: sql<string | null>`(select nome from usuarios where id = ${vendas.cadastradoPor})` })
      .from(vendas)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, vendas.localId))
      .leftJoin(pessoas, eq(pessoas.id, vendas.clienteId))
      .leftJoin(freelancers, eq(freelancers.id, vendas.freelancerId))
      .where(eq(vendas.id, id));
    if (!v) throw new NotFoundException('Venda não encontrada.');
    const itens = await this.db
      .select({ id: vendaItens.id, produtoId: vendaItens.produtoId, codigoBarras: produtos.codigoBarras, referencia: produtos.referencia, descricao: produtos.descricao, foto: sql<string | null>`${produtos.fotos}->>0`, quantidade: vendaItens.quantidade, preco: vendaItens.preco, desconto: vendaItens.desconto, total: vendaItens.total, devolvida: vendaItens.devolvida })
      .from(vendaItens)
      .innerJoin(produtos, eq(produtos.id, vendaItens.produtoId))
      .where(eq(vendaItens.vendaId, id));
    const pagamentos = await this.db.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, id));
    return { ...v.v, cliente: v.cliente, clienteDocumento: v.clienteDocumento, local: v.local, freelancer: v.freelancer, vendedor: v.freelancer ?? v.vendedor, cadastradoPor: v.cadastradoPor, itens, pagamentos };
  }

  /**
   * Corrige a data de uma venda já lançada (ex.: venda da feira lançada no dia seguinte). A venda passa a contar no dia
   * certo nos relatórios; os recebimentos acompanham (Pix/dinheiro pagos no novo dia, cartão e boleto com o prazo
   * contado do novo dia). Se ela está num caixa ainda aberto de outro dia, sai dele: entra no caixa retroativo aberto
   * daquele dia (se houver) ou fica fora de caixa, para não bagunçar a conferência do caixa de hoje.
   */
  async trocarData(id: string, data: string, motivo: string, usuarioId: string) {
    const hojeS = hoje();
    if (data > hojeS) throw new BadRequestException('A data da venda não pode ser no futuro.');
    if (data < somarDias(hojeS, -90)) throw new BadRequestException('Só dá para corrigir para até 90 dias atrás.');
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v || v.status !== 'concluida') throw new BadRequestException('Venda não encontrada ou cancelada.');
      const antes = new Date(v.criadoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
      if (antes === data) throw new BadRequestException('A venda já está nesta data.');
      const dias = Math.round((Date.parse(`${data}T12:00:00Z`) - Date.parse(`${antes}T12:00:00Z`)) / 86400_000);
      const hora = new Date(v.criadoEm.getTime() - 3 * 3600_000).toISOString().slice(11, 19);
      await tx.update(vendas).set({ criadoEm: new Date(`${data}T${hora}-03:00`), observacao: [v.observacao, `Data corrigida de ${antes.split('-').reverse().join('/')} para ${data.split('-').reverse().join('/')}: ${motivo}`].filter(Boolean).join(' ') }).where(eq(vendas.id, id));
      const ts = await tx.select().from(titulos).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id)));
      for (const t of ts) {
        const pagoNaHora = t.formaPagamento === 'dinheiro' || t.formaPagamento === 'pix';
        await tx.update(titulos).set({
          vencimento: somarDias(t.vencimento, dias),
          ...(pagoNaHora && t.status === 'pago' && t.pagoEm ? { pagoEm: somarDias(t.pagoEm, dias) } : {}),
        }).where(eq(titulos.id, t.id));
      }
      let caixa: Awaited<ReturnType<VendasService['moverDoCaixa']>> | null = null;
      if (v.caixaId) {
        const [c] = await tx.select().from(caixas).where(eq(caixas.id, v.caixaId));
        const diaDoCaixa = c?.dataRetroativa ?? (c ? new Date(c.abertoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10) : null);
        if (c?.status === 'aberto' && diaDoCaixa !== data) caixa = await this.moverDoCaixa(tx, { ...v, caixaId: c.id }, data, `data corrigida para ${data.split('-').reverse().join('/')}`, usuarioId);
      }
      await this.auditoria.registrar({ usuarioId, acao: 'trocar_data_venda', entidade: 'venda', entidadeId: id, dados: { de: antes, para: data, motivo, titulos: ts.length, caixa } }, tx);
      return { ok: true, de: antes, para: data, caixa };
    });
  }

  /** Caixa aberto que cobre o dia: o retroativo daquele dia ou o caixa normal aberto até aquele dia e ainda não fechado. */
  private async caixaDoDia(tx: Tx, localId: string, dia: string) {
    const [retro] = await tx.select().from(caixas).where(and(eq(caixas.localId, localId), eq(caixas.status, 'aberto'), eq(caixas.dataRetroativa, dia)));
    if (retro) return retro;
    const c = await this.caixaAberto(localId, tx);
    if (c && new Date(c.abertoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10) <= dia) return c;
    return null;
  }

  /**
   * Venda de balcão que ficou fora de caixa (ex.: lançada com a data de ontem): entra no caixa aberto daquele dia,
   * com os pagamentos dela, para a conferência do fechamento bater. A venda e o financeiro não mudam.
   */
  async colocarNoCaixa(id: string, motivo: string, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v || v.status !== 'concluida') throw new BadRequestException('Venda não encontrada ou cancelada.');
      if (v.caixaId) throw new BadRequestException('Esta venda já está num caixa.');
      const dia = new Date(v.criadoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
      const c = await this.caixaDoDia(tx, v.localId, dia);
      if (!c) throw new BadRequestException(`Não há caixa aberto do dia ${dia.split('-').reverse().join('/')} neste ponto de venda. Abra o caixa daquele dia (Abrir caixa de outro dia) e tente de novo.`);
      const pags = await tx.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, id));
      for (const p of pags) await tx.insert(caixaMovimentos).values({ caixaId: c.id, tipo: 'venda', forma: p.forma, valor: p.valor, descricao: `Venda nº ${v.numero}`, vendaId: id, usuarioId });
      await tx.update(vendas).set({ caixaId: c.id }).where(eq(vendas.id, id));
      const r = { caixaId: c.id, dia, movimentos: pags.map((p) => ({ forma: p.forma, valor: p.valor })), motivo };
      await this.auditoria.registrar({ usuarioId, acao: 'colocar_venda_no_caixa', entidade: 'venda', entidadeId: id, dados: r }, tx);
      return r;
    });
  }

  /**
   * Tira a venda do caixa aberto em que entrou (ex.: lançada no caixa de hoje, mas é de ontem): os movimentos dela saem
   * desse caixa e vão para o caixa retroativo aberto do dia da venda, se houver; senão a venda fica fora de caixa.
   * A venda, o estoque e o financeiro não mudam.
   */
  async tirarDoCaixa(id: string, motivo: string, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v || v.status !== 'concluida') throw new BadRequestException('Venda não encontrada ou cancelada.');
      if (!v.caixaId) throw new BadRequestException('Esta venda não está em nenhum caixa.');
      const [c] = await tx.select().from(caixas).where(eq(caixas.id, v.caixaId));
      if (c?.status !== 'aberto') throw new BadRequestException('O caixa desta venda já foi fechado: corrija pela conferência.');
      const dia = new Date(v.criadoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
      const r = await this.moverDoCaixa(tx, v, dia, motivo, usuarioId);
      await this.auditoria.registrar({ usuarioId, acao: 'tirar_venda_do_caixa', entidade: 'venda', entidadeId: id, dados: r }, tx);
      return r;
    });
  }

  private async moverDoCaixa(tx: Tx, v: { id: string; numero: number; localId: string; caixaId: string | null }, dia: string, motivo: string, usuarioId: string) {
    const de = v.caixaId!;
    const [destino] = await tx
      .select({ id: caixas.id })
      .from(caixas)
      .where(and(eq(caixas.localId, v.localId), eq(caixas.status, 'aberto'), eq(caixas.dataRetroativa, dia), ne(caixas.id, de)));
    const movs = await tx.select().from(caixaMovimentos).where(and(eq(caixaMovimentos.caixaId, de), eq(caixaMovimentos.vendaId, v.id)));
    if (destino) await tx.update(caixaMovimentos).set({ caixaId: destino.id }).where(and(eq(caixaMovimentos.caixaId, de), eq(caixaMovimentos.vendaId, v.id)));
    else await tx.delete(caixaMovimentos).where(and(eq(caixaMovimentos.caixaId, de), eq(caixaMovimentos.vendaId, v.id)));
    await tx.update(vendas).set({ caixaId: destino?.id ?? null }).where(eq(vendas.id, v.id));
    void usuarioId;
    return { de, para: destino?.id ?? null, movimentos: movs.map((m) => ({ tipo: m.tipo, forma: m.forma, valor: m.valor })), motivo };
  }

  /**
   * Venda lançada no estoque errado (ex.: saiu do Depósito da matriz em vez da Loja): passa a venda para o local certo.
   * As peças voltam ao local antigo e saem do novo; a venda, os títulos e o caixa passam para a empresa do novo local.
   * Não cria venda nova nem conta a venda duas vezes nos relatórios.
   */
  async trocarLocal(id: string, localId: string, motivo: string, usuarioId: string, semEstoque = false) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v || v.status !== 'concluida') throw new BadRequestException('Venda não encontrada ou cancelada.');
      if (v.localId === localId) throw new BadRequestException('A venda já está neste local.');
      const [novo] = await tx.select().from(locaisEstoque).where(eq(locaisEstoque.id, localId));
      if (!novo || !novo.ativo || novo.tipo === 'maleta') throw new BadRequestException('Escolha uma loja, depósito ou evento.');
      const [antigo] = await tx.select().from(locaisEstoque).where(eq(locaisEstoque.id, v.localId));
      const [nota] = await tx.select({ modelo: notasFiscais.modelo, numero: notasFiscais.numero }).from(notasFiscais).where(and(eq(notasFiscais.origemTipo, 'venda'), eq(notasFiscais.origemId, id), inArray(notasFiscais.status, ['pendente', 'processando', 'autorizada'])));
      if (nota) throw new BadRequestException(`Esta venda já tem ${nota.modelo === 'nfe' ? 'NF-e' : 'NFC-e'}${nota.numero ? ` nº ${nota.numero}` : ''}, emitida pela empresa do local antigo. Cancele a nota, troque o local e emita de novo.`);
      const itens = await tx.select().from(vendaItens).where(eq(vendaItens.vendaId, id));
      if (itens.some((i) => i.devolvida > 0)) throw new BadRequestException('A venda já teve devolução: não dá para trocar o local.');
      // Caixa: venda de balcão vai para o caixa aberto do novo local (o do local antigo precisa estar aberto ainda).
      let caixaId: string | null = null;
      if (v.caixaId) {
        const [c] = await tx.select().from(caixas).where(eq(caixas.id, v.caixaId));
        if (c?.status !== 'aberto') throw new BadRequestException('O caixa desta venda já foi fechado: não dá para trocar o local.');
        const aberto = await this.caixaAberto(localId, tx);
        if (!aberto) throw new BadRequestException(`Abra o caixa de ${novo.nome} antes de passar a venda para lá.`);
        caixaId = aberto.id;
        await tx.update(caixaMovimentos).set({ caixaId }).where(and(eq(caixaMovimentos.vendaId, id), eq(caixaMovimentos.caixaId, v.caixaId)));
      }
      // Estoque: o movimento de venda passa a sair do novo local (sem movimento a mais nos relatórios).
      for (const i of itens) {
        await tx.insert(saldos).values({ produtoId: i.produtoId, localId: v.localId, quantidade: i.quantidade }).onConflictDoUpdate({ target: [saldos.produtoId, saldos.localId], set: { quantidade: sql`${saldos.quantidade} + ${i.quantidade}` } });
        const [s] = await tx.insert(saldos).values({ produtoId: i.produtoId, localId, quantidade: -i.quantidade }).onConflictDoUpdate({ target: [saldos.produtoId, saldos.localId], set: { quantidade: sql`${saldos.quantidade} - ${i.quantidade}` } }).returning();
        if (s.quantidade < 0 && !semEstoque) {
          const [p] = await tx.select({ d: produtos.descricao, c: produtos.codigoBarras }).from(produtos).where(eq(produtos.id, i.produtoId));
          throw new BadRequestException(`${novo.nome} não tem estoque de ${p?.d ?? 'produto'} (${p?.c ?? ''}): faltam ${-s.quantidade}. Dê entrada ou transfira a peça para lá antes.`);
        }
      }
      await tx.update(movimentos).set({ origemId: localId, motivo: sql`${movimentos.motivo} || ${` · local trocado de ${antigo?.nome ?? '?'} para ${novo.nome}${semEstoque ? ' (sem estoque: acertar no inventário)' : ''}`}` }).where(and(eq(movimentos.referenciaTipo, 'venda'), eq(movimentos.referenciaId, id), eq(movimentos.tipo, 'venda'), eq(movimentos.origemId, v.localId)));
      const nota2 = `Local trocado de ${antigo?.nome ?? '?'} para ${novo.nome}${semEstoque ? ' (sem estoque no local: acertar no inventário)' : ''} em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}: ${motivo}`;
      await tx.update(vendas).set({ localId, empresaId: novo.empresaId, caixaId: v.caixaId ? caixaId : v.caixaId, observacao: v.observacao ? `${v.observacao}\n${nota2}` : nota2 }).where(eq(vendas.id, id));
      await tx.update(titulos).set({ empresaId: novo.empresaId }).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id)));
      await this.auditoria.registrar({ usuarioId, acao: 'trocar_local', entidade: 'venda', entidadeId: id, dados: { de: v.localId, para: localId, motivo, semEstoque } }, tx);
      return { ok: true, local: novo.nome };
    });
  }

  /**
   * Edita as peças de uma venda já lançada (sem nota fiscal emitida e sem devolução): troca quantidades, tira e põe peças.
   * O estoque acompanha a diferença; a diferença de valor vai para o pagamento escolhido (e a parcela dele no financeiro).
   * Peça que já estava na venda mantém o preço da venda; peça nova entra pelo preço atual.
   */
  async editarItens(id: string, d: { itens: { codigoBarras: string; quantidade: number; desconto?: number }[]; pagamentoId?: string | null; motivo: string; semEstoque?: boolean; descontoGeral?: number; acrescimo?: number; pagamentos?: { forma: Forma; valor: number; parcelas?: number; maquininha?: string | null; contaId?: string | null; bandeira?: string | null }[] }, usuarioId: string, podePassarDesconto: boolean) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v) throw new NotFoundException('Venda não encontrada.');
      if (v.status !== 'concluida') throw new BadRequestException('Venda cancelada não pode ser editada.');
      const [nota] = await tx.select({ modelo: notasFiscais.modelo, numero: notasFiscais.numero }).from(notasFiscais).where(and(eq(notasFiscais.origemTipo, 'venda'), eq(notasFiscais.origemId, id), inArray(notasFiscais.status, ['pendente', 'processando', 'autorizada'])));
      if (nota) throw new BadRequestException(`Esta venda já tem ${nota.modelo === 'nfe' ? 'NF-e' : 'NFC-e'}${nota.numero ? ` nº ${nota.numero}` : ''}: cancele a nota antes de editar as peças.`);
      const antigos = await tx.select().from(vendaItens).where(eq(vendaItens.vendaId, id));
      if (antigos.some((i) => i.devolvida > 0)) throw new BadRequestException('A venda já teve devolução: use a devolução ou troca de peças.');
      if (!d.itens.length) throw new BadRequestException('A venda precisa de pelo menos uma peça. Para desfazer a venda inteira, cancele.');
      const regras = await this.regras(tx);

      const codigos = [...new Set(d.itens.map((i) => i.codigoBarras))];
      const ps = await tx.select().from(produtos).where(inArray(produtos.codigoBarras, codigos));
      const mapa = new Map(ps.map((p) => [p.codigoBarras, p]));
      const faltando = codigos.filter((c) => !mapa.has(c));
      if (faltando.length) throw new NotFoundException(`Código(s) não cadastrado(s): ${faltando.join(', ')}`);
      const agrupado = new Map<string, { quantidade: number; desconto: number }>();
      for (const i of d.itens) {
        if (i.quantidade <= 0) continue;
        const a = agrupado.get(i.codigoBarras) ?? { quantidade: 0, desconto: 0 };
        agrupado.set(i.codigoBarras, { quantidade: a.quantidade + i.quantidade, desconto: a.desconto + (i.desconto ?? 0) });
      }
      if (!agrupado.size) throw new BadRequestException('A venda precisa de pelo menos uma peça. Para desfazer a venda inteira, cancele.');
      const antigoPorProduto = new Map(antigos.map((i) => [i.produtoId, i]));
      const linhas = [...agrupado].map(([codigo, x]) => {
        const p = mapa.get(codigo)!;
        const antes = antigoPorProduto.get(p.id);
        const preco = antes ? antes.preco : v.tipo === 'revenda' ? p.precoAtacado ?? p.preco : p.preco;
        const bruto = preco * x.quantidade;
        if (x.desconto > bruto) throw new BadRequestException(`Desconto maior que o valor de ${p.descricao}.`);
        return { produto: p, quantidade: x.quantidade, preco, custo: antes?.custo ?? p.custo, desconto: x.desconto, total: bruto - x.desconto };
      });
      const subtotal = linhas.reduce((a, l) => a + l.preco * l.quantidade, 0);
      const descontoGeral = d.descontoGeral ?? Math.max(0, v.desconto - antigos.reduce((a, i) => a + i.desconto, 0));
      const acrescimo = d.acrescimo ?? v.acrescimo;
      const desconto = linhas.reduce((a, l) => a + l.desconto, 0) + descontoGeral;
      if (subtotal - desconto < 0) throw new BadRequestException('Desconto maior que o total da venda.');
      if (v.tipo !== 'revenda' && desconto > aplicarPercentual(subtotal, regras.descontoMaximoPb) && desconto > v.desconto && !podePassarDesconto) {
        throw new ForbiddenException(`Desconto acima do limite de ${regras.descontoMaximoPb / 100}%. Peça autorização da gerência.`);
      }
      const total = subtotal - desconto + v.frete + acrescimo;
      const diferenca = total - v.total;
      if (total <= 0) throw new BadRequestException('O total da venda ficaria zerado.');

      // Estoque: só a diferença de cada peça entra ou sai do local da venda.
      const novoPorProduto = new Map(linhas.map((l) => [l.produto.id, l.quantidade]));
      for (const pid of new Set([...antigoPorProduto.keys(), ...novoPorProduto.keys()])) {
        const delta = (novoPorProduto.get(pid) ?? 0) - (antigoPorProduto.get(pid)?.quantidade ?? 0);
        if (delta > 0) await this.estoque.mover(tx, { produtoId: pid, origemId: v.localId, quantidade: delta, tipo: 'venda', motivo: `Venda nº ${v.numero} (peça incluída na edição${d.semEstoque ? ', sem estoque no local' : ''})`, referenciaTipo: 'venda', referenciaId: id, usuarioId, permitirNegativo: d.semEstoque === true });
        if (delta < 0) await this.estoque.mover(tx, { produtoId: pid, destinoId: v.localId, quantidade: -delta, tipo: 'ajuste', motivo: `Edição da venda nº ${v.numero}: peça retirada`, referenciaTipo: 'venda', referenciaId: id, usuarioId });
      }
      await tx.delete(vendaItens).where(eq(vendaItens.vendaId, id));
      for (const l of linhas) await tx.insert(vendaItens).values({ vendaId: id, produtoId: l.produto.id, quantidade: l.quantidade, preco: l.preco, custo: l.custo, desconto: l.desconto, total: l.total });

      let ajuste = '';
      if (d.pagamentos) {
        // Pagamento refeito: estorna o que foi lançado (caixa, crédito da cliente e parcelas) e lança as formas novas.
        const soma = d.pagamentos.reduce((a, p) => a + p.valor, 0);
        if (soma !== total) throw new BadRequestException(`Os pagamentos somam ${(soma / 100).toFixed(2).replace('.', ',')}, mas a venda ficou em ${(total / 100).toFixed(2).replace('.', ',')}.`);
        if (d.pagamentos.some((p) => p.forma === 'boleto' || p.forma === 'credito_loja') && !v.clienteId) throw new BadRequestException('Para boleto, crediário ou crédito da cliente, a venda precisa ter a cliente.');
        const tsAntigos = await tx.select().from(titulos).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id), sql`${titulos.status} <> 'cancelado'`));
        if (tsAntigos.some((t) => t.cobrancaExternaId && t.status !== 'pago')) throw new BadRequestException('Uma parcela desta venda tem boleto/Pix emitido no Asaas: cancele a cobrança antes de refazer o pagamento.');
        const pagsAntigos = await tx.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, id));
        let caixaAberto: string | null = null;
        if (v.caixaId) {
          const [c] = await tx.select().from(caixas).where(eq(caixas.id, v.caixaId));
          if (c?.status === 'aberto') caixaAberto = v.caixaId;
          else ajuste = ' (o caixa do dia já estava fechado: confira a diferença na conferência)';
        }
        if (caixaAberto) for (const p of pagsAntigos) await tx.insert(caixaMovimentos).values({ caixaId: caixaAberto, tipo: 'cancelamento', forma: p.forma, valor: -p.valor, descricao: `Estorno do pagamento (edição da venda nº ${v.numero})`, vendaId: id, usuarioId });
        await tx.update(titulos).set({ status: 'cancelado' }).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id), sql`${titulos.status} <> 'cancelado'`));
        await cancelarTaxasDosRecebiveis(tx, tsAntigos.map((t) => t.id));
        await tx.delete(creditos).where(and(eq(creditos.origemTipo, 'venda'), eq(creditos.origemId, id), sql`${creditos.valor} < 0`));
        await tx.delete(vendaPagamentos).where(eq(vendaPagamentos.vendaId, id));
        const [loc] = await tx.select({ empresaId: locaisEstoque.empresaId }).from(locaisEstoque).where(eq(locaisEstoque.id, v.localId));
        if (d.pagamentos.some((p) => p.forma === 'credito_loja')) {
          const [sc] = await tx.select({ saldo: sql<number>`coalesce(sum(${creditos.valor}),0)::int` }).from(creditos).where(eq(creditos.pessoaId, v.clienteId!));
          const usar = d.pagamentos.filter((p) => p.forma === 'credito_loja').reduce((a, p) => a + p.valor, 0);
          if (usar > sc.saldo) throw new BadRequestException(`A cliente tem só ${(sc.saldo / 100).toFixed(2).replace('.', ',')} de crédito.`);
        }
        const diaVenda = new Date(v.criadoEm.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
        await this.registrarPagamentos(tx, { venda: v, empresaId: loc.empresaId, caixaId: caixaAberto, clienteId: v.clienteId, tipo: v.tipo, pagamentos: d.pagamentos, troco: 0, dia: diaVenda, regras, usuarioId });
        const nomes = (l: { forma: string; valor: number }[]) => l.map((p) => `${NOME_FORMA[p.forma as Forma] ?? p.forma} ${(p.valor / 100).toFixed(2).replace('.', ',')}`).join(' + ');
        ajuste = ` · pagamento refeito: ${nomes(pagsAntigos)} → ${nomes(d.pagamentos)}${ajuste}`;
      } else if (diferenca !== 0) {
        // Valor: a diferença vai para um pagamento (o único, ou o escolhido) e para a parcela dele no financeiro.
        const pags = await tx.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, id));
        const p = d.pagamentoId ? pags.find((x) => x.id === d.pagamentoId) : pags.length === 1 ? pags[0] : null;
        if (!p) throw new BadRequestException('O valor da venda mudou: escolha em qual pagamento entra a diferença.');
        if (p.forma === 'credito_loja') throw new BadRequestException('A diferença não pode ir para o crédito da cliente: escolha outro pagamento.');
        if (p.valor + diferenca <= 0) throw new BadRequestException('Com a diferença, este pagamento ficaria zerado ou negativo: escolha outro pagamento.');
        await tx.update(vendaPagamentos).set({ valor: p.valor + diferenca }).where(eq(vendaPagamentos.id, p.id));
        const ts = await tx.select().from(titulos).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id), eq(titulos.formaPagamento, p.forma), sql`${titulos.status} <> 'cancelado'`)).orderBy(desc(titulos.parcela));
        const t = ts[0];
        if (t) {
          if (t.cobrancaExternaId && t.status !== 'pago') throw new BadRequestException('A parcela deste pagamento já tem boleto/Pix emitido no Asaas: cancele a cobrança antes de mudar o valor.');
          if (t.valor + diferenca <= 0) throw new BadRequestException('Com a diferença, a última parcela ficaria zerada: escolha outro pagamento.');
          await tx.update(titulos).set({ valor: t.valor + diferenca, ...(t.status === 'pago' ? { valorPago: (t.valorPago ?? t.valor) + diferenca } : {}) }).where(eq(titulos.id, t.id));
        }
        if (v.caixaId) {
          const [c] = await tx.select().from(caixas).where(eq(caixas.id, v.caixaId));
          if (c?.status === 'aberto') await tx.insert(caixaMovimentos).values({ caixaId: v.caixaId, tipo: 'venda', forma: p.forma, valor: diferenca, descricao: `Edição da venda nº ${v.numero}`, vendaId: id, usuarioId });
          else ajuste = ' (o caixa do dia já estava fechado: confira a diferença na conferência)';
        }
      }
      const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      const nota2 = `Peças editadas em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}: ${reais(v.total)} → ${reais(total)}${ajuste}. ${d.motivo}`;
      await tx.update(vendas).set({ subtotal, desconto, acrescimo, total, observacao: v.observacao ? `${v.observacao}\n${nota2}` : nota2 }).where(eq(vendas.id, id));
      await this.auditoria.registrar({ usuarioId, acao: 'editar_itens', entidade: 'venda', entidadeId: id, dados: { antes: antigos.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade })), depois: linhas.map((l) => ({ produtoId: l.produto.id, quantidade: l.quantidade })), totalAntes: v.total, total, motivo: d.motivo } }, tx);
      return { ok: true, total, diferenca };
    });
  }

  /** Cancelamento no mesmo dia: devolve estoque, estorna caixa, cancela títulos e créditos usados. */
  async cancelar(id: string, motivo: string, usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v) throw new NotFoundException('Venda não encontrada.');
      if (v.status !== 'concluida') throw new BadRequestException('Venda já cancelada.');
      const diaBR = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
      if (diaBR(v.criadoEm) !== hoje()) throw new BadRequestException('Só dá para cancelar no mesmo dia. Depois disso, use devolução.');
      const itens = await tx.select().from(vendaItens).where(eq(vendaItens.vendaId, id));
      if (itens.some((i) => i.devolvida > 0)) throw new BadRequestException('A venda já teve devolução; não pode ser cancelada.');
      for (const i of itens) await this.estoque.mover(tx, { produtoId: i.produtoId, destinoId: v.localId, quantidade: i.quantidade, tipo: 'ajuste', motivo: `Cancelamento da venda nº ${v.numero}`, referenciaTipo: 'venda', referenciaId: id, usuarioId });
      if (v.caixaId) {
        const [c] = await tx.select().from(caixas).where(eq(caixas.id, v.caixaId));
        if (c.status !== 'aberto') throw new BadRequestException('O caixa desta venda já foi fechado. Use devolução.');
        const pags = await tx.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, id));
        for (const p of pags) await tx.insert(caixaMovimentos).values({ caixaId: v.caixaId, tipo: 'cancelamento', forma: p.forma, valor: -p.valor, descricao: `Cancelamento da venda nº ${v.numero}`, vendaId: id, usuarioId });
      }
      const recs = await tx.update(titulos).set({ status: 'cancelado' }).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id))).returning({ id: titulos.id });
      await cancelarTaxasDosRecebiveis(tx, recs.map((r) => r.id));
      await tx.delete(creditos).where(and(eq(creditos.origemTipo, 'venda'), eq(creditos.origemId, id)));
      await tx.update(vendas).set({ status: 'cancelada', canceladaEm: new Date(), motivoCancelamento: motivo }).where(eq(vendas.id, id));
      await this.auditoria.registrar({ usuarioId, acao: 'cancelar', entidade: 'venda', entidadeId: id, dados: { motivo } }, tx);
      return { ok: true };
    });
  }

  /** Devolução ou troca: a peça volta ao estoque e a cliente recebe crédito (ou dinheiro de volta, pelo caixa aberto). */
  async devolver(id: string, itens: { produtoId: string; quantidade: number }[], destino: 'credito' | 'dinheiro', usuarioId: string) {
    return this.db.transaction(async (tx) => {
      const [v] = await tx.select().from(vendas).where(eq(vendas.id, id)).for('update');
      if (!v || v.status !== 'concluida') throw new BadRequestException('Venda não encontrada ou cancelada.');
      const regras = await this.regras(tx);
      const dias = Math.floor((Date.now() - v.criadoEm.getTime()) / 86_400_000);
      if (dias > regras.prazoTrocaDias) throw new BadRequestException(`Passou o prazo de troca de ${regras.prazoTrocaDias} dias.`);
      if (destino === 'credito' && !v.clienteId) throw new BadRequestException('Para gerar crédito, a venda precisa ter a cliente identificada.');
      // Valor devolvido = preço do item já com o desconto dele, menos a parte proporcional do desconto geral da venda.
      const todos = await tx.select().from(vendaItens).where(eq(vendaItens.vendaId, id));
      const somaItens = todos.reduce((a, i) => a + i.total, 0);
      // O frete não volta na devolução das peças.
      const fator = somaItens > 0 ? (v.total - (v.frete ?? 0)) / somaItens : 1;
      let valor = 0;
      const pedidos = new Map<string, number>();
      for (const d of itens) pedidos.set(d.produtoId, (pedidos.get(d.produtoId) ?? 0) + d.quantidade);
      itens = [...pedidos].map(([produtoId, quantidade]) => ({ produtoId, quantidade }));
      for (const d of itens) {
        const it = todos.find((i) => i.produtoId === d.produtoId);
        if (!it) throw new BadRequestException('Peça não faz parte desta venda.');
        if (d.quantidade > it.quantidade - it.devolvida) throw new BadRequestException(`Só ${it.quantidade - it.devolvida} unidade(s) podem ser devolvidas.`);
        valor += Math.round((it.total / it.quantidade) * fator * d.quantidade);
        await tx.update(vendaItens).set({ devolvida: it.devolvida + d.quantidade }).where(eq(vendaItens.id, it.id));
        await this.estoque.mover(tx, { produtoId: d.produtoId, destinoId: v.localId, quantidade: d.quantidade, tipo: 'ajuste', motivo: `Devolução da venda nº ${v.numero}`, referenciaTipo: 'venda', referenciaId: id, usuarioId });
      }
      // Venda no boleto/crediário ainda em aberto: a devolução primeiro abate as parcelas (da última para a primeira).
      const total = valor;
      await tx.update(vendas).set({ devolvido: sql`${vendas.devolvido} + ${total}` }).where(eq(vendas.id, id));
      const abertos = await tx
        .select()
        .from(titulos)
        .where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, id), eq(titulos.status, 'aberto'), eq(titulos.formaPagamento, 'boleto')))
        .orderBy(sql`${titulos.vencimento} desc`);
      let abatido = 0;
      for (const t of abertos) {
        if (valor <= 0) break;
        if (t.cobrancaExternaId) continue; // já tem boleto emitido no Asaas: ajuste pelo financeiro
        const parte = Math.min(valor, t.valor);
        if (parte === t.valor) await tx.update(titulos).set({ status: 'cancelado' }).where(eq(titulos.id, t.id));
        else await tx.update(titulos).set({ valor: t.valor - parte }).where(eq(titulos.id, t.id));
        valor -= parte;
        abatido += parte;
      }
      if (valor <= 0) {
        await this.auditoria.registrar({ usuarioId, acao: 'devolucao', entidade: 'venda', entidadeId: id, dados: { valor: total, abatido, destino: 'parcelas' } }, tx);
        return { ok: true, valor: total, abatidoEmParcelas: abatido, destino };
      }
      if (destino === 'credito') {
        await tx.insert(creditos).values({ pessoaId: v.clienteId!, valor, descricao: `Devolução da venda nº ${v.numero}`, origemTipo: 'devolucao', origemId: id, usuarioId });
      } else {
        const caixa = await this.caixaAberto(v.localId, tx);
        if (!caixa) throw new BadRequestException('Para devolver em dinheiro, abra o caixa.');
        const { porForma } = await this.resumoCaixa(caixa.id, tx);
        if ((porForma.dinheiro ?? 0) < valor) throw new BadRequestException('Não há dinheiro suficiente no caixa para esta devolução; devolva como crédito.');
        await tx.insert(caixaMovimentos).values({ caixaId: caixa.id, tipo: 'devolucao', forma: 'dinheiro', valor: -valor, descricao: `Devolução da venda nº ${v.numero}`, vendaId: id, usuarioId });
        await tx.insert(titulos).values({ empresaId: v.empresaId, tipo: 'pagar', pessoaId: v.clienteId, descricao: `Devolução da venda nº ${v.numero}`, categoria: 'Devoluções', ...(await this.plano.daChave('devolucoes_caixa')), valor, vencimento: hoje(), status: 'pago', pagoEm: hoje(), valorPago: valor, origemTipo: 'devolucao', origemId: id });
      }
      await this.auditoria.registrar({ usuarioId, acao: 'devolucao', entidade: 'venda', entidadeId: id, dados: { valor: total, abatido, destino } }, tx);
      return { ok: true, valor: total, abatidoEmParcelas: abatido, destino };
    });
  }
}

/**
 * Conta do financeiro que recebe o dinheiro e o Pix das vendas da empresa (Financeiro › Vendas por forma).
 * Sem escolha: o dinheiro vai para a primeira conta do tipo "caixa" da empresa; o Pix fica sem conta.
 */
export async function contaDaVenda(db: Db | Tx, empresaId: string, forma: 'dinheiro' | 'pix'): Promise<string | null> {
  const [c] = await db.select({ valor: configuracoes.valor }).from(configuracoes).where(eq(configuracoes.chave, 'contas_venda'));
  const escolhida = (c?.valor as Record<string, { dinheiro?: string | null; pix?: string | null }> | undefined)?.[empresaId]?.[forma];
  if (escolhida) {
    const [ok] = await db.select({ id: contas.id }).from(contas).where(and(eq(contas.id, escolhida), eq(contas.empresaId, empresaId), eq(contas.ativo, true)));
    if (ok) return ok.id;
  }
  if (forma !== 'dinheiro') return null;
  const [cx] = await db.select({ id: contas.id }).from(contas).where(and(eq(contas.empresaId, empresaId), eq(contas.tipo, 'caixa'), eq(contas.ativo, true))).orderBy(contas.nome).limit(1);
  return cx?.id ?? null;
}

async function freelancerValido(db: Db | Tx, id?: string | null): Promise<string | null> {
  if (!id) return null;
  const [f] = await db.select({ id: freelancers.id, ativo: freelancers.ativo }).from(freelancers).where(eq(freelancers.id, id));
  if (!f || !f.ativo) throw new BadRequestException('Freelancer não encontrado ou inativo.');
  return f.id;
}

async function vendedorValido(db: Db | Tx, id: string | null | undefined, padrao: string): Promise<string> {
  if (!id || id === padrao) return padrao;
  const [u] = await db.select({ id: usuarios.id, ativo: usuarios.ativo }).from(usuarios).where(eq(usuarios.id, id));
  if (!u || !u.ativo) throw new BadRequestException('Vendedor(a) não encontrado(a) ou inativo(a).');
  return u.id;
}

/** Onde caiu o Pix: a conta escolhida na venda; ou, pelo QR da maquininha, a conta com o nome dela (ex.: "PagBank"). */
async function contaDoPix(db: Db | Tx, empresaId: string, contaId?: string | null, maquininha?: string | null): Promise<string | null> {
  if (contaId) {
    const [c] = await db.select({ id: contas.id }).from(contas).where(and(eq(contas.id, contaId), eq(contas.empresaId, empresaId), eq(contas.ativo, true)));
    if (!c) throw new BadRequestException('A conta do Pix precisa ser uma conta ativa da empresa da venda.');
    return c.id;
  }
  if (maquininha) {
    const [c] = await db.select({ id: contas.id }).from(contas).where(and(eq(contas.empresaId, empresaId), eq(contas.ativo, true), sql`${contas.nome} ilike ${'%' + maquininha.replace(/[%_]/g, '') + '%'}`)).limit(1);
    return c?.id ?? null;
  }
  return null;
}
