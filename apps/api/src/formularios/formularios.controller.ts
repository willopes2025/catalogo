import { normalizarTelefone, variantesTelefone } from '../crm/telefone';
import { BadRequestException, Body, Controller, Delete, Get, Inject, Logger, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { and, inArray, desc, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DESTINO_ETIQUETA, DESTINO_TITULO, PAPEIS, TIPOS_CAMPO, calcularNps, gerarSlug, tipoCampoCrm, validarRespostas, type CampoFormulario, type ValorResposta } from '@aritana/regras';
import { DB, type Db } from '../comum/db.module';
import { Permissao, PermissaoAlguma, Publico, Usuario, type UsuarioLogado } from '../comum/auth';
import { opcional, validar } from '../comum/validacao';
import { Limitador } from '../comum/limitador';
import { AuditoriaService } from '../comum/auditoria.service';
import { candidaturaNotas, candidaturas, crmCampos, crmContatos, crmLeads, formularioRascunhos, formularioRespostas, formularios, pessoas } from '../db/schema';
import { MODELOS_FORMULARIO } from './modelos';
import { CrmService } from '../crm/crm.service';

const envios = new Limitador(Number(process.env.FORMULARIO_LIMITE_HORA) || 20, 60 * 60_000, 'Muitas respostas enviadas deste aparelho.');
const rascunhos = new Limitador(400, 60 * 60_000, 'Muitas atualizações deste aparelho.');

const campoSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_]{1,40}$/, 'Identificador do campo inválido'),
    tipo: z.enum(TIPOS_CAMPO),
    rotulo: z.string().trim().min(1, 'Escreva a pergunta').max(300),
    obrigatorio: z.boolean().default(false),
    opcoes: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
    ajuda: opcional(300),
    papel: z.enum(PAPEIS).nullable().optional(),
    destino: z
      .object({ alvo: z.enum(['lead', 'contato']), campo: z.string().trim().min(1, 'Dê um nome ao campo do CRM').max(60) })
      .refine((d) => !d.campo.startsWith('@') || (d.alvo === 'lead' && [DESTINO_TITULO, DESTINO_ETIQUETA].includes(d.campo)), { message: 'Destino do CRM inválido' })
      .nullable()
      .optional(),
  })
  .refine((c) => !['escolha', 'multipla'].includes(c.tipo) || (c.opcoes?.length ?? 0) >= 2, { message: 'Perguntas de escolha precisam de ao menos 2 opções', path: ['opcoes'] });

const formSchema = z
  .object({
    titulo: z.string().trim().min(3).max(150),
    descricao: opcional(1000),
    campos: z.array(campoSchema).min(1, 'Coloque ao menos uma pergunta').max(40),
    acao: z.enum(['nenhuma', 'cliente', 'candidata']).default('nenhuma'),
    funilId: z.string().uuid().nullable().optional(),
    mensagemFinal: opcional(300),
    consentimento: opcional(500),
    ativo: z.boolean().optional(),
    slug: z.string().regex(/^[a-z0-9-]{3,60}$/, 'Endereço: só letras minúsculas, números e hífen').optional(),
  })
  .refine((f) => new Set(f.campos.map((c) => c.id)).size === f.campos.length, { message: 'Há perguntas com o mesmo identificador', path: ['campos'] })
  .refine((f) => f.acao === 'nenhuma' || (f.campos.some((c) => c.papel === 'nome' && c.obrigatorio) && f.campos.some((c) => c.papel === 'telefone' && c.obrigatorio)), {
    message: 'Para cadastrar cliente ou candidata, marque uma pergunta obrigatória como "nome" e outra como "telefone"',
    path: ['acao'],
  });

/** Formulários montados pela equipe: pesquisa de satisfação, cadastro de cliente, inscrição em evento… */
@Controller()
export class FormulariosController {
  private readonly log = new Logger('Formulários');
  constructor(@Inject(DB) private readonly db: Db, private readonly auditoria: AuditoriaService, private readonly crm: CrmService) {}

