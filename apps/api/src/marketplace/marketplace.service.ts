import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DB, type Db } from '../comum/db.module';
import { AuditoriaService } from '../comum/auditoria.service';
import { ArquivosService } from '../arquivos/arquivos.service';
import { IaService } from '../ia/ia.service';
import { ESTILOS, REGRA_FIEL } from '../ia/ia.controller';
import { categorias, locaisEstoque, mlAnuncios, produtos, saldos, vendaItens, vendas, type SugestaoMarketplace } from '../db/schema';

export const CANAL_ML = 'Mercado Livre';
export const FOTOS_MINIMAS = 3;
export const TITULO_MAX = 60;
const TIPOS: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
/** Ordem dos estilos gerados para completar as fotos: catálogo primeiro, depois a peça em uso. */
const ORDEM_ESTILOS = ['fundo_branco', 'modelo', 'ambiente'] as const;

export interface OpcoesCompletar { fotos: boolean; textos: boolean; medidas: boolean; preco: boolean; acrescimoPct: number; pacote: { altura: number; largura: number; comprimento: number } }

/** O que falta em cada peça para publicar no Mercado Livre. */
export function pendencias(p: { fotos: string[]; tituloMarketplace: string | null; descricaoCompleta: string | null; medidas: Record<string, number>; precoMarketplace: number | null; estoque: number }) {
  const f: string[] = [];
  if (!p.fotos.length) f.push('sem_foto');
  else if (p.fotos.length < FOTOS_MINIMAS) f.push('fotos');
  if (!p.tituloMarketplace?.trim()) f.push('titulo');
  if ((p.descricaoCompleta ?? '').trim().length < 80) f.push('descricao');
  if (!(Number(p.medidas.peso) > 0)) f.push('peso');
  if (!(p.medidas.pacoteAltura > 0 && p.medidas.pacoteLargura > 0 && p.medidas.pacoteComprimento > 0)) f.push('embalagem');
  if (!(Number(p.precoMarketplace) > 0)) f.push('preco');
  if (p.estoque <= 0) f.push('estoque');
  return f;
}

const mediana = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
/** Preço "redondo" de vitrine: termina em ,90. */
export const precoVitrine = (centavos: number) => Math.max(90, Math.ceil((centavos - 90) / 100) * 100 + 90);

/** Preparo das peças para os marketplaces: seleção, o que falta em cada uma e o preenchimento com IA (sempre revisado). */
@Injectable()
export class MarketplaceService {
  private readonly log = new Logger(MarketplaceService.name);
  execucao: { rodando: boolean; total: number; feitos: number; atual: string | null; falhas: { peca: string; erro: string }[]; inicio: string | null; fim: string | null } = { rodando: false, total: 0, feitos: 0, atual: null, falhas: [], inicio: null, fim: null };

  constructor(@Inject(DB) private readonly db: Db, private readonly ia: IaService, private readonly arquivos: ArquivosService, private readonly auditoria: AuditoriaService) {}

  private estoqueSql() {
    // Só o que está na matriz (depósito e lojas): peça em maleta não pode ser vendida no marketplace.
    return sql<number>`coalesce((select sum(s.quantidade) from ${saldos} s join ${locaisEstoque} l on l.id = s.local_id where s.produto_id = ${produtos.id} and l.tipo in ('deposito', 'loja')), 0)::int`;
  }

