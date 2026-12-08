import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import JsBarcode from 'jsbarcode';
import { api } from '../api';
import { reais } from '../formato';
import { Carregando, Erro } from '../componentes/ui';
import { CHAVE_FILA } from './EstoqueExtra';
import { gerarPdfEtiquetas } from './etiquetasPdf';
import { MODELOS, modeloDaCategoria, modeloPorId, type CfgEtiquetas, type Elemento, type ModeloEtiqueta } from './etiquetasModelos';

interface Item { codigoBarras: string; referencia: string; descricao: string; preco: number; quantidade: number }
interface Impressao { etiquetaLarguraMm: number; etiquetaAlturaMm: number; etiquetaColunas: number; etiquetaMostrarPreco: boolean; etiquetaMostrarRef: boolean; etiquetaTexto: string }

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
function Barras({ codigo, alturaMm, larguraMm, fontePt = 6.5 }: { codigo: string; alturaMm: number; larguraMm: number; fontePt?: number }) {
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
    const modulo = [0.25, 0.125].find((m) => modulos * m <= larguraMm) ?? 0.125;
    JsBarcode(svg, codigo, { format: f, displayValue: false, height: Math.round(alturaMm / modulo), margin: 0, width: 1, flat: true });
    svg.setAttribute('viewBox', `0 0 ${modulos} ${Math.round(alturaMm / modulo)}`);
    svg.style.width = `${(modulos * modulo).toFixed(3)}mm`;
    svg.style.height = `${alturaMm}mm`;
  }, [codigo, alturaMm, larguraMm]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <svg ref={ref} style={{ display: 'block', shapeRendering: 'crispEdges' }} />
      <div style={{ fontSize: `${fontePt}pt`, fontWeight: 700, lineHeight: 1, letterSpacing: '.3px', marginTop: '.2mm' }}>{codigo}</div>
    </div>
  );
}

/** Diminui a letra até o texto caber na largura (mesma regra do PDF). */
function tamanhoQueCabe(t: string, pt: number, larguraMm?: number) {
  if (!larguraMm || !t) return pt;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return pt;
  let tam = pt;
  const larguraPt = larguraMm * (72 / 25.4);
  while (tam > 4) {
    ctx.font = `bold ${tam}px Helvetica, Arial, sans-serif`;
    if (ctx.measureText(t).width <= larguraPt) break;
    tam = Math.round((tam - 0.25) * 100) / 100;
  }
  return tam;
}

interface InfoProduto { codigoBarras: string; categoriaId: string | null; categoriaPaiId: string | null; categoria: string | null; tamanho: string | null; localizacao: string | null }
type Etq = Item & { info?: InfoProduto };

