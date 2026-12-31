import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { centavos, dataISO, validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { caixas, configuracoes, contas, freelancers, locaisEstoque, maquininhas, pessoas, usuarios, vendas } from '../db/schema';
import { FORMAS, VendasService } from './vendas.service';
import { exigirLocalDeVenda, locaisDeVenda } from '../comum/locais-usuario';
import { EnviarVendaService } from './enviar-venda.service';

/** Taxas em pontos-base (100 = 1%), até 30%. */
const taxaPb = z.number().int().min(0).max(3000);
const tabelaTaxas = z.array(taxaPb).max(12);
const maquininhaSchema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome da maquininha').max(40),
  ativo: z.boolean().default(true),
  contaId: z.string().uuid().nullable().optional(),
  taxaDebitoPb: taxaPb.default(0),
  prazoDebitoDias: z.number().int().min(0).max(60).default(1),
  taxaPixPb: taxaPb.default(0),
  antecipacao: z.boolean().default(false),
  prazoCreditoDias: z.number().int().min(0).max(60).default(30),
  prazoAntecipacaoDias: z.number().int().min(0).max(60).default(1),
  taxasCreditoPb: tabelaTaxas.default([]),
  taxasAntecipadoPb: tabelaTaxas.default([]),
  observacao: z.string().trim().max(500).nullable().optional(),
});

const vendaSchema = z.object({
  localId: z.string().uuid('Escolha o ponto de venda'),
  tipo: z.enum(['balcao', 'avulsa', 'revenda']).default('balcao'),
  clienteId: z.string().uuid().nullable().optional(),
  freelancerId: z.string().uuid().nullable().optional(),
  vendedorId: z.string().uuid().nullable().optional(),
  itens: z.array(z.object({ codigoBarras: z.string().min(1), quantidade: z.number().int().positive(), desconto: centavos.optional() })).min(1, 'Inclua ao menos uma peça'),
  descontoTotal: centavos.optional(),
  pagamentos: z.array(z.object({ forma: z.enum(FORMAS), valor: centavos.refine((v) => v > 0, 'Valor do pagamento'), parcelas: z.number().int().min(1).max(12).optional(), maquininha: z.string().max(40).nullable().optional(), autorizacao: z.string().max(40).nullable().optional(), contaId: z.string().uuid().nullable().optional(), bandeira: z.string().trim().max(30).nullable().optional() })).min(1, 'Informe o pagamento'),
  observacao: z.string().max(500).nullable().optional(),
  /** Vender mesmo sem saldo no local: o estoque fica negativo e é acertado no inventário. */
  semEstoque: z.boolean().optional(),
  frete: centavos.optional(),
  acrescimo: centavos.optional(),
  /** Venda feita em outro dia e lançada agora (até 90 dias atrás). */
  dataVenda: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data da venda inválida').optional(),
  /** Caixa retroativo em que a venda entra (a data da venda vira a dele). */
  caixaId: z.string().uuid().optional(),
});