  async listar() {
    const l = await this.db
      .select({ id: produtos.id, referencia: produtos.referencia, codigoBarras: produtos.codigoBarras, descricao: produtos.descricao, categoria: categorias.nome, preco: produtos.preco, precoMarketplace: produtos.precoMarketplace, fotos: produtos.fotos, tituloMarketplace: produtos.tituloMarketplace, descricaoCompleta: produtos.descricaoCompleta, medidas: produtos.medidas, dadosEstimados: produtos.dadosEstimados, sugestao: produtos.sugestaoMarketplace, estoque: this.estoqueSql(), anuncio: mlAnuncios })
      .from(produtos)
      .leftJoin(categorias, eq(categorias.id, produtos.categoriaId))
      .leftJoin(mlAnuncios, eq(mlAnuncios.produtoId, produtos.id))
      .where(and(eq(produtos.ativo, true), sql`${produtos.marketplaces} ? ${CANAL_ML}`))
      .orderBy(produtos.descricao);
    const itens = l.map((p) => ({ ...p, pendencias: pendencias({ ...p, fotos: p.fotos ?? [], medidas: p.medidas ?? {} }) }));
    return { itens, execucao: this.execucao, prontas: itens.filter((i) => !i.pendencias.length).length };
  }

  /** Sugere peças para começar: as mais vendidas nos últimos 90 dias que têm estoque na matriz e foto. */
  async sugerir(limite: number) {
    const desde = new Date(Date.now() - 90 * 86400_000);
    const vendidas = sql<number>`coalesce((select sum(vi.quantidade) from ${vendaItens} vi join ${vendas} v on v.id = vi.venda_id where vi.produto_id = ${produtos.id} and v.status = 'concluida' and v.criado_em >= ${desde.toISOString()}), 0)::int`;
    const r = await this.db
      .select({ id: produtos.id, referencia: produtos.referencia, descricao: produtos.descricao, preco: produtos.preco, fotos: produtos.fotos, vendidas, estoque: this.estoqueSql() })
      .from(produtos)
      .where(and(eq(produtos.ativo, true), sql`jsonb_array_length(${produtos.fotos}) > 0`, sql`not (${produtos.marketplaces} ? ${CANAL_ML})`, sql`${produtos.preco} > 0`))
      .orderBy(desc(vendidas), desc(produtos.preco))
      .limit(limite * 4);
    return r.filter((p) => p.estoque > 0).slice(0, limite).map((p) => ({ ...p, foto: (p.fotos ?? [])[0] ?? null, fotos: undefined }));
  }

  async selecionar(ids: string[], incluir: boolean, usuarioId: string) {
    if (!ids.length) return { alterados: 0 };
    if (!incluir) {
      const pub = await this.db.select({ d: produtos.descricao }).from(mlAnuncios).innerJoin(produtos, eq(produtos.id, mlAnuncios.produtoId)).where(and(inArray(mlAnuncios.produtoId, ids), sql`${mlAnuncios.itemId} is not null and ${mlAnuncios.status} in ('active', 'publicando')`)).limit(3);
      if (pub.length) throw new BadRequestException(`Está no ar no Mercado Livre: ${pub.map((x) => x.d).join(', ')}. Pause o anúncio antes de tirar da seleção.`);
    }
    const r = incluir
      ? await this.db.update(produtos).set({ marketplaces: sql`(select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements_text(${produtos.marketplaces} || ${JSON.stringify([CANAL_ML])}::jsonb) x)` }).where(inArray(produtos.id, ids)).returning({ id: produtos.id })
      : await this.db.update(produtos).set({ marketplaces: sql`${produtos.marketplaces} - ${CANAL_ML}` }).where(inArray(produtos.id, ids)).returning({ id: produtos.id });
    await this.auditoria.registrar({ usuarioId, acao: incluir ? 'marketplace_incluir' : 'marketplace_tirar', entidade: 'produto', entidadeId: null, dados: { canal: CANAL_ML, ids } });
    return { alterados: r.length };
  }