function Conteudo({ el, e, c }: { el: Elemento; e: Etq; c: Impressao }) {
  const caixa: React.CSSProperties = { position: 'absolute', left: `${el.x}mm`, top: `${el.y}mm`, width: el.w ? `${el.w}mm` : undefined, textAlign: el.centro ? 'center' : 'left', fontSize: `${el.fontePt ?? 7}pt`, fontWeight: 700, lineHeight: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
  switch (el.campo) {
    case 'barras':
      return <div style={{ ...caixa, display: 'flex', justifyContent: el.centro ? 'center' : 'flex-start', overflow: 'visible' }}><Barras codigo={e.codigoBarras} alturaMm={el.alturaBarras ?? 3.6} larguraMm={(el.w ?? 20) + 3} fontePt={el.fonteNumeroPt ?? 7} /></div>;
    case 'preco':
      return c.etiquetaMostrarPreco ? <div style={caixa}>{reais(e.preco)}</div> : null;
    case 'empresa':
      return <div style={{ ...caixa, fontSize: `${tamanhoQueCabe(c.etiquetaTexto, el.fontePt ?? 7, el.w)}pt`, textOverflow: 'clip' }}>{c.etiquetaTexto}</div>;
    case 'tamanho':
      return e.info?.tamanho ? <div style={caixa}>{e.info.tamanho}</div> : null;
    case 'localizacao':
      // No Jueri sai a localização; sem ela, a referência (se a configuração permitir).
      return <div style={caixa}>{e.info?.localizacao || (c.etiquetaMostrarRef ? e.referencia : '')}</div>;
    case 'referencia':
      return c.etiquetaMostrarRef ? <div style={caixa}>{e.referencia}</div> : null;
  }
}

function Folhas({ modelo, etqs, c, ajuste, contorno }: { modelo: ModeloEtiqueta; etqs: Etq[]; c: Impressao; ajuste: { esqMm: number; topoMm: number }; contorno: boolean }) {
  const n = modelo.inicios.length;
  const linhas: Etq[][] = [];
  for (let i = 0; i < etqs.length; i += n) linhas.push(etqs.slice(i, i + n));
  const css = `
    @page { size: ${modelo.folhaL}mm ${modelo.folhaA}mm; margin: 0; }
    @media print { body { margin: 0; } .acoes-impressao, .nota-tela { display: none !important; } .folha-etq { page-break-after: always; break-after: page; margin: 0 !important; box-shadow: none !important; } }
    .folha-etq { position: relative; width: ${modelo.folhaL}mm; height: ${modelo.folhaA}mm; margin: 0 auto 4px; background: #fff; box-shadow: 0 0 0 1px #ddd; overflow: hidden; color: #000; font-family: Arial, Helvetica, sans-serif; }
  `;
  return (
    <>
      <style>{css}</style>
      {linhas.map((linha, i) => (
        <div className="folha-etq" key={i}>
          {linha.map((e, j) => (
            <div key={j} style={{ position: 'absolute', left: `${modelo.inicios[j] + ajuste.esqMm}mm`, top: `${ajuste.topoMm}mm`, height: `${modelo.altura}mm` }}>
              {contorno && modelo.partes.map((p, k) => <div key={k} style={{ position: 'absolute', left: `${p.x}mm`, top: 0, width: `${p.w}mm`, height: `${modelo.altura}mm`, outline: '.2mm solid #000', outlineOffset: '-.2mm' }} />)}
              {modelo.elementos.map((el, k) => <Conteudo key={k} el={el} e={e} c={c} />)}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

/** Impressão de etiquetas: cada peça sai no modelo da categoria dela (como no Jueri). Um modelo por vez. */
export function ImprimirEtiquetas() {
  const [itens, setItens] = useState<Item[] | null>(null);
  const [contorno, setContorno] = useState(false);
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erroPdf, setErroPdf] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ url: string; nome: string } | null>(null);
  // Acertar a posição aqui mesmo: as setas mexem a prévia e o PDF; "Guardar posição" vale para as próximas impressões.
  const [ajustes, setAjustes] = useState<Record<string, { esqMm: number; topoMm: number }> | null>(null);
  const [guardando, setGuardando] = useState<'' | 'salvando' | 'ok' | string>('');
  const cfg = useQuery({ queryKey: ['config', 'impressao'], queryFn: () => api<Impressao>('/configuracoes/chave/impressao') });
  const cfgEtq = useQuery({ queryKey: ['config', 'etiquetas'], queryFn: () => api<CfgEtiquetas>('/configuracoes/chave/etiquetas') });
  const cats = useQuery({ queryKey: ['categorias'], queryFn: () => api<{ id: string; caminho: string }[]>('/produtos/categorias') });
  const codigos = useMemo(() => [...new Set((itens ?? []).map((i) => i.codigoBarras))], [itens]);
  const infos = useQuery({ queryKey: ['etiquetas-info', codigos], enabled: !!itens, queryFn: () => api<InfoProduto[]>('/produtos/etiquetas', { corpo: { codigos } }) });
  useEffect(() => {
    try {
      // ?avulso=1: etiquetas de uma peça pedidas no cadastro do produto (não mexe na fila do Estoque).
      const avulso = new URLSearchParams(window.location.search).get('avulso') ? localStorage.getItem('aritana-etiquetas-avulsas') : null;
      setItens(JSON.parse(avulso ?? localStorage.getItem(CHAVE_FILA) ?? '[]'));
    } catch {
      setItens([]);
    }
    document.body.style.background = '#fff';
    return () => { document.body.style.background = ''; };
  }, []);
  if (cfg.isLoading || cfgEtq.isLoading || cats.isLoading || infos.isLoading || !itens) return <Carregando />;
  const erro = cfg.error ?? cfgEtq.error ?? infos.error;
  if (erro) return <Erro erro={erro} />;
  const c = cfg.data!;
  const ce = cfgEtq.data!;
  const caminho = new Map((cats.data ?? []).map((x) => [x.id, x.caminho]));
  const porCodigo = new Map(infos.data!.map((i) => [i.codigoBarras, i]));
  // Agrupa por modelo, mantendo a ordem da fila.
  const grupos = new Map<string, Etq[]>();
  for (const i of itens) {
    const info = porCodigo.get(i.codigoBarras);
    const m = modeloPorId(modeloDaCategoria(ce, info?.categoriaId ?? null, info?.categoriaPaiId ?? null, info?.categoriaId ? caminho.get(info.categoriaId) ?? info.categoria : null)).id;
    const lista = grupos.get(m) ?? [];
    for (let k = 0; k < Math.min(i.quantidade, 500); k++) lista.push({ ...i, info });
    grupos.set(m, lista);
  }
  const ids = MODELOS.map((m) => m.id).filter((id) => grupos.has(id));
  const atual = escolhido && grupos.has(escolhido) ? escolhido : ids[0];
  const modelo = atual ? modeloPorId(atual) : null;
  const todosAjustes = ajustes ?? ce.ajustes ?? {};
  const ajuste = modelo ? todosAjustes[modelo.id] ?? { esqMm: 0, topoMm: 0 } : { esqMm: 0, topoMm: 0 };
  const mover = (k: 'esqMm' | 'topoMm', d: number) => {
    if (!modelo) return;
    const n = Math.round((ajuste[k] + d) * 10) / 10;
    setAjustes({ ...todosAjustes, [modelo.id]: { ...ajuste, [k]: Math.max(k === 'esqMm' ? -20 : -10, Math.min(k === 'esqMm' ? 40 : 10, n)) } });
    setGuardando('');
  };
  async function guardarPosicao() {
    setGuardando('salvando');
    try {
      await api('/configuracoes/chave/etiquetas', { metodo: 'PUT', corpo: { ...ce, ajustes: todosAjustes } });
      await cfgEtq.refetch();
      setAjustes(null);
      setGuardando('ok');
    } catch (e) {
      setGuardando((e as Error).message);
    }
  }
  async function abrirPdf() {
    if (!modelo) return;
    setGerando(true);
    setErroPdf(null);
    try {
      const etqs = grupos.get(modelo.id)!;
      const bytes = await gerarPdfEtiquetas(modelo, etqs.map((e) => ({ codigoBarras: e.codigoBarras, referencia: e.referencia, preco: e.preco, localizacao: e.info?.localizacao ?? null, tamanho: e.info?.tamanho ?? null })), { empresa: c.etiquetaTexto, mostrarPreco: c.etiquetaMostrarPreco, mostrarRef: c.etiquetaMostrarRef, ajuste, contorno });
      if (pdf) URL.revokeObjectURL(pdf.url);
      const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }));
      setPdf({ url, nome: `etiquetas-${modelo.id}.pdf` });
      window.open(url, '_blank');
    } catch (e) {
      setErroPdf((e as Error).message);
    } finally {
      setGerando(false);
    }
  }
  return (
    <>
      <div className="acoes-impressao">
        <label className="check" style={{ background: '#fff', padding: '6px 10px', borderRadius: 6 }}><input type="checkbox" checked={contorno} onChange={(e) => setContorno(e.target.checked)} /> Contorno de teste</label>
        <button className="botao" disabled={!modelo || gerando} onClick={() => void abrirPdf()}>{gerando ? 'Gerando…' : 'Gerar PDF para imprimir'}</button>
        <button className="botao claro" disabled={!modelo} onClick={() => window.print()} title="Imprime direto pelo navegador">Imprimir pelo navegador</button>
        <button className="botao claro" onClick={() => window.close()}>Fechar</button>
      </div>
      <div className="nota-tela" style={{ padding: '68px 16px 10px', maxWidth: 720, margin: '0 auto', fontSize: 14, color: '#555' }}>
        {!ids.length && <div className="vazio">A fila de etiquetas está vazia. Volte ao Estoque → Etiquetas.</div>}
        {ids.length > 1 && (
          <>
            <p style={{ marginTop: 0 }}>As peças usam {ids.length} modelos de etiqueta (pela categoria). Imprima um de cada vez, trocando o rolo entre eles:</p>
            <div className="flex" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              {ids.map((id) => <button key={id} className={`botao pequeno ${id === atual ? '' : 'claro'}`} onClick={() => setEscolhido(id)}>{modeloPorId(id).nome} · {grupos.get(id)!.length}</button>)}
            </div>
          </>
        )}
        {modelo && <p style={{ margin: 0 }}>{grupos.get(modelo.id)!.length} etiqueta(s) no modelo <b>{modelo.nome}</b>. Use <b>"Gerar PDF para imprimir"</b>, como no Jueri: o PDF abre no tamanho exato da etiqueta ({modelo.folhaL} × {modelo.folhaA} mm); imprima pelo leitor de PDF (Adobe ou o do navegador) em <b>"Tamanho real"</b> (sem "Ajustar à página"), na Argox.</p>}
        {modelo && (
          <div className="cartao" style={{ marginTop: 10, padding: 12 }}>
            <b>Acertar a posição na etiqueta</b>
            <ol style={{ margin: '6px 0 8px', paddingLeft: 18 }}>
              <li>Marque <b>"Contorno de teste"</b>, gere o PDF e imprima uma etiqueta.</li>
              <li>Se o quadro saiu fora do lugar, use as setas (cada clique move 0,5 mm) e imprima de novo.</li>
              <li>Ficou certo? Clique em <b>"Guardar posição"</b>: vale para as próximas impressões deste modelo.</li>
            </ol>
            <div className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button className="botao claro pequeno" title="Mover para a esquerda" onClick={() => mover('esqMm', -0.5)}>← Esquerda</button>
              <button className="botao claro pequeno" title="Mover para a direita" onClick={() => mover('esqMm', 0.5)}>Direita →</button>
              <button className="botao claro pequeno" title="Mover para cima" onClick={() => mover('topoMm', -0.5)}>↑ Cima</button>
              <button className="botao claro pequeno" title="Mover para baixo" onClick={() => mover('topoMm', 0.5)}>Baixo ↓</button>
              <span className="muted" style={{ fontSize: 13 }}>Deslocamento: {ajuste.esqMm.toString().replace('.', ',')} mm {ajuste.esqMm >= 0 ? 'à direita' : 'à esquerda'} · {ajuste.topoMm.toString().replace('.', ',')} mm {ajuste.topoMm >= 0 ? 'para baixo' : 'para cima'}</span>
              <button className="botao pequeno" disabled={!ajustes || guardando === 'salvando'} onClick={() => void guardarPosicao()}>{guardando === 'salvando' ? 'Guardando…' : 'Guardar posição'}</button>
              {ajustes && <button className="botao claro pequeno" onClick={() => { setAjustes(null); setGuardando(''); }}>Desfazer</button>}
              {guardando === 'ok' && <span className="etiqueta ok">✓ Posição guardada</span>}
            </div>
            {guardando && guardando !== 'ok' && guardando !== 'salvando' && <div className="aviso erro" style={{ marginTop: 6 }}>Não consegui guardar: {guardando}</div>}
          </div>
        )}
        {erroPdf && <div className="aviso erro" style={{ marginTop: 8 }}>Não consegui gerar o PDF: {erroPdf}</div>}
        {pdf && <div className="aviso ok flex" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>PDF pronto. Se não abriu sozinho: <a className="botao pequeno" href={pdf.url} target="_blank" rel="noreferrer">Abrir PDF</a><a className="botao claro pequeno" href={pdf.url} download={pdf.nome}>Baixar PDF</a></div>}
      </div>
      <style>{`html, body { background: #fff !important; } .acoes-impressao { position: fixed; top: 12px; right: 12px; display: flex; gap: 8px; z-index: 5; }`}</style>
      {modelo && <Folhas modelo={modelo} etqs={grupos.get(modelo.id)!} c={c} ajuste={ajuste} contorno={contorno} />}
    </>
  );
}
