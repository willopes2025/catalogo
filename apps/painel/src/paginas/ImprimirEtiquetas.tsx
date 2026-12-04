import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import JsBarcode from 'jsbarcode';
import { api } from '../api';
import { reais } from '../formato';
import { Carregando, Erro } from '../componentes/ui';
import { CHAVE_FILA } from './EstoqueExtra';

interface Item { codigoBarras: string; referencia: string; descricao: string; preco: number; quantidade: number }
interface Impressao { etiquetaModelo?: 'padrao' | 'joia'; etiquetaAreaMm?: number; etiquetaMargemEsqMm?: number; etiquetaMargemTopoMm?: number; etiquetaLarguraMm: number; etiquetaAlturaMm: number; etiquetaColunas: number; etiquetaMostrarPreco: boolean; etiquetaMostrarRef: boolean; etiquetaTexto: string }

const digitosOk = (c: string, n: number) => {
  if (!new RegExp(`^\\d{${n}}$`).test(c)) return false;
  const s = c.split('').map(Number);
  // EAN-13: pesos 1,3,1,3…; EAN-8: pesos 3,1,3,1…
  const soma = s.slice(0, n - 1).reduce((a, d, i) => a + d * (n === 13 ? (i % 2 ? 3 : 1) : i % 2 ? 1 : 3), 0);
  return (10 - (soma % 10)) % 10 === s[n - 1];
};

/** EAN-13 e EAN-8 válidos (os 8 números do Jueri) saem no formato deles; qualquer outro código sai em Code 128. */
function formato(c: string) {
  if (digitosOk(c, 13)) return 'EAN13';
  if (digitosOk(c, 8)) return 'EAN8';
  return 'CODE128';
}

/**
 * Código de barras do tamanho certo para impressora térmica de 203 dpi (Argox OS-214 Plus: 8 pontos por mm):
 * cada barra fina ocupa um número inteiro de pontos (0,375 / 0,25 / 0,125 mm), sem esticar, para o leitor ler.
 */
function Barras({ codigo, alturaMm, larguraMm, fonte = '6.5pt' }: { codigo: string; alturaMm: number; larguraMm: number; fonte?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    // 1 unidade = 1 barra fina; a altura em unidades segue a escala, então nada fica esticado.
    const medir = (f: string) => {
      JsBarcode(svg, codigo, { format: f, displayValue: false, height: 10, margin: 0, width: 1, flat: true });
      return Number(svg.getAttribute('width')?.replace('px', '')) || 100;
    };
    let f = formato(codigo);
    let modulos: number;
    try {
      modulos = medir(f);
    } catch {
      f = 'CODE128';
      modulos = medir(f);
    }
    const modulo = [0.375, 0.25, 0.125].find((m) => modulos * m <= larguraMm) ?? 0.125;
    JsBarcode(svg, codigo, { format: f, displayValue: false, height: Math.round(alturaMm / modulo), margin: 0, width: 1, flat: true });
    svg.setAttribute('viewBox', `0 0 ${modulos} ${Math.round(alturaMm / modulo)}`);
    svg.style.width = `${(modulos * modulo).toFixed(3)}mm`;
    svg.style.height = `${alturaMm}mm`;
  }, [codigo, alturaMm, larguraMm]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <svg ref={ref} style={{ display: 'block', shapeRendering: 'crispEdges' }} />
      <div style={{ fontSize: fonte, lineHeight: 1, letterSpacing: '.5px', marginTop: '.3mm' }}>{codigo}</div>
    </div>
  );
}

