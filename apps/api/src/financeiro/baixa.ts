import { BadRequestException, NotFoundException } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import type { Tx } from '../db/client';
import type { AuditoriaService } from '../comum/auditoria.service';
import { planoContas, titulos } from '../db/schema';
import { cancelarTaxaPrevista, confirmarTaxaPrevista } from './taxa-maquininha';

export interface DadosBaixa {
  pagoEm: string;
  valorPago?: number;
  contaId?: string | null;
  formaPagamento?: string;
  quitarComDesconto?: boolean;
  /** Detalhe da baixa (como no Jueri). Desconto abate do título; acréscimo e juros/multa somam; a tarifa vira uma despesa paga pela mesma conta (sai do saldo e entra na DRE). */
  desconto?: number;
  acrescimo?: number;
  tarifa?: number;
  jurosMulta?: number;
  observacao?: string | null;
}

/**
 * Baixa um título a receber/pagar. Pagamento parcial (sem "quitar com desconto"): baixa o que foi pago e abre um título
 * com o saldo, no mesmo vencimento. Devolve o título baixado, o saldo (se houver) e o boleto/Pix que existia no Asaas.
 */
export async function baixarTitulo(tx: Tx, id: string, d: DadosBaixa, usuarioId: string | null, auditoria: AuditoriaService, extra: Record<string, unknown> = {}) {
  const [t] = await tx.select().from(titulos).where(eq(titulos.id, id)).for('update');
  if (!t) throw new NotFoundException('Título não encontrado.');
  if (t.status !== 'aberto' && t.status !== 'protestado') throw new BadRequestException(`Título está ${t.status}.`);
  const desconto = Math.max(0, d.desconto ?? 0);
  const acrescimo = Math.max(0, d.acrescimo ?? 0);
  const jurosMulta = Math.max(0, d.jurosMulta ?? 0);
  const tarifa = Math.max(0, d.tarifa ?? 0);
  if (desconto > t.valor) throw new BadRequestException('O desconto é maior que o valor do título.');
  const devido = t.valor - desconto + acrescimo + jurosMulta;
  const valorPago = d.valorPago ?? devido;
  if (valorPago <= 0 && !(devido === 0 && desconto > 0)) throw new BadRequestException('Informe o valor pago.');
  // Quanto do título o pagamento cobriu (o desconto conta como coberto; acréscimo e juros não abatem o título).
  const coberto = valorPago + desconto - acrescimo - jurosMulta;
  const parcial = !d.quitarComDesconto && coberto < t.valor;
  const detalhe = { desconto: desconto || null, acrescimo: acrescimo || null, tarifa: tarifa || null, jurosMulta: jurosMulta || null, ...(d.observacao !== undefined ? { observacao: d.observacao?.trim() || null } : {}) };
  const [baixado] = await tx
    .update(titulos)
    .set({ status: 'pago', pagoEm: d.pagoEm, valor: parcial ? Math.max(0, coberto) : t.valor, valorPago, contaId: d.contaId ?? null, formaPagamento: d.formaPagamento ?? t.formaPagamento, ...detalhe })
    .where(eq(titulos.id, id))
    .returning();
  if (tarifa > 0) await lancarTarifa(tx, baixado);
  // Recebível de maquininha: com a taxa informada, ela substitui a prevista; sem, a prevista vale e fica paga junto.
  if (t.tipo === 'receber' && t.origemTipo === 'venda') {
    if (tarifa > 0) await cancelarTaxaPrevista(tx, [t.id]);
    else await confirmarTaxaPrevista(tx, baixado);
  }
  let saldo = null;
  if (parcial) {
    const { id: _i, criadoEm: _c, cobrancaExternaId: _e, cobrancaUrl: _u, pixCopiaCola: _p, cobrancaTipo: _t, cobrancaValor: _v, cobrancaVencimento: _cv, ...resto } = t;
    [saldo] = await tx.insert(titulos).values({ ...resto, valor: t.valor - Math.max(0, coberto), descricao: `${t.descricao} · saldo`, status: t.status, pagoEm: null, valorPago: null, contaId: null }).returning();
  }
  await auditoria.registrar({ usuarioId, acao: 'baixar', entidade: 'titulo', entidadeId: id, dados: { ...d, parcial, saldoId: saldo?.id, ...extra } }, tx);
  return { ...baixado, saldo, cobrancaAnterior: t.cobrancaExternaId };
}

/**
 * Tarifa da baixa (taxa da maquininha ou do banco): despesa já paga, na mesma conta e data do recebimento.
 * Ex.: recebeu 663,73 com 19,91 de taxa → a conta mostra +663,73 e −19,91 (caiu 643,82) e a taxa entra na DRE.
 */
export async function lancarTarifa(tx: Tx, t: typeof titulos.$inferSelect) {
  if (!t.tarifa || t.tarifa <= 0 || !t.pagoEm) return null;
  const cartao = t.formaPagamento === 'credito' || t.formaPagamento === 'debito';
  const [plano] = await tx.select({ id: planoContas.id }).from(planoContas).where(eq(planoContas.chave, 'taxas_cartao'));
  const [despesa] = await tx
    .insert(titulos)
    .values({
      empresaId: t.empresaId,
      tipo: 'pagar',
      descricao: `${cartao ? 'Taxa da maquininha' : 'Tarifa'} · ${t.descricao}`,
      categoria: cartao ? 'Taxas de cartão' : 'Tarifas bancárias',
      planoContaId: cartao ? plano?.id ?? null : null,
      centroCustoId: t.centroCustoId,
      valor: t.tarifa,
      vencimento: t.pagoEm,
      formaPagamento: 'debito_em_conta',
      status: 'pago',
      pagoEm: t.pagoEm,
      valorPago: t.tarifa,
      contaId: t.contaId,
      origemTipo: 'tarifa_baixa',
      origemId: t.id,
    })
    .returning();
  return despesa;
}

/** No estorno da baixa, a tarifa lançada junto sai também. */
export async function estornarTarifa(tx: Tx, tituloId: string) {
  await tx.update(titulos).set({ status: 'cancelado' }).where(and(eq(titulos.origemTipo, 'tarifa_baixa'), eq(titulos.origemId, tituloId), ne(titulos.status, 'cancelado')));
}
