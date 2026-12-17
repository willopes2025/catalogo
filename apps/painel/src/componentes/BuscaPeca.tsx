import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { api } from '../api';
import { reais } from '../formato';
import { casa, FotoPeca } from './Peca';

export interface PecaSugerida { produtoId: string; codigoBarras: string; referencia: string; descricao: string; foto?: string | null; preco?: number; categoria?: string | null; quantidade?: number | null }

/** Parece código de barras/referência (sem espaço e com algum número), e não uma descrição. */
const pareceCodigo = (t: string) => !/\s/.test(t.trim()) && /\d/.test(t);

/**
 * Campo único para bipar a peça OU procurar pela descrição (anel, brinco ouro…), para peça sem etiqueta.
 * Bipou (código + Enter): `aoCodigo`. Digitou palavras: mostra as peças com foto para escolher (`aoEscolher`).
 * `opcoes` limita às peças de uma lista (ex.: as da maleta); sem ela, procura no cadastro (só as com saldo no `localId`, se vier).
 */
export function BuscaPeca({
  aoCodigo,
  aoEscolher,
  opcoes,
  localId,
  mostrarSemSaldo = false,
  placeholder = 'Bipe a peça ou digite o nome (ex.: anel ouro)',
  botao = 'Incluir',
  entradaRef,
  depois,
}: {
  aoCodigo: (codigo: string) => void;
  aoEscolher: (p: PecaSugerida) => void;
  opcoes?: PecaSugerida[];
  localId?: string;
  /** Com `localId`: mostra também as peças sem saldo no local (com a quantidade de lá), em vez de escondê-las. */
  mostrarSemSaldo?: boolean;
  placeholder?: string;
  botao?: string;
  entradaRef?: RefObject<HTMLInputElement>;
  depois?: ReactNode;
}) {
  const [texto, setTexto] = useState('');
  const [lista, setLista] = useState<PecaSugerida[]>([]);
  const [ativa, setAtiva] = useState(0);
  const [buscando, setBuscando] = useState(false);
  const proprioRef = useRef<HTMLInputElement>(null);
  const ref = entradaRef ?? proprioRef;
  const termo = texto.trim();
  const procurar = termo.length >= 2 && !pareceCodigo(termo);

  useEffect(() => {
    if (!procurar) return setLista([]);
    if (opcoes) {
      setLista(opcoes.filter((o) => casa(`${o.descricao} ${o.referencia} ${o.codigoBarras} ${o.categoria ?? ''}`, termo)).slice(0, 30));
      setAtiva(0);
      return;
    }
    let vivo = true;
    const t = setTimeout(async () => {
      setBuscando(true);
      try {
        const r = await api<{ itens: any[] }>(`/produtos?${new URLSearchParams({ busca: termo, ...(localId ? { localId, ...(mostrarSemSaldo ? {} : { comSaldo: '1' }) } : {}) })}`);
        if (vivo) {
          setLista(r.itens.slice(0, 30).map((p) => ({ produtoId: p.id, codigoBarras: p.codigoBarras, referencia: p.referencia, descricao: p.descricao, foto: p.foto, preco: p.preco, categoria: p.categoria, quantidade: localId ? p.saldoLocal : p.estoque })));
          setAtiva(0);
        }
      } catch {
        if (vivo) setLista([]);
      } finally {
        if (vivo) setBuscando(false);
      }
    }, 250);
    return () => {
      vivo = false;
      clearTimeout(t);
    };
  }, [termo, procurar, opcoes, localId, mostrarSemSaldo]);

  // Leitor sempre pronto: o que for digitado (ou bipado) com o cursor fora de um campo de texto vai direto para cá,
  // sem precisar clicar no campo depois de "Registrar", "Incluir", escolher o local etc.
  useEffect(() => {
    const aoTeclar = (e: KeyboardEvent) => {
      const campo = ref.current;
      if (!campo || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || e.defaultPrevented) return;
      if (!campo.offsetParent || campo.disabled) return; // escondido (outra aba) ou desligado
      const alvo = document.activeElement as HTMLElement | null;
      if (alvo === campo) return;
      if (alvo && (alvo.isContentEditable || alvo.tagName === 'TEXTAREA')) return;
      if (alvo?.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes((alvo as HTMLInputElement).type)) return;
      // Num seletor (ex.: "Local que recebe") as letras continuam servindo para achar a opção; os números vão para o leitor.
      if (alvo?.tagName === 'SELECT' && !/\d/.test(e.key)) return;
      if (document.querySelector('dialog[open], .modal-fundo')) return; // janela aberta por cima
      e.preventDefault();
      campo.focus();
      setTexto((t) => t + e.key);
    };
    document.addEventListener('keydown', aoTeclar);
    return () => document.removeEventListener('keydown', aoTeclar);
  }, [ref]);

  const escolher = (p: PecaSugerida) => {
    setTexto('');
    setLista([]);
    aoEscolher(p);
    ref.current?.focus();
  };
  const confirmar = () => {
    if (procurar && lista[ativa]) return escolher(lista[ativa]);
    if (!termo) return;
    setTexto('');
    aoCodigo(termo);
    ref.current?.focus();
  };

  return (
    <div className="busca-peca">
      <div className="leitor">
        <input
          ref={ref}
          autoFocus
          placeholder={placeholder}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); confirmar(); }
            else if (e.key === 'ArrowDown' && lista.length) { e.preventDefault(); setAtiva((a) => Math.min(lista.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp' && lista.length) { e.preventDefault(); setAtiva((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Escape') setTexto('');
          }}
          aria-label="Código de barras ou nome da peça"
          aria-autocomplete="list"
        />
        <button type="button" className="botao" onClick={confirmar}>{botao}</button>
      </div>
      {procurar && buscando && !lista.length && <div className="sugestoes"><div className="sugestao muted" style={{ cursor: 'default' }}>Procurando “{termo}”…</div></div>}
      {procurar && (lista.length > 0 || !buscando) && (
        <div className="sugestoes" role="listbox">
          {lista.map((p, i) => (
            <div key={p.produtoId} role="option" aria-selected={i === ativa} className={`sugestao ${i === ativa ? 'ativa' : ''}`} onMouseEnter={() => setAtiva(i)} onClick={() => escolher(p)}>
              <FotoPeca src={p.foto} alt={p.descricao} tamanho={44} />
              <div className="info">
                <b>{p.descricao}</b>
                <small>{p.referencia} · {p.codigoBarras}{p.categoria ? ` · ${p.categoria}` : ''}</small>
              </div>
              <div style={{ textAlign: 'right', fontSize: 13 }}>
                {p.preco !== undefined && <div>{reais(p.preco)}</div>}
                {p.quantidade !== undefined && p.quantidade !== null && <small className={p.quantidade <= 0 && !opcoes ? 'menos' : 'muted'}>{p.quantidade <= 0 && !opcoes ? 'sem estoque aqui' : `${p.quantidade} ${opcoes ? 'na lista' : localId ? 'aqui' : 'em estoque'}`}</small>}
              </div>
            </div>
          ))}
          {!lista.length && <div className="sugestao muted" style={{ cursor: 'default' }}>Nenhuma peça com “{termo}”{localId && !mostrarSemSaldo ? ' com saldo neste local' : opcoes ? ' nesta lista' : ''}.</div>}
        </div>
      )}
      {depois}
    </div>
  );
}
