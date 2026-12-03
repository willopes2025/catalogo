import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Permissao, Publico, Usuario, type UsuarioLogado } from '../comum/auth';
import { centavos, validar } from '../comum/validacao';
import { Limitador } from '../comum/limitador';
import { FORMAS } from '../vendas/vendas.service';
import { LojaService, ORDENS } from './loja.service';

const pedidosSite = new Limitador(10, 60 * 60_000, 'Muitos pedidos enviados deste aparelho. Fale com a gente pelo WhatsApp.');
const uuidOuVazio = z.string().uuid().optional().or(z.literal('').transform(() => undefined));
const filtroCatalogo = z.object({
  busca: z.string().trim().max(80).optional(),
  categoriaId: z.union([z.string().uuid(), z.literal('sem'), z.literal('')]).optional().transform((v) => v || undefined),
  situacao: z.enum(['liberadas', 'fora', 'todas']).optional(),
  estoque: z.enum(['com', 'sem', 'todos']).optional(),
});

/** Site da Aritana (sem login): vitrine, peça, carrinho e pedido. */
@Controller('publico/loja')
export class LojaPublicaController {
  constructor(private readonly svc: LojaService) {}

  @Publico()
  @Get()
  inicio() {
    return this.svc.inicio();
  }

  /** O painel pergunta ao abrir num endereço desconhecido: é o site da loja? */
  @Publico()
  @Get('dominio')
  async dominio() {
    const c = await this.svc.cfg();
    return { dominio: c.dominio || null };
  }

  @Publico()
  @Get('destaques')
  destaques() {
    return this.svc.destaques();
  }

  @Publico()
  @Get('produtos')
  produtos(@Query() q: Record<string, string>) {
    const f = validar(
      z.object({
        busca: z.string().trim().max(80).optional(),
        categoriaId: uuidOuVazio,
        ordem: z.enum(ORDENS).optional().catch(undefined),
        pagina: z.coerce.number().int().min(1).max(500).optional(),
        precoMin: z.coerce.number().int().min(0).optional(),
        precoMax: z.coerce.number().int().min(0).optional(),
      }),
      q,
    );
    return this.svc.produtos(f);
  }

  @Publico()
  @Get('produtos/:id')
  produto(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.produto(id);
  }

  @Publico()
  @Post('carrinho')
  carrinho(@Body() body: unknown) {
    const d = validar(z.object({ itens: z.array(z.object({ produtoId: z.string().uuid(), quantidade: z.number().int().min(1).max(50) })).max(60) }), body);
    return this.svc.conferirCarrinho(d.itens);
  }

  @Publico()
  @Post('pedido')
  pedido(@Body() body: unknown, @Req() req: Request) {
    pedidosSite.usar(req.ip ?? '?');
    if ((body as { site?: string })?.site) return { numero: 0, token: '', total: 0, reservaHoras: 0, whatsapp: null };
    const d = validar(
      z.object({
        itens: z.array(z.object({ produtoId: z.string().uuid(), quantidade: z.number().int().min(1).max(50) })).min(1, 'O carrinho está vazio').max(60),
        nome: z.string().trim().min(3, 'Informe seu nome').max(120),
        telefone: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length >= 10 && v.length <= 13, 'WhatsApp com DDD'),
        email: z.string().trim().email('E-mail inválido').max(120).nullable().optional().or(z.literal('').transform(() => null)),
        cidade: z.string().trim().max(80).nullable().optional().transform((v) => v || null),
        entrega: z.enum(['retirar', 'entregar', 'combinar']).default('combinar'),
        endereco: z.string().trim().max(300).nullable().optional().transform((v) => v || null),
        observacao: z.string().trim().max(500).nullable().optional().transform((v) => v || null),
        consentimento: z.literal(true, { message: 'É preciso autorizar o contato para enviar o pedido.' }),
        origem: z.record(z.string(), z.string()).optional(),
      }),
      body,
    );
    const utm = Object.fromEntries(Object.entries(d.origem ?? {}).filter(([k, v]) => /^(utm_[a-z]+|ref|fbclid|gclid)$/.test(k) && typeof v === 'string').map(([k, v]) => [k, v.slice(0, 200)]));
    return this.svc.criarPedido(d, utm);
  }

  @Publico()
  @Get('pedido/:token')
  verPedido(@Param('token') token: string) {
    return this.svc.verPedido(token);
  }
}

/** Equipe: pedidos do site e gestão do catálogo. */
@Controller()
export class LojaController {
  constructor(private readonly svc: LojaService) {}

  @Get('loja/pedidos')
  @Permissao('vendas', 'ver')
  listar(@Query('status') status?: string) {
    return this.svc.listar(['abertos', 'novo', 'confirmado', 'faturado', 'cancelado'].includes(status ?? '') ? status : undefined);
  }

  @Post('loja/pedidos/:id/confirmar')
  @Permissao('vendas', 'editar')
  confirmar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.confirmar(id, u.id);
  }

  @Post('loja/pedidos/:id/faturar')
  @Permissao('vendas', 'criar')
  faturar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ pagamentos: z.array(z.object({ forma: z.enum(FORMAS), valor: centavos.refine((v) => v > 0, 'Valor do pagamento'), parcelas: z.number().int().min(1).max(12).optional() })).min(1, 'Informe como a cliente pagou') }), body);
    return this.svc.faturar(id, d.pagamentos, u.id);
  }

  @Post('loja/pedidos/:id/cancelar')
  @Permissao('vendas', 'editar')
  cancelar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().max(300).nullable().optional() }), body ?? {});
    return this.svc.cancelar(id, d.motivo ?? null, u.id);
  }

  @Get('catalogo-gestao/pecas')
  @Permissao('produtos', 'ver')
  pecas(@Query() q: Record<string, string>) {
    const f = validar(filtroCatalogo.extend({ pagina: z.coerce.number().int().min(1).max(1000).optional() }), q);
    return this.svc.pecasCatalogo(f);
  }

  /** Só a gestão libera ou tira peças do catálogo (como a diretoria no Jueri). */
  @Post('catalogo-gestao/liberar')
  @Permissao('configuracoes', 'editar')
  liberar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ ids: z.array(z.string().uuid()).max(5000).optional(), filtro: filtroCatalogo.optional(), liberar: z.boolean() }).refine((x) => x.ids?.length || x.filtro, 'Escolha as peças'), body);
    return this.svc.liberar(d, u.id);
  }
}
