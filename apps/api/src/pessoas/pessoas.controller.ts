import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { centavos, dataISO, opcional, validar } from '../comum/validacao';
import { cnpjValido, cpfValido, soDigitos } from '../comum/documentos';
import { AuditoriaService } from '../comum/auditoria.service';
import { creditos, documentos, locaisEstoque, maletas, niveis, pessoas, produtos, referencias, titulos } from '../db/schema';
import { EstoqueService } from '../estoque/estoque.service';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { gerarSlug } from '@aritana/regras';
import { buscaNome, ordemBuscaNome } from '../comum/busca-nome';
import { DocumentosService } from '../documentos/documentos.service';
import type { Tx } from '../db/client';

const TIPOS = ['representante', 'cliente', 'fornecedor', 'transportadora', 'assistencia'] as const;
type TipoPessoa = (typeof TIPOS)[number];
const moduloDo = (tipo: TipoPessoa) => (tipo === 'representante' ? 'rede' : 'cadastros');

const pessoaSchema = z
  .object({
    tipo: z.enum(TIPOS),
    tipoDocumento: z.enum(['cpf', 'cnpj']).default('cpf'),
    documento: opcional(20),
    nome: z.string().trim().min(2, 'Informe o nome').max(150),
    nomeFantasia: opcional(150),
    rg: opcional(30),
    inscricaoEstadual: opcional(30),
    nascimento: dataISO.optional().nullable(),
    genero: opcional(30),
    estadoCivil: opcional(30),
    profissao: opcional(80),
    telefone1: opcional(20),
    telefone2: opcional(20),
    telefone3: opcional(20),
    email: z.string().trim().email('E-mail inválido').optional().nullable().or(z.literal('').transform(() => null)),
    instagram: opcional(80),
    cep: opcional(10),
    logradouro: opcional(150),
    numero: opcional(20),
    complemento: opcional(80),
    bairro: opcional(80),
    cidade: opcional(80),
    uf: opcional(2),
    modeloTrabalho: z.enum(['consignado', 'revenda', 'afiliado']).optional().nullable(),
    nivelId: z.string().uuid().optional().nullable(),
    liderId: z.string().uuid().optional().nullable(),
    supervisorId: z.string().uuid().optional().nullable(),
    indicadoPorId: z.string().uuid().optional().nullable(),
    praca: opcional(80),
    localTrabalho: opcional(120),
    segmento: opcional(60),
    tipoRevendedor: opcional(40),
    metaMensal: centavos.optional(),
    comissaoPb: z.number().int().min(0).max(10000).nullable().optional(),
    redesSociais: opcional(300),
    camposExtras: z.record(z.string().max(60), z.string().max(500)).optional(),
    limiteCredito: centavos.optional(),
    representanteId: z.string().uuid().optional().nullable(),
    consentimentoLgpd: z.boolean().optional(),
    status: z.enum(['triagem', 'ativo', 'inativo', 'recusado']).optional(),
    bloqueado: z.boolean().optional(),
    motivoBloqueio: opcional(300),
    observacao: opcional(2000),
    observacaoInterna: opcional(2000),
    referencias: z.array(z.object({ nome: z.string().min(1), telefone: opcional(20), relacao: opcional(50) })).optional(),
  })
  .superRefine((p, ctx) => {
    if (!p.documento) return;
    const ok = p.tipoDocumento === 'cpf' ? cpfValido(p.documento) : cnpjValido(p.documento);
    if (!ok) ctx.addIssue({ code: 'custom', path: ['documento'], message: `${p.tipoDocumento.toUpperCase()} inválido` });
  });

@Controller('pessoas')
export class PessoasController {
  constructor(@Inject(DB) private readonly db: Db, private readonly auditoria: AuditoriaService, private readonly documentosSvc: DocumentosService, private readonly estoque: EstoqueService, private readonly config: ConfiguracoesService) {}

