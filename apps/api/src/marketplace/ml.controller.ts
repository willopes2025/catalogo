import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditoriaService } from '../comum/auditoria.service';
import { Permissao, Publico, Usuario, type UsuarioLogado } from '../comum/auth';
import { urlPublica } from '../comum/url';
import { validar } from '../comum/validacao';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { MlAnunciosService } from './ml-anuncios.service';
import { MlClienteService } from './ml-cliente.service';
import { MlPedidosService } from './ml-pedidos.service';

const atributo = z.object({ id: z.string().regex(/^[A-Z0-9_]{1,60}$/), value_id: z.string().max(60).optional(), value_name: z.string().trim().max(255).optional() });

/** Mercado Livre: conexão da conta, anúncios e pedidos. */
@Controller()
export class MlController {
  constructor(private readonly ml: MlClienteService, private readonly anuncios: MlAnunciosService, private readonly pedidos: MlPedidosService, private readonly config: ConfiguracoesService, private readonly auditoria: AuditoriaService) {}

  @Get('marketplace/ml/conta')
  @Permissao('produtos', 'ver')
  async conta() {
    const local = await this.anuncios.local();
    return { configurado: this.ml.configurado, conectado: this.ml.conectado, conta: this.ml.conta, retorno: this.ml.retorno, notificacoes: this.ml.notificacoes, local: local ? { id: local.id, nome: local.nome } : null, config: await this.config.ler('mercado_livre'), disponivel: await this.anuncios.disponivelDaSelecao() };
  }

  @Get('marketplace/ml/conectar')
  @Permissao('configuracoes', 'editar')
  conectar(@Usuario() u: UsuarioLogado) {
    return { url: this.ml.urlConectar(u.id) };
  }

  @Post('marketplace/ml/desconectar')
  @Permissao('configuracoes', 'editar')
  async desconectar(@Usuario() u: UsuarioLogado) {
    await this.ml.desconectar(u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'integracao:mercado_livre', dados: { conexao: 'desligada' } });
    return { ok: true };
  }

  @Post('marketplace/ml/criar-local')
  @Permissao('configuracoes', 'editar')
  criarLocal(@Usuario() u: UsuarioLogado) {
    return this.anuncios.criarLocal(u.id);
  }

  /** Volta do Mercado Livre depois de autorizar; o "state" amarra ao pedido de quem clicou. */
  @Publico()
  @Get('integracoes/mercadolivre/retorno')
  async retorno(@Query('code') code: string | undefined, @Query('state') state: string | undefined, @Query('error') erro: string | undefined, @Res() res: Response) {
    const volta = (q: string) => res.redirect(302, `${urlPublica()}/produtos/mercado-livre?ml=${q}`);
    if (erro || !code || !state) return volta(erro === 'access_denied' ? 'negado' : 'erro');
    try {
      const r = await this.ml.concluir(code, state, (v) => this.anuncios.podeTrocarConta(v));
      await this.auditoria.registrar({ usuarioId: r.usuarioId, acao: 'editar', entidade: 'integracao:mercado_livre', dados: { conexao: 'ligada', conta: r.conta } });
      return volta('ok');
    } catch (e) {
      const m = (e as Error).message;
      return volta(['sem_offline', 'outra_conta', 'conta_fora_do_brasil'].includes(m) ? m : 'erro');
    }
  }

  @Publico()
  @Post('integracoes/mercadolivre/notificacoes')
  @HttpCode(200)
  aviso(@Body() body: Record<string, unknown>) {
    this.pedidos.receberAviso(body ?? {});
    return { ok: true };
  }

  @Post('marketplace/ml/sincronizar')
  @Permissao('produtos', 'editar')
  sincronizar() {
    return this.anuncios.sincronizar();
  }

  @Get('marketplace/ml/pedidos')
  @Permissao('vendas', 'ver')
  listarPedidos(@Query('situacao') situacao?: string, @Query('pagina') pagina?: string) {
    return this.pedidos.listar({ situacao, pagina: Number(pagina) || 1 });
  }

  @Post('marketplace/ml/pedidos/buscar')
  @Permissao('vendas', 'editar')
  async buscar() {
    return { conferidos: await this.pedidos.buscarNovos() };
  }

  @Post('marketplace/ml/pedidos/:id/venda')
  @Permissao('vendas', 'editar')
  venda(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.pedidos.lancarVenda(id, u.id);
  }

  @Post('marketplace/ml/pedidos/:id/nota')
  @Permissao('fiscal', 'editar')
  nota(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.pedidos.emitirNota(id, u.id);
  }

  @Post('marketplace/ml/pedidos/:id/enviar-nota')
  @Permissao('fiscal', 'editar')
  enviarNota(@Param('id', ParseUUIDPipe) id: string) {
    return this.pedidos.enviarNota(id);
  }

  @Get('marketplace/ml/pedidos/:id/etiqueta')
  @Permissao('vendas', 'ver')
  async etiqueta(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const a = await this.pedidos.etiqueta(id);
    res.setHeader('content-type', a.mime);
    res.setHeader('content-disposition', 'inline; filename="etiqueta-mercado-livre.pdf"');
    res.send(a.conteudo);
  }

  @Get('marketplace/ml/:id/ficha')
  @Permissao('produtos', 'ver')
  ficha(@Param('id', ParseUUIDPipe) id: string, @Query('categoria') categoria?: string) {
    return this.anuncios.ficha(id, categoria || undefined);
  }

  @Put('marketplace/ml/:id/ficha')
  @Permissao('produtos', 'editar')
  salvarFicha(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.anuncios.salvarFicha(id, validar(z.object({ categoriaId: z.string().regex(/^MLB\d+$/), atributos: z.array(atributo).max(100) }), body), u.id);
  }

  @Post('marketplace/ml/:id/conferir')
  @Permissao('produtos', 'editar')
  conferir(@Param('id', ParseUUIDPipe) id: string) {
    return this.anuncios.conferir(id);
  }

  @Post('marketplace/ml/:id/publicar')
  @Permissao('produtos', 'editar')
  publicar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.anuncios.publicar(id, u.id);
  }

  @Post('marketplace/ml/:id/vincular')
  @Permissao('produtos', 'editar')
  vincular(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.anuncios.vincular(id, validar(z.object({ codigo: z.string().trim().min(6).max(400) }), body).codigo, u.id);
  }

  @Post('marketplace/ml/:id/status')
  @Permissao('produtos', 'editar')
  status(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.anuncios.mudarStatus(id, validar(z.object({ status: z.enum(['active', 'paused']) }), body).status, u.id);
  }
}
