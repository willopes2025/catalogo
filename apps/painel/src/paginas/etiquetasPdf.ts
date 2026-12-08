import JsBarcode from 'jsbarcode';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { Elemento, ModeloEtiqueta } from './etiquetasModelos';

/**
 * PDF das etiquetas, do mesmo jeito que o Jueri faz (dompdf): uma página por linha do rolo, no tamanho exato
 * da folha do modelo, para imprimir pelo leitor de PDF em "tamanho real". Assim o navegador não reduz,
 * não põe margem nem cabeçalho, e as barras saem com largura inteira de pontos da Argox (203 dpi).
 */
export interface DadosEtiqueta { codigoBarras: string; referencia: string; preco: number; localizacao: string | null; tamanho: string | null }
export interface OpcoesPdf { empresa: string; mostrarPreco: boolean; mostrarRef: boolean; ajuste: { esqMm: number; topoMm: number }; contorno: boolean }

const PT = 72 / 25.4; // pontos por mm
const ASC = 0.72; // subida da Helvetica (topo da caixa → linha de base)

const reais = (c: number) => `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function digitosOk(c: string, n: number) {
  if (!new RegExp(`^\\d{${n}}$`).test(c)) return false;
  const s = c.split('').map(Number);
  const soma = s.slice(0, n - 1).reduce((a, d, i) => a + d * (n === 13 ? (i % 2 ? 3 : 1) : i % 2 ? 1 : 3), 0);
  return (10 - (soma % 10)) % 10 === s[n - 1];
}

/** Sequência de barras (1 = preta) do código, em EAN-8/EAN-13 quando válido, senão Code 128. */
function barras(codigo: string): string {
  const formato = digitosOk(codigo, 13) ? 'EAN13' : digitosOk(codigo, 8) ? 'EAN8' : 'CODE128';
  const d: { encodings?: { data: string }[] } = {};
  try {
    JsBarcode(d, codigo, { format: formato });
  } catch {
    JsBarcode(d, codigo, { format: 'CODE128' });
  }
  return (d.encodings ?? []).map((e) => e.data).join('');
}

function cortar(f: PDFFont, t: string, tam: number, maxPt?: number) {
  if (!maxPt || f.widthOfTextAtSize(t, tam) <= maxPt) return t;
  let s = t;
  while (s.length > 1 && f.widthOfTextAtSize(`${s}…`, tam) > maxPt) s = s.slice(0, -1);
  return `${s}…`;
}

function texto(pg: PDFPage, f: PDFFont, alturaPt: number, el: Elemento, x0: number, y0: number, t: string, encolher = false) {
  if (!t) return;
  const w = el.w ? el.w * PT : undefined;
  let tam = el.fontePt ?? 7;
  // Texto que não cabe (ex.: "Aritana Semi Joias"): diminui a letra até caber, em vez de cortar com "…".
  if (encolher && w) while (tam > 4 && f.widthOfTextAtSize(t, tam) > w) tam = Math.round((tam - 0.25) * 100) / 100;
  const s = cortar(f, t, tam, w);
  const largura = f.widthOfTextAtSize(s, tam);
  const x = (x0 + el.x) * PT + (el.centro && w ? Math.max(0, (w - largura) / 2) : 0);
  const y = alturaPt - (y0 + el.y) * PT - tam * ASC;
  pg.drawText(s, { x, y, size: tam, font: f, color: rgb(0, 0, 0) });
}

function codigoDeBarras(pg: PDFPage, f: PDFFont, alturaPt: number, el: Elemento, x0: number, y0: number, codigo: string) {
  const bits = barras(codigo);
  if (!bits) return;
  // Barra fina de 2 pontos da Argox (0,25 mm, como o Jueri: ~0,24 mm); 1 ponto só se não couber (sai fraca).
  const caixa = (el.w ?? 20) + 3;
  const modulo = bits.length * 0.25 <= caixa ? 0.25 : 0.125;
  const larg = bits.length * modulo;
  const esq = x0 + el.x + (el.centro && el.w ? Math.max(0, (el.w - larg) / 2) : 0);
  const topo = y0 + el.y;
  const alt = el.alturaBarras ?? 3.6;
  for (let i = 0; i < bits.length; ) {
    if (bits[i] !== '1') { i++; continue; }
    let j = i;
    while (bits[j] === '1') j++;
    pg.drawRectangle({ x: (esq + i * modulo) * PT, y: alturaPt - (topo + alt) * PT, width: (j - i) * modulo * PT, height: alt * PT, color: rgb(0, 0, 0) });
    i = j;
  }
  const tam = el.fonteNumeroPt ?? 7;
  const lw = f.widthOfTextAtSize(codigo, tam);
  pg.drawText(codigo, { x: (esq + larg / 2) * PT - lw / 2, y: alturaPt - (topo + alt + 0.4) * PT - tam * ASC, size: tam, font: f, color: rgb(0, 0, 0) });
}

export async function gerarPdfEtiquetas(modelo: ModeloEtiqueta, etiquetas: DadosEtiqueta[], o: OpcoesPdf): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Etiquetas ${modelo.nome}`);
  const f = await doc.embedFont(StandardFonts.HelveticaBold);
  const L = modelo.folhaL * PT;
  const A = modelo.folhaA * PT;
  const n = modelo.inicios.length;
  for (let i = 0; i < etiquetas.length; i += n) {
    const pg = doc.addPage([L, A]);
    etiquetas.slice(i, i + n).forEach((e, j) => {
      const x0 = modelo.inicios[j] + o.ajuste.esqMm;
      const y0 = o.ajuste.topoMm;
      if (o.contorno) for (const p of modelo.partes) pg.drawRectangle({ x: (x0 + p.x) * PT, y: A - (y0 + modelo.altura) * PT, width: p.w * PT, height: modelo.altura * PT, borderColor: rgb(0, 0, 0), borderWidth: 0.5 });
      for (const el of modelo.elementos) {
        switch (el.campo) {
          case 'barras': codigoDeBarras(pg, f, A, el, x0, y0, e.codigoBarras); break;
          case 'preco': if (o.mostrarPreco) texto(pg, f, A, el, x0, y0, reais(e.preco)); break;
          case 'empresa': texto(pg, f, A, el, x0, y0, o.empresa, true); break;
          case 'tamanho': texto(pg, f, A, el, x0, y0, e.tamanho ?? ''); break;
          // Como no Jueri: sai a localização; sem ela, a referência.
          case 'localizacao': texto(pg, f, A, el, x0, y0, e.localizacao || (o.mostrarRef ? e.referencia : '')); break;
          case 'referencia': if (o.mostrarRef) texto(pg, f, A, el, x0, y0, e.referencia); break;
        }
      }
    });
  }
  return doc.save();
}