  /** Começa a completar as peças com IA em segundo plano. O resultado fica como sugestão até alguém revisar. */
  completar(ids: string[], op: OpcoesCompletar, usuarioId: string) {
    if (this.execucao.rodando) throw new BadRequestException('Já tem um preenchimento com IA em andamento. Espere terminar.');
    if (!ids.length) throw new BadRequestException('Escolha as peças.');
    if (!op.fotos && !op.textos && !op.medidas && !op.preco) throw new BadRequestException('Escolha o que completar.');
    this.execucao = { rodando: true, total: ids.length, feitos: 0, atual: null, falhas: [], inicio: new Date().toISOString(), fim: null };
    void (async () => {
      for (const id of ids) {
        try { await this.completarUma(id, op, usuarioId); }
        catch (e) { this.execucao.falhas.push({ peca: this.execucao.atual ?? id, erro: (e as Error).message.slice(0, 200) }); }
        this.execucao.feitos++;
      }
      this.execucao.rodando = false; this.execucao.atual = null; this.execucao.fim = new Date().toISOString();
    })();
    return this.execucao;
  }

  private async lerFoto(url: string) {
    if (!url.startsWith('/api/fotos/')) return null;
    const nome = url.slice('/api/fotos/'.length);
    const caminho = this.arquivos.caminhoFoto(nome);
    const mime = TIPOS[(nome.split('.').pop() ?? '').toLowerCase()];
    if (!caminho || !mime) return null;
    try { return { conteudo: await readFile(caminho), mime }; } catch { return null; }
  }

  /** Peso e embalagem de peças parecidas (mesma categoria; se não houver, de todas). */
  private async medidasParecidas(categoriaId: string | null) {
    const pegar = async (cat: string | null) => {
      const r = await this.db.select({ m: produtos.medidas }).from(produtos).where(and(sql`(${produtos.medidas}->>'peso')::numeric > 0`, sql`not (${produtos.dadosEstimados} ? 'peso')`, cat ? eq(produtos.categoriaId, cat) : sql`true`)).limit(400);
      return r.map((x) => x.m);
    };
    let base = categoriaId ? await pegar(categoriaId) : [];
    let fonte = 'peças da mesma categoria';
    if (base.length < 3) { base = await pegar(null); fonte = 'peças parecidas do catálogo'; }
    return { peso: mediana(base.map((m) => Number(m.peso)).filter((x) => x > 0)), n: base.length, fonte };
  }