/** Folha de etiquetas: cada linha de etiquetas é uma "página" do rolo da impressora térmica. */
export function ImprimirEtiquetas() {
  const [itens, setItens] = useState<Item[] | null>(null);
  const [contorno, setContorno] = useState(false);
  const cfg = useQuery({ queryKey: ['config', 'impressao'], queryFn: () => api<Impressao>('/configuracoes/chave/impressao') });
  useEffect(() => {
    try {
      setItens(JSON.parse(localStorage.getItem(CHAVE_FILA) ?? '[]'));
    } catch {
      setItens([]);
    }
    document.body.style.background = '#fff';
    return () => { document.body.style.background = ''; };
  }, []);
  if (cfg.isLoading || !itens) return <Carregando />;
  if (cfg.error) return <Erro erro={cfg.error} />;
  const c = cfg.data!;
  const etiquetas = itens.flatMap((i) => Array.from({ length: Math.min(i.quantidade, 500) }, () => i));
  const L = c.etiquetaLarguraMm;
  const A = c.etiquetaAlturaMm;
  const joia = c.etiquetaModelo === 'joia';
  const cols = joia ? 1 : c.etiquetaColunas;
  const area = Math.min(c.etiquetaAreaMm ?? 55, L);
  const esq = c.etiquetaMargemEsqMm ?? 2;
  const topo = c.etiquetaMargemTopoMm ?? 0;
  // Joia: corpo baixo (10-13 mm). Barras ocupam a altura que sobra depois do número (≈1,8 mm) e das bordas.
  const barrasJoia = Math.max(4, A - 1.6 - 2.2);
  const linhas: Item[][] = [];
  for (let i = 0; i < etiquetas.length; i += cols) linhas.push(etiquetas.slice(i, i + cols));
  const css = `
    html, body { background: #fff !important; }
    @page { size: ${L * cols}mm ${A}mm; margin: 0; }
    @media print { body { margin: 0; } .acoes-impressao, .nota-tela { display: none !important; } .linha-etq { page-break-after: always; break-after: page; margin: 0 !important; box-shadow: none !important; } }
    .linha-etq { display: grid; grid-template-columns: repeat(${cols}, ${L}mm); width: ${L * cols}mm; height: ${A}mm; margin: 0 auto 4px; background: #fff; box-shadow: 0 0 0 1px #ddd; overflow: hidden; }
    .etq { width: ${L}mm; height: ${A}mm; padding: 1.2mm 1.6mm; box-sizing: border-box; display: flex; flex-direction: column; color: #000; font-family: Arial, sans-serif; overflow: hidden; }
    .etq .topo-etq { display: flex; justify-content: space-between; gap: 2mm; font-size: 7.5pt; line-height: 1.15; }
    .etq .marca-etq { font-weight: 700; letter-spacing: .3px; }
    .etq .desc { font-size: 6.5pt; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .etq .preco { font-weight: 700; font-size: 8.5pt; white-space: nowrap; }
    .etq .barras { flex: 1; display: flex; align-items: flex-end; justify-content: center; min-height: 0; }
    .etq.joia { display: block; padding: 0; position: relative; }
    .etq.joia .corpo { position: absolute; left: ${esq}mm; top: ${0.8 + topo}mm; width: ${Math.max(10, area - esq - 1.5)}mm; height: ${A - 1.6}mm; display: flex; align-items: center; gap: 1.5mm; }
    .etq.joia .txt { flex: 0 0 auto; max-width: 45%; display: flex; flex-direction: column; justify-content: center; line-height: 1.05; overflow: hidden; }
    .etq.joia .txt .marca-etq { font-size: 5.5pt; }
    .etq.joia .txt .preco { font-size: 8pt; }
    .etq.joia .txt .ref { font-size: 5.5pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .etq.joia .barras { flex: 1; align-items: center; }
    .contorno .etq.joia .corpo { outline: .2mm solid #000; }
    .contorno .etq:not(.joia) { outline: .2mm solid #000; outline-offset: -.2mm; }
    .acoes-impressao { position: fixed; top: 12px; right: 12px; display: flex; gap: 8px; z-index: 5; }
  `;
  return (
    <>
      <style>{css}</style>
      <div className="acoes-impressao"><label className="check" style={{ background: '#fff', padding: '6px 10px', borderRadius: 6 }}><input type="checkbox" checked={contorno} onChange={(e) => setContorno(e.target.checked)} /> Contorno de teste</label><button className="botao" onClick={() => window.print()}>Imprimir</button><button className="botao claro" onClick={() => window.close()}>Fechar</button></div>
      <div className="nota-tela" style={{ padding: '16px 16px 10px', maxWidth: 640, margin: '0 auto', fontSize: 14, color: '#555' }}>
        {etiquetas.length} etiqueta(s) {joia ? `de joia de ${L} × ${A} mm (impressão nos ${area} mm do corpo)` : `de ${L} × ${A} mm, ${cols} por linha`}. Para acertar a posição, imprima uma com "Contorno de teste": o quadro tem que cair dentro do corpo da etiqueta. Na janela de impressão, escolha a impressora de etiquetas, tamanho de papel "personalizado" igual ao da etiqueta e margens "nenhuma".
      </div>
      {!etiquetas.length && <div className="vazio">A fila de etiquetas está vazia. Volte ao Estoque → Etiquetas.</div>}
      <div className={contorno ? 'contorno' : ''}>
      {linhas.map((linha, i) => (
        <div className="linha-etq" key={i}>
          {linha.map((e, j) => joia ? (
            <div className="etq joia" key={j}>
              <div className="corpo">
                <div className="txt">
                  {c.etiquetaTexto && <span className="marca-etq">{c.etiquetaTexto}</span>}
                  {c.etiquetaMostrarPreco && <span className="preco">{reais(e.preco)}</span>}
                  {c.etiquetaMostrarRef && <span className="ref">{e.referencia}</span>}
                </div>
                <div className="barras"><Barras codigo={e.codigoBarras} alturaMm={barrasJoia} larguraMm={Math.max(10, area - esq - 1.5) * 0.6} fonte="5pt" /></div>
              </div>
            </div>
          ) : (
            <div className="etq" key={j}>
              <div className="topo-etq">
                <span className="marca-etq">{c.etiquetaTexto}</span>
                {c.etiquetaMostrarPreco && <span className="preco">{reais(e.preco)}</span>}
              </div>
              <div className="desc">{c.etiquetaMostrarRef ? `${e.referencia} · ` : ''}{e.descricao}</div>
              <div className="barras"><Barras codigo={e.codigoBarras} alturaMm={Math.max(4, A * 0.42)} larguraMm={L - 3.2} /></div>
            </div>
          ))}
        </div>
      ))}
      </div>
    </>
  );
}
