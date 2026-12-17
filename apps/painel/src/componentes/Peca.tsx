import type React from 'react';
import { useEffect, useMemo, useState } from 'react';

/** Tira acento e põe em minúsculas, para a busca não ligar para "Anél" x "anel". */
export const normalizar = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Cada palavra digitada precisa aparecer no texto ("anel ouro" acha "Anel solitário Ouro 18k"). */
/** "R$ 1.234,50" → 1234.5; texto que não é número → null. */
export function comoNumero(v: string | number | null | undefined): number | null {
  if (typeof v === 'number') return v;
  const t = String(v ?? '').replace(/R\$|\s|%/g, '');
  if (!/^-?[\d.,]+$/.test(t)) return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) ? n : null;
}

export function casa(texto: string | null | undefined, busca: string) {
  // Colunas de número aceitam comparação: ">2", "<=50", "10-50" (faixa) ou o número exato.
  const b = busca.trim().replace(/\s+/g, '');
  const n = comoNumero(texto);
  if (n !== null) {
    const cmp = /^(>=|<=|>|<|=)(-?[\d.,]+)$/.exec(b);
    if (cmp) { const x = comoNumero(cmp[2])!; return cmp[1] === '>' ? n > x : cmp[1] === '<' ? n < x : cmp[1] === '>=' ? n >= x : cmp[1] === '<=' ? n <= x : n === x; }
    const faixa = /^(-?[\d.,]+)(?:-|a|até)(-?[\d.,]+)$/i.exec(b);
    if (faixa) { const x = comoNumero(faixa[1])!; const y = comoNumero(faixa[2])!; return n >= Math.min(x, y) && n <= Math.max(x, y); }
    const exato = comoNumero(b);
    if (exato !== null && n === exato) return true;
  }
  const t = normalizar(texto ?? '');
  return normalizar(busca).split(/\s+/).filter(Boolean).every((p) => t.includes(p));
}

/**
 * Foto da peça em miniatura: clicou, a foto aumenta na mesma tela (sem abrir outra página);
 * clicou de novo, ou apertou Esc, ela fecha.
 */
export function FotoPeca({ src, alt = '', tamanho = 38 }: { src?: string | null; alt?: string; tamanho?: number }) {
  const [aberta, setAberta] = useState(false);
  useEffect(() => {
    if (!aberta) return;
    const fechar = (e: KeyboardEvent) => e.key === 'Escape' && setAberta(false);
    window.addEventListener('keydown', fechar);
    return () => window.removeEventListener('keydown', fechar);
  }, [aberta]);
  if (!src) return <span className="miniatura" style={{ width: tamanho, height: tamanho }} aria-hidden="true" />;
  return (
    <>
      <button type="button" className="foto-peca" onClick={(e) => { e.stopPropagation(); e.preventDefault(); setAberta(true); }} title="Ver a foto maior" aria-label={`Ver a foto de ${alt || 'peça'}`}>
        <img className="miniatura" src={src} alt={alt} loading="lazy" style={{ width: tamanho, height: tamanho }} />
      </button>
      {aberta && <ZoomFoto src={src} alt={alt} fechar={() => setAberta(false)} />}
    </>
  );
}

/** Foto grande por cima da tela: clique na foto (ou +/−) para dar zoom e mova o mouse para ver os detalhes; fora da foto, Esc ou × fecha. */
function ZoomFoto({ src, alt, fechar }: { src: string; alt: string; fechar: () => void }) {
  const [escala, setEscala] = useState(1);
  const [origem, setOrigem] = useState('50% 50%');
  const mover = (e: React.MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setOrigem(`${(((e.clientX - r.left) / r.width) * 100).toFixed(1)}% ${(((e.clientY - r.top) / r.height) * 100).toFixed(1)}%`);
  };
  return (
    <div className="zoom-foto" role="dialog" aria-label={alt || 'Foto da peça'} onClick={(e) => { e.stopPropagation(); fechar(); }}>
      <figure onClick={(e) => e.stopPropagation()}>
        <div className="zoom-quadro">
          <img src={src} alt={alt} onMouseMove={escala > 1 ? mover : undefined} onClick={(e) => { mover(e); setEscala(escala > 1 ? 1 : 2.5); }} style={{ transform: `scale(${escala})`, transformOrigin: origem, cursor: escala > 1 ? 'zoom-out' : 'zoom-in' }} />
        </div>
        <div className="zoom-botoes">
          <button type="button" aria-label="Diminuir" onClick={() => setEscala((x) => Math.max(1, x - 0.5))}>−</button>
          <span>{Math.round(escala * 100)}%</span>
          <button type="button" aria-label="Aumentar" onClick={() => setEscala((x) => Math.min(5, x + 0.5))}>+</button>
          <button type="button" aria-label="Fechar" onClick={fechar}>×</button>
        </div>
        {alt && <figcaption>{alt}</figcaption>}
      </figure>
    </div>
  );
}

