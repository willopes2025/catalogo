/**
 * Modelos de etiqueta copiados das etiquetas customizadas do Jueri da Aritana (Configuração › Produto › Etiqueta).
 * Medidas em mm, tiradas das posições do Jueri (que guarda em px de 96 dpi: 1 mm = 3,78 px).
 * Cada linha impressa ("folha") tem uma ou mais etiquetas; cada etiqueta tem partes (o corpo que dobra na peça).
 */
export type Campo = 'localizacao' | 'tamanho' | 'empresa' | 'preco' | 'barras' | 'referencia';

export interface Elemento {
  campo: Campo;
  x: number;
  y: number;
  /** Largura da caixa; com `centro`, o conteúdo fica centralizado nela. */
  w?: number;
  centro?: boolean;
  fontePt?: number;
  /** Só para `barras`: altura das barras e fonte do número embaixo. */
  alturaBarras?: number;
  fonteNumeroPt?: number;
}

export interface ModeloEtiqueta {
  id: string;
  nome: string;
  descricao: string;
  /** Tamanho da "folha" (uma linha do rolo), como no Jueri. */
  folhaL: number;
  folhaA: number;
  /** Onde começa cada etiqueta na folha (várias por linha no brinco e na retangular). */
  inicios: number[];
  /** Partes da etiqueta, para o contorno de teste. */
  partes: { x: number; w: number }[];
  altura: number;
  elementos: Elemento[];
}

export const MODELOS: ModeloEtiqueta[] = [
  {
    id: 'fina_92x10',
    nome: 'Fina 92 × 10 (com rabinho)',
    descricao: 'Anéis, colares, pulseiras e a maioria das categorias. Duas partes de 30 mm: código de barras de um lado, nome e preço do outro.',
    // Mesmo tamanho de página do PDF do Jueri (340,8 × 31,24 pt).
    folhaL: 120.23,
    folhaA: 11.02,
    inicios: [5],
    partes: [{ x: 0, w: 30 }, { x: 30, w: 30 }],
    altura: 11,
    elementos: [
      { campo: 'localizacao', x: 0, y: 0.39, w: 19, fontePt: 7.5 },
      { campo: 'tamanho', x: 12.3, y: 0.26, w: 7.3, fontePt: 7.5 },
      { campo: 'barras', x: 1.45, y: 3.05, w: 16.3, centro: true, alturaBarras: 3.6, fonteNumeroPt: 7.5 },
      { campo: 'empresa', x: 31.07, y: 0.53, w: 18, centro: true, fontePt: 6 },
      { campo: 'preco', x: 31.07, y: 3.32, fontePt: 10.5 },
    ],
  },
  {
    id: 'brinco_50x15',
    nome: 'Brinco 50 × 15 (duas por linha)',
    descricao: 'Brincos. Cada etiqueta tem duas partes de 25 mm: nome e preço de um lado, localização e código de barras do outro.',
    folhaL: 110,
    folhaA: 15,
    inicios: [0, 53],
    partes: [{ x: 0, w: 25 }, { x: 25, w: 25 }],
    altura: 15,
    elementos: [
      { campo: 'empresa', x: 1.6, y: 7.01, w: 21.2, centro: true, fontePt: 6.75 },
      { campo: 'preco', x: 3.84, y: 10.32, w: 15.9, fontePt: 9.75 },
      { campo: 'localizacao', x: 29.5, y: 4.37, w: 15, fontePt: 6 },
      { campo: 'barras', x: 28.7, y: 7.06, w: 15.3, centro: true, alturaBarras: 3.5, fonteNumeroPt: 6.75 },
    ],
  },
  {
    id: 'retangular_28x13',
    nome: 'Retangular 28 × 13 (três por linha)',
    descricao: 'Acessórios, mostruário e taxa dos Correios. Preço, nome e código de barras na mesma etiqueta.',
    folhaL: 100,
    folhaA: 15,
    inicios: [3, 36, 69],
    partes: [{ x: 0, w: 29 }],
    altura: 15,
    elementos: [
      { campo: 'preco', x: 0, y: 0.79, w: 29, centro: true, fontePt: 9 },
      { campo: 'empresa', x: 1.45, y: 3.7, w: 26.2, centro: true, fontePt: 7.5 },
      { campo: 'barras', x: 0, y: 6.75, w: 29, centro: true, alturaBarras: 3.7, fonteNumeroPt: 6.75 },
    ],
  },
];

export const modeloPorId = (id: string) => MODELOS.find((m) => m.id === id) ?? MODELOS[0];

/** Sem escolha salva, segue o que a Aritana usa no Jueri pelo nome da categoria. */
export function modeloSugerido(nomeCategoria: string | null | undefined, padrao: string) {
  const n = (nomeCategoria ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/brinco/.test(n)) return 'brinco_50x15';
  if (/acessorio|mostruario|correio/.test(n)) return 'retangular_28x13';
  return padrao;
}

export interface CfgEtiquetas { modeloPadrao: string; porCategoria: Record<string, string>; ajustes: Record<string, { esqMm: number; topoMm: number }> }

/** Categoria → subcategoria pai → sugestão pelo nome → padrão. */
export function modeloDaCategoria(cfg: CfgEtiquetas, categoriaId: string | null, paiId: string | null, nome: string | null) {
  return (categoriaId && cfg.porCategoria[categoriaId]) || (paiId && cfg.porCategoria[paiId]) || modeloSugerido(nome, cfg.modeloPadrao);
}
