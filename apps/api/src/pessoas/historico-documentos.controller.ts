import { BadRequestException, Body, Controller, Delete, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { ArquivosService, TIPOS_MIDIA } from '../arquivos/arquivos.service';
import { documentos, habilitacaoDocumentos, maletaAnexos, maletas, usuarios } from '../db/schema';

const TIPOS_ANEXO = ['pedido_assinado', 'promissoria_assinada', 'outro'] as const;
const NOMES_ANEXO: Record<string, string> = { pedido_assinado: 'Pedido assinado', promissoria_assinada: 'Promissória assinada', outro: 'Documento' };
const ACEITOS = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX = 10 * 1024 * 1024;

/**
 * Histórico de documentos da revendedora: contrato, e em cada pedido (ciclo) a promissória e o pedido assinados,
 * mais os documentos do cadastro (RG, CPF…). Nada some quando a maleta é acertada.
 */
@Controller()
export class HistoricoDocumentosController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly arquivos: ArquivosService,
    private readonly auditoria: AuditoriaService,
  ) {}

  @Get('pessoas/:id/historico-documentos')
  @Permissao('rede', 'ver')
  async historico(@Param('id', ParseUUIDPipe) id: string) {
    const ms = await this.db
      .select({ id: maletas.id, numero: maletas.numero, status: maletas.status, dataRetirada: maletas.dataRetirada, dataLimite: maletas.dataLimite, criadoEm: maletas.criadoEm })
      .from(maletas)
      .where(eq(maletas.representanteId, id))
      .orderBy(desc(maletas.criadoEm));
    const docs = await this.db
      .select({ id: documentos.id, tipo: documentos.tipo, titulo: documentos.titulo, status: documentos.status, token: documentos.token, criadoEm: documentos.criadoEm, assinadoEm: documentos.assinadoEm, maletaId: documentos.maletaId })
      .from(documentos)
      .where(eq(documentos.pessoaId, id))
      .orderBy(desc(documentos.criadoEm));
    const anexos = await this.db
      .select({ id: maletaAnexos.id, maletaId: maletaAnexos.maletaId, tipo: maletaAnexos.tipo, nome: maletaAnexos.nome, mime: maletaAnexos.mime, tamanho: maletaAnexos.tamanho, criadoEm: maletaAnexos.criadoEm, por: usuarios.nome })
      .from(maletaAnexos)
      .leftJoin(usuarios, eq(usuarios.id, maletaAnexos.usuarioId))
      .where(eq(maletaAnexos.pessoaId, id))
      .orderBy(desc(maletaAnexos.criadoEm));
    const cadastro = await this.db.execute<{ id: string; item: string; nome_arquivo: string; mime: string; status: string; criado_em: string }>(sql`
      select d.id, d.item, d.nome_arquivo, d.mime, d.status, d.criado_em
      from habilitacao_documentos d join crm_leads l on l.id = d.lead_id
      where l.pessoa_id = ${id} or l.candidatura_id in (select c.id from candidaturas c where c.pessoa_id = ${id})
      order by d.criado_em desc`);
    return {
      gerais: docs.filter((d) => !d.maletaId),
      ciclos: ms.map((m) => ({ maleta: m, documentos: docs.filter((d) => d.maletaId === m.id), anexos: anexos.filter((a) => a.maletaId === m.id) })),
      cadastro: cadastro.rows.map((d) => ({ id: d.id, item: d.item, nome: d.nome_arquivo, mime: d.mime, status: d.status, criadoEm: d.criado_em })),
    };
  }

  /** Anexa ao pedido o pedido/promissória assinados no papel (foto ou PDF). */
  @Post('maletas/:id/anexos')
  @Permissao('maletas', 'editar')
  async anexar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ tipo: z.enum(TIPOS_ANEXO), nome: z.string().trim().max(150).optional(), mime: z.string().max(100), base64: z.string().min(10) }), body);
    const mime = d.mime.split(';')[0].trim().toLowerCase();
    if (!ACEITOS.has(mime)) throw new BadRequestException('Envie foto (JPG, PNG, WEBP) ou PDF.');
    const conteudo = Buffer.from(d.base64.replace(/^data:[^,]+,/, ''), 'base64');
    if (!conteudo.length) throw new BadRequestException('O arquivo está vazio.');
    if (conteudo.length > MAX) throw new BadRequestException('O arquivo pode ter no máximo 10 MB.');
    const [m] = await this.db.select({ id: maletas.id, numero: maletas.numero, pessoaId: maletas.representanteId }).from(maletas).where(eq(maletas.id, id));
    if (!m) throw new NotFoundException('Pedido não encontrado.');
    const arquivo = await this.arquivos.salvarPrivado(conteudo, mime, 'pedidos');
    const nome = (d.nome?.trim() || `${NOMES_ANEXO[d.tipo]} - pedido ${m.numero}`).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 150);
    const ext = TIPOS_MIDIA[mime] ?? 'bin';
    const [a] = await this.db
      .insert(maletaAnexos)
      .values({ maletaId: m.id, pessoaId: m.pessoaId, tipo: d.tipo, arquivo, nome: nome.toLowerCase().endsWith(`.${ext}`) ? nome : `${nome}.${ext}`, mime, tamanho: conteudo.length, usuarioId: u.id })
      .returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'anexar', entidade: 'maleta', entidadeId: m.id, dados: { tipo: d.tipo, anexo: a.id } });
    return a;
  }

  @Get('maletas/anexos/:id/arquivo')
  @Permissao('rede', 'ver')
  async arquivoAnexo(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const [a] = await this.db.select().from(maletaAnexos).where(eq(maletaAnexos.id, id));
    const caminho = a ? this.arquivos.caminhoPrivado(a.arquivo, 'pedidos') : null;
    if (!a || !caminho) throw new NotFoundException('Arquivo não encontrado.');
    this.enviar(res, caminho, a.mime, a.nome);
  }

  @Delete('maletas/anexos/:id')
  @Permissao('maletas', 'excluir')
  async apagar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const [a] = await this.db.delete(maletaAnexos).where(eq(maletaAnexos.id, id)).returning();
    if (!a) throw new NotFoundException('Arquivo não encontrado.');
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'apagar_anexo', entidade: 'maleta', entidadeId: a.maletaId, dados: { tipo: a.tipo, nome: a.nome } });
    return { ok: true };
  }

  /** Documento do cadastro (RG, CPF, comprovante) visto pela ficha da revendedora. */
  @Get('pessoas/:id/documentos-cadastro/:docId/arquivo')
  @Permissao('rede', 'ver')
  async arquivoCadastro(@Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Res() res: Response) {
    const r = await this.db.execute<{ id: string }>(sql`
      select d.id from habilitacao_documentos d join crm_leads l on l.id = d.lead_id
      where d.id = ${docId} and (l.pessoa_id = ${id} or l.candidatura_id in (select c.id from candidaturas c where c.pessoa_id = ${id}))`);
    if (!r.rows.length) throw new NotFoundException('Documento não encontrado.');
    const [d] = await this.db.select().from(habilitacaoDocumentos).where(eq(habilitacaoDocumentos.id, docId));
    const caminho = d ? this.arquivos.caminhoPrivado(d.arquivo, 'habilitacao') : null;
    if (!d || !caminho) throw new NotFoundException('Arquivo não encontrado.');
    this.enviar(res, caminho, d.mime, d.nomeArquivo);
  }

  private enviar(res: Response, caminho: string, mime: string, nome: string) {
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(nome)}`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(caminho);
  }
}
