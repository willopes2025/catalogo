import { HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { SegredosService } from '../segredos/segredos.service';

/**
 * Consulta de CPF na Assertiva (já usada hoje pela Aritana no Jueri).
 *
 * Os endereços abaixo seguem o padrão da API da Assertiva (OAuth2 client_credentials + consulta Localize),
 * mas a documentação exata é entregue a cada cliente junto com as credenciais.
 * Por isso tudo é configurável pelo .env e deve ser conferido quando a Aritana enviar o acesso:
 *   ASSERTIVA_CLIENT_ID, ASSERTIVA_CLIENT_SECRET
 *   ASSERTIVA_URL          (padrão https://api.assertivasolucoes.com.br)
 *   ASSERTIVA_TOKEN_PATH   (padrão /oauth2/v3/token)
 *   ASSERTIVA_CPF_PATH     (padrão /localize/v3/cpf?cpf={cpf}&idFinalidade={finalidade})
 *   ASSERTIVA_FINALIDADE   (padrão 1; finalidade de uso exigida pela LGPD)
 */
export interface DadosCpf {
  nome: string | null;
  nascimento: string | null;
  genero: string | null;
  nomeMae: string | null;
  situacaoCpf: string | null;
  telefones: string[];
  emails: string[];
  endereco: Endereco | null;
  /** Tudo o mais que a consulta Localize devolve (sem custo extra). */
  completo: Completo;
}
export interface Endereco { cep: string | null; logradouro: string | null; numero: string | null; complemento: string | null; bairro: string | null; cidade: string | null; uf: string | null; latitude?: number | null; longitude?: number | null }
export interface Completo {
  protocolo: string | null;
  cadastro: { idade: number | null; signo: string | null; rg: string | null; ufRg: string | null; obitoProvavel: boolean | null; situacaoCadastral: string | null; dataSituacaoCadastral: string | null; maeNome: string | null; maeCpf: string | null; maeNascimento: string | null };
  telefones: { numero: string; tipo: 'celular' | 'fixo'; relacao: string | null; whatsapp: boolean; naoPerturbe: boolean; hotphone: boolean; plus: boolean; ultimoContato: string | null }[];
  enderecos: Endereco[];
  emails: string[];
  empresas: { cnpj: string | null; razaoSocial: string | null; cargo: string | null; dataEntrada: string | null }[];
  historicoProfissional: { cnpj: string | null; razaoSocial: string | null; setor: string | null; profissao: string | null; dataRegistro: string | null; faixaSalarial: string | null; rendaEstimada: string | null }[];
  registrosProfissionais: { profissao: string | null; sigla: string | null; numero: string | null; uf: string | null; situacao: string | null; dataInscricao: string | null; faixaSalarial: string | null }[];
  redesSociais: { nome: string | null; url: string | null }[];
  consultasPorSegmento: { total: number | null; segmentos: { segmento: string; quantidade: number }[] };
}

@Injectable()
export class AssertivaService {
  private readonly log = new Logger('Assertiva');
  private token: { valor: string; expira: number; versao: number } | null = null;
  constructor(private readonly segredos: SegredosService) {}

  get configurada() {
    return !!(this.segredos.v('ASSERTIVA_CLIENT_ID') && this.segredos.v('ASSERTIVA_CLIENT_SECRET'));
  }

  async testar() {
    if (!this.configurada) throw new ServiceUnavailableException('Preencha o Client ID e o Client secret.');
    this.token = null;
    await this.obterToken();
    return { ok: true, mensagem: 'Credenciais aceitas pela Assertiva.' };
  }

  private get url() {
    return (process.env.ASSERTIVA_URL ?? 'https://api.assertivasolucoes.com.br').replace(/\/$/, '');
  }

  private async obterToken(): Promise<string> {
    if (this.token && this.token.versao === this.segredos.versao && this.token.expira > Date.now() + 30_000) return this.token.valor;
    const basic = Buffer.from(`${this.segredos.v('ASSERTIVA_CLIENT_ID')}:${this.segredos.v('ASSERTIVA_CLIENT_SECRET')}`).toString('base64');
    const r = await fetch(this.url + (process.env.ASSERTIVA_TOKEN_PATH ?? '/oauth2/v3/token'), {
      method: 'POST',
      headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) {
      const corpo = (await r.text().catch(() => '')).slice(0, 300);
      this.log.error(`Token recusado: ${r.status} ${corpo}`);
      if (r.status >= 500 || r.status === 429)
        throw new ServiceUnavailableException(`A Assertiva está fora do ar ou ocupada agora (erro ${r.status}). Tente de novo em alguns minutos.`);
      throw new ServiceUnavailableException(
        `A Assertiva recusou o login (erro ${r.status}${/expir|inativ|bloque|suspen/i.test(corpo) ? `: ${corpo.replace(/[{}"]/g, ' ').trim().slice(0, 120)}` : ''}). ` +
          'O Client ID ou o Client Secret em Configurações › Integrações › Assertiva estão errados, vencidos ou a conta da Assertiva está bloqueada (ex.: falta de pagamento). Confira no painel da Assertiva e cole a chave de novo.',
      );
    }
    const j = (await r.json()) as { access_token: string; expires_in?: number };
    this.token = { valor: j.access_token, expira: Date.now() + (j.expires_in ?? 3600) * 1000, versao: this.segredos.versao };
    return j.access_token;
  }

  async consultarCredito(cpf: string): Promise<DadosCredito> {
    const caminho = (process.env.ASSERTIVA_CREDITO_PATH ?? '/score/v3/pf/credito/{cpf}?acoes=true&positivo=true&idFinalidade={finalidade}')
      .replace('{cpf}', cpf)
      .replace('{finalidade}', process.env.ASSERTIVA_FINALIDADE_CREDITO ?? '2');
    const r = await fetch(this.url + caminho, { headers: { authorization: `Bearer ${await this.obterToken()}` }, signal: AbortSignal.timeout(30_000) });
    if (r.status === 202) throw new HttpException({ mensagem: 'CPF não localizado na análise de crédito.' }, 404);
    if (r.status === 403) throw new HttpException({ mensagem: 'A conta da Aritana na Assertiva não tem a análise de crédito liberada para a API.' }, 403);
    if (!r.ok) {
      this.log.error(`Análise de crédito falhou: ${r.status}`);
      throw new ServiceUnavailableException(`A análise de crédito não respondeu (${r.status}).`);
    }
    return normalizarCredito(await r.json());
  }

  async consultarCpf(cpf: string): Promise<DadosCpf & { bruto: unknown }> {
    if (!this.configurada) throw new ServiceUnavailableException('A consulta pela Assertiva ainda não foi ligada: faltam as credenciais da Aritana.');
    const caminho = (process.env.ASSERTIVA_CPF_PATH ?? '/localize/v3/cpf?cpf={cpf}&idFinalidade={finalidade}')
      .replace('{cpf}', cpf)
      .replace('{finalidade}', process.env.ASSERTIVA_FINALIDADE ?? '1');
    const r = await fetch(this.url + caminho, { headers: { authorization: `Bearer ${await this.obterToken()}` }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 404) throw new HttpException({ mensagem: 'CPF não encontrado na Assertiva.' }, 404);
    if (!r.ok) {
      this.log.error(`Consulta falhou: ${r.status}`);
      throw new ServiceUnavailableException('A Assertiva não respondeu. Preencha à mão ou tente de novo em instantes.');
    }
    const bruto = await r.json();
    const d = normalizarResposta(bruto);
    d.completo.protocolo = d.completo.protocolo ?? r.headers.get('protocolo');
    return { ...d, bruto };
  }
}

/**
 * Análise de crédito (Análise 360 / restritiva da Assertiva): score, cadastro positivo, protestos, débitos (negativações),
 * cheques sem fundo, ações judiciais, últimas consultas e renda presumida. É uma consulta paga à parte do Localize.
 */
export interface DadosCredito {
  protocolo: string | null;
  score: { classe: string | null; pontos: number | null; faixa: string | null; descricao: string | null } | null;
  cadastroPositivo: { indicador: string; descricao: string | null; valor: number | null; risco: string | null }[];
  rendaPresumida: number | null;
  /** Cada grupo restritivo: quantidade, valor total, última ocorrência e a lista como veio. */
  grupos: { chave: string; titulo: string; quantidade: number; valorTotal: number | null; ultimaOcorrencia: string | null; itens: Record<string, unknown>[]; incompleto?: boolean }[];
  bruto: unknown;
}

const TITULOS: Record<string, string> = { protestosPublicos: 'Protestos', protestos: 'Protestos', registrosDebitos: 'Débitos (negativações)', cheques: 'Cheques sem fundo', acoes: 'Ações judiciais', ultimasConsultas: 'Últimas consultas ao CPF', dividasAtivasUniao: 'Dívida ativa da União' };

export function normalizarCredito(j: unknown): DadosCredito {
  const r = ((j as { resposta?: unknown })?.resposta ?? {}) as Record<string, unknown>;
  const sc = (r.score ?? null) as Record<string, unknown> | null;
  const faixa = (sc?.faixa ?? {}) as Record<string, unknown>;
  const cp = (sc?.cadastroPositivo ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
  const grupos: DadosCredito['grupos'] = [];
  for (const [k, v] of Object.entries(r)) {
    if (['score', 'rendaPresumida'].includes(k) || v === null || v === undefined) continue;
    const o = (Array.isArray(v) ? { list: v } : v) as Record<string, unknown>;
    const lista = (Array.isArray(o.list) ? o.list : []) as Record<string, unknown>[];
    const qtd = Number(Object.entries(o).find(([n]) => /^qtd/i.test(n))?.[1] ?? lista.length) || 0;
    grupos.push({ chave: k, titulo: TITULOS[k] ?? k, quantidade: qtd, valorTotal: num(o.valorTotal), ultimaOcorrencia: (o.ultimaOcorrencia as string) ?? null, itens: lista, incompleto: o.protestoCompleto === false || o.erroProtestos === true || undefined });
  }
  return {
    protocolo: (j as { protocolo?: string })?.protocolo ?? null,
    score: sc ? { classe: (sc.classe as string) ?? null, pontos: num(sc.pontos), faixa: (faixa.titulo as string) ?? null, descricao: (faixa.descricao as string) ?? null } : null,
    cadastroPositivo: Object.entries(cp).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => { const o = v as Record<string, unknown>; return { indicador: k, descricao: (o.descricao as string) ?? null, valor: num(o.valor), risco: (o.risco as string) ?? null }; }),
    rendaPresumida: num((r.rendaPresumida as Record<string, unknown> | null)?.valor),
    grupos,
    bruto: j,
  };
}

/** Lê a resposta procurando os campos pelos nomes usuais, sem depender de uma estrutura exata. */
export function normalizarResposta(j: unknown): DadosCpf {
  const raiz = (j as { resposta?: unknown })?.resposta ?? j;
  const cad = (pick(raiz, 'dadosCadastrais') ?? raiz) as Record<string, unknown>;
  const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const lista = (v: unknown) => (Array.isArray(v) ? v : []);
  const telefones = [...lista(pick(raiz, 'telefones', 'moveis')), ...lista(pick(raiz, 'telefones', 'fixos')), ...lista(pick(raiz, 'telefones'))]
    .map((t) => (typeof t === 'string' ? t : texto((t as Record<string, unknown>)?.numero) ?? ''))
    .map((t) => t.replace(/\D/g, ''))
    .filter((t) => t.length >= 10);
  const emails = lista(pick(raiz, 'emails'))
    .map((e) => (typeof e === 'string' ? e : texto((e as Record<string, unknown>)?.email) ?? ''))
    .filter((e) => e.includes('@'));
  const end = (lista(pick(raiz, 'enderecos'))[0] ?? null) as Record<string, unknown> | null;
  const nasc = texto(cad.dataNascimento ?? cad.nascimento);
  const bool = (v: unknown) => v === true || v === 'true' || v === 'S' || v === 1;
  const num = (v: unknown) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
  const tx = (v: unknown) => (v === null || v === undefined ? null : texto(String(v)));
  const tels = (lst: unknown, tipo: 'celular' | 'fixo') =>
    lista(lst).map((t) => {
      const o = (typeof t === 'string' ? { numero: t } : t) as Record<string, unknown>;
      const ap = (o.aplicativos ?? {}) as Record<string, unknown>;
      return { numero: String(o.numero ?? '').replace(/\D/g, ''), tipo, relacao: tx(o.relacao), whatsapp: bool(ap.whatsApp) || bool(ap.whatsAppBusiness), naoPerturbe: bool(o.naoPerturbe), hotphone: bool(o.hotphone), plus: bool(o.plus), ultimoContato: tx(o.ultimoContato) };
    }).filter((t) => t.numero.length >= 10);
  const ends = lista(pick(raiz, 'enderecos')).map((e) => {
    const o = e as Record<string, unknown>;
    return { cep: tx(o.cep)?.replace(/\D/g, '') ?? null, logradouro: [tx(o.tipoLogradouro), tx(o.logradouro)].filter(Boolean).join(' ') || null, numero: tx(o.numero), complemento: tx(o.complemento), bairro: tx(o.bairro), cidade: tx(o.cidade), uf: tx(o.uf), latitude: num(o.latitude), longitude: num(o.longitude) };
  });
  const seg = (pick(raiz, 'historicoConsultasPorSegmento') ?? {}) as Record<string, unknown>;
  const completo: Completo = {
    protocolo: tx(pick(j, 'cabecalho', 'protocolo')),
    cadastro: {
      idade: num(cad.idade), signo: tx(cad.signo), rg: tx(cad.rg), ufRg: tx(cad.ufRg), obitoProvavel: cad.obitoProvavel === undefined || cad.obitoProvavel === null ? null : bool(cad.obitoProvavel),
      situacaoCadastral: tx(cad.situacaoCadastral), dataSituacaoCadastral: tx(cad.dataSituacaoCadastral), maeNome: tx(cad.maeNome ?? cad.nomeMae), maeCpf: tx(cad.maeCpf), maeNascimento: tx(cad.maeDataNascimento),
    },
    telefones: [...tels(pick(raiz, 'telefones', 'moveis'), 'celular'), ...tels(pick(raiz, 'telefones', 'fixos'), 'fixo')],
    enderecos: ends,
    emails: [...new Set(emails)],
    empresas: lista(pick(raiz, 'participacoesEmpresas')).map((e) => { const o = e as Record<string, unknown>; return { cnpj: tx(o.cnpj), razaoSocial: tx(o.razaoSocial), cargo: tx(o.cargo), dataEntrada: tx(o.dataEntrada) }; }),
    historicoProfissional: lista(pick(raiz, 'possivelHistoricoProfissional')).map((e) => { const o = e as Record<string, unknown>; return { cnpj: tx(o.cnpj), razaoSocial: tx(o.razaoSocial), setor: tx(o.setor), profissao: tx(o.cboDescricao), dataRegistro: tx(o.dataRegistro), faixaSalarial: tx(o.faixaSalarial), rendaEstimada: tx(o.rendaEstimada) }; }),
    registrosProfissionais: lista(pick(raiz, 'registrosProfissionais')).map((e) => { const o = e as Record<string, unknown>; return { profissao: tx(o.profissao), sigla: tx(o.sigla), numero: tx(o.numeroInscricao), uf: tx(o.uf), situacao: tx(o.situacao), dataInscricao: tx(o.dataInscricao), faixaSalarial: tx(o.faixaSalarial) }; }),
    redesSociais: lista(pick(raiz, 'redesSociais')).map((e) => { const o = e as Record<string, unknown>; return { nome: tx(o.nome), url: tx(o.url) }; }),
    consultasPorSegmento: { total: num(seg.quantidadeTotal), segmentos: lista(seg.segmentos).map((x) => { const o = x as Record<string, unknown>; return { segmento: String(o.segmento ?? ''), quantidade: Number(o.quantidade ?? 0) }; }) },
  };
  return {
    completo,
    nome: texto(cad.nome),
    nascimento: nasc ? paraISO(nasc) : null,
    genero: texto(cad.sexo ?? cad.genero),
    nomeMae: texto(cad.maeNome ?? cad.nomeMae),
    situacaoCpf: texto(cad.situacaoCadastral ?? cad.situacao),
    telefones: [...new Set(telefones)],
    emails: [...new Set(emails)],
    endereco: end
      ? {
          cep: texto(end.cep)?.replace(/\D/g, '') ?? null,
          logradouro: [texto(end.tipoLogradouro), texto(end.logradouro)].filter(Boolean).join(' ') || null,
          numero: texto(String(end.numero ?? '')),
          complemento: texto(end.complemento),
          bairro: texto(end.bairro),
          cidade: texto(end.cidade),
          uf: texto(end.uf),
        }
      : null,
  };
}

function pick(o: unknown, ...caminho: string[]): unknown {
  return caminho.reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);
}
function paraISO(d: string) {
  const m = d.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : d.slice(0, 10);
}
