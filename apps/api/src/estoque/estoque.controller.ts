import { filtroBuscaProduto } from '../produtos/busca';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, PermissaoAlguma, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { categorias, locaisEstoque, maletas, movimentos, pessoas, produtos, saldos, usuarios, empresas } from '../db/schema';

const CAMPOS_PRODUTO: Record<string, string> = { descricao: 'descrição', preco: 'preço', custo: 'custo', precoAtacado: 'preço de atacado', codigoBarras: 'código de barras', referencia: 'referência', categoriaId: 'categoria', ativo: 'ativo', fotos: 'fotos', estoqueMinimo: 'estoque mínimo', localizacao: 'localização', exibeCatalogo: 'aparece no catálogo', ncm: 'NCM' };
import { EstoqueService } from './estoque.service';

const itensSchema = z.array(z.object({ codigoBarras: z.string().min(1), quantidade: z.number().int().positive() })).min(1, 'Inclua ao menos um item');

const entradaSchema = z.object({ destinoId: z.string().uuid(), motivo: z.string().max(300).optional(), chaveNota: z.string().max(60).optional(), itens: itensSchema });
const ajusteSchema = z.object({
  localId: z.string().uuid(),
  motivo: z.string().min(3, 'Informe o motivo do ajuste').max(300),
  itens: z.array(z.object({ codigoBarras: z.string().min(1), quantidadeContada: z.number().int().min(0) })).min(1),
});
const transferenciaSchema = z.object({ origemId: z.string().uuid(), destinoId: z.string().uuid(), motivo: z.string().max(300).optional(), itens: itensSchema, semSaldo: z.boolean().optional() });

@Controller('estoque')
export class EstoqueController {
  constructor(@Inject(DB) private readonly db: Db, private readonly estoque: EstoqueService, private readonly auditoria: AuditoriaService) {}

  /** Entrada, ajuste e transferência não mexem em maleta: maleta só muda pela própria tela (incluir, retirar, acerto). */
  private async exigirLocaisComuns(...ids: string[]) {
    const ls = await this.db.select({ id: locaisEstoque.id, tipo: locaisEstoque.tipo, ativo: locaisEstoque.ativo }).from(locaisEstoque).where(inArray(locaisEstoque.id, ids));
    for (const id of ids) {
      const l = ls.find((x) => x.id === id);
      if (!l || !l.ativo) throw new BadRequestException('Local de estoque inválido.');
      if (l.tipo === 'maleta') throw new BadRequestException('O estoque de uma maleta só muda pela própria maleta (incluir, retirar ou acerto).');
    }
  }

  @Get('locais')
  @PermissaoAlguma(['estoque', 'ver'], ['maletas', 'ver'], ['produtos', 'ver'], ['garantia', 'ver'], ['vendas', 'ver'], ['lojas', 'ver'], ['rede', 'ver'], ['cadastros', 'ver'], ['relatorios', 'ver'], ['configuracoes', 'ver'], ['financeiro', 'ver'], ['fiscal', 'ver'])
  locais(@Query('incluirMaletas') incluirMaletas?: string) {
    return this.db
      .select({ id: locaisEstoque.id, nome: locaisEstoque.nome, tipo: locaisEstoque.tipo, empresa: empresas.nome, empresaId: empresas.id })
      .from(locaisEstoque)
      .innerJoin(empresas, eq(empresas.id, locaisEstoque.empresaId))
      .where(and(eq(locaisEstoque.ativo, true), incluirMaletas ? undefined : ne(locaisEstoque.tipo, 'maleta')))
      .orderBy(asc(locaisEstoque.nome));
  }

