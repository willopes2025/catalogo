import { BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import type { Tx } from '../db/client';
import { candidaturas, crmContatos, crmEtapas, crmEventos, crmFunis, crmLeads } from '../db/schema';
import { normalizarTelefone, variantesTelefone } from './telefone';

export type EventoCrm =
  | { tipo: 'lead_criado'; leadId: string }
  | { tipo: 'entrou_etapa'; leadId: string; etapaId: string }
  | { tipo: 'mensagem_recebida'; leadId: string; texto: string }
  | { tipo: 'etiqueta_adicionada'; leadId: string; etiqueta: string }
  | { tipo: 'primeira_resposta'; leadId: string; ia: boolean }
  | { tipo: 'formulario_respondido'; leadId: string; formulario: string }
  /** Marcaram um compromisso na Agenda para o lead (entrevista, reunião…), pela equipe ou pela IA. */
  | { tipo: 'lead_agendado'; leadId: string; compromisso: string }
  /** A candidata/consultora assinou o contrato (pelo link do sistema). */
  | { tipo: 'contrato_assinado'; leadId: string }
  /** O contato escreveu (tenha card ou não): é o que acorda o agente de IA. */
  | { tipo: 'conversa_entrada'; conversaId: string };

type Executor = Db | Tx;

/** Lança erro (com o que falta) quando o card não pode entrar na etapa. */
export type TravaEtapa = (
  lead: typeof crmLeads.$inferSelect,
  etapa: typeof crmEtapas.$inferSelect,
  opcoes: { usuarioId?: string | null; origem?: string; autorizado?: boolean },
  db: Db | Tx,
) => Promise<void>;

/** Etapas do funil de recrutamento que espelham a etapa da candidatura. */
const ETAPAS_CANDIDATURA = ['nova', 'contato', 'entrevista', 'documentos', 'aprovada', 'recusada'];

/**
 * Núcleo do CRM: contatos, cards (leads), etapas e linha do tempo.
 * Toda mudança de etapa e todo lead novo avisa quem estiver ouvindo (os gatilhos).
 */
@Injectable()
export class CrmService implements OnApplicationBootstrap {
  private readonly log = new Logger('CRM');
  private ouvintes: ((e: EventoCrm) => void | Promise<void>)[] = [];
  /** Regras que podem impedir um card de entrar numa etapa (ex.: habilitação do recrutamento). */
  private travas: TravaEtapa[] = [];

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Ao subir: candidaturas abertas dos últimos 60 dias que ficaram sem card ganham o card no recrutamento. */
  onApplicationBootstrap() {
    if (process.env.CRM_AUTOMATICO === '0') return;
    setTimeout(() => void this.candidaturasSemCard().catch((e) => this.log.warn(`Candidaturas sem card: ${(e as Error).message}`)), 15_000).unref?.();
  }

  async candidaturasSemCard() {
    const r = await this.db.execute<{ id: string }>(sql`select c.id from candidaturas c where c.etapa not in ('aprovada','recusada') and c.criado_em > now() - interval '60 days' and not exists (select 1 from crm_leads l where l.candidatura_id = c.id)`);
    let n = 0;
    for (const { id } of r.rows) {
      const l = await this.cardDaCandidatura(id);
      if (!l) continue;
      n++;
      // Veio de um pré-cadastro: as respostas entram no histórico e o card vai para "Entrevista".
      const [resp] = (await this.db.execute<{ titulo: string; campos: { id: string; rotulo: string }[]; respostas: Record<string, unknown> }>(sql`select f.titulo, f.campos, r.respostas from formulario_respostas r join formularios f on f.id = r.formulario_id where r.candidatura_id = ${id} order by r.criado_em desc limit 1`)).rows;
      if (resp) {
        const linhas = resp.campos.map((c) => [c.rotulo, resp.respostas[c.id]] as const).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([rot, v]) => `• ${rot}: ${Array.isArray(v) ? v.join(', ') : String(v)}`.slice(0, 400));
        await this.evento(l.id, 'sistema', `📝 Respondeu o formulário "${resp.titulo}":\n${linhas.join('\n')}`);
        const entrevista = await this.etapaAuto('recrutamento', 'entrevista');
        if (entrevista && entrevista.funilId === l.funilId) await this.avancarAte(l.id, entrevista.etapaId).catch(() => undefined);
      }
    }
    if (n) this.log.log(`${n} candidatura(s) sem card ganharam card no recrutamento.`);
    return n;
  }

  registrarTrava(fn: TravaEtapa) {
    this.travas.push(fn);
  }

  ouvir(fn: (e: EventoCrm) => void | Promise<void>) {
    this.ouvintes.push(fn);
  }

  emitir(e: EventoCrm) {
    for (const fn of this.ouvintes) {
      Promise.resolve()
        .then(() => fn(e))
        .catch((err) => this.log.error(`Gatilho falhou (${e.tipo}): ${(err as Error).message}`));
    }
  }

  async funis(somenteAtivos = true) {
    const fs = await this.db.select().from(crmFunis).where(somenteAtivos ? eq(crmFunis.ativo, true) : undefined).orderBy(asc(crmFunis.ordem), asc(crmFunis.nome));
    const es = await this.db.select().from(crmEtapas).orderBy(asc(crmEtapas.ordem));
    return fs.map((f) => ({ ...f, etapas: es.filter((e) => e.funilId === f.id) }));
  }

  /** Funil automático (recrutamento, clientes, revendedoras) e a etapa pela chave. */
  async etapaAuto(tipoFunil: string, chave: string, db: Executor = this.db) {
    const [r] = await db
      .select({ funilId: crmFunis.id, etapaId: crmEtapas.id })
      .from(crmEtapas)
      .innerJoin(crmFunis, eq(crmFunis.id, crmEtapas.funilId))
      .where(and(eq(crmFunis.tipo, tipoFunil), eq(crmEtapas.chave, chave)))
      .orderBy(asc(crmFunis.ordem))
      .limit(1);
    return r ?? null;
  }

  async contatoPorTelefone(telefone: string, db: Executor = this.db) {
    const [c] = await db.select().from(crmContatos).where(inArray(crmContatos.telefone, variantesTelefone(telefone))).limit(1);
    return c ?? null;
  }

  /** Acha pelo telefone (com ou sem o 9) ou cria. Completa nome, e-mail e ficha quando faltam. */
  async garantirContato(d: { telefone: string; nome?: string | null; email?: string | null; pessoaId?: string | null }, db: Executor = this.db) {
    const tel = normalizarTelefone(d.telefone);
    if (!tel) throw new BadRequestException('Telefone inválido para WhatsApp.');
    const ja = await this.contatoPorTelefone(tel, db);
    if (ja) {
      const mudar: Partial<typeof crmContatos.$inferInsert> = {};
      if (d.pessoaId && !ja.pessoaId) mudar.pessoaId = d.pessoaId;
      if (d.email && !ja.email) mudar.email = d.email;
      if (d.nome && (ja.nome === ja.telefone || !ja.nome)) mudar.nome = d.nome;
      if (Object.keys(mudar).length) await db.update(crmContatos).set(mudar).where(eq(crmContatos.id, ja.id));
      return { ...ja, ...mudar };
    }
    const [novo] = await db
      .insert(crmContatos)
      .values({ telefone: tel, nome: d.nome?.trim() || tel, email: d.email ?? null, pessoaId: d.pessoaId ?? null })
      .onConflictDoUpdate({ target: crmContatos.telefone, set: { telefone: tel } })
      .returning();
    return novo;
  }

  async evento(leadId: string, tipo: string, texto: string, usuarioId?: string | null, dados?: unknown, db: Executor = this.db) {
    await db.insert(crmEventos).values({ leadId, tipo, texto, usuarioId: usuarioId ?? null, dados: dados ?? null });
  }

  async criarLead(
    d: {
      funilId: string;
      etapaId?: string | null;
      contatoId: string;
      titulo: string;
      valor?: number;
      origem?: Record<string, string>;
      camposExtras?: Record<string, string>;
      etiquetas?: string[];
      candidaturaId?: string | null;
      pessoaId?: string | null;
      responsavelId?: string | null;
      usuarioId?: string | null;
    },
    db: Executor = this.db,
  ) {
    let etapaId = d.etapaId ?? null;
    const [etapa] = etapaId
      ? await db.select().from(crmEtapas).where(and(eq(crmEtapas.id, etapaId), eq(crmEtapas.funilId, d.funilId)))
      : await db.select().from(crmEtapas).where(eq(crmEtapas.funilId, d.funilId)).orderBy(asc(crmEtapas.ordem)).limit(1);
    if (!etapa) throw new BadRequestException('Etapa não pertence a este funil.');
    etapaId = etapa.id;
    const [l] = await db
      .insert(crmLeads)
      .values({
        funilId: d.funilId,
        etapaId,
        contatoId: d.contatoId,
        titulo: d.titulo.slice(0, 200),
        valor: d.valor ?? 0,
        origem: d.origem ?? {},
        camposExtras: d.camposExtras ?? {},
        etiquetas: d.etiquetas ?? [],
        candidaturaId: d.candidaturaId ?? null,
        pessoaId: d.pessoaId ?? null,
        responsavelId: d.responsavelId ?? null,
        status: etapa.tipo === 'ganho' ? 'ganho' : etapa.tipo === 'perdido' ? 'perdido' : 'aberto',
      })
      .returning();
    await this.evento(l.id, 'sistema', `Card criado em "${etapa.nome}".`, d.usuarioId, null, db);
    const emitir = () => {
      this.emitir({ tipo: 'lead_criado', leadId: l.id });
      this.emitir({ tipo: 'entrou_etapa', leadId: l.id, etapaId: etapa.id });
    };
    // Dentro de transação, os gatilhos só depois de gravar.
    if (db === this.db) emitir();
    else setTimeout(emitir, 50);
    return l;
  }

  /** Lead aberto do contato no funil (para não duplicar cards). */
  async leadAberto(contatoId: string, funilId: string, db: Executor = this.db) {
    const [l] = await db.select().from(crmLeads).where(and(eq(crmLeads.contatoId, contatoId), eq(crmLeads.funilId, funilId), eq(crmLeads.status, 'aberto'))).limit(1);
    return l ?? null;
  }

  async moverLead(leadId: string, etapaId: string, opcoes: { usuarioId?: string | null; motivo?: string | null; origem?: string; autorizado?: boolean } = {}, db: Executor = this.db) {
    const [l] = await db.select().from(crmLeads).where(eq(crmLeads.id, leadId));
    if (!l) throw new NotFoundException('Card não encontrado.');
    if (l.etapaId === etapaId) return l;
    const [e] = await db.select().from(crmEtapas).where(and(eq(crmEtapas.id, etapaId), eq(crmEtapas.funilId, l.funilId)));
    if (!e) throw new BadRequestException('Etapa não pertence ao funil do card.');
    const [antes] = await db.select({ nome: crmEtapas.nome }).from(crmEtapas).where(eq(crmEtapas.id, l.etapaId));
    if (e.tipo === 'perdido' && !opcoes.motivo && opcoes.origem !== 'automatico') throw new BadRequestException('Informe o motivo da perda.');
    for (const t of this.travas) await t(l, e, opcoes, db);
    const status = e.tipo === 'ganho' ? 'ganho' : e.tipo === 'perdido' ? 'perdido' : 'aberto';
    const [r] = await db
      .update(crmLeads)
      .set({ etapaId, status, entrouNaEtapaEm: new Date(), atualizadoEm: new Date(), ...(e.tipo === 'perdido' ? { motivoPerda: opcoes.motivo ?? null } : {}) })
      .where(eq(crmLeads.id, leadId))
      .returning();
    await this.evento(leadId, 'etapa', `De "${antes?.nome ?? '?'}" para "${e.nome}"${opcoes.motivo ? `: ${opcoes.motivo}` : ''}${opcoes.origem === 'automatico' ? ' (automático)' : opcoes.origem === 'gatilho' ? ' (gatilho)' : ''}.`, opcoes.usuarioId, null, db);
    // Recrutamento: a candidatura acompanha (a aprovação tem fluxo próprio, que cria a revendedora).
    if (l.candidaturaId && e.chave && ETAPAS_CANDIDATURA.includes(e.chave) && e.chave !== 'aprovada') {
      await db.update(candidaturas).set({ etapa: e.chave, atualizadoEm: new Date(), ...(e.chave === 'recusada' ? { motivoRecusa: opcoes.motivo ?? null } : {}) }).where(eq(candidaturas.id, l.candidaturaId));
    }
    if (db === this.db) this.emitir({ tipo: 'entrou_etapa', leadId, etapaId });
    else setTimeout(() => this.emitir({ tipo: 'entrou_etapa', leadId, etapaId }), 50);
    return r;
  }

  /**
   * Card do recrutamento para a candidatura: liga a um card aberto da pessoa no recrutamento (ex.: chegou pelo
   * WhatsApp) ou cria um. Devolve o card (ou null quando o telefone não serve para WhatsApp).
   */
  async cardDaCandidatura(candidaturaId: string, o: { responsavelId?: string | null; contatoId?: string | null } = {}) {
    try {
      const [c] = await this.db.select().from(candidaturas).where(eq(candidaturas.id, candidaturaId));
      if (!c) return null;
      const alvo = await this.etapaAuto('recrutamento', c.etapa);
      if (!alvo) return null;
      const [ja] = await this.db.select().from(crmLeads).where(eq(crmLeads.candidaturaId, c.id));
      if (ja) return ja;
      // A candidata é quem está no telefone que ela digitou. O link pode ter ido pela conversa de outra pessoa
      // (ex.: a amiga ou o marido passou o link): se ela já tem card pelo próprio WhatsApp, é esse card que vale.
      const doTelefone = c.telefone ? await this.contatoPorTelefone(normalizarTelefone(c.telefone) ?? c.telefone) : null;
      // O contato de quem mandou o link só entra quando a candidata não informou telefone.
      const candidatos = [...new Set([doTelefone?.id, c.telefone ? null : o.contatoId].filter((x): x is string => !!x))];
      for (const contatoId of candidatos) {
        const [doWhats] = await this.db.select().from(crmLeads).where(and(eq(crmLeads.contatoId, contatoId), eq(crmLeads.funilId, alvo.funilId), eq(crmLeads.status, 'aberto'), sql`${crmLeads.candidaturaId} is null`)).limit(1);
        if (doWhats) {
          const [l] = await this.db.update(crmLeads).set({ candidaturaId: c.id }).where(eq(crmLeads.id, doWhats.id)).returning();
          return l;
        }
      }
      // Card novo: no contato do telefone dela (e não no de quem mandou o link).
      const contato = doTelefone ?? (o.contatoId && !c.telefone ? { id: o.contatoId } : await this.garantirContato({ telefone: c.telefone, nome: c.nome, email: c.email }));
      // Card que nasceu da conversa no funil fixo do número (ex.: Clientes da loja): vai para o recrutamento,
      // em vez de a pessoa ficar com dois cards.
      const [daConversa] = await this.db
        .select({ id: crmLeads.id })
        .from(crmLeads)
        .innerJoin(crmFunis, eq(crmFunis.id, crmLeads.funilId))
        .where(and(eq(crmLeads.contatoId, contato.id), eq(crmLeads.status, 'aberto'), sql`${crmLeads.candidaturaId} is null`, sql`${crmLeads.pessoaId} is null`, sql`${crmFunis.tipo} <> 'revendedoras'`, sql`${crmLeads.origem}->>'utm_source' = 'whatsapp'`))
        .orderBy(sql`${crmLeads.criadoEm} desc`)
        .limit(1);
      if (daConversa) {
        await this.mudarFunil(daConversa.id, alvo.funilId, alvo.etapaId, { motivo: 'pré-cadastro de candidata' });
        const [l] = await this.db.update(crmLeads).set({ candidaturaId: c.id }).where(eq(crmLeads.id, daConversa.id)).returning();
        return l;
      }
      const extrasContato = Object.fromEntries(Object.entries({ CPF: c.cpf, Cidade: c.cidade, UF: c.uf, Instagram: c.instagram }).filter(([, v]) => v)) as Record<string, string>;
      if (Object.keys(extrasContato).length) await this.db.execute(sql`update crm_contatos set campos_extras = ${JSON.stringify(extrasContato)}::jsonb || campos_extras where id = ${contato.id}`);
      return await this.criarLead({
        funilId: alvo.funilId,
        etapaId: alvo.etapaId,
        contatoId: contato.id,
        titulo: `${c.nome}${c.cidade ? ` · ${c.cidade}` : ''}`,
        origem: c.origem as Record<string, string>,
        candidaturaId: c.id,
        responsavelId: o.responsavelId ?? null,
        camposExtras: Object.fromEntries(Object.entries({ 'Modelo de interesse': c.modeloInteresse, 'Experiência com vendas': c.experiencia, 'Como conheceu': c.comoConheceu, 'Indicada por': c.indicadaPor }).filter(([, v]) => v)) as Record<string, string>,
      });
    } catch (e) {
      // Telefone inválido para WhatsApp etc.: a candidatura fica, só sem card.
      this.log.warn(`Candidatura ${candidaturaId} ficou sem card: ${(e as Error).message}`);
      return null;
    }
  }

  /** Funil ativo de um tipo (recrutamento | clientes | revendedoras), o primeiro pela ordem. */
  async funilDoTipo(tipo: string) {
    const [f] = await this.db.select().from(crmFunis).where(and(eq(crmFunis.tipo, tipo), eq(crmFunis.ativo, true))).orderBy(asc(crmFunis.ordem)).limit(1);
    return f ?? null;
  }

  /** Etapa do funil pela chave ou pelo nome (sem diferenciar acento nem maiúscula). */
  async etapaPorNome(funilId: string, nomeOuChave: string) {
    const norm = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const alvo = norm(nomeOuChave);
    if (!alvo) return null;
    const es = await this.db.select().from(crmEtapas).where(eq(crmEtapas.funilId, funilId)).orderBy(asc(crmEtapas.ordem));
    return es.find((e) => e.chave && norm(e.chave) === alvo) ?? es.find((e) => norm(e.nome) === alvo) ?? es.find((e) => norm(e.nome).includes(alvo) || alvo.includes(norm(e.nome))) ?? null;
  }

  /** Leva o card para outro funil (etapa escolhida ou a primeira). Fica registrado na linha do tempo. */
  async mudarFunil(leadId: string, funilId: string, etapaId?: string | null, opcoes: { usuarioId?: string | null; motivo?: string | null; origem?: string } = {}) {
    const [l] = await this.db.select().from(crmLeads).where(eq(crmLeads.id, leadId));
    if (!l) throw new NotFoundException('Card não encontrado.');
    if (l.funilId === funilId) return etapaId ? this.moverLead(leadId, etapaId, opcoes) : l;
    const [e] = etapaId
      ? await this.db.select().from(crmEtapas).where(and(eq(crmEtapas.id, etapaId), eq(crmEtapas.funilId, funilId)))
      : await this.db.select().from(crmEtapas).where(and(eq(crmEtapas.funilId, funilId), eq(crmEtapas.tipo, 'aberta'))).orderBy(asc(crmEtapas.ordem)).limit(1);
    if (!e) throw new BadRequestException('Etapa não pertence a este funil.');
    for (const t of this.travas) await t(l, e, opcoes, this.db);
    const [deFunil] = await this.db.select({ nome: crmFunis.nome }).from(crmFunis).where(eq(crmFunis.id, l.funilId));
    const [paraFunil] = await this.db.select({ nome: crmFunis.nome }).from(crmFunis).where(eq(crmFunis.id, funilId));
    const status = e.tipo === 'ganho' ? 'ganho' : e.tipo === 'perdido' ? 'perdido' : 'aberto';
    const [r] = await this.db.update(crmLeads).set({ funilId, etapaId: e.id, status, entrouNaEtapaEm: new Date(), atualizadoEm: new Date() }).where(eq(crmLeads.id, leadId)).returning();
    await this.evento(leadId, 'etapa', `Mudou do funil "${deFunil?.nome ?? '?'}" para "${paraFunil?.nome ?? '?'}", etapa "${e.nome}"${opcoes.motivo ? `: ${opcoes.motivo}` : ''}${opcoes.origem === 'ia' ? ' (IA)' : ''}.`, opcoes.usuarioId);
    this.emitir({ tipo: 'entrou_etapa', leadId, etapaId: e.id });
    return r;
  }

  /** Avança o card até a etapa (só para frente: não volta um card que já passou dela). */
  async avancarAte(leadId: string, etapaId: string, opcoes: { usuarioId?: string | null; origem?: string } = {}) {
    const [l] = await this.db.select().from(crmLeads).where(eq(crmLeads.id, leadId));
    if (!l || l.status !== 'aberto' || l.etapaId === etapaId) return false;
    const [atual] = await this.db.select().from(crmEtapas).where(eq(crmEtapas.id, l.etapaId));
    const [alvo] = await this.db.select().from(crmEtapas).where(and(eq(crmEtapas.id, etapaId), eq(crmEtapas.funilId, l.funilId)));
    if (!alvo || alvo.tipo !== 'aberta' || (atual && atual.ordem >= alvo.ordem)) return false;
    await this.moverLead(leadId, etapaId, { ...opcoes, origem: opcoes.origem ?? 'automatico' });
    return true;
  }

  async adicionarEtiqueta(leadId: string, etiqueta: string, usuarioId?: string | null) {
    const e = etiqueta.trim().slice(0, 40);
    if (!e) return;
    const [l] = await this.db.select({ etiquetas: crmLeads.etiquetas }).from(crmLeads).where(eq(crmLeads.id, leadId));
    if (!l || l.etiquetas.includes(e)) return;
    await this.db.update(crmLeads).set({ etiquetas: [...l.etiquetas, e], atualizadoEm: new Date() }).where(eq(crmLeads.id, leadId));
    await this.evento(leadId, 'campo', `Etiqueta "${e}" adicionada.`, usuarioId);
    this.emitir({ tipo: 'etiqueta_adicionada', leadId, etiqueta: e });
  }

  async tocarInteracao(contatoId: string) {
    await this.db.update(crmLeads).set({ ultimaInteracaoEm: new Date() }).where(and(eq(crmLeads.contatoId, contatoId), eq(crmLeads.status, 'aberto')));
  }

  /**
   * Funil em que nasce o card de quem escreveu sem card aberto. Se o número entra no Recrutamento mas a pessoa
   * já é revendedora (ou já foi aprovada ali), não vira "Nova candidata" de novo: vai para o funil das revendedoras.
   */
  async funilDeEntrada(contato: { id: string; pessoaId?: string | null }, funilEntradaId: string): Promise<string | null> {
    const [f] = await this.db.select({ tipo: crmFunis.tipo }).from(crmFunis).where(eq(crmFunis.id, funilEntradaId));
    if (f?.tipo !== 'recrutamento') return funilEntradaId;
    const r = await this.db.execute<{ ja: boolean }>(sql`
      select (
        exists (select 1 from pessoas where id = ${contato.pessoaId ?? null}::uuid and tipo = 'representante')
        or exists (select 1 from crm_leads where contato_id = ${contato.id} and funil_id = ${funilEntradaId} and status = 'ganho')
      ) as ja`);
    const ja = r.rows[0]?.ja;
    if (!ja) return funilEntradaId;
    return (await this.funilDoTipo('revendedoras'))?.id ?? null;
  }

  async leadsAbertosDoContato(contatoId: string) {
    return this.db.select().from(crmLeads).where(and(eq(crmLeads.contatoId, contatoId), eq(crmLeads.status, 'aberto')));
  }

  /** Dados para preencher {{nome}}, {{primeiro_nome}}, {{etapa}}… numa mensagem. */
  async dadosDoLead(leadId: string) {
    const r = await this.db.execute<{ nome: string; telefone: string; etapa: string; funil: string; titulo: string; extrasLead: Record<string, string>; extrasContato: Record<string, string> }>(sql`
      select c.nome, c.telefone, e.nome as etapa, f.nome as funil, l.titulo, l.campos_extras as "extrasLead", c.campos_extras as "extrasContato"
      from crm_leads l join crm_contatos c on c.id = l.contato_id join crm_etapas e on e.id = l.etapa_id join crm_funis f on f.id = l.funil_id
      where l.id = ${leadId}`);
    return r.rows[0] ?? null;
  }
}
