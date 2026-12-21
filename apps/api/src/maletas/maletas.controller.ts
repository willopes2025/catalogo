import { urlPublica } from '../comum/url';
import { EnvioDocumentoService } from '../documentos/envio-documento.service';
import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { and, asc, desc, eq, gte, inArray, lte, lt, sql, type SQL, or } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Publico, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { dataISO, validar } from '../comum/validacao';
import { acertos, categorias, contas, empresas, maletaItens, maletas, notasFiscais, pessoas, pontos, produtos, titulos, usuarios } from '../db/schema';
import { alias } from 'drizzle-orm/pg-core';
import { ETAPAS_MALETA, MaletasService, hoje, type DadosAcerto } from './maletas.service';
import { BoletoPrebaixaService } from './boleto-prebaixa.service';
import { AvisarMaletaService } from './avisar-maleta.service';
import { AsaasService } from '../integracoes/asaas.service';
import { AuditoriaService } from '../comum/auditoria.service';
import { ComprovanteService } from '../financeiro/comprovante.service';
import { Limitador } from '../comum/limitador';
import { HabilitacaoService } from '../crm/habilitacao.service';
import { situacaoPagamento } from '../financeiro/situacao-pagamento';
const reaisTexto = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const acessosLink = new Limitador(120, 10 * 60_000, 'Muitos acessos a este link.');
import { somarDias } from '@aritana/regras';
import { buscaNome } from '../comum/busca-nome';

const itensSchema = z.array(z.object({ codigoBarras: z.string().trim().min(1), quantidade: z.number().int().positive().default(1) })).min(1, 'Inclua ao menos uma peça');

const criarSchema = z.object({
  representanteId: z.string().uuid('Escolha a representante'),
  origemId: z.string().uuid('Escolha o local de onde as peças saem'),
  dataRetirada: dataISO.optional(),
  entrega: z.enum(['retirada', 'envio']).default('retirada'),
  observacao: z.string().max(1000).optional().nullable(),
  observacaoInterna: z.string().max(1000).optional().nullable(),
  itens: itensSchema,
  liberarExcecao: z.boolean().optional(),
});

const qtd = z.number().int().min(0);
const acertoSchema = z.object({
  forma: z.enum(['avista', 'prazo']),
  modalidade: z.enum(['presencial', 'video', 'envio']).default('presencial'),
  parcial: z.boolean().default(false),
  dataAcerto: dataISO.optional(),
  itens: z.array(z.object({ produtoId: z.string().uuid(), vendida: qtd, devolvida: qtd, perdida: qtd })),
  parcelas: z.number().int().min(1).default(1),
  primeiroVencimento: dataISO.optional(),
  formaPagamento: z.enum(['pix', 'boleto', 'cartao', 'dinheiro']).default('pix'),
  pagoAgora: z.boolean().default(false),
  usarCredito: z.boolean().default(true),
  dispensarAtraso: z.boolean().default(false),
  comissaoPb: z.number().int().min(0).max(10000).nullable().optional(),
  frete: z.number().int().min(0).max(10_000_000).default(0),
  /** Mais de uma forma de pagamento no mesmo acerto (ex.: parte no Pix agora, parte no boleto em 2x). Somadas, pagam o total. */
  pagamentos: z
    .array(z.object({ formaPagamento: z.enum(['pix', 'boleto', 'cartao', 'dinheiro']), valor: z.number().int().positive(), parcelas: z.number().int().min(1).default(1), primeiroVencimento: dataISO.optional(), pagoAgora: z.boolean().default(false) }))
    .max(6)
    .optional(),
});

const prebaixaSchema = z.object({ itens: z.array(z.object({ produtoId: z.string().uuid(), vendida: qtd, devolvida: qtd })) });

