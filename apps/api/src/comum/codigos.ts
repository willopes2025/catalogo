import { randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';

/** EAN-13 com prefixo interno 200 (uso restrito da loja). Mantido para os códigos que já foram gerados assim. */
export function ean13Interno(seq: number): string {
  const base = `200${String(seq).padStart(9, '0')}`.slice(0, 12);
  const soma = [...base].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  return base + ((10 - (soma % 10)) % 10);
}

/** Dígito verificador do EAN-8 (pesos 3,1,3,1,3,1,3 nos 7 primeiros). */
export function digitoEan8(sete: string) {
  const soma = [...sete].reduce((a, d, i) => a + Number(d) * (i % 2 ? 1 : 3), 0);
  return String((10 - (soma % 10)) % 10);
}

export function ean8Valido(c: string) {
  return /^\d{8}$/.test(c) && digitoEan8(c.slice(0, 7)) === c[7];
}

/**
 * Código para peça que chega sem código: EAN-8 de 8 números, como o Jueri gera (ex.: 85231689).
 * Curto, cabe nas etiquetas pequenas da Argox e o leitor lê igual aos antigos. Sorteado e conferido para não repetir.
 */
export async function proximoCodigoInterno(db: Db | Tx): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const sete = String(randomInt(1_000_000, 10_000_000));
    const codigo = sete + digitoEan8(sete);
    const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from produtos where codigo_barras = ${codigo}`);
    if (!r.rows[0]?.n) return codigo;
  }
  throw new Error('Não foi possível sortear um código de barras livre.');
}
