import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, PermissaoAlguma, Publico, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { and, asc, eq, gte, isNull, lt } from 'drizzle-orm';
import { crmLeads, crmTarefas, usuarios } from '../db/schema';
import { validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { urlPublica } from '../comum/url';
import { AgendaService, TIPOS_COMPROMISSO, type TipoCompromisso } from './agenda.service';
import { GoogleService } from './google.service';

const dataHora = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Data e hora inválidas').transform((v) => new Date(v));
const texto = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => v || null);
const linkSeguro = z.string().trim().max(500).nullable().optional().transform((v) => v || null).refine((v) => !v || /^https:\/\//i.test(v), 'O link precisa começar com https://');
const base = {
  titulo: texto(150),
  inicio: dataHora,
  duracaoMin: z.number().int().min(5).max(12 * 60),
  online: z.boolean(),
  local: texto(200),
  link: linkSeguro,
  responsavelId: z.string().uuid().nullable().optional(),
  observacao: texto(1000),
  avisar: z.boolean().default(true),
  forcar: z.boolean().optional(),
};
const novo = z.object({
  ...base,
  tipo: z.enum(Object.keys(TIPOS_COMPROMISSO) as [TipoCompromisso]),
  pessoaId: z.string().uuid().nullable().optional(),
  leadId: z.string().uuid().nullable().optional(),
  maletaId: z.string().uuid().nullable().optional(),
  convidadoNome: texto(120),
  convidadoTelefone: texto(30),
});

/**
 * Quem vê a agenda de toda a equipe (e filtra por usuário): a gestão, isto é, quem pode excluir na Agenda ou no CRM.
 * As demais pessoas veem só a própria agenda (compromissos e tarefas em que são responsáveis).
 */
export const veAgendaDaEquipe = (u: UsuarioLogado) => temPermissao(u.permissoes, 'agenda', 'excluir') || temPermissao(u.permissoes, 'crm', 'excluir');

@Controller('agenda')
export class AgendaController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: AgendaService, private readonly google: GoogleService, private readonly auditoria: AuditoriaService, private readonly config: ConfiguracoesService) {}

  /** Tarefas do CRM no período, para aparecer na agenda (do usuário, ou de quem a gestão filtrar). */
  @Get('tarefas')
  @Permissao('agenda', 'ver')
  async tarefas(@Usuario() u: UsuarioLogado, @Query('de') de?: string, @Query('ate') ate?: string, @Query('responsavelId') responsavelId?: string, @Query('tema') tema?: string) {
    const ini = de && !Number.isNaN(Date.parse(de)) ? new Date(de) : new Date(Date.now() - 86_400_000);
    const fim = ate && !Number.isNaN(Date.parse(ate)) ? new Date(ate) : new Date(ini.getTime() + 8 * 86_400_000);
    if (fim.getTime() - ini.getTime() > 120 * 86_400_000) return [];
    const equipe = veAgendaDaEquipe(u);
    const resp = responsavelId && /^[0-9a-f-]{36}$/i.test(responsavelId) ? responsavelId : responsavelId === 'ninguem' ? 'ninguem' : null;
    const quem = !equipe ? eq(crmTarefas.responsavelId, u.id) : resp === 'ninguem' ? isNull(crmTarefas.responsavelId) : resp ? eq(crmTarefas.responsavelId, resp) : undefined;
    return this.db
      .select({ id: crmTarefas.id, titulo: crmTarefas.titulo, tema: crmTarefas.tema, venceEm: crmTarefas.venceEm, feitaEm: crmTarefas.feitaEm, responsavelId: crmTarefas.responsavelId, responsavel: usuarios.nome, leadId: crmTarefas.leadId, card: crmLeads.titulo })
      .from(crmTarefas)
      .innerJoin(crmLeads, eq(crmLeads.id, crmTarefas.leadId))
      .leftJoin(usuarios, eq(usuarios.id, crmTarefas.responsavelId))
      .where(and(gte(crmTarefas.venceEm, ini), lt(crmTarefas.venceEm, fim), quem, tema ? eq(crmTarefas.tema, tema.slice(0, 40)) : undefined))
      .orderBy(asc(crmTarefas.venceEm))
      .limit(800);
  }

  /** Temas das tarefas (Reunião, Garantia, Acompanhar…). */
  @Get('temas')
  @PermissaoAlguma(['agenda', 'ver'], ['crm', 'ver'])
  async temas() {
    return (await this.config.ler('temas_tarefa')).temas;
  }

  /** Acrescenta um tema novo à lista (direto da tela da tarefa). */
  @Post('temas')
  @Permissao('crm', 'editar')
  async novoTema(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const { tema } = validar(z.object({ tema: z.string().trim().min(2, 'Escreva o tema').max(40) }), body);
    const atual = (await this.config.ler('temas_tarefa')).temas;
    if (atual.some((t) => t.toLowerCase() === tema.toLowerCase())) return atual;
    if (atual.length >= 40) throw new BadRequestException('Já são 40 temas: remova algum antes.');
    const temas = [...atual, tema];
    await this.config.salvar('temas_tarefa', { temas });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'tema_tarefa', dados: { tema } });
    return temas;
  }

  @Delete('temas/:tema')
  @Permissao('configuracoes', 'editar')
  async removerTema(@Param('tema') tema: string) {
    const atual = (await this.config.ler('temas_tarefa')).temas;
    const temas = atual.filter((t) => t !== tema);
    if (!temas.length) throw new BadRequestException('Deixe pelo menos um tema.');
    await this.config.salvar('temas_tarefa', { temas });
    return temas;
  }

  @Get()
  @Permissao('agenda', 'ver')
  listar(@Usuario() u: UsuarioLogado, @Query('de') de?: string, @Query('ate') ate?: string, @Query('responsavelId') responsavelId?: string, @Query('pessoaId') pessoaId?: string, @Query('leadId') leadId?: string) {
    const ini = de && !Number.isNaN(Date.parse(de)) ? new Date(de) : new Date(Date.now() - 86_400_000);
    const fim = ate && !Number.isNaN(Date.parse(ate)) ? new Date(ate) : new Date(ini.getTime() + 8 * 86_400_000);
    if (fim.getTime() - ini.getTime() > 120 * 86_400_000) return [];
    const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
    // Sem visão da equipe: só a própria agenda (no card ou na ficha de alguém, vê o que é daquela pessoa).
    const doCard = !!uuid(leadId) || !!uuid(pessoaId);
    const resp = veAgendaDaEquipe(u) || doCard ? uuid(responsavelId) : u.id;
    return this.svc.listar({ de: ini, ate: fim, responsavelId: resp, pessoaId: uuid(pessoaId), leadId: uuid(leadId), incluirCancelados: doCard });
  }

  @Get('tipos')
  @Permissao('agenda', 'ver')
  tipos(@Usuario() u: UsuarioLogado) {
    return { equipe: veAgendaDaEquipe(u), tipos: TIPOS_COMPROMISSO, google: { configurado: this.google.configurado, conectado: this.google.conectado, conta: this.google.conta, retorno: this.google.retorno } };
  }

  @Post()
  @Permissao('agenda', 'criar')
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(novo, body);
    const c = await this.svc.criar(d, u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'agenda', entidadeId: c.id, dados: { tipo: d.tipo, inicio: d.inicio } });
    return c;
  }

  @Patch(':id')
  @Permissao('agenda', 'editar')
  async editar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    // Sem o padrão de "avisar": remarcar não pode religar o aviso de quem marcou sem aviso.
    const d = validar(z.object({ ...base, avisar: z.boolean().optional() }).partial(), body);
    const c = await this.svc.editar(id, d, u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'agenda', entidadeId: id, dados: { inicio: c.inicio } });
    return c;
  }

  /** Abre a conversa do CRM com quem vai participar (para o botão "Conversa" no card da agenda). */
  @Post(':id/conversa')
  @Permissao('crm', 'ver')
  conversa(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.conversaDoCompromisso(id);
  }

  @Post(':id/situacao')
  @Permissao('agenda', 'editar')
  async situacao(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ status: z.enum(['confirmado', 'realizado', 'faltou', 'cancelado']), motivo: texto(300) }), body);
    const c = await this.svc.situacao(id, d.status, u.id, d.motivo);
    await this.auditoria.registrar({ usuarioId: u.id, acao: d.status === 'cancelado' ? 'cancelar' : 'editar', entidade: 'agenda', entidadeId: id, dados: d });
    return c;
  }

  /** Para a equipe (e os testes) mandarem os lembretes na hora. */
  @Post('lembretes')
  @Permissao('agenda', 'editar')
  lembretes() {
    return this.svc.enviarLembretes();
  }

  // ───── Conta Google (Agenda + Meet) ─────

  @Get('google/conectar')
  @Permissao('configuracoes', 'editar')
  conectar(@Usuario() u: UsuarioLogado) {
    return { url: this.google.urlConectar(u.id) };
  }

  /** Volta do Google depois de autorizar. Público porque quem chega é o navegador vindo do Google; o "state" amarra ao pedido. */
  @Publico()
  @Get('google/retorno')
  async retorno(@Query('code') code: string | undefined, @Query('state') state: string | undefined, @Query('error') erro: string | undefined, @Res() res: Response) {
    const volta = (q: string) => res.redirect(302, `${urlPublica()}/agenda?google=${q}`);
    if (erro || !code || !state) return volta(erro === 'access_denied' ? 'negado' : 'erro');
    try {
      const r = await this.google.concluir(code, state);
      await this.auditoria.registrar({ usuarioId: r.usuarioId, acao: 'editar', entidade: 'integracao', entidadeId: null, dados: { google: 'conectado', conta: r.conta } });
      return volta('ok');
    } catch {
      return volta('erro');
    }
  }

  /** Depois de mudar os participantes das reuniões: atualiza os convidados das reuniões já marcadas no Google. */
  @Post('google/reaplicar-convidados')
  @Permissao('configuracoes', 'editar')
  reaplicarConvidados() {
    return this.svc.reaplicarConvidados();
  }

  @Post('google/desconectar')
  @Permissao('configuracoes', 'editar')
  async desconectar(@Usuario() u: UsuarioLogado) {
    await this.google.desconectar(u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'integracao', entidadeId: null, dados: { google: 'desconectado' } });
    return { ok: true };
  }
}