@Controller('maletas')
export class MaletasController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: MaletasService, private readonly auditoria: AuditoriaService, private readonly asaas: AsaasService, private readonly avisar: AvisarMaletaService, private readonly prebaixaBoleto: BoletoPrebaixaService, private readonly comprovante: ComprovanteService, private readonly habilitacao: HabilitacaoService, private readonly envioDoc: EnvioDocumentoService) {}

  @Get()
  @Permissao('maletas', 'ver')
  async listar(@Query('aba') aba = 'abertas', @Query('busca') busca?: string, @Query('representanteId') representanteId?: string, @Query('de') de?: string, @Query('ate') ate?: string, @Query('campoData') campoData?: string, @Query('todos') todos?: string) {
    const h = hoje();
    const f: SQL[] = [];
    // Período: pela data de retirada (padrão), pelo prazo do acerto ou pelo dia em que foi baixado.
    const dia = /^\d{4}-\d{2}-\d{2}$/;
    const col = campoData === 'acerto' ? sql`${maletas.dataLimite}` : campoData === 'baixa' ? sql`(${maletas.acertadaEm} at time zone 'America/Sao_Paulo')::date` : sql`${maletas.dataRetirada}`;
    if (de && dia.test(de)) f.push(sql`${col} >= ${de}::date`);
    if (ate && dia.test(ate)) f.push(sql`${col} <= ${ate}::date`);
    const comPeriodo = !!((de && dia.test(de)) || (ate && dia.test(ate)));
    if (aba === 'abertas') f.push(eq(maletas.status, 'aberta'));
    if (aba === 'vencendo') f.push(eq(maletas.status, 'aberta'), gte(maletas.dataLimite, h), lte(maletas.dataLimite, somarDias(h, 7)));
    if (aba === 'atrasadas') f.push(eq(maletas.status, 'aberta'), lt(maletas.dataLimite, h));
    if (aba === 'acertadas') f.push(eq(maletas.status, 'acertada'));
    if (aba === 'canceladas') f.push(eq(maletas.status, 'cancelada'));
    if (representanteId) f.push(eq(maletas.representanteId, representanteId));
    if (busca?.trim()) {
      const n = Number(busca);
      // Pelo número daqui ou pelo número que o pedido tinha no Jueri (alguns vieram com outro número).
      f.push(or(buscaNome([pessoas.nome], busca), ...(Number.isInteger(n) && n > 0 ? [eq(maletas.numero, n), sql`${maletas.observacaoInterna} ~ ${`Pedido nº ${n} no Jueri`}`] : []))!);
    }
    return this.db
      .select({
        id: maletas.id,
        numero: maletas.numero,
        // Número do pedido no Jueri, só quando é diferente do daqui.
        numeroJueri: sql<number | null>`nullif((substring(${maletas.observacaoInterna} from 'Pedido nº ([0-9]{1,9}) no Jueri'))::int, ${maletas.numero})`,
        representante: pessoas.nome,
        representanteId: pessoas.id,
        cidade: pessoas.cidade,
        uf: pessoas.uf,
        telefone: pessoas.telefone1,
        documento: pessoas.documento,
        status: maletas.status,
        dataRetirada: maletas.dataRetirada,
        dataLimite: maletas.dataLimite,
        entrega: maletas.entrega,
        conferida: maletas.conferida,
        etapa: maletas.etapa,
        prebaixa: sql<boolean>`${maletas.prebaixaEm} is not null`,
        pecas: sql<number>`coalesce(sum(${maletaItens.enviada} - ${maletaItens.vendida} - ${maletaItens.devolvida} - ${maletaItens.perdida}),0)::int`,
        valor: sql<number>`coalesce(sum(${maletaItens.preco} * (${maletaItens.enviada} - ${maletaItens.vendida} - ${maletaItens.devolvida} - ${maletaItens.perdida})),0)::int`,
        valorEnviado: sql<number>`coalesce(sum(${maletaItens.preco} * ${maletaItens.enviada}),0)::int`,
        // Vendido: o que os acertos registraram (inclui o histórico do Jueri, que não tem a quantidade por peça); sem acerto, pelas peças.
        valorVendido: sql<number>`coalesce((select sum(coalesce((a.resultado->>'totalVendido')::int, 0)) from acertos a where a.maleta_id = ${maletas.id}), sum(${maletaItens.preco} * ${maletaItens.vendida}), 0)::int`,
        diasAtraso: sql<number>`case when ${maletas.status} = 'aberta' then greatest(${h}::date - ${maletas.dataLimite}, 0) else 0 end`,
        acertadaEm: maletas.acertadaEm,
        prebaixaPagaEm: maletas.prebaixaPagaEm,
        prebaixaBoleto: sql<boolean>`${maletas.prebaixaCobrancaId} is not null`,
      })
      .from(maletas)
      .innerJoin(pessoas, eq(pessoas.id, maletas.representanteId))
      .leftJoin(maletaItens, eq(maletaItens.maletaId, maletas.id))
      .where(f.length ? and(...f) : undefined)
      .groupBy(maletas.id, pessoas.id)
      .orderBy(aba === 'acertadas' || aba === 'canceladas' ? desc(maletas.numero) : maletas.dataLimite)
      .limit(todos === '1' ? 50000 : comPeriodo || aba === 'abertas' || aba === 'atrasadas' || aba === 'vencendo' ? 3000 : 300); // todos=1: exportação; abertos vêm todos (contagem por etapa)
  }

  @Get('situacao/:representanteId')
  @Permissao('maletas', 'ver')
  situacao(@Param('representanteId', ParseUUIDPipe) id: string) {
    return this.svc.situacao(id);
  }

  /** Pedidos de autorização das maletas (para a gerência). */
  @Get('solicitacoes')
  @Permissao('maletas', 'ver')
  solicitacoes(@Query('status') status?: string, @Query('maletaId') maletaId?: string) {
    const st = ['pendente', 'aprovada', 'recusada', 'cancelada', 'todas'].includes(status ?? '') ? status! : 'pendente';
    return this.svc.solicitacoes(st, maletaId && /^[0-9a-f-]{36}$/i.test(maletaId) ? maletaId : undefined);
  }

  @Post('solicitacoes/:sid/decidir')
  @Permissao('maletas', 'excluir')
  decidirSolicitacao(@Usuario() u: UsuarioLogado, @Param('sid', ParseUUIDPipe) sid: string, @Body() body: unknown) {
    const d = validar(z.object({ aprovar: z.boolean(), observacao: z.string().trim().max(300).nullable().optional() }), body);
    return this.svc.decidirSolicitacao(sid, d.aprovar, d.observacao ?? null, u.id);
  }

  @Get(':id')
  @Permissao('maletas', 'ver')
  obter(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.obter(id);
  }

  @Post()
  @Permissao('maletas', 'criar')
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(criarSchema, body);
    // Pagamento vencido e não pago trava a montagem; só sai com a autorização da diretoria/gerência.
    const lib = validar(z.object({ liberarPendencia: z.object({ email: z.string().trim().max(200).optional(), senha: z.string().max(200).optional(), motivo: z.string().trim().min(3, 'Diga o motivo da liberação').max(300) }).optional() }), body).liberarPendencia;
    const sp = (await situacaoPagamento(this.db, [d.representanteId])).get(d.representanteId);
    if (sp?.situacao === 'pendente') {
      if (!lib) throw new BadRequestException({ codigo: 'pagamento_pendente', mensagem: `Pagamento pendente: ${reaisTexto(sp.vencido)} vencido${sp.vencidoDesde ? ` desde ${sp.vencidoDesde.split('-').reverse().join('/')}` : ''}. A montagem só sai com a autorização da diretoria ou da gerência.` });
      const quem = await this.habilitacao.autorizador(u, lib.email ? { email: lib.email, senha: lib.senha ?? '' } : undefined);
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'liberar_pagamento_pendente', entidade: 'pessoa', entidadeId: d.representanteId, dados: { autorizadoPor: quem.nome, motivo: lib.motivo, vencido: sp.vencido } });
    }
    return this.svc.criar(d, u.id, temPermissao(u.permissoes, 'configuracoes', 'editar'));
  }

  @Post(':id/incluir')
  @Permissao('maletas', 'editar')
  incluir(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ itens: itensSchema, liberarExcecao: z.boolean().optional(), semEstoque: z.boolean().optional() }), body);
    return this.svc.incluirItens(id, d.itens, u.id, temPermissao(u.permissoes, 'configuracoes', 'editar'), d.liberarExcecao, d.semEstoque === true);
  }

  @Post(':id/retirar')
  @Permissao('maletas', 'editar')
  retirar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.retirarItens(id, validar(z.object({ itens: itensSchema }), body).itens, u.id);
  }

  @Post(':id/prebaixa')
  @Permissao('maletas', 'editar')
  prebaixa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.prebaixa(id, validar(prebaixaSchema, body).itens, u.id);
  }

  /** Conferência peça por peça, na saída ou na volta (opcional). Fica no nome de quem está logado. */
  @Post(':id/conferencia')
  @Permissao('maletas', 'editar')
  async conferir(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(
      z.object({
        tipo: z.enum(['saida', 'volta']),
        itens: z.array(z.object({ produtoId: z.string().uuid(), conferido: z.number().int().min(0).max(10_000) })).max(5000),
        sobras: z.array(z.object({ codigo: z.string().max(60), quantidade: z.number().int().min(1).max(10_000) })).max(500).default([]),
        observacao: z.string().max(1000).nullable().optional(),
        tratamento: z.enum(['nada', 'retirar', 'cobrar', 'investigar']).default('nada'),
      }),
      body,
    );
    const r = await this.svc.conferir(id, d, u.id);
    // Conferiu a saída: espera a retirada. Conferiu a volta: está em conferência.
    await this.svc.mudarEtapa(id, d.tipo === 'saida' ? 'aguardando_retirada' : 'em_conferencia', u.id, true);
    return r;
  }

  /** Onde a maleta está (criada, aguardando retirada, em trânsito, entregue, voltando, em conferência). */
  @Post(':id/etapa')
  @Permissao('maletas', 'editar')
  etapa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { etapa } = validar(z.object({ etapa: z.enum(ETAPAS_MALETA) }), body);
    return this.svc.mudarEtapa(id, etapa, u.id);
  }

  @Post(':id/simular-acerto')
  @Permissao('maletas', 'ver')
  simular(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.simular(id, validar(acertoSchema, body) as DadosAcerto);
  }

  @Post(':id/acerto')
  @Permissao('maletas', 'editar')
  async acertar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(acertoSchema, body) as DadosAcerto;
    const r = await this.svc.acertar(id, d, u.id);
    // O boleto de garantia deixa de valer no acerto (no parcial, o valor da maleta mudou).
    await this.asaas.cancelarGarantiaMaleta(id).catch(() => undefined);
    await this.asaas.cancelarPrebaixaMaleta(id).catch(() => undefined);
    // Acerto a pagar no boleto: já emite o boleto de cada parcela pela diferença (se o Asaas estiver ligado).
    const boletos: { tituloId: string; url?: string | null; erro?: string }[] = [];
    const temBoleto = d.pagamentos?.length ? d.pagamentos.some((p) => p.formaPagamento === 'boleto' && !p.pagoAgora) : d.formaPagamento === 'boleto' && !d.pagoAgora;
    if (temBoleto && this.asaas.configurado) {
      const abertos = await this.db.select({ id: titulos.id }).from(titulos).where(and(eq(titulos.origemTipo, 'acerto'), eq(titulos.origemId, r.acerto.id), eq(titulos.status, 'aberto'), eq(titulos.formaPagamento, 'boleto'))).orderBy(asc(titulos.vencimento));
      for (const t of abertos)
        try {
          const b = await this.asaas.cobrar(t.id, 'BOLETO', u.id);
          boletos.push({ tituloId: t.id, url: b.url });
        } catch (e) {
          boletos.push({ tituloId: t.id, erro: (e as Error).message });
        }
    }
    return { ...r, boletos };
  }

  @Get(':id/consignataria/previa')
  @Permissao('maletas', 'editar')
  previaTroca(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Query('representanteId', ParseUUIDPipe) representanteId: string) {
    return this.svc.previaTroca(id, representanteId).then((r) => ({ ...r, podeLiberar: temPermissao(u.permissoes, 'configuracoes', 'editar') }));
  }

  /** Passa a maleta para outra consignatária (crédito conferido; promissória nova). */
  @Post(':id/consignataria')
  @Permissao('maletas', 'editar')
  trocarConsignataria(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ representanteId: z.string().uuid('Escolha a consignatária'), motivo: z.string().trim().min(3, 'Informe o motivo').max(300), liberarExcecao: z.boolean().optional() }), body);
    return this.svc.trocarConsignataria(id, d, u.id, temPermissao(u.permissoes, 'configuracoes', 'editar'));
  }

  /** Muda a data do acerto: a gerência (Maletas › excluir) muda direto; os outros pedem autorização. */
  @Post(':id/data-acerto')
  @Permissao('maletas', 'editar')
  mudarDataAcerto(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ dataLimite: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida'), motivo: z.string().trim().min(3, 'Informe o motivo').max(300) }), body);
    return this.svc.mudarDataAcerto(id, d, u.id, temPermissao(u.permissoes, 'maletas', 'excluir'));
  }

  /** Corrige a data em que um acerto foi feito (registro e relatórios). Só a gerência; não recalcula multa, juros nem parcelas. */
  @Post(':id/acertos/:acertoId/data')
  @Permissao('maletas', 'excluir')
  corrigirDataDoAcerto(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Param('acertoId', ParseUUIDPipe) acertoId: string, @Body() body: unknown) {
    const d = validar(z.object({ data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida'), motivo: z.string().trim().min(3, 'Informe o motivo').max(300) }), body);
    return this.svc.corrigirDataDoAcerto(id, acertoId, d, u.id);
  }

  /** Prévia da mensagem do fim (montagem, alterações, acerto) e para onde dá para mandar. */
  @Get(':id/aviso')
  @Permissao('maletas', 'ver')
  async previaAviso(@Param('id', ParseUUIDPipe) id: string, @Query('momento') momento: string) {
    const mo = validar(z.enum(['montagem', 'alteracao', 'acerto', 'envio']), momento);
    const m = await this.avisar.montar(id, mo);
    return { assunto: m.assunto, texto: m.texto, email: m.email, telefone: m.telefone };
  }

  /** Manda pelo WhatsApp do sistema, numa mensagem só, o link do pedido, o catálogo e os documentos pendentes escolhidos. */
  @Post(':id/enviar-whatsapp')
  @Permissao('maletas', 'editar')
  async enviarWhatsapp(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ pedido: z.boolean().default(true), catalogo: z.boolean().default(false), documentos: z.array(z.string().uuid()).max(10).default([]) }), body);
    const m = await this.svc.obter(id);
    const base = urlPublica();
    const docs = m.documentos.filter((x) => d.documentos.includes(x.id) && x.status === 'pendente').map((x) => ({ id: x.id, tipo: x.tipo as string, titulo: x.tipo as string, token: x.token }));
    const r = await this.envioDoc.enviarPacote({ pessoaId: m.representanteId, telefone: m.telefone, nome: m.representante, pedido: d.pedido && m.status === 'aberta' ? { numero: m.numero, link: `${base}/pedido/${m.linkToken}` } : null, catalogo: d.catalogo && m.catalogoSlug ? `${base}/catalogo/${m.catalogoSlug}` : null, documentos: docs }, u.id);
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'enviar_whatsapp_maleta', entidade: 'maleta', entidadeId: id, dados: { pedido: d.pedido, catalogo: d.catalogo, documentos: docs.map((x) => x.tipo) } });
    return r;
  }

  /** "Enviar e-mail?": manda a mensagem do fim por e-mail e/ou WhatsApp, uma vez, quando a equipe confirma. */
  @Post(':id/avisar')
  @Permissao('maletas', 'editar')
  enviarAviso(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ momento: z.enum(['montagem', 'alteracao', 'acerto', 'envio']), email: z.boolean(), whatsapp: z.boolean() }), body);
    return this.avisar.enviar(id, d, u.id);
  }

  /** Boleto de garantia no lugar da promissória: valor atual da maleta, vence no acerto. */
  /** Boleto da pré-baixa: quanto ela deve pelas vendas lançadas (prévia). */
  @Get(':id/boleto-prebaixa')
  @Permissao('maletas', 'ver')
  previaPrebaixa(@Param('id', ParseUUIDPipe) id: string) {
    return this.prebaixaBoleto.calcular(id);
  }

  /** Emite o boleto da pré-baixa e manda no WhatsApp dela agora (sem esperar a rotina). */
  @Post(':id/boleto-prebaixa')
  @Permissao('maletas', 'editar')
  boletoPrebaixa(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.prebaixaBoleto.disparar(id, u.id);
  }

  @Post(':id/boleto-garantia')
  @Permissao('maletas', 'editar')
  boletoGarantia(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string) {
    return this.asaas.boletoGarantiaMaleta(id, u.id);
  }

  /** Contas para receber o acerto (onde o dinheiro entrou). */
  @Get('recebimento/contas')
  @Permissao('maletas', 'editar')
  contasRecebimento() {
    return this.db.select({ id: contas.id, nome: contas.nome, tipo: contas.tipo }).from(contas).where(eq(contas.ativo, true)).orderBy(asc(contas.nome));
  }

  /** Dá baixa numa parcela do acerto pela própria maleta. */
  @Post(':id/receber')
  @Permissao('maletas', 'editar')
  async receber(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ tituloId: z.string().uuid(), formaPagamento: z.enum(['pix', 'dinheiro', 'debito', 'credito', 'deposito', 'boleto']), contaId: z.string().uuid().nullable().optional(), valorRecebido: z.number().int().positive().nullable().optional() }), body);
    const r = await this.svc.receberParcela(id, d, u.id);
    if (r.cobrancaAnterior) await this.asaas.informarPagamentoManual(r.cobrancaAnterior, r.pagoEm, r.valor);
    return { ok: true };
  }

  /**
   * Termo de entrega de mercadoria - detalhado (como o "Pedido detalhado" do Jueri): empresa, consignatária,
   * peças vendidas com foto, resumo por categoria, totais do acerto, pontos e forma de pagamento.
   */
  @Get(':id/termo')
  @Permissao('maletas', 'ver')
  async termo(@Param('id', ParseUUIDPipe) id: string) {
    const lider = alias(pessoas, 'lider');
    const criador = alias(usuarios, 'criador');
    const [m] = await this.db
      .select({ m: maletas, p: pessoas, lider: lider.nome, e: empresas, criadoPor: criador.nome })
      .from(maletas)
      .innerJoin(pessoas, eq(pessoas.id, maletas.representanteId))
      .innerJoin(empresas, eq(empresas.id, maletas.empresaId))
      .leftJoin(lider, eq(lider.id, pessoas.liderId))
      .leftJoin(criador, eq(criador.id, maletas.usuarioId))
      .where(eq(maletas.id, id));
    if (!m) throw new NotFoundException('Maleta não encontrada.');
    const pai = alias(categorias, 'pai');
    const itens = await this.db
      .select({
        codigoBarras: produtos.codigoBarras,
        referencia: produtos.referencia,
        descricao: produtos.descricao,
        foto: sql<string | null>`${produtos.fotos}->>0`,
        preco: maletaItens.preco,
        enviada: maletaItens.enviada,
        vendida: maletaItens.vendida,
        perdida: maletaItens.perdida,
        categoria: categorias.nome,
        categoriaPai: pai.nome,
      })
      .from(maletaItens)
      .innerJoin(produtos, eq(produtos.id, maletaItens.produtoId))
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .leftJoin(pai, eq(pai.id, categorias.paiId))
      .where(eq(maletaItens.maletaId, id))
      .orderBy(asc(produtos.codigoBarras));
    const hist = await this.db.select({ a: acertos, por: usuarios.nome }).from(acertos).leftJoin(usuarios, eq(usuarios.id, acertos.usuarioId)).where(eq(acertos.maletaId, id)).orderBy(asc(acertos.criadoEm));
    const ids = hist.map((h) => h.a.id);
    const [parcelas, pts] = ids.length
      ? await Promise.all([
          this.db.select({ valor: titulos.valor, vencimento: titulos.vencimento, forma: titulos.formaPagamento, status: titulos.status, parcela: titulos.parcela, totalParcelas: titulos.totalParcelas }).from(titulos).where(and(eq(titulos.origemTipo, 'acerto'), inArray(titulos.origemId, ids), sql`${titulos.status} <> 'cancelado'`)).orderBy(asc(titulos.vencimento)),
          this.db.select({ total: sql<number>`coalesce(sum(${pontos.pontos}),0)::int` }).from(pontos).where(and(eq(pontos.origemTipo, 'acerto'), inArray(pontos.origemId, ids))),
        ])
      : [[], [{ total: 0 }]];
    // Soma dos acertos (parciais + final), como o Jueri mostra no pedido baixado.
    const soma = (k: string) => hist.reduce((t, h) => t + Number((h.a.resultado as Record<string, unknown>)[k] ?? 0), 0);
    const vendidas = itens.filter((i) => i.vendida > 0);
    const valorVendido = vendidas.reduce((t, i) => t + i.vendida * i.preco, 0);
    const valorEnviado = itens.reduce((t, i) => t + i.enviada * i.preco, 0);
    const comissao = soma('comissao');
    const ultimo = hist.at(-1);
    const p = m.p;
    return {
      empresa: { nome: m.e.razaoSocial || m.e.nome, cnpj: m.e.cnpj, endereco: m.e.endereco, cidade: m.e.cidade, uf: m.e.uf, telefone: m.e.telefone },
      consignataria: {
        nome: p.nome,
        cidade: p.cidade,
        lider: m.lider,
        telefone: p.telefone1,
        email: p.email,
        documento: p.documento,
        endereco: [[p.logradouro, p.numero].filter(Boolean).join(', '), p.complemento, p.bairro, [p.cidade, p.uf].filter(Boolean).join('/')].filter(Boolean).join(' - '),
        cep: p.cep,
      },
      pedido: {
        numero: m.m.numero,
        status: m.m.status,
        criadoEm: m.m.criadoEm,
        criadoPor: m.criadoPor,
        dataRetirada: m.m.dataRetirada,
        dataLimite: m.m.dataLimite,
        baixadoEm: ultimo?.a.criadoEm ?? null,
        baixadoPor: ultimo?.por ?? null,
        dataAcerto: ultimo?.a.data ?? null,
      },
      itens: vendidas.map((i) => ({ codigoBarras: i.codigoBarras, referencia: i.referencia, descricao: i.descricao, foto: i.foto, quantidade: i.vendida, preco: i.preco, categoria: i.categoria, categoriaPai: i.categoriaPai })),
      totais: {
        quantidade: itens.reduce((t, i) => t + i.enviada, 0),
        valor: valorEnviado,
        quantidadeVendida: vendidas.reduce((t, i) => t + i.vendida, 0),
        valorVendido,
        percentualVendido: valorEnviado ? Math.round((valorVendido / valorEnviado) * 10000) / 100 : 0,
        credito: soma('creditoUsado'),
        acrescimo: soma('multa') + soma('juros') + soma('perdidas'),
        frete: soma('frete'),
        comissao,
        comissaoPb: ultimo ? Number((ultimo.a.resultado as Record<string, unknown>).comissaoPb ?? 0) : 0,
        valorLiquido: valorVendido + soma('multa') + soma('juros') + soma('perdidas') + soma('frete') - soma('creditoUsado'),
        valorAPagar: hist.reduce((t, h) => t + h.a.totalAPagar, 0),
      },
      pontos: pts[0]?.total ?? 0,
      pagamentos: parcelas,
    };
  }

  /** Comprovante de pagamento (PDF) de uma parcela do acerto já paga, pela própria maleta. */
  @Get(':id/parcelas/:tituloId/comprovante.pdf')
  @Permissao('maletas', 'ver')
  async pdfComprovante(@Param('id', ParseUUIDPipe) id: string, @Param('tituloId', ParseUUIDPipe) tituloId: string, @Res() res: Response) {
    await this.db.transaction((tx) => this.svc.parcelaDoAcerto(tx, id, tituloId));
    const { arquivo, nome } = await this.comprovante.pdf(tituloId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${nome}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(arquivo);
  }

  /** Manda o comprovante da parcela para a consultora pelo WhatsApp do sistema e/ou por e-mail. */
  @Post(':id/parcelas/:tituloId/comprovante/enviar')
  @Permissao('maletas', 'editar')
  async enviarComprovante(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Param('tituloId', ParseUUIDPipe) tituloId: string, @Body() body: unknown) {
    const d = validar(z.object({ whatsapp: z.boolean().default(false), email: z.boolean().default(false) }).refine((x) => x.whatsapp || x.email, 'Escolha WhatsApp e/ou e-mail'), body);
    await this.db.transaction((tx) => this.svc.parcelaDoAcerto(tx, id, tituloId));
    return this.comprovante.enviar(tituloId, d, u.id);
  }

  /** Gera Pix ou boleto (Asaas) de uma parcela do acerto. */
  @Post(':id/cobrar')
  @Permissao('maletas', 'editar')
  async cobrar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ tituloId: z.string().uuid(), tipo: z.enum(['PIX', 'BOLETO']) }), body);
    await this.db.transaction((tx) => this.svc.parcelaDoAcerto(tx, id, d.tituloId));
    return this.asaas.cobrar(d.tituloId, d.tipo, u.id);
  }

  /** Estorna o último acerto (só a gerência: quem pode excluir em Maletas). A maleta volta aberta. */
  /** O que estava no acerto reaberto, para a tela de acerto começar igual (só corrigir a peça errada). */
  @Get(':id/acerto-reaberto')
  @Permissao('maletas', 'ver')
  async acertoReaberto(@Param('id', ParseUUIDPipe) id: string) {
    return (await this.svc.acertoReaberto(id)) ?? { itens: null };
  }

  @Post(':id/estornar-acerto')
  @Permissao('maletas', 'excluir')
  async estornarAcerto(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { motivo } = validar(z.object({ motivo: z.string().trim().min(3, 'Informe o motivo') }), body);
    const r = await this.svc.estornarAcerto(id, motivo, u.id);
    for (const c of r.apagarNoAsaas) await this.asaas.cancelarCobranca(c);
    return { ok: true, parcelasCanceladas: r.parcelasCanceladas, viraCredito: r.viraCredito };
  }

  /** Estorno parcial: só as peças escolhidas voltam para a maleta; o acerto lançado fica e o que foi cobrado por elas vira crédito. */
  @Post(':id/estornar-parcial')
  @Permissao('maletas', 'excluir')
  estornarParcial(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ motivo: z.string().trim().min(3, 'Informe o motivo').max(300), itens: z.array(z.object({ produtoId: z.string().uuid(), vendida: z.number().int().min(0), devolvida: z.number().int().min(0), perdida: z.number().int().min(0) })).min(1).max(2000) }), body);
    return this.svc.estornarParcial(id, d.itens, d.motivo, u.id);
  }

  @Post(':id/cancelar')
  @Permissao('maletas', 'excluir')
  async cancelar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { motivo } = validar(z.object({ motivo: z.string().min(3, 'Informe o motivo') }), body);
    const r = await this.svc.cancelar(id, motivo, u.id);
    await this.asaas.cancelarGarantiaMaleta(id).catch(() => undefined);
    await this.asaas.cancelarPrebaixaMaleta(id).catch(() => undefined);
    return r;
  }

  /** Dados da etiqueta dos Correios e da declaração de conteúdo: remetente (empresa), destinatário (consignatária) e conteúdo. */
  @Get(':id/correios')
  @Permissao('maletas', 'ver')
  async correios(@Param('id', ParseUUIDPipe) id: string) {
    const [r] = await this.db
      .select({ m: maletas, p: pessoas, e: empresas })
      .from(maletas)
      .innerJoin(pessoas, eq(pessoas.id, maletas.representanteId))
      .innerJoin(empresas, eq(empresas.id, maletas.empresaId))
      .where(eq(maletas.id, id));
    if (!r) throw new NotFoundException('Maleta não encontrada.');
    const m = await this.svc.obter(id);
    const [nf] = await this.db
      .select({ numero: notasFiscais.numero, serie: notasFiscais.serie, chave: notasFiscais.chave })
      .from(notasFiscais)
      .where(and(eq(notasFiscais.origemId, id), eq(notasFiscais.operacao, 'remessa_consignacao'), eq(notasFiscais.status, 'autorizada')))
      .orderBy(desc(notasFiscais.criadoEm))
      .limit(1);
    const p = r.p;
    const cep = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '').slice(0, 8);
    const destinatario = { nome: p.nome, documento: p.documento, telefone: p.telefone1, telefone2: p.telefone2, email: p.email, cep: cep(p.cep), logradouro: p.logradouro, numero: p.numero, complemento: p.complemento, bairro: p.bairro, cidade: p.cidade, uf: p.uf };
    const faltando = [!destinatario.cep || destinatario.cep.length !== 8 ? 'CEP' : null, !p.logradouro ? 'rua' : null, !p.numero ? 'número' : null, !p.bairro ? 'bairro' : null, !p.cidade ? 'cidade' : null, !p.uf ? 'UF' : null].filter(Boolean) as string[];
    const endEmpresa = r.e.endereco ?? '';
    const remetente = { nome: r.e.razaoSocial || r.e.nome, fantasia: r.e.nome, documento: r.e.cnpj, telefone: r.e.telefone, endereco: endEmpresa.replace(/\s*[-–,]?\s*CEP:?\s*\d{5}-?\d{3}/i, '').trim(), cep: cep(endEmpresa.match(/\d{5}-?\d{3}/)?.[0]), cidade: r.e.cidade, uf: r.e.uf };
    const faltandoRemetente = [!remetente.endereco ? 'endereço' : null, remetente.cep.length !== 8 ? 'CEP (no endereço da empresa)' : null].filter(Boolean) as string[];
    // Conteúdo agrupado por descrição (a declaração dos Correios lista os bens, não peça por peça).
    const grupos = new Map<string, { conteudo: string; quantidade: number; valor: number }>();
    for (const i of m.itens.filter((x) => x.naMaleta > 0)) {
      const chave = (i.descricao ?? 'Semijoia').split(/\s+/)[0] || 'Semijoia';
      const g = grupos.get(chave) ?? { conteudo: chave, quantidade: 0, valor: 0 };
      g.quantidade += i.naMaleta;
      g.valor += i.naMaleta * i.preco;
      grupos.set(chave, g);
    }
    return {
      numero: r.m.numero,
      entrega: r.m.entrega,
      codigoRastreio: r.m.codigoRastreio,
      etapa: r.m.etapa,
      remetente,
      faltandoRemetente,
      destinatario,
      faltando,
      pessoaId: p.id,
      pecas: m.totais.pecas,
      valor: m.totais.valor,
      conteudo: [...grupos.values()].sort((a, b) => b.quantidade - a.quantidade),
      notaFiscal: nf ?? null,
    };
  }

  @Post(':id/envio')
  @Permissao('maletas', 'editar')
  async envio(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ codigoRastreio: z.string().trim().toUpperCase().min(5).max(40), avisar: z.boolean().optional() }), body);
    const [r] = await this.db.update(maletas).set({ codigoRastreio: d.codigoRastreio, entrega: 'envio' }).where(and(eq(maletas.id, id), eq(maletas.status, 'aberta'))).returning({ id: maletas.id });
    if (!r) throw new NotFoundException('Maleta aberta não encontrada.');
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'envio', entidade: 'maleta', entidadeId: id, dados: { codigoRastreio: d.codigoRastreio } });
    await this.svc.mudarEtapa(id, 'em_transito', u.id, true);
    const aviso = d.avisar ? await this.avisar.enviar(id, { momento: 'envio', email: true, whatsapp: true }, u.id) : null;
    return { ok: true, aviso };
  }
}

