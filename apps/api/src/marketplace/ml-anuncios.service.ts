import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { AuditoriaService } from '../comum/auditoria.service';
import { DB, type Db } from '../comum/db.module';
import { urlPublica } from '../comum/url';
import { ConfiguracoesService } from '../configuracoes/configuracoes.service';
import { locaisEstoque, mlAnuncios, mlPedidos, produtos, saldos, type AtributoMl } from '../db/schema';
import { CANAL_ML, pendencias } from './marketplace.service';
import { ErroMl, MlClienteService } from './ml-cliente.service';

interface AtributoCategoria { id: string; name: string; value_type?: string; tags?: Record<string, boolean> | string[]; values?: { id: string; name: string }[]; allowed_units?: { id: string; name: string }[]; hint?: string }
export interface CampoFicha { id: string; nome: string; obrigatorio: boolean; opcoes: { id: string; nome: string }[]; livre: boolean; dica: string | null }
interface ItemMl { id: string; status: string; permalink?: string; price?: number; available_quantity?: number; seller_id?: number; variations?: unknown[]; category_id?: string; title?: string }

const tem = (a: AtributoCategoria, t: string) => (Array.isArray(a.tags) ? a.tags.includes(t) : !!a.tags?.[t]);
/** O sistema preenche sozinho com o cadastro da peça. */
const AUTOMATICOS = new Set(['BRAND', 'MODEL', 'GTIN', 'SELLER_SKU', 'ITEM_CONDITION', 'SELLER_PACKAGE_HEIGHT', 'SELLER_PACKAGE_WIDTH', 'SELLER_PACKAGE_LENGTH', 'SELLER_PACKAGE_WEIGHT']);
const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
/** GTIN de verdade: 8, 12, 13 ou 14 dígitos com o verificador certo (código interno não pode ir como GTIN). */
export function gtinValido(v: string | null | undefined) {
  const s = (v ?? '').trim();
  if (!/^(\d{8}|\d{12,14})$/.test(s) || /^0+$/.test(s) || (s.length === 13 && s.startsWith('2'))) return false;
  const d = s.split('').map(Number); const dv = d.pop()!;
  return (10 - (d.reverse().reduce((t, x, i) => t + x * (i % 2 ? 1 : 3), 0) % 10)) % 10 === dv;
}

/** Publicação das peças no Mercado Livre e o espelho de estoque e preço. */
@Injectable()
export class MlAnunciosService {
  private readonly log = new Logger('Mercado Livre · anúncios');
  private readonly categorias = new Map<string, { ate: number; nome: string; atributos: AtributoCategoria[] }>();
  private sincronizando: Promise<{ atualizados: number; erros: number }> | null = null;

  constructor(@Inject(DB) private readonly db: Db, private readonly ml: MlClienteService, private readonly config: ConfiguracoesService, private readonly auditoria: AuditoriaService) {}

  /** Só religa outra conta se não houver anúncio publicado pela anterior. */
  async podeTrocarConta(vendedorId: string) {
    if (!this.ml.vendedorId || this.ml.vendedorId === vendedorId) return true;
    const [a] = await this.db.select({ id: mlAnuncios.id }).from(mlAnuncios).where(and(isNotNull(mlAnuncios.itemId), ne(mlAnuncios.status, 'closed'))).limit(1);
    return !a;
  }

  async local() {
    const c = await this.config.ler('mercado_livre');
    if (!c.localId) return null;
    const [l] = await this.db.select().from(locaisEstoque).where(and(eq(locaisEstoque.id, c.localId), eq(locaisEstoque.ativo, true)));
    return l && l.tipo !== 'maleta' ? l : null;
  }

  async criarLocal(usuarioId: string) {
    const [matriz] = await this.db.select().from(locaisEstoque).where(and(eq(locaisEstoque.tipo, 'deposito'), eq(locaisEstoque.ativo, true))).orderBy(locaisEstoque.criadoEm).limit(1);
    if (!matriz) throw new BadRequestException('Não achei o depósito da matriz.');
    const [ja] = await this.db.select().from(locaisEstoque).where(and(eq(locaisEstoque.nome, CANAL_ML), eq(locaisEstoque.ativo, true))).limit(1);
    const l = ja ?? (await this.db.insert(locaisEstoque).values({ empresaId: matriz.empresaId, nome: CANAL_ML, tipo: 'deposito' }).returning())[0];
    await this.config.salvar('mercado_livre', { ...(await this.config.ler('mercado_livre')), localId: l.id });
    await this.auditoria.registrar({ usuarioId, acao: 'criar', entidade: 'local_estoque', entidadeId: l.id, dados: { nome: l.nome } });
    return l;
  }