/** Aplica o mesmo filtro de cabeçalho a outra lista (ex.: todas as linhas, para exportar). */
export function filtrarPorColunas<T>(itens: T[], colunas: Record<string, (i: T) => Valor>, filtro: Record<string, string>) {
  return itens.filter((i) => Object.entries(filtro).every(([k, v]) => !v.trim() || !colunas[k] || casa(colunas[k](i) == null ? '' : String(colunas[k](i)), v)));
}

type Valor = string | number | null | undefined;

/**
 * Filtro digitado no cabeçalho da tabela: um campo por coluna (ex.: digite "anel" em Descrição, ">0" em Vendida),
 * e a ordem por qualquer coluna (A→Z, Z→A, menor→maior, maior→menor).
 */
/** `chavesOrdem`: como ordenar uma coluna quando o texto mostrado não ordena bem (ex.: data dd/mm/aaaa, valor em reais). */
export function useFiltroColunas<T>(itens: T[], colunas: Record<string, (i: T) => Valor>, numericas: string[] = [], chavesOrdem?: Record<string, (i: T) => string | number | null | undefined>) {
  const [filtro, setFiltro] = useState<Record<string, string>>({});
  const [ordem, setOrdem] = useState<{ col: string; dir: 'asc' | 'desc' } | null>(null);
  const filtrados = useMemo(() => {
    const f = itens.filter((i) => Object.entries(filtro).every(([k, v]) => {
      if (!v.trim() || !colunas[k]) return true;
      const val = colunas[k](i);
      // Coluna de número: "1" é exatamente 1 (não 10 nem 11).
      if (numericas.includes(k)) { const exato = comoNumero(v.trim()); const n = comoNumero(val); if (exato !== null && n !== null) return n === exato; }
      return casa(val == null ? '' : String(val), v);
    }));
    if (!ordem || !colunas[ordem.col]) return f;
    const pega = chavesOrdem?.[ordem.col] ?? colunas[ordem.col];
    const sinal = ordem.dir === 'asc' ? 1 : -1;
    return [...f].sort((a, b) => {
      const va = pega(a);
      const vb = pega(b);
      const na = typeof va === 'number' ? va : chavesOrdem?.[ordem.col] ? null : comoNumero(va);
      const nb = typeof vb === 'number' ? vb : chavesOrdem?.[ordem.col] ? null : comoNumero(vb);
      if (va == null && vb != null) return 1;
      if (vb == null && va != null) return -1;
      if (na !== null && nb !== null) return (na - nb) * sinal;
      return String(va ?? '').localeCompare(String(vb ?? ''), 'pt-BR', { sensitivity: 'base', numeric: true }) * sinal;
    });
  }, [itens, filtro, colunas, ordem, numericas.join(), chavesOrdem]);
  const ativo = Object.values(filtro).some((v) => v.trim());
  /** Clique na coluna: crescente → decrescente → sem ordem. */
  const ordenar = (col: string) => setOrdem((o) => (!o || o.col !== col ? { col, dir: 'asc' } : o.dir === 'asc' ? { col, dir: 'desc' } : null));
  return { filtro, setFiltro, filtrados, ativo, ordem, ordenar, limpar: () => { setFiltro({}); setOrdem(null); } };
}