  private async slugLivre(base: string, id?: string) {
    const raiz = (gerarSlug(base) || 'formulario').slice(0, 50);
    let slug = raiz;
    for (let i = 2; ; i++) {
      const [x] = await this.db.select({ id: formularios.id }).from(formularios).where(eq(formularios.slug, slug));
      if (!x || x.id === id) return slug;
      slug = `${raiz}-${i}`;
    }
  }

  @Get('formularios/modelos')
  @Permissao('formularios', 'ver')
  modelos() {
    return MODELOS_FORMULARIO;
  }

  @Get('formularios')
  @PermissaoAlguma(['formularios', 'ver'], ['crm', 'ver'], ['marketing', 'ver'])
  listar() {
    return this.db
      .select({
        id: formularios.id,
        slug: formularios.slug,
        titulo: formularios.titulo,
        acao: formularios.acao,
        ativo: formularios.ativo,
        criadoEm: formularios.criadoEm,
        // Nome da tabela escrito por extenso: sem join, o Drizzle escreve só "id", que dentro da subconsulta vira r.id (e a contagem dava 0).
        respostas: sql<number>`(select count(*)::int from formulario_respostas r where r.formulario_id = "formularios"."id")`,
        ultima: sql<string | null>`(select max(r.criado_em) from formulario_respostas r where r.formulario_id = "formularios"."id")`,
      })
      .from(formularios)
      .orderBy(desc(formularios.criadoEm));
  }

  @Get('formularios/:id')
  @Permissao('formularios', 'ver')
  async obter(@Param('id', ParseUUIDPipe) id: string) {
    const [f] = await this.db.select().from(formularios).where(eq(formularios.id, id));
    if (!f) throw new NotFoundException('Formulário não encontrado.');
    return f;
  }

