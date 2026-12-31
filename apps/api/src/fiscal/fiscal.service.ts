import { BadRequestException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { SegredosService } from '../segredos/segredos.service';
import { empresas, maletaItens, maletas, notasFiscais, pessoas, produtos, regrasFiscais, vendaItens, vendaPagamentos, vendas, acertos, mlPedidos } from '../db/schema';

/**
 * Emissão de NF-e e NFC-e pela Focus NFe.
 *   FOCUS_NFE_TOKEN     token da empresa na Focus (um por ambiente)
 *   FOCUS_NFE_URL       https://homologacao.focusnfe.com.br (testes) ou https://api.focusnfe.com.br (produção)
 * O certificado A1, a série, a numeração e o CSC da NFC-e ficam cadastrados no painel da Focus.
 * As naturezas e CFOPs abaixo são um PONTO DE PARTIDA para empresa do Simples Nacional e
 * PRECISAM ser validados pelo contador da Aritana antes da produção (tela Fiscal › Regras).
 */
export const REGRAS_FISCAIS_PADRAO = [
  { operacao: 'venda_consumidor', natureza: 'Venda de mercadoria', cfopDentro: '5102', cfopFora: '6102', csosn: '102', base: 'venda', observacao: 'NFC-e da loja e dos eventos.' },
  { operacao: 'remessa_consignacao', natureza: 'Remessa de mercadoria em consignação mercantil', cfopDentro: '5917', cfopFora: '6917', csosn: '400', base: 'venda', observacao: 'Saída da maleta para a representante.' },
  { operacao: 'retorno_consignacao', natureza: 'Retorno de mercadoria remetida em consignação', cfopDentro: '1918', cfopFora: '2918', csosn: '400', base: 'venda', observacao: 'Nota de entrada das peças devolvidas no acerto.' },
  { operacao: 'venda_consignacao', natureza: 'Venda de mercadoria remetida em consignação', cfopDentro: '5114', cfopFora: '6114', csosn: '102', base: 'venda', observacao: 'Peças vendidas pela representante, apuradas no acerto.' },
  { operacao: 'retorno_simbolico', natureza: 'Retorno simbólico de mercadoria remetida em consignação', cfopDentro: '1919', cfopFora: '2919', csosn: '400', base: 'venda', observacao: 'Acompanha a nota de venda em consignação, se o contador exigir.' },
  { operacao: 'venda_revenda', natureza: 'Venda de mercadoria', cfopDentro: '5102', cfopFora: '6102', csosn: '102', base: 'venda', observacao: 'Venda para representante no modelo revenda.' },
];

/** Ebazar.com.br Ltda (Mercado Livre): intermediador nas notas das vendas de lá. */
const CNPJ_MERCADO_LIVRE = '03007331000141';

/** Códigos de forma de pagamento da NF-e. */
const FORMA_SEFAZ: Record<string, string> = { dinheiro: '01', credito: '03', debito: '04', credito_loja: '05', boleto: '15', pix: '17' };

/** Traduz as rejeições mais comuns da Sefaz para o que fazer. */
export function explicarErro(m: string | null) {
  if (!m) return m;
  const dup = /Duplicidade de NF-?e/i.test(m) ? m.match(/chNFe:?\s*(\d{44})/i)?.[1] : null;
  if (/Duplicidade de NF-?e/i.test(m)) {
    const serie = dup ? Number(dup.slice(22, 25)) : null;
    const numero = dup ? Number(dup.slice(25, 34)) : null;
    return `${m} — O número${numero ? ` ${numero}` : ''}${serie != null ? ` da série ${serie}` : ''} já foi usado por outra nota desta empresa (provavelmente emitida pelo Jueri). Acerte a série ou o próximo número da NF-e no painel da Focus NFe e depois clique em Reenviar.`;
  }
  return m;
}

const dia = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

type ItemNota = { codigo: string; descricao: string; ncm: string | null; quantidade: number; valorUnitario: number; desconto?: number };

export interface DestinatarioNota { nome: string; documento: string; inscricaoEstadual?: string | null; email?: string | null; cep: string; logradouro: string; numero?: string | null; complemento?: string | null; bairro: string; cidade: string; uf: string }

@Injectable()
export class FiscalService {
  private readonly log = new Logger('Fiscal');
  constructor(@Inject(DB) private readonly db: Db, private readonly auditoria: AuditoriaService, private readonly segredos: SegredosService) {}

  get configurado() {
    return !!this.segredos.v('FOCUS_NFE_TOKEN');
  }
  get ambiente() {
    return /\/\/api\.focusnfe\.com\.br/.test(this.url) ? 'produção' : 'homologação';
  }
  private get url() {
    if (this.segredos.origem('FOCUS_NFE_AMBIENTE') === 'tela') return this.segredos.v('FOCUS_NFE_AMBIENTE') === 'producao' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br';
    return (process.env.FOCUS_NFE_URL ?? 'https://homologacao.focusnfe.com.br').replace(/\/$/, '');
  }

  /** Teste de conexão: consulta uma nota inexistente; 404 = token aceito, 401/403 = token recusado. */
  async testar() {
    const { status } = await this.focus('GET', '/v2/nfce/teste-de-conexao-aritana');
    if (status === 401 || status === 403) throw new BadRequestException('A Focus NFe recusou o token. Confira se é o token do ambiente escolhido.');
    return { ok: true, mensagem: `Token aceito pela Focus NFe (${this.ambiente}). Lembre de enviar o certificado A1 no painel da Focus.` };
  }

  private async focus(metodo: string, caminho: string, corpo?: unknown) {
    if (!this.configurado) throw new ServiceUnavailableException('O emissor fiscal ainda não foi ligado: falta o token da Focus NFe e o certificado digital da Aritana.');
    const r = await fetch(this.url + caminho, {
      method: metodo,
      headers: { authorization: `Basic ${Buffer.from(`${this.segredos.v('FOCUS_NFE_TOKEN')}:`).toString('base64')}`, 'content-type': 'application/json' },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: r.status, j };
  }

  async regras() {
    const salvas = await this.db.select().from(regrasFiscais);
    return REGRAS_FISCAIS_PADRAO.map((p) => ({ ...p, ...(salvas.find((s) => s.operacao === p.operacao) ?? {}), salva: salvas.some((s) => s.operacao === p.operacao) }));
  }

  private async regra(operacao: string) {
    const r = (await this.regras()).find((x) => x.operacao === operacao);
    if (!r) throw new BadRequestException(`Operação fiscal desconhecida: ${operacao}`);
    return r;
  }

  private async empresa(id: string) {
    const [e] = await this.db.select().from(empresas).where(eq(empresas.id, id));
    if (!e?.cnpj) throw new BadRequestException('Cadastre o CNPJ da empresa em Configurações › Empresas antes de emitir notas.');
    return e;
  }

  private itensFocus(itens: ItemNota[], cfop: string, csosn: string) {
    const semNcm = itens.filter((i) => !i.ncm).map((i) => i.codigo);
    if (semNcm.length) throw new BadRequestException(`Produtos sem NCM: ${semNcm.join(', ')}. Preencha o NCM no cadastro do produto.`);
    return itens.map((i, n) => ({
      numero_item: n + 1,
      codigo_produto: i.codigo,
      descricao: i.descricao.slice(0, 120),
      cfop,
      codigo_ncm: i.ncm,
      unidade_comercial: 'UN',
      quantidade_comercial: i.quantidade,
      valor_unitario_comercial: (i.valorUnitario / 100).toFixed(2),
      valor_bruto: ((i.valorUnitario * i.quantidade) / 100).toFixed(2),
      unidade_tributavel: 'UN',
      quantidade_tributavel: i.quantidade,
      valor_unitario_tributavel: (i.valorUnitario / 100).toFixed(2),
      ...(i.desconto ? { valor_desconto: (i.desconto / 100).toFixed(2) } : {}),
      icms_origem: 0,
      icms_situacao_tributaria: csosn,
      pis_situacao_tributaria: '07',
      cofins_situacao_tributaria: '07',
    }));
  }

  private destinatario(p: typeof pessoas.$inferSelect) {
    const pj = p.tipoDocumento === 'cnpj';
    return {
      nome_destinatario: p.nome,
      ...(pj ? { cnpj_destinatario: p.documento } : { cpf_destinatario: p.documento }),
      logradouro_destinatario: p.logradouro,
      numero_destinatario: p.numero ?? 'S/N',
      bairro_destinatario: p.bairro,
      municipio_destinatario: p.cidade,
      uf_destinatario: p.uf,
      cep_destinatario: p.cep,
      indicador_inscricao_estadual_destinatario: pj && p.inscricaoEstadual ? 1 : 9,
      ...(pj && p.inscricaoEstadual ? { inscricao_estadual_destinatario: p.inscricaoEstadual } : {}),
      email_destinatario: p.email ?? undefined,
    };
  }

  private async registrar(n: { empresaId: string; modelo: 'nfce' | 'nfe'; operacao: string; origemTipo: string; origemId: string; destinatarioId?: string | null; valor: number; payload: Record<string, unknown> }, usuarioId: string | null) {
    const ativas = await this.db
      .select({ id: notasFiscais.id, status: notasFiscais.status })
      .from(notasFiscais)
      .where(and(eq(notasFiscais.origemTipo, n.origemTipo), eq(notasFiscais.origemId, n.origemId), eq(notasFiscais.operacao, n.operacao), inArray(notasFiscais.status, ['pendente', 'processando', 'autorizada'])));
    if (ativas.length) throw new BadRequestException('Já existe uma nota desta operação para este documento.');
    const ref = `ari-${n.operacao.slice(0, 6)}-${randomBytes(6).toString('hex')}`;
    const [nota] = await this.db.insert(notasFiscais).values({ ...n, ref, usuarioId }).returning();
    return nota;
  }

  private async enviar(notaId: string) {
    const [nota] = await this.db.select().from(notasFiscais).where(eq(notasFiscais.id, notaId));
    const { status, j } = await this.focus('POST', `/v2/${nota.modelo}?ref=${nota.ref}`, nota.payload);
    return this.aplicarResposta(nota.id, status, j);
  }

  private async aplicarResposta(notaId: string, http: number, j: Record<string, unknown>) {
    const s = String(j.status ?? '');
    const mapa: Record<string, (typeof notasFiscais.$inferSelect)['status']> = {
      autorizado: 'autorizada',
      processando_autorizacao: 'processando',
      erro_autorizacao: 'erro',
      cancelado: 'cancelada',
      denegado: 'denegada',
    };
    const status = mapa[s] ?? (http >= 400 ? 'erro' : 'processando');
    const caminho = (v: unknown) => (typeof v === 'string' && v ? (v.startsWith('http') ? v : this.url + v) : null);
    const [r] = await this.db
      .update(notasFiscais)
      .set({
        status,
        numero: (j.numero as string) ?? undefined,
        serie: (j.serie as string) ?? undefined,
        chave: ((j.chave_nfe ?? j.chave_nfce) as string) ?? undefined,
        mensagem: explicarErro(String(j.mensagem_sefaz ?? j.mensagem ?? (status === 'erro' ? JSON.stringify(j.erros ?? j).slice(0, 500) : '')) || null),
        urlDanfe: caminho(j.caminho_danfe) ?? undefined,
        urlXml: caminho(j.caminho_xml_nota_fiscal) ?? undefined,
        resposta: j,
        atualizadoEm: new Date(),
      })
      .where(eq(notasFiscais.id, notaId))
      .returning();
    return r;
  }

  /** NFC-e de uma venda do caixa. */
  /** Itens da venda com o desconto geral rateado (a soma bate com o total) e as formas de pagamento no código da Sefaz. */
  private async itensDaVenda(v: typeof vendas.$inferSelect) {
    const vendaId = v.id;
    const itens = await this.db
      .select({ codigo: produtos.referencia, descricao: produtos.descricao, ncm: produtos.ncm, quantidade: vendaItens.quantidade, valorUnitario: vendaItens.preco, desconto: vendaItens.desconto })
      .from(vendaItens)
      .innerJoin(produtos, eq(produtos.id, vendaItens.produtoId))
      .where(eq(vendaItens.vendaId, vendaId));
    // Rateia o desconto geral nos itens, para a soma bater com o total.
    const descontoGeral = v.desconto - itens.reduce((a, i) => a + i.desconto, 0);
    if (descontoGeral > 0) {
      let resto = descontoGeral;
      itens.forEach((i, n) => {
        const parte = n === itens.length - 1 ? resto : Math.round((descontoGeral * (i.valorUnitario * i.quantidade - i.desconto)) / (v.subtotal - (v.desconto - descontoGeral)));
        i.desconto += parte;
        resto -= parte;
      });
    }
    const pags = await this.db.select().from(vendaPagamentos).where(eq(vendaPagamentos.vendaId, vendaId));
    return { itens, formas: pags.map((p) => ({ forma_pagamento: FORMA_SEFAZ[p.forma] ?? '99', valor_pagamento: (p.valor / 100).toFixed(2) })) };
  }

  /** Uma venda tem uma nota só: NFC-e OU NF-e. Para trocar, cancele a que já saiu. */
  private async exigirVendaSemNota(vendaId: string) {
    const [n] = await this.db
      .select({ modelo: notasFiscais.modelo, numero: notasFiscais.numero, status: notasFiscais.status })
      .from(notasFiscais)
      .where(and(eq(notasFiscais.origemTipo, 'venda'), eq(notasFiscais.origemId, vendaId), inArray(notasFiscais.status, ['pendente', 'processando', 'autorizada'])));
    if (n) throw new BadRequestException(`Esta venda já tem ${n.modelo === 'nfe' ? 'NF-e' : 'NFC-e'}${n.numero ? ` nº ${n.numero}` : ''} (${n.status === 'autorizada' ? 'autorizada' : 'em processamento'}). Para emitir outra, cancele essa primeiro.`);
  }

  /** Dados de quem recebe a NF-e da venda (para o formulário já vir preenchido). */
  async destinatarioDaVenda(vendaId: string) {
    const [v] = await this.db.select().from(vendas).where(eq(vendas.id, vendaId));
    if (!v) throw new NotFoundException('Venda não encontrada.');
    if (!v.clienteId) return null;
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, v.clienteId));
    return p ? { id: p.id, nome: p.nome, tipoDocumento: p.tipoDocumento, documento: p.documento, inscricaoEstadual: p.inscricaoEstadual, email: p.email, cep: p.cep, logradouro: p.logradouro, numero: p.numero, complemento: p.complemento, bairro: p.bairro, cidade: p.cidade, uf: p.uf } : null;
  }

  /**
   * Grava quem recebe a NF-e: atualiza o cadastro ligado à venda ou, se a venda está sem cliente,
   * acha a pessoa pelo CPF/CNPJ (ou cadastra uma cliente nova) e liga à venda.
   */
  private async gravarDestinatario(vendaId: string, d: DestinatarioNota) {
    const [v] = await this.db.select().from(vendas).where(eq(vendas.id, vendaId));
    const doc = d.documento.replace(/\D/g, '');
    const dados = { nome: d.nome, tipoDocumento: doc.length === 14 ? 'cnpj' : 'cpf', documento: doc, inscricaoEstadual: d.inscricaoEstadual || null, email: d.email || null, cep: d.cep.replace(/\D/g, ''), logradouro: d.logradouro, numero: d.numero || 'S/N', complemento: d.complemento || null, bairro: d.bairro, cidade: d.cidade, uf: d.uf.toUpperCase() };
    let pessoaId = v.clienteId;
    if (!pessoaId) {
      const [ja] = await this.db.select({ id: pessoas.id }).from(pessoas).where(and(eq(pessoas.documento, doc), inArray(pessoas.tipo, ['cliente', 'representante']))).limit(1);
      pessoaId = ja?.id ?? (await this.db.insert(pessoas).values({ tipo: 'cliente', status: 'ativo', ...dados }).returning({ id: pessoas.id }))[0].id;
      await this.db.update(vendas).set({ clienteId: pessoaId }).where(eq(vendas.id, vendaId));
    }
    await this.db.update(pessoas).set(dados).where(eq(pessoas.id, pessoaId));
  }

  async emitirNfce(vendaId: string, usuarioId: string | null) {
    const [v] = await this.db.select().from(vendas).where(eq(vendas.id, vendaId));
    if (!v || v.status !== 'concluida') throw new NotFoundException('Venda não encontrada.');
    await this.exigirVendaSemNota(vendaId);
    // NFC-e é só para consumidor final: venda para revendedora sai em NF-e.
    if (v.tipo === 'revenda') throw new BadRequestException('Venda para revenda sai em NF-e (a NFC-e é só para consumidor final). Use "Emitir NF-e".');
    const emp = await this.empresa(v.empresaId);
    const regra = await this.regra('venda_consumidor');
    const { itens, formas } = await this.itensDaVenda(v);
    let cliente: typeof pessoas.$inferSelect | undefined;
    if (v.clienteId) [cliente] = await this.db.select().from(pessoas).where(eq(pessoas.id, v.clienteId));
    const payload = {
      cnpj_emitente: emp.cnpj,
      data_emissao: new Date().toISOString(),
      natureza_operacao: regra.natureza,
      presenca_comprador: 1,
      modalidade_frete: 9,
      local_destino: 1,
      ...(cliente?.documento && cliente.tipoDocumento === 'cpf' ? { cpf_destinatario: cliente.documento, nome_destinatario: cliente.nome } : {}),
      items: this.itensFocus(itens, regra.cfopDentro, regra.csosn),
      formas_pagamento: formas,
      // Nota de uma venda de outro dia: a emissão é de hoje, e a data da venda fica escrita na nota.
      ...(dia(v.criadoEm) !== dia(new Date()) ? { informacoes_adicionais_contribuinte: `Venda nº ${v.numero}, realizada em ${dia(v.criadoEm).split('-').reverse().join('/')}.` } : {}),
    };
    const nota = await this.registrar({ empresaId: v.empresaId, modelo: 'nfce', operacao: regra.operacao, origemTipo: 'venda', origemId: v.id, destinatarioId: v.clienteId, valor: v.total, payload }, usuarioId);
    await this.auditoria.registrar({ usuarioId, acao: 'emitir_nota', entidade: 'nota', entidadeId: nota.id, dados: { modelo: 'nfce', venda: v.numero } });
    return this.enviar(nota.id);
  }

  /** NFC-e emitida pelo lote: as tentativas com erro da mesma venda ficam como substituídas, como no Reenviar. */
  async emitirNfceDoLote(vendaId: string, usuarioId: string) {
    const nota = await this.emitirNfce(vendaId, usuarioId);
    await this.db
      .update(notasFiscais)
      .set({ status: 'cancelada', mensagem: sql`left('Substituída. ' || coalesce(${notasFiscais.mensagem}, ''), 1000)` })
      .where(and(eq(notasFiscais.origemTipo, 'venda'), eq(notasFiscais.origemId, vendaId), eq(notasFiscais.modelo, 'nfce'), eq(notasFiscais.status, 'erro'), sql`${notasFiscais.id} <> ${nota.id}`));
    return nota;
  }

  /**
   * NF-e de uma venda: para revendedora (operação "venda para revenda", não é consumidor final) ou para cliente que
   * pede nota com CPF/CNPJ e endereço (consumidor final; empresa com IE não é consumidor final).
   */
  async emitirNfeVenda(vendaId: string, usuarioId: string | null, destinatario?: DestinatarioNota) {
    let [v] = await this.db.select().from(vendas).where(eq(vendas.id, vendaId));
    if (!v || v.status !== 'concluida') throw new NotFoundException('Venda não encontrada.');
    await this.exigirVendaSemNota(vendaId);
    if (destinatario) {
      await this.gravarDestinatario(vendaId, destinatario);
      [v] = await this.db.select().from(vendas).where(eq(vendas.id, vendaId));
    }
    if (!v.clienteId) throw new BadRequestException('Para a NF-e, ligue a venda a um cadastro (cliente ou revendedora) com CPF/CNPJ e endereço.');
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, v.clienteId));
    const revenda = v.tipo === 'revenda' || p?.tipo === 'representante';
    const { itens, formas } = await this.itensDaVenda(v);
    const consumidorFinal = revenda || (p?.tipoDocumento === 'cnpj' && p.inscricaoEstadual) ? 0 : 1;
    // Venda pelo Mercado Livre: não é presencial e a nota leva quem intermediou (senão a Sefaz e o Mercado Livre recusam).
    const [ml] = await this.db.select({ chave: mlPedidos.chave }).from(mlPedidos).where(eq(mlPedidos.vendaId, v.id)).limit(1);
    const intermediador = ml ? { cnpj: CNPJ_MERCADO_LIVRE, conta: this.segredos.v('ML_CONTA') ?? 'aritana' } : undefined;
    return this.emitirNfe(v.empresaId, v.clienteId, revenda && !ml ? 'venda_revenda' : 'venda_consumidor', 'venda', v.id, itens, usuarioId, `Venda nº ${v.numero}${ml ? ` · Mercado Livre nº ${ml.chave}` : ''}`, {
      consumidorFinal: ml ? (p?.tipoDocumento === 'cnpj' && p.inscricaoEstadual ? 0 : 1) : consumidorFinal,
      // 18 = carteira digital (o Mercado Pago recebe da cliente e repassa).
      formas: ml ? formas.map((f) => ({ ...f, forma_pagamento: '18' })) : formas,
      intermediador,
    });
  }

  /** NF-e de remessa da maleta para a representante. */
  async emitirRemessaMaleta(maletaId: string, usuarioId: string | null) {
    const [m] = await this.db.select().from(maletas).where(eq(maletas.id, maletaId));
    if (!m) throw new NotFoundException('Maleta não encontrada.');
    const itens = await this.db
      .select({ codigo: produtos.referencia, descricao: produtos.descricao, ncm: produtos.ncm, quantidade: maletaItens.enviada, valorUnitario: maletaItens.preco })
      .from(maletaItens)
      .innerJoin(produtos, eq(produtos.id, maletaItens.produtoId))
      .where(and(eq(maletaItens.maletaId, maletaId), sql`${maletaItens.enviada} > 0`));
    return this.emitirNfe(m.empresaId, m.representanteId, 'remessa_consignacao', 'maleta', m.id, itens, usuarioId, `Maleta nº ${m.numero}`);
  }

  /** Notas do acerto: retorno das devolvidas e venda das vendidas pela representante. */
  async emitirAcerto(acertoId: string, operacao: 'retorno_consignacao' | 'venda_consignacao', usuarioId: string | null) {
    const [a] = await this.db.select().from(acertos).where(eq(acertos.id, acertoId));
    if (!a) throw new NotFoundException('Acerto não encontrado.');
    const [m] = await this.db.select().from(maletas).where(eq(maletas.id, a.maletaId));
    // Quantidades vêm do registro do estoque deste acerto (movimentos ligados à maleta na data do acerto).
    const tipoMov = operacao === 'retorno_consignacao' ? 'maleta_devolucao' : 'venda';
    const linhas = await this.db.execute<{ codigo: string; descricao: string; ncm: string | null; quantidade: number; valor_unitario: number }>(sql`
      select p.referencia as codigo, p.descricao, p.ncm, sum(mv.quantidade)::int as quantidade, mi.preco as valor_unitario
      from movimentos mv
      join produtos p on p.id = mv.produto_id
      join maleta_itens mi on mi.maleta_id = ${m.id} and mi.produto_id = mv.produto_id
      where mv.referencia_tipo = 'maleta' and mv.referencia_id = ${m.id} and mv.tipo = ${tipoMov}
        -- o acerto e os movimentos dele são gravados na mesma transação, com o mesmo horário
        and mv.criado_em = (select ac.criado_em from acertos ac where ac.id = ${a.id})
      group by p.referencia, p.descricao, p.ncm, mi.preco`);
    const itens: ItemNota[] = linhas.rows.map((r) => ({ codigo: r.codigo, descricao: r.descricao, ncm: r.ncm, quantidade: r.quantidade, valorUnitario: r.valor_unitario }));
    if (!itens.length) throw new BadRequestException(operacao === 'retorno_consignacao' ? 'Nenhuma peça devolvida neste acerto.' : 'Nenhuma peça vendida neste acerto.');
    return this.emitirNfe(m.empresaId, m.representanteId, operacao, 'acerto', a.id, itens, usuarioId, `Acerto da maleta nº ${m.numero}`);
  }

  private async emitirNfe(empresaId: string, pessoaId: string, operacao: string, origemTipo: string, origemId: string, itens: ItemNota[], usuarioId: string | null, info: string, extra: { consumidorFinal?: 0 | 1; formas?: { forma_pagamento: string; valor_pagamento: string }[]; intermediador?: { cnpj: string; conta: string } } = {}) {
    const emp = await this.empresa(empresaId);
    const regra = await this.regra(operacao);
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, pessoaId));
    if (!p?.documento || !p.logradouro || !p.cidade || !p.uf || !p.cep) throw new BadRequestException(`O cadastro de ${p?.nome ?? 'quem recebe a nota'} precisa de CPF/CNPJ e endereço completo (rua, cidade, UF e CEP) para a NF-e.`);
    const cfop = (p.uf ?? '').toUpperCase() === (emp.uf ?? '').toUpperCase() ? regra.cfopDentro : regra.cfopFora;
    const entrada = cfop.startsWith('1') || cfop.startsWith('2');
    const valor = itens.reduce((a, i) => a + i.valorUnitario * i.quantidade - (i.desconto ?? 0), 0);
    const payload = {
      cnpj_emitente: emp.cnpj,
      data_emissao: new Date().toISOString(),
      natureza_operacao: regra.natureza,
      tipo_documento: entrada ? 0 : 1,
      finalidade_emissao: 1,
      local_destino: cfop.startsWith('6') || cfop.startsWith('2') ? 2 : 1,
      consumidor_final: extra.consumidorFinal ?? 1,
      presenca_comprador: extra.intermediador ? 2 : 1,
      modalidade_frete: 9,
      ...(extra.intermediador ? { indicador_intermediario: 1, cnpj_intermediario: extra.intermediador.cnpj, id_intermediario: extra.intermediador.conta.slice(0, 60) } : {}),
      ...this.destinatario(p),
      ...(extra.formas?.length ? { formas_pagamento: extra.formas } : {}),
      informacoes_adicionais_contribuinte: `${info}. ${regra.observacao ?? ''}`.trim(),
      items: this.itensFocus(itens, cfop, regra.csosn),
    };
    const nota = await this.registrar({ empresaId, modelo: 'nfe', operacao, origemTipo, origemId, destinatarioId: pessoaId, valor, payload }, usuarioId);
    await this.auditoria.registrar({ usuarioId, acao: 'emitir_nota', entidade: 'nota', entidadeId: nota.id, dados: { modelo: 'nfe', operacao } });
    return this.enviar(nota.id);
  }

  /** NF-e é processada de forma assíncrona: consulta a situação no emissor. */
  async consultar(notaId: string) {
    const [n] = await this.db.select().from(notasFiscais).where(eq(notasFiscais.id, notaId));
    if (!n) throw new NotFoundException('Nota não encontrada.');
    const { status, j } = await this.focus('GET', `/v2/${n.modelo}/${n.ref}`);
    return this.aplicarResposta(n.id, status, j);
  }

  /** Arquivo XML autorizado (para mandar ao marketplace). */
  async baixarXml(notaId: string) {
    const [n] = await this.db.select().from(notasFiscais).where(eq(notasFiscais.id, notaId));
    if (!n || n.status !== 'autorizada' || !n.urlXml) throw new BadRequestException('A nota ainda não foi autorizada.');
    const r = await fetch(n.urlXml, { signal: AbortSignal.timeout(30_000) });
    const xml = await r.text();
    if (!r.ok || !xml.trimStart().startsWith('<')) throw new BadRequestException(`Não consegui baixar o XML da nota (${r.status}).`);
    return xml;
  }

  async cancelar(notaId: string, justificativa: string, usuarioId: string) {
    const [n] = await this.db.select().from(notasFiscais).where(eq(notasFiscais.id, notaId));
    if (!n) throw new NotFoundException('Nota não encontrada.');
    if (n.status !== 'autorizada') throw new BadRequestException('Só notas autorizadas podem ser canceladas.');
    const { status, j } = await this.focus('DELETE', `/v2/${n.modelo}/${n.ref}`, { justificativa });
    const r = await this.aplicarResposta(n.id, status, { ...(n.resposta as object), ...j });
    await this.auditoria.registrar({ usuarioId, acao: 'cancelar_nota', entidade: 'nota', entidadeId: n.id, dados: { justificativa } });
    return r;
  }

  /** Tenta de novo uma nota com erro (depois de corrigir o cadastro), com nova referência. */
  async reenviar(notaId: string, usuarioId: string) {
    const [n] = await this.db.select().from(notasFiscais).where(eq(notasFiscais.id, notaId));
    if (!n || n.status !== 'erro') throw new BadRequestException('Só notas com erro podem ser reenviadas.');
    // Emite a nova primeiro: se a origem não existir mais (ex.: acerto refeito), a nota com erro continua como estava.
    let nova;
    try {
      if (n.origemTipo === 'venda') nova = n.modelo === 'nfe' ? await this.emitirNfeVenda(n.origemId, usuarioId) : await this.emitirNfce(n.origemId, usuarioId);
      else if (n.origemTipo === 'maleta') nova = await this.emitirRemessaMaleta(n.origemId, usuarioId);
      else nova = await this.emitirAcerto(n.origemId, n.operacao as 'retorno_consignacao', usuarioId);
    } catch (e) {
      if (e instanceof NotFoundException && n.origemTipo === 'acerto') throw new BadRequestException('Este acerto foi refeito depois da nota: emita a nota pelo acerto atual, na tela do pedido.');
      throw e;
    }
    await this.db.update(notasFiscais).set({ status: 'cancelada', mensagem: `Substituída. ${n.mensagem ?? ''}` }).where(eq(notasFiscais.id, n.id));
    return nova;
  }
}