  /** O que dá para vender lá: saldo do local menos o que já foi vendido e ainda não virou venda aqui. */
  async disponivel(ids: string[]) {
    const l = await this.local();
    const r = new Map<string, number>(ids.map((i) => [i, 0]));
    if (!l || !ids.length) return r;
    for (const s of await this.db.select({ id: saldos.produtoId, q: saldos.quantidade }).from(saldos).where(and(eq(saldos.localId, l.id), inArray(saldos.produtoId, ids)))) r.set(s.id, s.q);
    const pend = await this.db.select({ itens: mlPedidos.itens }).from(mlPedidos).where(and(inArray(mlPedidos.status, ['pago', 'aguardando']), isNull(mlPedidos.vendaId)));
    for (const p of pend) for (const i of p.itens) if (i.produtoId && r.has(i.produtoId)) r.set(i.produtoId, r.get(i.produtoId)! - i.quantidade);
    for (const [k, v] of r) r.set(k, Math.max(0, v));
    return r;
  }

  /** Quanto cada peça da seleção tem no local do Mercado Livre. */
  async disponivelDaSelecao() {
    const l = await this.db.select({ id: produtos.id }).from(produtos).where(and(eq(produtos.ativo, true), sql`${produtos.marketplaces} ? ${CANAL_ML}`));
    return Object.fromEntries(await this.disponivel(l.map((x) => x.id)));
  }

  private async categoria(id: string) {
    if (!/^MLB\d+$/.test(id)) throw new BadRequestException('Categoria inválida.');
    const c = this.categorias.get(id);
    if (c && c.ate > Date.now()) return c;
    const [info, atributos] = await Promise.all([
      this.ml.chamar<{ name: string; path_from_root?: { name: string }[] }>('GET', `/categories/${id}`),
      this.ml.chamar<AtributoCategoria[]>('GET', `/categories/${id}/attributes`),
    ]);
    const novo = { ate: Date.now() + 12 * 3600_000, nome: info.path_from_root?.map((x) => x.name).join(' › ') || info.name, atributos };
    this.categorias.set(id, novo);
    return novo;
  }

  private async peca(id: string) {
    const [p] = await this.db.select().from(produtos).where(eq(produtos.id, id));
    if (!p) throw new NotFoundException('Peça não encontrada.');
    const [a] = await this.db.select().from(mlAnuncios).where(eq(mlAnuncios.produtoId, id));
    return { p, a: a ?? null };
  }

  /** Categoria sugerida e os campos que o Mercado Livre pede e o cadastro não tem. */
  async ficha(produtoId: string, categoriaId?: string) {
    const { p, a } = await this.peca(produtoId);
    const busca = p.tituloMarketplace || p.descricao;
    const sug = await this.ml.chamar<{ category_id: string; category_name: string; domain_name?: string }[]>('GET', `/sites/MLB/domain_discovery/search?limit=6&q=${encodeURIComponent(busca)}`).catch(() => []);
    const escolhida = categoriaId ?? a?.categoriaId ?? sug[0]?.category_id;
    const sugestoes = [...new Map(sug.map((s) => [s.category_id, { id: s.category_id, nome: s.domain_name && s.domain_name !== s.category_name ? `${s.category_name} (${s.domain_name})` : s.category_name }])).values()];
    if (!escolhida) return { categoria: null, sugestoes, campos: [] as CampoFicha[], valores: [] as AtributoMl[], copiados: false };
    const c = await this.categoria(escolhida);
    const campos = this.campos(c.atributos, p.ean);
    let valores = a?.categoriaId === escolhida ? a.atributos : [];
    let copiados = false;
    if (!valores.length) {
      // Mesma categoria já preenchida antes: vem como ponto de partida, para a pessoa conferir.
      const [ult] = await this.db.select({ atributos: mlAnuncios.atributos }).from(mlAnuncios).where(and(eq(mlAnuncios.categoriaId, escolhida), ne(mlAnuncios.produtoId, produtoId), sql`jsonb_array_length(${mlAnuncios.atributos}) > 0`)).orderBy(desc(mlAnuncios.atualizadoEm)).limit(1);
      if (ult) { valores = ult.atributos.filter((v) => !['COLOR', 'SIZE', 'LENGTH', 'WIDTH', 'DIAMETER'].includes(v.id)); copiados = valores.length > 0; }
      if (p.cor && !valores.some((v) => v.id === 'COLOR')) { const f = campos.find((x) => x.id === 'COLOR'); const o = f?.opcoes.find((x) => semAcento(x.nome) === semAcento(p.cor!)); if (f) valores = [...valores, o ? { id: 'COLOR', value_id: o.id, value_name: o.nome } : { id: 'COLOR', value_name: p.cor }]; }
      if (!valores.some((v) => v.id === 'EMPTY_GTIN_REASON')) { const o = campos.find((x) => x.id === 'EMPTY_GTIN_REASON')?.opcoes.find((x) => /nao tem codigo/.test(semAcento(x.nome))); if (o) valores = [...valores, { id: 'EMPTY_GTIN_REASON', value_id: o.id, value_name: o.nome }]; }
    }
    return { categoria: { id: escolhida, nome: c.nome }, sugestoes, campos, valores, copiados };
  }

