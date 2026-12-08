import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { lerSessao } from '../api';

/**
 * Rascunho de tela: o que a equipe está bipando/incluindo (peças de um pedido, conferência, acerto, venda,
 * transferência) fica guardado neste aparelho. Se sair da tela, ao voltar continua de onde parou.
 * Some sozinho quando a operação termina (limpar) ou depois de 7 dias.
 */
const VALIDADE_MS = 7 * 24 * 3600_000;
const prefixo = () => `aritana.rascunho.${lerSessao()?.usuario?.id ?? 'anon'}.`;

function ler<T>(chave: string): { v: T; em: number } | null {
  try {
    const t = localStorage.getItem(prefixo() + chave);
    if (!t) return null;
    const r = JSON.parse(t) as { v: T; em: number };
    if (!r || typeof r.em !== 'number' || Date.now() - r.em > VALIDADE_MS) {
      localStorage.removeItem(prefixo() + chave);
      return null;
    }
    return r;
  } catch {
    return null;
  }
}

/** Apaga um rascunho (ex.: depois de criar a maleta ou fechar o acerto). */
export function apagarRascunho(chave: string) {
  try {
    localStorage.removeItem(prefixo() + chave);
  } catch {
    /* sem armazenamento */
  }
}

/** Há um rascunho guardado para esta chave? */
export function temRascunho(chave: string) {
  return !!ler(chave);
}

/**
 * Como useState, mas guardado no aparelho. `chave` null = não guarda (ex.: ainda carregando).
 * `vazio` diz quando o valor não vale a pena guardar (lista vazia): aí o rascunho é apagado.
 */
export function usarRascunho<T>(chave: string | null, inicial: T, vazio: (v: T) => boolean = (v) => (Array.isArray(v) ? v.length === 0 : !v || (typeof v === 'object' && Object.keys(v as object).length === 0))): [T, Dispatch<SetStateAction<T>>, { restaurado: number | null; descartar: () => void }] {
  const guardado = useRef(chave ? ler<T>(chave) : null);
  const [valor, setValor] = useState<T>(() => guardado.current?.v ?? inicial);
  const [restaurado, setRestaurado] = useState<number | null>(guardado.current && !vazio(guardado.current.v) ? guardado.current.em : null);
  const chaveAnterior = useRef(chave);
  // Chave que chega depois (ex.: id da maleta carregado): lê o rascunho dela.
  useEffect(() => {
    if (chave === chaveAnterior.current) return;
    chaveAnterior.current = chave;
    const r = chave ? ler<T>(chave) : null;
    if (r && !vazio(r.v)) {
      setValor(r.v);
      setRestaurado(r.em);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);
  useEffect(() => {
    if (!chave) return;
    try {
      if (vazio(valor)) localStorage.removeItem(prefixo() + chave);
      else localStorage.setItem(prefixo() + chave, JSON.stringify({ v: valor, em: Date.now() }));
    } catch {
      /* sem armazenamento: segue sem guardar */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave, valor]);
  const descartar = useCallback(() => {
    if (chave) apagarRascunho(chave);
    setValor(inicial);
    setRestaurado(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);
  return [valor, setValor, { restaurado, descartar }];
}

/** Aviso "continuando de onde parou", com a opção de começar do zero. */
export function AvisoRascunho({ em, descartar, texto }: { em: number | null; descartar: () => void; texto?: string }) {
  if (!em) return null;
  const quando = new Date(em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  return (
    <div className="aviso info flex" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
      <span>↺ {texto ?? 'Continuando de onde você parou'} (salvo em {quando}).</span>
      <button type="button" className="botao claro pequeno" onClick={() => window.confirm('Descartar o que estava lançado e começar do zero?') && descartar()}>Começar do zero</button>
    </div>
  );
}
