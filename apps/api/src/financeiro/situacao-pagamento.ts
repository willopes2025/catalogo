import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../comum/db.module';
import { titulos } from '../db/schema';

/**
 * Situação financeira da revendedora para quem monta pedido e maleta:
 * - pendente: tem parcela vencida e não paga (trava a montagem da maleta);
 * - a_vencer: só parcelas futuras em aberto (ex.: acerto parcelado);
 * - em_dia: nada em aberto.
 */
export interface SituacaoPagamento {
  situacao: 'pendente' | 'a_vencer' | 'em_dia';
  vencido: number;
  parcelasVencidas: number;
  vencidoDesde: string | null;
  aVencer: number;
  parcelasAVencer: number;
  proximoVencimento: string | null;
}

const hojeBR = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

export async function situacaoPagamento(db: Db, pessoaIds: string[]): Promise<Map<string, SituacaoPagamento>> {
  const ids = [...new Set(pessoaIds.filter(Boolean))];
  const r = new Map<string, SituacaoPagamento>();
  for (const id of ids) r.set(id, { situacao: 'em_dia', vencido: 0, parcelasVencidas: 0, vencidoDesde: null, aVencer: 0, parcelasAVencer: 0, proximoVencimento: null });
  if (!ids.length) return r;
  const hoje = hojeBR();
  const saldo = sql<number>`greatest(${titulos.valor} - coalesce(${titulos.valorPago}, 0), 0)`;
  const linhas = await db
    .select({
      pessoaId: titulos.pessoaId,
      vencido: sql<number>`coalesce(sum(${saldo}) filter (where ${titulos.vencimento} < ${hoje}::date), 0)::int`,
      parcelasVencidas: sql<number>`count(*) filter (where ${titulos.vencimento} < ${hoje}::date)::int`,
      vencidoDesde: sql<string | null>`min(${titulos.vencimento}) filter (where ${titulos.vencimento} < ${hoje}::date)`,
      aVencer: sql<number>`coalesce(sum(${saldo}) filter (where ${titulos.vencimento} >= ${hoje}::date), 0)::int`,
      parcelasAVencer: sql<number>`count(*) filter (where ${titulos.vencimento} >= ${hoje}::date)::int`,
      proximoVencimento: sql<string | null>`min(${titulos.vencimento}) filter (where ${titulos.vencimento} >= ${hoje}::date)`,
    })
    .from(titulos)
    .where(and(eq(titulos.tipo, 'receber'), inArray(titulos.pessoaId, ids), inArray(titulos.status, ['aberto', 'protestado'])))
    .groupBy(titulos.pessoaId);
  for (const l of linhas) {
    if (!l.pessoaId) continue;
    const situacao = l.parcelasVencidas > 0 ? 'pendente' : l.parcelasAVencer > 0 ? 'a_vencer' : 'em_dia';
    r.set(l.pessoaId, { situacao, vencido: l.vencido, parcelasVencidas: l.parcelasVencidas, vencidoDesde: l.vencidoDesde ? String(l.vencidoDesde).slice(0, 10) : null, aVencer: l.aVencer, parcelasAVencer: l.parcelasAVencer, proximoVencimento: l.proximoVencimento ? String(l.proximoVencimento).slice(0, 10) : null });
  }
  return r;
}