  private campos(atributos: AtributoCategoria[], ean: string | null): CampoFicha[] {
    const semGtin = !gtinValido(ean);
    const gtin = atributos.find((a) => a.id === 'GTIN');
    const gtinPedido = !!gtin && (tem(gtin, 'required') || tem(gtin, 'conditional_required') || tem(gtin, 'new_required'));
    return atributos
      .filter((a) => {
        if (a.id === 'EMPTY_GTIN_REASON') return semGtin;
        if (AUTOMATICOS.has(a.id) || tem(a, 'read_only') || tem(a, 'fixed') || tem(a, 'hidden')) return false;
        return tem(a, 'required') || tem(a, 'new_required') || tem(a, 'conditional_required') || tem(a, 'catalog_required') || a.id === 'COLOR';
      })
      .map((a) => ({ id: a.id, nome: a.name, obrigatorio: a.id === 'EMPTY_GTIN_REASON' ? gtinPedido : tem(a, 'required') || tem(a, 'new_required'), opcoes: (a.values ?? []).slice(0, 300).map((v) => ({ id: v.id, nome: v.name })), livre: a.value_type !== 'list' && a.value_type !== 'boolean', dica: a.hint ?? (a.allowed_units?.length ? `Com a unidade (${a.allowed_units.map((u) => u.name).slice(0, 4).join(', ')})` : null) }));
  }

  async salvarFicha(produtoId: string, d: { categoriaId: string; atributos: AtributoMl[] }, usuarioId: string) {
    await this.peca(produtoId);
    const c = await this.categoria(d.categoriaId);
    const conhecidos = new Set(c.atributos.map((a) => a.id));
    const atributos = d.atributos.filter((a) => conhecidos.has(a.id) && !AUTOMATICOS.has(a.id) && (a.value_id || a.value_name?.trim()));
    const v = { categoriaId: d.categoriaId, categoriaNome: c.nome, atributos, erro: null, atualizadoEm: new Date() };
    await this.db.insert(mlAnuncios).values({ produtoId, ...v }).onConflictDoUpdate({ target: mlAnuncios.produtoId, set: v });
    await this.auditoria.registrar({ usuarioId, acao: 'ml_ficha', entidade: 'produto', entidadeId: produtoId, dados: { categoria: d.categoriaId, atributos } });
    return { ok: true };
  }