  /** Consultora ativa sem contrato: o contrato já fica gerado no cadastro, pronto para mandar assinar. */
  private async contratoDoCadastro(tx: Tx, p: { id: string; tipo: string; status: string }, usuarioId: string) {
    if (p.tipo !== 'representante' || p.status !== 'ativo') return null;
    const [ja] = await tx.select({ id: documentos.id }).from(documentos).where(and(eq(documentos.pessoaId, p.id), eq(documentos.tipo, 'contrato'), sql`${documentos.status} <> 'cancelado'`)).limit(1);
    if (ja) return null;
    // Cadastro ainda sem os dados que o contrato usa: o contrato fica para quando completar (o cadastro salva normalmente).
    const doc = await this.documentosSvc.gerar(tx, { pessoaId: p.id, tipo: 'contrato' }, usuarioId, false).catch(() => null);
    return doc?.id ?? null;
  }

  private exigir(u: UsuarioLogado, tipo: TipoPessoa, acao: string) {
    if (!temPermissao(u.permissoes, moduloDo(tipo), acao)) throw new ForbiddenException('Você não tem permissão para esta ação.');
  }

  @Get()
  async listar(
    @Usuario() u: UsuarioLogado,
    @Query('tipo') tipoQ = 'representante',
    @Query('busca') busca?: string,
    @Query('status') status?: string,
    @Query('liderId') liderId?: string,
    @Query('pagina') paginaQ = '1',
    @Query('ordem') ordem?: string,
    @Query('porPagina') porPaginaQ?: string,
  ) {
    const tipo = (TIPOS as readonly string[]).includes(tipoQ) ? (tipoQ as TipoPessoa) : 'representante';
    this.exigir(u, tipo, 'ver');
    const pagina = Math.max(1, Number(paginaQ) || 1);
    const porPagina = porPaginaQ === 'todas' ? 5000 : [50, 100, 200, 500].includes(Number(porPaginaQ)) ? Number(porPaginaQ) : 50;
    const lider = alias(pessoas, 'lider');
    const filtros: SQL[] = [eq(pessoas.tipo, tipo)];
    if (status) filtros.push(eq(pessoas.status, status as 'ativo'));
    if (liderId) filtros.push(eq(pessoas.liderId, liderId));
    if (busca?.trim()) {
      const dig = soDigitos(busca);
      const ors: SQL[] = [buscaNome([pessoas.nome, pessoas.nomeFantasia, pessoas.cidade], busca)!];
      if (dig.length >= 3) ors.push(ilike(pessoas.documento, `%${dig}%`), ilike(pessoas.telefone1, `%${dig}%`));
      filtros.push(or(...ors)!);
    }
    const where = and(...filtros);

    const linhas = await this.db
      .select({
        id: pessoas.id,
        nome: pessoas.nome,
        nomeFantasia: pessoas.nomeFantasia,
        documento: pessoas.documento,
        telefone1: pessoas.telefone1,
        cidade: pessoas.cidade,
        uf: pessoas.uf,
        status: pessoas.status,
        modeloTrabalho: pessoas.modeloTrabalho,
        limiteCredito: pessoas.limiteCredito,
        bloqueado: pessoas.bloqueado,
        criadoEm: pessoas.criadoEm,
        nivel: niveis.nome,
        lider: lider.nome,
        maletaAberta: sql<number>`(select count(*)::int from ${maletas} m where m.representante_id = ${pessoas.id} and m.status = 'aberta')`,
        emAberto: sql<number>`(select coalesce(sum(t.valor),0)::int from ${titulos} t where t.pessoa_id = ${pessoas.id} and t.status = 'aberto' and t.tipo = 'receber')`,
        vencido: sql<number>`(select coalesce(sum(t.valor),0)::int from ${titulos} t where t.pessoa_id = ${pessoas.id} and t.status = 'aberto' and t.tipo = 'receber' and t.vencimento < current_date)`,
      })
      .from(pessoas)
      .leftJoin(niveis, eq(niveis.id, pessoas.nivelId))
      .leftJoin(lider, eq(lider.id, pessoas.liderId))
      .where(where)
      .orderBy(
        ...(busca?.trim() ? [ordemBuscaNome([pessoas.nome, pessoas.nomeFantasia, pessoas.cidade], busca)] : []),
        // Padrão: cadastro mais recente primeiro. "nome" = A-Z; "cadastro_antigo" = mais antigo primeiro.
        ...(ordem === 'nome' ? [asc(pessoas.nome)] : ordem === 'cadastro_antigo' ? [asc(pessoas.criadoEm), asc(pessoas.nome)] : [desc(pessoas.criadoEm), asc(pessoas.nome)]),
      )
      .limit(porPagina)
      .offset((pagina - 1) * porPagina);

    const [{ total }] = await this.db.select({ total: sql<number>`count(*)::int` }).from(pessoas).where(where);
    return { itens: linhas, total, pagina, porPagina };
  }

