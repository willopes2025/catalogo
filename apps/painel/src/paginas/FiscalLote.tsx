import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, pode } from '../api';
import { reais } from '../formato';
import { Campo, Carregando, Erro } from '../componentes/ui';

interface Previa { quantidade: number; total: number; porLocal: { nome: string; quantidade: number; total: number }[]; semNcm: { id: string; numero: number; total: number }[]; ambiente: string }
interface Andamento { rodando: boolean; total: number; autorizadas: number; falhas: { venda: number; vendaId: string; erro: string }[]; fim: string | null; motivoParada: string | null }

/** NFC-e em lote das vendas ao consumidor que ficaram sem nota. */
export function EmitirEmLote() {
  const qc = useQueryClient();
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ de: hoje, ate: hoje, localId: '' });
  const [contador, setContador] = useState(false);
  const and = useQuery({ queryKey: ['fiscal-lote'], queryFn: () => api<Andamento>('/fiscal/lote'), refetchInterval: (q) => (q.state.data?.rodando ? 1500 : false) });
  const a = and.data;
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<{ id: string; nome: string }[]>('/estoque/locais') });
  const previa = useQuery({ queryKey: ['fiscal-lote-previa', f, a?.fim ?? ''], queryFn: () => api<Previa>(`/fiscal/lote/previa?de=${f.de}&ate=${f.ate}${f.localId ? `&localId=${f.localId}` : ''}`), enabled: !!f.de && !!f.ate && !a?.rodando });
  const p = previa.data;
  const depois = () => { qc.invalidateQueries({ queryKey: ['fiscal-lote'] }); qc.invalidateQueries({ queryKey: ['notas'] }); };
  const emitir = useMutation({ mutationFn: (soTeste: boolean) => api('/fiscal/lote', { corpo: { ...f, quantidade: p!.quantidade, soTeste, orientacaoContador: contador } }), onSettled: () => { depois(); void previa.refetch(); } });
  const parar = useMutation({ mutationFn: () => api('/fiscal/lote/parar', { corpo: {} }), onSuccess: depois });
  const mudar = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setContador(false); };
  return (
    <div className="coluna">
      <div className="aviso">Emite a NFC-e das vendas ao consumidor que estão sem nota. Venda sem CPF sai como <b>consumidor não identificado</b>. A nota sai com a data de hoje e a data da venda fica escrita nela. Precisa do CSC cadastrado na Focus.</div>
      {a && (a.rodando || a.fim) && (
        <div className={`aviso ${a.rodando || a.motivoParada || a.falhas.length ? 'alerta' : 'ok'}`}>
          {a.rodando ? <>Emitindo: {a.autorizadas + a.falhas.length} de {a.total}. Pode sair da tela. <button className="botao claro pequeno" disabled={parar.isPending} onClick={() => parar.mutate()}>Parar</button></> : <>Último lote: <b>{a.autorizadas}</b> autorizada(s) de {a.total}{a.falhas.length ? `, ${a.falhas.length} com erro` : ''}.</>}
          {a.motivoParada && <div style={{ marginTop: 6 }}><b>{a.motivoParada}</b></div>}
          {a.falhas.slice(0, 20).map((x) => <div key={x.vendaId} style={{ marginTop: 4 }}><Link to={`/vendas/${x.vendaId}`}>Venda nº {x.venda}</Link>: {x.erro}</div>)}
        </div>
      )}
      <div className="cartao form">
        <Campo rotulo="Vendas de"><input type="date" value={f.de} max={hoje} onChange={(e) => mudar('de', e.target.value)} /></Campo>
        <Campo rotulo="Até"><input type="date" value={f.ate} max={hoje} onChange={(e) => mudar('ate', e.target.value)} /></Campo>
        <Campo rotulo="Loja ou evento" className="l2"><select value={f.localId} onChange={(e) => mudar('localId', e.target.value)}><option value="">Todos</option>{(locais.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
      </div>
      {previa.isLoading ? <Carregando /> : previa.error ? <Erro erro={previa.error} /> : p && !a?.rodando && (
        <div className="cartao coluna" style={{ gap: 10 }}>
          <h3 style={{ margin: 0 }}>{p.quantidade ? `${p.quantidade} venda(s) sem nota · ${reais(p.total)}` : 'Nenhuma venda pronta para emitir neste período'}</h3>
          {p.porLocal.map((l) => <div key={l.nome} className="resumo-linha"><span>{l.nome} · {l.quantidade}</span><b>{reais(l.total)}</b></div>)}
          {p.semNcm.length > 0 && <div className="aviso alerta">{p.semNcm.length} venda(s) ficam de fora porque têm peça sem NCM: {p.semNcm.slice(0, 15).map((v, i) => <span key={v.id}>{i ? ', ' : ''}<Link to={`/vendas/${v.id}`}>nº {v.numero}</Link></span>)}{p.semNcm.length > 15 ? '…' : ''}</div>}
          {p.quantidade > 0 && pode('fiscal', 'criar') && (
            <>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" style={{ width: 'auto' }} checked={contador} onChange={(e) => setContador(e.target.checked)} /> A contabilidade orientou emitir as notas deste período agora</label>
              {emitir.error && <Erro erro={emitir.error} />}
              <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button className="botao claro" disabled={!contador || emitir.isPending} onClick={() => window.confirm(`Emitir 1 nota de teste, no ambiente de ${p.ambiente}?`) && emitir.mutate(true)}>Emitir só 1 para testar</button>
                <button className="botao" disabled={!contador || emitir.isPending} onClick={() => window.confirm(`Emitir ${p.quantidade} NFC-e, somando ${reais(p.total)}, no ambiente de ${p.ambiente}? Depois de autorizada, a NFC-e só pode ser cancelada em até 30 minutos.`) && emitir.mutate(false)}>Emitir as {p.quantidade}</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
