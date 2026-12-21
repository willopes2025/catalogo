import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Limitador } from '../comum/limitador';
import { readFile } from 'node:fs/promises';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { gerarSlug } from '@aritana/regras';
import { DB, type Db } from '../comum/db.module';
import type { Tx } from '../db/client';
import { temPermissao, type UsuarioLogado } from '../comum/auth';
import { AuditoriaService } from '../comum/auditoria.service';
import { urlPublica } from '../comum/url';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { ArquivosService, TIPOS_MIDIA } from '../arquivos/arquivos.service';
import { DocumentosService } from '../documentos/documentos.service';
import { EnvioDocumentoService } from '../documentos/envio-documento.service';
import { IndicacoesService } from '../indicacoes/indicacoes.service';
import {
  candidaturaNotas,
  candidaturas,
  configuracoes,
  crmCanais,
  crmContatos,
  crmConversas,
  crmEtapas,
  crmFunis,
  crmLeads,
  crmMensagens,
  crmTarefas,
  documentos,
  habilitacaoDocumentos,
  habilitacaoReferencias,
  habilitacoes,
  grupos,
  maletas,
  pessoas,
  usuarios,
} from '../db/schema';
import { CanaisService } from './canais.service';
import { CrmService } from './crm.service';
import { dadosDoCard } from './dados-do-card';
import { dentroDaJanela } from './fila-envio.service';
import { normalizarTelefone } from './telefone';

type Lead = typeof crmLeads.$inferSelect;
type Etapa = typeof crmEtapas.$inferSelect;
type Executor = Db | Tx;

/** Etapas do recrutamento que a habilitação controla, na ordem. */
export const ETAPAS_HABILITACAO = ['aprovacao_comercial', 'documentos', 'contrato', 'aprovacao_final', 'aprovada'] as const;
const ACEITOS = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_ARQUIVO = 10 * 1024 * 1024;
const primeiro = (n: string) => n.trim().split(/\s+/)[0] ?? n;
const preencher = (modelo: string, v: Record<string, string>) => modelo.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => v[k] ?? '');
const limparNome = (t: string) => t.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Habilitação da candidata no recrutamento: aprovação comercial → documentos e referências → contrato →
 * aprovação final (libera o primeiro pedido). Cada passo só abre quando o anterior está completo.
 */
const falhasAutorizacao = new Limitador(5, 15 * 60_000, 'Muitas tentativas de autorização.');

