import { Body, Controller, Get, Headers, Param, Post, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Publico } from '../comum/auth';
import { validar } from '../comum/validacao';
import { urlPublica } from '../comum/url';
import { ImplantacaoController } from './implantacao.controller';

const ROTULO: Record<string, string> = { ok: 'Pronto', pendente: 'Falta', atencao: 'Em teste', opcional: 'Opcional' };

/**
 * Ponte com o Hub da Wide (hub.wideic.com): o Hub lê a tela de Implantação no mesmo formato e marca os itens
 * que só uma pessoa confirma. Só com a chave HUB_CHAVE (cabeçalho x-hub-chave); sem a variável, fica desligado.
 */
@Controller('hub/implantacao')
export class HubImplantacaoController {
  constructor(private readonly implantacao: ImplantacaoController) {}

  private conferir(chave?: string) {
    const certa = process.env.HUB_CHAVE?.trim();
    if (!certa) throw new UnauthorizedException('Ponte com o Hub desligada (falta HUB_CHAVE).');
    const a = createHash('sha256').update(certa).digest();
    const b = createHash('sha256').update(chave ?? '').digest();
    if (!timingSafeEqual(a, b)) throw new UnauthorizedException('Chave do Hub inválida.');
  }

  @Get()
  @Publico()
  async ler(@Headers('x-hub-chave') chave?: string) {
    this.conferir(chave);
    const r = await this.implantacao.listar();
    const base = urlPublica();
    const grupos: { nome: string; dica: null; itens: unknown[] }[] = [];
    for (const i of r.itens) {
      let g = grupos.find((x) => x.nome === i.grupo);
      if (!g) grupos.push((g = { nome: i.grupo, dica: null, itens: [] }));
      g.itens.push({
        chave: i.chave,
        titulo: i.titulo,
        descricao: i.descricao,
        status: i.status,
        rotulo: ROTULO[i.status],
        valor: i.status === 'ok' ? 'ok' : 'pendente',
        detalhe: i.detalhe ?? null,
        link: i.link ? `${base}${i.link}` : null,
        editavel: !!i.manual,
        nota: null,
        por: i.confirmadoPor ?? null,
        em: i.confirmadoEm ?? null,
      });
    }
    return {
      sistema: 'Sistema Aritana',
      tela: `${base}/configuracoes?aba=implantacao`,
      feitos: r.feitos,
      total: r.total,
      grupos,
      opcoes: [{ valor: 'ok', rotulo: 'Feito' }, { valor: 'pendente', rotulo: 'Falta' }],
    };
  }

  @Post(':chave')
  @Publico()
  async marcar(@Headers('x-hub-chave') chave: string | undefined, @Param('chave') item: string, @Body() body: unknown) {
    this.conferir(chave);
    const d = validar(z.object({ valor: z.enum(['ok', 'pendente']), por: z.string().max(120).optional() }), body);
    const u = { id: null, nome: `${d.por || 'Wide'} (pelo Hub)` } as never;
    return this.implantacao.confirmar(u, { chave: item, feito: d.valor === 'ok' });
  }
}
