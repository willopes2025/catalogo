import { contemSemAcento, filtroBuscaProduto } from './busca';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { centavos, opcional, validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { proximoCodigoInterno } from '../comum/codigos';
import { categorias, locaisEstoque, pessoas, produtos, saldos } from '../db/schema';

const produtoSchema = z.object({
  codigoBarras: z.string().trim().max(30).optional(),
  // Opcional: sem referência, fica o próprio código de barras (a Aritana usa o código; no Jueri a referência virava localização).
  referencia: z.string().trim().max(40).optional().nullable(),
  descricao: z.string().trim().min(2, 'Informe a descrição').max(200),
  categoriaId: z.string().uuid().optional().nullable(),
  tamanho: opcional(30),
  cor: opcional(40),
  pesoBanho: opcional(40),
  milesimos: opcional(20),
  fornecedorId: z.string().uuid().optional().nullable(),
  codigoFornecedor: opcional(60),
  loteBanhoId: z.string().uuid().nullable().optional(),
  custo: centavos.default(0),
  preco: centavos.refine((v) => v > 0, 'Informe o preço de venda'),
  precoAtacado: centavos.optional().nullable(),
  descontoMaximoPb: z.number().int().min(0).max(10000).default(0),
  estoqueMinimo: z.number().int().min(0).default(0),
  localizacao: opcional(60),
  ncm: opcional(10),
  cfop: opcional(5),
  exibeCatalogo: z.boolean().default(false),
  ativo: z.boolean().default(true),
  ean: opcional(20),
  descricaoCompleta: opcional(2000),
  tipoBanho: opcional(40),
  estoqueMaximo: z.number().int().min(0).nullable().optional(),
  observacao: opcional(2000),
  custos: z.record(z.string().max(30), z.number().int().min(0)).optional(),
  lucroVarejoPb: z.number().int().min(-10000).max(100000).nullable().optional(),
  lucroAtacadoPb: z.number().int().min(-10000).max(100000).nullable().optional(),
  fcpPb: z.number().int().min(0).max(10000).nullable().optional(),
  impostoPb: z.number().int().min(0).max(10000).nullable().optional(),
  medidas: z.record(z.string().max(30), z.number().min(0)).optional(),
  marketplaces: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  camposExtras: z.record(z.string().max(60), z.string().max(500)).optional(),
});


@Controller('produtos')
export class ProdutosController {
  constructor(@Inject(DB) private readonly db: Db, private readonly auditoria: AuditoriaService) {}

  @Get()
  @Permissao('produtos', 'ver')
  async listar(@Query('busca') busca?: string, @Query('categoriaId') categoriaId?: string, @Query('pagina') paginaQ = '1', @Query('inativos') inativos?: string, @Query('localId') localId?: string, @Query('comSaldo') comSaldo?: string, @Query('situacao') situacao?: string, @Query('todos') todos?: string, @Query('porPagina') porPaginaQ?: string, @Query('fCodigo') fCodigo?: string, @Query('fRef') fRef?: string, @Query('fDescricao') fDescricao?: string, @Query('fCategoria') fCategoria?: string, @Query('precoMin') precoMin?: string, @Query('precoMax') precoMax?: string, @Query('estoque') estoqueQ?: string, @Query('catalogo') catalogoQ?: string) {
    const pagina = todos === '1' ? 1 : Math.max(1, Number(paginaQ) || 1);
    const porPagina = todos === '1' || porPaginaQ === 'todas' ? 50000 : [50, 100, 200, 500].includes(Number(porPaginaQ)) ? Number(porPaginaQ) : 50; // todos=1: exportação
    const f: SQL[] = [];
    // situacao: ativos (padrão), inativos ou todos; "inativos=1" (antigo) = todos.
    if (situacao === 'inativos') f.push(eq(produtos.ativo, false));
    else if (situacao !== 'todos' && !inativos) f.push(eq(produtos.ativo, true));
    if (categoriaId) f.push(eq(produtos.categoriaId, categoriaId));
    if (busca?.trim()) f.push(filtroBuscaProduto(busca)!);
    // Filtros das colunas (valem para todas as páginas, não só a que está na tela).
    const contem = (v?: string) => `%${(v ?? '').trim().replace(/[%_\\]/g, '')}%`;
    if (fCodigo?.trim()) f.push(ilike(produtos.codigoBarras, contem(fCodigo)));
    if (fRef?.trim()) f.push(ilike(produtos.referencia, contem(fRef)));
    if (fDescricao?.trim()) for (const palavra of fDescricao.trim().split(/\s+/).slice(0, 6)) f.push(contemSemAcento(produtos.descricao, palavra));
    if (fCategoria?.trim()) f.push(sql`exists (select 1 from categorias c where c.id = ${produtos.categoriaId} and ${contemSemAcento(sql`c.nome`, fCategoria)})`);
    const reaisParaCentavos = (v?: string) => { const n = Number(String(v ?? '').replace(/\./g, '').replace(',', '.')); return v && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };
    const pMin = reaisParaCentavos(precoMin);
    const pMax = reaisParaCentavos(precoMax);
    if (pMin !== null) f.push(sql`${produtos.preco} >= ${pMin}`);
    if (pMax !== null) f.push(sql`${produtos.preco} <= ${pMax}`);
    // Só o que tem no local (ex.: caixa do evento, depósito de onde sai a maleta).
    const local = localId && /^[0-9a-f-]{36}$/i.test(localId) ? localId : null;
    const saldoLocal = local ? sql<number>`coalesce((select s.quantidade from ${saldos} s where s.produto_id = ${produtos.id} and s.local_id = ${local}::uuid), 0)::int` : null;
    if (saldoLocal && comSaldo) f.push(sql`${saldoLocal} > 0`);
    // Estoque fora das maletas (depósitos, lojas): "sem" = zerado ou negativo.
    const estoqueSql = sql`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo <> 'maleta'),0)`;
    if (estoqueQ === 'com') f.push(sql`${estoqueSql} > 0`);
    if (estoqueQ === 'sem') f.push(sql`${estoqueSql} <= 0`);
    if (catalogoQ === 'sim') f.push(eq(produtos.exibeCatalogo, true));
    if (catalogoQ === 'nao') f.push(eq(produtos.exibeCatalogo, false));
    const where = f.length ? and(...f) : undefined;
    const itens = await this.db
      .select({
        id: produtos.id,
        codigoBarras: produtos.codigoBarras,
        referencia: produtos.referencia,
        descricao: produtos.descricao,
        categoria: categorias.nome,
        cor: produtos.cor,
        tamanho: produtos.tamanho,
        custo: produtos.custo,
        preco: produtos.preco,
        foto: sql<string | null>`${produtos.fotos}->>0`,
        ativo: produtos.ativo,
        exibeCatalogo: produtos.exibeCatalogo,
        estoque: sql<number>`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo <> 'maleta'),0)::int`,
        emMaletas: sql<number>`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo = 'maleta'),0)::int`,
        saldoLocal: saldoLocal ?? sql<null>`null`,
      })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(where)
      .orderBy(asc(produtos.descricao))
      .limit(porPagina)
      .offset((pagina - 1) * porPagina);
    const [{ total }] = await this.db.select({ total: sql<number>`count(*)::int` }).from(produtos).where(where);
    return { itens, total, pagina, porPagina };
  }

  /** Busca pelo código lido no leitor. Usado na montagem da maleta e no caixa. */
  @Get('codigo/:codigo')
  @Permissao('produtos', 'ver')
  async porCodigo(@Param('codigo') codigo: string, @Query('localId') localId?: string) {
    const p = await this.acharPorCodigo(codigo);
    // Com o local: devolve quanto tem lá, para o leitor avisar na hora quando a peça não tem estoque.
    if (localId && /^[0-9a-f-]{36}$/i.test(localId)) {
      const [sd] = await this.db.select({ q: saldos.quantidade }).from(saldos).where(and(eq(saldos.produtoId, p.id), eq(saldos.localId, localId)));
      return { ...p, saldo: sd?.q ?? 0 };
    }
    return p;
  }

  private async acharPorCodigo(codigo: string) {
    // Primeiro o código de barras (único). A referência pode se repetir entre variações (cor, tamanho).
    const [p] = await this.db.select().from(produtos).where(eq(produtos.codigoBarras, codigo));
    if (p) return p;
    const porRef = await this.db.select().from(produtos).where(and(eq(produtos.referencia, codigo), eq(produtos.ativo, true))).limit(2);
    if (porRef.length > 1) throw new BadRequestException(`A referência ${codigo} tem mais de uma peça (cores ou tamanhos). Bipe o código de barras.`);
    if (!porRef.length) throw new NotFoundException(`Código ${codigo} não cadastrado.`);
    return porRef[0];
  }

  @Get('categorias')
  async categorias() {
    const cs = await this.db.select().from(categorias).orderBy(asc(categorias.nome));
    const porId = new Map(cs.map((c) => [c.id, c]));
    // "Anel › Solitário" para subcategorias, ordenado pelo caminho.
    return cs
      .map((c) => ({ ...c, caminho: c.paiId && porId.get(c.paiId) ? `${porId.get(c.paiId)!.nome} › ${c.nome}` : c.nome }))
      .sort((a, b) => a.caminho.localeCompare(b.caminho, 'pt-BR'));
  }

  /** Dados que a impressão de etiquetas precisa para escolher o modelo pela categoria (como no Jueri). */
  @Post('etiquetas')
  @Permissao('produtos', 'ver')
  async paraEtiquetas(@Body() body: unknown) {
    const { codigos } = validar(z.object({ codigos: z.array(z.string().trim().min(1).max(60)).max(3000) }), body);
    if (!codigos.length) return [];
    return this.db
      .select({ codigoBarras: produtos.codigoBarras, categoriaId: produtos.categoriaId, categoriaPaiId: categorias.paiId, categoria: categorias.nome, tamanho: produtos.tamanho, localizacao: produtos.localizacao })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(inArray(produtos.codigoBarras, [...new Set(codigos)]));
  }

  @Get(':id')
  @Permissao('produtos', 'ver')
  async obter(@Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.select({ p: produtos, fornecedor: pessoas.nome }).from(produtos).leftJoin(pessoas, eq(pessoas.id, produtos.fornecedorId)).where(eq(produtos.id, id));
    if (!p) throw new NotFoundException('Produto não encontrado.');
    const estoque = await this.db
      .select({ local: locaisEstoque.nome, tipo: locaisEstoque.tipo, quantidade: saldos.quantidade })
      .from(saldos)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, saldos.localId))
      .where(eq(saldos.produtoId, id));
    return { ...p.p, fornecedor: p.fornecedor, estoque };
  }

  @Post()
  @Permissao('produtos', 'criar')
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(produtoSchema, body);
    if (!d.codigoBarras) d.codigoBarras = await proximoCodigoInterno(this.db);
    if (!d.referencia) d.referencia = d.codigoBarras;
    // Peça nova entra fora do catálogo; só a gestão libera (como no Jueri).
    const libera = d.exibeCatalogo && temPermissao(u.permissoes, 'configuracoes', 'editar');
    const [p] = await this.db.insert(produtos).values({ ...d, exibeCatalogo: libera, ...(libera ? { catalogoAlteradoEm: new Date(), catalogoAlteradoPor: u.id } : {}), codigoBarras: d.codigoBarras, referencia: d.referencia || d.codigoBarras }).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'produto', entidadeId: p.id });
    return p;
  }

  /** Em lote, na lista de Produtos: tirar/colocar no catálogo (gestão) e desativar/reativar peças. */
  @Post('lote')
  @Permissao('produtos', 'editar')
  async lote(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ ids: z.array(z.string().uuid()).min(1, 'Marque as peças').max(50000), catalogo: z.boolean().optional(), ativo: z.boolean().optional() }).refine((x) => x.catalogo !== undefined || x.ativo !== undefined, 'Escolha o que fazer'), body);
    if (d.catalogo !== undefined && !temPermissao(u.permissoes, 'configuracoes', 'editar')) throw new ForbiddenException('Só a gestão libera ou tira peças do catálogo.');
    let alteradas = 0;
    for (let i = 0; i < d.ids.length; i += 1000) {
      const ids = d.ids.slice(i, i + 1000);
      if (d.catalogo !== undefined) {
        const r = await this.db.update(produtos).set({ exibeCatalogo: d.catalogo, catalogoAlteradoEm: new Date(), catalogoAlteradoPor: u.id, atualizadoEm: new Date() }).where(and(inArray(produtos.id, ids), eq(produtos.exibeCatalogo, !d.catalogo))).returning({ id: produtos.id });
        alteradas += r.length;
        if (r.length) await this.auditoria.registrar({ usuarioId: u.id, acao: d.catalogo ? 'liberar_catalogo' : 'tirar_catalogo', entidade: 'produto', dados: { quantidade: r.length, ids: r.map((x) => x.id).slice(0, 200) } });
      }
      if (d.ativo !== undefined) {
        const r = await this.db.update(produtos).set({ ativo: d.ativo, atualizadoEm: new Date() }).where(and(inArray(produtos.id, ids), eq(produtos.ativo, !d.ativo))).returning({ id: produtos.id });
        alteradas += r.length;
        for (const x of r) await this.auditoria.registrar({ usuarioId: u.id, acao: d.ativo ? 'reativar' : 'inativar', entidade: 'produto', entidadeId: x.id, dados: { ativo: [!d.ativo, d.ativo], lote: true } });
      }
    }
    return { alteradas };
  }

  @Patch(':id')
  @Permissao('produtos', 'editar')
  async atualizar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [atual] = await this.db.select().from(produtos).where(eq(produtos.id, id));
    if (!atual) throw new NotFoundException('Produto não encontrado.');
    const d = validar(produtoSchema, { ...atual, ...(body as object) });
    if (d.exibeCatalogo !== atual.exibeCatalogo && !temPermissao(u.permissoes, 'configuracoes', 'editar')) throw new ForbiddenException('Só a gestão libera ou tira peças do catálogo.');
    const catalogo = d.exibeCatalogo !== atual.exibeCatalogo ? { catalogoAlteradoEm: new Date(), catalogoAlteradoPor: u.id } : {};
    const [p] = await this.db.update(produtos).set({ ...d, ...catalogo, codigoBarras: d.codigoBarras ?? atual.codigoBarras, referencia: d.referencia || d.codigoBarras || atual.referencia, atualizadoEm: new Date() }).where(eq(produtos.id, id)).returning();
    // O que mudou (antes → depois), para o histórico do estoque mostrar quem alterou o quê.
    const mudou: Record<string, [unknown, unknown]> = {};
    for (const k of Object.keys(d) as (keyof typeof p)[]) {
      if (k === 'atualizadoEm' || k === 'criadoEm') continue;
      const a = (atual as Record<string, unknown>)[k];
      const b = (p as Record<string, unknown>)[k];
      if (JSON.stringify(a) !== JSON.stringify(b)) mudou[k] = k === 'fotos' ? [(a as unknown[] | null)?.length ?? 0, (b as unknown[] | null)?.length ?? 0] : [a, b];
    }
    const acao = atual.ativo && !p.ativo ? 'inativar' : !atual.ativo && p.ativo ? 'reativar' : 'editar';
    await this.auditoria.registrar({ usuarioId: u.id, acao, entidade: 'produto', entidadeId: id, dados: Object.keys(mudou).length ? mudou : undefined });
    return p;
  }
}
