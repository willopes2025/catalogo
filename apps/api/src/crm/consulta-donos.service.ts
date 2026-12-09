import { BadRequestException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { configuracoes, crmMensagens, iaConsultas, iaLicoes } from '../db/schema';
import { CanaisService } from './canais.service';
import type { MensagemEntrada } from './whatsapp/tipos';

const CHAVE = 'ia_consulta_donos';

export interface Dono {
  nome: string;
  telefone: string;
}

export interface ConfigConsulta {
  ativo: boolean;
  donos: Dono[];
  /** Minutos esperando a resposta antes de passar a conversa para a equipe. */
  esperaMin: number;
}

const PADRAO: ConfigConsulta = { ativo: false, donos: [], esperaMin: 30 };

/** Chave para comparar telefones brasileiros com ou sem o 55 e com ou sem o 9 do celular. */
export function chaveTelefone(t: string | null | undefined) {
  let d = (t ?? '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11 && d[2] === '9') d = d.slice(0, 2) + d.slice(3);
  return d;
}

const SIM = /^\s*(sim|s|pode|pode sim|ok|okay|isso|claro|guarda|guardar|yes|👍)(?![\p{L}\p{N}])/iu;
const NAO = /^\s*(n[aã]o|nao|n|nem|melhor n[aã]o|no)(?![\p{L}\p{N}])/iu;

/**
 * A IA pergunta aos donos (pelo WhatsApp, do mesmo número em que a cliente está falando) quando não sabe responder.
 * A primeira resposta de um dono volta para a cliente; depois a IA pergunta a esse dono se pode guardar a resposta
 * como aprendizado. Sem resposta no prazo, a conversa vai para a equipe, como antes.
 */
@Injectable()
export class ConsultaDonosService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Dúvidas da IA');
  private relogio?: NodeJS.Timeout;
  /** O agente registra aqui como responder a cliente com a resposta do dono. */
  aoResponder?: (conversaId: string, consulta: typeof iaConsultas.$inferSelect) => Promise<void>;
  /** O agente registra aqui o que fazer quando ninguém responde no prazo. */
  aoExpirar?: (conversaId: string, consulta: typeof iaConsultas.$inferSelect) => Promise<void>;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly canais: CanaisService,
  ) {}

  onModuleInit() {
    this.canais.interceptarEntrada((c, m) => this.receber(c.id, m));
    this.relogio = setInterval(() => void this.varrer().catch((e) => this.log.warn(`Prazo das dúvidas: ${(e as Error).message}`)), Number(process.env.IA_CONSULTA_VARREDURA_MS ?? 60_000));
    this.relogio.unref?.();
  }

  onModuleDestroy() {
    if (this.relogio) clearInterval(this.relogio);
  }

  async config(): Promise<ConfigConsulta> {
    const [c] = await this.db.select().from(configuracoes).where(eq(configuracoes.chave, CHAVE));
    return { ...PADRAO, ...((c?.valor as Partial<ConfigConsulta>) ?? {}) };
  }

  async salvarConfig(d: ConfigConsulta) {
    const donos = d.donos.map((x) => ({ nome: x.nome.trim(), telefone: x.telefone.replace(/\D/g, '') })).filter((x) => x.nome && chaveTelefone(x.telefone).length >= 10);
    if (d.ativo && !donos.length) throw new BadRequestException('Cadastre pelo menos um WhatsApp para receber as dúvidas.');
    const v: ConfigConsulta = { ativo: d.ativo, donos, esperaMin: Math.max(1, Math.min(240, Math.round(d.esperaMin || 30))) };
    await this.db.insert(configuracoes).values({ chave: CHAVE, valor: v }).onConflictDoUpdate({ target: configuracoes.chave, set: { valor: v, atualizadoEm: new Date() } });
    return v;
  }

  /** A dúvida desta conversa que ainda espera resposta (se houver). */
  async pendente(conversaId: string) {
    const [c] = await this.db.select().from(iaConsultas).where(and(eq(iaConsultas.conversaId, conversaId), eq(iaConsultas.status, 'aguardando'))).orderBy(desc(iaConsultas.criadoEm)).limit(1);
    return c ?? null;
  }

  async listar(limite = 50) {
    return this.db.select().from(iaConsultas).orderBy(desc(iaConsultas.criadoEm)).limit(limite);
  }

  /** Manda a dúvida aos donos. Devolve null se não deu para mandar a ninguém (aí a conversa vai para a equipe). */
  async perguntar(d: { conversaId: string; canalId: string; funcao: string | null; pergunta: string; perguntaCliente: string | null; cliente: string }) {
    const cfg = await this.config();
    if (!cfg.ativo || !cfg.donos.length) return null;
    const [c] = await this.db
      .insert(iaConsultas)
      .values({ conversaId: d.conversaId, canalId: d.canalId, funcao: d.funcao, pergunta: d.pergunta.slice(0, 1500), perguntaCliente: d.perguntaCliente?.slice(0, 800) ?? null, prazo: new Date(Date.now() + this.esperaMs(cfg)) })
      .returning();
    const texto = [
      `❓ *Dúvida do assistente* · #P${c.numero}`,
      `Cliente: ${d.cliente}`,
      d.perguntaCliente ? `Ela perguntou: "${d.perguntaCliente.slice(0, 500)}"` : '',
      `Preciso saber: ${d.pergunta}`,
      '',
      `Responda esta mensagem com a resposta (ou comece com #P${c.numero}). Se ninguém responder em ${cfg.esperaMin} min, passo para a equipe.`,
    ]
      .filter((l, i) => l || i > 3)
      .join('\n');
    const ids: string[] = [];
    for (const dono of cfg.donos) {
      try {
        ids.push(await this.canais.enviarDireto(d.canalId, dono.telefone, texto));
      } catch (e) {
        this.log.warn(`Dúvida #P${c.numero}: não foi para ${dono.nome} (${(e as Error).message})`);
      }
    }
    if (!ids.length) {
      await this.db.update(iaConsultas).set({ status: 'expirada' }).where(eq(iaConsultas.id, c.id));
      return null;
    }
    const [atual] = await this.db.update(iaConsultas).set({ idsExternos: ids }).where(eq(iaConsultas.id, c.id)).returning();
    await this.nota(d.conversaId, `🤖 A IA perguntou aos donos (#P${c.numero}): ${d.pergunta}`);
    return atual;
  }

  private esperaMs(cfg: ConfigConsulta) {
    return cfg.esperaMin * (process.env.IA_CONSULTA_MS_POR_MIN ? Number(process.env.IA_CONSULTA_MS_POR_MIN) : 60_000);
  }

  private async nota(conversaId: string, texto: string) {
    await this.db.insert(crmMensagens).values({ conversaId, direcao: 'interna', tipo: 'texto', texto, status: 'interna', ia: true });
  }

  /** Mensagem de um dono no número: é resposta a uma dúvida (ou ao "posso guardar?")? */
  private async receber(canalId: string, m: MensagemEntrada) {
    const cfg = await this.config();
    const chave = chaveTelefone(m.telefone);
    const dono = cfg.donos.find((x) => chaveTelefone(x.telefone) === chave);
    if (!dono) return false;
    const texto = (m.texto ?? '').trim();
    let c: typeof iaConsultas.$inferSelect | undefined;
    if (m.citaIdExterno) [c] = await this.db.select().from(iaConsultas).where(sql`${iaConsultas.idsExternos} @> ${JSON.stringify([m.citaIdExterno])}::jsonb`).limit(1);
    const cod = texto.match(/#\s*P\s*(\d+)/i);
    if (!c && cod) [c] = await this.db.select().from(iaConsultas).where(eq(iaConsultas.numero, Number(cod[1]))).limit(1);
    // Sem citar nem código: a dúvida mais recente deste número que ainda espera algo (resposta ou o "posso guardar?").
    // (o "posso guardar?" só conta para quem respondeu; para os outros donos, só dúvida ainda aberta).
    if (!c) {
      const candidatas = await this.db
        .select()
        .from(iaConsultas)
        .where(and(eq(iaConsultas.canalId, canalId), gte(iaConsultas.criadoEm, new Date(Date.now() - 24 * 3600_000)), sql`(${iaConsultas.status} = 'aguardando' or ${iaConsultas.aprendizado} = 'perguntado')`))
        .orderBy(desc(iaConsultas.criadoEm))
        .limit(10);
      c = candidatas.find((x) => x.status === 'aguardando' || (x.aprendizado === 'perguntado' && x.respondidoPor === dono.nome));
    }
    if (!c) return false; // mensagem comum do dono: segue o fluxo normal do CRM
    const semCodigo = texto.replace(/#\s*P\s*\d+/i, '').trim();
    if (c.status === 'aguardando' || (c.status === 'expirada' && !c.resposta)) {
      if (!semCodigo) return true;
      return this.responder(c, dono, semCodigo, canalId, m.telefone);
    }
    // O "posso guardar?" foi só para quem respondeu.
    if (c.aprendizado === 'perguntado' && c.respondidoPor === dono.nome) {
      if (SIM.test(semCodigo)) {
        const [l] = await this.db.insert(iaLicoes).values({ funcao: c.funcao, quando: c.pergunta.slice(0, 400), resposta: (c.resposta ?? '').slice(0, 1200), status: 'ativa', origem: 'dono', conversaId: c.conversaId }).returning();
        await this.db.update(iaConsultas).set({ aprendizado: 'sim', licaoId: l.id }).where(eq(iaConsultas.id, c.id));
        await this.enviar(canalId, m.telefone, `✅ Guardado. Nas próximas vezes eu já respondo isso sozinha. (#P${c.numero})`);
        return true;
      }
      if (NAO.test(semCodigo)) {
        await this.db.update(iaConsultas).set({ aprendizado: 'nao' }).where(eq(iaConsultas.id, c.id));
        await this.enviar(canalId, m.telefone, `Combinado, não guardei. Se aparecer de novo, eu pergunto. (#P${c.numero})`);
        return true;
      }
      await this.enviar(canalId, m.telefone, `Só para confirmar: posso guardar essa resposta para as próximas vezes? Responda *SIM* ou *NÃO*. (#P${c.numero})`);
      return true;
    }
    await this.enviar(canalId, m.telefone, `Essa dúvida (#P${c.numero}) já foi respondida${c.respondidoPor ? ` por ${c.respondidoPor}` : ''}. Obrigada!`);
    return true;
  }

  private async enviar(canalId: string, telefone: string, texto: string) {
    await this.canais.enviarDireto(canalId, telefone, texto).catch((e) => this.log.warn(`Aviso ao dono não saiu: ${(e as Error).message}`));
  }

  private async responder(c: typeof iaConsultas.$inferSelect, dono: Dono, resposta: string, canalId: string, telefone: string) {
    const noPrazo = c.status === 'aguardando';
    const [r] = await this.db
      .update(iaConsultas)
      .set({ status: 'respondida', resposta: resposta.slice(0, 2000), respondidoPor: dono.nome, respondidoEm: new Date(), aprendizado: 'perguntado' })
      .where(and(eq(iaConsultas.id, c.id), inArray(iaConsultas.status, ['aguardando', 'expirada'])))
      .returning();
    if (!r) {
      await this.enviar(canalId, telefone, `Essa dúvida (#P${c.numero}) já foi respondida. Obrigada!`);
      return true;
    }
    await this.nota(c.conversaId, `💡 ${dono.nome} respondeu a dúvida #P${c.numero}${noPrazo ? '' : ' (depois do prazo)'}: ${resposta}`);
    if (noPrazo && this.aoResponder) {
      await this.aoResponder(c.conversaId, r).catch((e) => this.log.warn(`Dúvida #P${c.numero}: resposta à cliente falhou (${(e as Error).message})`));
    }
    const cfg = await this.config();
    for (const outro of cfg.donos) {
      if (chaveTelefone(outro.telefone) === chaveTelefone(telefone)) continue;
      await this.enviar(canalId, outro.telefone, `✅ A dúvida #P${c.numero} foi respondida por ${dono.nome}: ${resposta.slice(0, 300)}`);
    }
    await this.enviar(
      canalId,
      telefone,
      `${noPrazo ? 'Obrigada! Já respondi a cliente.' : 'Obrigada! Como passou do prazo, a conversa já estava com a equipe: deixei a sua resposta anotada lá.'}\n\nPosso guardar essa resposta para as próximas vezes? Responda *SIM* ou *NÃO*. (#P${c.numero})`,
    );
    return true;
  }

  /** Dúvidas sem resposta no prazo: a conversa vai para a equipe. */
  async varrer() {
    const vencidas = await this.db.update(iaConsultas).set({ status: 'expirada' }).where(and(eq(iaConsultas.status, 'aguardando'), lt(iaConsultas.prazo, new Date()))).returning();
    for (const c of vencidas) {
      await this.nota(c.conversaId, `⏱ Ninguém respondeu a dúvida #P${c.numero} no prazo.`);
      if (this.aoExpirar) await this.aoExpirar(c.conversaId, c).catch((e) => this.log.warn(`Dúvida #P${c.numero}: ${(e as Error).message}`));
    }
    return vencidas.length;
  }
}