@Injectable()
export class HabilitacaoService implements OnApplicationBootstrap {
  private readonly log = new Logger('Habilitação');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly crm: CrmService,
    private readonly canais: CanaisService,
    private readonly config: ConfiguracoesService,
    private readonly arquivos: ArquivosService,
    private readonly documentosSvc: DocumentosService,
    private readonly envioDoc: EnvioDocumentoService,
    private readonly indicacoes: IndicacoesService,
    private readonly auditoria: AuditoriaService,
  ) {
    this.crm.registrarTrava((l, e, o, db) => this.trava(l, e, o, db));
    this.crm.ouvir(async (ev) => {
      if (ev.tipo === 'entrou_etapa') await this.aoEntrarNaEtapa(ev.leadId, ev.etapaId);
    });
    this.documentosSvc.aoAssinar((d) => this.aoAssinar(d));
  }

  onApplicationBootstrap() {
    if (process.env.CRM_AUTOMATICO === '0') return;
    setTimeout(() => void this.aprovadoresPadrao().catch(() => undefined), 20_000).unref?.();
    setInterval(() => void this.lembretes().catch((e) => this.log.warn(`Lembretes: ${(e as Error).message}`)), 30 * 60_000).unref?.();
  }

  cfg() {
    return this.config.ler('habilitacao');
  }

  /** Primeira vez: comercial = Jessica, Heloisa e Hemilly; jurídico = Lara (pelos nomes dos usuários). */
  async aprovadoresPadrao() {
    const [ja] = await this.db.select({ c: configuracoes.chave }).from(configuracoes).where(eq(configuracoes.chave, 'habilitacao'));
    if (ja) return;
    const us = await this.db.select({ id: usuarios.id, nome: usuarios.nome }).from(usuarios).where(eq(usuarios.ativo, true));
    const norm = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const com = (nomes: string[]) => us.filter((u) => nomes.includes(norm(primeiro(u.nome)))).map((u) => u.id);
    const comercial = com(['jessica', 'heloisa', 'hemilly', 'emilly']);
    const juridico = com(['lara']);
    if (!comercial.length && !juridico.length) return;
    await this.config.salvar('habilitacao', { ...(await this.cfg()), comercial, juridico });
    this.log.log(`Aprovadores da habilitação: ${comercial.length} no comercial, ${juridico.length} no jurídico.`);
  }

  private async funilTipo(funilId: string, db: Executor = this.db) {
    const [f] = await db.select({ tipo: crmFunis.tipo }).from(crmFunis).where(eq(crmFunis.id, funilId));
    return f?.tipo ?? null;
  }

  private async etapaDoLead(l: Lead, db: Executor = this.db) {
    const [e] = await db.select().from(crmEtapas).where(eq(crmEtapas.id, l.etapaId));
    return e ?? null;
  }

  private async etapaChave(funilId: string, chave: string, db: Executor = this.db) {
    const [e] = await db.select().from(crmEtapas).where(and(eq(crmEtapas.funilId, funilId), eq(crmEtapas.chave, chave)));
    return e ?? null;
  }

  private async lead(leadId: string, db: Executor = this.db) {
    const [l] = await db.select().from(crmLeads).where(eq(crmLeads.id, leadId));
    if (!l) throw new NotFoundException('Card não encontrado.');
    return l;
  }

  async garantir(leadId: string, db: Executor = this.db) {
    const [h] = await db.select().from(habilitacoes).where(eq(habilitacoes.leadId, leadId));
    if (h) return h;
    const [novo] = await db.insert(habilitacoes).values({ leadId, token: randomBytes(18).toString('base64url') }).onConflictDoNothing().returning();
    if (novo) return novo;
    const [r] = await db.select().from(habilitacoes).where(eq(habilitacoes.leadId, leadId));
    return r;
  }

  private ehDoGrupo(u: UsuarioLogado, ids: string[], modulo: string, acao: string) {
    if (temPermissao(u.permissoes, 'configuracoes', 'editar')) return true;
    if (ids.length) return ids.includes(u.id);
    return temPermissao(u.permissoes, modulo, acao);
  }

  async podeComercial(u: UsuarioLogado) {
    return this.ehDoGrupo(u, (await this.cfg()).comercial, 'rede', 'criar');
  }

  async podeJuridico(u: UsuarioLogado) {
    return this.ehDoGrupo(u, (await this.cfg()).juridico, 'rede', 'editar');
  }

  async podeGestao(u: UsuarioLogado) {
    return this.ehDoGrupo(u, (await this.cfg()).gestao ?? [], 'configuracoes', 'editar');
  }

  /** Quem autoriza: o próprio usuário (se for da diretoria/gerência) ou quem digitou o login dela na hora. */
  async autorizador(u: UsuarioLogado, cred?: { email: string; senha: string }): Promise<UsuarioLogado> {
    if (!cred?.email) {
      if (await this.podeGestao(u)) return u;
      throw new ForbiddenException('Só a diretoria ou a gerência autoriza. Peça para uma delas digitar o login dela aqui.');
    }
    const email = cred.email.trim().toLowerCase();
    falhasAutorizacao.verificar(email);
    const [r] = await this.db.select({ u: usuarios, g: grupos }).from(usuarios).innerJoin(grupos, eq(grupos.id, usuarios.grupoId)).where(eq(usuarios.email, email));
    if (!r || !r.u.ativo || !(await bcrypt.compare(cred.senha, r.u.senhaHash))) {
      falhasAutorizacao.registrar(email);
      throw new ForbiddenException('E-mail ou senha de quem autoriza incorretos.');
    }
    falhasAutorizacao.limpar(email);
    const quem: UsuarioLogado = { id: r.u.id, nome: r.u.nome, email: r.u.email, grupo: r.g.nome, permissoes: r.g.permissoes };
    if (!(await this.podeGestao(quem))) throw new ForbiddenException(`${r.u.nome} não está na diretoria/gerência que autoriza (Configurações › Avisos e regras › Recrutamento).`);
    return quem;
  }

  /**
   * Move o card para uma etapa travada por falta de dados (documentos, contrato, aprovação), com a autorização
   * da diretoria/gerência. Fica no histórico quem autorizou, o que faltava e o motivo.
   */
  async moverAutorizado(leadId: string, etapaId: string, motivo: string, u: UsuarioLogado, cred?: { email: string; senha: string }) {
    const l = await this.lead(leadId);
    const [e] = await this.db.select().from(crmEtapas).where(and(eq(crmEtapas.id, etapaId), eq(crmEtapas.funilId, l.funilId)));
    if (!e) throw new BadRequestException('Etapa não pertence ao funil do card.');
    if (e.chave === 'aprovada' || e.tipo === 'ganho') throw new BadRequestException('Para aprovar a candidata, use "Aprovação final" (ou "Aprovar e criar revendedora") no card: é ele que libera o pedido.');
    let bloqueio: string | null = null;
    try {
      await this.crm.moverLead(leadId, etapaId, { usuarioId: u.id });
      return { ok: true, precisouAutorizar: false };
    } catch (err) {
      if (!(err instanceof BadRequestException)) throw err;
      bloqueio = err.message;
    }
    const quem = await this.autorizador(u, cred);
    await this.crm.moverLead(leadId, etapaId, { usuarioId: u.id, autorizado: true });
    await this.crm.evento(leadId, 'sistema', `🔓 Ida para "${e.nome}" autorizada por ${quem.nome} (diretoria/gerência)${quem.id !== u.id ? `, a pedido de ${u.nome}` : ''}, mesmo com pendência: ${bloqueio} Motivo: ${motivo}`, quem.id);
    await this.auditoria.registrar({ usuarioId: quem.id, acao: 'autorizar_movimento', entidade: 'crm_lead', entidadeId: leadId, dados: { etapa: e.nome, bloqueio, motivo, pedidoPor: u.id } });
    return { ok: true, precisouAutorizar: true, autorizadoPor: quem.nome };
  }

  /** Pessoa (revendedora) ligada ao card: a do card ou a da candidatura. */
  private async pessoaDoLead(l: Lead, db: Executor = this.db) {
    if (l.pessoaId) return l.pessoaId;
    if (!l.candidaturaId) return null;
    const [c] = await db.select({ p: candidaturas.pessoaId }).from(candidaturas).where(eq(candidaturas.id, l.candidaturaId));
    return c?.p ?? null;
  }

  /** O que falta: documentos obrigatórios não aprovados e referências. */
  async situacao(leadId: string, db: Executor = this.db) {
    const cfg = await this.cfg();
    const docs = await db.select().from(habilitacaoDocumentos).where(eq(habilitacaoDocumentos.leadId, leadId)).orderBy(asc(habilitacaoDocumentos.criadoEm));
    const refs = await db.select().from(habilitacaoReferencias).where(eq(habilitacaoReferencias.leadId, leadId)).orderBy(asc(habilitacaoReferencias.criadoEm));
    const itens = cfg.documentos.map((d) => {
      const arquivos = docs.filter((x) => x.item === d.chave);
      const status = arquivos.some((x) => x.status === 'aprovado') ? 'aprovado' : arquivos.some((x) => x.status === 'enviado') ? 'enviado' : arquivos.length ? 'recusado' : 'pendente';
      const motivo = status === 'recusado' ? arquivos.filter((x) => x.status === 'recusado').at(-1)?.motivo ?? null : null;
      return { ...d, status, motivo, arquivos };
    });
    // Documento que saiu da lista da configuração mas tem arquivo: continua aparecendo (sem contar como obrigatório).
    const extras = [...new Set(docs.map((x) => x.item))].filter((k) => !cfg.documentos.some((d) => d.chave === k));
    for (const k of extras) itens.push({ chave: k, nome: k, dica: '', obrigatorio: false, status: 'enviado', motivo: null, arquivos: docs.filter((x) => x.item === k) });
    const faltaEnviar = itens.filter((i) => i.obrigatorio && (i.status === 'pendente' || i.status === 'recusado'));
    const aConferir = itens.filter((i) => i.obrigatorio && i.status === 'enviado');
    const refsFaltando = Math.max(0, cfg.referencias - refs.length);
    const pendenciasCandidata = [
      ...faltaEnviar.map((i) => `• ${i.nome}${i.status === 'recusado' && i.motivo ? ` (enviar de novo: ${i.motivo})` : ''}`),
      ...(refsFaltando ? [`• ${refsFaltando === 1 ? '1 contato de referência' : `${refsFaltando} contatos de referência`} (nome e telefone de pessoas que conhecem você)`] : []),
    ];
    return { cfg, itens, referencias: refs, refsFaltando, faltaEnviar, aConferir, pendenciasCandidata, completo: !faltaEnviar.length && !aConferir.length && !refsFaltando };
  }

  /** Impede o card de pular etapas da habilitação. */
  private async trava(l: Lead, e: Etapa, o: { origem?: string; autorizado?: boolean }, db: Executor) {
    if (o.autorizado || o.origem === 'habilitacao' || !e.chave || !['documentos', 'contrato', 'aprovacao_final', 'aprovada'].includes(e.chave)) return;
    const cfg = await this.cfg();
    if (!cfg.ativo || (await this.funilTipo(e.funilId, db)) !== 'recrutamento') return;
    const [h] = await db.select().from(habilitacoes).where(eq(habilitacoes.leadId, l.id));
    const pessoaId = await this.pessoaDoLead(l, db);
    const [p] = pessoaId ? await db.select({ status: pessoas.status }).from(pessoas).where(eq(pessoas.id, pessoaId)) : [];
    // Revendedora que já estava ativa antes da habilitação: não trava.
    if (p?.status === 'ativo') return;
    if (!h?.comercialEm && !p) throw new BadRequestException('Falta a aprovação comercial. Use "Aprovação comercial" no card.');
    if (e.chave === 'documentos') return;
    const s = await this.situacao(l.id, db);
    if (!s.completo && !h?.excecaoEm) {
      const falta = [...s.faltaEnviar.map((i) => i.nome), ...s.aConferir.map((i) => `${i.nome} (conferir)`), ...(s.refsFaltando ? [`${s.refsFaltando} referência(s)`] : [])];
      throw new BadRequestException(`A documentação não está completa. Falta: ${falta.join(', ')}.`);
    }
    if (e.chave === 'contrato') return;
    const contrato = await this.contratoAtual(l, db);
    if (contrato?.status !== 'assinado') throw new BadRequestException('O contrato ainda não foi assinado.');
    if (e.chave === 'aprovacao_final') return;
    if (!h?.finalEm) throw new BadRequestException('Falta a aprovação final do jurídico. Use "Aprovação final" no card.');
  }

  private async contratoAtual(l: Lead, db: Executor = this.db) {
    const pessoaId = await this.pessoaDoLead(l, db);
    if (!pessoaId) return null;
    const [d] = await db
      .select({ id: documentos.id, status: documentos.status, token: documentos.token, assinadoEm: documentos.assinadoEm })
      .from(documentos)
      .where(and(eq(documentos.pessoaId, pessoaId), eq(documentos.tipo, 'contrato'), inArray(documentos.status, ['pendente', 'assinado'])))
      .orderBy(sql`${documentos.status} = 'assinado' desc`, desc(documentos.criadoEm))
      .limit(1);
    return d ?? null;
  }

  /** Tudo o que o card mostra na aba Habilitação. */
  async estado(leadId: string, u?: UsuarioLogado) {
    const l = await this.lead(leadId);
    const tipo = await this.funilTipo(l.funilId);
    const cfg = await this.cfg();
    if (tipo !== 'recrutamento') return { aplica: false as const };
    const h = await this.garantir(leadId);
    const s = await this.situacao(leadId);
    const etapa = await this.etapaDoLead(l);
    const nomes = async (id: string | null) => (id ? (await this.db.select({ n: usuarios.nome }).from(usuarios).where(eq(usuarios.id, id)))[0]?.n ?? null : null);
    const contrato = await this.contratoAtual(l);
    const pessoaId = await this.pessoaDoLead(l);
    const [p] = pessoaId ? await this.db.select({ status: pessoas.status, nome: pessoas.nome }).from(pessoas).where(eq(pessoas.id, pessoaId)) : [];
    const conferidos = new Map<string, string | null>();
    for (const i of s.itens) for (const a of i.arquivos) if (a.conferidoPor && !conferidos.has(a.conferidoPor)) conferidos.set(a.conferidoPor, await nomes(a.conferidoPor));
    return {
      aplica: true as const,
      ativo: cfg.ativo,
      etapa: etapa?.chave ?? null,
      link: `${urlPublica()}/documentos-cadastro/${h.token}`,
      modeloTrabalho: h.modeloTrabalho,
      comercial: h.comercialEm ? { em: h.comercialEm, por: await nomes(h.comercialPor) } : null,
      final: h.finalEm ? { em: h.finalEm, por: await nomes(h.finalPor) } : null,
      pessoa: pessoaId ? { id: pessoaId, status: p?.status ?? null } : null,
      contato: await this.db.select({ nome: crmContatos.nome, telefone: crmContatos.telefone }).from(crmContatos).where(eq(crmContatos.id, l.contatoId)).then((r) => ({ nome: p?.nome ?? r[0]?.nome ?? null, telefone: r[0]?.telefone ?? null })),
      itens: s.itens.map((i) => ({
        chave: i.chave,
        nome: i.nome,
        dica: i.dica,
        obrigatorio: i.obrigatorio,
        status: i.status,
        motivo: i.motivo,
        arquivos: i.arquivos.map((a) => ({ id: a.id, nome: a.nomeArquivo, mime: a.mime, tamanho: a.tamanho, status: a.status, motivo: a.motivo, origem: a.origem, criadoEm: a.criadoEm, conferidoPor: a.conferidoPor ? conferidos.get(a.conferidoPor) ?? null : null, conferidoEm: a.conferidoEm })),
      })),
      referencias: s.referencias.map((r) => ({ id: r.id, nome: r.nome, telefone: r.telefone, relacao: r.relacao })),
      referenciasMin: cfg.referencias,
      pendencias: s.pendenciasCandidata,
      aConferir: s.aConferir.length,
      completo: s.completo,
      contrato: contrato ? { id: contrato.id, status: contrato.status, assinadoEm: contrato.assinadoEm, link: `${urlPublica()}/assinar/${contrato.token}` } : null,
      contratoAutomatico: cfg.contratoAutomatico,
      pedido: await this.pedidoAtual(l).then((p) => (p ? { numero: p.maleta.numero, maletaId: p.maleta.id, documento: p.documento ? { status: p.documento.status, assinadoEm: p.documento.assinadoEm, link: `${urlPublica()}/assinar/${p.documento.token}` } : null } : null)),
      // Dados do cadastro que o contrato precisa e estão vazios (o contrato não sai sem eles).
      dadosFaltando: pessoaId && contrato?.status !== 'assinado' ? await this.dadosFaltando(leadId).catch(() => []) : [],
      excecao: h.excecaoEm ? { em: h.excecaoEm, por: await nomes(h.excecaoPor), motivo: h.excecaoMotivo } : null,
      lembretes: h.lembretes,
      ultimoLembreteEm: h.ultimoLembreteEm,
      // Fotos e PDFs que a candidata mandou no WhatsApp: viram documento com um clique.
      midiasConversa: await this.db
        .select({ id: crmMensagens.id, tipo: crmMensagens.tipo, midia: crmMensagens.midia, midiaNome: crmMensagens.midiaNome, criadoEm: crmMensagens.criadoEm })
        .from(crmMensagens)
        .innerJoin(crmConversas, eq(crmConversas.id, crmMensagens.conversaId))
        .where(and(eq(crmConversas.contatoId, l.contatoId), eq(crmMensagens.direcao, 'entrada'), inArray(crmMensagens.tipo, ['imagem', 'documento']), sql`${crmMensagens.midia} is not null`))
        .orderBy(desc(crmMensagens.criadoEm))
        .limit(12),
      podeComercial: u ? await this.podeComercial(u) : false,
      podeJuridico: u ? await this.podeJuridico(u) : false,
    };
  }

  /** Pendências por card, para o selo no quadro do funil. */
  async resumoPorLead(leadIds: string[]) {
    const r = new Map<string, number>();
    if (!leadIds.length) return r;
    const cfg = await this.cfg();
    if (!cfg.ativo) return r;
    const hs = await this.db.select({ leadId: habilitacoes.leadId }).from(habilitacoes).where(and(inArray(habilitacoes.leadId, leadIds), sql`${habilitacoes.comercialEm} is not null`, isNull(habilitacoes.finalEm)));
    if (!hs.length) return r;
    const ids = hs.map((h) => h.leadId);
    const docs = await this.db.select({ leadId: habilitacaoDocumentos.leadId, item: habilitacaoDocumentos.item, status: habilitacaoDocumentos.status }).from(habilitacaoDocumentos).where(inArray(habilitacaoDocumentos.leadId, ids));
    const refs = await this.db.select({ leadId: habilitacaoReferencias.leadId, n: sql<number>`count(*)::int` }).from(habilitacaoReferencias).where(inArray(habilitacaoReferencias.leadId, ids)).groupBy(habilitacaoReferencias.leadId);
    for (const id of ids) {
      const aprovados = new Set(docs.filter((d) => d.leadId === id && d.status === 'aprovado').map((d) => d.item));
      const faltam = cfg.documentos.filter((d) => d.obrigatorio && !aprovados.has(d.chave)).length + Math.max(0, cfg.referencias - (refs.find((x) => x.leadId === id)?.n ?? 0));
      r.set(id, faltam);
    }
    return r;
  }

  // ───────────── Aprovação comercial (cria a revendedora em análise) ─────────────

  /**
   * Aprova a candidata. Com a habilitação ligada, é a aprovação comercial: a revendedora nasce "em análise" e o card
   * vai para Documentação. Desligada, é o fluxo antigo: revendedora ativa e contrato gerado.
   */
  async aprovarCandidatura(candidaturaId: string, modeloTrabalho: 'consignado' | 'revenda' | 'afiliado', u: UsuarioLogado) {
    const cfg = await this.cfg();
    if (cfg.ativo && !(await this.podeComercial(u))) throw new ForbiddenException('Só o comercial aprova a candidata (Configurações › Habilitação).');
    return this.db.transaction(async (tx) => {
      const [c] = await tx.select().from(candidaturas).where(eq(candidaturas.id, candidaturaId)).for('update');
      if (!c) throw new NotFoundException('Candidata não encontrada.');
      const [card] = await tx.select().from(crmLeads).where(eq(crmLeads.candidaturaId, candidaturaId));
      const [ctCard] = card ? await tx.select({ ex: crmContatos.camposExtras, email: crmContatos.email }).from(crmContatos).where(eq(crmContatos.id, card.contatoId)) : [];
      // Respostas dos formulários guardadas no card e no contato (CPF, e-mail, nascimento, endereço, onde trabalha…).
      const doCard = dadosDoCard(card?.camposExtras as Record<string, unknown>, ctCard?.ex);
      const destino = cfg.ativo ? 'documentos' : 'aprovada';
      // Já aprovada (o card foi arrastado de volta sem querer): só devolve o card, sem criar outra revendedora.
      if (c.pessoaId) {
        const [p] = await tx.select({ status: pessoas.status }).from(pessoas).where(eq(pessoas.id, c.pessoaId));
        const chave = p?.status === 'ativo' || !cfg.ativo ? 'aprovada' : 'documentos';
        const alvo = await this.crm.etapaAuto('recrutamento', chave, tx);
        if (chave === 'aprovada' && c.etapa !== 'aprovada') await tx.update(candidaturas).set({ etapa: 'aprovada', atualizadoEm: new Date() }).where(eq(candidaturas.id, candidaturaId));
        if (card && alvo && card.etapaId !== alvo.etapaId) {
          await this.crm.moverLead(card.id, alvo.etapaId, { usuarioId: u.id, origem: 'habilitacao', motivo: `Já aprovada: card devolvido para ${chave === 'aprovada' ? 'Aprovada' : 'Documentação'}` }, tx);
          await tx.insert(candidaturaNotas).values({ candidaturaId, usuarioId: u.id, texto: `Card devolvido para "${chave === 'aprovada' ? 'Aprovada' : 'Documentação'}" (a revendedora já existia).` });
        }
        return { pessoaId: c.pessoaId, jaAprovada: true, habilitacao: cfg.ativo };
      }
      const cpfDup = c.cpf ?? doCard.documento;
      if (cpfDup) {
        const [dup] = await tx.select({ id: pessoas.id, nome: pessoas.nome }).from(pessoas).where(and(eq(pessoas.documento, cpfDup), eq(pessoas.tipo, 'representante')));
        if (dup) throw new BadRequestException(`Já existe representante com este CPF: ${dup.nome}.`);
      }
      const regras = await this.config.regras(tx);
      const base = gerarSlug(c.nome) || 'representante';
      const usados = new Set((await tx.select({ s: pessoas.slug }).from(pessoas).where(sql`${pessoas.slug} like ${base + '%'}`)).map((x) => x.s));
      let slug = base;
      for (let i = 2; usados.has(slug); i++) slug = `${base}-${i}`;
      const [p] = await tx
        .insert(pessoas)
        .values({
          tipo: 'representante',
          tipoDocumento: 'cpf',
          ...doCard,
          documento: c.cpf ?? doCard.documento ?? null,
          nome: c.nome,
          telefone1: c.telefone,
          email: c.email ?? doCard.email ?? ctCard?.email ?? null,
          cidade: c.cidade ?? doCard.cidade ?? null,
          uf: c.uf ?? doCard.uf ?? null,
          instagram: c.instagram ?? doCard.instagram ?? null,
          modeloTrabalho,
          limiteCredito: regras.limiteInicial,
          status: cfg.ativo ? 'triagem' : 'ativo',
          consentimentoLgpd: c.consentimentoLgpd,
          observacaoInterna: [c.experiencia && `Experiência: ${c.experiencia}`, c.indicadaPor && `Indicada por: ${c.indicadaPor}`, `Candidatura nº ${c.numero}`].filter(Boolean).join('\n'),
          slug,
        })
        .returning();
      await tx.update(candidaturas).set({ etapa: cfg.ativo ? 'documentos' : 'aprovada', pessoaId: p.id, atualizadoEm: new Date() }).where(eq(candidaturas.id, candidaturaId));
      await this.indicacoes.aoAprovar(candidaturaId, p.id, tx);
      await tx.insert(candidaturaNotas).values({ candidaturaId, usuarioId: u.id, texto: cfg.ativo ? `Aprovação comercial (${modeloTrabalho}). Revendedora criada em análise: falta documentação, contrato e aprovação final.` : `Aprovada no modelo ${modeloTrabalho}. Representante criada.` });
      await this.auditoria.registrar({ usuarioId: u.id, acao: cfg.ativo ? 'aprovar_comercial' : 'aprovar', entidade: 'candidatura', entidadeId: candidaturaId, dados: { pessoaId: p.id } }, tx);
      const alvo = await this.crm.etapaAuto('recrutamento', destino, tx);
      if (card?.consultoraId && ['aceito', 'concluido'].includes(card.distribuicao ?? '')) {
        await tx.update(pessoas).set({ liderId: card.consultoraId }).where(and(eq(pessoas.id, p.id), sql`${pessoas.liderId} is null`));
      }
      if (card) {
        await tx.update(crmLeads).set({ pessoaId: p.id, distribuicao: card.distribuicao === 'aceito' ? 'concluido' : card.distribuicao }).where(eq(crmLeads.id, card.id));
        // Só liga o contato à revendedora se for o WhatsApp dela: um card que caiu no contato de outra pessoa
        // (pré-cadastro pelo link da conversa de alguém) não pode trocar o cadastro dessa outra pessoa.
        const fim = (t: string | null | undefined) => (t ?? '').replace(/\D/g, '').slice(-8);
        const [ctTel] = await tx.select({ t: crmContatos.telefone }).from(crmContatos).where(eq(crmContatos.id, card.contatoId));
        if (fim(c.telefone) && fim(c.telefone) === fim(ctTel?.t)) await tx.execute(sql`update crm_contatos set pessoa_id = ${p.id} where id = ${card.contatoId} and pessoa_id is null`);
        if (cfg.ativo) {
          await this.garantir(card.id, tx);
          await tx.update(habilitacoes).set({ comercialEm: new Date(), comercialPor: u.id, modeloTrabalho, atualizadoEm: new Date() }).where(eq(habilitacoes.leadId, card.id));
          await this.crm.evento(card.id, 'sistema', `✅ Aprovação comercial por ${u.nome} (${modeloTrabalho}). Agora: documentos e referências.`, u.id, null, tx);
        }
        if (alvo && card.etapaId !== alvo.etapaId) await this.crm.moverLead(card.id, alvo.etapaId, { usuarioId: u.id, origem: 'habilitacao' }, tx);
      }
      // Fluxo antigo: contrato já gerado. Na habilitação, o contrato só sai com a documentação completa.
      // Faltando dado no cadastro, a aprovação vale e o contrato fica para depois (é gerado no cadastro quando completar).
      const contrato = cfg.ativo ? null : await this.documentosSvc.gerar(tx, { pessoaId: p.id, tipo: 'contrato' }, u.id, false).catch(() => null);
      return { pessoaId: p.id, contratoId: contrato?.id ?? null, habilitacao: cfg.ativo };
    });
  }

  /** Aprovação comercial pelo card (cria a candidatura se o card veio só do WhatsApp). */
  async aprovarComercial(leadId: string, modeloTrabalho: 'consignado' | 'revenda' | 'afiliado', u: UsuarioLogado) {
    const l = await this.lead(leadId);
    if ((await this.funilTipo(l.funilId)) !== 'recrutamento') throw new BadRequestException('Este card não está no funil de recrutamento.');
    let candidaturaId = l.candidaturaId;
    if (!candidaturaId) {
      const [ct] = await this.db.select().from(crmContatos).where(eq(crmContatos.id, l.contatoId));
      const ex = { ...(ct?.camposExtras ?? {}), ...(l.camposExtras ?? {}) } as Record<string, string>;
      const cpf = (ex.CPF ?? ex.cpf ?? '').replace(/\D/g, '') || null;
      const [c] = await this.db
        .insert(candidaturas)
        .values({ nome: ct?.nome ?? l.titulo, telefone: ct?.telefone ?? '', email: ct?.email ?? null, cpf: cpf && cpf.length === 11 ? cpf : null, cidade: ex.Cidade ?? null, uf: ex.UF ?? null, origem: (l.origem ?? {}) as Record<string, string>, etapa: 'entrevista', consentimentoLgpd: true })
        .returning();
      await this.db.update(crmLeads).set({ candidaturaId: c.id }).where(eq(crmLeads.id, leadId));
      candidaturaId = c.id;
    }
    return this.aprovarCandidatura(candidaturaId, modeloTrabalho, u);
  }

  // ───────────── Documentos e referências ─────────────

  async adicionarDocumento(leadId: string, item: string, a: { conteudo: Buffer; mime: string; nome?: string | null }, origem: 'candidata' | 'equipe' | 'whatsapp', usuarioId: string | null) {
    const l = await this.lead(leadId);
    const cfg = await this.cfg();
    const def = cfg.documentos.find((d) => d.chave === item);
    if (!def) throw new BadRequestException('Documento não pedido no cadastro.');
    const mime = a.mime.split(';')[0].trim().toLowerCase();
    if (!ACEITOS.has(mime)) throw new BadRequestException('Envie foto (JPG, PNG, WEBP) ou PDF.');
    if (!a.conteudo.length) throw new BadRequestException('O arquivo está vazio.');
    if (a.conteudo.length > MAX_ARQUIVO) throw new BadRequestException('O arquivo pode ter no máximo 10 MB.');
    const [ct] = await this.db.select({ nome: crmContatos.nome }).from(crmContatos).where(eq(crmContatos.id, l.contatoId));
    await this.garantir(leadId);
    const iguais = await this.db.select({ id: habilitacaoDocumentos.id }).from(habilitacaoDocumentos).where(and(eq(habilitacaoDocumentos.leadId, leadId), eq(habilitacaoDocumentos.item, item)));
    const arquivo = await this.arquivos.salvarPrivado(a.conteudo, mime, 'habilitacao');
    const nomeArquivo = limparNome(`${def.nome}${iguais.length ? ` (${iguais.length + 1})` : ''} - ${ct?.nome ?? l.titulo}.${TIPOS_MIDIA[mime] ?? 'bin'}`);
    const [d] = await this.db.insert(habilitacaoDocumentos).values({ leadId, item, arquivo, nomeArquivo, mime, tamanho: a.conteudo.length, origem, usuarioId }).returning();
    await this.crm.evento(leadId, 'sistema', `📎 ${def.nome} recebido (${origem === 'candidata' ? 'pela candidata, no link' : origem === 'whatsapp' ? 'da conversa do WhatsApp' : 'anexado pela equipe'}). Aguardando conferência.`, usuarioId);
    await this.tarefaParaJuridico(leadId, 'Conferir documentos', 2);
    await this.levarParaDocumentacao(leadId, usuarioId).catch((e) => this.log.warn(`Documentação automática: ${(e as Error).message}`));
    return d;
  }

  /** Imagem ou PDF que a candidata mandou na conversa vira um documento do cadastro. */
  async documentoDaConversa(leadId: string, item: string, mensagemId: string, usuarioId: string) {
    const l = await this.lead(leadId);
    const [m] = await this.db
      .select({ midia: crmMensagens.midia, midiaNome: crmMensagens.midiaNome, tipo: crmMensagens.tipo })
      .from(crmMensagens)
      .innerJoin(crmConversas, eq(crmConversas.id, crmMensagens.conversaId))
      .where(and(eq(crmMensagens.id, mensagemId), eq(crmConversas.contatoId, l.contatoId)));
    if (!m?.midia) throw new BadRequestException('Mensagem sem arquivo nesta conversa.');
    const caminho = this.arquivos.caminhoMidia(m.midia);
    if (!caminho) throw new BadRequestException('Arquivo da mensagem não encontrado.');
    const ext = m.midia.split('.').pop() ?? '';
    const mime = Object.entries(TIPOS_MIDIA).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream';
    return this.adicionarDocumento(leadId, item, { conteudo: await readFile(caminho), mime, nome: m.midiaNome }, 'whatsapp', usuarioId);
  }

  async arquivo(docId: string) {
    const [d] = await this.db.select().from(habilitacaoDocumentos).where(eq(habilitacaoDocumentos.id, docId));
    if (!d) throw new NotFoundException('Documento não encontrado.');
    const caminho = this.arquivos.caminhoPrivado(d.arquivo, 'habilitacao');
    if (!caminho) throw new NotFoundException('Arquivo não encontrado.');
    return { d, caminho };
  }

  async conferir(docId: string, aprovado: boolean, motivo: string | null, u: UsuarioLogado) {
    if (!(await this.podeJuridico(u))) throw new ForbiddenException('Só o jurídico confere os documentos (Configurações › Habilitação).');
    const [d] = await this.db.select().from(habilitacaoDocumentos).where(eq(habilitacaoDocumentos.id, docId));
    if (!d) throw new NotFoundException('Documento não encontrado.');
    if (!aprovado && !motivo?.trim()) throw new BadRequestException('Diga o motivo da recusa (a candidata recebe).');
    await this.db.update(habilitacaoDocumentos).set({ status: aprovado ? 'aprovado' : 'recusado', motivo: aprovado ? null : motivo!.trim(), conferidoPor: u.id, conferidoEm: new Date() }).where(eq(habilitacaoDocumentos.id, docId));
    const cfg = await this.cfg();
    const def = cfg.documentos.find((x) => x.chave === d.item);
    await this.crm.evento(d.leadId, 'sistema', aprovado ? `✅ ${def?.nome ?? d.item} aprovado por ${u.nome}.` : `❌ ${def?.nome ?? d.item} recusado por ${u.nome}: ${motivo}.`, u.id);
    if (!aprovado) {
      const h = await this.garantir(d.leadId);
      await this.mandarParaCandidata(d.leadId, preencher(cfg.mensagemRecusa, { documento: def?.nome ?? d.item, motivo: motivo!.trim(), link: this.linkPublico(h.token) })).catch((e) => this.crm.evento(d.leadId, 'sistema', `Aviso da recusa não foi para a candidata: ${(e as Error).message}`));
    }
    await this.fecharTarefaSeConferido(d.leadId);
    if (aprovado) await this.talvezAvancar(d.leadId, u.id);
    return { ok: true };
  }

  async removerDocumento(docId: string, u: UsuarioLogado) {
    const [d] = await this.db.select().from(habilitacaoDocumentos).where(eq(habilitacaoDocumentos.id, docId));
    if (!d) throw new NotFoundException('Documento não encontrado.');
    if (d.status === 'aprovado' && !(await this.podeJuridico(u))) throw new ForbiddenException('Documento aprovado: só o jurídico pode tirar.');
    await this.db.delete(habilitacaoDocumentos).where(eq(habilitacaoDocumentos.id, docId));
    await this.crm.evento(d.leadId, 'sistema', `🗑 Arquivo "${d.nomeArquivo}" tirado por ${u.nome}.`, u.id);
    return { ok: true };
  }

  async salvarReferencias(leadId: string, refs: { nome: string; telefone: string; relacao?: string | null }[], usuarioId: string | null) {
    const l = await this.lead(leadId);
    const [ct] = await this.db.select({ telefone: crmContatos.telefone }).from(crmContatos).where(eq(crmContatos.id, l.contatoId));
    const proprio = normalizarTelefone(ct?.telefone ?? '');
    const limpos = refs.map((r) => ({ nome: r.nome.trim(), telefone: r.telefone.replace(/\D/g, ''), relacao: r.relacao?.trim() || null }));
    for (const r of limpos) {
      if (r.nome.length < 3) throw new BadRequestException('Informe o nome completo de cada referência.');
      if (r.telefone.length < 10 || r.telefone.length > 13) throw new BadRequestException(`Telefone inválido para ${r.nome}.`);
      if (proprio && normalizarTelefone(r.telefone) === proprio) throw new BadRequestException('A referência precisa ser outra pessoa (o telefone é o da própria candidata).');
    }
    if (new Set(limpos.map((r) => r.telefone)).size !== limpos.length) throw new BadRequestException('As referências precisam ter telefones diferentes.');
    await this.garantir(leadId);
    await this.db.transaction(async (tx) => {
      await tx.delete(habilitacaoReferencias).where(eq(habilitacaoReferencias.leadId, leadId));
      if (limpos.length) await tx.insert(habilitacaoReferencias).values(limpos.map((r) => ({ ...r, leadId })));
    });
    await this.crm.evento(leadId, 'sistema', `👥 Referências ${usuarioId ? 'atualizadas pela equipe' : 'enviadas pela candidata'}: ${limpos.map((r) => `${r.nome}${r.relacao ? ` (${r.relacao})` : ''}`).join(', ') || 'nenhuma'}.`, usuarioId);
    await this.talvezAvancar(leadId, usuarioId);
    return { ok: true };
  }

  /** Chegou documento com o card ainda antes de Documentação (ex.: Entrevista, Em análise): o card vai sozinho para Documentação. */
  private async levarParaDocumentacao(leadId: string, usuarioId: string | null) {
    const l = await this.lead(leadId);
    if (l.status !== 'aberto' || (await this.funilTipo(l.funilId)) !== 'recrutamento') return;
    const [atual, alvo] = await Promise.all([this.etapaDoLead(l), this.etapaChave(l.funilId, 'documentos')]);
    if (!atual || !alvo || atual.id === alvo.id || atual.ordem >= alvo.ordem || atual.tipo !== 'aberta') return;
    const [h] = await this.db.select({ comercialEm: habilitacoes.comercialEm }).from(habilitacoes).where(eq(habilitacoes.leadId, leadId));
    if (!h?.comercialEm && !(await this.pessoaDoLead(l))) {
      await this.crm.evento(leadId, 'sistema', '📎 Documento chegou, mas o card só vai para Documentação depois da aprovação comercial.', usuarioId);
      return;
    }
    await this.crm.evento(leadId, 'sistema', `📂 Documentos chegando: card levado de "${atual.nome}" para "${alvo.nome}".`, usuarioId);
    await this.crm.moverLead(leadId, alvo.id, { usuarioId, origem: 'habilitacao' });
  }

  /** Documentação completa no card em Documentação: vai para Contrato (que gera e manda o contrato). */
  async talvezAvancar(leadId: string, usuarioId: string | null) {
    const l = await this.lead(leadId);
    const e = await this.etapaDoLead(l);
    if (e?.chave !== 'documentos' || l.status !== 'aberto') return false;
    const s = await this.situacao(leadId);
    if (!s.completo) return false;
    const alvo = await this.etapaChave(l.funilId, 'contrato');
    if (!alvo) return false;
    if (!(await this.cfg()).contratoAutomatico) {
      // Modo manual: a equipe move o card para a etapa do contrato quando pedir o pedido da candidata.
      await this.crm.evento(leadId, 'sistema', `📂 Documentação completa. Mova o card para "${alvo.nome}" para gerar os links do contrato e do pedido.`, usuarioId);
      return false;
    }
    await this.crm.evento(leadId, 'sistema', '📂 Documentação completa: indo para o contrato.', usuarioId);
    await this.crm.moverLead(leadId, alvo.id, { usuarioId, origem: 'habilitacao' });
    await this.garantirContrato(leadId, usuarioId);
    return true;
  }

  /** Gera (se ainda não houver) e manda o contrato para assinar. Já assinado: vai para a aprovação final. */
  private gerandoContrato = new Map<string, Promise<{ ok: boolean; motivo?: string; assinado?: boolean }>>();

  async garantirContrato(leadId: string, usuarioId: string | null, reenviar = false) {
    // Dois caminhos podem pedir o contrato ao mesmo tempo (documentação completa e entrada na etapa): um só gera.
    const emCurso = this.gerandoContrato.get(leadId);
    if (emCurso && !reenviar) return emCurso;
    const p = this.gerarContrato(leadId, usuarioId, reenviar).finally(() => this.gerandoContrato.delete(leadId));
    this.gerandoContrato.set(leadId, p);
    return p;
  }

  /** Caso excepcional: o jurídico deixa seguir para o contrato sem a documentação completa (fica registrado com o motivo). */
  async liberarExcecao(leadId: string, motivo: string, u: UsuarioLogado) {
    if (!(await this.podeJuridico(u))) throw new ForbiddenException('Só o jurídico libera a candidata sem a documentação completa.');
    await this.garantir(leadId);
    await this.db.update(habilitacoes).set({ excecaoEm: new Date(), excecaoPor: u.id, excecaoMotivo: motivo, atualizadoEm: new Date() }).where(eq(habilitacoes.leadId, leadId));
    await this.crm.evento(leadId, 'sistema', `⚠ Liberada sem a documentação completa por ${u.nome}. Motivo: ${motivo}`, u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'liberar_excecao', entidade: 'habilitacao', entidadeId: leadId, dados: { motivo } });
    const l = await this.lead(leadId);
    const etapa = await this.etapaDoLead(l);
    if (!(await this.cfg()).contratoAutomatico) return { ok: true, assinado: false };
    if (etapa?.chave === 'documentos') await this.irPara(leadId, 'contrato', u.id);
    return this.garantirContrato(leadId, u.id, true).catch((e) => ({ ok: false, motivo: (e as Error).message }));
  }

  /** Cancela o link do contrato que ainda não foi assinado (dados errados, modelo errado…). Depois, "Gerar contrato" faz outro. */
  async cancelarContrato(leadId: string, u: UsuarioLogado) {
    const l = await this.lead(leadId);
    const c = await this.contratoAtual(l);
    if (!c) throw new BadRequestException('Não há contrato para cancelar.');
    if (c.status === 'assinado') throw new BadRequestException('O contrato já foi assinado; não dá para cancelar o link.');
    await this.db.update(documentos).set({ status: 'cancelado' }).where(eq(documentos.id, c.id));
    await this.db.update(habilitacoes).set({ contratoId: null, atualizadoEm: new Date() }).where(eq(habilitacoes.leadId, leadId));
    await this.crm.evento(leadId, 'sistema', `🚫 Link do contrato cancelado por ${u.nome}. Se a candidata abrir, o link não vale mais.`, u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'cancelar_contrato', entidade: 'documento', entidadeId: c.id });
    return { ok: true };
  }

  /** Passa para o cadastro da revendedora o que a candidata respondeu nos formulários e ainda está vazio no cadastro. */
  async completarCadastro(leadId: string, db: Executor = this.db) {
    const l = await this.lead(leadId, db);
    const pessoaId = await this.pessoaDoLead(l, db);
    if (!pessoaId) return [];
    const [ct] = await db.select({ ex: crmContatos.camposExtras, email: crmContatos.email }).from(crmContatos).where(eq(crmContatos.id, l.contatoId));
    const d = dadosDoCard(l.camposExtras as Record<string, unknown>, ct?.ex);
    if (ct?.email && !d.email) d.email = ct.email;
    const [p] = await db.select().from(pessoas).where(eq(pessoas.id, pessoaId));
    if (!p) return [];
    const mapa: Record<keyof typeof d, keyof typeof p> = { documento: 'documento', email: 'email', nascimento: 'nascimento', rg: 'rg', profissao: 'profissao', estadoCivil: 'estadoCivil', localTrabalho: 'localTrabalho', cep: 'cep', logradouro: 'logradouro', numero: 'numero', complemento: 'complemento', bairro: 'bairro', cidade: 'cidade', uf: 'uf', instagram: 'instagram' };
    const set: Record<string, string> = {};
    for (const [k, v] of Object.entries(d) as [keyof typeof d, string][]) if (v && !p[mapa[k]]) set[mapa[k]] = v;
    if (set.documento) {
      const [dup] = await db.select({ id: pessoas.id }).from(pessoas).where(and(eq(pessoas.documento, set.documento), eq(pessoas.tipo, 'representante'), sql`${pessoas.id} <> ${pessoaId}`));
      if (dup) delete set.documento;
    }
    if (Object.keys(set).length) await db.update(pessoas).set(set).where(eq(pessoas.id, pessoaId));
    return Object.keys(set);
  }

  /** O que falta no cadastro para o contrato sair (usa os campos que o modelo de contrato tem). */
  async dadosFaltando(leadId: string) {
    const l = await this.lead(leadId);
    const pessoaId = await this.pessoaDoLead(l);
    if (!pessoaId) return [];
    await this.completarCadastro(leadId);
    return this.documentosSvc.faltando(pessoaId, 'contrato');
  }

  /** Modo manual: gera o contrato (se ainda não houver) sem mandar; a equipe copia o link e envia. */
  async linkContrato(leadId: string, usuarioId: string) {
    const r = await this.gerarContrato(leadId, usuarioId, false, false);
    if (!r.ok) throw new BadRequestException(r.motivo ?? 'O contrato não foi gerado.');
    const c = await this.contratoAtual(await this.lead(leadId));
    if (!c) throw new BadRequestException('Contrato não encontrado.');
    return { link: `${urlPublica()}/assinar/${c.token}`, status: c.status };
  }

  /** A maleta (pedido) mais recente da candidata e o documento dela (promissória com o pedido), se houver. */
  private async pedidoAtual(l: Lead) {
    const pessoaId = await this.pessoaDoLead(l);
    if (!pessoaId) return null;
    const [m] = await this.db
      .select({ id: maletas.id, numero: maletas.numero, status: maletas.status })
      .from(maletas)
      .where(and(eq(maletas.representanteId, pessoaId), inArray(maletas.status, ['aberta', 'acertada'])))
      .orderBy(desc(maletas.criadoEm))
      .limit(1);
    if (!m) return null;
    const [d] = await this.db
      .select({ id: documentos.id, status: documentos.status, token: documentos.token, assinadoEm: documentos.assinadoEm })
      .from(documentos)
      .where(and(eq(documentos.maletaId, m.id), eq(documentos.tipo, 'promissoria'), inArray(documentos.status, ['pendente', 'assinado'])))
      .orderBy(sql`${documentos.status} = 'assinado' desc`, desc(documentos.criadoEm))
      .limit(1);
    return { pessoaId, maleta: m, documento: d ?? null };
  }

  /**
   * Manda pelo WhatsApp do sistema, numa mensagem só, o contrato e o pedido (promissória com as peças) para assinar.
   * Gera o que ainda não existe; o que já foi assinado não vai.
   */
  async enviarLinks(leadId: string, d: { contrato: boolean; pedido: boolean }, usuarioId: string) {
    const l = await this.lead(leadId);
    const pessoaId = await this.pessoaDoLead(l);
    if (!pessoaId) throw new BadRequestException('O card ainda não tem cadastro de pessoa.');
    const docs: { id: string; tipo: string; titulo: string; token: string }[] = [];
    if (d.contrato) {
      await this.linkContrato(leadId, usuarioId);
      const c = await this.contratoAtual(await this.lead(leadId));
      if (c && c.status === 'pendente') docs.push({ id: c.id, tipo: 'contrato', titulo: 'Contrato', token: c.token });
    }
    if (d.pedido) {
      const p = await this.pedidoAtual(l);
      if (!p) throw new BadRequestException('Ainda não há pedido (maleta) montado para ela.');
      await this.linkPedido(leadId, usuarioId);
      const p2 = await this.pedidoAtual(l);
      if (p2?.documento && p2.documento.status === 'pendente') docs.push({ id: p2.documento.id, tipo: 'promissoria', titulo: `Pedido nº ${p2.maleta.numero}`, token: p2.documento.token });
    }
    if (!docs.length) throw new BadRequestException('Não há nada pendente de assinatura para enviar.');
    const [pe] = await this.db.select({ nome: pessoas.nome, telefone: pessoas.telefone1 }).from(pessoas).where(eq(pessoas.id, pessoaId));
    const r = await this.envioDoc.enviarPacote({ pessoaId, telefone: pe?.telefone ?? null, nome: pe?.nome ?? l.titulo, documentos: docs }, usuarioId);
    await this.crm.evento(leadId, 'sistema', `📤 Enviado pelo WhatsApp: ${docs.map((x) => (x.tipo === 'contrato' ? 'contrato' : x.titulo.toLowerCase())).join(' e ')} para assinar.`, usuarioId);
    return r;
  }

  /** Gera (se ainda não houver) o link do pedido da candidata: a promissória da maleta, com as peças. Não manda. */
  async linkPedido(leadId: string, usuarioId: string) {
    const p = await this.pedidoAtual(await this.lead(leadId));
    if (!p) throw new BadRequestException('Ainda não há pedido (maleta) montado para ela.');
    let d = p.documento;
    if (!d) {
      const g = await this.documentosSvc.gerar(this.db, { pessoaId: p.pessoaId, tipo: 'promissoria', maletaId: p.maleta.id }, usuarioId);
      if (!g) throw new BadRequestException('Não há modelo de nota promissória ativo.');
      d = { id: g.id, status: g.status, token: g.token, assinadoEm: g.assinadoEm };
      await this.crm.evento(leadId, 'sistema', `📦 Link do pedido nº ${p.maleta.numero} gerado para assinatura.`, usuarioId);
    }
    return { link: `${urlPublica()}/assinar/${d.token}`, status: d.status, numero: p.maleta.numero };
  }

  private async gerarContrato(leadId: string, usuarioId: string | null, reenviar: boolean, enviar = true) {
    const l = await this.lead(leadId);
    const pessoaId = await this.pessoaDoLead(l);
    if (!pessoaId) throw new BadRequestException('Falta a aprovação comercial (a revendedora ainda não foi criada).');
    const s = await this.situacao(leadId);
    const [h] = await this.db.select({ excecaoEm: habilitacoes.excecaoEm }).from(habilitacoes).where(eq(habilitacoes.leadId, leadId));
    if (!s.completo && !h?.excecaoEm) throw new BadRequestException('O contrato só sai com a documentação completa (ou com a liberação excepcional do jurídico).');
    let c = await this.contratoAtual(l);
    let novo = false;
    if (!c) {
      const falta = await this.dadosFaltando(leadId);
      if (falta.length) {
        const msg = `Faltam no cadastro: ${falta.join(', ')}. Complete o cadastro da revendedora e use "Gerar contrato".`;
        await this.crm.evento(leadId, 'sistema', `⚠ Contrato não gerado. ${msg}`, usuarioId);
        if (reenviar) throw new BadRequestException(`O contrato não foi gerado. ${msg}`);
        await this.tarefaParaJuridico(leadId, 'Completar o cadastro para gerar o contrato', 1).catch(() => undefined);
        return { ok: false, motivo: msg };
      }
      const g = await this.documentosSvc.gerar(this.db, { pessoaId, tipo: 'contrato' }, usuarioId, false);
      if (!g) {
        await this.crm.evento(leadId, 'sistema', '⚠ Não há modelo de contrato ativo (Configurações › Modelos de documento): o contrato não foi gerado.', usuarioId);
        return { ok: false, motivo: 'sem modelo de contrato' };
      }
      novo = true;
      c = await this.contratoAtual(l);
    }
    if (!c) return { ok: false, motivo: 'contrato não encontrado' };
    await this.db.update(habilitacoes).set({ contratoId: c.id, atualizadoEm: new Date() }).where(eq(habilitacoes.leadId, leadId));
    if (c.status === 'assinado') {
      if (enviar) await this.irPara(leadId, 'aprovacao_final', usuarioId);
      return { ok: true, assinado: true };
    }
    if (!enviar) {
      if (novo) await this.crm.evento(leadId, 'sistema', '📝 Link do contrato gerado para assinatura.', usuarioId);
      return { ok: true, assinado: false };
    }
    if (novo || reenviar) {
      const r = await this.envioDoc.enviarLink(c.id, { whatsapp: true, email: true }, usuarioId);
      await this.crm.evento(leadId, 'sistema', `📝 Contrato ${novo ? 'gerado e enviado' : 'reenviado'} para assinatura (WhatsApp: ${r.whatsapp ?? '—'}; e-mail: ${r.email ?? '—'}).`, usuarioId);
    }
    return { ok: true, assinado: false };
  }

  private async irPara(leadId: string, chave: string, usuarioId: string | null) {
    const l = await this.lead(leadId);
    const alvo = await this.etapaChave(l.funilId, chave);
    if (!alvo || alvo.id === l.etapaId) return;
    await this.crm.moverLead(leadId, alvo.id, { usuarioId, origem: 'habilitacao' });
  }

  private async aoAssinar(d: { documentoId: string; pessoaId: string; tipo: string }) {
    const manual = !(await this.cfg()).contratoAutomatico;
    if (manual && (d.tipo === 'contrato' || d.tipo === 'promissoria')) await this.talvezAssinouTudo(d.pessoaId, d.tipo);
    if (d.tipo !== 'contrato') return;
    // Gatilho "Contrato assinado": vale para o card aberto da pessoa em qualquer funil de recrutamento (ex.: mandar o vídeo do app).
    const abertos = await this.db
      .select({ id: crmLeads.id })
      .from(crmLeads)
      .innerJoin(crmFunis, eq(crmFunis.id, crmLeads.funilId))
      .where(and(eq(crmFunis.tipo, 'recrutamento'), eq(crmLeads.status, 'aberto'), sql`(${crmLeads.pessoaId} = ${d.pessoaId} or ${crmLeads.candidaturaId} in (select id from candidaturas where pessoa_id = ${d.pessoaId}))`));
    for (const l of abertos) this.crm.emitir({ tipo: 'contrato_assinado', leadId: l.id });
    const ls = await this.db
      .select({ id: crmLeads.id })
      .from(crmLeads)
      .innerJoin(crmFunis, eq(crmFunis.id, crmLeads.funilId))
      .innerJoin(crmEtapas, eq(crmEtapas.id, crmLeads.etapaId))
      .where(and(eq(crmFunis.tipo, 'recrutamento'), eq(crmLeads.status, 'aberto'), sql`(${crmLeads.pessoaId} = ${d.pessoaId} or ${crmLeads.candidaturaId} in (select id from candidaturas where pessoa_id = ${d.pessoaId}))`, inArray(crmEtapas.chave, ['documentos', 'contrato'])));
    if (manual) return;
    for (const l of ls) {
      const s = await this.situacao(l.id);
      if (!s.completo) continue;
      await this.crm.evento(l.id, 'sistema', '✍️ Contrato assinado pela candidata. Falta a aprovação final.');
      await this.irPara(l.id, 'aprovacao_final', null);
      await this.tarefaParaJuridico(l.id, 'Aprovação final do cadastro', 1);
    }
  }

  /** Modo manual: contrato e pedido assinados → o card vai para a etapa seguinte (Contrato e pedido assinados). */
  private async talvezAssinouTudo(pessoaId: string, tipo: string) {
    const ls = await this.db
      .select({ id: crmLeads.id })
      .from(crmLeads)
      .innerJoin(crmFunis, eq(crmFunis.id, crmLeads.funilId))
      .innerJoin(crmEtapas, eq(crmEtapas.id, crmLeads.etapaId))
      .where(and(eq(crmFunis.tipo, 'recrutamento'), eq(crmLeads.status, 'aberto'), sql`(${crmLeads.pessoaId} = ${pessoaId} or ${crmLeads.candidaturaId} in (select id from candidaturas where pessoa_id = ${pessoaId}))`, eq(crmEtapas.chave, 'contrato')));
    for (const { id } of ls) {
      const l = await this.lead(id);
      const c = await this.contratoAtual(l);
      const p = await this.pedidoAtual(l);
      const pedidoOk = p?.documento?.status === 'assinado';
      if (c?.status === 'assinado' && pedidoOk) {
        await this.crm.evento(id, 'sistema', `✍️ Contrato e pedido nº ${p!.maleta.numero} assinados pela candidata.`);
        await this.irPara(id, 'aprovacao_final', null);
        await this.tarefaParaJuridico(id, 'Aprovação final do cadastro', 1);
      } else {
        await this.crm.evento(id, 'sistema', tipo === 'contrato' ? `✍️ Contrato assinado. ${p ? `Falta assinar o pedido nº ${p.maleta.numero}.` : 'Falta o pedido: gere o link quando ele estiver montado.'}` : `✍️ Pedido${p ? ` nº ${p.maleta.numero}` : ''} assinado. Falta assinar o contrato.`);
      }
    }
  }

  // ───────────── Aprovação final (libera o pedido) ─────────────

  /** Já teve a aprovação final e o card saiu da etapa (moveram para trás): volta para "Pedido liberado" sem aprovar de novo. */
  async voltarParaLiberado(leadId: string, u: UsuarioLogado) {
    const [h] = await this.db.select({ finalEm: habilitacoes.finalEm }).from(habilitacoes).where(eq(habilitacoes.leadId, leadId));
    if (!h?.finalEm) throw new BadRequestException('Este card ainda não teve a aprovação final.');
    const l = await this.lead(leadId);
    const alvo = await this.etapaChave(l.funilId, 'aprovada');
    if (!alvo) throw new BadRequestException('O funil não tem a etapa de pedido liberado.');
    if (alvo.id === l.etapaId) return { ok: true };
    await this.irPara(leadId, 'aprovada', u.id);
    await this.crm.evento(leadId, 'sistema', `↩️ ${u.nome} voltou o card para "${alvo.nome}" (aprovação final já feita antes).`, u.id);
    return { ok: true };
  }

  async aprovarFinal(leadId: string, u: UsuarioLogado) {
    if (!(await this.podeJuridico(u))) throw new ForbiddenException('Só o jurídico dá a aprovação final (Configurações › Habilitação).');
    const l = await this.lead(leadId);
    const pessoaId = await this.pessoaDoLead(l);
    if (!pessoaId) throw new BadRequestException('Falta a aprovação comercial.');
    const s = await this.situacao(leadId);
    if (!s.completo) {
      const [hx] = await this.db.select({ excecaoEm: habilitacoes.excecaoEm }).from(habilitacoes).where(eq(habilitacoes.leadId, leadId));
      if (!hx?.excecaoEm) throw new BadRequestException('A documentação não está completa.');
    }
    const c = await this.contratoAtual(l);
    if (c?.status !== 'assinado') throw new BadRequestException('O contrato ainda não foi assinado.');
    await this.garantir(leadId);
    await this.db.update(habilitacoes).set({ finalEm: new Date(), finalPor: u.id, atualizadoEm: new Date() }).where(eq(habilitacoes.leadId, leadId));
    await this.db.update(pessoas).set({ status: 'ativo' }).where(eq(pessoas.id, pessoaId));
    if (l.candidaturaId) {
      await this.db.update(candidaturas).set({ etapa: 'aprovada', atualizadoEm: new Date() }).where(eq(candidaturas.id, l.candidaturaId));
      await this.db.insert(candidaturaNotas).values({ candidaturaId: l.candidaturaId, usuarioId: u.id, texto: 'Aprovação final: revendedora ativa e liberada para o primeiro pedido.' });
    }
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'aprovar_final', entidade: 'pessoa', entidadeId: pessoaId, dados: { leadId } });
    await this.crm.evento(leadId, 'sistema', `🏁 Aprovação final por ${u.nome}. Revendedora ativa e liberada para o primeiro pedido.`, u.id);
    await this.irPara(leadId, 'aprovada', u.id);
    await this.db.update(crmTarefas).set({ feitaEm: new Date() }).where(and(eq(crmTarefas.leadId, leadId), isNull(crmTarefas.feitaEm), inArray(crmTarefas.titulo, ['Conferir documentos', 'Aprovação final do cadastro'])));
    const cfg = await this.cfg();
    for (const id of cfg.comercial) await this.db.insert(crmTarefas).values({ leadId, titulo: 'Liberada: montar o primeiro pedido', venceEm: new Date(Date.now() + 24 * 3600_000), responsavelId: id, criadoPor: u.id });
    if (cfg.avisarAprovacao) {
      const [ct] = await this.db.select({ nome: crmContatos.nome }).from(crmContatos).where(eq(crmContatos.id, l.contatoId));
      await this.mandarParaCandidata(leadId, preencher(cfg.mensagemAprovada, { primeiro_nome: primeiro(ct?.nome ?? ''), nome: ct?.nome ?? '' })).catch(() => undefined);
    }
    return { ok: true, pessoaId };
  }

  // ───────────── Mensagens, lembretes e tarefas ─────────────

  linkPublico(token: string) {
    return `${urlPublica()}/documentos-cadastro/${token}`;
  }

  /** Manda pelo número da última conversa com a candidata (ou o primeiro número ativo que aceita texto livre). */
  private async mandarParaCandidata(leadId: string, texto: string) {
    const l = await this.lead(leadId);
    const [cv] = await this.db
      .select({ id: crmConversas.id })
      .from(crmConversas)
      .innerJoin(crmCanais, eq(crmCanais.id, crmConversas.canalId))
      .where(and(eq(crmConversas.contatoId, l.contatoId), eq(crmCanais.ativo, true), isNull(crmCanais.excluidoEm), sql`${crmCanais.tipo} not in ('oficial','instagram')`))
      .orderBy(sql`${crmConversas.ultimaMensagemEm} desc nulls last`)
      .limit(1);
    let conversaId = cv?.id;
    if (!conversaId) {
      const cs = await this.db.select({ id: crmCanais.id, tipo: crmCanais.tipo }).from(crmCanais).where(and(eq(crmCanais.ativo, true), isNull(crmCanais.excluidoEm))).orderBy(asc(crmCanais.criadoEm));
      const canal = cs.find((c) => c.tipo !== 'oficial' && c.tipo !== 'instagram') ?? cs.find((c) => c.tipo !== 'instagram');
      if (!canal) throw new Error('nenhum número de WhatsApp ativo');
      conversaId = (await this.canais.garantirConversa(l.contatoId, canal.id, 'resolvida')).id;
    }
    await this.canais.enviar({ conversaId, tipo: 'texto', texto, leadId });
  }

  /** Manda agora a lista do que falta (botão no card, entrada na Documentação e lembretes). */
  async cobrarPendencias(leadId: string, usuarioId: string | null, lembrete = false) {
    const s = await this.situacao(leadId);
    if (!s.pendenciasCandidata.length) return { enviado: false, motivo: s.aConferir.length ? 'Tudo enviado; falta só a conferência do jurídico.' : 'Não há pendências.' };
    const l = await this.lead(leadId);
    const h = await this.garantir(leadId);
    const [ct] = await this.db.select({ nome: crmContatos.nome }).from(crmContatos).where(eq(crmContatos.id, l.contatoId));
    const texto = preencher(s.cfg.mensagemPendencias, { primeiro_nome: primeiro(ct?.nome ?? ''), nome: ct?.nome ?? '', pendencias: s.pendenciasCandidata.join('\n'), link: this.linkPublico(h.token) });
    await this.mandarParaCandidata(leadId, texto);
    await this.db.update(habilitacoes).set({ ultimoLembreteEm: new Date(), lembretes: lembrete ? h.lembretes + 1 : h.lembretes, atualizadoEm: new Date() }).where(eq(habilitacoes.leadId, leadId));
    await this.crm.evento(leadId, 'sistema', `📨 ${lembrete ? `Lembrete ${h.lembretes + 1}` : 'Pendências enviadas'} para a candidata: ${s.pendenciasCandidata.map((p) => p.replace(/^• /, '')).join('; ')}.`, usuarioId);
    return { enviado: true };
  }

  /** Lembretes automáticos: cards em Documentação com pendência da candidata, no horário e no intervalo configurados. */
  async lembretes(agora = new Date(), ignorarHorario = false) {
    const cfg = await this.cfg();
    if (!cfg.ativo || !cfg.lembrete.ativo) return { enviados: 0 };
    const j = { envioDias: cfg.lembrete.dias, envioInicio: cfg.lembrete.inicio, envioFim: cfg.lembrete.fim, envioIntervaloMinS: 0, envioIntervaloMaxS: 0 };
    if (!ignorarHorario && !dentroDaJanela(j, agora)) return { enviados: 0 };
    const ls = await this.db
      .select({ id: crmLeads.id, lembretes: habilitacoes.lembretes, ultimo: habilitacoes.ultimoLembreteEm })
      .from(crmLeads)
      .innerJoin(crmEtapas, eq(crmEtapas.id, crmLeads.etapaId))
      .innerJoin(crmFunis, eq(crmFunis.id, crmLeads.funilId))
      .innerJoin(habilitacoes, eq(habilitacoes.leadId, crmLeads.id))
      .where(and(eq(crmFunis.tipo, 'recrutamento'), eq(crmEtapas.chave, 'documentos'), eq(crmLeads.status, 'aberto'), sql`${habilitacoes.lembretes} < ${cfg.lembrete.maximo}`));
    let enviados = 0;
    for (const l of ls) {
      if (l.ultimo && agora.getTime() - l.ultimo.getTime() < cfg.lembrete.intervaloDias * 86400_000 - 30 * 60_000) continue;
      try {
        const r = await this.cobrarPendencias(l.id, null, true);
        if (r.enviado) enviados++;
      } catch (e) {
        await this.crm.evento(l.id, 'sistema', `Lembrete de documentos não foi: ${(e as Error).message}`);
      }
    }
    return { enviados };
  }

  private async tarefaParaJuridico(leadId: string, titulo: string, horas: number) {
    const cfg = await this.cfg();
    const ids = cfg.juridico.length ? cfg.juridico : [null];
    for (const id of ids) {
      const [ja] = await this.db.select({ id: crmTarefas.id }).from(crmTarefas).where(and(eq(crmTarefas.leadId, leadId), eq(crmTarefas.titulo, titulo), isNull(crmTarefas.feitaEm), id ? eq(crmTarefas.responsavelId, id) : sql`true`)).limit(1);
      if (!ja) await this.db.insert(crmTarefas).values({ leadId, titulo, venceEm: new Date(Date.now() + horas * 3600_000), responsavelId: id });
    }
  }

  private async fecharTarefaSeConferido(leadId: string) {
    const s = await this.situacao(leadId);
    if (s.aConferir.length) return;
    await this.db.update(crmTarefas).set({ feitaEm: new Date() }).where(and(eq(crmTarefas.leadId, leadId), eq(crmTarefas.titulo, 'Conferir documentos'), isNull(crmTarefas.feitaEm)));
  }

  /** Entradas de etapa: comercial avisado, pendências para a candidata, contrato gerado. */
  private async aoEntrarNaEtapa(leadId: string, etapaId: string) {
    const [e] = await this.db.select().from(crmEtapas).where(eq(crmEtapas.id, etapaId));
    if (!e?.chave || !ETAPAS_HABILITACAO.includes(e.chave as never)) return;
    const cfg = await this.cfg();
    if (!cfg.ativo || (await this.funilTipo(e.funilId)) !== 'recrutamento') return;
    const [l] = await this.db.select().from(crmLeads).where(eq(crmLeads.id, leadId));
    if (!l || l.etapaId !== etapaId) return;
    if (e.chave === 'aprovacao_comercial') {
      for (const id of cfg.comercial) {
        const [ja] = await this.db.select({ id: crmTarefas.id }).from(crmTarefas).where(and(eq(crmTarefas.leadId, leadId), eq(crmTarefas.titulo, 'Aprovação comercial'), isNull(crmTarefas.feitaEm), eq(crmTarefas.responsavelId, id))).limit(1);
        if (!ja) await this.db.insert(crmTarefas).values({ leadId, titulo: 'Aprovação comercial', venceEm: new Date(Date.now() + 24 * 3600_000), responsavelId: id });
      }
    } else if (e.chave === 'documentos') {
      await this.db.update(crmTarefas).set({ feitaEm: new Date() }).where(and(eq(crmTarefas.leadId, leadId), eq(crmTarefas.titulo, 'Aprovação comercial'), isNull(crmTarefas.feitaEm)));
      const h = await this.garantir(leadId);
      if (!h.comercialEm) return;
      const enviou = await this.cobrarPendencias(leadId, null).catch(async (err) => {
        await this.crm.evento(leadId, 'sistema', `Pendências não foram para a candidata: ${(err as Error).message}`);
        return null;
      });
      if (enviou && !enviou.enviado) await this.talvezAvancar(leadId, null);
    } else if (e.chave === 'contrato') {
      if (!cfg.contratoAutomatico) {
        await this.crm.evento(leadId, 'sistema', '📝 Documentação ok. Gere o link do contrato e, quando o pedido estiver montado, o link do pedido (aba Habilitação do card).');
        return;
      }
      await this.garantirContrato(leadId, null).catch((err) => this.crm.evento(leadId, 'sistema', `Contrato: ${(err as Error).message}`));
    }
  }

  // ───────────── Página pública (link da candidata) ─────────────

  async porToken(token: string) {
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) throw new NotFoundException('Link inválido.');
    const [h] = await this.db.select().from(habilitacoes).where(eq(habilitacoes.token, token));
    if (!h) throw new NotFoundException('Link inválido ou expirado.');
    return h;
  }

  async verPublico(token: string) {
    const h = await this.porToken(token);
    const l = await this.lead(h.leadId);
    const [ct] = await this.db.select({ nome: crmContatos.nome }).from(crmContatos).where(eq(crmContatos.id, l.contatoId));
    const s = await this.situacao(h.leadId);
    const e = await this.etapaDoLead(l);
    // Aprovada no comercial e com o card ainda antes da aprovação final (inclusive em etapas próprias, como "Em análise"):
    // o link recebe; o documento que chega leva o card para Documentação.
    const contrato = await this.etapaChave(l.funilId, 'contrato');
    const aberto = l.status === 'aberto' && !!h.comercialEm && !!e && e.tipo === 'aberta' && (['aprovacao_comercial', 'documentos', 'contrato'].includes(e.chave ?? '') || (!!contrato && e.ordem <= contrato.ordem));
    return {
      nome: primeiro(ct?.nome ?? ''),
      aberto,
      completo: s.completo,
      itens: s.itens.filter((i) => s.cfg.documentos.some((d) => d.chave === i.chave)).map((i) => ({ chave: i.chave, nome: i.nome, dica: i.dica, obrigatorio: i.obrigatorio, status: i.status, motivo: i.motivo, enviados: i.arquivos.filter((a) => a.status !== 'recusado').length })),
      referencias: s.referencias.map((r) => ({ nome: r.nome, relacao: r.relacao, telefone: `(${r.telefone.slice(-11, -9)}) •••••-${r.telefone.slice(-4)}` })),
      referenciasMin: s.cfg.referencias,
    };
  }

  async enviarPublico(token: string, item: string, a: { conteudo: Buffer; mime: string; nome?: string | null }) {
    const h = await this.porToken(token);
    const v = await this.verPublico(token);
    if (!v.aberto) throw new BadRequestException('Este cadastro não está recebendo documentos agora. Fale com a Aritana.');
    return this.adicionarDocumento(h.leadId, item, a, 'candidata', null).then(() => ({ ok: true }));
  }

  async referenciasPublico(token: string, refs: { nome: string; telefone: string; relacao?: string | null }[]) {
    const h = await this.porToken(token);
    const v = await this.verPublico(token);
    if (!v.aberto) throw new BadRequestException('Este cadastro não está recebendo informações agora. Fale com a Aritana.');
    return this.salvarReferencias(h.leadId, refs, null);
  }
}