/** Linha de filtro dentro do <thead>: `celulas` na ordem das colunas; null = coluna sem filtro. */
export function LinhaFiltro({ celulas, filtro, setFiltro, ordem, ordenar, numericas = [] }: { celulas: (string | null)[]; filtro: Record<string, string>; setFiltro: (f: Record<string, string>) => void; ordem?: { col: string; dir: 'asc' | 'desc' } | null; ordenar?: (col: string) => void; numericas?: string[] }) {
  const vistas = new Set<string>();
  return (
    <tr className="linha-filtro">
      {celulas.map((c, i) => {
        // A mesma coluna pode aparecer em duas células (ex.: foto e código): o campo fica só na primeira.
        const mostrar = !!c && !vistas.has(c);
        if (c) vistas.add(c);
        const num = !!c && numericas.includes(c);
        const seta = ordem?.col === c ? (ordem.dir === 'asc' ? '▲' : '▼') : '⇅';
        const titulo = ordem?.col === c ? (ordem.dir === 'asc' ? (num ? 'Menor → maior (clique para inverter)' : 'A → Z (clique para inverter)') : 'Ordem invertida (clique para tirar)') : num ? 'Ordenar do menor para o maior' : 'Ordenar de A a Z';
        return (
          <th key={i}>
            {mostrar && (
              <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <input type="search" placeholder={num ? 'ex.: >0' : 'Filtrar…'} title={num ? 'Número exato, >2, <50 ou uma faixa 10-50' : undefined} aria-label={`Filtrar ${c}`} value={filtro[c!] ?? ''} onChange={(e) => setFiltro({ ...filtro, [c!]: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} style={{ minWidth: num ? 56 : 80, width: '100%' }} />
                {ordenar && <button type="button" className="botao claro pequeno" style={{ padding: '2px 6px', minWidth: 0, opacity: ordem?.col === c ? 1 : 0.6 }} title={titulo} aria-label={`Ordenar por ${c}`} onClick={() => ordenar(c!)}>{seta}</button>}
              </span>
            )}
          </th>
        );
      })}
    </tr>
  );
}

/**
 * Foto grande da última peça bipada, para conferir se a etiqueta bate com a peça
 * (ex.: etiqueta de um brinco de R$ 49,90 colada num de R$ 59,90).
 */
export function PecaBipada({ peca, situacao }: { peca: { foto?: string | null; descricao: string; referencia?: string | null; codigoBarras?: string | null; preco?: number | null } | null; situacao?: { texto: string; ok: boolean } | null }) {
  const [zoom, setZoom] = useState(false);
  return (
    <div className="cartao coluna" style={{ gap: 8, borderColor: situacao && !situacao.ok ? 'var(--erro)' : undefined }}>
      <h3 style={{ margin: 0 }}>Peça bipada</h3>
      {!peca ? (
        <div className="muted" style={{ aspectRatio: '1', display: 'grid', placeItems: 'center', border: '1px dashed var(--linha)', borderRadius: 10, textAlign: 'center', padding: 12 }}>Bipe uma peça: a foto aparece aqui para conferir com a etiqueta.</div>
      ) : (
        <>
          {peca.foto ? (
            <button type="button" className="foto-peca" onClick={() => setZoom(true)} title="Ver maior" style={{ padding: 0, border: 0, background: 'none', cursor: 'zoom-in' }}>
              <img src={peca.foto} alt={peca.descricao} style={{ width: '100%', aspectRatio: '1', objectFit: 'contain', borderRadius: 10, background: 'var(--fundo, #fff)', border: '1px solid var(--linha)' }} />
            </button>
          ) : (
            <div className="muted" style={{ aspectRatio: '1', display: 'grid', placeItems: 'center', border: '1px dashed var(--linha)', borderRadius: 10 }}>Peça sem foto cadastrada</div>
          )}
          <b style={{ fontSize: 16, lineHeight: 1.3 }}>{peca.descricao}</b>
          <div className="flex entre" style={{ alignItems: 'baseline' }}>
            <span className="muted">Ref. {peca.referencia || '—'}{peca.codigoBarras ? ` · ${peca.codigoBarras}` : ''}</span>
            {peca.preco != null && <b style={{ fontSize: 20, whiteSpace: 'nowrap' }}>{(peca.preco / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</b>}
          </div>
          {zoom && peca.foto && <ZoomFoto src={peca.foto} alt={peca.descricao} fechar={() => setZoom(false)} />}
        </>
      )}
      {situacao && <div className={situacao.ok ? 'muted' : 'aviso alerta'} style={{ margin: 0 }}>{situacao.texto}</div>}
    </div>
  );
}