  private async montar(produtoId: string) {
    const { p, a } = await this.peca(produtoId);
    const cfg = await this.config.ler('mercado_livre');
    if (!(await this.local())) throw new BadRequestException('Escolha o local de estoque do Mercado Livre antes de publicar.');
    const quantidade = (await this.disponivel([produtoId])).get(produtoId) ?? 0;
    const falta = pendencias({ ...p, fotos: p.fotos ?? [], medidas: p.medidas ?? {}, estoque: 1 });
    if (falta.length) throw new BadRequestException('A peça ainda tem pendências. Complete os dados antes de publicar.');
    if (quantidade <= 0) throw new BadRequestException('Sem peça no local do Mercado Livre. Transfira pelo Estoque antes de publicar.');
    if (!a?.categoriaId) throw new BadRequestException('Escolha a categoria e salve a ficha do Mercado Livre.');
    const c = await this.categoria(a.categoriaId);
    const vazios = this.campos(c.atributos, p.ean).filter((f) => f.obrigatorio && !a.atributos.some((x) => x.id === f.id));
    if (vazios.length) throw new BadRequestException(`Preencha na ficha: ${vazios.map((f) => f.nome).join(', ')}.`);
    const m = p.medidas ?? {};
    const cm = (v: number) => `${Math.ceil(v)} cm`;
    const gtin = gtinValido(p.ean);
    const attributes: AtributoMl[] = [
      { id: 'BRAND', value_name: 'Aritana' },
      { id: 'MODEL', value_name: p.referencia || p.codigoBarras },
      { id: 'SELLER_SKU', value_name: p.codigoBarras },
      ...(gtin ? [{ id: 'GTIN', value_name: p.ean! }] : []),
      { id: 'SELLER_PACKAGE_HEIGHT', value_name: cm(m.pacoteAltura) },
      { id: 'SELLER_PACKAGE_WIDTH', value_name: cm(m.pacoteLargura) },
      { id: 'SELLER_PACKAGE_LENGTH', value_name: cm(m.pacoteComprimento) },
      { id: 'SELLER_PACKAGE_WEIGHT', value_name: `${Math.ceil(Number(m.peso) + cfg.pesoEmbalagemG)} g` },
      ...a.atributos.filter((x) => !(gtin && x.id === 'EMPTY_GTIN_REASON')),
    ];
    const corpo = {
      category_id: a.categoriaId,
      price: p.precoMarketplace! / 100,
      currency_id: 'BRL',
      available_quantity: quantidade,
      buying_mode: 'buy_it_now',
      condition: 'new',
      listing_type_id: cfg.tipoAnuncio,
      pictures: (p.fotos ?? []).slice(0, 10).map((f) => ({ source: f.startsWith('http') ? f : `${urlPublica()}${f}` })),
      attributes,
      ...(cfg.garantiaDias > 0 ? { sale_terms: [{ id: 'WARRANTY_TYPE', value_name: 'Garantia do vendedor' }, { id: 'WARRANTY_TIME', value_name: `${cfg.garantiaDias} dias` }] } : {}),
      shipping: { mode: 'me2', local_pick_up: false, free_shipping: false },
    };
    return { p, a, corpo, quantidade };
  }

  /** Conta no modelo novo ("User Products") manda family_name no lugar de title; o Mercado Livre recusa os dois juntos. */
  private async comTitulo<T>(corpo: object, titulo: string, chamar: (c: object) => Promise<T>) {
    const eu = await this.ml.chamar<{ tags?: string[] }>('GET', '/users/me');
    const novo = !!eu.tags?.includes('user_product_seller');
    const com = (n: boolean) => ({ ...corpo, ...(n ? { family_name: titulo } : { title: titulo }) });
    try { return await chamar(com(novo)); }
    catch (e) {
      if (e instanceof ErroMl && e.http === 400 && /family_name|\btitle\b/i.test(JSON.stringify(e.corpo)) && /required|invalid_fields|not allowed/i.test(JSON.stringify(e.corpo))) return chamar(com(!novo));
      throw e;
    }
  }

  /** Confere com o Mercado Livre sem publicar nada. */
  async conferir(produtoId: string) {
    const { p, corpo } = await this.montar(produtoId);
    await this.comTitulo(corpo, p.tituloMarketplace!, (c) => this.ml.chamar('POST', '/items/validate', c));
    return { ok: true };
  }

