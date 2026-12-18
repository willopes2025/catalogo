import { BadRequestException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { cpfValido, cnpjValido, soDigitos } from '../comum/documentos';
import { SegredosService } from '../segredos/segredos.service';
import { cobrancaContatos, cobrancaWide, configuracoes, pessoas, titulos } from '../db/schema';
import { hoje } from '../maletas/maletas.service';

export interface ConfigWide {
  /** Dias de atraso do título para a pessoa entrar na lista de envio. */
  diasAtraso: number;
  /** Só títulos destas origens (acerto da maleta, venda a prazo...). Vazio = todas. */
  origens: string[];
}

const PADRAO: ConfigWide = { diasAtraso: 60, origens: [] };

/** Número do título na Wide Cobranças (não muda, para o envio repetido não duplicar). */
type Grupo = { pessoaId: string; nome: string; documento: string | null; cidade: string | null; telefone: string | null; titulos: { id: string; descricao: string; valor: number; vencimento: string; diasAtraso: number }[]; total: number; maiorAtraso: number; problemas: string[] };

export const numeroWide = (tituloId: string) => `ARI-${tituloId}`;

/**
 * Integração com a Wide Cobranças: as inadimplentes que passam do prazo vão para a Wide (a gestão confere a lista e envia);
 * a Wide cobra e protesta por lá. Título pago ou cancelado aqui depois do envio é avisado à Wide sozinho.
 */
const cortar = (v: string | null | undefined, n: number) => (v ? v.trim().slice(0, n) || null : null);

@Injectable()
export class WideCobrancasService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('WideCobrancas');
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly segredos: SegredosService,
    private readonly auditoria: AuditoriaService,
  ) {}

  onModuleInit() {
    if (process.env.COBRANCA_AUTOMATICA === '0') return;
    this.timer = setInterval(() => void this.avisarBaixas().catch((e) => this.log.warn(`Baixas: ${(e as Error).message}`)), 60 * 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  get configurado() {
    return !!this.segredos.v('WIDE_COBRANCAS_CHAVE')?.trim();
  }

  private get url() {
    // Aceita o endereço com ou sem "/v1" (e sem um "/api" colado no fim): a API da Wide Cobranças fica em …/v1/api/….
    let u = (this.segredos.v('WIDE_COBRANCAS_URL')?.trim() || 'https://cobrancas.wideic.com/v1').replace(/\/+$/, '').replace(/\/api$/, '');
    if (!/\/v\d+$/.test(u)) u += '/v1';
    return u;
  }

  private async chamar<T>(metodo: 'GET' | 'POST', caminho: string, corpo?: unknown): Promise<T> {
    if (!this.configurado) throw new ServiceUnavailableException({ mensagem: 'A Wide Cobranças ainda não está ligada: falta a chave de API em Configurações › Integrações.' });
    let r: Response;
    try {
      r = await fetch(`${this.url}/api/${caminho}`, {
        method: metodo,
        headers: { 'x-api-key': this.segredos.v('WIDE_COBRANCAS_CHAVE')!.trim(), ...(corpo ? { 'content-type': 'application/json' } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new ServiceUnavailableException({ mensagem: `Não consegui falar com a Wide Cobranças (${(e as Error).message}).` });
    }
    const texto = await r.text();
    let dados: any = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = { mensagem: texto.slice(0, 300) };
    }
    if (!r.ok) {
      const msg = dados?.mensagem ?? dados?.message ?? `erro ${r.status}`;
      throw new BadRequestException({ mensagem: `Wide Cobranças: ${Array.isArray(msg) ? msg.join('; ') : msg}` });
    }
    return dados as T;
  }

  // ───── Configuração ─────

  async config(): Promise<ConfigWide> {
    const [c] = await this.db.select().from(configuracoes).where(eq(configuracoes.chave, 'wide_cobrancas'));
    return { ...PADRAO, ...((c?.valor ?? {}) as Partial<ConfigWide>) };
  }

  async salvarConfig(d: ConfigWide, usuarioId: string) {
    await this.db.insert(configuracoes).values({ chave: 'wide_cobrancas', valor: d }).onConflictDoUpdate({ target: configuracoes.chave, set: { valor: d, atualizadoEm: new Date() } });
    await this.auditoria.registrar({ usuarioId, acao: 'configurar_wide_cobrancas', entidade: 'configuracao', entidadeId: 'wide_cobrancas', dados: d });
    return d;
  }

  /** Confere a chave: a Wide devolve a empresa a que ela dá acesso. */
  async testar() {
    const es = await this.chamar<{ id: string; nome: string; cnpj: string | null }[]>('GET', 'empresas');
    if (!es.length) throw new BadRequestException('A chave funciona, mas não dá acesso a nenhuma empresa ativa na Wide Cobranças.');
    if (es.length > 1) throw new BadRequestException('Esta chave é da Wide inteira (várias empresas). Peça à Wide uma chave só da Aritana.');
    return { ok: true, empresa: es[0].nome };
  }

  // ───── Lista para aprovar ─────

  /** Inadimplentes com título vencido há mais que o prazo e ainda não enviado (agrupado por pessoa). */
  async sugestoes() {
    const cfg = await this.config();
    const limite = new Date(Date.parse(`${hoje()}T12:00:00Z`) - cfg.diasAtraso * 86400_000).toISOString().slice(0, 10);
    const linhas = await this.db
      .select({ t: titulos, p: pessoas })
      .from(titulos)
      .innerJoin(pessoas, eq(pessoas.id, titulos.pessoaId))
      .where(
        and(
          eq(titulos.tipo, 'receber'),
          eq(titulos.status, 'aberto'),
          sql`${titulos.vencimento} <= ${limite}`,
          cfg.origens.length ? inArray(titulos.origemTipo, cfg.origens) : undefined,
          sql`not exists (select 1 from cobranca_wide w where w.titulo_id = ${titulos.id})`,
          // Quem já está em protesto pela própria Aritana fica de fora.
          sql`not exists (select 1 from cobranca_protestos cp where cp.titulo_id = ${titulos.id} and cp.status in ('enviado', 'em_cartorio', 'protestado'))`,
        ),
      )
      .orderBy(titulos.vencimento)
      .limit(2000);
    const h = hoje();
    const porPessoa = new Map<string, { pessoaId: string; nome: string; documento: string | null; cidade: string | null; telefone: string | null; titulos: { id: string; descricao: string; valor: number; vencimento: string; diasAtraso: number }[]; total: number; maiorAtraso: number; problemas: string[] }>();
    for (const { t, p } of linhas) {
      let g = porPessoa.get(p.id);
      if (!g) {
        g = { pessoaId: p.id, nome: p.nome, documento: p.documento, cidade: p.cidade, telefone: p.telefone1, titulos: [], total: 0, maiorAtraso: 0, problemas: this.problemas(p) };
        porPessoa.set(p.id, g);
      }
      const dias = Math.round((Date.parse(`${h}T12:00:00Z`) - Date.parse(`${t.vencimento}T12:00:00Z`)) / 86400_000);
      g.titulos.push({ id: t.id, descricao: t.descricao, valor: t.valor, vencimento: t.vencimento, diasAtraso: dias });
      g.total += t.valor;
      g.maiorAtraso = Math.max(g.maiorAtraso, dias);
    }
    const itens = [...porPessoa.values()].sort((a, b) => b.maiorAtraso - a.maiorAtraso);
    return { itens, diasAtraso: cfg.diasAtraso, origens: cfg.origens, configurado: this.configurado };
  }

  private problemas(p: typeof pessoas.$inferSelect) {
    const r: string[] = [];
    const doc = soDigitos(p.documento ?? '');
    if (!(doc.length === 11 ? cpfValido(doc) : doc.length === 14 ? cnpjValido(doc) : false)) r.push('sem CPF/CNPJ válido');
    if (!p.cep || !p.logradouro || !p.cidade || !p.uf) r.push('endereço incompleto (o protesto precisa)');
    if (![p.telefone1, p.telefone2, p.telefone3].some((x) => soDigitos(x ?? '').length >= 10)) r.push('sem telefone');
    return r;
  }

  /** Envia as pessoas escolhidas (todos os títulos vencidos dela que estão na lista). */
  async enviar(usuarioId: string, pessoaIds: string[]) {
    const sug = await this.sugestoes();
    const escolhidas = sug.itens.filter((i) => pessoaIds.includes(i.pessoaId));
    if (!escolhidas.length) throw new BadRequestException('Nenhuma das pessoas escolhidas está na lista de envio.');
    const semDoc = escolhidas.filter((i) => i.problemas.includes('sem CPF/CNPJ válido'));
    if (semDoc.length) throw new BadRequestException({ mensagem: `Sem CPF/CNPJ válido não dá para enviar: ${semDoc.map((i) => i.nome).join(', ')}. Corrija o cadastro antes.` });
    return this.enviarGrupos(usuarioId, escolhidas);
  }

  /**
   * Envia títulos escolhidos à mão (ex.: Financeiro › contas vencidas, marcados), sem olhar o prazo configurado.
   * Título sem pessoa, já enviado, pago ou de quem não tem CPF/CNPJ válido fica de fora, e a resposta diz o porquê.
   */
  async enviarTitulos(usuarioId: string, tituloIds: string[]) {
    const linhas = await this.db
      .select({ t: titulos, p: pessoas })
      .from(titulos)
      .leftJoin(pessoas, eq(pessoas.id, titulos.pessoaId))
      .where(inArray(titulos.id, tituloIds));
    const ja = new Set((await this.db.select({ id: cobrancaWide.tituloId }).from(cobrancaWide).where(inArray(cobrancaWide.tituloId, tituloIds))).map((x) => x.id));
    const fora: { descricao: string; motivo: string }[] = [];
    const h = hoje();
    const porPessoa = new Map<string, Grupo>();
    for (const { t, p } of linhas) {
      if (t.tipo !== 'receber') { fora.push({ descricao: t.descricao, motivo: 'é conta a pagar' }); continue; }
      if (t.status !== 'aberto') { fora.push({ descricao: t.descricao, motivo: `está ${t.status}` }); continue; }
      if (!p) { fora.push({ descricao: t.descricao, motivo: 'sem pessoa ligada (use "Ligar pessoa")' }); continue; }
      if (ja.has(t.id)) { fora.push({ descricao: t.descricao, motivo: 'já enviado à Wide' }); continue; }
      const probs = this.problemas(p);
      if (probs.includes('sem CPF/CNPJ válido')) { fora.push({ descricao: `${t.descricao} (${p.nome})`, motivo: 'sem CPF/CNPJ válido no cadastro' }); continue; }
      let g = porPessoa.get(p.id);
      if (!g) {
        g = { pessoaId: p.id, nome: p.nome, documento: p.documento, cidade: p.cidade, telefone: p.telefone1, titulos: [], total: 0, maiorAtraso: 0, problemas: probs };
        porPessoa.set(p.id, g);
      }
      const dias = Math.max(0, Math.round((Date.parse(`${h}T12:00:00Z`) - Date.parse(`${t.vencimento}T12:00:00Z`)) / 86400_000));
      g.titulos.push({ id: t.id, descricao: t.descricao, valor: t.valor, vencimento: t.vencimento, diasAtraso: dias });
      g.total += t.valor;
      g.maiorAtraso = Math.max(g.maiorAtraso, dias);
    }
    const grupos = [...porPessoa.values()];
    if (!grupos.length) return { pessoas: 0, titulos: 0, total: 0, fora, semEndereco: [] as string[] };
    const r = await this.enviarGrupos(usuarioId, grupos);
    return { ...r, fora, semEndereco: grupos.filter((g) => g.problemas.some((x) => x.startsWith('endereço'))).map((g) => g.nome) };
  }

  private async enviarGrupos(usuarioId: string, escolhidas: Grupo[]) {
    const ps = await this.db.select().from(pessoas).where(inArray(pessoas.id, escolhidas.map((i) => i.pessoaId)));
    const porId = new Map(ps.map((p) => [p.id, p]));
    const devedores = escolhidas.map((i) => {
      const p = porId.get(i.pessoaId)!;
      return {
        nome: p.nome,
        documento: soDigitos(p.documento ?? ''),
        email: p.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim()) ? p.email.trim() : null,
        telefones: [p.telefone1, p.telefone2, p.telefone3].filter((x): x is string => !!x && soDigitos(x).length >= 10),
        // Limites de tamanho da API da Wide Cobranças: corta o excesso em vez de travar o envio de todos.
        endereco: { cep: cortar(p.cep, 10), logradouro: cortar(p.logradouro, 120), numero: cortar(p.numero, 20), complemento: cortar(p.complemento, 60), bairro: cortar(p.bairro, 60), cidade: cortar(p.cidade, 60), uf: cortar(p.uf, 2) },
        titulos: i.titulos.map((t) => ({ numero: numeroWide(t.id), descricao: t.descricao.slice(0, 300), valorCentavos: t.valor, vencimento: t.vencimento })),
      };
    });
    const res = await this.chamar<{ devedoresNovos: number; devedoresAtualizados: number; titulosNovos: number; titulosAtualizados: number; titulosIgnorados: number }>('POST', 'carteira', { devedores });
    for (const i of escolhidas) {
      await this.db
        .insert(cobrancaWide)
        .values(i.titulos.map((t) => ({ tituloId: t.id, pessoaId: i.pessoaId, numero: numeroWide(t.id), valor: t.valor, usuarioId })))
        .onConflictDoNothing();
      await this.db.insert(cobrancaContatos).values({ pessoaId: i.pessoaId, usuarioId, tipo: 'sistema', texto: `Enviada à Wide Cobranças: ${i.titulos.length} título(s), ${(i.total / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} (maior atraso: ${i.maiorAtraso} dias). Sai da trilha de cobrança daqui.` });
    }
    await this.auditoria.registrar({ usuarioId, acao: 'enviar_wide_cobrancas', entidade: 'cobranca', entidadeId: 'wide_cobrancas', dados: { pessoas: escolhidas.map((i) => i.pessoaId), titulos: escolhidas.reduce((t, i) => t + i.titulos.length, 0), resposta: res } });
    return { pessoas: escolhidas.length, titulos: escolhidas.reduce((t, i) => t + i.titulos.length, 0), total: escolhidas.reduce((t, i) => t + i.total, 0), resposta: res };
  }

  /** O que já foi para a Wide (mais recentes primeiro). */
  async enviados() {
    return this.db
      .select({ id: cobrancaWide.id, pessoaId: cobrancaWide.pessoaId, nome: pessoas.nome, numero: cobrancaWide.numero, valor: cobrancaWide.valor, status: cobrancaWide.status, enviadoEm: cobrancaWide.enviadoEm, baixadoEm: cobrancaWide.baixadoEm, erroBaixa: cobrancaWide.erroBaixa, vencimento: titulos.vencimento, situacaoTitulo: titulos.status })
      .from(cobrancaWide)
      .innerJoin(pessoas, eq(pessoas.id, cobrancaWide.pessoaId))
      .innerJoin(titulos, eq(titulos.id, cobrancaWide.tituloId))
      .orderBy(desc(cobrancaWide.enviadoEm))
      .limit(500);
  }

  /** Título enviado que foi pago, cancelado ou renegociado aqui: avisa a Wide para sair da cobrança de lá. */
  async avisarBaixas() {
    if (!this.configurado) return { avisados: 0, erros: 0 };
    const pend = await this.db
      .select({ w: cobrancaWide, status: titulos.status, pagoEm: titulos.pagoEm })
      .from(cobrancaWide)
      .innerJoin(titulos, eq(titulos.id, cobrancaWide.tituloId))
      .where(and(eq(cobrancaWide.status, 'enviado'), sql`${titulos.status} <> 'aberto' and ${titulos.status} <> 'protestado'`))
      .limit(200);
    let avisados = 0;
    let erros = 0;
    for (const x of pend) {
      try {
        await this.chamar('POST', 'titulos/baixa', x.status === 'pago' ? { numero: x.w.numero, pagoEm: x.pagoEm ?? hoje() } : { numero: x.w.numero, cancelar: true });
        await this.db.update(cobrancaWide).set({ status: 'baixado', baixadoEm: new Date(), erroBaixa: null }).where(eq(cobrancaWide.id, x.w.id));
        avisados++;
      } catch (e) {
        erros++;
        const msg = ((e as { response?: { mensagem?: string } }).response?.mensagem ?? (e as Error).message).slice(0, 300);
        await this.db.update(cobrancaWide).set({ erroBaixa: msg }).where(eq(cobrancaWide.id, x.w.id));
      }
    }
    return { avisados, erros };
  }
}
