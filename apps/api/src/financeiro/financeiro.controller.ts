import { Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query, BadRequestException, Res } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, type UsuarioLogado } from '../comum/auth';
import { centavos, dataISO, validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { contas, empresas, locaisEstoque, pessoas, planoContas, titulos } from '../db/schema';
import { hoje } from '../maletas/maletas.service';
import { AsaasService } from '../integracoes/asaas.service';
import { PlanoContasService } from './plano.service';
import { LancamentosService, tituloSchema } from './lancamentos.service';
import { baixarTitulo, estornarTarifa } from './baixa';
import { cancelarTaxaPrevista, cancelarTaxasDosRecebiveis, reabrirTaxaPrevista, taxasPrevistas } from './taxa-maquininha';
import { ComprovanteService } from './comprovante.service';
import { buscaNome } from '../comum/busca-nome';


const baixaSchema = z.object({
  pagoEm: dataISO.optional(),
  valorPago: centavos.optional(),
  contaId: z.string().uuid().optional().nullable(),
  formaPagamento: z.string().max(30).optional(),
  /** Pagou menos, mas a matriz dá o resto como desconto (não abre saldo). */
  quitarComDesconto: z.boolean().default(false),
  desconto: centavos.optional(),
  acrescimo: centavos.optional(),
  tarifa: centavos.optional(),
  jurosMulta: centavos.optional(),
  observacao: z.string().max(1000).optional().nullable(),
});

@Controller('financeiro')
export class FinanceiroController {
  constructor(@Inject(DB) private readonly db: Db, private readonly auditoria: AuditoriaService, private readonly asaas: AsaasService, private readonly plano: PlanoContasService, private readonly lancamentos: LancamentosService, private readonly comprovante: ComprovanteService) {}

  @Get('titulos')
  @Permissao('financeiro', 'ver')
  async titulos(
    @Query('tipo') tipo = 'receber',
    @Query('aba') aba = 'abertos',
    @Query('pessoaId') pessoaId?: string,
    @Query('de') de?: string,
    @Query('ate') ate?: string,
    @Query('busca') busca?: string,
    @Query('semPessoa') semPessoa?: string,
    @Query('semPlano') semPlano?: string,
    @Query('planoContaId') planoContaId?: string,
    @Query('empresaId') empresaId?: string,
    @Query('centroCustoId') centroCustoId?: string,
    /** Separa o que é de renegociação (parcelas de acordo) do "a receber" normal. */
    @Query('separarRenegociados') separarRenegociados?: string,
    @Query('originais') originais?: string,
    @Query('situacao') situacao?: string,
    /** Para exportar: traz até 10 mil linhas (a tela mostra 500). */
    @Query('limite') limite?: string,
  ) {
    const max = Math.min(10_000, Math.max(1, Number(limite) || 500));
    const f: SQL[] = [eq(titulos.tipo, tipo)];
    if (empresaId && /^[0-9a-f-]{36}$/i.test(empresaId)) f.push(eq(titulos.empresaId, empresaId));
    if (centroCustoId === 'sem') f.push(isNull(titulos.centroCustoId));
    else if (centroCustoId && /^[0-9a-f-]{36}$/i.test(centroCustoId)) f.push(eq(titulos.centroCustoId, centroCustoId));
    if (semPessoa === '1') f.push(isNull(titulos.pessoaId));
    if (semPlano === '1') f.push(isNull(titulos.planoContaId));
    if (planoContaId && /^[0-9a-f-]{36}$/i.test(planoContaId)) f.push(eq(titulos.planoContaId, planoContaId));
    if (busca?.trim()) f.push(or(ilike(titulos.descricao, `%${busca.trim()}%`), buscaNome([pessoas.nome], busca))!);
    const deAcordo = sql`coalesce(${titulos.origemTipo}, '') = 'acordo'`;
    if (aba === 'abertos') f.push(eq(titulos.status, 'aberto'));
    if (aba === 'vencidos') f.push(eq(titulos.status, 'aberto'), lt(titulos.vencimento, hoje()));
    if ((aba === 'abertos' || aba === 'vencidos') && separarRenegociados === '1') f.push(sql`not (${deAcordo})`);
    // Renegociado: parcelas dos acordos ainda a receber; com "originais", os títulos que entraram no acordo.
    if (aba === 'renegociados') {
      if (originais === '1') f.push(eq(titulos.status, 'renegociado'));
      else {
        f.push(deAcordo);
        if (situacao === 'protestado') f.push(eq(titulos.status, 'protestado'));
        else if (situacao === 'vencido') f.push(eq(titulos.status, 'aberto'), lt(titulos.vencimento, hoje()));
        else if (situacao === 'avencer') f.push(eq(titulos.status, 'aberto'), gte(titulos.vencimento, hoje()));
        else if (situacao === 'recebido') f.push(eq(titulos.status, 'pago'));
        else f.push(inArray(titulos.status, ['aberto', 'protestado']));
      }
    }
    if (aba === 'pagos') f.push(eq(titulos.status, 'pago'));
    if (aba === 'protestados') f.push(eq(titulos.status, 'protestado'));
    if (pessoaId) f.push(eq(titulos.pessoaId, pessoaId));
    // Período: pelo vencimento; na aba Pagos, pela data do pagamento.
    const colPeriodo = aba === 'pagos' ? titulos.pagoEm : titulos.vencimento;
    if (de && /^\d{4}-\d{2}-\d{2}$/.test(de)) f.push(gte(colPeriodo, de));
    if (ate && /^\d{4}-\d{2}-\d{2}$/.test(ate)) f.push(lte(colPeriodo, ate));
    const itens = await this.db
      .select({
        id: titulos.id,
        descricao: titulos.descricao,
        pessoa: pessoas.nome,
        pessoaId: titulos.pessoaId,
        empresa: empresas.nome,
        categoria: titulos.categoria,
        planoContaId: titulos.planoContaId,
        planoCodigo: planoContas.codigo,
        planoNome: planoContas.nome,
        centroCustoId: titulos.centroCustoId,
        centroCusto: sql<string | null>`(select l.nome from locais_estoque l where l.id = ${titulos.centroCustoId})`,
        origemTipo: titulos.origemTipo,
        valor: titulos.valor,
        vencimento: titulos.vencimento,
        parcela: titulos.parcela,
        totalParcelas: titulos.totalParcelas,
        formaPagamento: titulos.formaPagamento,
        status: titulos.status,
        pagoEm: titulos.pagoEm,
        valorPago: titulos.valorPago,
        conta: contas.nome,
        contaId: titulos.contaId,
        observacao: titulos.observacao,
        desconto: titulos.desconto,
        acrescimo: titulos.acrescimo,
        tarifa: titulos.tarifa,
        jurosMulta: titulos.jurosMulta,
        criadoEm: titulos.criadoEm,
        cobrancaTipo: titulos.cobrancaTipo,
        cobrancaUrl: titulos.cobrancaUrl,
        pixCopiaCola: titulos.pixCopiaCola,
        diasAtraso: sql<number>`case when ${titulos.status} = 'aberto' then greatest(${hoje()}::date - ${titulos.vencimento}, 0) else 0 end`,
      })
      .from(titulos)
      .innerJoin(empresas, eq(empresas.id, titulos.empresaId))
      .leftJoin(pessoas, eq(pessoas.id, titulos.pessoaId))
      .leftJoin(contas, eq(contas.id, titulos.contaId))
      .leftJoin(planoContas, eq(planoContas.id, titulos.planoContaId))
      .where(and(...f))
      .orderBy(aba === 'pagos' ? desc(titulos.pagoEm) : asc(titulos.vencimento))
      .limit(max);
    // Total e quantidade de tudo que bate com o filtro (a lista mostra no máximo 500).
    const [soma] = await this.db
      .select({ total: sql<number>`coalesce(sum(${titulos.valor}), 0)::bigint`, quantidade: sql<number>`count(*)::int` })
      .from(titulos)
      .leftJoin(pessoas, eq(pessoas.id, titulos.pessoaId))
      .where(and(...f));
    return { itens, total: Number(soma.total), quantidade: soma.quantidade };
  }

  /**
   * Carteira a receber separada: o normal, o renegociado (menor chance de receber) e o consolidado.
   * Renegociado: o que foi transferido para acordo (títulos originais) e as parcelas dos acordos,
   * divididas em a vencer, vencido e protestado.
   */
  @Get('receber/resumo')
  @Permissao('financeiro', 'ver')
  async resumoReceber(@Query('empresaId') empresaId?: string) {
    const emp = empresaId && /^[0-9a-f-]{36}$/i.test(empresaId) ? sql`and t.empresa_id = ${empresaId}` : sql``;
    const h = hoje();
    const r = await this.db.execute<Record<string, string>>(sql`
      select
        coalesce(sum(t.valor) filter (where not ac and t.status = 'aberto' and t.vencimento >= ${h}), 0)::bigint as normal_a_vencer,
        count(*) filter (where not ac and t.status = 'aberto' and t.vencimento >= ${h})::int as normal_a_vencer_n,
        coalesce(sum(t.valor) filter (where not ac and t.status = 'aberto' and t.vencimento < ${h}), 0)::bigint as normal_vencido,
        count(*) filter (where not ac and t.status = 'aberto' and t.vencimento < ${h})::int as normal_vencido_n,
        coalesce(sum(t.valor) filter (where not ac and t.status = 'protestado'), 0)::bigint as normal_protestado,
        count(*) filter (where not ac and t.status = 'protestado')::int as normal_protestado_n,
        coalesce(sum(t.valor) filter (where ac and t.status = 'aberto' and t.vencimento >= ${h}), 0)::bigint as reneg_a_vencer,
        count(*) filter (where ac and t.status = 'aberto' and t.vencimento >= ${h})::int as reneg_a_vencer_n,
        coalesce(sum(t.valor) filter (where ac and t.status = 'aberto' and t.vencimento < ${h}), 0)::bigint as reneg_vencido,
        count(*) filter (where ac and t.status = 'aberto' and t.vencimento < ${h})::int as reneg_vencido_n,
        coalesce(sum(t.valor) filter (where ac and t.status = 'protestado'), 0)::bigint as reneg_protestado,
        count(*) filter (where ac and t.status = 'protestado')::int as reneg_protestado_n,
        coalesce(sum(coalesce(t.valor_pago, t.valor)) filter (where ac and t.status = 'pago'), 0)::bigint as reneg_recebido,
        coalesce(sum(t.valor) filter (where t.status = 'renegociado'), 0)::bigint as transferido,
        count(*) filter (where t.status = 'renegociado')::int as transferido_n
      from (select *, coalesce(origem_tipo, '') = 'acordo' as ac from titulos) t
      where t.tipo = 'receber' ${emp}`);
    const x = Object.fromEntries(Object.entries(r.rows[0] ?? {}).map(([k, v]) => [k, Number(v)]));
    const [ac] = await this.db.execute<{ ativos: number; total: string }>(sql`select count(*)::int as ativos, coalesce(sum(total),0)::bigint as total from cobranca_acordos where status = 'ativo'`).then((q) => q.rows);
    const normal = { aVencer: x.normal_a_vencer, aVencerN: x.normal_a_vencer_n, vencido: x.normal_vencido, vencidoN: x.normal_vencido_n, protestado: x.normal_protestado, protestadoN: x.normal_protestado_n };
    const renegociado = {
      transferido: x.transferido, transferidoN: x.transferido_n, acordosAtivos: ac?.ativos ?? 0, valorAcordos: Number(ac?.total ?? 0), recebido: x.reneg_recebido,
      aVencer: x.reneg_a_vencer, aVencerN: x.reneg_a_vencer_n, vencido: x.reneg_vencido, vencidoN: x.reneg_vencido_n, protestado: x.reneg_protestado, protestadoN: x.reneg_protestado_n,
    };
    const soma = (o: { aVencer: number; vencido: number; protestado: number }) => o.aVencer + o.vencido + o.protestado;
    return { normal: { ...normal, total: soma(normal) }, renegociado: { ...renegociado, total: soma(renegociado) }, consolidado: { aVencer: normal.aVencer + renegociado.aVencer, vencido: normal.vencido + renegociado.vencido, protestado: normal.protestado + renegociado.protestado, total: soma(normal) + soma(renegociado) } };
  }

  @Get('contas')
  @Permissao('financeiro', 'ver')
  async contas(@Query('empresaId') empresaId?: string) {
    return this.db
      .select({
        id: contas.id,
        nome: contas.nome,
        tipo: contas.tipo,
        empresa: empresas.nome,
        saldo: sql<number>`(${contas.saldoInicial} + coalesce((select sum(case when t.tipo='receber' then t.valor_pago else -t.valor_pago end) from ${titulos} t where t.conta_id = ${contas.id} and t.status='pago'),0))::bigint`,
      })
      .from(contas)
      .innerJoin(empresas, eq(empresas.id, contas.empresaId))
      .where(and(eq(contas.ativo, true), empresaId && /^[0-9a-f-]{36}$/i.test(empresaId) ? eq(contas.empresaId, empresaId) : undefined))
      .orderBy(asc(contas.nome));
  }

  @Post('titulos')
  @Permissao('financeiro', 'criar')
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    return this.lancamentos.lancar(validar(tituloSchema, body), u.id);
  }

  /** Centro de custo só pode ser um evento cadastrado. */
  private async exigirEvento(id: string) {
    const [l] = await this.db.select({ tipo: locaisEstoque.tipo }).from(locaisEstoque).where(eq(locaisEstoque.id, id));
    if (l?.tipo !== 'evento') throw new BadRequestException('O centro de custo precisa ser um evento cadastrado.');
  }

  /** Muda o centro de custo (evento) de um ou mais lançamentos. */
  @Post('titulos/centro-custo')
  @Permissao('financeiro', 'editar')
  async centroCusto(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ ids: z.array(z.string().uuid()).min(1, 'Marque os lançamentos').max(1000), centroCustoId: z.string().uuid().nullable() }), body);
    if (d.centroCustoId) await this.exigirEvento(d.centroCustoId);
    const r = await this.db.update(titulos).set({ centroCustoId: d.centroCustoId }).where(inArray(titulos.id, d.ids)).returning({ id: titulos.id });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'centro_custo', entidade: 'titulo', dados: { quantidade: r.length, centroCustoId: d.centroCustoId } });
    return { alterados: r.length };
  }

  @Post('titulos/:id/baixar')
  @Permissao('financeiro', 'editar')
  async baixar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(baixaSchema, body);
    const pagoEm = d.pagoEm ?? hoje();
    const r = await this.db.transaction((tx) => baixarTitulo(tx, id, { ...d, pagoEm }, u.id, this.auditoria));
    // Se havia boleto/Pix no Asaas, avisa que foi pago por fora (ou, no parcial, apaga a cobrança do valor cheio).
    if (r.cobrancaAnterior) {
      if (r.saldo) await this.asaas.cancelarCobranca(r.cobrancaAnterior);
      else await this.asaas.informarPagamentoManual(r.cobrancaAnterior, pagoEm, r.valorPago ?? r.valor);
    }
    return r;
  }

  /** Comprovante de pagamento (não fiscal) de um título pago: dados para a tela. */
  @Get('titulos/:id/comprovante')
  @Permissao('financeiro', 'ver')
  dadosComprovante(@Param('id', ParseUUIDPipe) id: string) {
    return this.comprovante.dados(id);
  }

  /** O mesmo comprovante em PDF (formato cupom), para baixar ou mandar por fora. */
  @Get('titulos/:id/comprovante.pdf')
  @Permissao('financeiro', 'ver')
  async pdfComprovante(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { arquivo, nome } = await this.comprovante.pdf(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nome}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(arquivo);
  }

  /** Manda o comprovante em PDF para a pessoa pelo WhatsApp do sistema e/ou por e-mail. */
  @Post('titulos/:id/comprovante/enviar')
  @Permissao('financeiro', 'editar')
  enviarComprovante(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ whatsapp: z.boolean().default(false), email: z.boolean().default(false) }).refine((x) => x.whatsapp || x.email, 'Escolha WhatsApp e/ou e-mail'), body);
    return this.comprovante.enviar(id, d, u.id);
  }

  /** Liga um título em aberto à pessoa certa (ex.: contas do Jueri que vieram só com o nome do contato). */
  @Post('titulos/:id/pessoa')
  @Permissao('financeiro', 'editar')
  async ligarPessoa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { pessoaId } = validar(z.object({ pessoaId: z.string().uuid('Escolha a pessoa') }), body);
    const [t] = await this.db.select().from(titulos).where(eq(titulos.id, id));
    if (!t) throw new NotFoundException('Título não encontrado.');
    if (t.status !== 'aberto' && t.status !== 'protestado') throw new BadRequestException('Só títulos em aberto podem mudar de pessoa.');
    if (t.cobrancaExternaId) throw new BadRequestException('Este título já tem boleto ou Pix gerado para outra pessoa. Cancele a cobrança antes.');
    const [p] = await this.db.select({ id: pessoas.id, nome: pessoas.nome }).from(pessoas).where(eq(pessoas.id, pessoaId));
    if (!p) throw new BadRequestException('Pessoa não encontrada.');
    const [r] = await this.db.update(titulos).set({ pessoaId }).where(eq(titulos.id, id)).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'titulo', entidadeId: id, dados: { pessoaAntes: t.pessoaId, pessoaDepois: pessoaId, nome: p.nome } });
    return r;
  }

  /**
   * Exclui (cancela) títulos em aberto de uma vez: os marcados na lista, ou todas as parcelas em aberto do mesmo
   * lançamento (mesma empresa, tipo, pessoa e descrição, sem o "(2/5)" ou o "· mês/ano" do fim). Fica registrado com o
   * motivo e some das listas. Os que nasceram de venda, acerto ou acordo não saem por aqui (use o estorno de lá).
   */
  @Post('titulos/excluir')
  @Permissao('financeiro', 'excluir')
  async excluirVarios(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ ids: z.array(z.string().uuid()).max(10000).default([]), todasParcelasDe: z.string().uuid().nullable().optional(), motivo: z.string().trim().min(3, 'Informe o motivo') }), body);
    let ids = d.ids;
    if (d.todasParcelasDe) {
      const [t] = await this.db.select().from(titulos).where(eq(titulos.id, d.todasParcelasDe));
      if (!t) throw new NotFoundException('Título não encontrado.');
      const base = t.descricao.replace(/\s*\(\d+\/\d+\)\s*$/, '').replace(/\s*·\s*[a-zç]+\/\d{4}\s*$/i, '').trim();
      const irmaos = await this.db
        .select({ id: titulos.id })
        .from(titulos)
        .where(and(eq(titulos.empresaId, t.empresaId), eq(titulos.tipo, t.tipo), t.pessoaId ? eq(titulos.pessoaId, t.pessoaId) : isNull(titulos.pessoaId), eq(titulos.status, 'aberto'), or(eq(titulos.descricao, base), sql`${titulos.descricao} like ${`${base} (%/%)`}`, sql`${titulos.descricao} like ${`${base} · %`}`, eq(titulos.id, t.id))));
      ids = [...new Set([...ids, ...irmaos.map((x) => x.id)])];
    }
    if (!ids.length) throw new BadRequestException('Nada para excluir.');
    const alvo = await this.db.select().from(titulos).where(inArray(titulos.id, ids));
    const pode = alvo.filter((t) => t.status === 'aberto' && (!t.origemTipo || t.origemTipo.startsWith('jueri')));
    const bloqueados = alvo.length - pode.length;
    if (pode.length) await this.db.update(titulos).set({ status: 'cancelado' }).where(and(inArray(titulos.id, pode.map((t) => t.id)), eq(titulos.status, 'aberto')));
    await cancelarTaxasDosRecebiveis(this.db, pode.map((t) => t.id));
    let semAsaas = 0;
    for (const t of pode) if (t.cobrancaExternaId) await this.asaas.cancelarCobranca(t.cobrancaExternaId).catch(() => semAsaas++);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'cancelar', entidade: 'titulo', dados: { motivo: d.motivo, quantidade: pode.length, ids: pode.map((t) => t.id), total: pode.reduce((a, t) => a + t.valor, 0) } });
    return { excluidos: pode.length, total: pode.reduce((a, t) => a + t.valor, 0), bloqueados, semAsaas };
  }

  /** Cancela um título em aberto (lançado errado, renegociado). Apaga também a cobrança no Asaas. */
  @Post('titulos/:id/cancelar')
  @Permissao('financeiro', 'excluir')
  async cancelar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { motivo } = validar(z.object({ motivo: z.string().trim().min(3, 'Informe o motivo') }), body);
    const [t] = await this.db.update(titulos).set({ status: 'cancelado' }).where(and(eq(titulos.id, id), eq(titulos.status, 'aberto'))).returning();
    if (!t) throw new BadRequestException('Só títulos em aberto podem ser cancelados.');
    await cancelarTaxasDosRecebiveis(this.db, [t.id]);
    await this.asaas.cancelarCobranca(t.cobrancaExternaId);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'cancelar', entidade: 'titulo', entidadeId: id, dados: { motivo, valor: t.valor } });
    return t;
  }

  /**
   * Recebíveis de cartão em aberto (a maquininha é quem paga), agrupados por dia previsto, forma e maquininha,
   * para conferir com o extrato da operadora e dar baixa de vários de uma vez.
   */
  @Get('cartao')
  @Permissao('financeiro', 'ver')
  async cartao(@Query('ate') ate?: string) {
    const limite = ate && /^\d{4}-\d{2}-\d{2}$/.test(ate) ? ate : null;
    const itens = await this.db
      .select({ id: titulos.id, descricao: titulos.descricao, valor: titulos.valor, vencimento: titulos.vencimento, forma: titulos.formaPagamento, parcela: titulos.parcela, totalParcelas: titulos.totalParcelas, empresaId: titulos.empresaId, empresa: empresas.nome })
      .from(titulos)
      .innerJoin(empresas, eq(empresas.id, titulos.empresaId))
      .where(and(eq(titulos.tipo, 'receber'), eq(titulos.status, 'aberto'), inArray(titulos.formaPagamento, ['debito', 'credito']), ...(limite ? [lte(titulos.vencimento, limite)] : [])))
      .orderBy(asc(titulos.vencimento), asc(titulos.criadoEm))
      .limit(2000);
    const previstas = await taxasPrevistas(this.db, itens.map((t) => t.id));
    const comMaquininha = itens.map((t) => ({ ...t, maquininha: maquininhaDa(t.descricao), taxaPrevista: previstas.get(t.id) ?? 0 }));
    const grupos = new Map<string, { chave: string; vencimento: string; forma: string; maquininha: string; empresaId: string; empresa: string; total: number; taxaPrevista: number; ids: string[] }>();
    for (const t of comMaquininha) {
      const chave = `${t.vencimento}|${t.forma}|${t.maquininha}|${t.empresaId}`;
      const g = grupos.get(chave) ?? { chave, vencimento: t.vencimento, forma: t.forma!, maquininha: t.maquininha, empresaId: t.empresaId, empresa: t.empresa, total: 0, taxaPrevista: 0, ids: [] };
      g.total += t.valor;
      g.taxaPrevista += t.taxaPrevista;
      g.ids.push(t.id);
      grupos.set(chave, g);
    }
    const h = hoje();
    return {
      hoje: h,
      itens: comMaquininha,
      grupos: [...grupos.values()],
      resumo: {
        vencido: comMaquininha.filter((t) => t.vencimento < h).reduce((a, t) => a + t.valor, 0),
        hoje: comMaquininha.filter((t) => t.vencimento === h).reduce((a, t) => a + t.valor, 0),
        aVencer: comMaquininha.filter((t) => t.vencimento > h).reduce((a, t) => a + t.valor, 0),
      },
    };
  }

  /**
   * Concilia um depósito da maquininha: baixa os títulos marcados pelo valor cheio (a receita continua bruta)
   * e lança a diferença como despesa paga "Taxas de cartão" na mesma conta. Assim o saldo da conta bate com o extrato.
   */
  @Post('cartao/conciliar')
  @Permissao('financeiro', 'editar')
  async conciliar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(
      z.object({
        ids: z.array(z.string().uuid()).min(1, 'Marque os recebimentos').max(2000),
        valorRecebido: centavos.refine((v) => v > 0, 'Informe o valor que caiu na conta'),
        recebidoEm: dataISO,
        contaId: z.string().uuid('Escolha a conta onde o dinheiro caiu'),
        aceitarDiferenca: z.boolean().default(false),
      }),
      body,
    );
    const ids = [...new Set(d.ids)];
    return this.db.transaction(async (tx) => {
      const ts = await tx.select().from(titulos).where(inArray(titulos.id, ids)).for('update');
      if (ts.length !== ids.length) throw new NotFoundException('Algum recebimento não foi encontrado.');
      const ruim = ts.find((t) => t.tipo !== 'receber' || t.status !== 'aberto' || !['debito', 'credito'].includes(t.formaPagamento ?? ''));
      if (ruim) throw new BadRequestException(`"${ruim.descricao}" não é um recebimento de cartão em aberto.`);
      const empresasDif = new Set(ts.map((t) => t.empresaId));
      if (empresasDif.size > 1) throw new BadRequestException('Marque recebimentos de uma empresa só (cada CNPJ tem sua maquininha e sua conta).');
      const [conta] = await tx.select().from(contas).where(eq(contas.id, d.contaId));
      if (!conta) throw new BadRequestException('Conta não encontrada.');
      if (conta.empresaId !== ts[0].empresaId) throw new BadRequestException('A conta escolhida é de outra empresa.');
      const bruto = ts.reduce((a, t) => a + t.valor, 0);
      const taxa = bruto - d.valorRecebido;
      if (taxa < 0) throw new BadRequestException(`Caiu mais (${(d.valorRecebido / 100).toFixed(2)}) do que o total marcado (${(bruto / 100).toFixed(2)}). Confira se falta marcar algum recebimento.`);
      const taxaPb = Math.round((taxa * 10000) / bruto);
      if (taxaPb > 1500 && !d.aceitarDiferenca) throw new BadRequestException(`A diferença é de ${(taxaPb / 100).toFixed(1).replace('.', ',')}% do total, alta para taxa de cartão. Confira o valor ou confirme a diferença.`);
      await tx.update(titulos).set({ status: 'pago', pagoEm: d.recebidoEm, valorPago: sql`${titulos.valor}`, contaId: d.contaId }).where(inArray(titulos.id, ids));
      // A taxa prevista na venda sai: vale a real, que é a diferença do que caiu.
      await cancelarTaxaPrevista(tx, ids);
      const lote = randomUUID();
      let despesa = null;
      if (taxa > 0) {
        [despesa] = await tx
          .insert(titulos)
          .values({ empresaId: ts[0].empresaId, tipo: 'pagar', descricao: `Taxa da maquininha · ${ts.length} recebimento(s) de cartão`, categoria: 'Taxas de cartão', ...(await this.plano.daChave('taxas_cartao')), valor: taxa, vencimento: d.recebidoEm, formaPagamento: 'debito_em_conta', status: 'pago', pagoEm: d.recebidoEm, valorPago: taxa, contaId: d.contaId, origemTipo: 'conciliacao_cartao', origemId: lote })
          .returning();
      }
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'conciliar', entidade: 'titulo', entidadeId: despesa?.id ?? null, dados: { lote, ids, bruto, recebido: d.valorRecebido, taxa, contaId: d.contaId } }, tx);
      return { lote, quantidade: ts.length, bruto, recebido: d.valorRecebido, taxa, taxaPb, despesaId: despesa?.id ?? null };
    });
  }

  /** Desfaz uma baixa manual feita por engano (baixas automáticas do Asaas não são desfeitas aqui). */
  @Post('titulos/:id/estornar')
  @Permissao('financeiro', 'excluir')
  async estornar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { motivo } = validar(z.object({ motivo: z.string().trim().min(3, 'Informe o motivo') }), body);
    const [t] = await this.db.select().from(titulos).where(eq(titulos.id, id));
    if (!t || t.status !== 'pago') throw new BadRequestException('Só títulos pagos podem ter a baixa estornada.');
    if (t.cobrancaExternaId && (t.formaPagamento === 'pix' || t.formaPagamento === 'boleto')) throw new BadRequestException('Este título foi pago pelo Asaas; o estorno é feito no próprio Asaas.');
    if (t.origemTipo === 'venda' && (t.formaPagamento === 'dinheiro' || t.formaPagamento === 'pix')) throw new BadRequestException('Recebimento de venda no caixa: use o cancelamento ou a devolução da venda.');
    const r = await this.db.transaction(async (tx) => {
      const [x] = await tx.update(titulos).set({ status: 'aberto', pagoEm: null, valorPago: null, contaId: null, tarifa: null }).where(eq(titulos.id, id)).returning();
      await estornarTarifa(tx, id);
      await reabrirTaxaPrevista(tx, id);
      return x;
    });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'estornar', entidade: 'titulo', entidadeId: id, dados: { motivo, pagoEm: t.pagoEm, valorPago: t.valorPago } });
    return r;
  }
}

/** Nome da maquininha no fim da descrição do título de cartão ("Venda nº 12 · Cartão de crédito (1/3) · Stone"). */
export function maquininhaDa(descricao: string) {
  const partes = descricao.split(' · ');
  return partes.length >= 3 && !/^Cartão de/.test(partes[partes.length - 1]) ? partes[partes.length - 1] : 'Sem maquininha';
}
