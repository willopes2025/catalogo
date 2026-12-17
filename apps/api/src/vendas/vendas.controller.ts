import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { centavos, dataISO, validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { caixas, configuracoes, contas, freelancers, locaisEstoque, pessoas, usuarios, vendas } from '../db/schema';
import { FORMAS, VendasService } from './vendas.service';
import { exigirLocalDeVenda, locaisDeVenda } from '../comum/locais-usuario';
import { EnviarVendaService } from './enviar-venda.service';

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
  async atual(@Query('localId', ParseUUIDPipe) localId: string) {
    const c = await this.svc.caixaAberto(localId);
    return c ? { aberto: true, ...c, ...(await this.svc.resumoCaixa(c.id)) } : { aberto: false };
  }

  @Get('caixas')
  @Permissao('lojas', 'ver')
  historico(@Query('localId') localId?: string) {
    return this.db
      .select({ id: caixas.id, local: locaisEstoque.nome, status: caixas.status, abertoEm: caixas.abertoEm, fechadoEm: caixas.fechadoEm, valorAbertura: caixas.valorAbertura, diferenca: caixas.diferenca, abertoPor: usuarios.nome, esperado: caixas.esperado, contado: caixas.contado })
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
    const d = validar(z.object({ localId: z.string().uuid(), valorAbertura: centavos.default(0) }), body);
    await exigirLocalDeVenda(this.db, u.id, d.localId);
    return this.svc.abrirCaixa(d.localId, d.valorAbertura, u.id);
  }

  @Post('caixas/:id/movimento')
  @Permissao('lojas', 'criar')
  movimento(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ tipo: z.enum(['sangria', 'reforco']), valor: centavos.refine((v) => v > 0, 'Informe o valor'), descricao: z.string().min(3, 'Informe o motivo').max(200) }), body);
    return this.svc.movimentarCaixa(id, d.tipo, d.valor, d.descricao, u.id);
  }

  @Post('caixas/:id/fechar')
  @Permissao('lojas', 'criar')
  fechar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ contado: z.record(z.string(), z.number().int()), observacao: z.string().max(500).nullable().optional() }), body);
    return this.svc.fecharCaixa(id, d.contado, d.observacao ?? null, u.id);
  }

  // ───── Vendas ─────

  @Get('vendas')
  async listar(@Usuario() u: UsuarioLogado, @Query('tipo') tipo?: string, @Query('aba') aba = 'concluidas', @Query('de') de?: string, @Query('ate') ate?: string, @Query('caixaId') caixaId?: string, @Query('localId') localId?: string, @Query('empresaId') empresaId?: string, @Query('todos') todos?: string, @Query('vendedorId') vendedorId?: string, @Query('freelancerId') freelancerId?: string) {
    if (!temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
    const f: SQL[] = [eq(vendas.status, aba === 'canceladas' ? 'cancelada' : 'concluida')];
    if (tipo) f.push(eq(vendas.tipo, tipo));
    if (de) f.push(gte(vendas.criadoEm, new Date(`${de}T00:00:00-03:00`)));
    if (ate) f.push(lte(vendas.criadoEm, new Date(`${ate}T23:59:59-03:00`)));
    if (caixaId) f.push(eq(vendas.caixaId, caixaId));
    if (localId && /^[0-9a-f-]{36}$/i.test(localId)) f.push(eq(vendas.localId, localId));
    if (empresaId && /^[0-9a-f-]{36}$/i.test(empresaId)) f.push(eq(vendas.empresaId, empresaId));
    if (vendedorId && /^[0-9a-f-]{36}$/i.test(vendedorId)) f.push(eq(vendas.vendedorId, vendedorId));
    if (freelancerId && /^[0-9a-f-]{36}$/i.test(freelancerId)) f.push(eq(vendas.freelancerId, freelancerId));
    const itens = await this.db
      .select({ id: vendas.id, numero: vendas.numero, tipo: vendas.tipo, criadoEm: vendas.criadoEm, cliente: pessoas.nome, local: locaisEstoque.nome, vendedorId: vendas.vendedorId, freelancerId: vendas.freelancerId, vendedor: sql<string | null>`coalesce(${freelancers.nome}, ${usuarios.nome})`, freelancer: freelancers.nome, cadastradoPor: sql<string | null>`(select uc.nome from usuarios uc where uc.id = ${vendas.cadastradoPor})`, subtotal: vendas.subtotal, desconto: vendas.desconto, total: vendas.total, status: vendas.status })
      .from(vendas)
      .innerJoin(locaisEstoque, eq(locaisEstoque.id, vendas.localId))
      .leftJoin(pessoas, eq(pessoas.id, vendas.clienteId))
      .leftJoin(usuarios, eq(usuarios.id, vendas.vendedorId))
      .leftJoin(freelancers, eq(freelancers.id, vendas.freelancerId))
      .where(and(...f))
      .orderBy(desc(vendas.criadoEm))
      .limit(todos === '1' ? 50000 : 300);
    return { itens, total: itens.reduce((a, v) => a + v.total, 0) };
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
    const d = validar(z.object({ itens: z.array(z.object({ codigoBarras: z.string().trim().min(1).max(60), quantidade: z.number().int().min(0).max(9999), desconto: z.number().int().min(0).optional() })).min(1).max(500), pagamentoId: z.string().uuid().nullable().optional(), motivo: z.string().trim().min(3, 'Diga o motivo da edição').max(300) }), body);
    return this.svc.editarItens(id, d, u.id, temPermissao(u.permissoes, 'configuracoes', 'editar'));
  }

  @Patch('vendas/:id/pagamentos/:pagamentoId')
  async corrigirPagamento(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Param('pagamentoId', ParseUUIDPipe) pagamentoId: string, @Body() body: unknown) {
    const v = await this.svc.obter(id);
    this.exigir(u, v.tipo, 'editar');
    const d = validar(z.object({ maquininha: z.string().trim().max(40).nullable().optional(), bandeira: z.string().trim().max(30).nullable().optional(), contaId: z.string().uuid().nullable().optional() }), body);
    return this.svc.corrigirPagamento(id, pagamentoId, d, u.id);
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
}

export { sql, dataISO };
