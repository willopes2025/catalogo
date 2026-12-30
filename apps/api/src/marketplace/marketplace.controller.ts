import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Permissao, Usuario, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { MarketplaceService, TITULO_MAX } from './marketplace.service';

const ids = z.array(z.string().uuid()).min(1).max(500);
const pacote = z.object({ altura: z.number().min(0.5).max(100), largura: z.number().min(0.5).max(100), comprimento: z.number().min(0.5).max(100) });

/** Preparo das peças para o Mercado Livre (fotos, título, descrição, peso, embalagem e preço), com ajuda da IA. */
@Controller('marketplace/ml')
export class MarketplaceController {
  constructor(private readonly svc: MarketplaceService) {}

  @Get()
  @Permissao('produtos', 'ver')
  listar() {
    return this.svc.listar();
  }

  @Get('sugerir')
  @Permissao('produtos', 'ver')
  sugerir(@Query('limite') limite?: string) {
    return this.svc.sugerir(Math.min(Math.max(Number(limite) || 30, 1), 200));
  }

  @Post('selecionar')
  @Permissao('produtos', 'editar')
  selecionar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ ids, incluir: z.boolean() }), body);
    return this.svc.selecionar(d.ids, d.incluir, u.id);
  }

  @Post('completar')
  @Permissao('produtos', 'editar')
  completar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ ids, fotos: z.boolean().default(true), textos: z.boolean().default(true), medidas: z.boolean().default(true), preco: z.boolean().default(true), acrescimoPct: z.number().min(0).max(100).default(0), pacote: pacote.default({ altura: 4, largura: 10, comprimento: 12 }) }), body);
    return this.svc.completar(d.ids, d, u.id);
  }

  @Get('execucao')
  @Permissao('produtos', 'ver')
  execucao() {
    return this.svc.execucao;
  }

  @Post(':id/aprovar')
  @Permissao('produtos', 'editar')
  aprovar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ fotos: z.array(z.string().max(300)).max(12).default([]), titulo: z.string().trim().max(TITULO_MAX, `Título de até ${TITULO_MAX} letras`).nullable().optional(), descricao: z.string().trim().max(4000).nullable().optional(), peso: z.number().int().min(1).max(5000).nullable().optional(), pacote: pacote.nullable().optional(), preco: z.number().int().min(1).nullable().optional() }), body);
    return this.svc.aprovar(id, d, u.id);
  }

  @Post(':id/descartar')
  @Permissao('produtos', 'editar')
  descartar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.descartar(id, u.id);
  }

  @Patch(':id')
  @Permissao('produtos', 'editar')
  editar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = (body ?? {}) as Record<string, unknown>;
    const d = validar(z.object({ titulo: z.string().trim().max(TITULO_MAX, `Título de até ${TITULO_MAX} letras`).nullable().optional(), preco: z.number().int().min(1).nullable().optional(), peso: z.number().int().min(1).max(5000).nullable().optional(), pacote: pacote.nullable().optional() }), body);
    // Só o que veio no corpo muda.
    return this.svc.editar(id, Object.fromEntries(Object.entries(d).filter(([k]) => k in b)), u.id);
  }
}
