import { BadRequestException, Body, Controller, Get, Inject, Post, Put, Query } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { configuracoes, contas, titulos } from '../db/schema';
import { contaDaVenda, NOME_FORMA } from '../vendas/vendas.service';

const DATA = /^\d{4}-\d{2}-\d{2}$/;
type ContasVenda = Record<string, { dinheiro?: string | null; pix?: string | null }>;

/**
 * Vendas por forma de pagamento: quanto entrou em dinheiro, Pix, débito, crédito… em cada loja ou evento,
 * para onde foi cada valor (conta do financeiro, maquininha a receber, com a cliente) e como estão os caixas.
 */
@Controller('financeiro')
export class VendasFormasController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditoria: AuditoriaService,
  ) {}

  @Get('vendas-por-forma')
  @Permissao('financeiro', 'ver')
  async resumo(@Query('de') de?: string, @Query('ate') ate?: string, @Query('empresaId') empresaId?: string) {
    const d0 = de && DATA.test(de) ? de : new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const d1 = ate && DATA.test(ate) ? ate : d0;
    const emp = empresaId && /^[0-9a-f-]{36}$/i.test(empresaId) ? empresaId : null;
    const periodo = sql`v.criado_em >= ${`${d0}T00:00:00-03:00`}::timestamptz and v.criado_em <= ${`${d1}T23:59:59-03:00`}::timestamptz and v.status = 'concluida'${emp ? sql` and v.empresa_id = ${emp}::uuid` : sql``}`;
    // Quanto entrou por forma (dinheiro já sem o troco), em cada local.
    const porForma = await this.db.execute<{ local_id: string; local: string; tipo_local: string; empresa: string; forma: string; valor: string; vendas: string }>(sql`
      select l.id as local_id, l.nome as local, l.tipo as tipo_local, e.nome as empresa, p.forma,
        sum(case when p.forma = 'dinheiro' then p.valor - least(v.troco, p.valor) else p.valor end)::bigint as valor,
        count(distinct v.id)::int as vendas
      from venda_pagamentos p join vendas v on v.id = p.venda_id join locais_estoque l on l.id = v.local_id join empresas e on e.id = v.empresa_id
      where ${periodo}
      group by l.id, l.nome, l.tipo, e.nome, p.forma
      order by l.nome`);
    // Para onde foi: os títulos das vendas, por forma e conta.
    const destino = await this.db.execute<{ local_id: string; forma: string; status: string; conta: string | null; conta_id: string | null; valor: string; empresa_id: string }>(sql`
      select v.local_id, t.forma_pagamento as forma, t.status, c.nome as conta, t.conta_id, sum(t.valor)::bigint as valor, t.empresa_id
      from titulos t join vendas v on v.id = t.origem_id left join contas c on c.id = t.conta_id
      where t.origem_tipo = 'venda' and t.status <> 'cancelado' and ${periodo}
      group by v.local_id, t.forma_pagamento, t.status, c.nome, t.conta_id, t.empresa_id`);
    const caixasPer = await this.db.execute<{ id: string; local_id: string; status: string; aberto_em: string; fechado_em: string | null; aberto_por: string | null; fechado_por: string | null; valor_abertura: number; esperado: Record<string, number> | null; contado: Record<string, number> | null; diferenca: number | null; dinheiro_agora: string; sangrias: string }>(sql`
      select cx.id, cx.local_id, cx.status, cx.aberto_em, cx.fechado_em, ua.nome as aberto_por, uf.nome as fechado_por, cx.valor_abertura, cx.esperado, cx.contado, cx.diferenca,
        coalesce((select sum(m.valor) from caixa_movimentos m where m.caixa_id = cx.id and m.forma = 'dinheiro'), 0)::bigint as dinheiro_agora,
        coalesce((select -sum(m.valor) from caixa_movimentos m where m.caixa_id = cx.id and m.tipo = 'sangria'), 0)::bigint as sangrias
      from caixas cx left join usuarios ua on ua.id = cx.aberto_por left join usuarios uf on uf.id = cx.fechado_por
      where (cx.aberto_em <= ${`${d1}T23:59:59-03:00`}::timestamptz and coalesce(cx.fechado_em, now()) >= ${`${d0}T00:00:00-03:00`}::timestamptz)${emp ? sql` and cx.empresa_id = ${emp}::uuid` : sql``}
      order by cx.aberto_em desc`);
    const locais = new Map<string, { id: string; nome: string; tipo: string; empresa: string; formas: Record<string, number>; vendas: number; total: number; destinos: { forma: string; nome: string; texto: string; valor: number; semConta: boolean }[]; caixas: unknown[] }>();
    for (const r of porForma.rows) {
      const l = locais.get(r.local_id) ?? { id: r.local_id, nome: r.local, tipo: r.tipo_local, empresa: r.empresa, formas: {}, vendas: 0, total: 0, destinos: [], caixas: [] };
      l.formas[r.forma] = (l.formas[r.forma] ?? 0) + Number(r.valor);
      l.total += Number(r.valor);
      l.vendas = Math.max(l.vendas, Number(r.vendas));
      locais.set(r.local_id, l);
    }
    for (const r of destino.rows) {
      const l = locais.get(r.local_id);
      if (!l) continue;
      const cartao = r.forma === 'debito' || r.forma === 'credito';
      const texto =
        r.status === 'pago'
          ? r.conta ? `Na conta "${r.conta}"` : 'Recebido, mas sem conta no financeiro'
          : cartao ? 'A receber da maquininha' : r.forma === 'boleto' ? 'A receber da cliente (boleto/crediário)' : 'Em aberto';
      l.destinos.push({ forma: r.forma, nome: NOME_FORMA[r.forma as keyof typeof NOME_FORMA] ?? r.forma, texto, valor: Number(r.valor), semConta: r.status === 'pago' && !r.conta_id });
    }
    for (const c of caixasPer.rows) {
      const l = locais.get(c.local_id);
      const caixa = { id: c.id, status: c.status, abertoEm: c.aberto_em, fechadoEm: c.fechado_em, abertoPor: c.aberto_por, fechadoPor: c.fechado_por, troco: c.valor_abertura, dinheiroNaGaveta: Number(c.dinheiro_agora), sangrias: Number(c.sangrias), contadoDinheiro: c.contado?.dinheiro ?? null, diferenca: c.diferenca };
      if (l) l.caixas.push(caixa);
    }
    const lista = [...locais.values()];
    const totais: Record<string, number> = {};
    for (const l of lista) for (const [f, v] of Object.entries(l.formas)) totais[f] = (totais[f] ?? 0) + v;
    return { de: d0, ate: d1, locais: lista, totais, total: lista.reduce((a, l) => a + l.total, 0), formas: NOME_FORMA, semConta: lista.reduce((a, l) => a + l.destinos.filter((x) => x.semConta).reduce((b, x) => b + x.valor, 0), 0) };
  }

  /** Conta que recebe o dinheiro e o Pix das vendas, por empresa. */
  @Get('contas-venda')
  @Permissao('financeiro', 'ver')
  async lerContas() {
    const [c] = await this.db.select().from(configuracoes).where(eq(configuracoes.chave, 'contas_venda'));
    return (c?.valor ?? {}) as ContasVenda;
  }

  @Put('contas-venda')
  @Permissao('financeiro', 'editar')
  async salvarContas(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.record(z.string().uuid(), z.object({ dinheiro: z.string().uuid().nullable().optional(), pix: z.string().uuid().nullable().optional() })), body);
    for (const [empresaId, v] of Object.entries(d)) {
      const ids = [v.dinheiro, v.pix].filter((x): x is string => !!x);
      if (!ids.length) continue;
      const ok = await this.db.select({ id: contas.id }).from(contas).where(and(inArray(contas.id, ids), eq(contas.empresaId, empresaId)));
      if (ok.length !== new Set(ids).size) throw new BadRequestException('A conta escolhida precisa ser da mesma empresa.');
    }
    await this.db.insert(configuracoes).values({ chave: 'contas_venda', valor: d }).onConflictDoUpdate({ target: configuracoes.chave, set: { valor: d, atualizadoEm: new Date() } });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'contas_venda', dados: d });
    return d;
  }

  /** Coloca na conta escolhida o dinheiro e o Pix de vendas que entraram pagos sem conta (vendas antigas). */
  @Post('contas-venda/aplicar')
  @Permissao('financeiro', 'editar')
  async aplicar(@Usuario() u: UsuarioLogado) {
    const semConta = await this.db
      .select({ id: titulos.id, empresaId: titulos.empresaId, forma: titulos.formaPagamento })
      .from(titulos)
      .where(and(eq(titulos.origemTipo, 'venda'), eq(titulos.status, 'pago'), isNull(titulos.contaId), inArray(titulos.formaPagamento, ['dinheiro', 'pix'])));
    let feitos = 0;
    const cache = new Map<string, string | null>();
    for (const t of semConta) {
      const k = `${t.empresaId}:${t.forma}`;
      if (!cache.has(k)) cache.set(k, await contaDaVenda(this.db, t.empresaId, t.forma as 'dinheiro' | 'pix'));
      const conta = cache.get(k);
      if (!conta) continue;
      await this.db.update(titulos).set({ contaId: conta }).where(and(eq(titulos.id, t.id), isNull(titulos.contaId)));
      feitos++;
    }
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'aplicar_contas_venda', entidade: 'titulos', dados: { feitos, semConta: semConta.length } });
    return { feitos, restantes: semConta.length - feitos };
  }
}