  /** Resumo por local: peças e valor a custo e a preço de venda. */
  @Get('resumo')
  @Permissao('estoque', 'ver')
  async resumo() {
    const porLocal = await this.db
      .select({
        localId: locaisEstoque.id,
        nome: locaisEstoque.nome,
        tipo: locaisEstoque.tipo,
        pecas: sql<number>`coalesce(sum(${saldos.quantidade}),0)::int`,
        valorCusto: sql<number>`coalesce(sum(${saldos.quantidade} * ${produtos.custo}),0)::bigint`,
        valorVenda: sql<number>`coalesce(sum(${saldos.quantidade} * ${produtos.preco}),0)::bigint`,
      })
      .from(locaisEstoque)
      .leftJoin(saldos, eq(saldos.localId, locaisEstoque.id))
      .leftJoin(produtos, eq(produtos.id, saldos.produtoId))
      .where(ne(locaisEstoque.tipo, 'maleta'))
      .groupBy(locaisEstoque.id);
    const [emMaletas] = await this.db
      .select({
        pecas: sql<number>`coalesce(sum(${saldos.quantidade}),0)::int`,
        valorCusto: sql<number>`coalesce(sum(${saldos.quantidade} * ${produtos.custo}),0)::bigint`,
        valorVenda: sql<number>`coalesce(sum(${saldos.quantidade} * ${produtos.preco}),0)::bigint`,
      })
      .from(saldos)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, saldos.localId))
      .innerJoin(produtos, eq(produtos.id, saldos.produtoId))
      .where(eq(locaisEstoque.tipo, 'maleta'));
    const num = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v]));
    return { locais: porLocal.map(num), emMaletas: num(emMaletas) };
  }

  /** Tudo o que o sistema diz que há no local, para conferir no inventário. */
  @Get('inventario/:localId')
  @Permissao('estoque', 'ver')
  inventario(@Param('localId', ParseUUIDPipe) localId: string) {
    return this.db
      .select({ produtoId: produtos.id, codigoBarras: produtos.codigoBarras, referencia: produtos.referencia, descricao: produtos.descricao, foto: sql<string | null>`${produtos.fotos}->>0`, preco: produtos.preco, quantidade: saldos.quantidade })
      .from(saldos)
      .innerJoin(produtos, eq(produtos.id, saldos.produtoId))
      .where(and(eq(saldos.localId, localId), ne(saldos.quantidade, 0)))
      .orderBy(asc(produtos.descricao));
  }

  @Get('saldos')
  @Permissao('estoque', 'ver')
  async saldos(@Query('localId') localId?: string, @Query('busca') busca?: string, @Query('critico') critico?: string, @Query('comSaldo') comSaldoQ?: string, @Query('categoriaId') categoriaId?: string) {
    // Só o que tem peça no local (padrão quando escolhe um local): assim aparece o estoque inteiro, sem cortar em 300.
    const comSaldo = comSaldoQ === '1' || (comSaldoQ !== '0' && !!localId);
    const filtros = [eq(produtos.ativo, true)];
    if (busca?.trim()) filtros.push(filtroBuscaProduto(busca)!);
    if (categoriaId && /^[0-9a-f-]{36}$/i.test(categoriaId)) filtros.push(eq(produtos.categoriaId, categoriaId));
    const total = localId
      ? sql<number>`coalesce((select quantidade from ${saldos} s where s.produto_id = ${produtos.id} and s.local_id = ${localId}),0)::int`
      : sql<number>`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo <> 'maleta'),0)::int`;
    const emMaletas = sql<number>`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo = 'maleta'),0)::int`;
    let q = this.db
      .select({
        id: produtos.id,
        codigoBarras: produtos.codigoBarras,
        referencia: produtos.referencia,
        descricao: produtos.descricao,
        foto: sql<string | null>`${produtos.fotos}->>0`,
        categoria: categorias.nome,
        preco: produtos.preco,
        custo: produtos.custo,
        estoqueMinimo: produtos.estoqueMinimo,
        quantidade: total,
        emMaletas,
      })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .where(and(...filtros, ...(comSaldo ? [sql`${total} > 0`] : [])))
      // Com os zerados, as peças com estoque vêm primeiro; com um local escolhido, sem corte de 300.
      .orderBy(...(comSaldo ? [] : [desc(total)]), asc(produtos.descricao))
      .limit(comSaldo || localId ? 20000 : 300)
      .$dynamic();
    const linhas = await q;
    return critico ? linhas.filter((l) => l.quantidade <= l.estoqueMinimo) : linhas;
  }

  /**
   * Histórico de movimentação do estoque: entradas, vendas, transferências, ajustes, maletas, perdas, garantias,
   * cancelamentos e devoluções, mais as alterações no cadastro das peças (criação, edição, inativação), com quem fez e quando.
   */
  @Get('movimentos')
  @Permissao('estoque', 'ver')
  async historico(
    @Query('de') de?: string,
    @Query('ate') ate?: string,
    @Query('tipo') tipo?: string,
    @Query('localId') localId?: string,
    @Query('usuarioId') usuarioId?: string,
    @Query('busca') busca?: string,
    @Query('pagina') pagina = '1',
  ) {
    const dia = (t?: string) => (t && /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null);
    const ini = dia(de);
    const fim = dia(ate);
    const uuid = (t?: string) => (t && /^[0-9a-f-]{36}$/i.test(t) ? t : null);
    const loc = uuid(localId);
    const usu = uuid(usuarioId);
    const termo = (busca ?? '').trim();
    const pag = Math.max(1, Number(pagina) || 1);
    const porPagina = 100;
    const soCadastro = tipo === 'cadastro';
    const filtroProduto = termo ? sql`and (p.codigo_barras = ${termo} or p.referencia ilike ${termo + '%'} or p.descricao ilike ${'%' + termo + '%'})` : sql``;
    const periodo = (col: string) => sql`${ini ? sql`and ${sql.raw(col)} >= (${ini}::date)::timestamp at time zone 'America/Sao_Paulo'` : sql``} ${fim ? sql`and ${sql.raw(col)} < (${fim}::date + 1)::timestamp at time zone 'America/Sao_Paulo'` : sql``}`;
    const partes = [];
    if (!soCadastro)
      partes.push(sql`
        select m.id::text, m.criado_em as "criadoEm", m.tipo::text as tipo, m.quantidade, o.nome as origem, d.nome as destino, m.motivo,
          m.referencia_tipo as "referenciaTipo", m.referencia_id::text as "referenciaId", u.nome as usuario,
          p.codigo_barras as "codigoBarras", p.referencia, p.descricao, null::jsonb as alteracoes
        from movimentos m join produtos p on p.id = m.produto_id
        left join locais_estoque o on o.id = m.origem_id left join locais_estoque d on d.id = m.destino_id left join usuarios u on u.id = m.usuario_id
        where true ${periodo('m.criado_em')} ${tipo && tipo !== 'todos' ? sql`and m.tipo::text = ${tipo}` : sql``}
          ${loc ? sql`and (m.origem_id = ${loc} or m.destino_id = ${loc})` : sql``} ${usu ? sql`and m.usuario_id = ${usu}` : sql``} ${filtroProduto}`);
    if ((!tipo || tipo === 'todos' || soCadastro) && !loc)
      partes.push(sql`
        select a.id::text, a.criado_em as "criadoEm", 'cadastro_' || a.acao as tipo, null::int as quantidade, null::text as origem, null::text as destino, null::text as motivo,
          'produto' as "referenciaTipo", a.entidade_id as "referenciaId", u.nome as usuario,
          p.codigo_barras as "codigoBarras", p.referencia, p.descricao, a.dados as alteracoes
        from auditoria a join produtos p on p.id::text = a.entidade_id left join usuarios u on u.id = a.usuario_id
        where a.entidade = 'produto' ${periodo('a.criado_em')} ${usu ? sql`and a.usuario_id = ${usu}` : sql``} ${filtroProduto}`);
    if (!partes.length) return { itens: [], pagina: pag, temMais: false };
    const uniao = partes.reduce((acc, x, i) => (i === 0 ? x : sql`${acc} union all ${x}`));
    const r = await this.db.execute<Record<string, unknown>>(sql`select * from (${uniao}) h order by h."criadoEm" desc limit ${porPagina + 1} offset ${(pag - 1) * porPagina}`);
    // Número da venda / maleta para o link e a leitura ("Venda nº 123").
    const vendasIds = r.rows.filter((x) => x.referenciaTipo === 'venda' && x.referenciaId).map((x) => String(x.referenciaId));
    const maletasIds = r.rows.filter((x) => x.referenciaTipo === 'maleta' && x.referenciaId).map((x) => String(x.referenciaId));
    const nums = new Map<string, number>();
    if (vendasIds.length) for (const v of (await this.db.execute<{ id: string; numero: number }>(sql`select id::text, numero from vendas where id in (${sql.join(vendasIds.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows) nums.set(v.id, v.numero);
    if (maletasIds.length) for (const v of (await this.db.execute<{ id: string; numero: number }>(sql`select id::text, numero from maletas where id in (${sql.join(maletasIds.map((i) => sql`${i}::uuid`), sql`, `)})`)).rows) nums.set(v.id, v.numero);
    const itens = r.rows.slice(0, porPagina).map((x) => {
      const alt = x.alteracoes as Record<string, [unknown, unknown]> | null;
      const resumo = alt ? Object.keys(alt).map((k) => CAMPOS_PRODUTO[k] ?? k).join(', ') : null;
      return { ...x, alteracoes: undefined, mudou: resumo, numero: x.referenciaId ? nums.get(String(x.referenciaId)) ?? null : null };
    });
    return { itens, pagina: pag, temMais: r.rows.length > porPagina };
  }

  /** Rastreio da peça: todo o caminho de um produto. */
  @Get('rastreio/:codigo')
  @Permissao('estoque', 'ver')
  async rastreio(@Param('codigo') codigo: string) {
    const [p] = await this.db.select().from(produtos).where(or(eq(produtos.codigoBarras, codigo), eq(produtos.referencia, codigo)));
    if (!p) throw new NotFoundException('Produto não encontrado.');
    const origem = alias(locaisEstoque, 'origem');
    const destino = alias(locaisEstoque, 'destino');
    const historico = await this.db
      .select({
        id: movimentos.id,
        criadoEm: movimentos.criadoEm,
        tipo: movimentos.tipo,
        quantidade: movimentos.quantidade,
        origem: origem.nome,
        destino: destino.nome,
        motivo: movimentos.motivo,
        referenciaTipo: movimentos.referenciaTipo,
        referenciaId: movimentos.referenciaId,
        usuario: usuarios.nome,
      })
      .from(movimentos)
      .leftJoin(origem, eq(origem.id, movimentos.origemId))
      .leftJoin(destino, eq(destino.id, movimentos.destinoId))
      .leftJoin(usuarios, eq(usuarios.id, movimentos.usuarioId))
      .where(eq(movimentos.produtoId, p.id))
      .orderBy(desc(movimentos.criadoEm))
      .limit(200);
    const porLocal = await this.db
      .select({ local: locaisEstoque.nome, tipo: locaisEstoque.tipo, quantidade: saldos.quantidade, representante: pessoas.nome, maletaNumero: maletas.numero })
      .from(saldos)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, saldos.localId))
      .leftJoin(maletas, eq(maletas.localId, locaisEstoque.id))
      .leftJoin(pessoas, eq(pessoas.id, maletas.representanteId))
      .where(and(eq(saldos.produtoId, p.id), ne(saldos.quantidade, 0)));
    return { produto: p, porLocal, historico };
  }

  private async produtosPorCodigo(codigos: string[]) {
    const lista = await this.db.select({ id: produtos.id, codigoBarras: produtos.codigoBarras }).from(produtos);
    const mapa = new Map(lista.map((p) => [p.codigoBarras, p.id]));
    const faltando = codigos.filter((c) => !mapa.has(c));
    if (faltando.length) throw new NotFoundException(`Código(s) não cadastrado(s): ${faltando.join(', ')}`);
    return mapa;
  }

  @Post('entradas')
  @Permissao('estoque', 'criar')
  async entrada(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(entradaSchema, body);
    await this.exigirLocaisComuns(d.destinoId);
    const mapa = await this.produtosPorCodigo(d.itens.map((i) => i.codigoBarras));
    const motivo = [d.motivo, d.chaveNota && `NF ${d.chaveNota}`].filter(Boolean).join(' · ') || 'Entrada de mercadoria';
    await this.db.transaction(async (tx) => {
      for (const i of d.itens) {
        await this.estoque.mover(tx, { produtoId: mapa.get(i.codigoBarras)!, destinoId: d.destinoId, quantidade: i.quantidade, tipo: 'entrada', motivo, usuarioId: u.id });
      }
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'entrada', entidade: 'estoque', dados: { destinoId: d.destinoId, itens: d.itens.length } }, tx);
    });
    return { ok: true, pecas: d.itens.reduce((a, i) => a + i.quantidade, 0) };
  }

  /** Ajuste por contagem: informa quanto há de fato; o sistema lança a diferença. */
  @Post('ajustes')
  @Permissao('estoque', 'editar')
  async ajuste(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(ajusteSchema, body);
    await this.exigirLocaisComuns(d.localId);
    const mapa = await this.produtosPorCodigo(d.itens.map((i) => i.codigoBarras));
    const diferencas: { codigoBarras: string; antes: number; depois: number }[] = [];
    await this.db.transaction(async (tx) => {
      for (const i of d.itens) {
        const produtoId = mapa.get(i.codigoBarras)!;
        const antes = await this.estoque.saldo(tx, produtoId, d.localId);
        const dif = i.quantidadeContada - antes;
        if (dif === 0) continue;
        await this.estoque.mover(tx, {
          produtoId,
          origemId: dif < 0 ? d.localId : null,
          destinoId: dif > 0 ? d.localId : null,
          quantidade: Math.abs(dif),
          tipo: 'ajuste',
          motivo: d.motivo,
          usuarioId: u.id,
        });
        diferencas.push({ codigoBarras: i.codigoBarras, antes, depois: i.quantidadeContada });
      }
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'ajuste', entidade: 'estoque', dados: { localId: d.localId, motivo: d.motivo, diferencas } }, tx);
    });
    return { ok: true, diferencas };
  }

  @Post('transferencias')
  @Permissao('estoque', 'criar')
  async transferencia(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(transferenciaSchema, body);
    if (d.origemId === d.destinoId) throw new BadRequestException('Origem e destino são o mesmo local.');
    // Transferir sem saldo deixa a origem negativa até o inventário: só quem pode ajustar o estoque.
    if (d.semSaldo && !temPermissao(u.permissoes, 'estoque', 'editar')) throw new ForbiddenException('Transferir sem saldo exige permissão de ajustar o estoque.');
    await this.exigirLocaisComuns(d.origemId, d.destinoId);
    const mapa = await this.produtosPorCodigo(d.itens.map((i) => i.codigoBarras));
    await this.db.transaction(async (tx) => {
      for (const i of d.itens) {
        await this.estoque.mover(tx, { produtoId: mapa.get(i.codigoBarras)!, origemId: d.origemId, destinoId: d.destinoId, quantidade: i.quantidade, tipo: 'transferencia', motivo: [d.motivo ?? 'Transferência', d.semSaldo && 'sem saldo na origem (acertar no inventário)'].filter(Boolean).join(' · '), usuarioId: u.id, permitirNegativo: !!d.semSaldo });
      }
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'transferencia', entidade: 'estoque', dados: d }, tx);
    });
    return { ok: true };
  }
}
