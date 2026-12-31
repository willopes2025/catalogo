import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { empresas, notasFiscais, pessoas, produtos, regrasFiscais } from '../db/schema';
import { FiscalService } from './fiscal.service';
import { FiscalLoteService } from './fiscal-lote.service';

const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida');
const filtroLote = z.object({ de: data, ate: data, localId: z.string().uuid().optional().or(z.literal('').transform(() => undefined)) });

@Controller('fiscal')
export class FiscalController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: FiscalService, private readonly lote: FiscalLoteService, private readonly auditoria: AuditoriaService) {}

  @Get('notas')
  @Permissao('fiscal', 'ver')
  async notas(@Query('status') status?: string, @Query('origemId') origemId?: string) {
    const f: SQL[] = [];
    if (status) f.push(eq(notasFiscais.status, status as 'autorizada'));
    if (origemId) f.push(eq(notasFiscais.origemId, origemId));
    return this.db
      .select({ id: notasFiscais.id, modelo: notasFiscais.modelo, operacao: notasFiscais.operacao, status: notasFiscais.status, numero: notasFiscais.numero, serie: notasFiscais.serie, chave: notasFiscais.chave, valor: notasFiscais.valor, mensagem: notasFiscais.mensagem, urlDanfe: notasFiscais.urlDanfe, urlXml: notasFiscais.urlXml, origemTipo: notasFiscais.origemTipo, origemId: notasFiscais.origemId, destinatario: pessoas.nome, criadoEm: notasFiscais.criadoEm })
      .from(notasFiscais)
      .leftJoin(pessoas, eq(pessoas.id, notasFiscais.destinatarioId))
      .where(f.length ? and(...f) : undefined)
      .orderBy(desc(notasFiscais.criadoEm))
      .limit(300);
  }

  @Get('situacao')
  situacao() {
    return { configurado: this.svc.configurado, ambiente: this.svc.ambiente };
  }

  /** O que ainda trava a emissão: peças ativas sem NCM e empresas sem CNPJ. */
  @Get('pendencias')
  @Permissao('fiscal', 'ver')
  async pendencias() {
    const [p] = await this.db.select({ n: sql<number>`count(*)::int` }).from(produtos).where(and(eq(produtos.ativo, true), sql`coalesce(trim(${produtos.ncm}), '') = ''`));
    const exemplos = await this.db.select({ referencia: produtos.referencia, descricao: produtos.descricao }).from(produtos).where(and(eq(produtos.ativo, true), sql`coalesce(trim(${produtos.ncm}), '') = ''`)).limit(5);
    const ncms = await this.db.select({ ncm: produtos.ncm, n: sql<number>`count(*)::int` }).from(produtos).where(and(eq(produtos.ativo, true), sql`coalesce(trim(${produtos.ncm}), '') <> ''`)).groupBy(produtos.ncm).orderBy(sql`2 desc`).limit(5);
    const semCnpj = await this.db.select({ nome: empresas.nome }).from(empresas).where(sql`coalesce(${empresas.cnpj}, '') = ''`);
    return { produtosSemNcm: p.n, exemplos, ncmsMaisUsados: ncms, empresasSemCnpj: semCnpj.map((e) => e.nome) };
  }

  /** Preenche o NCM das peças ativas que estão sem (não muda quem já tem). */
  @Post('ncm-em-lote')
  @Permissao('configuracoes', 'editar')
  async ncmEmLote(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const { ncm } = validar(z.object({ ncm: z.string().transform((v) => v.replace(/\D/g, '')).pipe(z.string().length(8, 'O NCM tem 8 números')) }), body);
    const r = await this.db.update(produtos).set({ ncm }).where(and(eq(produtos.ativo, true), sql`coalesce(trim(${produtos.ncm}), '') = ''`)).returning({ id: produtos.id });
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'ncm_em_lote', entidade: 'produto', dados: { ncm, produtos: r.length } });
    return { atualizados: r.length };
  }

  @Get('regras')
  @Permissao('fiscal', 'ver')
  regras() {
    return this.svc.regras();
  }

  @Put('regras/:operacao')
  @Permissao('configuracoes', 'editar')
  async salvarRegra(@Usuario() u: UsuarioLogado, @Param('operacao') operacao: string, @Body() body: unknown) {
    const d = validar(
      z.object({
        natureza: z.string().min(3).max(60),
        cfopDentro: z.string().regex(/^\d{4}$/, 'CFOP com 4 números'),
        cfopFora: z.string().regex(/^\d{4}$/, 'CFOP com 4 números'),
        csosn: z.string().regex(/^\d{3}$/, 'CSOSN com 3 números'),
        base: z.enum(['venda', 'custo']).default('venda'),
        observacao: z.string().max(300).nullable().optional(),
      }),
      body,
    );
    const [r] = await this.db.insert(regrasFiscais).values({ operacao, ...d }).onConflictDoUpdate({ target: regrasFiscais.operacao, set: { ...d, atualizadoEm: new Date() } }).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'regra_fiscal', entidadeId: operacao, dados: d });
    return r;
  }

  @Get('lote/previa')
  @Permissao('fiscal', 'ver')
  previaLote(@Query() q: Record<string, string>) {
    return this.lote.previa(validar(filtroLote, q));
  }

  @Get('lote')
  @Permissao('fiscal', 'ver')
  situacaoLote() {
    return this.lote.situacao();
  }

  /** NFC-e em lote (consumidor não identificado quando a venda não tem CPF). A primeira nota é o teste. */
  @Post('lote')
  @Permissao('fiscal', 'criar')
  emitirLote(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(filtroLote.extend({ quantidade: z.number().int().positive(), soTeste: z.boolean(), orientacaoContador: z.literal(true, 'Confirme a orientação da contabilidade') }), body);
    return this.lote.iniciar({ de: d.de, ate: d.ate, localId: d.localId, quantidade: d.quantidade, soTeste: d.soTeste }, u.id);
  }

  @Post('lote/parar')
  @Permissao('fiscal', 'criar')
  pararLote() {
    return this.lote.parar();
  }

  @Post('nfce/venda/:id')
  @Permissao('fiscal', 'criar')
  nfce(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.emitirNfce(id, u.id);
  }

  @Get('nfe/venda/:id/destinatario')
  @Permissao('fiscal', 'ver')
  destinatario(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.destinatarioDaVenda(id);
  }

  /** NF-e da venda. Com `destinatario`, grava antes CPF/CNPJ e endereço de quem recebe (venda sem cliente ou cadastro incompleto). */
  @Post('nfe/venda/:id')
  @Permissao('fiscal', 'criar')
  nfeVenda(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const t = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max);
    const d = validar(
      z.object({
        destinatario: z
          .object({
            nome: t(2, 120, 'Informe o nome ou a razão social'),
            documento: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 11 || v.length === 14, 'CPF (11 números) ou CNPJ (14)'),
            inscricaoEstadual: z.string().trim().max(20).nullable().optional(),
            email: z.string().trim().email('E-mail inválido').nullable().optional().or(z.literal('')),
            cep: z.string().transform((v) => v.replace(/\D/g, '')).refine((v) => v.length === 8, 'CEP com 8 números'),
            logradouro: t(2, 120, 'Informe a rua'),
            numero: z.string().trim().max(20).nullable().optional(),
            complemento: z.string().trim().max(60).nullable().optional(),
            bairro: t(2, 80, 'Informe o bairro'),
            cidade: t(2, 80, 'Informe a cidade'),
            uf: z.string().trim().length(2, 'UF com 2 letras'),
          })
          .optional(),
      }),
      body ?? {},
    );
    return this.svc.emitirNfeVenda(id, u.id, d.destinatario);
  }

  @Post('nfe/maleta/:id')
  @Permissao('fiscal', 'criar')
  remessa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.emitirRemessaMaleta(id, u.id);
  }

  @Post('nfe/acerto/:id')
  @Permissao('fiscal', 'criar')
  acerto(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { operacao } = validar(z.object({ operacao: z.enum(['retorno_consignacao', 'venda_consignacao']) }), body);
    return this.svc.emitirAcerto(id, operacao, u.id);
  }

  @Post('notas/:id/consultar')
  @Permissao('fiscal', 'ver')
  consultar(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.consultar(id);
  }

  @Post('notas/:id/reenviar')
  @Permissao('fiscal', 'criar')
  reenviar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.reenviar(id, u.id);
  }

  @Post('notas/:id/cancelar')
  @Permissao('fiscal', 'excluir')
  cancelar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { justificativa } = validar(z.object({ justificativa: z.string().min(15, 'A SEFAZ exige justificativa com pelo menos 15 caracteres').max(255) }), body);
    return this.svc.cancelar(id, justificativa, u.id);
  }
}
