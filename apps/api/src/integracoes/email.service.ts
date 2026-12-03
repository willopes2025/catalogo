import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { SegredosService } from '../segredos/segredos.service';

/**
 * Envio de e-mail por SMTP (e-mail da Aritana, Google Workspace, Brevo, Amazon SES...).
 * Preenchido em Configurações › Integrações; na falta, vale o SMTP_URL do servidor
 * (smtps://usuario:senha@servidor:465). Sem nenhum, em desenvolvimento a mensagem só aparece no log.
 */
@Injectable()
export class EmailService {
  private readonly log = new Logger('E-mail');
  private transporte: Transporter | null = null;
  private versaoMontada = -1;

  constructor(private readonly segredos: SegredosService) {}

  /** Porta que funcionou da última vez, quando a configurada não respondeu (465 ↔ 587). */
  private portaQueFunciona: number | null = null;

  private montar(host: string, port: number): Transporter {
    const user = this.segredos.v('SMTP_USUARIO');
    // Prazos curtos: servidor de e-mail lento não pode travar a tela (o padrão do nodemailer espera até 10 min).
    // O prazo de envio é maior porque a planilha anexa pode demorar a subir.
    return nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: port === 587, auth: user ? { user, pass: this.segredos.v('SMTP_SENHA') ?? '' } : undefined, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 120_000 });
  }

  /** Monta (ou remonta, se as credenciais mudaram) a conexão SMTP. */
  private conexao(): Transporter | null {
    if (this.versaoMontada === this.segredos.versao) return this.transporte;
    this.versaoMontada = this.segredos.versao;
    this.portaQueFunciona = null;
    const host = this.segredos.v('SMTP_SERVIDOR');
    if (host) this.transporte = this.montar(host, Number(this.segredos.v('SMTP_PORTA') ?? 465));
    else if (process.env.SMTP_URL) this.transporte = nodemailer.createTransport(process.env.SMTP_URL);
    else this.transporte = null;
    return this.transporte;
  }

  /** Erro de quem nem chegou a conectar (porta bloqueada pela hospedagem, servidor fora). */
  private semConexao(e: unknown) {
    const x = e as { code?: string; message?: string };
    return ['ETIMEDOUT', 'ECONNECTION', 'ECONNREFUSED', 'ESOCKET', 'EHOSTUNREACH', 'ENETUNREACH'].includes(x.code ?? '') || /timeout|ECONNREFUSED/i.test(x.message ?? '');
  }

  /** Envia; se a porta configurada não conectar, tenta a outra (465 ↔ 587) e passa a usar a que funcionou. */
  private async comAlternativa<T>(fazer: (t: Transporter) => Promise<T>): Promise<T> {
    const t = this.conexao();
    if (!t) throw new ServiceUnavailableException('Preencha o servidor SMTP.');
    const host = this.segredos.v('SMTP_SERVIDOR');
    const configurada = Number(this.segredos.v('SMTP_PORTA') ?? 465);
    try {
      return await fazer(t);
    } catch (e) {
      if (!host || !this.semConexao(e)) throw e;
      const outras = [465, 587, 2525].filter((p) => p !== configurada && p !== this.portaQueFunciona);
      for (const porta of outras) {
        const alt = this.montar(host, porta);
        try {
          const r = await fazer(alt);
          this.log.warn(`SMTP ${host}:${this.portaQueFunciona ?? configurada} não conectou; enviado pela porta ${porta}. Vale trocar a porta em Configurações › Integrações › E-mail.`);
          this.transporte = alt;
          this.portaQueFunciona = porta;
          return r;
        } catch (e2) {
          if (!this.semConexao(e2)) throw e2;
        }
      }
      throw new ServiceUnavailableException(`Não foi possível conectar ao servidor de e-mail ${host} (portas ${[configurada, ...outras].join(', ')}): ${(e as Error).message}. Confira o servidor em Configurações › Integrações › E-mail ou se a hospedagem bloqueia a saída de e-mail.`);
    }
  }

  get configurado() {
    return !!this.conexao();
  }

  get remetente() {
    return this.segredos.v('EMAIL_REMETENTE') ?? 'Aritana Semijoias <naoresponda@aritanaonline.com.br>';
  }

  async testar(para: string) {
    await this.comAlternativa((t) => t.verify()).catch((e: Error) => {
      throw e instanceof ServiceUnavailableException ? e : new ServiceUnavailableException(`O servidor de e-mail recusou: ${e.message}`);
    });
    await this.enviar(para, 'Teste de e-mail · Plataforma Aritana', 'Se você recebeu esta mensagem, o e-mail do sistema está funcionando.');
    return { ok: true, mensagem: `Conectado. Enviamos um e-mail de teste para ${para}.` };
  }

  async enviar(para: string, assunto: string, texto: string, anexos: { nome: string; conteudo: Buffer; mime?: string }[] = []) {
    const t = this.conexao();
    if (!t) {
      if (process.env.NODE_ENV === 'production') throw new ServiceUnavailableException('O envio de e-mail ainda não foi configurado.');
      this.log.warn(`[sem SMTP] Para ${para}: ${assunto}${anexos.length ? ` (${anexos.length} anexo(s))` : ''}\n${texto}`);
      return { simulado: true };
    }
    await this.comAlternativa((x) => x.sendMail({ from: this.remetente, to: para, subject: assunto, text: texto, attachments: anexos.map((a) => ({ filename: a.nome, content: a.conteudo, contentType: a.mime })) }));
    return { simulado: false };
  }
}