  @Post('formularios')
  @Permissao('formularios', 'criar')
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(formSchema, body);
    const slug = d.slug ? await this.slugLivre(d.slug) : await this.slugLivre(d.titulo);
    const campos = await this.garantirCamposCrm(d.campos as CampoFormulario[]);
    const [f] = await this.db.insert(formularios).values({ ...d, campos, slug }).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'formulario', entidadeId: f.id });
    return f;
  }

  @Patch('formularios/:id')
  @Permissao('formularios', 'editar')
  async editar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [atual] = await this.db.select().from(formularios).where(eq(formularios.id, id));
    if (!atual) throw new NotFoundException('Formulário não encontrado.');
    const d = validar(formSchema, { ...atual, descricao: atual.descricao ?? null, mensagemFinal: atual.mensagemFinal ?? null, consentimento: atual.consentimento ?? null, ...(body as object) });
    const slug = d.slug && d.slug !== atual.slug ? await this.slugLivre(d.slug, id) : atual.slug;
    const campos = await this.garantirCamposCrm(d.campos as CampoFormulario[]);
    const [f] = await this.db.update(formularios).set({ ...d, campos, slug, atualizadoEm: new Date() }).where(eq(formularios.id, id)).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'formulario', entidadeId: id });
    return f;
  }

  /** Exclui o formulário e as respostas dele (as candidaturas e clientes que ele abriu continuam no sistema). */
  @Delete('formularios/:id')
  @Permissao('formularios', 'excluir')
  async excluir(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const f = await this.obter(id);
    const [{ n }] = await this.db.select({ n: sql<number>`count(*)::int` }).from(formularioRespostas).where(eq(formularioRespostas.formularioId, id));
    await this.db.delete(formularios).where(eq(formularios.id, id));
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'excluir', entidade: 'formulario', entidadeId: id, dados: { titulo: f.titulo, slug: f.slug, respostas: n } });
    return { ok: true, respostasApagadas: n };
  }

  /** Exclui uma resposta (ex.: teste ou duplicada). */
  @Delete('formularios/:id/respostas/:respostaId')
  @Permissao('formularios', 'excluir')
  async excluirResposta(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Param('respostaId', ParseUUIDPipe) respostaId: string) {
    const r = await this.db.delete(formularioRespostas).where(and(eq(formularioRespostas.id, respostaId), eq(formularioRespostas.formularioId, id))).returning({ id: formularioRespostas.id });
    if (!r.length) throw new NotFoundException('Resposta não encontrada.');
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'excluir', entidade: 'formulario_resposta', entidadeId: respostaId, dados: { formularioId: id } });
    return { ok: true };
  }

  /** Respostas com o resumo das perguntas de escolha e de nota (NPS). */
  @Get('formularios/:id/respostas')
  @Permissao('formularios', 'ver')
  async respostas(@Param('id', ParseUUIDPipe) id: string, @Query('de') de?: string, @Query('ate') ate?: string) {
    const f = await this.obter(id);
    const filtro = [eq(formularioRespostas.formularioId, id)];
    if (de && /^\d{4}-\d{2}-\d{2}$/.test(de)) filtro.push(sql`${formularioRespostas.criadoEm} >= ${de}::date`);
    if (ate && /^\d{4}-\d{2}-\d{2}$/.test(ate)) filtro.push(sql`${formularioRespostas.criadoEm} < ${ate}::date + 1`);
    const linhas = await this.db.select().from(formularioRespostas).where(and(...filtro)).orderBy(desc(formularioRespostas.criadoEm)).limit(5000);
    const resumo = f.campos
      .filter((c) => ['escolha', 'multipla', 'nota'].includes(c.tipo))
      .map((c) => {
        const vals = linhas.map((l) => l.respostas[c.id]).filter((v) => v !== null && v !== undefined);
        if (c.tipo === 'nota') return { campo: c.id, rotulo: c.rotulo, tipo: c.tipo, respostas: vals.length, media: vals.length ? Math.round((vals.reduce((a: number, b) => a + Number(b), 0) / vals.length) * 10) / 10 : null, ...calcularNps(vals.map(Number)) };
        const contagem: Record<string, number> = Object.fromEntries((c.opcoes ?? []).map((o) => [o, 0]));
        for (const v of vals) for (const o of Array.isArray(v) ? v : [v]) contagem[String(o)] = (contagem[String(o)] ?? 0) + 1;
        return { campo: c.id, rotulo: c.rotulo, tipo: c.tipo, respostas: vals.length, contagem };
      });
    return { formulario: f, total: linhas.length, resumo, linhas };
  }

  // ───── Público ─────

  /**
   * Perguntas ligadas a um campo do CRM que ainda não existe: cria o campo personalizado (do card ou do contato) com o
   * tipo que combina com a pergunta. Se já existe, usa o nome exatamente como está cadastrado.
   */
  private async garantirCamposCrm(campos: CampoFormulario[]): Promise<CampoFormulario[]> {
    const saida: CampoFormulario[] = [];
    for (const c of campos) {
      const d = c.destino;
      if (!d || d.campo.startsWith('@')) { saida.push(c); continue; }
      const [ja] = await this.db.select({ nome: crmCampos.nome }).from(crmCampos).where(and(eq(crmCampos.entidade, d.alvo), sql`lower(${crmCampos.nome}) = lower(${d.campo})`));
      if (ja) { saida.push({ ...c, destino: { alvo: d.alvo, campo: ja.nome } }); continue; }
      const [{ ordem }] = await this.db.select({ ordem: sql<number>`coalesce(max(${crmCampos.ordem}),0)+1` }).from(crmCampos).where(eq(crmCampos.entidade, d.alvo));
      await this.db.insert(crmCampos).values({ entidade: d.alvo, nome: d.campo, tipo: tipoCampoCrm(c.tipo), opcoes: ['escolha', 'multipla'].includes(c.tipo) ? (c.opcoes ?? []) : [], ordem }).onConflictDoNothing();
      saida.push(c);
    }
    return saida;
  }

  /** O que cada resposta leva para o card e para o contato (campos personalizados, título e etiquetas). */
  private async destinosDoCrm(campos: CampoFormulario[], valores: Record<string, ValorResposta>) {
    const lead: Record<string, string> = {};
    const contato: Record<string, string> = {};
    const etiquetas: string[] = [];
    let titulo: string | null = null;
    if (!campos.some((c) => c.destino)) return { lead, contato, etiquetas, titulo };
    const defs = new Map((await this.db.select({ entidade: crmCampos.entidade, nome: crmCampos.nome, tipo: crmCampos.tipo }).from(crmCampos)).map((x) => [`${x.entidade}|${x.nome.toLowerCase()}`, x]));
    for (const c of campos) {
      const d = c.destino;
      const v = valores[c.id];
      if (!d || v === null || v === undefined || v === '') continue;
      const lista = Array.isArray(v) ? v.map(String) : [String(v)];
      if (d.campo === DESTINO_TITULO) { titulo = lista.join(' ').trim().slice(0, 200) || null; continue; }
      if (d.campo === DESTINO_ETIQUETA) { for (const x of lista) if (x.trim()) etiquetas.push(x.trim().slice(0, 40)); continue; }
      const def = defs.get(`${d.alvo}|${d.campo.toLowerCase()}`);
      const texto = lista.join(def?.tipo === 'multipla' ? '; ' : ', ').slice(0, 500);
      (d.alvo === 'lead' ? lead : contato)[def?.nome ?? d.campo] = texto;
    }
    return { lead, contato, etiquetas: [...new Set(etiquetas)], titulo };
  }

  private async gravarDestinosNoCrm(leadId: string | null, contatoId: string | null, x: Awaited<ReturnType<FormulariosController['destinosDoCrm']>>) {
    if (leadId && (Object.keys(x.lead).length || x.titulo || x.etiquetas.length)) {
      await this.db
        .update(crmLeads)
        .set({
          ...(Object.keys(x.lead).length ? { camposExtras: sql`${crmLeads.camposExtras} || ${JSON.stringify(x.lead)}::jsonb` } : {}),
          ...(x.titulo ? { titulo: x.titulo } : {}),
          ...(x.etiquetas.length ? { etiquetas: sql`(select coalesce(jsonb_agg(distinct e), '[]'::jsonb) from jsonb_array_elements_text(${crmLeads.etiquetas} || ${JSON.stringify(x.etiquetas)}::jsonb) e)` } : {}),
        })
        .where(eq(crmLeads.id, leadId));
    }
    if (contatoId && Object.keys(x.contato).length) {
      await this.db.update(crmContatos).set({ camposExtras: sql`${crmContatos.camposExtras} || ${JSON.stringify(x.contato)}::jsonb` }).where(eq(crmContatos.id, contatoId));
    }
  }

  @Publico()
  @Get('publico/formularios/:slug')
  async publico(@Param('slug') slug: string) {
    const [f] = await this.db.select().from(formularios).where(and(eq(formularios.slug, slug), eq(formularios.ativo, true)));
    if (!f) throw new NotFoundException('Formulário não encontrado ou encerrado.');
    const { id: _i, acao: _a, criadoEm: _c, atualizadoEm: _u, ...publico } = f;
    // Para onde a resposta vai no CRM é assunto interno: não vai para a página pública.
    return { ...publico, campos: publico.campos.map(({ destino: _d, ...c }) => c) };
  }

  /** Card ligado a esta visita do formulário: pelo link rastreado (?l=card) ou pelo telefone já digitado. */
  private async cardsDaVisita(f: typeof formularios.$inferSelect, l: unknown, valores: Record<string, unknown>) {
    const ids = new Set<string>();
    if (typeof l === 'string' && /^[0-9a-f-]{36}$/i.test(l)) {
      const [x] = await this.db.select({ id: crmLeads.id }).from(crmLeads).where(and(eq(crmLeads.id, l), eq(crmLeads.status, 'aberto')));
      if (x) ids.add(x.id);
    }
    const campoTel = f.campos.find((c) => c.papel === 'telefone');
    const tel = campoTel ? String(valores[campoTel.id] ?? '').replace(/\D/g, '') : '';
    if (tel.length >= 10) {
      const ct = await this.crm.contatoPorTelefone(normalizarTelefone(tel) ?? tel).catch(() => null);
      if (ct) for (const x of await this.crm.leadsAbertosDoContato(ct.id)) ids.add(x.id);
    }
    return [...ids];
  }

  /** Guarda no card o que a pessoa já digitou (ou que abriu / tentou enviar), antes de ela enviar. */
  private async guardarRascunho(f: typeof formularios.$inferSelect, l: unknown, valores: Record<string, unknown>, o: { abriu?: boolean; erro?: string | null }) {
    const limpos = Object.fromEntries(
      f.campos
        .map((c) => [c.id, valores[c.id]] as const)
        .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
        .map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => String(x).slice(0, 200)).slice(0, 20) : typeof v === 'number' ? v : String(v).slice(0, 1000)]),
    );
    for (const leadId of await this.cardsDaVisita(f, l, valores)) {
      const [atual] = await this.db.select().from(formularioRascunhos).where(and(eq(formularioRascunhos.formularioId, f.id), eq(formularioRascunhos.leadId, leadId)));
      if (!atual) {
        await this.db.insert(formularioRascunhos).values({ formularioId: f.id, leadId, valores: limpos, tentativaErro: o.erro ?? null, tentativaEm: o.erro ? new Date() : null }).onConflictDoNothing();
        await this.crm.evento(leadId, 'sistema', `👀 Abriu o formulário "${f.titulo}".`);
        if (o.erro) await this.crm.evento(leadId, 'sistema', `⚠️ Tentou enviar o formulário "${f.titulo}" e não conseguiu: ${o.erro}`);
        continue;
      }
      // Reabriu depois de enviar: começa um rascunho novo.
      const reaberto = o.abriu && atual.enviadoEm;
      await this.db
        .update(formularioRascunhos)
        .set({
          ...(Object.keys(limpos).length || reaberto ? { valores: reaberto ? {} : { ...atual.valores, ...limpos } } : {}),
          ...(o.abriu ? { vezesAberto: atual.vezesAberto + 1, ...(reaberto ? { enviadoEm: null, abertoEm: new Date(), tentativaErro: null } : {}) } : {}),
          ...(o.erro ? { tentativaErro: o.erro, tentativaEm: new Date() } : {}),
          atualizadoEm: new Date(),
        })
        .where(eq(formularioRascunhos.id, atual.id));
      if (o.erro && atual.tentativaErro !== o.erro) await this.crm.evento(leadId, 'sistema', `⚠️ Tentou enviar o formulário "${f.titulo}" e não conseguiu: ${o.erro}`);
    }
  }

  /** Página do formulário avisando que abriu e mandando o que já foi digitado (de tempos em tempos). */
  @Publico()
  @Post('publico/formularios/:slug/rascunho')
  async rascunho(@Param('slug') slug: string, @Body() body: unknown, @Req() req: Request) {
    rascunhos.usar(req.ip ?? '?');
    const corpo = (body ?? {}) as { l?: string; valores?: Record<string, unknown>; abriu?: boolean };
    const [f] = await this.db.select().from(formularios).where(and(eq(formularios.slug, slug), eq(formularios.ativo, true)));
    if (!f) throw new NotFoundException('Formulário não encontrado ou encerrado.');
    await this.guardarRascunho(f, corpo.l, typeof corpo.valores === 'object' && corpo.valores ? corpo.valores : {}, { abriu: !!corpo.abriu }).catch(() => undefined);
    return { ok: true };
  }

  @Publico()
  @Post('publico/formularios/:slug')
  async responder(@Param('slug') slug: string, @Body() body: unknown, @Req() req: Request) {
    envios.usar(req.ip ?? '?');
    const corpo = (body ?? {}) as { respostas?: Record<string, unknown>; consentimento?: boolean; origem?: Record<string, string>; site?: string };
    if (corpo.site) return { ok: true }; // robô preencheu o campo invisível
    const [f] = await this.db.select().from(formularios).where(and(eq(formularios.slug, slug), eq(formularios.ativo, true)));
    if (!f) throw new NotFoundException('Formulário não encontrado ou encerrado.');
    const lVisita = corpo.origem?.l;
    if (f.consentimento && corpo.consentimento !== true) {
      await this.guardarRascunho(f, lVisita, corpo.respostas ?? {}, { erro: 'não marcou a autorização (LGPD)' }).catch(() => undefined);
      throw new BadRequestException({ mensagem: 'É preciso marcar a autorização para enviar.', campos: { consentimento: 'Obrigatório' } });
    }
    const r = validarRespostas(f.campos, corpo.respostas ?? {});
    if (!r.ok) {
      const problemas = Object.entries(r.erros).map(([k, v]) => `${f.campos.find((c) => c.id === k)?.rotulo ?? k}: ${v}`).join('; ');
      await this.guardarRascunho(f, lVisita, corpo.respostas ?? {}, { erro: problemas.slice(0, 300) }).catch(() => undefined);
      throw new BadRequestException({ mensagem: 'Confira as respostas destacadas.', campos: r.erros });
    }
    const origem = Object.fromEntries(Object.entries(corpo.origem ?? {}).filter(([k, v]) => /^(utm_[a-z]+|ref|pagina|l)$/.test(k) && typeof v === 'string').map(([k, v]) => [k, String(v).slice(0, 200)]));
    const porPapel = (p: string) => {
      const c = f.campos.find((x) => x.papel === p);
      const v = c ? r.valores[c.id] : null;
      return typeof v === 'string' && v ? v : null;
    };

    const r2 = await this.db.transaction(async (tx) => {
      let pessoaId: string | null = null;
      let candidaturaId: string | null = null;
      const nome = porPapel('nome');
      const telefone = porPapel('telefone');
      if (f.acao === 'cliente' && nome && telefone) {
        const cpf = porPapel('cpf');
        const [existe] = await tx
          .select({ id: pessoas.id })
          .from(pessoas)
          .where(and(eq(pessoas.tipo, 'cliente'), or(eq(pessoas.telefone1, telefone), cpf ? eq(pessoas.documento, cpf) : sql`false`)))
          .limit(1);
        const dados = Object.fromEntries(Object.entries({ email: porPapel('email'), cidade: porPapel('cidade'), uf: porPapel('uf')?.toUpperCase().slice(0, 2) ?? null }).filter(([, v]) => v));
        if (existe) {
          await tx.update(pessoas).set({ ...dados, consentimentoLgpd: !!f.consentimento || undefined }).where(eq(pessoas.id, existe.id));
          pessoaId = existe.id;
        } else {
          const [p] = await tx
            .insert(pessoas)
            .values({ tipo: 'cliente', tipoDocumento: 'cpf', documento: cpf, nome, telefone1: telefone, ...dados, consentimentoLgpd: !!f.consentimento, observacaoInterna: `Cadastro pelo formulário "${f.titulo}"` })
            .returning({ id: pessoas.id });
          pessoaId = p.id;
        }
      }
      if (f.acao === 'candidata' && nome && telefone) {
        const [aberta] = await tx.select({ id: candidaturas.id }).from(candidaturas).where(and(eq(candidaturas.telefone, telefone), sql`${candidaturas.etapa} not in ('aprovada','recusada')`));
        if (aberta) candidaturaId = aberta.id;
        else {
          const [c] = await tx
            .insert(candidaturas)
            .values({ nome, telefone, email: porPapel('email'), cpf: porPapel('cpf'), cidade: porPapel('cidade'), uf: porPapel('uf')?.toUpperCase().slice(0, 2) ?? null, origem: { ...origem, formulario: f.slug }, consentimentoLgpd: !!f.consentimento })
            .returning({ id: candidaturas.id });
          candidaturaId = c.id;
        }
        await tx.insert(candidaturaNotas).values({ candidaturaId, texto: `Respondeu o formulário "${f.titulo}".` });
      }
      await tx.insert(formularioRespostas).values({ formularioId: f.id, respostas: r.valores, origem, pessoaId, candidaturaId });
      return { ok: true, mensagem: f.mensagemFinal || 'Resposta enviada. Obrigada!', pessoaId, candidaturaId };
    });
    // Respostas no card do lead: pelo link rastreado (?l=<card>, que o sistema põe sozinho quando o link vai pela
    // conversa) e pelo mesmo WhatsApp. Anota tudo o que a pessoa respondeu, liga a candidatura ao card e dispara o gatilho.
    try {
      const alvos = new Map<string, typeof crmLeads.$inferSelect>();
      const rastreado = typeof origem.l === 'string' && /^[0-9a-f-]{36}$/i.test(origem.l) ? origem.l : null;
      const telResp = porPapel('telefone');
      // O link da conversa só vale para o card daquela conversa quando quem respondeu é a dona do WhatsApp.
      // Se o telefone digitado é outro (a amiga ou a parente que recebeu o link repassado), as respostas vão só
      // para o card dela; no card da conversa fica apenas um aviso, sem mexer nos dados nem na etapa.
      let linkDeOutra: typeof crmLeads.$inferSelect | null = null;
      if (rastreado) {
        const [l] = await this.db.select().from(crmLeads).where(and(eq(crmLeads.id, rastreado), eq(crmLeads.status, 'aberto')));
        if (l) {
          const [ctl] = l.contatoId ? await this.db.select({ telefone: crmContatos.telefone }).from(crmContatos).where(eq(crmContatos.id, l.contatoId)) : [];
          const digitado = telResp ? variantesTelefone(normalizarTelefone(telResp) ?? telResp) : [];
          // Vale para o pré-cadastro (a ficha é de uma pessoa); nos outros formulários, a pessoa pode só ter digitado outro número dela.
          const outraPessoa = f.acao === 'candidata' && !!telResp && !!ctl?.telefone && !digitado.includes(ctl.telefone);
          if (outraPessoa) linkDeOutra = l;
          else alvos.set(l.id, l);
        }
      }
      // Pré-cadastro de candidata: garante o card no recrutamento (antes, quem não tinha card ficava sem nenhum).
      if (r2.candidaturaId) {
        const doRastreio = rastreado && !linkDeOutra ? alvos.get(rastreado) : undefined;
        const lc = await this.crm.cardDaCandidatura(r2.candidaturaId, { contatoId: doRastreio?.contatoId ?? null });
        if (lc && lc.status === 'aberto' && !alvos.has(lc.id)) alvos.set(lc.id, lc);
      }
      const ct = telResp ? await this.crm.contatoPorTelefone(normalizarTelefone(telResp) ?? telResp) : null;
      if (ct) for (const l of await this.crm.leadsAbertosDoContato(ct.id)) if (!alvos.has(l.id)) { const [x] = await this.db.select().from(crmLeads).where(eq(crmLeads.id, l.id)); if (x) alvos.set(x.id, x); }
      if (linkDeOutra) {
        const quem = [porPapel('nome'), telResp].filter(Boolean).join(', ');
        await this.crm.evento(linkDeOutra.id, 'sistema', `⚠️ Outra pessoa (${quem}) preencheu o "${f.titulo}" pelo link desta conversa. As respostas foram para o card dela; os dados deste card não foram alterados.`).catch(() => undefined);
      }
      const respostas = f.campos
        .map((c) => [c.rotulo, r.valores[c.id]] as const)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([rot, v]) => `• ${rot}: ${Array.isArray(v) ? v.join(', ') : String(v)}`.slice(0, 400))
        .join('\n');
      if (alvos.size) await this.db.update(formularioRascunhos).set({ enviadoEm: new Date(), valores: r.valores, tentativaErro: null }).where(and(eq(formularioRascunhos.formularioId, f.id), inArray(formularioRascunhos.leadId, [...alvos.keys()])));
      const destinos = await this.destinosDoCrm(f.campos, r.valores);
      for (const l of alvos.values()) {
        await this.crm.evento(l.id, 'sistema', `📝 Respondeu o formulário "${f.titulo}"${rastreado === l.id ? ' (pelo link da conversa)' : ''}:\n${respostas}`);
        // Respostas ligadas a campos do card/contato: já vão preenchidas (sem digitar de novo).
        await this.gravarDestinosNoCrm(l.id, l.contatoId, destinos).catch((e) => this.log.warn(`Campos do CRM não gravados (${f.slug}): ${(e as Error).message}`));
        const preenchidos = [...Object.keys(destinos.lead), ...Object.keys(destinos.contato), ...(destinos.titulo ? ['Título do card'] : []), ...(destinos.etiquetas.length ? ['Etiquetas'] : [])];
        if (preenchidos.length) await this.crm.evento(l.id, 'sistema', `🧩 Campos preenchidos pelo formulário: ${preenchidos.join(', ')}.`);
        // A candidatura que o formulário abriu fica ligada a este card (não nasce outro card duplicado).
        if (r2.candidaturaId && !l.candidaturaId) await this.db.update(crmLeads).set({ candidaturaId: r2.candidaturaId }).where(and(eq(crmLeads.id, l.id), sql`${crmLeads.candidaturaId} is null`)).catch(() => undefined);
        // Candidata que enviou o pré-cadastro: o card do recrutamento avança para "Entrevista" (só para frente).
        if (f.acao === 'candidata') {
          const entrevista = await this.crm.etapaAuto('recrutamento', 'entrevista');
          if (entrevista && entrevista.funilId === l.funilId) await this.crm.avancarAte(l.id, entrevista.etapaId).catch(() => undefined);
        }
        this.crm.emitir({ tipo: 'formulario_respondido', leadId: l.id, formulario: f.slug });
      }
    } catch {
      /* o formulário já foi gravado; o card é extra */
    }
    // Cliente vinda do anúncio: card no funil escolhido (é ele que a distribuição por localização entrega à consultora mais perto).
    const nome = porPapel('nome');
    const telefone = porPapel('telefone');
    if (f.acao === 'cliente' && f.funilId && nome && telefone) {
      try {
        const extras: Record<string, string> = {};
        for (const c of f.campos) {
          const v = r.valores[c.id];
          if (v === null || v === undefined || c.destino || ['nome', 'telefone', 'cpf'].includes(c.papel ?? '')) continue;
          const rotulo = c.papel === 'cidade' ? 'Cidade' : c.papel === 'uf' ? 'UF' : c.rotulo.slice(0, 60);
          extras[rotulo] = (Array.isArray(v) ? v.join(', ') : String(v)).slice(0, 300);
        }
        const contato = await this.crm.garantirContato({ telefone, nome, email: porPapel('email'), pessoaId: r2.pessoaId });
        const destinos = await this.destinosDoCrm(f.campos, r.valores);
        Object.assign(extras, destinos.lead);
        if (Object.keys(destinos.contato).length) await this.gravarDestinosNoCrm(null, contato.id, destinos);
        if (!(await this.crm.leadAberto(contato.id, f.funilId))) {
          await this.crm.criarLead({ funilId: f.funilId, contatoId: contato.id, titulo: destinos.titulo ?? nome, pessoaId: r2.pessoaId, origem: { ...origem, formulario: f.slug }, camposExtras: extras, etiquetas: destinos.etiquetas });
        }
      } catch (e) {
        // Telefone que não serve para WhatsApp etc.: a resposta e o cadastro já ficaram; só o card não.
        this.log.warn(`Card do formulário ${f.slug} não criado: ${(e as Error).message}`);
      }
    }
    return { ok: r2.ok, mensagem: r2.mensagem };
  }
}

export type { CampoFormulario };