  async publicar(produtoId: string, usuarioId: string) {
    const { p, a, corpo, quantidade } = await this.montar(produtoId);
    if (a.itemId && a.status !== 'closed') throw new BadRequestException('Esta peça já está publicada.');
    // Trava: dois cliques não criam dois anúncios. Se o servidor cair no meio, libera depois de 5 minutos.
    const [trava] = await this.db.update(mlAnuncios).set({ status: 'publicando', erro: null, atualizadoEm: new Date() }).where(and(eq(mlAnuncios.id, a.id), sql`(${mlAnuncios.status} <> 'publicando' or ${mlAnuncios.atualizadoEm} < now() - interval '5 minutes')`)).returning();
    if (!trava) throw new BadRequestException('Esta peça já está sendo publicada.');
    try {
      let item = await this.acharPeloSku(p.codigoBarras);
      const achado = !!item;
      if (!item) {
        await this.comTitulo(corpo, p.tituloMarketplace!, (c) => this.ml.chamar('POST', '/items/validate', c));
        item = await this.comTitulo(corpo, p.tituloMarketplace!, (c) => this.ml.chamar<ItemMl>('POST', '/items', c));
      }
      let erro: string | null = achado ? 'Já existia um anúncio com o código desta peça: ele foi ligado aqui, sem criar outro.' : null;
      // Grava o código antes da descrição: se ela falhar, o anúncio não se perde.
      await this.db.update(mlAnuncios).set({ itemId: item.id, status: item.status, link: item.permalink ?? null, quantidadeEnviada: achado ? null : quantidade, precoEnviado: achado ? null : p.precoMarketplace, publicadoEm: new Date(), sincronizadoEm: new Date(), erro, atualizadoEm: new Date() }).where(eq(mlAnuncios.id, a.id));
      if (!achado) {
        try { await this.ml.chamar('POST', `/items/${item.id}/description`, { plain_text: p.descricaoCompleta }); }
        catch (e) { erro = `Publicado, mas a descrição não entrou: ${(e as Error).message}`; await this.db.update(mlAnuncios).set({ erro }).where(eq(mlAnuncios.id, a.id)); }
      }
      await this.auditoria.registrar({ usuarioId, acao: 'ml_publicar', entidade: 'produto', entidadeId: produtoId, dados: { itemId: item.id, quantidade, preco: p.precoMarketplace, achado } });
      return { itemId: item.id, status: item.status, link: item.permalink ?? null, aviso: erro };
    } catch (e) {
      await this.db.update(mlAnuncios).set({ status: a.itemId ? 'closed' : 'rascunho', erro: (e as Error).message.slice(0, 600), atualizadoEm: new Date() }).where(and(eq(mlAnuncios.id, a.id), eq(mlAnuncios.status, 'publicando')));
      throw e;
    }
  }

  private async acharPeloSku(sku: string): Promise<ItemMl | null> {
    const r = await this.ml.chamar<{ results?: string[] }>('GET', `/users/${this.ml.vendedorId}/items/search?seller_sku=${encodeURIComponent(sku)}`);
    for (const id of (r.results ?? []).slice(0, 5)) {
      const i = await this.ml.chamar<ItemMl>('GET', `/items/${id}`);
      if (i.status !== 'closed' && !i.variations?.length) return i;
    }
    return null;
  }

  /** Assume um anúncio que já existia lá: daqui para a frente o estoque dele segue o local do Mercado Livre. */
  async vincular(produtoId: string, codigo: string, usuarioId: string) {
    const num = codigo.match(/MLB-?(\d{6,})/i)?.[1];
    if (!num) throw new BadRequestException('Informe o código do anúncio (MLB…) ou cole o link dele.');
    const { p, a } = await this.peca(produtoId);
    if (a?.itemId && a.status !== 'closed') throw new BadRequestException('Esta peça já tem anúncio.');
    if (((await this.disponivel([produtoId])).get(produtoId) ?? 0) <= 0) throw new BadRequestException('Sem peça no local do Mercado Livre: ao ligar, o anúncio ficaria zerado. Transfira as peças antes.');
    const i = await this.ml.chamar<ItemMl>('GET', `/items/MLB${num}`);
    if (String(i.seller_id) !== this.ml.vendedorId) throw new BadRequestException('Este anúncio não é da conta conectada.');
    if (i.variations?.length) throw new BadRequestException('Anúncio com variações não dá para ligar a uma peça só.');
    const [outro] = await this.db.select({ id: mlAnuncios.id }).from(mlAnuncios).where(and(eq(mlAnuncios.itemId, i.id), ne(mlAnuncios.produtoId, produtoId)));
    if (outro) throw new BadRequestException('Este anúncio já está ligado a outra peça.');
    // O preço que está lá passa a ser o preço ML da peça: ligar não muda o preço de ninguém.
    const preco = Math.round((i.price ?? 0) * 100);
    const v = { itemId: i.id, status: i.status, link: i.permalink ?? null, categoriaId: i.category_id ?? null, quantidadeEnviada: null, precoEnviado: preco, erro: null, publicadoEm: new Date(), atualizadoEm: new Date() };
    await this.db.insert(mlAnuncios).values({ produtoId, ...v }).onConflictDoUpdate({ target: mlAnuncios.produtoId, set: v });
    await this.db.update(produtos).set({ precoMarketplace: preco, marketplaces: [...new Set([...(p.marketplaces ?? []), CANAL_ML])] }).where(eq(produtos.id, produtoId));
    await this.auditoria.registrar({ usuarioId, acao: 'ml_vincular', entidade: 'produto', entidadeId: produtoId, dados: { itemId: i.id, preco } });
    return { ok: true, itemId: i.id };
  }

