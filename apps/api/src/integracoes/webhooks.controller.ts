import { Body, Controller, Headers, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Permissao, Publico, Usuario, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { AsaasService } from './asaas.service';
import { PagBankService } from './pagbank.service';
import { PixRecebidosService } from '../financeiro/pix-recebidos.service';
import { ConsultoraService } from '../portal/consultora.service';

@Controller()
export class WebhooksController {
  constructor(private readonly pagbank: PagBankService, private readonly asaas: AsaasService, private readonly pix: PixRecebidosService, private readonly consultora: ConsultoraService) {}

  /** Endereço cadastrado no Asaas para avisar pagamentos. */
  @Publico()
  @Post('webhooks/asaas')
  @HttpCode(200)
  async asaasWebhook(@Headers('asaas-access-token') token: string | undefined, @Body() body: Record<string, unknown>) {
    const r = await this.asaas.receberWebhook(token, body as never);
    // Pix direto na chave (não é de título do sistema): entra na lista de Pix recebidos e casa com o comprovante da IA.
    const ev = String(body.event ?? '');
    if (r.resultado === 'título não encontrado' && (ev === 'PAYMENT_RECEIVED' || ev === 'PAYMENT_CONFIRMED') && body.payment)
      await this.pix.doWebhook(body.payment as Record<string, unknown>).catch(() => undefined);
    // Boleto de cobrança passada pela consultora: marca a parcela e, sem split, credita a parte dela.
    const ref = String((body.payment as Record<string, unknown> | undefined)?.externalReference ?? '');
    if (r.resultado === 'baixado' && /^[0-9a-f-]{36}$/i.test(ref)) await this.consultora.aoPagarTitulo(ref).catch(() => undefined);
    return r;
  }

  /** Gera boleto ou Pix de um título a receber. */
  @Post('financeiro/titulos/:id/cobranca')
  @Permissao('financeiro', 'editar')
  cobrar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { tipo, vencimento, banco } = validar(z.object({ tipo: z.enum(['BOLETO', 'PIX']), vencimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data de vencimento inválida').optional(), banco: z.enum(['asaas', 'pagbank']).optional() }), body);
    if (banco === 'pagbank') return this.emitirPagbank(id, tipo, u.id, vencimento);
    return this.asaas.cobrar(id, tipo, u.id, undefined, { vencimento });
  }

  private async emitirPagbank(id: string, tipo: 'BOLETO' | 'PIX', usuarioId: string, vencimento?: string) {
    const r = await this.pagbank.cobrar(id, tipo, usuarioId, { vencimento });
    // A cobrança anterior (Asaas ou PagBank) deixa de valer: cancela para ninguém pagar duas vezes.
    if (r.anterior && r.anterior !== r.id) await this.asaas.cancelarCobranca(r.anterior);
    return r;
  }

  /** Quais bancos podem emitir boleto/Pix agora, e qual vem marcado. */
  @Get('financeiro/bancos-cobranca')
  @Permissao('financeiro', 'ver')
  bancos() {
    return { asaas: this.asaas.configurado, pagbank: this.pagbank.cobrancaConfigurada, padrao: this.pagbank.padrao ? 'pagbank' : 'asaas', edi: this.pagbank.ediConfigurado };
  }

  /** Aviso de pagamento do PagBank (o endereço vai em cada cobrança). */
  @Publico()
  @Post('webhooks/pagbank')
  @HttpCode(200)
  async pagbankWebhook(@Query('t') token: string | undefined, @Body() body: Record<string, unknown>) {
    const r = await this.pagbank.receberWebhook(token, body);
    if ('tituloId' in r && r.resultado === 'baixado' && r.tituloId) await this.consultora.aoPagarTitulo(r.tituloId).catch(() => undefined);
    return r;
  }

  /** Extrato da maquininha PagBank: busca os dias e baixa os cartões a receber que casarem. */
  @Post('financeiro/pagbank/sincronizar')
  @Permissao('financeiro', 'editar')
  sincronizarPagbank(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(z.object({ de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), body);
    return this.pagbank.sincronizarEdi(d.de, d.ate, u.id);
  }

  @Get('financeiro/pagbank/movimentos')
  @Permissao('financeiro', 'ver')
  movimentosPagbank(@Query('status') status?: string) {
    return this.pagbank.movimentos(status === 'todos' ? undefined : status || 'pendente');
  }

  /** Casa à mão um pagamento do extrato com um cartão a receber (ou ignora, tituloId null). */
  @Post('financeiro/pagbank/movimentos/:id/casar')
  @Permissao('financeiro', 'editar')
  casarPagbank(@Usuario() u: UsuarioLogado, @Param('id') id: string, @Body() body: unknown) {
    const d = validar(z.object({ tituloId: z.string().uuid().nullable() }), body);
    return this.pagbank.casarManual(id, d.tituloId, u.id);
  }

  /** Confere todos os boletos/Pix em aberto com o Asaas e baixa os que já foram pagos. */
  @Post('financeiro/asaas/conciliar')
  @Permissao('financeiro', 'editar')
  conciliar() {
    return this.asaas.conciliar();
  }

  /** Situação do boleto/Pix no Asaas agora. */
  @Get('financeiro/titulos/:id/cobranca')
  @Permissao('financeiro', 'ver')
  situacao(@Param('id', ParseUUIDPipe) id: string) {
    return this.asaas.situacaoCobranca(id);
  }
}