/**
 * Link do pedido: a representante abre pelo WhatsApp, sem login.
 * Mostra só os dados da própria maleta e permite confirmar o recebimento e informar a pré-baixa.
 */
@Controller('publico/maletas')
export class MaletaPublicaController {
  constructor(@Inject(DB) private readonly db: Db, private readonly svc: MaletasService) {}

  private async porToken(token: string) {
    acessosLink.usar(token.slice(0, 40));
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) throw new NotFoundException('Link inválido.');
    const [m] = await this.db.select({ id: maletas.id }).from(maletas).where(eq(maletas.linkToken, token));
    if (!m) throw new NotFoundException('Link inválido ou expirado.');
    return m.id;
  }

  @Publico()
  @Get(':token')
  async ver(@Param('token') token: string) {
    const m = await this.svc.obter(await this.porToken(token));
    return {
      numero: m.numero,
      representante: m.representante,
      catalogo: m.catalogoSlug,
      status: m.status,
      dataRetirada: m.dataRetirada,
      dataLimite: m.dataLimite,
      diasAtraso: m.diasAtraso,
      recebidaEm: m.recebidaEm,
      codigoRastreio: m.codigoRastreio,
      prebaixaEm: m.prebaixaEm,
      totais: m.totais,
      itens: m.itens.filter((i) => i.naMaleta > 0).map((i) => ({ produtoId: i.produtoId, referencia: i.referencia, descricao: i.descricao, foto: i.foto, preco: i.preco, quantidade: i.naMaleta, prebaixaVendida: i.prebaixaVendida })),
    };
  }

  @Publico()
  @Post(':token/recebida')
  async recebida(@Param('token') token: string) {
    const id = await this.porToken(token);
    await this.db.update(maletas).set({ recebidaEm: new Date() }).where(and(eq(maletas.id, id), sql`${maletas.recebidaEm} is null`));
    return { ok: true };
  }

  @Publico()
  @Post(':token/prebaixa')
  async prebaixa(@Param('token') token: string, @Body() body: unknown) {
    const id = await this.porToken(token);
    const d = validar(z.object({ itens: z.array(z.object({ produtoId: z.string().uuid(), vendida: qtd })) }), body);
    const m = await this.svc.obter(id);
    const itens = d.itens.map((i) => {
      const it = m.itens.find((x) => x.produtoId === i.produtoId);
      if (!it) throw new NotFoundException('Peça não está nesta maleta.');
      const vendida = Math.min(i.vendida, it.naMaleta);
      return { produtoId: i.produtoId, vendida, devolvida: it.naMaleta - vendida };
    });
    return this.svc.prebaixa(id, itens, null);
  }
}

export { produtos };
