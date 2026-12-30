import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { maquininhas, planoContas, titulos } from '../db/schema';

/**
 * Taxa prevista da maquininha: na venda, cada recebível de cartão (ou Pix por QR) ganha uma despesa
 * "Taxas de cartão" com o valor calculado pela taxa cadastrada. Ela fica em Contas a pagar no mesmo vencimento
 * do recebível (o Pix já nasce pago). Quando o depósito é conciliado, a prevista sai e entra a taxa real
 * (diferença entre o que caiu e o valor da venda). Ligação: origemTipo 'taxa_maquininha', origemId = recebível.
 */
export const ORIGEM_TAXA = 'taxa_maquininha';

export type Maquininha = typeof maquininhas.$inferSelect;

export async function acharMaquininha(db: Db | Tx, nome: string | null | undefined): Promise<Maquininha | null> {
  const n = nome?.trim();
  if (!n) return null;
  const [m] = await db.select().from(maquininhas).where(sql`lower(${maquininhas.nome}) = ${n.toLowerCase()}`).limit(1);
  return m ?? null;
}

/** Taxa (pontos-base) da maquininha para a forma e o número de parcelas da venda. */
export function taxaDa(m: Maquininha | null, forma: string, parcelas = 1): number {
  if (!m) return 0;
  if (forma === 'debito') return m.taxaDebitoPb;
  if (forma === 'pix') return m.taxaPixPb;
  if (forma !== 'credito') return 0;
  const tabela = (m.antecipacao ? m.taxasAntecipadoPb : m.taxasCreditoPb) ?? [];
  const n = Math.min(Math.max(1, parcelas), 12);
  // Sem a taxa daquele número de parcelas, usa a maior anterior preenchida (ex.: só cadastrou até 6x).
  for (let i = n - 1; i >= 0; i--) if (Number.isFinite(tabela[i]) && tabela[i] > 0) return tabela[i];
  return 0;
}

/** Em quantos dias cai a parcela `i` (0 = primeira); null = usar a regra geral. */
export function prazoDa(m: Maquininha | null, forma: string, i: number): number | null {
  if (!m) return null;
  if (forma === 'debito') return m.prazoDebitoDias;
  if (forma === 'credito') return m.antecipacao ? m.prazoAntecipacaoDias : m.prazoCreditoDias * (i + 1);
  return null;
}

async function planoTaxas(tx: Tx) {
  const [p] = await tx.select({ id: planoContas.id }).from(planoContas).where(eq(planoContas.chave, 'taxas_cartao'));
  return p?.id ?? null;
}

/** Lança a taxa prevista de um recebível de cartão ou Pix. */
export async function lancarTaxaPrevista(tx: Tx, r: typeof titulos.$inferSelect, m: Maquininha, taxaPb: number) {
  const valor = Math.round((r.valor * taxaPb) / 10000);
  if (valor <= 0) return null;
  const pago = r.status === 'pago';
  const [t] = await tx
    .insert(titulos)
    .values({
      empresaId: r.empresaId,
      tipo: 'pagar',
      descricao: `Taxa ${m.nome} (${(taxaPb / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%) · ${r.descricao}`.slice(0, 250),
      categoria: 'Taxas de cartão',
      planoContaId: await planoTaxas(tx),
      centroCustoId: r.centroCustoId,
      valor,
      vencimento: r.vencimento,
      formaPagamento: 'debito_em_conta',
      status: pago ? 'pago' : 'aberto',
      pagoEm: pago ? r.pagoEm : null,
      valorPago: pago ? valor : null,
      contaId: pago ? r.contaId : null,
      origemTipo: ORIGEM_TAXA,
      origemId: r.id,
    })
    .returning();
  return t;
}

/** O depósito chegou com a taxa real: a prevista sai (a real é lançada por quem concilia). */
export async function cancelarTaxaPrevista(tx: Db | Tx, recebiveis: string[]) {
  if (!recebiveis.length) return;
  await tx.update(titulos).set({ status: 'cancelado' }).where(and(eq(titulos.origemTipo, ORIGEM_TAXA), inArray(titulos.origemId, recebiveis), eq(titulos.status, 'aberto')));
}

/** Baixa sem a taxa informada: vale a prevista, paga na mesma data e conta do recebimento. */
export async function confirmarTaxaPrevista(tx: Tx, r: { id: string; pagoEm: string | null; contaId: string | null }) {
  await tx
    .update(titulos)
    .set({ status: 'pago', pagoEm: r.pagoEm, valorPago: sql`${titulos.valor}`, contaId: r.contaId })
    .where(and(eq(titulos.origemTipo, ORIGEM_TAXA), eq(titulos.origemId, r.id), eq(titulos.status, 'aberto')));
}

/** A venda (ou a forma de pagamento) foi cancelada: a taxa prevista também, mesmo a do Pix, que já nasce paga. */
export async function cancelarTaxasDosRecebiveis(tx: Db | Tx, recebiveis: string[]) {
  if (!recebiveis.length) return;
  await tx.update(titulos).set({ status: 'cancelado' }).where(and(eq(titulos.origemTipo, ORIGEM_TAXA), inArray(titulos.origemId, recebiveis), ne(titulos.status, 'cancelado')));
}

/** Estorno da baixa: o recebível volta a ficar em aberto e a taxa prevista volta junto. */
export async function reabrirTaxaPrevista(tx: Tx, recebivel: string) {
  await tx
    .update(titulos)
    .set({ status: 'aberto', pagoEm: null, valorPago: null, contaId: null })
    .where(and(eq(titulos.origemTipo, ORIGEM_TAXA), eq(titulos.origemId, recebivel), ne(titulos.status, 'aberto')));
}

/** Taxa prevista em aberto de cada recebível (para a tela de conciliação mostrar o líquido esperado). */
export async function taxasPrevistas(db: Db | Tx, recebiveis: string[]): Promise<Map<string, number>> {
  if (!recebiveis.length) return new Map();
  const r = await db.select({ origemId: titulos.origemId, valor: titulos.valor }).from(titulos).where(and(eq(titulos.origemTipo, ORIGEM_TAXA), inArray(titulos.origemId, recebiveis), eq(titulos.status, 'aberto')));
  return new Map(r.map((x) => [x.origemId!, x.valor]));
}

/** Tarifa já conhecida em reais (marketplace): fica prevista junto do recebível da venda, como a taxa da maquininha. */
export async function lancarTarifaDaVenda(tx: Db | Tx, vendaId: string, nome: string, valor: number) {
  if (valor <= 0) return null;
  const [r] = await tx.select().from(titulos).where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.origemId, vendaId), eq(titulos.tipo, 'receber'), ne(titulos.status, 'cancelado'))).limit(1);
  if (!r) return null;
  const [ja] = await tx.select({ id: titulos.id }).from(titulos).where(and(eq(titulos.origemTipo, ORIGEM_TAXA), eq(titulos.origemId, r.id), ne(titulos.status, 'cancelado'))).limit(1);
  if (ja) return ja;
  const [t] = await tx
    .insert(titulos)
    .values({ empresaId: r.empresaId, tipo: 'pagar', descricao: `Tarifa ${nome} · ${r.descricao}`.slice(0, 250), categoria: 'Taxas de cartão', planoContaId: await planoTaxas(tx as Tx), centroCustoId: r.centroCustoId, valor, vencimento: r.vencimento, formaPagamento: 'debito_em_conta', status: 'aberto', origemTipo: ORIGEM_TAXA, origemId: r.id })
    .returning({ id: titulos.id });
  return t;
}
