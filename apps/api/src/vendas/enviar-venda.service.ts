import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { CanaisService } from '../crm/canais.service';
import { CrmService } from '../crm/crm.service';
import { crmCanais, notasFiscais, pessoas } from '../db/schema';
import { EmailService } from '../integracoes/email.service';
import { VendasService } from './vendas.service';

const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const FORMA: Record<string, string> = { pix: 'Pix', dinheiro: 'Dinheiro', debito: 'Cartão de débito', credito: 'Cartão de crédito', credito_cliente: 'Crédito da loja', boleto: 'Boleto', crediario: 'Crediário' };

/** Manda para a cliente, por e-mail e/ou WhatsApp, o resumo da compra e o link da nota (NFC-e/NF-e), se houver. */
@Injectable()
export class EnviarVendaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly vendas: VendasService,
    private readonly email: EmailService,
    private readonly crm: CrmService,
    private readonly canais: CanaisService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async montar(vendaId: string) {
    const v = await this.vendas.obter(vendaId);
    const [c] = v.clienteId ? await this.db.select({ email: pessoas.email, telefone: pessoas.telefone1 }).from(pessoas).where(eq(pessoas.id, v.clienteId)) : [];
    const [nota] = await this.db.select().from(notasFiscais).where(and(eq(notasFiscais.origemId, vendaId), eq(notasFiscais.status, 'autorizada'))).orderBy(desc(notasFiscais.criadoEm)).limit(1);
    const primeiro = v.cliente?.split(' ')[0];
    const l: string[] = [`Olá${primeiro ? `, ${primeiro}` : ''}! Obrigada pela sua compra na Aritana Semijoias 💛`, '', `Compra nº ${v.numero} · ${new Date(v.criadoEm).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`];
    for (const i of v.itens) l.push(`• ${i.quantidade}× ${i.descricao}${i.referencia ? ` (${i.referencia})` : ''}: ${reais(i.total)}`);
    l.push('');
    if (v.desconto > 0) l.push(`Desconto: − ${reais(v.desconto)}`);
    if (v.frete > 0) l.push(`Frete: ${reais(v.frete)}`);
    if (v.acrescimo > 0) l.push(`Acréscimo: ${reais(v.acrescimo)}`);
    l.push(`Total: ${reais(v.total)}`);
    for (const p of v.pagamentos) l.push(`Pago em ${FORMA[p.forma] ?? p.forma}${p.parcelas > 1 ? ` ${p.parcelas}x` : ''}: ${reais(p.valor)}`);
    if (nota?.urlDanfe) l.push('', `${nota.modelo === 'nfe' ? 'Nota fiscal (NF-e)' : 'Cupom fiscal (NFC-e)'} nº ${nota.numero}: ${nota.urlDanfe}`);
    l.push('', 'Suas peças têm garantia. Guarde esta mensagem.', 'Aritana Semijoias');
    return { assunto: `Sua compra nº ${v.numero} na Aritana Semijoias`, texto: l.join('\n'), email: c?.email ?? null, telefone: c?.telefone ?? null, nome: v.cliente, clienteId: v.clienteId, temNota: !!nota?.urlDanfe };
  }

  async enviar(vendaId: string, d: { email?: string | null; telefone?: string | null }, usuarioId: string) {
    if (!d.email && !d.telefone) throw new BadRequestException('Informe o e-mail ou o WhatsApp da cliente.');
    const m = await this.montar(vendaId);
    const r: { email?: string; whatsapp?: string } = {};
    if (d.email) {
      try {
        await this.email.enviar(d.email, m.assunto, m.texto);
        r.email = 'enviado';
      } catch (e) {
        r.email = `não foi: ${(e as Error).message}`;
      }
    }
    if (d.telefone) {
      try {
        const cs = await this.db.select({ id: crmCanais.id, tipo: crmCanais.tipo }).from(crmCanais).where(and(eq(crmCanais.ativo, true), isNull(crmCanais.excluidoEm))).orderBy(asc(crmCanais.criadoEm));
        const canal = cs.find((c) => c.tipo !== 'oficial' && c.tipo !== 'instagram') ?? cs.find((c) => c.tipo !== 'instagram');
        if (!canal) throw new Error('nenhum número de WhatsApp ativo no CRM');
        const contato = await this.crm.garantirContato({ telefone: d.telefone, nome: m.nome, pessoaId: m.clienteId });
        const cv = await this.canais.garantirConversa(contato.id, canal.id, 'resolvida');
        await this.canais.enviar({ conversaId: cv.id, tipo: 'texto', texto: m.texto });
        r.whatsapp = 'enviado';
      } catch (e) {
        r.whatsapp = `não foi: ${(e as Error).message}`;
      }
    }
    // Cliente sem e-mail/telefone no cadastro: guarda o que foi digitado para a próxima vez.
    if (m.clienteId) {
      const novo: Record<string, string> = {};
      if (d.email && !m.email && r.email === 'enviado') novo.email = d.email;
      if (d.telefone && !m.telefone && r.whatsapp === 'enviado') novo.telefone1 = d.telefone;
      if (Object.keys(novo).length) await this.db.update(pessoas).set(novo).where(eq(pessoas.id, m.clienteId));
    }
    await this.auditoria.registrar({ usuarioId, acao: 'enviar', entidade: 'venda', entidadeId: vendaId, dados: r });
    return r;
  }
}
