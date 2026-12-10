import { BadRequestException, Inject, Injectable, Logger, type OnApplicationBootstrap, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { and, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { CobrancaConfigService } from '../cobranca/cobranca-config.service';
import { SegredosService } from '../segredos/segredos.service';
import { configuracoes, contas, creditos, eventosIntegracao, maletas, pessoas, titulos } from '../db/schema';
import { hoje } from '../maletas/maletas.service';
import { ehPagbank, PagBankService } from './pagbank.service';

/**
 * Asaas: boletos e Pix da matriz.
 *   ASAAS_API_KEY        chave da conta (Integrações › Chave de API, no painel do Asaas)
 *   ASAAS_URL            https://api-sandbox.asaas.com/v3 para testes; https://api.asaas.com/v3 em produção
 *   ASAAS_WEBHOOK_TOKEN  token que o Asaas envia no cabeçalho asaas-access-token dos avisos
 * O webhook deve apontar para https://<domínio>/api/webhooks/asaas com os eventos de cobrança.
 */
@Injectable()
export class AsaasService implements OnApplicationBootstrap {
  private readonly log = new Logger('Asaas');
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditoria: AuditoriaService,
    private readonly config: CobrancaConfigService,
    private readonly segredos: SegredosService,
    private readonly pagbank: PagBankService,
  ) {}

  onApplicationBootstrap() {
    setTimeout(() => void this.desligarNotificacoesDosClientes().catch((e) => this.log.warn(`Notificações do Asaas: ${(e as Error).message}`)), 20_000).unref();
    if (process.env.COBRANCA_AUTOMATICA !== '0') {
      setTimeout(() => void this.conciliar().catch((e) => this.log.warn(`Conferência com o Asaas: ${(e as Error).message}`)), 60_000).unref();
      setInterval(() => void this.conciliar().catch((e) => this.log.warn(`Conferência com o Asaas: ${(e as Error).message}`)), 3 * 3600_000).unref();
    }
  }

  /**
   * Desliga (uma vez) as notificações automáticas do Asaas (SMS, e-mail, WhatsApp) de todos os clientes já
   * cadastrados lá. Os novos já nascem com elas desligadas.
   */
  async desligarNotificacoesDosClientes(forcar = false) {
    if (!this.configurado) return { atualizados: 0, falhas: 0 };
    const chave = `asaas_notificacoes_desligadas:${this.ambiente}`;
    if (!forcar) {
      const [c] = await this.db.select().from(configuracoes).where(eq(configuracoes.chave, chave));
      if (c) return { atualizados: 0, falhas: 0 };
    }
    const lista = await this.db.select({ id: pessoas.asaasClienteId }).from(pessoas).where(sql`${pessoas.asaasClienteId} is not null`);
    let atualizados = 0;
    let falhas = 0;
    for (const p of lista) {
      try {
        await this.chamar('PUT', `/customers/${p.id}`, { notificationDisabled: true });
        atualizados++;
      } catch (e) {
        falhas++;
        this.log.warn(`Cliente ${p.id}: notificações não desligadas: ${(e as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    await this.db.insert(configuracoes).values({ chave, valor: { em: new Date().toISOString(), atualizados, falhas } }).onConflictDoUpdate({ target: configuracoes.chave, set: { valor: { em: new Date().toISOString(), atualizados, falhas }, atualizadoEm: new Date() } });
    this.log.log(`Notificações automáticas do Asaas desligadas em ${atualizados} cliente(s) (${falhas} falha(s)).`);
    return { atualizados, falhas };
  }

  get configurado() {
    return !!this.segredos.v('ASAAS_API_KEY');
  }
  get ambiente() {
    return /\/\/api\.asaas\.com/.test(this.url) ? 'produção' : 'testes (sandbox)';
  }
  private get url() {
    // Ambiente escolhido na tela; sem escolha, o ASAAS_URL do servidor (os testes usam um simulador).
    if (this.segredos.origem('ASAAS_AMBIENTE') === 'tela') return this.segredos.v('ASAAS_AMBIENTE') === 'producao' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
    return (process.env.ASAAS_URL ?? 'https://api-sandbox.asaas.com/v3').replace(/\/$/, '');
  }

  /** Teste de conexão para a tela de integrações (só lê; não cria nada). */
  async testar() {
    await this.chamar('GET', '/customers?limit=1');
    return { ok: true, mensagem: `Conectado ao Asaas (${this.ambiente}).` };
  }

  async chamar<T>(metodo: string, caminho: string, corpo?: unknown): Promise<T> {
    if (!this.configurado) throw new ServiceUnavailableException('O Asaas ainda não foi ligado: falta a chave da API da Aritana.');
    const r = await fetch(this.url + caminho, {
      method: metodo,
      headers: {
        access_token: this.segredos.v('ASAAS_API_KEY')!,
        'content-type': 'application/json',
        'user-agent': 'PlataformaAritana',
      },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const j = (await r.json().catch(() => ({}))) as {
      errors?: { description: string }[];
    } & T;
    if (!r.ok) {
      this.log.error(`${metodo} ${caminho} → ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
      throw new BadRequestException(`Asaas: ${j.errors?.map((e) => e.description).join(' ') || `erro ${r.status}`}`);
    }
    return j;
  }

  /**
   * Cria (uma vez) a pessoa como cliente no Asaas. Com `atualizar`, manda de novo nome, e-mail, celular e endereço
   * do cadastro (o boleto novo sai com os dados de hoje, e os avisos do Asaas vão para o contato certo).
   */
  async clienteAsaas(pessoaId: string, atualizar = false) {
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, pessoaId));
    if (!p) throw new BadRequestException('Pessoa não encontrada.');
    if (!p.documento && !p.asaasClienteId) throw new BadRequestException('Para gerar boleto ou Pix, o cadastro precisa ter CPF ou CNPJ.');
    const dados = {
      name: p.nome,
      cpfCnpj: p.documento ?? undefined,
      email: p.email ?? undefined,
      mobilePhone: p.telefone1 ?? undefined,
      postalCode: p.cep ?? undefined,
      address: p.logradouro ?? undefined,
      addressNumber: p.numero ?? undefined,
      province: p.bairro ?? undefined,
      externalReference: p.id,
      // Sem SMS/e-mail/WhatsApp automáticos do Asaas: quem avisa a cliente é a Aritana.
      notificationDisabled: true,
    };
    if (p.asaasClienteId) {
      if (atualizar) await this.chamar('PUT', `/customers/${p.asaasClienteId}`, dados).catch((e) => this.log.warn(`Cadastro do cliente ${p.asaasClienteId} não atualizado no Asaas: ${(e as Error).message}`));
      return p.asaasClienteId;
    }
    const c = await this.chamar<{ id: string }>('POST', '/customers', dados);
    await this.db.update(pessoas).set({ asaasClienteId: c.id }).where(eq(pessoas.id, p.id));
    return c.id;
  }

  /**
   * Abre uma subconta Asaas (modelo padrão) em nome da pessoa, a pedido dela. O Asaas manda um e-mail para ela definir
   * a senha e enviar documento e selfie na tela dele. Daqui só guardamos o Wallet ID (que o split usa): a chave de API
   * da subconta vem uma única vez na resposta e é descartada de propósito.
   */
  async criarSubconta(pessoaId: string, renda: number, usuarioId: string | null) {
    const [p] = await this.db.select().from(pessoas).where(eq(pessoas.id, pessoaId));
    if (!p) throw new BadRequestException('Pessoa não encontrada.');
    if (p.asaasWalletId) throw new BadRequestException('Você já tem uma carteira Asaas ligada ao cadastro.');
    const doc = (p.documento ?? '').replace(/\D/g, '');
    const pf = doc.length === 11;
    if (!pf && doc.length !== 14) throw new BadRequestException('O cadastro precisa ter CPF ou CNPJ. Fale com a Aritana.');
    const falta = [
      !p.email && 'e-mail',
      !p.telefone1 && 'celular',
      !p.cep && 'CEP',
      !p.logradouro && 'rua',
      !p.numero && 'número',
      !p.bairro && 'bairro',
      pf && !p.nascimento && 'data de nascimento',
    ].filter(Boolean);
    if (falta.length) throw new BadRequestException(`Complete o cadastro antes de abrir a conta: falta ${falta.join(', ')}.`);
    if (!(renda > 0)) throw new BadRequestException('Informe a renda mensal aproximada.');
    const r = await this.chamar<{ id?: string; walletId?: string }>('POST', '/accounts', {
      name: p.nome,
      email: p.email,
      cpfCnpj: doc,
      mobilePhone: (p.telefone1 ?? '').replace(/\D/g, ''),
      incomeValue: renda,
      address: p.logradouro,
      addressNumber: p.numero,
      ...(p.complemento ? { complement: p.complemento } : {}),
      province: p.bairro,
      postalCode: (p.cep ?? '').replace(/\D/g, ''),
      ...(pf ? { birthDate: p.nascimento } : { companyType: 'MEI' }),
    });
    if (!r.walletId) throw new BadRequestException('O Asaas não devolveu a carteira da conta. Tente de novo ou fale com a Aritana.');
    await this.db.update(pessoas).set({ asaasWalletId: r.walletId, asaasContaId: r.id ?? null, asaasContaStatus: 'criada', asaasContaCriadaEm: new Date(), atualizadoEm: new Date() }).where(eq(pessoas.id, p.id));
    await this.auditoria.registrar({ usuarioId, acao: 'abrir_conta_asaas', entidade: 'pessoa', entidadeId: p.id, dados: { walletId: r.walletId } });
    return { walletId: r.walletId, status: 'criada' as const };
  }

  /** Apaga a cobrança no Asaas e diz se conseguiu (já apagada lá conta como apagada). */
  async apagarCobranca(cobrancaId: string): Promise<{ ok: boolean; erro?: string }> {
    if (ehPagbank(cobrancaId)) { await this.pagbank.cancelar(cobrancaId); return { ok: true }; }
    if (!this.configurado) return { ok: false, erro: 'Asaas não configurado' };
    try {
      await this.chamar('DELETE', `/payments/${cobrancaId}`);
      return { ok: true };
    } catch (e) {
      const msg = (e as Error).message;
      if (/404|not found|não encontrad|removed|removid/i.test(msg)) return { ok: true };
      return { ok: false, erro: msg.slice(0, 200) };
    }
  }

  /** Título cancelado: apaga a cobrança no Asaas para a pessoa não pagar algo que não deve. */
  async cancelarCobranca(cobrancaId: string | null) {
    if (ehPagbank(cobrancaId)) return this.pagbank.cancelar(cobrancaId);
    if (!cobrancaId || !this.configurado) return;
    await this.chamar('DELETE', `/payments/${cobrancaId}`).catch((e) => this.log.warn(`Não apagou a cobrança ${cobrancaId}: ${(e as Error).message}`));
  }

  /** Pago fora do Asaas (dinheiro, maquininha): avisa o Asaas para não cobrar de novo. */
  async informarPagamentoManual(cobrancaId: string | null, data: string, valor: number) {
    // PagBank não tem "recebido em dinheiro": cancela o boleto para ninguém pagar de novo (o Pix vence sozinho).
    if (ehPagbank(cobrancaId)) return this.pagbank.cancelar(cobrancaId);
    if (!cobrancaId || !this.configurado) return;
    await this.chamar('POST', `/payments/${cobrancaId}/receiveInCash`, {
      paymentDate: data,
      value: valor / 100,
      notifyCustomer: false,
    }).catch((e) => this.log.warn(`Não informou o pagamento manual da cobrança ${cobrancaId}: ${(e as Error).message}`));
  }

  /**
   * Gera boleto ou Pix para um título a receber.
   * `nova`: emite outra (segunda via, novo vencimento, valor com encargos) e apaga a anterior no Asaas.
   * O título passa a apontar só para a cobrança nova: é ela que aparece na ficha, no portal e nas mensagens.
   */
  async cobrar(tituloId: string, tipo: 'BOLETO' | 'PIX', usuarioId: string | null, nova?: { valor: number; vencimento: string }, opcoes?: { vencimento?: string; split?: { walletId: string; percentualValue: number }[] }) {
    const [t] = await this.db.select().from(titulos).where(eq(titulos.id, tituloId));
    if (!t) throw new BadRequestException('Título não encontrado.');
    if (t.tipo !== 'receber' || (t.status !== 'aberto' && t.status !== 'protestado')) throw new BadRequestException('Só títulos a receber em aberto podem ser cobrados.');
    if (!t.pessoaId) throw new BadRequestException('O título não tem pagador.');
    if (t.formaPagamento === 'debito' || t.formaPagamento === 'credito') throw new BadRequestException('Título de cartão é pago pela maquininha; não gera boleto nem Pix.');
    if (opcoes?.vencimento && opcoes.vencimento < hoje()) throw new BadRequestException('O vencimento não pode ser antes de hoje.');
    if (t.cobrancaExternaId && !nova)
      return {
        id: t.cobrancaExternaId,
        url: t.cobrancaUrl,
        pixCopiaCola: t.pixCopiaCola,
        jaExistia: true,
        vencimento: t.cobrancaVencimento ?? t.vencimento,
      };
    const customer = await this.clienteAsaas(t.pessoaId, !!nova);
    // Multa e juros da configuração de cobrança: o Asaas calcula se a pessoa pagar depois do vencimento.
    const cfg = await this.config.obter();
    const encargos = cfg.multaPb > 0 || cfg.jurosMesPb > 0 ? cfg : null;
    const venc = nova ? nova.vencimento : opcoes?.vencimento ?? (t.vencimento < hoje() ? hoje() : t.vencimento);
    const valor = nova ? nova.valor : t.valor;
    const pg = await this.chamar<{
      id: string;
      invoiceUrl?: string;
      bankSlipUrl?: string;
    }>('POST', '/payments', {
      customer,
      billingType: tipo,
      value: valor / 100,
      dueDate: venc,
      description: t.descricao.slice(0, 500),
      externalReference: t.id,
      ...(opcoes?.split?.length ? { split: opcoes.split } : {}),
      ...(encargos
        ? {
            fine: { value: encargos.multaPb / 100 },
            interest: { value: encargos.jurosMesPb / 100 },
          }
        : {}),
    });
    let pix: string | null = null;
    if (tipo === 'PIX') {
      const q = await this.chamar<{ payload?: string }>('GET', `/payments/${pg.id}/pixQrCode`).catch(() => ({ payload: undefined }));
      pix = q.payload ?? null;
    }
    const url = pg.invoiceUrl ?? pg.bankSlipUrl ?? null;
    await this.db
      .update(titulos)
      .set({
        cobrancaExternaId: pg.id,
        cobrancaTipo: tipo,
        cobrancaUrl: url,
        pixCopiaCola: pix,
        cobrancaValor: valor,
        cobrancaVencimento: venc,
      })
      .where(eq(titulos.id, t.id));
    // A anterior deixa de valer: apaga no Asaas para ninguém pagar duas vezes.
    if (nova && t.cobrancaExternaId && t.cobrancaExternaId !== pg.id) await this.cancelarCobranca(t.cobrancaExternaId);
    await this.auditoria.registrar({
      usuarioId,
      acao: 'gerar_cobranca',
      entidade: 'titulo',
      entidadeId: t.id,
      dados: { asaas: pg.id, tipo, ...(nova ? { segundaVia: true, anterior: t.cobrancaExternaId, valor, vencimento: venc } : {}) },
    });
    return { id: pg.id, url, pixCopiaCola: pix, jaExistia: false, vencimento: venc };
  }

  /** Situação atual do boleto/Pix do título, perguntada ao Asaas na hora. */
  /** Dá baixa no título pago no Asaas (pelo aviso ou pela conferência). Devolve se baixou. */
  private async baixarPago(t: typeof titulos.$inferSelect, p: Record<string, unknown>, como: 'webhook' | 'conciliacao') {
    const [contaAsaas] = await this.db.select({ id: contas.id }).from(contas).where(and(eq(contas.empresaId, t.empresaId), ilike(contas.nome, '%asaas%'))).limit(1);
    const data = String(p.paymentDate ?? p.clientPaymentDate ?? p.confirmedDate ?? hoje()).slice(0, 10);
    const valor = Math.round(Number(p.value ?? t.valor / 100) * 100);
    const forma = p.billingType === 'PIX' || t.cobrancaTipo === 'PIX' ? 'pix' : p.billingType === 'CREDIT_CARD' ? 'credito' : 'boleto';
    const r = await this.db
      .update(titulos)
      .set({ status: 'pago', pagoEm: data, valorPago: valor, contaId: contaAsaas?.id ?? null, formaPagamento: forma })
      .where(and(eq(titulos.id, t.id), inArray(titulos.status, ['aberto', 'protestado'])))
      .returning({ id: titulos.id });
    if (!r.length) return false;
    await this.auditoria.registrar({ usuarioId: null, acao: 'baixa_automatica', entidade: 'titulo', entidadeId: t.id, dados: { asaas: p.id, valor, como } });
    return true;
  }

  /**
   * Conferência com o Asaas: pergunta a situação de cada boleto/Pix em aberto no sistema e baixa o que já foi pago.
   * Pega o que o aviso (webhook) perdeu: cobrança paga antes de o título existir aqui (ex.: veio do Jueri depois),
   * aviso que não chegou ou webhook apontando para outro sistema. Roda sozinha a cada 3 horas e por botão.
   */
  async conciliar(limite = 500) {
    if (!this.configurado) return { conferidos: 0, baixados: 0, erros: 0, itens: [] as { tituloId: string; descricao: string; valor: number; pagoEm: string }[] };
    const abertos = await this.db
      .select()
      .from(titulos)
      .where(and(eq(titulos.tipo, 'receber'), inArray(titulos.status, ['aberto', 'protestado']), sql`${titulos.cobrancaExternaId} is not null and ${titulos.cobrancaExternaId} not like 'pagbank:%'`))
      .orderBy(titulos.vencimento)
      .limit(limite);
    let baixados = 0;
    let erros = 0;
    const itens: { tituloId: string; descricao: string; valor: number; pagoEm: string }[] = [];
    for (const t of abertos) {
      try {
        const pg = await this.chamar<Record<string, unknown>>('GET', `/payments/${t.cobrancaExternaId}`);
        if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(String(pg.status)) && !pg.deleted) {
          if (await this.baixarPago(t, pg, 'conciliacao')) {
            baixados++;
            itens.push({ tituloId: t.id, descricao: t.descricao, valor: Math.round(Number(pg.value ?? t.valor / 100) * 100), pagoEm: String(pg.paymentDate ?? pg.clientPaymentDate ?? '').slice(0, 10) });
          }
        }
      } catch {
        erros++;
      }
    }
    if (baixados) this.log.log(`Conferência com o Asaas: ${baixados} título(s) baixado(s).`);
    return { conferidos: abertos.length, baixados, erros, itens };
  }

  async situacaoCobranca(tituloId: string) {
    const [t] = await this.db.select().from(titulos).where(eq(titulos.id, tituloId));
    if (!t) throw new BadRequestException('Título não encontrado.');
    if (!t.cobrancaExternaId) return { situacao: 'sem_boleto', texto: 'Sem boleto emitido' };
    if (ehPagbank(t.cobrancaExternaId)) return this.pagbank.situacao(t);
    const pg = await this.chamar<{ status?: string; deleted?: boolean; dueDate?: string; value?: number; paymentDate?: string | null; invoiceUrl?: string }>('GET', `/payments/${t.cobrancaExternaId}`);
    const MAPA: Record<string, string> = {
      PENDING: 'Aguardando pagamento',
      OVERDUE: 'Vencido',
      RECEIVED: 'Pago',
      CONFIRMED: 'Pago (confirmado)',
      RECEIVED_IN_CASH: 'Pago em dinheiro',
      REFUNDED: 'Estornado',
      REFUND_REQUESTED: 'Estorno pedido',
      CHARGEBACK_REQUESTED: 'Contestação no cartão',
      AWAITING_RISK_ANALYSIS: 'Em análise',
    };
    const status = pg.deleted ? 'DELETED' : (pg.status ?? 'PENDING');
    // Pago no Asaas e ainda aberto aqui (o aviso não chegou): já baixa.
    const baixado = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(status) && (t.status === 'aberto' || t.status === 'protestado') ? await this.baixarPago(t, pg as Record<string, unknown>, 'conciliacao') : false;
    return { baixado, situacao: status, texto: pg.deleted ? 'Cancelado no Asaas' : MAPA[status] ?? status, vencimento: pg.dueDate ?? t.cobrancaVencimento, pagoEm: pg.paymentDate ?? null, url: pg.invoiceUrl ?? t.cobrancaUrl };
  }

  /**
   * Boleto de garantia da maleta (no lugar da promissória): valor da maleta, vence no acerto.
   * Não vira título a receber (não é dívida ainda); é cancelado no acerto. Se ela pagar, vira crédito.
   */
  async boletoGarantiaMaleta(maletaId: string, usuarioId: string) {
    if (!this.configurado) throw new BadRequestException('Asaas não configurado: configure em Configurações › Integrações.');
    const [m] = await this.db.select().from(maletas).where(eq(maletas.id, maletaId));
    if (!m) throw new BadRequestException('Maleta não encontrada.');
    if (m.status !== 'aberta') throw new BadRequestException(`Esta maleta está ${m.status}.`);
    const [{ valor }] = (
      await this.db.execute<{ valor: number }>(sql`
        select coalesce(sum((i.enviada - i.vendida - i.devolvida - i.perdida) * i.preco), 0)::int as valor
        from maleta_itens i where i.maleta_id = ${maletaId}`)
    ).rows;
    if (valor <= 0) throw new BadRequestException('A maleta está sem peças.');
    const venc = m.dataLimite > hoje() ? m.dataLimite : hoje();
    if (m.garantiaCobrancaId && !m.garantiaPagaEm && m.garantiaValor === valor && m.garantiaVencimento === venc)
      return { id: m.garantiaCobrancaId, url: m.garantiaUrl, linha: m.garantiaLinha, valor, vencimento: venc, jaExistia: true };
    const customer = await this.clienteAsaas(m.representanteId, false);
    const pg = await this.chamar<{ id: string; invoiceUrl?: string; bankSlipUrl?: string }>('POST', '/payments', {
      customer,
      billingType: 'BOLETO',
      value: valor / 100,
      dueDate: venc,
      description: `Garantia da maleta nº ${m.numero} (consignado). Será cancelado no acerto.`,
      externalReference: `maleta-garantia:${m.id}`,
    });
    const linha = await this.chamar<{ identificationField?: string }>('GET', `/payments/${pg.id}/identificationField`).then((r) => r.identificationField ?? null).catch(() => null);
    const url = pg.bankSlipUrl ?? pg.invoiceUrl ?? null;
    await this.db.update(maletas).set({ garantiaCobrancaId: pg.id, garantiaUrl: url, garantiaLinha: linha, garantiaValor: valor, garantiaVencimento: venc, garantiaPagaEm: null }).where(eq(maletas.id, m.id));
    if (m.garantiaCobrancaId && !m.garantiaPagaEm && m.garantiaCobrancaId !== pg.id) await this.cancelarCobranca(m.garantiaCobrancaId);
    await this.auditoria.registrar({ usuarioId, acao: 'gerar_cobranca', entidade: 'maleta', entidadeId: m.id, dados: { asaas: pg.id, tipo: 'BOLETO', garantia: true, valor, vencimento: venc } });
    return { id: pg.id, url, linha, valor, vencimento: venc, jaExistia: false };
  }

  /** Boleto da pré-baixa (valor calculado fora: vendidas lançadas menos a comissão), vence no acerto. */
  async boletoPrebaixaMaleta(maletaId: string, valor: number, usuarioId: string | null) {
    if (!this.configurado) throw new BadRequestException('Asaas não configurado: configure em Configurações › Integrações.');
    const [m] = await this.db.select().from(maletas).where(eq(maletas.id, maletaId));
    if (!m) throw new BadRequestException('Maleta não encontrada.');
    if (m.status !== 'aberta') throw new BadRequestException(`Este pedido está ${m.status}.`);
    if (valor < 500) throw new BadRequestException('Valor da pré-baixa abaixo do mínimo do boleto (R$ 5,00).');
    const venc = m.dataLimite > hoje() ? m.dataLimite : hoje();
    if (m.prebaixaCobrancaId && !m.prebaixaPagaEm && m.prebaixaValor === valor && m.prebaixaVencimento === venc)
      return { id: m.prebaixaCobrancaId, url: m.prebaixaUrl, valor, vencimento: venc, jaExistia: true };
    const customer = await this.clienteAsaas(m.representanteId, false);
    const pg = await this.chamar<{ id: string; invoiceUrl?: string; bankSlipUrl?: string }>('POST', '/payments', {
      customer,
      billingType: 'BOLETO',
      value: valor / 100,
      dueDate: venc,
      description: `Pré-baixa do pedido nº ${m.numero} (vendas lançadas, já com a comissão). Vira crédito no acerto.`,
      externalReference: `maleta-prebaixa:${m.id}`,
    });
    const url = pg.invoiceUrl ?? pg.bankSlipUrl ?? null;
    await this.db.update(maletas).set({ prebaixaCobrancaId: pg.id, prebaixaUrl: url, prebaixaValor: valor, prebaixaVencimento: venc, prebaixaBoletoEm: new Date(), prebaixaPagaEm: null }).where(eq(maletas.id, m.id));
    if (m.prebaixaCobrancaId && !m.prebaixaPagaEm && m.prebaixaCobrancaId !== pg.id) await this.cancelarCobranca(m.prebaixaCobrancaId).catch(() => undefined);
    await this.auditoria.registrar({ usuarioId, acao: 'gerar_cobranca', entidade: 'maleta', entidadeId: m.id, dados: { asaas: pg.id, tipo: 'BOLETO', prebaixa: true, valor, vencimento: venc } });
    return { id: pg.id, url, valor, vencimento: venc, jaExistia: false };
  }

  /** Acerto ou cancelamento: o boleto da pré-baixa não pago deixa de valer. */
  async cancelarPrebaixaMaleta(maletaId: string) {
    const [m] = await this.db.select({ id: maletas.prebaixaCobrancaId, paga: maletas.prebaixaPagaEm }).from(maletas).where(eq(maletas.id, maletaId));
    if (!m?.id || m.paga) return;
    await this.cancelarCobranca(m.id);
    await this.db.update(maletas).set({ prebaixaCobrancaId: null, prebaixaUrl: null, prebaixaValor: null, prebaixaVencimento: null }).where(eq(maletas.id, maletaId));
  }

  /** Acerto ou cancelamento da maleta: o boleto de garantia deixa de valer. */
  async cancelarGarantiaMaleta(maletaId: string) {
    const [m] = await this.db.select({ id: maletas.garantiaCobrancaId, paga: maletas.garantiaPagaEm }).from(maletas).where(eq(maletas.id, maletaId));
    if (!m?.id || m.paga) return;
    await this.cancelarCobranca(m.id);
    await this.db.update(maletas).set({ garantiaCobrancaId: null, garantiaUrl: null, garantiaLinha: null, garantiaValor: null, garantiaVencimento: null }).where(eq(maletas.id, maletaId));
  }

  /**
   * Aviso de pagamento do Asaas. Valida o token, guarda o evento (para não processar duas vezes)
   * e dá baixa no título correspondente.
   */
  async receberWebhook(token: string | undefined, evento: { id?: string; event?: string; payment?: Record<string, unknown> }) {
    const esperado = this.segredos.v('ASAAS_WEBHOOK_TOKEN');
    if (!esperado) throw new ServiceUnavailableException('Webhook do Asaas não configurado.');
    const a = Buffer.from(String(token ?? ''));
    const b = Buffer.from(esperado);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Token inválido.');
    const idEvento = String(evento.id ?? `${evento.event}:${evento.payment?.id}`);
    const inserido = await this.db
      .insert(eventosIntegracao)
      .values({
        id: `asaas:${idEvento}`,
        origem: 'asaas',
        tipo: String(evento.event ?? ''),
        payload: evento,
      })
      .onConflictDoNothing()
      .returning({ id: eventosIntegracao.id });
    if (!inserido.length) return { recebido: true, repetido: true };

    let resultado = 'ignorado';
    try {
      if (evento.event === 'PAYMENT_RECEIVED' || evento.event === 'PAYMENT_CONFIRMED') {
        const p = evento.payment ?? {};
        const ref = String(p.externalReference ?? '');
        if (ref.startsWith('maleta-prebaixa:')) {
          // Pagou o boleto da pré-baixa: vira crédito dela (usado no acerto) e o pedido fica marcado para baixar.
          const [m] = await this.db.select().from(maletas).where(eq(maletas.id, ref.slice('maleta-prebaixa:'.length)));
          if (m && !m.prebaixaPagaEm) {
            const data = String(p.paymentDate ?? p.clientPaymentDate ?? p.confirmedDate ?? hoje()).slice(0, 10);
            const valor = Math.round(Number(p.value ?? 0) * 100);
            await this.db.update(maletas).set({ prebaixaPagaEm: data }).where(eq(maletas.id, m.id));
            await this.db.insert(creditos).values({ pessoaId: m.representanteId, valor, descricao: `Pagou o boleto da pré-baixa do pedido nº ${m.numero}`, origemTipo: 'prebaixa_maleta', origemId: m.id, usuarioId: null });
            await this.auditoria.registrar({ usuarioId: null, acao: 'baixa_automatica', entidade: 'maleta', entidadeId: m.id, dados: { asaas: p.id, valor, prebaixa: true } });
            resultado = 'pré-baixa paga: virou crédito';
          } else resultado = 'pré-baixa já registrada';
        } else if (ref.startsWith('maleta-garantia:')) {
          // Pagou o boleto de garantia: vira crédito dela (usado no acerto) e a maleta registra que foi pago.
          const [m] = await this.db.select().from(maletas).where(eq(maletas.id, ref.slice('maleta-garantia:'.length)));
          if (m && !m.garantiaPagaEm) {
            const data = String(p.paymentDate ?? p.clientPaymentDate ?? p.confirmedDate ?? hoje()).slice(0, 10);
            const valor = Math.round(Number(p.value ?? 0) * 100);
            await this.db.update(maletas).set({ garantiaPagaEm: data }).where(eq(maletas.id, m.id));
            await this.db.insert(creditos).values({ pessoaId: m.representanteId, valor, descricao: `Pagou o boleto de garantia da maleta nº ${m.numero}`, origemTipo: 'garantia_maleta', origemId: m.id, usuarioId: null });
            await this.auditoria.registrar({ usuarioId: null, acao: 'baixa_automatica', entidade: 'maleta', entidadeId: m.id, dados: { asaas: p.id, valor, garantia: true } });
            resultado = 'garantia paga: virou crédito';
          } else resultado = 'garantia já registrada';
        } else {
        const [t] = await this.db
          .select()
          .from(titulos)
          .where(or(eq(titulos.cobrancaExternaId, String(p.id ?? '')), eq(titulos.id, isUuid(p.externalReference) ? String(p.externalReference) : '00000000-0000-0000-0000-000000000000')));
        if (!t) resultado = 'título não encontrado';
        else if (t.status !== 'aberto' && t.status !== 'protestado') resultado = `título já ${t.status}`;
        else resultado = (await this.baixarPago(t, p, 'webhook')) ? 'baixado' : 'título já baixado';
        }
      }
    } catch (e) {
      // Sem registrar o evento como processado: o Asaas tenta de novo e a baixa não se perde.
      await this.db.delete(eventosIntegracao).where(eq(eventosIntegracao.id, `asaas:${idEvento}`));
      throw e;
    }
    await this.db
      .update(eventosIntegracao)
      .set({ resultado })
      .where(eq(eventosIntegracao.id, `asaas:${idEvento}`));
    return { recebido: true, resultado };
  }
}

const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