@Controller()
export class VendasController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: VendasService, private readonly auditoria: AuditoriaService, private readonly envio: EnviarVendaService) {}

  private exigir(u: UsuarioLogado, tipo: string, acao: string) {
    const modulo = tipo === 'balcao' ? 'lojas' : 'vendas';
    if (!temPermissao(u.permissoes, modulo, acao)) throw new ForbiddenException('Você não tem permissão para esta ação.');
  }

  /** Locais de onde este usuário pode vender (o vendedor de Guarapari vê só Guarapari). Vazio na configuração = todos. */
  @Get('vendas/locais')
  async locaisVenda(@Usuario() u: UsuarioLogado) {
    if (!['lojas', 'vendas'].some((m) => temPermissao(u.permissoes, m, 'ver'))) throw new ForbiddenException('Você não tem permissão para esta ação.');
    const so = await locaisDeVenda(this.db, u.id);
    return this.db
      .select({ id: locaisEstoque.id, nome: locaisEstoque.nome, tipo: locaisEstoque.tipo })
      .from(locaisEstoque)
      .where(and(eq(locaisEstoque.ativo, true), ne(locaisEstoque.tipo, 'maleta'), so ? inArray(locaisEstoque.id, so) : undefined))
      .orderBy(asc(locaisEstoque.nome));
  }

  // ───── Caixa ─────

  @Get('caixas/atual')
  @Permissao('lojas', 'ver')
  async atual(@Query('localId', ParseUUIDPipe) localId: string, @Query('caixaId') caixaId?: string) {
    const c = caixaId && /^[0-9a-f-]{36}$/i.test(caixaId) ? (await this.svc.caixasRetroativos(localId)).find((x) => x.id === caixaId) ?? null : await this.svc.caixaAberto(localId);
    return c ? { aberto: true, ...c, ...(await this.svc.resumoCaixa(c.id)) } : { aberto: false };
  }

  /** Caixas de outros dias, abertos para lançar as vendas daquele dia. */
  @Get('caixas/retroativos')
  @Permissao('lojas', 'ver')
  retroativos(@Query('localId', ParseUUIDPipe) localId: string) {
    return this.svc.caixasRetroativos(localId);
  }

  @Get('caixas')
  @Permissao('lojas', 'ver')
  historico(@Query('localId') localId?: string) {
    return this.db
      .select({ id: caixas.id, local: locaisEstoque.nome, status: caixas.status, abertoEm: caixas.abertoEm, fechadoEm: caixas.fechadoEm, valorAbertura: caixas.valorAbertura, diferenca: caixas.diferenca, dataRetroativa: caixas.dataRetroativa, abertoPor: usuarios.nome, esperado: caixas.esperado, contado: caixas.contado })
      .from(caixas)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, caixas.localId))
      .leftJoin(usuarios, eq(usuarios.id, caixas.abertoPor))
      .where(localId ? eq(caixas.localId, localId) : undefined)
      .orderBy(desc(caixas.abertoEm))
      .limit(60);
  }

  @Post('caixas/abrir')
  @Permissao('lojas', 'criar')
  async abrir(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ localId: z.string().uuid(), valorAbertura: centavos.default(0), data: dataISO.optional() }), body);
    await exigirLocalDeVenda(this.db, u.id, d.localId);
    return this.svc.abrirCaixa(d.localId, d.valorAbertura, u.id, d.data);
  }

  @Post('caixas/:id/movimento')
  @Permissao('lojas', 'criar')
  movimento(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ tipo: z.enum(['sangria', 'reforco']), valor: centavos.refine((v) => v > 0, 'Informe o valor'), descricao: z.string().min(3, 'Informe o motivo').max(200) }), body);
    return this.svc.movimentarCaixa(id, d.tipo, d.valor, d.descricao, u.id);
  }

  /** Passa as vendas do caixa retroativo para o caixa do mesmo dia que ainda está aberto. */
  @Post('caixas/:id/juntar')
  @Permissao('lojas', 'criar')
  juntar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.juntarCaixas(id, u.id);
  }

  @Post('caixas/:id/fechar')
  @Permissao('lojas', 'criar')
  fechar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ contado: z.record(z.string(), z.number().int()), observacao: z.string().max(500).nullable().optional() }), body);
    return this.svc.fecharCaixa(id, d.contado, d.observacao ?? null, u.id);
  }

  // ───── Vendas ─────

  /** Filtros comuns da lista e do painel de vendas. */
  private filtrosVenda(q: Record<string, string | undefined>, semPeriodo = false): SQL[] {
    const uuid = (v?: string) => !!v && /^[0-9a-f-]{36}$/i.test(v);
    const f: SQL[] = [eq(vendas.status, q.aba === 'canceladas' ? 'cancelada' : 'concluida')];
    if (q.tipo) f.push(eq(vendas.tipo, q.tipo));
    if (!semPeriodo && q.de && /^\d{4}-\d{2}-\d{2}$/.test(q.de)) f.push(gte(vendas.criadoEm, new Date(`${q.de}T00:00:00-03:00`)));
    if (!semPeriodo && q.ate && /^\d{4}-\d{2}-\d{2}$/.test(q.ate)) f.push(lte(vendas.criadoEm, new Date(`${q.ate}T23:59:59-03:00`)));
    if (uuid(q.caixaId)) f.push(eq(vendas.caixaId, q.caixaId!));
    if (uuid(q.localId)) f.push(eq(vendas.localId, q.localId!));
    if (uuid(q.empresaId)) f.push(eq(vendas.empresaId, q.empresaId!));
    if (uuid(q.vendedorId)) f.push(eq(vendas.vendedorId, q.vendedorId!));
    if (uuid(q.freelancerId)) f.push(eq(vendas.freelancerId, q.freelancerId!));
    if (q.forma && (FORMAS as readonly string[]).includes(q.forma)) f.push(sql`exists (select 1 from venda_pagamentos vp where vp.venda_id = ${vendas.id} and vp.forma = ${q.forma})`);
    if (q.maquininha) f.push(sql`exists (select 1 from venda_pagamentos vp where vp.venda_id = ${vendas.id} and vp.maquininha = ${q.maquininha})`);
    if (q.nota === 'com') f.push(sql`exists (select 1 from notas_fiscais nf where nf.origem_tipo = 'venda' and nf.origem_id = ${vendas.id} and nf.status = 'autorizada')`);
    if (q.nota === 'sem') f.push(sql`not exists (select 1 from notas_fiscais nf where nf.origem_tipo = 'venda' and nf.origem_id = ${vendas.id} and nf.status = 'autorizada')`);
    const busca = (q.busca ?? '').trim().slice(0, 80);
    if (busca) {
      const termo = `%${busca}%`;
      const digitos = busca.replace(/\D/g, '');
      const ou: SQL[] = [
        sql`(select p.nome from pessoas p where p.id = ${vendas.clienteId}) ilike ${termo}`,
        sql`exists (select 1 from venda_itens vi join produtos pr on pr.id = vi.produto_id where vi.venda_id = ${vendas.id} and (pr.descricao ilike ${termo} or pr.referencia ilike ${termo} or pr.codigo_barras = ${busca}))`,
        sql`coalesce((select fr.nome from freelancers fr where fr.id = ${vendas.freelancerId}), (select us.nome from usuarios us where us.id = ${vendas.vendedorId})) ilike ${termo}`,
        sql`${vendas.observacao} ilike ${termo}`,
      ];
      if (/^\d{1,9}$/.test(busca)) ou.push(eq(vendas.numero, Number(busca)));
      if (digitos.length >= 11) ou.push(sql`(select p.documento from pessoas p where p.id = ${vendas.clienteId}) = ${digitos}`);
      // Valor: "39,90", "39.90" ou "R$ 39,90".
      const valor = busca.replace(/^R\$\s*/i, '').trim();
      if (/^\d{1,6}([.,]\d{1,2})?$/.test(valor)) ou.push(eq(vendas.total, Math.round(Number(valor.replace(',', '.')) * 100)));
      f.push(sql`(${sql.join(ou, sql` or `)})`);
    }
    return f;
  }

  private podeVer(u: UsuarioLogado) {
    if (!temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
  }

  @Get('vendas')
  async listar(@Usuario() u: UsuarioLogado, @Query() q: Record<string, string | undefined>) {
    this.podeVer(u);
    const f = this.filtrosVenda(q);
    const porPagina = q.todos === '1' ? 50000 : Math.min(500, Math.max(10, Number(q.porPagina) || 100));
    const pagina = q.todos === '1' ? 1 : Math.max(1, Number(q.pagina) || 1);
    const [{ quantidade, total }] = await this.db.select({ quantidade: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${vendas.total}),0)::bigint` }).from(vendas).where(and(...f));
    const itens = await this.db
      .select({
        id: vendas.id, numero: vendas.numero, tipo: vendas.tipo, criadoEm: vendas.criadoEm, cliente: pessoas.nome, local: locaisEstoque.nome, localId: vendas.localId, vendedorId: vendas.vendedorId, freelancerId: vendas.freelancerId,
        vendedor: sql<string | null>`coalesce(${freelancers.nome}, ${usuarios.nome})`, freelancer: freelancers.nome,
        cadastradoPor: sql<string | null>`(select uc.nome from usuarios uc where uc.id = ${vendas.cadastradoPor})`,
        subtotal: vendas.subtotal, desconto: vendas.desconto, total: vendas.total, status: vendas.status,
        pagamentos: sql<{ forma: string; valor: number; parcelas: number; maquininha: string | null }[]>`coalesce((select json_agg(json_build_object('forma', vp.forma, 'valor', vp.valor, 'parcelas', vp.parcelas, 'maquininha', vp.maquininha) order by vp.valor desc) from venda_pagamentos vp where vp.venda_id = ${vendas.id}), '[]'::json)`,
        pecas: sql<number>`coalesce((select sum(vi.quantidade) from venda_itens vi where vi.venda_id = ${vendas.id}),0)::int`,
        primeiraPeca: sql<string | null>`(select pr.descricao from venda_itens vi join produtos pr on pr.id = vi.produto_id where vi.venda_id = ${vendas.id} order by vi.total desc limit 1)`,
        nota: sql<string | null>`(select nf.status::text from notas_fiscais nf where nf.origem_tipo = 'venda' and nf.origem_id = ${vendas.id} order by nf.criado_em desc limit 1)`,
      })
      .from(vendas)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, vendas.localId))
      .leftJoin(pessoas, eq(pessoas.id, vendas.clienteId))
      .leftJoin(usuarios, eq(usuarios.id, vendas.vendedorId))
      .leftJoin(freelancers, eq(freelancers.id, vendas.freelancerId))
      .where(and(...f))
      .orderBy(desc(vendas.criadoEm))
      .limit(porPagina)
      .offset((pagina - 1) * porPagina);
    return { itens, total: Number(total), quantidade, pagina, porPagina, paginas: Math.max(1, Math.ceil(quantidade / porPagina)) };
  }

  /** Painel da aba Vendas: números do período filtrado, comparação com o período anterior, por dia, por local, por vendedor(a), por forma e peças mais vendidas. */
  @Get('vendas/painel')
  async painel(@Usuario() u: UsuarioLogado, @Query() q: Record<string, string | undefined>) {
    this.podeVer(u);
    const f = this.filtrosVenda(q);
    const w = and(...f);
    const resumo = async (cond: SQL | undefined) => {
      const [r] = await this.db
        .select({ quantidade: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${vendas.total}),0)::bigint`, desconto: sql<number>`coalesce(sum(${vendas.desconto}),0)::bigint`, pecas: sql<number>`coalesce(sum((select sum(vi.quantidade) from venda_itens vi where vi.venda_id = "vendas"."id")),0)::bigint` })
        .from(vendas)
        .where(cond);
      const t = Number(r.total);
      return { quantidade: r.quantidade, total: t, desconto: Number(r.desconto), pecas: Number(r.pecas), ticket: r.quantidade ? Math.round(t / r.quantidade) : 0 };
    };
    const atual = await resumo(w);
    // Período anterior do mesmo tamanho (só quando há data de início e de fim).
    let anterior: Awaited<ReturnType<typeof resumo>> | null = null;
    if (q.de && q.ate && /^\d{4}-\d{2}-\d{2}$/.test(q.de) && /^\d{4}-\d{2}-\d{2}$/.test(q.ate)) {
      const ini = new Date(`${q.de}T00:00:00-03:00`);
      const fim = new Date(`${q.ate}T23:59:59-03:00`);
      const dur = fim.getTime() - ini.getTime() + 1000;
      anterior = await resumo(and(...this.filtrosVenda(q, true), gte(vendas.criadoEm, new Date(ini.getTime() - dur)), lte(vendas.criadoEm, new Date(ini.getTime() - 1000))));
    }
    const dia = sql<string>`to_char(${vendas.criadoEm} at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')`;
    const porDia = await this.db.select({ dia, quantidade: sql<number>`count(*)::int`, total: sql<number>`sum(${vendas.total})::bigint` }).from(vendas).where(w).groupBy(dia).orderBy(dia);
    const porLocal = await this.db.select({ id: vendas.localId, nome: locaisEstoque.nome, quantidade: sql<number>`count(*)::int`, total: sql<number>`sum(${vendas.total})::bigint` }).from(vendas).innerJoin(locaisEstoque, eq(locaisEstoque.id, vendas.localId)).where(w).groupBy(vendas.localId, locaisEstoque.nome).orderBy(sql`sum(${vendas.total}) desc`);
    const quem = sql<string>`case when ${vendas.freelancerId} is not null then 'f:' || ${vendas.freelancerId}::text when ${vendas.vendedorId} is not null then 'u:' || ${vendas.vendedorId}::text else '' end`;
    const porVendedor = await this.db
      .select({ id: quem, nome: sql<string>`coalesce(${freelancers.nome}, ${usuarios.nome}, 'Sem vendedor(a)')`, freelancer: sql<boolean>`${vendas.freelancerId} is not null`, quantidade: sql<number>`count(*)::int`, total: sql<number>`sum(${vendas.total})::bigint` })
      .from(vendas)
      .leftJoin(usuarios, eq(usuarios.id, vendas.vendedorId))
      .leftJoin(freelancers, eq(freelancers.id, vendas.freelancerId))
      .where(w)
      .groupBy(quem, freelancers.nome, usuarios.nome, sql`${vendas.freelancerId} is not null`)
      .orderBy(sql`sum(${vendas.total}) desc`);
    const porForma = await this.db.execute(sql`select vp.forma, vp.maquininha, count(distinct vp.venda_id)::int as quantidade, sum(vp.valor)::bigint as total from venda_pagamentos vp join vendas on vendas.id = vp.venda_id where ${w} group by vp.forma, vp.maquininha order by sum(vp.valor) desc`);
    const topPecas = await this.db.execute(sql`select pr.id, pr.descricao, pr.referencia, pr.codigo_barras as codigo, (pr.fotos->>0) as foto, sum(vi.quantidade)::int as quantidade, sum(vi.total)::bigint as total from venda_itens vi join vendas on vendas.id = vi.venda_id join produtos pr on pr.id = vi.produto_id where ${w} group by pr.id order by sum(vi.quantidade) desc, sum(vi.total) desc limit 10`);
    const [{ semNota }] = await this.db.select({ semNota: sql<number>`count(*)::int` }).from(vendas).where(and(w, sql`not exists (select 1 from notas_fiscais nf where nf.origem_tipo = 'venda' and nf.origem_id = ${vendas.id} and nf.status = 'autorizada')`));
    const linhas = (r: unknown) => ((r as { rows?: Record<string, unknown>[] }).rows ?? (r as Record<string, unknown>[]));
    const num = <T extends Record<string, unknown>>(l: T[]) => l.map((x) => ({ ...x, total: Number(x.total) }));
    return {
      atual,
      anterior,
      semNota,
      porDia: num(porDia),
      porLocal: num(porLocal),
      porVendedor: num(porVendedor),
      porForma: num(linhas(porForma)),
      topPecas: num(linhas(topPecas)),
    };
  }

  /** Maquininhas que aparecem nos pagamentos (para o filtro). */
  @Get('vendas/maquininhas')
  async maquininhas(@Usuario() u: UsuarioLogado) {
    this.podeVer(u);
    const r = await this.db.execute(sql`select distinct maquininha from venda_pagamentos where maquininha is not null and maquininha <> '' order by 1`);
    return ((r as unknown as { rows?: { maquininha: string }[] }).rows ?? (r as unknown as { maquininha: string }[])).map((x) => x.maquininha);
  }

  /** Filtros da lista: locais e vendedores que têm venda. */
  @Get('vendas/filtros')
  async filtros(@Usuario() u: UsuarioLogado) {
    if (!temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
    const locais = await this.db.selectDistinct({ id: locaisEstoque.id, nome: locaisEstoque.nome, tipo: locaisEstoque.tipo }).from(vendas).innerJoin(locaisEstoque, eq(locaisEstoque.id, vendas.localId)).orderBy(locaisEstoque.nome);
    const vendedores = await this.db.selectDistinct({ id: usuarios.id, nome: usuarios.nome }).from(vendas).innerJoin(usuarios, eq(usuarios.id, vendas.vendedorId)).orderBy(usuarios.nome);
    const free = await this.db.selectDistinct({ id: freelancers.id, nome: freelancers.nome }).from(vendas).innerJoin(freelancers, eq(freelancers.id, vendas.freelancerId)).orderBy(freelancers.nome);
    return { locais, vendedores, freelancers: free };
  }

  /** Quem pode ser vendedor(a): a equipe (usuários ativos) e as freelancers ativas. */
  @Get('vendas/vendedores')
  async vendedores(@Usuario() u: UsuarioLogado) {
    if (!temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
    const equipe = await this.db.select({ id: usuarios.id, nome: usuarios.nome }).from(usuarios).where(eq(usuarios.ativo, true)).orderBy(usuarios.nome);
    const free = await this.db.select({ id: freelancers.id, nome: freelancers.nome }).from(freelancers).where(eq(freelancers.ativo, true)).orderBy(freelancers.nome);
    return { equipe, freelancers: free };
  }

  /** Cadastra um(a) vendedor(a) na hora da venda (vira freelancer; Pix e dados completos em Configurações › Freelancers). */
  @Post('vendas/vendedores')
  async novoVendedor(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    if (!temPermissao(u.permissoes, 'vendas', 'criar') && !temPermissao(u.permissoes, 'lojas', 'criar')) throw new ForbiddenException('Sem permissão.');
    const d = validar(z.object({ nome: z.string().trim().min(2, 'Informe o nome').max(150), telefone: z.string().trim().max(30).nullable().optional() }), body);
    const [f] = await this.db.insert(freelancers).values({ nome: d.nome, telefone: d.telefone ? d.telefone.replace(/\D/g, '') || null : null }).returning({ id: freelancers.id, nome: freelancers.nome });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'freelancer', entidadeId: f.id, dados: { nome: f.nome, naVenda: true } });
    return f;
  }

  /** Troca quem foi o(a) vendedor(a) de uma venda já lançada (quem lançou continua registrado). */
  @Patch('vendas/:id/vendedor')
  async trocarVendedor(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ vendedorId: z.string().uuid().nullable().optional(), freelancerId: z.string().uuid().nullable().optional() }).refine((x) => !!x.vendedorId !== !!x.freelancerId, 'Escolha um(a) vendedor(a) da equipe ou uma freelancer'), body);
    const [v] = await this.db.select({ id: vendas.id, tipo: vendas.tipo, vendedorId: vendas.vendedorId, freelancerId: vendas.freelancerId }).from(vendas).where(eq(vendas.id, id));
    if (!v) throw new NotFoundException('Venda não encontrada.');
    this.exigir(u, v.tipo, 'editar');
    if (d.vendedorId) {
      const [x] = await this.db.select({ id: usuarios.id }).from(usuarios).where(and(eq(usuarios.id, d.vendedorId), eq(usuarios.ativo, true)));
      if (!x) throw new BadRequestException('Vendedor(a) não encontrado(a).');
    } else {
      const [x] = await this.db.select({ id: freelancers.id }).from(freelancers).where(and(eq(freelancers.id, d.freelancerId!), eq(freelancers.ativo, true)));
      if (!x) throw new BadRequestException('Freelancer não encontrada ou inativa.');
    }
    await this.db.update(vendas).set({ vendedorId: d.vendedorId ?? null, freelancerId: d.freelancerId ?? null }).where(eq(vendas.id, id));
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'trocar_vendedor', entidade: 'venda', entidadeId: id, dados: { de: { vendedorId: v.vendedorId, freelancerId: v.freelancerId }, para: d } });
    return { ok: true };
  }

  /** Corrige a data de uma venda já lançada. */
  @Patch('vendas/:id/itens')
  async editarItens(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    const d = validar(z.object({ itens: z.array(z.object({ codigoBarras: z.string().trim().min(1).max(60), quantidade: z.number().int().min(0).max(9999), desconto: z.number().int().min(0).optional() })).min(1).max(500), pagamentoId: z.string().uuid().nullable().optional(), motivo: z.string().trim().min(3, 'Diga o motivo da edição').max(300), semEstoque: z.boolean().optional(), descontoGeral: centavos.optional(), acrescimo: centavos.optional(), pagamentos: z.array(z.object({ forma: z.enum(FORMAS), valor: centavos.refine((v) => v > 0, 'Valor do pagamento'), parcelas: z.number().int().min(1).max(12).optional(), maquininha: z.string().max(40).nullable().optional(), contaId: z.string().uuid().nullable().optional(), bandeira: z.string().trim().max(30).nullable().optional() })).min(1).max(6).optional() }), body);
    return this.svc.editarItens(id, d, u.id, temPermissao(u.permissoes, 'configuracoes', 'editar'));
  }

  @Patch('vendas/:id/pagamentos/:pagamentoId')
  async corrigirPagamento(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Param('pagamentoId', ParseUUIDPipe) pagamentoId: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    const d = validar(z.object({ maquininha: z.string().trim().max(40).nullable().optional(), bandeira: z.string().trim().max(30).nullable().optional(), contaId: z.string().uuid().nullable().optional() }), body);
    return this.svc.corrigirPagamento(id, pagamentoId, d, u.id);
  }

  /** Tira a venda do caixa aberto em que entrou por engano (vai para o caixa retroativo do dia dela, se houver). */
  @Post('vendas/:id/tirar-do-caixa')
  async tirarDoCaixa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().min(3, 'Informe o motivo').max(300) }), body);
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    return this.svc.tirarDoCaixa(id, d.motivo, u.id);
  }

  /** Venda de balcão que ficou fora de caixa: entra no caixa aberto do dia dela. */
  @Post('vendas/:id/colocar-no-caixa')
  async colocarNoCaixa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().min(3, 'Informe o motivo').max(300) }), body);
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    return this.svc.colocarNoCaixa(id, d.motivo, u.id);
  }

  @Patch('vendas/:id/data')
  async trocarData(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida'), motivo: z.string().trim().min(3, 'Informe o motivo').max(300) }), body);
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    return this.svc.trocarData(id, d.data, d.motivo, u.id);
  }

  /** Contas em que o Pix pode cair, na empresa do ponto de venda. */
  @Get('vendas/contas-pix')
  async contasPix(@Usuario() u: UsuarioLogado, @Query('localId', ParseUUIDPipe) localId: string) {
    if (!temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
    const [l] = await this.db.select({ empresaId: locaisEstoque.empresaId }).from(locaisEstoque).where(eq(locaisEstoque.id, localId));
    if (!l) throw new NotFoundException('Local não encontrado.');
    return this.db.select({ id: contas.id, nome: contas.nome, tipo: contas.tipo }).from(contas).where(and(eq(contas.empresaId, l.empresaId), eq(contas.ativo, true))).orderBy(contas.nome);
  }

  @Get('vendas/:id')
  obter(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    if (!temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
    return this.svc.obter(id);
  }

  @Post('vendas')
  async registrar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(vendaSchema, body);
    this.exigir(u, d.tipo, 'criar');
    await exigirLocalDeVenda(this.db, u.id, d.localId);
    return this.svc.registrar(d, u.id, temPermissao(u.permissoes, 'configuracoes', 'editar'));
  }

  /** Prévia da mensagem para a cliente (resumo da compra + link da nota). */
  @Get('vendas/:id/envio')
  async previaEnvio(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'ver');
    const m = await this.envio.montar(id);
    return { texto: m.texto, email: m.email, telefone: m.telefone, temNota: m.temNota };
  }

  @Post('vendas/:id/enviar')
  async enviarCliente(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'ver');
    const d = validar(z.object({ email: z.string().trim().email('E-mail inválido').nullable().optional().or(z.literal('')), telefone: z.string().trim().max(30).nullable().optional() }), body);
    return this.envio.enviar(id, { email: d.email || null, telefone: d.telefone || null }, u.id);
  }

  /** Venda lançada no estoque errado: passa para o local certo (peças, caixa, financeiro e empresa da nota). */
  @Post('vendas/:id/trocar-local')
  async trocarLocal(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    const d = validar(z.object({ localId: z.string().uuid('Escolha o local'), motivo: z.string().trim().min(5, 'Conte o motivo (ex.: lançada no estoque errado)').max(300), semEstoque: z.boolean().optional() }), body);
    await exigirLocalDeVenda(this.db, u.id, d.localId);
    return this.svc.trocarLocal(id, d.localId, d.motivo, u.id, !!d.semEstoque);
  }

  @Post('vendas/:id/cancelar')
  async cancelar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'excluir');
    return this.svc.cancelar(id, validar(z.object({ motivo: z.string().min(3, 'Informe o motivo') }), body).motivo, u.id);
  }

  @Post('vendas/:id/devolver')
  async devolver(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    const d = validar(z.object({ itens: z.array(z.object({ produtoId: z.string().uuid(), quantidade: z.number().int().positive() })).min(1), destino: z.enum(['credito', 'dinheiro']) }), body);
    return this.svc.devolver(id, d.itens, d.destino, u.id);
  }

  // ───── Regras de venda ─────

  @Get('configuracoes/regras-venda')
  regras() {
    return this.svc.regras();
  }

  @Put('configuracoes/regras-venda')
  @Permissao('configuracoes', 'editar')
  async salvarRegras(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ descontoMaximoPb: z.number().int().min(0).max(10000), prazoTrocaDias: z.number().int().min(0).max(365), prazoDebitoDias: z.number().int().min(0).max(60), prazoCreditoDias: z.number().int().min(0).max(60), maquininhas: z.array(z.string().trim().min(1).max(40)).max(20).optional() }), body);
    await this.db.insert(configuracoes).values({ chave: 'regras_venda', valor: d }).onConflictDoUpdate({ target: configuracoes.chave, set: { valor: d, atualizadoEm: new Date() } });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'regras_venda', dados: d });
    return d;
  }

  // ───── Maquininhas: conta, prazos e taxas de cada uma ─────

  @Get('configuracoes/maquininhas')
  async listarMaquininhas() {
    return this.db
      .select({ m: maquininhas, conta: contas.nome })
      .from(maquininhas)
      .leftJoin(contas, eq(contas.id, maquininhas.contaId))
      .orderBy(desc(maquininhas.ativo), asc(maquininhas.nome))
      .then((r) => r.map((x) => ({ ...x.m, conta: x.conta })));
  }

  @Post('configuracoes/maquininhas')
  @Permissao('configuracoes', 'editar')
  async criarMaquininha(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(maquininhaSchema, body);
    await this.nomeLivre(d.nome);
    const [m] = await this.db.insert(maquininhas).values(d).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'maquininha', entidadeId: m.id, dados: d });
    return m;
  }

  /** Vale para as vendas daqui para a frente; o que já foi lançado continua com a taxa e o prazo da época. */
  @Patch('configuracoes/maquininhas/:id')
  @Permissao('configuracoes', 'editar')
  async editarMaquininha(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    // Só os campos que vieram (o zod preencheria os outros com o padrão e apagaria as taxas já cadastradas).
    const veio = new Set(Object.keys((body ?? {}) as object));
    const d = Object.fromEntries(Object.entries(validar(maquininhaSchema.partial(), body)).filter(([k]) => veio.has(k))) as Partial<z.infer<typeof maquininhaSchema>>;
    const [atual] = await this.db.select().from(maquininhas).where(eq(maquininhas.id, id));
    if (!atual) throw new NotFoundException('Maquininha não encontrada.');
    if (d.nome && d.nome.toLowerCase() !== atual.nome.toLowerCase()) await this.nomeLivre(d.nome);
    const [m] = await this.db.update(maquininhas).set({ ...d, atualizadoEm: new Date() }).where(eq(maquininhas.id, id)).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'maquininha', entidadeId: id, dados: { antes: atual, depois: d } });
    return m;
  }

  private async nomeLivre(nome: string) {
    const [ja] = await this.db.select({ id: maquininhas.id }).from(maquininhas).where(sql`lower(${maquininhas.nome}) = ${nome.toLowerCase()}`);
    if (ja) throw new BadRequestException(`Já existe uma maquininha chamada "${nome}".`);
  }
}

export { sql, dataISO };
