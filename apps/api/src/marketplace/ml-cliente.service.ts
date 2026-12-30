import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { urlPublica } from '../comum/url';
import { SegredosService } from '../segredos/segredos.service';

const API = () => process.env.ML_API_URL ?? 'https://api.mercadolibre.com';
const AUTORIZAR = () => process.env.ML_AUTH_URL ?? 'https://auth.mercadolivre.com.br/authorization';

export class ErroMl extends BadRequestException {
  constructor(readonly http: number, mensagem: string, readonly corpo: unknown) {
    super(`Mercado Livre: ${mensagem}`);
  }
}

/** O texto útil do erro muda de campo conforme o recurso: junta as causas que são erro (aviso não bloqueia). */
export function textoErroMl(http: number, j: unknown): string {
  const c = (j ?? {}) as { message?: string; error?: string; error_description?: string; cause?: unknown };
  const causas = (Array.isArray(c.cause) ? c.cause : []) as { type?: string; message?: string; code?: string }[];
  const erros = causas.filter((x) => x && x.type !== 'warning').map((x) => x.message ?? x.code).filter(Boolean);
  return (erros.length ? [...new Set(erros)].join('; ') : c.error_description ?? c.message ?? c.error ?? `erro ${http}`).slice(0, 600);
}

/**
 * Conta de vendedor da Aritana no Mercado Livre, por OAuth. O acesso vale 6 horas; a renovação é de uso único,
 * por isso só uma roda por vez e o par novo é gravado (cifrado) antes de qualquer outra chamada.
 */
@Injectable()
export class MlClienteService {
  private readonly log = new Logger('Mercado Livre');
  private readonly pedidos = new Map<string, { usuarioId: string; verificador: string; ate: number }>();
  private renovando: Promise<string> | null = null;

  constructor(private readonly segredos: SegredosService) {}

  get configurado() { return !!(this.segredos.v('ML_APP_ID') && this.segredos.v('ML_SECRET')); }
  get conectado() { return this.configurado && !!this.segredos.v('ML_REFRESH_TOKEN'); }
  get conta() { return this.segredos.v('ML_CONTA') ?? null; }
  get vendedorId() { return this.segredos.v('ML_VENDEDOR_ID') ?? null; }
  get appId() { return this.segredos.v('ML_APP_ID') ?? null; }
  /** Quem conectou: as vendas lançadas sozinhas ficam registradas no nome dessa pessoa (como quem cadastrou). */
  get usuarioId() { return this.segredos.v('ML_USUARIO_ID') ?? null; }
  /** Pedidos de antes da conexão não viram venda (já foram lançados à mão). */
  get desde() { const v = this.segredos.v('ML_DESDE'); return v ? new Date(v) : null; }
  get retorno() { return `${urlPublica()}/api/integracoes/mercadolivre/retorno`; }
  get notificacoes() { return `${urlPublica()}/api/integracoes/mercadolivre/notificacoes`; }

  urlConectar(usuarioId: string) {
    if (!this.configurado) throw new BadRequestException('Preencha o App ID e a Secret Key do Mercado Livre em Configurações › Integrações.');
    const agora = Date.now();
    for (const [k, v] of this.pedidos) if (v.ate < agora) this.pedidos.delete(k);
    const state = randomBytes(24).toString('base64url');
    const verificador = randomBytes(48).toString('base64url');
    this.pedidos.set(state, { usuarioId, verificador, ate: agora + 15 * 60_000 });
    const q = new URLSearchParams({ response_type: 'code', client_id: this.appId!, redirect_uri: this.retorno, state, code_challenge: createHash('sha256').update(verificador).digest('base64url'), code_challenge_method: 'S256' });
    return `${AUTORIZAR()}?${q}`;
  }

  async concluir(code: string, state: string, podeTrocar: (vendedorId: string) => Promise<boolean>) {
    const p = this.pedidos.get(state);
    this.pedidos.delete(state);
    if (!p || p.ate < Date.now()) throw new BadRequestException('O pedido de conexão expirou. Clique em "Conectar" de novo.');
    const t = await this.postToken({ grant_type: 'authorization_code', code, redirect_uri: this.retorno, code_verifier: p.verificador });
    if (!t.refresh_token) throw new BadRequestException('sem_offline');
    const r = await fetch(`${API()}/users/me`, { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(20_000) });
    const eu = (await r.json().catch(() => ({}))) as { id?: number; nickname?: string; site_id?: string };
    if (!r.ok || !eu.id) throw new BadRequestException('Não consegui ler a conta do Mercado Livre.');
    if (eu.site_id !== 'MLB') throw new BadRequestException('conta_fora_do_brasil');
    if (!(await podeTrocar(String(eu.id)))) throw new BadRequestException('outra_conta');
    await this.guardar(t, p.usuarioId);
    if (this.vendedorId !== String(eu.id) || !this.desde) await this.segredos.salvar('ML_DESDE', new Date().toISOString(), p.usuarioId);
    await this.segredos.salvar('ML_VENDEDOR_ID', String(eu.id), p.usuarioId);
    await this.segredos.salvar('ML_CONTA', eu.nickname ?? String(eu.id), p.usuarioId);
    await this.segredos.salvar('ML_USUARIO_ID', p.usuarioId, p.usuarioId);
    return { usuarioId: p.usuarioId, conta: eu.nickname ?? String(eu.id) };
  }

