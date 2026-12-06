import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Post, ServiceUnavailableException } from '@nestjs/common';
import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { chamadoMensagens, chamados, usuarios } from '../db/schema';
import { EmailService } from '../integracoes/email.service';
import { AsaasService } from '../integracoes/asaas.service';
import { AssertivaService } from '../integracoes/assertiva.service';
import { FiscalService } from '../fiscal/fiscal.service';
import { SegredosService } from '../segredos/segredos.service';

const CATEGORIAS = ['erro', 'duvida', 'melhoria', 'acesso', 'financeiro', 'outro'] as const;
const PRIORIDADES = ['baixa', 'media', 'alta', 'urgente'] as const;
const anexosSchema = z.array(z.object({ nome: z.string().min(1).max(160), base64: z.string().min(1).max(14_000_000), tipo: z.string().max(80).nullish() })).max(5).default([]);

/** Hub da Wide (hub.wideic.com): onde os chamados vivem. Ligado quando o .env tem a HUB_CHAVE da ponte. */
function hub() {
  const chave = process.env.HUB_CHAVE?.trim();
  if (!chave) return null;
  const base = (process.env.HUB_URL || 'https://hub.wideic.com/v1').replace(/\/$/, '');
  return async <T>(metodo: 'GET' | 'POST', caminho: string, corpo?: unknown): Promise<T> => {
    let r: Response;
    try {
      r = await fetch(`${base}/ponte/suporte${caminho}`, { method: metodo, headers: { 'x-hub-chave': chave, ...(corpo ? { 'content-type': 'application/json' } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ServiceUnavailableException('O suporte da Wide não respondeu agora. Tente de novo em instantes.');
    }
    const t = await r.text();
    const j = t ? JSON.parse(t) : null;
    if (!r.ok) {
      const msg = Array.isArray(j?.message) ? j.message.join(' ') : j?.message ?? j?.mensagem;
      if (r.status === 404) throw new NotFoundException(msg || 'Chamado não encontrado.');
      if (r.status === 400) throw new BadRequestException(msg || 'Pedido recusado pelo suporte da Wide.');
      throw new ServiceUnavailableException(r.status === 401 ? 'O sistema não está autorizado no Hub da Wide (confira a HUB_CHAVE).' : msg || 'O suporte da Wide não respondeu agora.');
    }
    return j as T;
  };
}

interface ChamadoHub { numero: number; titulo: string; categoria: string; prioridade: string; status: string; solicitante: string | null; contato: string | null; criado_em: string; atualizado_em: string; mensagens: number; ultimo_autor: string | null }

/** Canal da Aritana com a Wide durante os 12 meses de suporte. Qualquer usuário pode abrir chamado. */
@Controller('suporte')
export class SuporteController {
  private migrou = false;
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly email: EmailService,
    private readonly asaas: AsaasService,
    private readonly assertiva: AssertivaService,
    private readonly fiscal: FiscalService,
    private readonly segredos: SegredosService,
  ) {}

  private veTodos(u: UsuarioLogado) {
    return temPermissao(u.permissoes, 'suporte', 'editar') || temPermissao(u.permissoes, 'configuracoes', 'ver');
  }

  /** Chamados abertos aqui antes da ligação com o Hub: vão uma vez para lá, com a conversa toda. */
  private async migrarLocais(h: NonNullable<ReturnType<typeof hub>>) {
    if (this.migrou) return;
    this.migrou = true;
    const locais = await this.db.select().from(chamados).where(and(isNull(chamados.hubNumero), ne(chamados.status, 'resolvido')));
    for (const c of locais) {
      const msgs = await this.db.select({ texto: chamadoMensagens.texto, daWide: chamadoMensagens.daWide, autor: usuarios.nome, email: usuarios.email, em: chamadoMensagens.criadoEm }).from(chamadoMensagens).leftJoin(usuarios, eq(usuarios.id, chamadoMensagens.usuarioId)).where(eq(chamadoMensagens.chamadoId, c.id)).orderBy(asc(chamadoMensagens.criadoEm));
      const [autor] = c.usuarioId ? await this.db.select({ nome: usuarios.nome, email: usuarios.email }).from(usuarios).where(eq(usuarios.id, c.usuarioId)) : [];
      const descricao = msgs.map((m, i) => (i === 0 ? m.texto : `— ${m.daWide ? 'Wide' : m.autor ?? 'Aritana'} em ${m.em.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}: ${m.texto}`)).join('\n\n') || c.titulo;
      try {
        const r = await h<{ numero: number }>('POST', '/chamados', { titulo: c.titulo.slice(0, 150), descricao: `${descricao}\n\n(chamado nº ${c.numero} aberto no sistema antes da ligação com o Hub)`.slice(0, 8000), categoria: CATEGORIAS.includes(c.tipo as never) ? c.tipo : 'duvida', prioridade: c.prioridade === 'normal' ? 'media' : c.prioridade, solicitante: autor?.nome ?? null, contato: autor?.email ?? null, tela: c.modulo ? `Módulo: ${c.modulo}` : null });
        await this.db.update(chamados).set({ hubNumero: r.numero }).where(eq(chamados.id, c.id));
      } catch {
        this.migrou = false; // tenta de novo na próxima vez
      }
    }
  }

  @Get('chamados')
  async listar(@Usuario() u: UsuarioLogado) {
    const h = hub();
    if (h) {
      await this.migrarLocais(h);
      const lista = await h<ChamadoHub[]>('GET', '/chamados');
      const meus = this.veTodos(u) ? lista : lista.filter((c) => (c.contato ?? '').toLowerCase() === u.email.toLowerCase());
      return { conectado: true, itens: meus.map((c) => ({ id: String(c.numero), numero: c.numero, titulo: c.titulo, categoria: c.categoria, prioridade: c.prioridade, status: c.status, autor: c.solicitante, criadoEm: c.criado_em, atualizadoEm: c.atualizado_em, mensagens: c.mensagens, respondido: c.ultimo_autor === 'wide' })) };
    }
    const itens = await this.db
      .select({ id: chamados.id, numero: chamados.numero, titulo: chamados.titulo, categoria: chamados.tipo, prioridade: chamados.prioridade, status: chamados.status, autor: usuarios.nome, criadoEm: chamados.criadoEm, atualizadoEm: chamados.atualizadoEm, mensagens: sql<number>`(select count(*)::int from ${chamadoMensagens} cm where cm.chamado_id = ${chamados.id})` })
      .from(chamados)
      .leftJoin(usuarios, eq(usuarios.id, chamados.usuarioId))
      .where(this.veTodos(u) ? undefined : eq(chamados.usuarioId, u.id))
      .orderBy(desc(chamados.atualizadoEm));
    return { conectado: false, itens: itens.map((c) => ({ ...c, respondido: false })) };
  }

  /** Só o próprio chamado, para quem não vê todos. */
  private async exigirDono(u: UsuarioLogado, contato: string | null | undefined) {
    if (!this.veTodos(u) && (contato ?? '').toLowerCase() !== u.email.toLowerCase()) throw new ForbiddenException('Chamado de outro usuário.');
  }

  @Get('chamados/:id')
  async obter(@Usuario() u: UsuarioLogado, @Param('id') id: string) {
    const h = hub();
    if (h) {
      const n = this.numero(id);
      const lista = await h<ChamadoHub[]>('GET', '/chamados');
      await this.exigirDono(u, lista.find((c) => c.numero === n)?.contato);
      const c = await h<{ numero: number; titulo: string; categoria: string; prioridade: string; status: string; criado_em: string; token: string; mensagens: { autor: string; nome: string | null; texto: string; em: string }[]; arquivos: { nome: string; url: string }[] }>('GET', `/chamados/${n}`);
      const base = (process.env.HUB_PORTAL_URL || 'https://clientes.wideic.com').replace(/\/$/, '');
      return { id: String(c.numero), numero: c.numero, titulo: c.titulo, categoria: c.categoria, prioridade: c.prioridade, status: c.status, criadoEm: c.criado_em, mensagens: c.mensagens.map((m, i) => ({ id: String(i), daWide: m.autor === 'wide', autor: m.nome, texto: m.texto, criadoEm: m.em })), arquivos: c.arquivos, podeEditarTexto: !c.mensagens.some((m) => m.autor === 'wide'), acompanhar: `${base}/portal/chamado/${c.token}` };
    }
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Chamado não encontrado.');
    const [c] = await this.db.select().from(chamados).where(eq(chamados.id, id));
    if (!c) throw new NotFoundException('Chamado não encontrado.');
    if (!this.veTodos(u) && c.usuarioId !== u.id) throw new ForbiddenException('Chamado de outro usuário.');
    const msgs = await this.db
      .select({ id: chamadoMensagens.id, texto: chamadoMensagens.texto, daWide: chamadoMensagens.daWide, autor: usuarios.nome, criadoEm: chamadoMensagens.criadoEm })
      .from(chamadoMensagens)
      .leftJoin(usuarios, eq(usuarios.id, chamadoMensagens.usuarioId))
      .where(eq(chamadoMensagens.chamadoId, id))
      .orderBy(asc(chamadoMensagens.criadoEm));
    return { id: c.id, numero: c.numero, titulo: c.titulo, categoria: c.tipo, prioridade: c.prioridade, status: c.status, criadoEm: c.criadoEm, mensagens: msgs, arquivos: [], podeEditarTexto: !msgs.some((m) => m.daWide), acompanhar: null };
  }

  private numero(id: string) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) throw new NotFoundException('Chamado não encontrado.');
    return n;
  }

  @Post('chamados')
  async abrir(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(
      z.object({
        titulo: z.string().trim().min(5, 'Descreva em poucas palavras').max(150),
        categoria: z.enum(CATEGORIAS).default('duvida'),
        modulo: z.string().max(40).optional().nullable(),
        tela: z.string().max(300).optional().nullable(),
        prioridade: z.enum(PRIORIDADES).default('media'),
        descricao: z.string().trim().min(10, 'Conte um pouco mais').max(5000),
        anexos: anexosSchema,
      }),
      body,
    );
    const h = hub();
    if (h) {
      const tela = [d.modulo ? `Módulo: ${d.modulo}` : null, d.tela].filter(Boolean).join(' · ') || null;
      const r = await h<{ numero: number }>('POST', '/chamados', { titulo: d.titulo, descricao: d.descricao, categoria: d.categoria, prioridade: d.prioridade, solicitante: u.nome, contato: u.email, tela, anexos: d.anexos });
      return { id: String(r.numero), numero: r.numero };
    }
    const [c] = await this.db.insert(chamados).values({ titulo: d.titulo, tipo: d.categoria, modulo: d.modulo ?? null, tela: d.tela ?? null, prioridade: d.prioridade, usuarioId: u.id }).returning();
    await this.db.insert(chamadoMensagens).values({ chamadoId: c.id, usuarioId: u.id, texto: d.descricao });
    const destino = this.segredos.v('EMAIL_SUPORTE');
    // O e-mail para a Wide sai em segundo plano: a tela não espera o servidor de e-mail.
    if (destino) void this.email.enviar(destino, `[Aritana] Chamado nº ${c.numero} · ${d.titulo}`, `${u.nome} (${u.email}) abriu um chamado de ${d.categoria}, prioridade ${d.prioridade}.\nMódulo: ${d.modulo ?? '—'}\nTela: ${d.tela ?? '—'}\n\n${d.descricao}`).catch(() => undefined);
    return { id: c.id, numero: c.numero };
  }

  @Post('chamados/:id/mensagens')
  async responder(@Usuario() u: UsuarioLogado, @Param('id') id: string, @Body() body: unknown) {
    const d = validar(z.object({ texto: z.string().trim().min(2).max(5000), anexos: anexosSchema }), body);
    const h = hub();
    if (h) {
      await this.obter(u, id);
      return h('POST', `/chamados/${this.numero(id)}/responder`, { texto: d.texto, nome: u.nome, anexos: d.anexos });
    }
    const c = await this.obter(u, id);
    await this.db.insert(chamadoMensagens).values({ chamadoId: id, usuarioId: u.id, texto: d.texto });
    await this.db.update(chamados).set({ status: c.status === 'resolvido' ? 'aberto' : c.status, atualizadoEm: new Date() }).where(eq(chamados.id, id));
    return { ok: true };
  }

  /** Corrigir o chamado (assunto, tipo, prioridade e, antes da resposta da Wide, o texto). */
  @Post('chamados/:id/editar')
  async editar(@Usuario() u: UsuarioLogado, @Param('id') id: string, @Body() body: unknown) {
    const d = validar(z.object({ titulo: z.string().trim().min(5, 'Descreva em poucas palavras').max(150).optional(), descricao: z.string().trim().min(10, 'Conte um pouco mais').max(5000).optional(), categoria: z.enum(CATEGORIAS).optional(), prioridade: z.enum(PRIORIDADES).optional() }), body);
    const c = await this.obter(u, id);
    if (['resolvido', 'fechado'].includes(c.status)) throw new BadRequestException('Chamado já encerrado: abra um novo, por favor.');
    if (d.descricao && !c.podeEditarTexto) throw new BadRequestException('A Wide já respondeu: para completar o pedido, mande uma mensagem no chamado.');
    const h = hub();
    if (h) return h('POST', `/chamados/${this.numero(id)}/editar`, { ...d, nome: u.nome });
    await this.db.update(chamados).set({ ...(d.titulo ? { titulo: d.titulo } : {}), ...(d.categoria ? { tipo: d.categoria } : {}), ...(d.prioridade ? { prioridade: d.prioridade } : {}), atualizadoEm: new Date() }).where(eq(chamados.id, id));
    if (d.descricao && c.mensagens[0]) await this.db.update(chamadoMensagens).set({ texto: d.descricao }).where(eq(chamadoMensagens.id, String(c.mensagens[0].id)));
    return { ok: true };
  }

  /** Desistir do chamado (resolveu sozinho, abriu por engano). */
  @Post('chamados/:id/cancelar')
  async cancelar(@Usuario() u: UsuarioLogado, @Param('id') id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().max(500).optional().nullable() }), body ?? {});
    await this.obter(u, id);
    const h = hub();
    if (h) return h('POST', `/chamados/${this.numero(id)}/cancelar`, { motivo: d.motivo ?? null, nome: u.nome });
    await this.db.insert(chamadoMensagens).values({ chamadoId: id, usuarioId: u.id, texto: `Chamado cancelado.${d.motivo ? ` Motivo: ${d.motivo}` : ''}` });
    await this.db.update(chamados).set({ status: 'fechado', atualizadoEm: new Date() }).where(eq(chamados.id, id));
    return { ok: true };
  }

  /** Situação do sistema e das integrações, para a aba Suporte. */
  @Get('status')
  async status() {
    const ini = Date.now();
    await this.db.execute(sql`select 1`);
    return {
      sistema: { ok: true, banco: `${Date.now() - ini} ms`, versao: process.env.npm_package_version ?? '0.1.0', ambiente: process.env.NODE_ENV ?? 'desenvolvimento' },
      integracoes: [
        { nome: 'Suporte ligado ao Hub da Wide', ligada: !!hub() },
        { nome: 'E-mail', ligada: this.email.configurado },
        { nome: 'Asaas', ligada: this.asaas.configurado },
        { nome: 'Assertiva', ligada: this.assertiva.configurada },
        { nome: `Emissor fiscal (${this.fiscal.ambiente})`, ligada: this.fiscal.configurado },
      ],
      ultimoBackup: process.env.ULTIMO_BACKUP_ARQUIVO ? await lerUltimoBackup(process.env.ULTIMO_BACKUP_ARQUIVO) : null,
    };
  }
}

async function lerUltimoBackup(arquivo: string) {
  try {
    const { readFile } = await import('node:fs/promises');
    return (await readFile(arquivo, 'utf8')).trim().slice(0, 40);
  } catch {
    return null;
  }
}