  private async completarUma(id: string, op: OpcoesCompletar, usuarioId: string) {
    const [p] = await this.db.select({ p: produtos, categoria: categorias.nome }).from(produtos).leftJoin(categorias, eq(categorias.id, produtos.categoriaId)).where(eq(produtos.id, id));
    if (!p) throw new NotFoundException('Peça não encontrada.');
    const prod = p.p;
    this.execucao.atual = `${prod.referencia ?? prod.codigoBarras} · ${prod.descricao}`;
    const s: SugestaoMarketplace = { ...(prod.sugestaoMarketplace ?? { fotos: [], estimados: [], avisos: [] }), geradoEm: new Date().toISOString(), avisos: [] };
    s.fotos = s.fotos ?? []; s.estimados = s.estimados ?? [];
    const fotos = prod.fotos ?? [];
    if (op.fotos) {
      const faltam = FOTOS_MINIMAS - fotos.length - s.fotos.length;
      if (!fotos.length) s.avisos.push('Sem foto real: tire uma foto da peça (pode ser no celular) para a IA gerar as outras. A IA não inventa uma peça que ela nunca viu.');
      else if (faltam > 0) {
        const origem = await this.lerFoto(fotos[0]);
        if (!origem) s.avisos.push('Não consegui abrir a primeira foto da peça para usar de base.');
        else {
          const usados = new Set(s.fotos.map((f) => f.estilo));
          const estilos = ORDEM_ESTILOS.filter((e) => !usados.has(e)).slice(0, faltam);
          for (const e of estilos) {
            const png = await this.ia.gerarImagem({ prompt: `${ESTILOS[e].prompt} ${REGRA_FIEL} A peça é: ${prod.descricao}.`, imagens: [origem], tamanho: e === 'modelo' ? '1024x1536' : '1024x1024', usuarioId });
            const url = await this.arquivos.salvarFoto(`ia:${prod.id}:${createHash('sha1').update(png).digest('hex')}`, png, 'image/png');
            s.fotos.push({ url, estilo: e });
          }
        }
      }
    }
    if (op.textos) {
      const dados = {
        peca: prod.descricao, categoria: p.categoria, referencia: prod.referencia, banho: prod.tipoBanho, milesimos: prod.milesimos, pesoBanho: prod.pesoBanho, cor: prod.cor, tamanho: prod.tamanho,
        medidas: Object.fromEntries(Object.entries(prod.medidas ?? {}).filter(([k]) => !k.startsWith('pacote') && k !== 'peso')), descricaoAtual: prod.descricaoCompleta,
      };
      const r = await this.ia.perguntarJson<{ titulo?: string; descricao?: string }>({
        recurso: 'sugestao',
        maxTokens: 900,
        usuarioId,
        sistema: `Você escreve anúncios do Mercado Livre para a Aritana Semijoias (semijoias de Vila Velha, ES). Use SÓ os dados da peça que vierem: não invente material, pedra, medida, banho, milésimos, garantia ou prazo que não estejam nos dados. Se um dado não vier, não fale dele.
Responda só com JSON: {"titulo": "...", "descricao": "..."}.
- titulo: até ${TITULO_MAX} caracteres, sem emojis, sem CAIXA ALTA, sem palavras como "promoção", "frete grátis" ou "original". Ordem: tipo da peça + característica principal + banho (se vier) + "Aritana". Ex.: "Brinco Argola Média Lisa Banhado a Ouro 18k Aritana".
- descricao: texto corrido em português, 3 a 6 parágrafos curtos: o que é a peça, detalhes (só os que vierem nos dados), como combinar, cuidados com semijoias (evitar água, perfume e produtos químicos; guardar separada). Sem links, telefones, e-mails ou redes sociais (o Mercado Livre proíbe). Use \\n entre parágrafos.`,
        mensagens: [{ role: 'user', content: JSON.stringify(dados) }],
      });
      const titulo = (r.titulo ?? '').replace(/\s+/g, ' ').trim();
      if (titulo) s.titulo = titulo.length > TITULO_MAX ? titulo.slice(0, TITULO_MAX).replace(/\s+\S*$/, '') : titulo;
      if (r.descricao?.trim()) s.descricao = r.descricao.trim().slice(0, 4000);
    }
    if (op.medidas) {
      if (!(Number(prod.medidas?.peso) > 0)) {
        const m = await this.medidasParecidas(prod.categoriaId);
        if (m.peso) { s.peso = Math.round(m.peso); if (!s.estimados.includes('peso')) s.estimados.push('peso'); s.avisos.push(`Peso estimado pela mediana de ${m.n} ${m.fonte}: confira na balança.`); }
        else s.avisos.push('Nenhuma peça parecida tem peso cadastrado: pese a peça.');
      }
      const md = prod.medidas ?? {};
      if (!(md.pacoteAltura > 0 && md.pacoteLargura > 0 && md.pacoteComprimento > 0)) { s.pacote = op.pacote; if (!s.estimados.includes('embalagem')) s.estimados.push('embalagem'); }
    }
    if (op.preco && !(Number(prod.precoMarketplace) > 0) && prod.preco > 0) s.preco = precoVitrine(Math.round(prod.preco * (1 + op.acrescimoPct / 100)));
    await this.db.update(produtos).set({ sugestaoMarketplace: s }).where(eq(produtos.id, prod.id));
    await this.auditoria.registrar({ usuarioId, acao: 'marketplace_sugestao_ia', entidade: 'produto', entidadeId: prod.id, dados: { fotos: s.fotos.length, titulo: !!s.titulo, descricao: !!s.descricao, peso: s.peso ?? null, preco: s.preco ?? null } });
  }

