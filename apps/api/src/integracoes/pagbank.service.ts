import { BadRequestException, Inject, Injectable, Logger, type OnApplicationBootstrap, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { cancelarTaxaPrevista } from '../financeiro/taxa-maquininha';
import { timingSafeEqual } from 'node:crypto';
import { and, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { SegredosService } from '../segredos/segredos.service';
import { CobrancaConfigService } from '../cobranca/cobranca-config.service';
import { PlanoContasService } from '../financeiro/plano.service';
import { somarDias } from '@aritana/regras';
import { contas, eventosIntegracao, pagbankMovimentos, pessoas, titulos } from '../db/schema';
import { hoje } from '../maletas/maletas.service';
import { urlPublica } from '../comum/url';

/** Prefixo do id da cobrança do PagBank guardado no título (o resto do sistema sabe que não é do Asaas). */
export const PREFIXO_PAGBANK = 'pagbank:';
export const ehPagbank = (id: string | null | undefined) => !!id && id.startsWith(PREFIXO_PAGBANK);

type Pedido = {
  id: string;
  reference_id?: string;
  qr_codes?: { id?: string; text?: string; expiration_date?: string; links?: { rel?: string; href?: string; media?: string }[] }[];
  charges?: { id?: string; status?: string; paid_at?: string; amount?: { value?: number; summary?: { paid?: number } }; payment_method?: { type?: string; boleto?: { formatted_barcode?: string; due_date?: string } }; links?: { rel?: string; href?: string; media?: string }[] }[];
};

/** Linha do extrato EDI (as versões do PagBank mudam o nome de alguns campos; lemos os dois jeitos). */
type LinhaEdi = Record<string, unknown>;

/**
 * PagBank:
 *  1. Cobrança: Pix e boleto de um título a receber pela API de pedidos (Orders), com baixa automática pelo aviso (webhook)
 *     e por uma conferência periódica. Token: conta PagBank › Venda online › Integrações › Gerar token.
 *  2. Conciliação das vendas da maquininha pelo extrato EDI: busca o que caiu na conta, casa com os "cartões a receber"
 *     (data da venda, parcela e valor) e dá baixa sozinho, lançando a taxa como despesa. Usuário = nº do estabelecimento;
 *     token da API EDI pedido ao PagBank.
 */
@Injectable()
export class PagBankService implements OnApplicationBootstrap {
  private readonly log = new Logger('PagBank');
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditoria: AuditoriaService,
    private readonly segredos: SegredosService,
    private readonly config: CobrancaConfigService,
    private readonly plano: PlanoContasService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.COBRANCA_AUTOMATICA === '0') return;
    const rodar = () => {
      void this.conferirCobrancas().catch((e) => this.log.warn(`Conferência das cobranças: ${(e as Error).message}`));
      void this.sincronizarEdi().catch((e) => this.log.warn(`Extrato EDI: ${(e as Error).message}`));
    };
    setTimeout(rodar, 90_000).unref();
    setInterval(rodar, 4 * 3600_000).unref();
  }

  get cobrancaConfigurada() {
    return !!this.segredos.v('PAGBANK_TOKEN');
  }
  get ediConfigurado() {
    return !!this.segredos.v('PAGBANK_EDI_USUARIO') && !!this.segredos.v('PAGBANK_EDI_TOKEN');
  }
  get padrao() {
    return this.cobrancaConfigurada && this.segredos.v('PAGBANK_PADRAO') === 'sim';
  }
  private get producao() {
    return this.segredos.v('PAGBANK_AMBIENTE') !== 'sandbox';
  }
  private get base() {
    return (process.env.PAGBANK_URL ?? (this.producao ? 'https://api.pagseguro.com' : 'https://sandbox.api.pagseguro.com')).replace(/\/$/, '');
  }

  private async api<T>(metodo: string, caminho: string, corpo?: unknown): Promise<T> {
    if (!this.cobrancaConfigurada) throw new ServiceUnavailableException('O PagBank ainda não foi ligado: falta o token em Configurações › Integrações.');
    const r = await fetch(this.base + caminho, {
      method: metodo,
      headers: { authorization: `Bearer ${this.segredos.v('PAGBANK_TOKEN')}`, 'content-type': 'application/json', accept: 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(30_000),
    });
    const texto = await r.text();
    const j = (texto ? JSON.parse(texto) : {}) as Record<string, unknown>;
    if (!r.ok) {
      const erros = (j.error_messages as { description?: string; parameter_name?: string }[] | undefined) ?? [];
      const msg = erros.map((e) => [e.parameter_name, e.description].filter(Boolean).join(': ')).join('; ') || String(j.message ?? texto).slice(0, 300);
      if (r.status === 401 || r.status === 403) throw new BadRequestException('O PagBank recusou o token. Confira se é o token do ambiente escolhido (produção ou testes).');
      throw new BadRequestException(`PagBank: ${msg || `erro ${r.status}`}`);
    }
    return j as T;
  }

  /** Teste de conexão: pede um pedido que não existe. 404 = token aceito. */
  async testar() {
    const partes: string[] = [];
    if (this.cobrancaConfigurada) {
      const r = await fetch(`${this.base}/orders/ORDE_00000000-0000-0000-0000-000000000000`, { headers: { authorization: `Bearer ${this.segredos.v('PAGBANK_TOKEN')}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (r.status === 401 || r.status === 403) throw new BadRequestException('O PagBank recusou o token de cobrança. Confira se é o token do ambiente escolhido.');
      partes.push(`Cobrança: token aceito (${this.producao ? 'produção' : 'testes'}).`);
    }
    if (this.ediConfigurado) {
      const ontem = somarDias(hoje(), -1);
      const r = await this.edi('financeiro', ontem, 1);
      partes.push(`Extrato da maquininha: acesso liberado (${r.linhas.length} movimento(s) em ${ontem.split('-').reverse().join('/')}).`);
    }
    if (!partes.length) throw new BadRequestException('Preencha o token de cobrança ou o usuário e o token do extrato (EDI).');
    return { ok: true, mensagem: partes.join(' ') };
  }

  // ───────────── Cobrança (Pix e boleto) ─────────────

  async cobrar(tituloId: string, tipo: 'BOLETO' | 'PIX', usuarioId: string | null, opcoes?: { vencimento?: string }) {
    const [t] = await this.db.select().from(titulos).where(eq(titulos.id, tituloId));
    if (!t) throw new BadRequestException('Título não encontrado.');
    if (t.tipo !== 'receber' || (t.status !== 'aberto' && t.status !== 'protestado')) throw new BadRequestException('Só títulos a receber em aberto podem ser cobrados.');
    if (!t.pessoaId) throw new BadRequestException('O título não tem pagador.');
    if (t.formaPagamento === 'debito' || t.formaPagamento === 'credito') throw new BadRequestException('Título de cartão é pago pela maquininha; não gera boleto nem Pix.');
    const venc = opcoes?.vencimento ?? (t.vencimento < hoje() ? hoje() : t.vencimento);
    if (venc < hoje()) throw new BadRequestException('O vencimento não pode ser antes de hoje.');
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, t.pessoaId));
    const doc = String(p?.documento ?? '').replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) throw new BadRequestException('O PagBank exige o CPF ou CNPJ de quem paga: complete o cadastro.');
    const tel = String(p.telefone1 ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
    const email = p.email || `sem-email+${doc}@aritana.local`;
    const cfg = await this.config.obter();
    const customer = {
      name: p.nome.slice(0, 120),
      email,
      tax_id: doc,
      ...(tel.length >= 10 ? { phones: [{ country: '55', area: tel.slice(0, 2), number: tel.slice(2), type: 'MOBILE' }] } : {}),
    };
    const corpo: Record<string, unknown> = {
      reference_id: t.id,
      customer,
      items: [{ reference_id: t.id, name: t.descricao.slice(0, 64), quantity: 1, unit_amount: t.valor }],
      notification_urls: [this.urlWebhook()],
    };
    if (tipo === 'PIX') {
      corpo.qr_codes = [{ amount: { value: t.valor }, expiration_date: `${venc}T23:59:59-03:00` }];
    } else {
      const cep = String(p.cep ?? '').replace(/\D/g, '');
      if (!p.logradouro || !p.bairro || !p.cidade || !p.uf || cep.length !== 8) throw new BadRequestException('Para boleto no PagBank, o cadastro precisa do endereço completo (rua, bairro, cidade, UF e CEP).');
      const instrucoes = cfg.multaPb > 0 || cfg.jurosMesPb > 0 ? `Após o vencimento: multa de ${(cfg.multaPb / 100).toFixed(2).replace('.', ',')}% e juros de ${(cfg.jurosMesPb / 100).toFixed(2).replace('.', ',')}% ao mês.` : 'Não receber após 60 dias do vencimento.';
      corpo.charges = [
        {
          reference_id: t.id,
          description: t.descricao.slice(0, 64),
          amount: { value: t.valor, currency: 'BRL' },
          payment_method: {
            type: 'BOLETO',
            boleto: {
              due_date: venc,
              instruction_lines: { line_1: instrucoes.slice(0, 75), line_2: 'Aritana Semijoias' },
              holder: {
                name: p.nome.slice(0, 120),
                tax_id: doc,
                email,
                address: { street: p.logradouro.slice(0, 160), number: (p.numero || 'S/N').slice(0, 20), locality: p.bairro.slice(0, 60), city: p.cidade.slice(0, 90), region: p.uf.toUpperCase(), region_code: p.uf.toUpperCase(), country: 'Brasil', postal_code: cep },
              },
            },
          },
        },
      ];
    }
    const ped = await this.api<Pedido>('POST', '/orders', corpo);
    const qr = ped.qr_codes?.[0];
    const ch = ped.charges?.[0];
    const pix = qr?.text ?? null;
    const url =
      tipo === 'PIX'
        ? qr?.links?.find((l) => /QRCODE\.PNG/i.test(l.rel ?? ''))?.href ?? null
        : ch?.links?.find((l) => /pdf/i.test(l.media ?? '') || /SELF/i.test(l.rel ?? ''))?.href ?? null;
    const anterior = t.cobrancaExternaId;
    await this.db
      .update(titulos)
      .set({ cobrancaExternaId: `${PREFIXO_PAGBANK}${ped.id}`, cobrancaTipo: tipo, cobrancaUrl: url, pixCopiaCola: pix, cobrancaValor: t.valor, cobrancaVencimento: venc })
      .where(eq(titulos.id, t.id));
    await this.auditoria.registrar({ usuarioId, acao: 'gerar_cobranca', entidade: 'titulo', entidadeId: t.id, dados: { pagbank: ped.id, tipo, anterior } });
    return { id: `${PREFIXO_PAGBANK}${ped.id}`, url, pixCopiaCola: pix, linhaDigitavel: ch?.payment_method?.boleto?.formatted_barcode ?? null, jaExistia: false, vencimento: venc, anterior };
  }

  urlWebhook() {
    const token = this.segredos.v('PAGBANK_WEBHOOK_TOKEN');
    return `${urlPublica()}/api/webhooks/pagbank${token ? `?t=${encodeURIComponent(token)}` : ''}`;
  }

  /** Cancela um boleto/Pix (pedido) que não deve mais ser pago. O Pix vence sozinho; o boleto é cancelado. */
  async cancelar(cobrancaId: string | null) {
    if (!ehPagbank(cobrancaId) || !this.cobrancaConfigurada) return;
    try {
      const ped = await this.api<Pedido>('GET', `/orders/${cobrancaId!.slice(PREFIXO_PAGBANK.length)}`);
      for (const c of ped.charges ?? []) if (c.id && ['WAITING', 'IN_ANALYSIS'].includes(String(c.status))) await this.api('POST', `/charges/${c.id}/cancel`, { amount: { value: c.amount?.value ?? 0 } });
    } catch (e) {
      this.log.warn(`Não cancelou a cobrança ${cobrancaId}: ${(e as Error).message}`);
    }
  }

  private async contaPagbank(empresaId: string) {
    const [c] = await this.db.select({ id: contas.id }).from(contas).where(and(eq(contas.empresaId, empresaId), or(ilike(contas.nome, '%pagbank%'), ilike(contas.nome, '%pagseguro%')))).limit(1);
    return c?.id ?? null;
  }

  private pago(ped: Pedido) {
    const c = (ped.charges ?? []).find((x) => String(x.status) === 'PAID');
    if (!c) return null;
    return { data: String(c.paid_at ?? hoje()).slice(0, 10), valor: c.amount?.summary?.paid ?? c.amount?.value ?? 0, forma: c.payment_method?.type === 'PIX' ? 'pix' : c.payment_method?.type === 'BOLETO' ? 'boleto' : 'pix', chargeId: c.id };
  }

  private async baixar(t: typeof titulos.$inferSelect, pg: NonNullable<ReturnType<PagBankService['pago']>>, como: string) {
    const conta = await this.contaPagbank(t.empresaId);
    const r = await this.db
      .update(titulos)
      .set({ status: 'pago', pagoEm: pg.data, valorPago: pg.valor || t.valor, contaId: conta, formaPagamento: pg.forma })
      .where(and(eq(titulos.id, t.id), inArray(titulos.status, ['aberto', 'protestado'])))
      .returning({ id: titulos.id });
    if (!r.length) return false;
    await this.auditoria.registrar({ usuarioId: null, acao: 'baixa_automatica', entidade: 'titulo', entidadeId: t.id, dados: { pagbank: pg.chargeId, valor: pg.valor, como } });
    return true;
  }

  /** Aviso do PagBank: não confia no corpo; pergunta o pedido de volta à API antes de baixar. */
  async receberWebhook(token: string | undefined, corpo: Record<string, unknown>) {
    const esperado = this.segredos.v('PAGBANK_WEBHOOK_TOKEN');
    if (esperado) {
      const a = Buffer.from(String(token ?? ''));
      const b = Buffer.from(esperado);
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Token inválido.');
    }
    const idPedido = String(corpo.id ?? '');
    if (!/^ORDE_/.test(idPedido)) return { recebido: true, resultado: 'ignorado' };
    const ped = await this.api<Pedido>('GET', `/orders/${idPedido}`);
    const pg = this.pago(ped);
    const idEvento = `pagbank:${idPedido}:${pg ? 'pago' : (ped.charges?.[0]?.status ?? 'aviso')}`;
    const ins = await this.db.insert(eventosIntegracao).values({ id: idEvento, origem: 'pagbank', tipo: pg ? 'PAID' : 'aviso', payload: corpo }).onConflictDoNothing().returning({ id: eventosIntegracao.id });
    if (!ins.length) return { recebido: true, repetido: true };
    if (!pg) return { recebido: true, resultado: 'ainda não pago' };
    const [t] = await this.db.select().from(titulos).where(eq(titulos.cobrancaExternaId, `${PREFIXO_PAGBANK}${idPedido}`));
    const resultado = !t ? 'título não encontrado' : (await this.baixar(t, pg, 'webhook')) ? 'baixado' : 'já estava baixado';
    await this.db.update(eventosIntegracao).set({ resultado }).where(eq(eventosIntegracao.id, idEvento));
    return { recebido: true, resultado, tituloId: t?.id ?? null };
  }

  /** Situação do boleto/Pix do PagBank, perguntada na hora; se já foi pago, baixa. */
  async situacao(t: typeof titulos.$inferSelect) {
    const ped = await this.api<Pedido>('GET', `/orders/${t.cobrancaExternaId!.slice(PREFIXO_PAGBANK.length)}`);
    const pg = this.pago(ped);
    const st = String(ped.charges?.[0]?.status ?? (ped.qr_codes?.length ? 'WAITING' : ''));
    const MAPA: Record<string, string> = { WAITING: 'Aguardando pagamento', PAID: 'Pago', CANCELED: 'Cancelado', DECLINED: 'Recusado', IN_ANALYSIS: 'Em análise', AUTHORIZED: 'Autorizado' };
    const baixado = pg && (t.status === 'aberto' || t.status === 'protestado') ? await this.baixar(t, pg, 'conciliacao') : false;
    return { baixado, situacao: pg ? 'PAID' : st, texto: `${pg ? 'Pago' : MAPA[st] ?? (st || 'Aguardando pagamento')} (PagBank)`, vencimento: t.cobrancaVencimento, pagoEm: pg?.data ?? null, url: t.cobrancaUrl };
  }

  /** Conferência: pergunta ao PagBank cada Pix/boleto em aberto e baixa os pagos (pega o aviso que não chegou). */
  async conferirCobrancas(limite = 300) {
    if (!this.cobrancaConfigurada) return { conferidos: 0, baixados: 0 };
    const abertos = await this.db
      .select()
      .from(titulos)
      .where(and(eq(titulos.tipo, 'receber'), inArray(titulos.status, ['aberto', 'protestado']), ilike(titulos.cobrancaExternaId, `${PREFIXO_PAGBANK}%`)))
      .limit(limite);
    let baixados = 0;
    for (const t of abertos) {
      try {
        const ped = await this.api<Pedido>('GET', `/orders/${t.cobrancaExternaId!.slice(PREFIXO_PAGBANK.length)}`);
        const pg = this.pago(ped);
        if (pg && (await this.baixar(t, pg, 'conciliacao'))) baixados++;
      } catch {
        /* segue com os outros */
      }
    }
    if (baixados) this.log.log(`Conferência das cobranças: ${baixados} título(s) baixado(s).`);
    return { conferidos: abertos.length, baixados };
  }

  // ───────────── Extrato da maquininha (EDI) ─────────────

  /**
   * Busca um dia do extrato EDI. Tenta a API atual (v3.00) e, se não responder, a anterior (2.01).
   * tipo: transacional (vendas) ou financeiro (o que foi pago na conta).
   */
  private async edi(tipo: 'transacional' | 'financeiro', data: string, paginaMax = 20) {
    const usuario = this.segredos.v('PAGBANK_EDI_USUARIO');
    const token = this.segredos.v('PAGBANK_EDI_TOKEN');
    if (!usuario || !token) throw new ServiceUnavailableException('Falta o usuário (nº do estabelecimento) e o token do extrato EDI do PagBank.');
    const auth = `Basic ${Buffer.from(`${usuario}:${token}`).toString('base64')}`;
    const linhas: LinhaEdi[] = [];
    let validado = true;
    const teste = process.env.PAGBANK_EDI_URL?.replace(/\/$/, '');
    const urls = (p: number) => teste ? [`${teste}/movement/v3.00/${tipo === 'transacional' ? 'transactional' : 'financial'}/${data}?pageNumber=${p}&pageSize=1000`, `${teste}/movement/v3.00/${tipo === 'transacional' ? 'transactional' : 'financial'}/${data}?pageNumber=${p}&pageSize=1000`] : [
      `https://edi.api.pagbank.com.br/movement/v3.00/${tipo === 'transacional' ? 'transactional' : 'financial'}/${data}?pageNumber=${p}&pageSize=1000`,
      `https://edi.api.pagseguro.com.br/edi/v1/2.01/movimentos?dataMovimento=${data}&pageNumber=${p}&pageSize=1000&tipoMovimento=${tipo === 'transacional' ? 1 : 2}`,
    ];
    let qual = 0;
    for (let p = 1; p <= paginaMax; p++) {
      let r: Response | null = null;
      for (let i = qual; i < 2; i++) {
        r = await fetch(urls(p)[i], { headers: { authorization: auth, accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
        if (r.status === 401 || r.status === 403) throw new BadRequestException('O PagBank recusou o usuário ou o token do extrato EDI.');
        if (r.ok || r.status === 204) { qual = i; break; }
      }
      if (!r || r.status === 204) break;
      if (!r.ok) throw new BadRequestException(`Extrato EDI do PagBank: erro ${r.status}.`);
      if (String(r.headers.get('validado') ?? 'TRUE').toUpperCase() === 'FALSE') validado = false;
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      const lista = (j.detalhes ?? j.content ?? j.data ?? j.items ?? j.movimentos ?? []) as LinhaEdi[];
      linhas.push(...lista);
      const pag = (j.pagination ?? j.paginacao ?? {}) as Record<string, unknown>;
      const total = Number(pag.totalPages ?? pag.total_pages ?? pag.totalPaginas ?? 1);
      if (!lista.length || p >= total) break;
    }
    return { linhas, validado };
  }

  /** Lê um campo da linha do EDI pelos nomes possíveis (snake_case da 2.01 ou camelCase da 3.00). */
  private campo(l: LinhaEdi, ...nomes: string[]) {
    for (const n of nomes) {
      const v = l[n] ?? l[n.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())];
      if (v != null && v !== '') return v;
    }
    return null;
  }
  private centavos(v: unknown) {
    if (v == null || v === '') return 0;
    const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
    return Math.round(n * 100);
  }
  private dataDe(v: unknown) {
    const s = String(v ?? '');
    const m = s.match(/(\d{4})-?(\d{2})-?(\d{2})/) ?? s.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (!m) return null;
    return m[0].includes('/') ? `${m[3]}-${m[2]}-${m[1]}` : `${m[1]}-${m[2]}-${m[3]}`;
  }

  /**
   * Sincroniza os últimos dias do extrato (padrão: 5 dias até ontem): grava os pagamentos de cartão
   * e tenta casar cada um com um "cartão a receber" em aberto.
   */
  async sincronizarEdi(de?: string, ate?: string, usuarioId: string | null = null) {
    if (!this.ediConfigurado) return { dias: 0, movimentos: 0, conciliados: 0, pendentes: 0 };
    const fim = ate ?? somarDias(hoje(), -1);
    const ini = de ?? somarDias(fim, -4);
    if (ini > fim) throw new BadRequestException('A data inicial é depois da final.');
    let dias = 0;
    let movimentos = 0;
    let conciliados = 0;
    for (let d = ini; d <= fim; d = somarDias(d, 1)) {
      if (++dias > 62) throw new BadRequestException('Busque no máximo 2 meses de cada vez.');
      const { linhas } = await this.edi('financeiro', d);
      for (const l of linhas) {
        const meio = String(this.campo(l, 'meio_pagamento', 'payment_method') ?? '');
        const codigo = String(this.campo(l, 'codigo_transacao', 'transaction_code', 'codigo_venda') ?? '');
        if (!codigo) continue;
        const parcela = Number(this.campo(l, 'parcela', 'installment') ?? 1) || 1;
        const totalParcelas = Number(this.campo(l, 'quantidade_parcela', 'installments_quantity', 'plano') ?? 1) || 1;
        const liquido = this.centavos(this.campo(l, 'valor_liquido_transacao', 'net_amount', 'valor_liquido'));
        const bruto = this.centavos(this.campo(l, 'valor_parcela', 'installment_amount')) || this.centavos(this.campo(l, 'valor_total_transacao', 'gross_amount', 'valor_original_transacao'));
        if (!bruto) continue;
        // Meio de pagamento do manual EDI: 3 = crédito, 8 = débito, 11 = Pix, 15 = débito Visa/Master (varia por versão).
        const tipoCartao = /cred|^3$/i.test(meio) ? 'credito' : /deb|^8$|^15$/i.test(meio) ? 'debito' : /pix|^11$/i.test(meio) ? 'pix' : meio || 'cartao';
        const id = `${codigo}:${parcela}`;
        const ins = await this.db
          .insert(pagbankMovimentos)
          .values({
            id,
            data: this.dataDe(this.campo(l, 'data_movimentacao', 'data_pagamento', 'payment_date')) ?? d,
            dataVenda: this.dataDe(this.campo(l, 'data_venda_ajuste', 'data_inicial_transacao', 'transaction_date', 'data_venda')),
            parcela,
            totalParcelas,
            bruto,
            liquido: liquido || bruto,
            meio: tipoCartao,
            autorizacao: String(this.campo(l, 'codigo_autorizacao', 'authorization_code') ?? '') || null,
            nsu: String(this.campo(l, 'nsu') ?? '') || null,
            dados: l,
          })
          .onConflictDoNothing()
          .returning({ id: pagbankMovimentos.id });
        if (ins.length) movimentos++;
      }
    }
    conciliados = await this.conciliarPendentes(usuarioId);
    const [{ pendentes }] = await this.db.select({ pendentes: sql<number>`count(*)::int` }).from(pagbankMovimentos).where(eq(pagbankMovimentos.status, 'pendente'));
    return { dias, movimentos, conciliados, pendentes };
  }

  /**
   * Casa os movimentos pendentes com os cartões a receber: mesma data da venda, mesma parcela e mesmo valor
   * (ou o código de autorização informado na venda). Só baixa quando há um único candidato.
   * A baixa é pelo valor cheio (a receita continua bruta) e a taxa vira despesa paga na conta do PagBank, por dia.
   */
  async conciliarPendentes(usuarioId: string | null = null) {
    const pend = await this.db.select().from(pagbankMovimentos).where(and(eq(pagbankMovimentos.status, 'pendente'), inArray(pagbankMovimentos.meio, ['credito', 'debito', 'cartao'])));
    let feitos = 0;
    const taxasPorDia = new Map<string, { empresaId: string; contaId: string | null; valor: number; qtd: number }>();
    for (const m of pend) {
      const cands = await this.db.execute<{ id: string; empresa_id: string; autorizacao: string | null }>(sql`
        select t.id, t.empresa_id, vp.autorizacao
        from titulos t
        join vendas v on v.id = t.origem_id and t.origem_tipo = 'venda'
        left join venda_pagamentos vp on vp.venda_id = v.id and vp.forma = t.forma_pagamento
        where t.tipo = 'receber' and t.status = 'aberto' and t.forma_pagamento in ('credito', 'debito')
          and abs(t.valor - ${m.bruto}) <= 1
          and coalesce(t.parcela, 1) = ${m.parcela}
          and (${m.dataVenda}::date is null or (v.criado_em at time zone 'America/Sao_Paulo')::date = ${m.dataVenda}::date)
          and (t.descricao ilike '%pagbank%' or t.descricao ilike '%pagseguro%' or t.descricao not like '% · % · %')
          and not exists (select 1 from pagbank_movimentos pm where pm.titulo_id = t.id)
        limit 5`);
      let alvo = cands.rows.length === 1 ? cands.rows[0] : null;
      if (!alvo && cands.rows.length > 1 && (m.autorizacao || m.nsu)) alvo = cands.rows.find((c) => c.autorizacao && [m.autorizacao, m.nsu].includes(c.autorizacao)) ?? null;
      if (!alvo) continue;
      const contaId = await this.contaPagbank(alvo.empresa_id);
      const ok = await this.db.transaction(async (tx) => {
        const r = await tx.update(titulos).set({ status: 'pago', pagoEm: m.data, valorPago: sql`${titulos.valor}`, contaId }).where(and(eq(titulos.id, alvo!.id), eq(titulos.status, 'aberto'))).returning({ id: titulos.id });
        if (!r.length) return false;
        await tx.update(pagbankMovimentos).set({ status: 'conciliado', tituloId: alvo!.id, conciliadoEm: new Date() }).where(eq(pagbankMovimentos.id, m.id));
        await cancelarTaxaPrevista(tx, [alvo!.id]);
        return true;
      });
      if (!ok) continue;
      feitos++;
      const taxa = m.bruto - m.liquido;
      if (taxa > 0) {
        const k = `${m.data}|${alvo.empresa_id}`;
        const g = taxasPorDia.get(k) ?? { empresaId: alvo.empresa_id, contaId, valor: 0, qtd: 0 };
        g.valor += taxa;
        g.qtd++;
        taxasPorDia.set(k, g);
      }
    }
    for (const [k, g] of taxasPorDia) {
      const data = k.split('|')[0];
      await this.db.insert(titulos).values({ empresaId: g.empresaId, tipo: 'pagar', descricao: `Taxa PagBank · ${g.qtd} recebimento(s) de cartão de ${data.split('-').reverse().join('/')}`, categoria: 'Taxas de cartão', ...(await this.plano.daChave('taxas_cartao')), valor: g.valor, vencimento: data, formaPagamento: 'debito_em_conta', status: 'pago', pagoEm: data, valorPago: g.valor, contaId: g.contaId, origemTipo: 'conciliacao_pagbank', origemId: null });
    }
    if (feitos) {
      this.log.log(`Extrato EDI: ${feitos} cartão(ões) a receber baixado(s).`);
      await this.auditoria.registrar({ usuarioId, acao: 'conciliar', entidade: 'pagbank', entidadeId: null, dados: { feitos } });
    }
    return feitos;
  }

  async movimentos(status?: string) {
    return this.db
      .select({ m: pagbankMovimentos, titulo: titulos.descricao })
      .from(pagbankMovimentos)
      .leftJoin(titulos, eq(titulos.id, pagbankMovimentos.tituloId))
      .where(status ? eq(pagbankMovimentos.status, status) : undefined)
      .orderBy(sql`${pagbankMovimentos.data} desc`)
      .limit(500);
  }

  /** Casa à mão um movimento com um título de cartão (quando a regra automática não achou um único). */
  async casarManual(movimentoId: string, tituloId: string | null, usuarioId: string) {
    const [m] = await this.db.select().from(pagbankMovimentos).where(eq(pagbankMovimentos.id, movimentoId));
    if (!m || m.status !== 'pendente') throw new BadRequestException('Movimento não encontrado ou já resolvido.');
    if (!tituloId) {
      await this.db.update(pagbankMovimentos).set({ status: 'ignorado', conciliadoEm: new Date() }).where(eq(pagbankMovimentos.id, m.id));
      await this.auditoria.registrar({ usuarioId, acao: 'ignorar', entidade: 'pagbank', entidadeId: null, dados: { movimento: m.id } });
      return { ok: true };
    }
    const [t] = await this.db.select().from(titulos).where(eq(titulos.id, tituloId));
    if (!t || t.tipo !== 'receber' || t.status !== 'aberto') throw new BadRequestException('Escolha um título a receber em aberto.');
    const contaId = await this.contaPagbank(t.empresaId);
    await this.db.transaction(async (tx) => {
      await tx.update(titulos).set({ status: 'pago', pagoEm: m.data, valorPago: t.valor, contaId }).where(eq(titulos.id, t.id));
      await tx.update(pagbankMovimentos).set({ status: 'conciliado', tituloId: t.id, conciliadoEm: new Date() }).where(eq(pagbankMovimentos.id, m.id));
      await cancelarTaxaPrevista(tx, [t.id]);
      const taxa = t.valor - m.liquido;
      if (taxa > 0) await tx.insert(titulos).values({ empresaId: t.empresaId, tipo: 'pagar', descricao: `Taxa PagBank · ${t.descricao}`.slice(0, 200), categoria: 'Taxas de cartão', ...(await this.plano.daChave('taxas_cartao')), valor: taxa, vencimento: m.data, formaPagamento: 'debito_em_conta', status: 'pago', pagoEm: m.data, valorPago: taxa, contaId, origemTipo: 'conciliacao_pagbank', origemId: null });
    });
    await this.auditoria.registrar({ usuarioId, acao: 'conciliar', entidade: 'titulo', entidadeId: t.id, dados: { pagbank: m.id } });
    return { ok: true };
  }
}
