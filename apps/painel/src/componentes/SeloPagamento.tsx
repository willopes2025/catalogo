import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { data, reais } from '../formato';

export interface SituacaoPagamento {
  situacao: 'pendente' | 'a_vencer' | 'em_dia';
  vencido: number;
  parcelasVencidas: number;
  vencidoDesde: string | null;
  aVencer: number;
  parcelasAVencer: number;
  proximoVencimento: string | null;
}

// Junta os pedidos da mesma tela numa chamada só (uma lista com 50 revendedoras faz 1 consulta, não 50).
let fila: { id: string; ok: (v: SituacaoPagamento | undefined) => void; erro: (e: unknown) => void }[] = [];
let agendado = false;
function buscar(id: string) {
  return new Promise<SituacaoPagamento | undefined>((ok, erro) => {
    fila.push({ id, ok, erro });
    if (agendado) return;
    agendado = true;
    setTimeout(async () => {
      const lote = fila;
      fila = [];
      agendado = false;
      const ids = [...new Set(lote.map((x) => x.id))];
      for (let i = 0; i < ids.length; i += 200) {
        const parte = ids.slice(i, i + 200);
        try {
          const r = await api<Record<string, SituacaoPagamento>>(`/portal/admin/situacao-pagamento?ids=${parte.join(',')}`);
          lote.filter((x) => parte.includes(x.id)).forEach((x) => x.ok(r[x.id]));
        } catch (e) {
          lote.filter((x) => parte.includes(x.id)).forEach((x) => x.erro(e));
        }
      }
    }, 30);
  });
}

export function usarSituacaoPagamento(pessoaId: string | null | undefined) {
  return useQuery({ queryKey: ['situacao-pagamento', pessoaId], queryFn: () => buscar(pessoaId!), enabled: !!pessoaId, staleTime: 60_000 });
}

/** PAGAMENTO PENDENTE (vencido e não pago), PAGAMENTO A VENCER (parcelas futuras) ou PAGAMENTO EM DIA. */
export function SeloPagamento({ pessoaId, detalhe }: { pessoaId: string | null | undefined; detalhe?: boolean }) {
  const q = usarSituacaoPagamento(pessoaId);
  const s = q.data;
  if (!pessoaId || q.isError) return null;
  if (!s) return detalhe ? null : <span className="muted">…</span>;
  const [classe, texto] = s.situacao === 'pendente' ? ['erro', 'PAGAMENTO PENDENTE'] : s.situacao === 'a_vencer' ? ['alerta', 'PAGAMENTO A VENCER'] : ['ok', 'PAGAMENTO EM DIA'];
  const explica = s.situacao === 'pendente'
    ? `${reais(s.vencido)} vencido${s.parcelasVencidas > 1 ? ` (${s.parcelasVencidas} parcelas)` : ''}${s.vencidoDesde ? ` desde ${data(s.vencidoDesde)}` : ''}${s.aVencer ? ` · mais ${reais(s.aVencer)} a vencer` : ''}`
    : s.situacao === 'a_vencer'
      ? `${reais(s.aVencer)} em ${s.parcelasAVencer} parcela(s)${s.proximoVencimento ? `, a próxima em ${data(s.proximoVencimento)}` : ''}`
      : 'Nada em aberto';
  if (!detalhe) return <span className={`etiqueta ${classe}`} title={explica}>{texto}</span>;
  return (
    <div className={`aviso ${s.situacao === 'pendente' ? 'erro' : s.situacao === 'a_vencer' ? 'alerta' : 'ok'}`} style={{ margin: 0 }}>
      <b>{texto}</b> · {explica}
    </div>
  );
}

/** Situação de várias revendedoras de uma vez (para filtrar listas por "pagamento pendente"). */
export function usarSituacoesPagamento(ids: string[]) {
  const unicos = [...new Set(ids.filter(Boolean))].sort();
  return useQuery({
    queryKey: ['situacao-pagamento-lote', unicos.join(',')],
    enabled: unicos.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const r: Record<string, SituacaoPagamento> = {};
      for (let i = 0; i < unicos.length; i += 200) Object.assign(r, await api<Record<string, SituacaoPagamento>>(`/portal/admin/situacao-pagamento?ids=${unicos.slice(i, i + 200).join(',')}`));
      return r;
    },
  });
}