  async mudarStatus(produtoId: string, status: 'active' | 'paused', usuarioId: string) {
    const { a } = await this.peca(produtoId);
    if (!a?.itemId) throw new BadRequestException('Esta peça não está publicada.');
    const i = await this.ml.chamar<ItemMl>('PUT', `/items/${a.itemId}`, { status });
    await this.db.update(mlAnuncios).set({ status: i.status ?? status, erro: null, atualizadoEm: new Date() }).where(eq(mlAnuncios.id, a.id));
    await this.auditoria.registrar({ usuarioId, acao: status === 'paused' ? 'ml_pausar' : 'ml_reativar', entidade: 'produto', entidadeId: produtoId, dados: { itemId: a.itemId } });
    return { status: i.status ?? status };
  }

  /** Aviso do Mercado Livre de que o anúncio mudou por lá (pausado, em revisão, encerrado). */
  async atualizarDoMl(itemId: string) {
    const [a] = await this.db.select().from(mlAnuncios).where(eq(mlAnuncios.itemId, itemId));
    if (!a) return;
    const i = await this.ml.chamar<ItemMl>('GET', `/items/${itemId}`);
    await this.db.update(mlAnuncios).set({ status: i.status, link: i.permalink ?? a.link, atualizadoEm: new Date() }).where(eq(mlAnuncios.id, a.id));
  }

  /** Manda estoque e preço que mudaram aqui desde o último envio. */
  sincronizar() {
    this.sincronizando ??= this.rodarSincronia().finally(() => { this.sincronizando = null; });
    return this.sincronizando;
  }

  private async rodarSincronia() {
    const r = { atualizados: 0, erros: 0 };
    if (!this.ml.conectado || !(await this.local())) return r;
    const l = await this.db.select({ a: mlAnuncios, preco: produtos.precoMarketplace, ativo: produtos.ativo }).from(mlAnuncios).innerJoin(produtos, eq(produtos.id, mlAnuncios.produtoId)).where(and(isNotNull(mlAnuncios.itemId), notInArray(mlAnuncios.status, ['closed', 'publicando', 'rascunho'])));
    const disp = await this.disponivel(l.map((x) => x.a.produtoId));
    for (const { a, preco, ativo } of l) {
      const q = ativo ? disp.get(a.produtoId) ?? 0 : 0;
      const corpo: Record<string, number> = {};
      if (q !== a.quantidadeEnviada) corpo.available_quantity = q;
      if (preco && preco !== a.precoEnviado) corpo.price = preco / 100;
      if (!Object.keys(corpo).length) continue;
      try {
        const i = await this.ml.chamar<ItemMl>('PUT', `/items/${a.itemId}`, corpo);
        await this.db.update(mlAnuncios).set({ quantidadeEnviada: q, precoEnviado: preco ?? a.precoEnviado, status: i.status ?? a.status, erro: null, sincronizadoEm: new Date() }).where(eq(mlAnuncios.id, a.id));
        r.atualizados++;
      } catch (e) {
        r.erros++;
        await this.db.update(mlAnuncios).set({ erro: `Estoque/preço não atualizou: ${(e as Error).message}`.slice(0, 600) }).where(eq(mlAnuncios.id, a.id));
        if (!this.ml.conectado) break;
      }
    }
    return r;
  }
}