  /** Aplica na peça o que a pessoa aprovou da sugestão (pode ter editado antes). */
  async aprovar(id: string, d: { fotos: string[]; titulo?: string | null; descricao?: string | null; peso?: number | null; pacote?: { altura: number; largura: number; comprimento: number } | null; preco?: number | null }, usuarioId: string) {
    const [p] = await this.db.select().from(produtos).where(eq(produtos.id, id));
    if (!p) throw new NotFoundException('Peça não encontrada.');
    const s = p.sugestaoMarketplace;
    const sugeridas = new Set((s?.fotos ?? []).map((f) => f.url));
    const novas = d.fotos.filter((u) => sugeridas.has(u));
    const fotos = [...(p.fotos ?? []), ...novas.filter((u) => !(p.fotos ?? []).includes(u))].slice(0, 12);
    const medidas = { ...(p.medidas ?? {}) };
    const estimados = new Set(p.dadosEstimados ?? []);
    if (d.peso && d.peso > 0) { medidas.peso = d.peso; if (s?.estimados?.includes('peso') && d.peso === s.peso) estimados.add('peso'); else estimados.delete('peso'); }
    if (d.pacote) {
      medidas.pacoteAltura = d.pacote.altura; medidas.pacoteLargura = d.pacote.largura; medidas.pacoteComprimento = d.pacote.comprimento;
      if (s?.estimados?.includes('embalagem')) estimados.add('embalagem'); else estimados.delete('embalagem');
    }
    if (d.titulo && d.titulo.length > TITULO_MAX) throw new BadRequestException(`O título do Mercado Livre tem no máximo ${TITULO_MAX} letras.`);
    await this.db.update(produtos).set({
      fotos, medidas, dadosEstimados: [...estimados],
      ...(d.titulo ? { tituloMarketplace: d.titulo.trim() } : {}),
      ...(d.descricao ? { descricaoCompleta: d.descricao.trim() } : {}),
      ...(d.preco && d.preco > 0 ? { precoMarketplace: d.preco } : {}),
      sugestaoMarketplace: null,
    }).where(eq(produtos.id, id));
    await this.auditoria.registrar({ usuarioId, acao: 'marketplace_aprovar', entidade: 'produto', entidadeId: id, dados: { fotos: novas.length, titulo: d.titulo ?? null, peso: d.peso ?? null, preco: d.preco ?? null, estimados: [...estimados] } });
    return { ok: true };
  }

  async descartar(id: string, usuarioId: string) {
    await this.db.update(produtos).set({ sugestaoMarketplace: null }).where(eq(produtos.id, id));
    await this.auditoria.registrar({ usuarioId, acao: 'marketplace_descartar', entidade: 'produto', entidadeId: id, dados: {} });
    return { ok: true };
  }

  /** Edição direta dos dados do anúncio (sem IA): título, preço, peso e embalagem conferidos. */
  async editar(id: string, d: { titulo?: string | null; preco?: number | null; peso?: number | null; pacote?: { altura: number; largura: number; comprimento: number } | null }, usuarioId: string) {
    const [p] = await this.db.select().from(produtos).where(eq(produtos.id, id));
    if (!p) throw new NotFoundException('Peça não encontrada.');
    const medidas = { ...(p.medidas ?? {}) };
    const estimados = new Set(p.dadosEstimados ?? []);
    if (d.peso !== undefined && d.peso !== null) { medidas.peso = d.peso; estimados.delete('peso'); }
    if (d.pacote) { medidas.pacoteAltura = d.pacote.altura; medidas.pacoteLargura = d.pacote.largura; medidas.pacoteComprimento = d.pacote.comprimento; estimados.delete('embalagem'); }
    await this.db.update(produtos).set({ medidas, dadosEstimados: [...estimados], ...(d.titulo !== undefined ? { tituloMarketplace: d.titulo?.trim() || null } : {}), ...(d.preco !== undefined ? { precoMarketplace: d.preco || null } : {}) }).where(eq(produtos.id, id));
    await this.auditoria.registrar({ usuarioId, acao: 'marketplace_editar', entidade: 'produto', entidadeId: id, dados: d });
    return { ok: true };
  }
}
