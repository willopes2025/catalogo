import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Permissao, Publico, Usuario, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { Limitador } from '../comum/limitador';
import { HabilitacaoService } from './habilitacao.service';

const arquivoSchema = z.object({
  item: z.string().trim().min(2).max(40),
  nome: z.string().trim().max(150).optional(),
  mime: z.string().max(120),
  base64: z.string().min(4).max(14_000_000, 'O arquivo pode ter no máximo 10 MB'),
});
const referenciasSchema = z.object({
  referencias: z.array(z.object({ nome: z.string().trim().min(3, 'Nome da referência').max(120), telefone: z.string().trim().min(8, 'Telefone da referência').max(30), relacao: z.string().trim().max(60).nullable().optional() })).max(5),
});
const decodificar = (b64: string) => Buffer.from(b64.replace(/^data:[^;]+;base64,/, ''), 'base64');

/** Habilitação da candidata no card do recrutamento. */
@Controller('crm')
export class HabilitacaoController {
  constructor(private readonly svc: HabilitacaoService) {}

  @Get('leads/:id/habilitacao')
  @Permissao('crm', 'ver')
  estado(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.estado(id, u);
  }

  @Post('leads/:id/habilitacao/aprovar-comercial')
  @Permissao('crm', 'editar')
  aprovarComercial(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ modeloTrabalho: z.enum(['consignado', 'revenda', 'afiliado']) }), body);
    return this.svc.aprovarComercial(id, d.modeloTrabalho, u);
  }

  @Post('leads/:id/habilitacao/documentos')
  @Permissao('crm', 'editar')
  async documento(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = (body ?? {}) as Record<string, unknown>;
    if (b.mensagemId) {
      const d = validar(z.object({ item: z.string().trim().min(2).max(40), mensagemId: z.string().uuid() }), body);
      return this.svc.documentoDaConversa(id, d.item, d.mensagemId, u.id);
    }
    const d = validar(arquivoSchema, body);
    return this.svc.adicionarDocumento(id, d.item, { conteudo: decodificar(d.base64), mime: d.mime, nome: d.nome }, 'equipe', u.id);
  }

  @Get('habilitacao/documentos/:docId/arquivo')
  @Permissao('crm', 'ver')
  async arquivo(@Param('docId', ParseUUIDPipe) docId: string, @Res() res: Response) {
    const { d, caminho } = await this.svc.arquivo(docId);
    res.setHeader('Content-Type', d.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.nomeArquivo)}`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(caminho);
  }

  @Patch('habilitacao/documentos/:docId')
  @Permissao('crm', 'editar')
  conferir(@Usuario() u: UsuarioLogado, @Param('docId', ParseUUIDPipe) docId: string, @Body() body: unknown) {
    const d = validar(z.object({ aprovado: z.boolean(), motivo: z.string().trim().max(300).nullable().optional() }), body);
    return this.svc.conferir(docId, d.aprovado, d.motivo ?? null, u);
  }

  @Delete('habilitacao/documentos/:docId')
  @Permissao('crm', 'editar')
  remover(@Usuario() u: UsuarioLogado, @Param('docId', ParseUUIDPipe) docId: string) {
    return this.svc.removerDocumento(docId, u);
  }

  @Put('leads/:id/habilitacao/referencias')
  @Permissao('crm', 'editar')
  referencias(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(referenciasSchema, body);
    return this.svc.salvarReferencias(id, d.referencias, u.id);
  }

  @Post('leads/:id/habilitacao/cobrar')
  @Permissao('crm', 'editar')
  cobrar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.cobrarPendencias(id, u.id);
  }

  @Post('leads/:id/habilitacao/contrato')
  @Permissao('crm', 'editar')
  contrato(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.garantirContrato(id, u.id, true);
  }

  /** Gera o link do contrato sem mandar (a equipe copia e envia). */
  @Post('leads/:id/habilitacao/contrato/link')
  @Permissao('crm', 'editar')
  linkContrato(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.linkContrato(id, u.id);
  }

  /** Gera o link do pedido (promissória da maleta mais recente, com as peças) sem mandar. */
  @Post('leads/:id/habilitacao/pedido/link')
  @Permissao('crm', 'editar')
  linkPedido(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.linkPedido(id, u.id);
  }

  /** Manda o contrato e/ou o pedido pelo WhatsApp do sistema, numa mensagem só. */
  @Post('leads/:id/habilitacao/enviar-links')
  @Permissao('crm', 'editar')
  enviarLinks(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ contrato: z.boolean().default(true), pedido: z.boolean().default(true) }), body ?? {});
    return this.svc.enviarLinks(id, d, u.id);
  }

  @Post('leads/:id/habilitacao/contrato/cancelar')
  @Permissao('crm', 'editar')
  cancelarContrato(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.cancelarContrato(id, u);
  }

  /** Puxa para o cadastro da revendedora o que ela respondeu nos formulários (só preenche o que está vazio). */
  @Post('leads/:id/habilitacao/completar-cadastro')
  @Permissao('crm', 'editar')
  async completar(@Param('id', ParseUUIDPipe) id: string) {
    const preenchidos = await this.svc.completarCadastro(id);
    return { preenchidos, faltando: await this.svc.dadosFaltando(id) };
  }

  @Post('leads/:id/habilitacao/excecao')
  @Permissao('crm', 'editar')
  excecao(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().min(5, 'Explique o motivo').max(500) }), body);
    return this.svc.liberarExcecao(id, d.motivo, u);
  }

  /** Diretoria/gerência libera a ida para uma etapa travada (o próprio usuário ou o login dela digitado na hora). */
  @Post('leads/:id/mover-autorizado')
  @Permissao('crm', 'editar')
  moverAutorizado(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(
      z.object({ etapaId: z.string().uuid(), motivo: z.string().trim().min(5, 'Explique o motivo').max(500), email: z.string().trim().max(200).optional(), senha: z.string().max(200).optional() }),
      body,
    );
    return this.svc.moverAutorizado(id, d.etapaId, d.motivo, u, d.email ? { email: d.email, senha: d.senha ?? '' } : undefined);
  }

  @Get('habilitacao/sou-gestao')
  async souGestao(@Usuario() u: UsuarioLogado) {
    return { gestao: await this.svc.podeGestao(u) };
  }

  @Post('leads/:id/habilitacao/voltar-liberado')
  @Permissao('crm', 'editar')
  voltarLiberado(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.voltarParaLiberado(id, u);
  }

  @Post('leads/:id/habilitacao/aprovar-final')
  @Permissao('crm', 'editar')
  aprovarFinal(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.aprovarFinal(id, u);
  }

  /** Roda os lembretes agora (fora do horário também), para testar ou destravar. */
  @Post('habilitacao/lembretes')
  @Permissao('configuracoes', 'editar')
  lembretes() {
    return this.svc.lembretes(new Date(), true);
  }
}

const envios = new Limitador(40, 60 * 60_000, 'Muitos envios.');

/** Link que a candidata abre (sem login) para mandar os documentos e as referências. */
@Controller('publico/habilitacao')
export class HabilitacaoPublicaController {
  constructor(private readonly svc: HabilitacaoService) {}

  private limitar(req: Request, token: string) {
    const chave = `${req.ip ?? '?'}:${token.slice(0, 12)}`;
    envios.verificar(chave);
    envios.registrar(chave);
  }

  @Publico()
  @Get(':token')
  ver(@Param('token') token: string) {
    return this.svc.verPublico(token);
  }

  @Publico()
  @Post(':token/documentos')
  async documento(@Param('token') token: string, @Body() body: unknown, @Req() req: Request) {
    this.limitar(req, token);
    const d = validar(arquivoSchema, body);
    const conteudo = decodificar(d.base64);
    if (!conteudo.length) throw new BadRequestException('O arquivo está vazio.');
    return this.svc.enviarPublico(token, d.item, { conteudo, mime: d.mime, nome: d.nome });
  }

  @Publico()
  @Put(':token/referencias')
  referencias(@Param('token') token: string, @Body() body: unknown, @Req() req: Request) {
    this.limitar(req, token);
    const d = validar(referenciasSchema, body);
    return this.svc.referenciasPublico(token, d.referencias);
  }
}