  /** Esquece o acesso. A conta e a data de início ficam, para religar a mesma conta sem reimportar pedidos antigos. */
  async desconectar(usuarioId: string) {
    for (const k of ['ML_REFRESH_TOKEN', 'ML_ACCESS_TOKEN', 'ML_ACCESS_ATE']) await this.segredos.salvar(k, null, usuarioId);
  }

  async testar() {
    if (!this.configurado) throw new BadRequestException('Preencha o App ID e a Secret Key.');
    if (!this.conectado) return { ok: true, mensagem: 'Credenciais salvas. Agora vá em Produtos › Mercado Livre e clique em "Conectar" para autorizar a conta da Aritana.' };
    const eu = await this.chamar<{ nickname?: string }>('GET', '/users/me');
    return { ok: true, mensagem: `Conectado ao Mercado Livre como ${eu.nickname ?? this.conta}.` };
  }

  private async postToken(campos: Record<string, string>) {
    const res = await fetch(`${API()}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ client_id: this.appId ?? '', client_secret: this.segredos.v('ML_SECRET') ?? '', ...campos }),
      signal: AbortSignal.timeout(20_000),
    });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !j.access_token) throw new ErroMl(res.status, textoErroMl(res.status, j), j);
    return j as { access_token: string; refresh_token?: string; expires_in?: number };
  }

  private async guardar(t: { access_token: string; refresh_token?: string; expires_in?: number }, usuarioId: string) {
    // O de renovação primeiro: é o único que não dá para pedir de novo.
    if (t.refresh_token) await this.segredos.salvar('ML_REFRESH_TOKEN', t.refresh_token, usuarioId);
    await this.segredos.salvar('ML_ACCESS_TOKEN', t.access_token, usuarioId);
    await this.segredos.salvar('ML_ACCESS_ATE', String(Date.now() + ((t.expires_in ?? 21600) - 600) * 1000), usuarioId);
  }

  private async token(forcar = false): Promise<string> {
    const atual = this.segredos.v('ML_ACCESS_TOKEN');
    if (!forcar && atual && Number(this.segredos.v('ML_ACCESS_ATE') ?? 0) > Date.now()) return atual;
    this.renovando ??= (async () => {
      const rt = this.segredos.v('ML_REFRESH_TOKEN');
      if (!rt || !this.configurado) throw new ServiceUnavailableException('O Mercado Livre não está conectado. Conecte em Produtos › Mercado Livre.');
      try {
        const t = await this.postToken({ grant_type: 'refresh_token', refresh_token: rt });
        await this.guardar(t, this.usuarioId!);
        return t.access_token;
      } catch (e) {
        if (e instanceof ErroMl && /invalid_grant/i.test(JSON.stringify(e.corpo))) {
          await this.desconectar(this.usuarioId!);
          throw new ServiceUnavailableException('A conexão com o Mercado Livre caiu (senha trocada ou autorização removida). Conecte de novo em Produtos › Mercado Livre.');
        }
        throw e;
      }
    })().finally(() => { this.renovando = null; });
    return this.renovando;
  }

  private async pedir(metodo: string, rota: string, corpo: unknown, cabecalhos: Record<string, string>, tentativa = 0): Promise<Response> {
    const texto = typeof corpo === 'string';
    const res = await fetch(`${API()}${rota}`, {
      method: metodo,
      headers: { authorization: `Bearer ${await this.token()}`, accept: 'application/json', ...(corpo !== undefined && !texto ? { 'content-type': 'application/json' } : {}), ...cabecalhos },
      body: corpo === undefined ? undefined : texto ? (corpo as string) : JSON.stringify(corpo),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 401 && tentativa === 0) { await this.token(true); return this.pedir(metodo, rota, corpo, cabecalhos, 1); }
    if (res.status === 429 && tentativa < 3) { await new Promise((r) => setTimeout(r, 1500 * (tentativa + 1))); return this.pedir(metodo, rota, corpo, cabecalhos, tentativa + 1); }
    return res;
  }

  async chamar<T>(metodo: string, rota: string, corpo?: unknown, cabecalhos: Record<string, string> = {}): Promise<T> {
    const res = await this.pedir(metodo, rota, corpo, cabecalhos);
    const txt = await res.text();
    let j: unknown = {};
    try { j = txt ? JSON.parse(txt) : {}; } catch { j = { message: txt.slice(0, 300) }; }
    if (!res.ok) throw new ErroMl(res.status, textoErroMl(res.status, j), j);
    return j as T;
  }

  async arquivo(rota: string) {
    const res = await this.pedir('GET', rota, undefined, { accept: '*/*' });
    if (!res.ok) throw new ErroMl(res.status, textoErroMl(res.status, await res.json().catch(() => ({}))), null);
    return { conteudo: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'application/pdf' };
  }
}
