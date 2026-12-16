import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../comum/db.module';
import type { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { crmCanais } from '../db/schema';

/**
 * Número de WhatsApp que manda as mensagens automáticas do sistema.
 * Financeiro (comprovante, boleto, cobrança, acerto): o número escolhido em Configurações › Avisos e regras.
 * Sem escolha, ou se o número foi desligado: o primeiro número ativo que não é o oficial (como era antes).
 */
export async function canalDeEnvio(db: Db, config: ConfiguracoesService, finalidade: 'financeiro' | 'geral' = 'geral'): Promise<string | null> {
  const cs = await db.select({ id: crmCanais.id, tipo: crmCanais.tipo }).from(crmCanais).where(and(eq(crmCanais.ativo, true), isNull(crmCanais.excluidoEm))).orderBy(asc(crmCanais.criadoEm));
  if (finalidade === 'financeiro') {
    const id = (await config.ler('whatsapp_envios')).financeiroCanalId;
    if (id && cs.some((c) => c.id === id)) return id;
  }
  return (cs.find((c) => c.tipo !== 'oficial' && c.tipo !== 'instagram') ?? cs.find((c) => c.tipo !== 'instagram'))?.id ?? null;
}