  /**
   * Dados de cadastro completos para exportar (Excel, CSV, TXT ou PDF): as marcadas (ids) ou todas do filtro.
   * Fica registrado na auditoria (dados pessoais / LGPD).
   */
  @Post('exportar')
  async exportar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({
      tipo: z.enum(TIPOS as unknown as [string, ...string[]]).default('representante'),
      ids: z.array(z.string().uuid()).max(5000).optional(),
      busca: z.string().max(100).optional(),
      status: z.string().max(20).optional(),
    }), body);
    const tipo = d.tipo as TipoPessoa;
    this.exigir(u, tipo, 'ver');
    const lider = alias(pessoas, 'lider');
    const filtros: SQL[] = [eq(pessoas.tipo, tipo)];
    if (d.ids?.length) filtros.push(inArray(pessoas.id, d.ids));
    else {
      if (d.status) filtros.push(eq(pessoas.status, d.status as 'ativo'));
      if (d.busca?.trim()) {
        const dig = soDigitos(d.busca);
        const ors: SQL[] = [buscaNome([pessoas.nome, pessoas.nomeFantasia, pessoas.cidade], d.busca)!];
        if (dig.length >= 3) ors.push(ilike(pessoas.documento, `%${dig}%`), ilike(pessoas.telefone1, `%${dig}%`));
        filtros.push(or(...ors)!);
      }
    }
    const linhas = await this.db
      .select({
        nome: pessoas.nome, nomeFantasia: pessoas.nomeFantasia, tipoDocumento: pessoas.tipoDocumento, documento: pessoas.documento, rg: pessoas.rg,
        nascimento: pessoas.nascimento, estadoCivil: pessoas.estadoCivil, profissao: pessoas.profissao,
        telefone1: pessoas.telefone1, telefone2: pessoas.telefone2, telefone3: pessoas.telefone3, email: pessoas.email, instagram: pessoas.instagram,
        cep: pessoas.cep, logradouro: pessoas.logradouro, numero: pessoas.numero, complemento: pessoas.complemento, bairro: pessoas.bairro, cidade: pessoas.cidade, uf: pessoas.uf,
        modeloTrabalho: pessoas.modeloTrabalho, nivel: niveis.nome, lider: lider.nome, limiteCredito: pessoas.limiteCredito, chavePix: pessoas.chavePix,
        status: pessoas.status, bloqueado: pessoas.bloqueado, criadoEm: pessoas.criadoEm, idJueri: pessoas.idJueri,
      })
      .from(pessoas)
      .leftJoin(niveis, eq(niveis.id, pessoas.nivelId))
      .leftJoin(lider, eq(lider.id, pessoas.liderId))
      .where(and(...filtros))
      .orderBy(asc(pessoas.nome))
      .limit(5000);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'exportar', entidade: 'pessoas', dados: { tipo, quantidade: linhas.length, marcadas: d.ids?.length ?? null, busca: d.busca ?? null, status: d.status ?? null } });
    return linhas;
  }

  /** Tudo o que a pessoa tem a pagar e já pagou (vencidas, a vencer e histórico), com o link do boleto/Pix do Asaas. */
  @Get(':id/pagamentos')
  async pagamentos(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.select({ tipo: pessoas.tipo }).from(pessoas).where(eq(pessoas.id, id));
    if (!p) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, p.tipo, 'ver');
    return this.db
      .select({ id: titulos.id, descricao: titulos.descricao, valor: titulos.valor, vencimento: titulos.vencimento, status: titulos.status, pagoEm: titulos.pagoEm, valorPago: titulos.valorPago, formaPagamento: titulos.formaPagamento, parcela: titulos.parcela, totalParcelas: titulos.totalParcelas, cobrancaUrl: titulos.cobrancaUrl, cobrancaTipo: titulos.cobrancaTipo, cobrancaVencimento: titulos.cobrancaVencimento, cobrancaValor: titulos.cobrancaValor })
      .from(titulos)
      .where(and(eq(titulos.pessoaId, id), eq(titulos.tipo, 'receber')))
      .orderBy(desc(titulos.vencimento))
      .limit(1000);
  }

  @Get(':id')
  async obter(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const lider = alias(pessoas, 'lider');
    const [p] = await this.db
      .select({ pessoa: pessoas, nivel: niveis.nome, lider: lider.nome })
      .from(pessoas)
      .leftJoin(niveis, eq(niveis.id, pessoas.nivelId))
      .leftJoin(lider, eq(lider.id, pessoas.liderId))
      .where(eq(pessoas.id, id));
    if (!p) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, p.pessoa.tipo, 'ver');

    const [refs, ms, ts, [cred], rede] = await Promise.all([
      this.db.select().from(referencias).where(eq(referencias.pessoaId, id)),
      this.db
        .select({ id: maletas.id, numero: maletas.numero, status: maletas.status, dataRetirada: maletas.dataRetirada, dataLimite: maletas.dataLimite })
        .from(maletas)
        .where(eq(maletas.representanteId, id))
        .orderBy(desc(maletas.criadoEm))
        .limit(20),
      this.db.select().from(titulos).where(eq(titulos.pessoaId, id)).orderBy(desc(titulos.vencimento)).limit(30),
      this.db.select({ saldo: sql<number>`coalesce(sum(${creditos.valor}),0)::int` }).from(creditos).where(eq(creditos.pessoaId, id)),
      this.db.select({ id: pessoas.id, nome: pessoas.nome, status: pessoas.status }).from(pessoas).where(eq(pessoas.liderId, id)),
    ]);
    const docs = await this.db
      .select({ id: documentos.id, tipo: documentos.tipo, titulo: documentos.titulo, status: documentos.status, token: documentos.token, criadoEm: documentos.criadoEm, visualizadoEm: documentos.visualizadoEm, assinadoEm: documentos.assinadoEm, maletaId: documentos.maletaId })
      .from(documentos)
      .where(eq(documentos.pessoaId, id))
      .orderBy(desc(documentos.criadoEm));
    return { ...p.pessoa, nivel: p.nivel, lider: p.lider, referencias: refs, maletas: ms, titulos: ts, saldoCredito: cred.saldo, rede, documentos: docs };
  }

  @Post()
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const { referencias: refs, ...dados } = validar(pessoaSchema, body);
    this.exigir(u, dados.tipo, 'criar');
    if (dados.documento) dados.documento = soDigitos(dados.documento);
    if (dados.documento) {
      const [dup] = await this.db
        .select({ id: pessoas.id, nome: pessoas.nome })
        .from(pessoas)
        .where(and(eq(pessoas.documento, dados.documento), eq(pessoas.tipo, dados.tipo)));
      if (dup) throw new ForbiddenException({ mensagem: `Já existe um cadastro com esse documento: ${dup.nome}.`, id: dup.id });
    }
    return this.db.transaction(async (tx) => {
      const slug = dados.tipo === 'representante' ? await this.slugLivre(tx, dados.nome) : null;
      const [p] = await tx.insert(pessoas).values({ ...dados, slug }).returning();
      if (refs?.length) await tx.insert(referencias).values(refs.map((r) => ({ ...r, pessoaId: p.id })));
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'pessoa', entidadeId: p.id, dados: { tipo: p.tipo } }, tx);
      const contratoId = await this.contratoDoCadastro(tx, p, u.id);
      return { ...p, contratoId };
    });
  }

  /** Pastas e arquivos fora do sistema (Google Drive etc.) ligados ao cadastro. */
  @Post(':id/links')
  async salvarLinks(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [atual] = await this.db.select().from(pessoas).where(eq(pessoas.id, id));
    if (!atual) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, atual.tipo, 'editar');
    const d = validar(z.object({ links: z.array(z.object({ titulo: z.string().trim().min(1, 'Dê um nome ao link').max(120), url: z.string().trim().url('Link inválido').max(1000).refine((x) => /^https:\/\//i.test(x), 'Use um link https'), criadoEm: z.string().max(40).optional(), criadoPor: z.string().max(120).nullable().optional() })).max(50) }), body);
    const antes = new Set(atual.links.map((l) => l.url));
    const links = d.links.map((l) => (antes.has(l.url) ? l : { ...l, criadoEm: new Date().toISOString(), criadoPor: u.nome }));
    const [r] = await this.db.update(pessoas).set({ links, atualizadoEm: new Date() }).where(eq(pessoas.id, id)).returning({ links: pessoas.links });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'links', entidade: 'pessoa', entidadeId: id, dados: { links: links.map((l) => l.titulo) } });
    return r;
  }

  /** Extrato do crédito da revendedora (entradas e usos), mais recente primeiro. */
  @Get(':id/creditos')
  async extratoCredito(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.select({ tipo: pessoas.tipo }).from(pessoas).where(eq(pessoas.id, id));
    if (!p) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, p.tipo, 'ver');
    const itens = await this.db.select().from(creditos).where(eq(creditos.pessoaId, id)).orderBy(desc(creditos.criadoEm)).limit(200);
    return { saldo: itens.reduce((a, c) => a + c.valor, 0), itens };
  }

  /**
   * Crédito lançado à mão pela matriz (bonificação, acerto de diferença, devolução).
   * Fica no saldo da revendedora, aparece no app dela e é descontado sozinho no próximo acerto.
   * Valor negativo estorna crédito, sem deixar o saldo abaixo de zero.
   */
  @Post(':id/creditos')
  async lancarCredito(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [p] = await this.db.select({ tipo: pessoas.tipo, nome: pessoas.nome }).from(pessoas).where(eq(pessoas.id, id));
    if (!p) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, p.tipo, 'editar');
    const d = validar(z.object({ valor: z.number().int().refine((v) => v !== 0, 'Informe o valor'), motivo: z.string().trim().min(3, 'Escreva o motivo').max(300) }), body);
    return this.db.transaction(async (tx) => {
      const [{ saldo }] = await tx.select({ saldo: sql<number>`coalesce(sum(${creditos.valor}),0)::int` }).from(creditos).where(eq(creditos.pessoaId, id));
      if (saldo + d.valor < 0) throw new BadRequestException('O estorno é maior que o crédito disponível.');
      const [c] = await tx.insert(creditos).values({ pessoaId: id, valor: d.valor, descricao: d.valor > 0 ? `Crédito lançado pela matriz: ${d.motivo}` : `Estorno de crédito: ${d.motivo}`, origemTipo: 'manual', usuarioId: u.id }).returning();
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'credito_manual', entidade: 'pessoa', entidadeId: id, dados: { valor: d.valor, motivo: d.motivo } }, tx);
      return { ...c, saldo: saldo + d.valor };
    });
  }

  /** Um lançamento de crédito, com as peças (para o PDF do crédito de peças). */
  @Get('credito/:creditoId')
  async credito(@Usuario() u: UsuarioLogado, @Param('creditoId', ParseUUIDPipe) creditoId: string) {
    const [c] = await this.db.select({ c: creditos, pessoa: pessoas.nome, documento: pessoas.documento, tipo: pessoas.tipo }).from(creditos).innerJoin(pessoas, eq(pessoas.id, creditos.pessoaId)).where(eq(creditos.id, creditoId));
    if (!c) throw new NotFoundException('Crédito não encontrado.');
    this.exigir(u, c.tipo, 'ver');
    const [{ saldo }] = await this.db.select({ saldo: sql<number>`coalesce(sum(${creditos.valor}),0)::int` }).from(creditos).where(eq(creditos.pessoaId, c.c.pessoaId));
    return { ...c.c, pessoa: c.pessoa, documento: c.documento, saldo };
  }

  /** Base da sugestão do crédito de peças: a comissão da revendedora (o crédito é o que ela pagou: etiqueta − comissão). */
  @Get(':id/creditos/sugestao')
  async sugestaoCredito(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    const [p] = await this.db.select({ tipo: pessoas.tipo }).from(pessoas).where(eq(pessoas.id, id));
    if (!p) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, p.tipo, 'ver');
    if (p.tipo !== 'representante') return { comissaoPb: 0 };
    return { comissaoPb: (await this.config.regrasDaRepresentante(id)).comissaoAvistaPb };
  }

  /**
   * Crédito por peças devolvidas (o "crédito de produto" do Jueri): as peças voltam para o estoque escolhido
   * e a pessoa ganha crédito no valor combinado. O lançamento guarda as peças, para o PDF detalhado.
   */
  @Post(':id/creditos/pecas')
  async creditoPecas(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [p] = await this.db.select({ tipo: pessoas.tipo, nome: pessoas.nome }).from(pessoas).where(eq(pessoas.id, id));
    if (!p) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, p.tipo, 'editar');
    const d = validar(z.object({
      itens: z.array(z.object({ codigo: z.string().trim().min(1).max(40), quantidade: z.number().int().min(1).max(999).default(1) })).min(1, 'Bipe as peças devolvidas').max(300),
      localId: z.string().uuid('Escolha para qual estoque as peças voltam'),
      valor: z.number().int().positive('Informe o valor do crédito'),
      motivo: z.string().trim().min(3, 'Escreva o motivo').max(300),
    }), body);
    return this.db.transaction(async (tx) => {
      const [local] = await tx.select({ id: locaisEstoque.id }).from(locaisEstoque).where(eq(locaisEstoque.id, d.localId));
      if (!local) throw new BadRequestException('Estoque não encontrado.');
      const lista: { produtoId: string; descricao: string; referencia: string | null; codigoBarras: string | null; quantidade: number; preco: number }[] = [];
      for (const i of d.itens) {
        const [pr] = await tx.select().from(produtos).where(or(eq(produtos.codigoBarras, i.codigo), eq(produtos.referencia, i.codigo))).limit(1);
        if (!pr) throw new NotFoundException(`Código ${i.codigo} não cadastrado.`);
        const ja = lista.find((x) => x.produtoId === pr.id);
        if (ja) ja.quantidade += i.quantidade;
        else lista.push({ produtoId: pr.id, descricao: pr.descricao, referencia: pr.referencia, codigoBarras: pr.codigoBarras, quantidade: i.quantidade, preco: pr.preco });
      }
      const [c] = await tx.insert(creditos).values({ pessoaId: id, valor: d.valor, descricao: `Crédito de peças devolvidas (${lista.reduce((a, x) => a + x.quantidade, 0)} peça(s)): ${d.motivo}`, origemTipo: 'pecas', itens: lista, usuarioId: u.id }).returning();
      for (const x of lista) await this.estoque.mover(tx, { produtoId: x.produtoId, destinoId: d.localId, quantidade: x.quantidade, tipo: 'entrada', motivo: `Devolução de peças com crédito para ${p.nome}`, referenciaTipo: 'credito', referenciaId: c.id, usuarioId: u.id });
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'credito_pecas', entidade: 'pessoa', entidadeId: id, dados: { valor: d.valor, itens: d.itens, localId: d.localId } }, tx);
      const [{ saldo }] = await tx.select({ saldo: sql<number>`coalesce(sum(${creditos.valor}),0)::int` }).from(creditos).where(eq(creditos.pessoaId, id));
      return { ...c, saldo };
    });
  }

  /** A matriz confirma no cadastro em que pé está a conta Asaas aberta pelo app (o Asaas aprova depois de analisar os documentos). */
  @Post(':id/asaas-status')
  async asaasStatus(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [atual] = await this.db.select().from(pessoas).where(eq(pessoas.id, id));
    if (!atual) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, atual.tipo, 'editar');
    if (!atual.asaasContaStatus) throw new BadRequestException('Esta pessoa não abriu a conta Asaas pelo app.');
    const d = validar(z.object({ status: z.enum(['criada', 'documentos_enviados', 'aprovada']) }), body);
    await this.db.update(pessoas).set({ asaasContaStatus: d.status, atualizadoEm: new Date() }).where(eq(pessoas.id, id));
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'asaas_status', entidade: 'pessoa', entidadeId: id, dados: { de: atual.asaasContaStatus, para: d.status } });
    return { ok: true, status: d.status };
  }

  @Patch(':id')
  async atualizar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [atual] = await this.db.select().from(pessoas).where(eq(pessoas.id, id));
    if (!atual) throw new NotFoundException('Cadastro não encontrado.');
    this.exigir(u, atual.tipo, 'editar');
    const { referencias: refs, ...dados } = validar(pessoaSchema, { ...atual, ...(body as object), tipo: atual.tipo });
    if (dados.documento) dados.documento = soDigitos(dados.documento);
    if (dados.liderId === id) throw new ForbiddenException('A representante não pode ser líder dela mesma.');
    // Evita ciclo na rede (A líder de B e B líder de A).
    for (let l = dados.liderId ?? null, passos = 0; l && passos < 50; passos++) {
      if (l === id) throw new ForbiddenException('Essa liderança criaria um ciclo na rede.');
      const [x] = await this.db.select({ liderId: pessoas.liderId }).from(pessoas).where(eq(pessoas.id, l));
      l = x?.liderId ?? null;
    }
    if (dados.documento && dados.documento !== atual.documento) {
      const [dup] = await this.db.select({ id: pessoas.id, nome: pessoas.nome }).from(pessoas).where(and(eq(pessoas.documento, dados.documento), eq(pessoas.tipo, atual.tipo), sql`${pessoas.id} <> ${id}`));
      if (dup) throw new ForbiddenException({ mensagem: `Já existe um cadastro com esse documento: ${dup.nome}.`, id: dup.id });
    }
    return this.db.transaction(async (tx) => {
      const slug = atual.tipo === 'representante' && !atual.slug ? await this.slugLivre(tx, dados.nome) : atual.slug;
      const [p] = await tx.update(pessoas).set({ ...dados, slug, atualizadoEm: new Date() }).where(eq(pessoas.id, id)).returning();
      if (refs) {
        await tx.delete(referencias).where(eq(referencias.pessoaId, id));
        if (refs.length) await tx.insert(referencias).values(refs.map((r) => ({ ...r, pessoaId: id })));
      }
      const mudou = Object.keys(dados).filter((k) => JSON.stringify((atual as Record<string, unknown>)[k]) !== JSON.stringify((dados as Record<string, unknown>)[k]));
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'pessoa', entidadeId: id, dados: { campos: mudou } }, tx);
      const contratoId = atual.status !== 'ativo' ? await this.contratoDoCadastro(tx, p, u.id) : null;
      return { ...p, contratoId };
    });
  }

  /** Endereço do catálogo: nome da representante; se já existir, acrescenta um número. */
  private async slugLivre(tx: Pick<Db, 'select'>, nome: string) {
    const base = gerarSlug(nome) || 'representante';
    const usados = await tx.select({ slug: pessoas.slug }).from(pessoas).where(ilike(pessoas.slug, `${base}%`));
    const set = new Set(usados.map((u) => u.slug));
    if (!set.has(base)) return base;
    for (let i = 2; ; i++) if (!set.has(`${base}-${i}`)) return `${base}-${i}`;
  }
}
