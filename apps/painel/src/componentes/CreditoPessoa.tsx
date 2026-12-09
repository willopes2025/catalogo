import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { centavosParaTexto, data, paraCentavos, reais } from '../formato';
import { Campo, Carregando, Erro } from './ui';
import { aplicarPercentual } from '@aritana/regras';

interface PecaCredito { codigo: string; quantidade: number; descricao: string; preco: number }

/**
 * Extrato do crédito e lançamentos pela matriz: por valor (bonificação, diferença) ou por peças devolvidas
 * (as peças voltam ao estoque e o crédito sai com o PDF detalhado). Aparece no app da revendedora e abate
 * sozinho no próximo acerto; para a cliente, abate na próxima compra.
 */
export function ExtratoCredito({ id, editavel }: { id: string; editavel: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['creditos', id], queryFn: () => api<{ saldo: number; itens: any[] }>(`/pessoas/${id}/creditos`) });
  const [modo, setModo] = useState<'valor' | 'pecas'>('valor');
  const [f, setF] = useState({ tipo: 'credito', valor: '', motivo: '' });
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['creditos', id] }); qc.invalidateQueries({ queryKey: ['pessoa', id] }); };
  const lancar = useMutation({
    mutationFn: () => api(`/pessoas/${id}/creditos`, { corpo: { valor: (f.tipo === 'estorno' ? -1 : 1) * paraCentavos(f.valor || '0'), motivo: f.motivo } }),
    onSuccess: () => { setF({ tipo: 'credito', valor: '', motivo: '' }); atualizar(); },
  });
  return (
    <div className="coluna" style={{ marginTop: 16 }}>
      {editavel && (
        <div className="cartao">
          <div className="flex entre" style={{ flexWrap: 'wrap', gap: 6 }}>
            <div className="secao" style={{ margin: 0 }}>Lançar crédito</div>
            <div className="flex" style={{ gap: 6 }}>
              <button type="button" className={`botao pequeno ${modo === 'valor' ? '' : 'claro'}`} onClick={() => setModo('valor')}>Por valor</button>
              <button type="button" className={`botao pequeno ${modo === 'pecas' ? '' : 'claro'}`} onClick={() => setModo('pecas')}>Por peças devolvidas</button>
            </div>
          </div>
          {modo === 'valor' ? (
            <div className="form" style={{ marginTop: 10 }}>
              <Campo rotulo="Tipo"><select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value })}><option value="credito">Dar crédito</option><option value="estorno">Estornar crédito</option></select></Campo>
              <Campo rotulo="Valor (R$)"><input inputMode="decimal" value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="0,00" /></Campo>
              <Campo rotulo="Motivo" className="l2" ajuda="Aparece no extrato e no app da revendedora"><input value={f.motivo} onChange={(e) => setF({ ...f, motivo: e.target.value })} placeholder="Ex.: bonificação da campanha, diferença do acerto" /></Campo>
              <div className="campo"><label>&nbsp;</label><button className="botao" disabled={!paraCentavos(f.valor || '0') || f.motivo.trim().length < 3 || lancar.isPending} onClick={() => lancar.mutate()}>{f.tipo === 'estorno' ? 'Estornar' : 'Lançar crédito'}</button></div>
              {lancar.error && <Erro erro={lancar.error} />}
            </div>
          ) : <CreditoPorPecas id={id} pronto={atualizar} />}
        </div>
      )}
      <div className="secao">Extrato do crédito</div>
      {q.isLoading ? <Carregando /> : q.data?.itens.length ? (
        <table className="tabela">
          <thead><tr><th>Data</th><th>Descrição</th><th className="num">Valor</th></tr></thead>
          <tbody>{q.data.itens.map((c) => (
            <tr key={c.id}>
              <td>{data(c.criadoEm)}</td>
              <td>{c.descricao}{c.itens?.length > 0 && <> <a className="botao claro pequeno" href={`/imprimir/credito/${c.id}`} target="_blank" rel="noreferrer">PDF das peças</a></>}</td>
              <td className="num" style={{ color: c.valor < 0 ? 'var(--erro, #b3261e)' : undefined }}>{reais(c.valor)}</td>
            </tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={2}><b>Saldo</b></td><td className="num"><b>{reais(q.data.saldo)}</b></td></tr></tfoot>
        </table>
      ) : <p className="muted">Nenhum crédito lançado ainda.</p>}
    </div>
  );
}

function CreditoPorPecas({ id, pronto }: { id: string; pronto: () => void }) {
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<any[]>('/estoque/locais') });
  const sug = useQuery({ queryKey: ['credito-sugestao', id], queryFn: () => api<{ comissaoPb: number }>(`/pessoas/${id}/creditos/sugestao`) });
  const [pecas, setPecas] = useState<PecaCredito[]>([]);
  const [codigo, setCodigo] = useState('');
  const [qtd, setQtd] = useState(1);
  const [erro, setErro] = useState<string | null>(null);
  const [f, setF] = useState({ localId: '', valor: '', motivo: 'Peças devolvidas' });
  const etiqueta = pecas.reduce((a, p) => a + p.preco * p.quantidade, 0);
  const pb = sug.data?.comissaoPb ?? 0;
  const sugerido = etiqueta - aplicarPercentual(etiqueta, pb);
  const adicionar = async () => {
    const c = codigo.trim();
    if (!c) return;
    setErro(null);
    const r = await api<any>(`/produtos?busca=${encodeURIComponent(c)}`).catch(() => null);
    const p = (r?.itens ?? []).find((x: any) => x.codigoBarras === c || x.referencia === c);
    if (!p) { setErro(`Código ${c} não encontrado.`); return; }
    setPecas((l) => {
      const ja = l.find((x) => x.codigo === c);
      return ja ? l.map((x) => (x === ja ? { ...x, quantidade: x.quantidade + qtd } : x)) : [...l, { codigo: c, quantidade: qtd, descricao: p.descricao, preco: p.preco }];
    });
    setCodigo('');
    setQtd(1);
  };
  const gerar = useMutation({
    mutationFn: () => api<any>(`/pessoas/${id}/creditos/pecas`, { corpo: { itens: pecas.map((p) => ({ codigo: p.codigo, quantidade: p.quantidade })), localId: f.localId, valor: f.valor ? paraCentavos(f.valor) : sugerido, motivo: f.motivo } }),
    onSuccess: (c) => { setPecas([]); setF({ ...f, valor: '' }); pronto(); window.open(`/imprimir/credito/${c.id}`, '_blank'); },
  });
  return (
    <div style={{ marginTop: 10 }}>
      <div className="form" style={{ gridTemplateColumns: '2fr 90px auto' }}>
        <Campo rotulo="Código ou referência"><input value={codigo} onChange={(e) => setCodigo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void adicionar(); } }} placeholder="Bipe a peça e tecle Enter" /></Campo>
        <Campo rotulo="Qtd."><input type="number" min={1} value={qtd} onChange={(e) => setQtd(Math.max(1, Number(e.target.value) || 1))} /></Campo>
        <div className="campo"><label>&nbsp;</label><button type="button" className="botao claro" disabled={!codigo.trim()} onClick={() => void adicionar()}>Adicionar</button></div>
      </div>
      {erro && <div className="aviso erro">{erro}</div>}
      {pecas.length > 0 && (
        <>
          <table className="tabela" style={{ marginTop: 8 }}>
            <thead><tr><th>Peça</th><th className="num">Qtd.</th><th className="num">Etiqueta</th><th></th></tr></thead>
            <tbody>{pecas.map((p, k) => <tr key={k}><td>{p.descricao}<div className="muted">{p.codigo}</div></td><td className="num">{p.quantidade}</td><td className="num">{reais(p.preco * p.quantidade)}</td><td><button type="button" className="botao claro pequeno" onClick={() => setPecas((l) => l.filter((_, x) => x !== k))}>Tirar</button></td></tr>)}</tbody>
          </table>
          <div className="form" style={{ marginTop: 10 }}>
            <Campo rotulo="As peças voltam para"><select value={f.localId} onChange={(e) => setF({ ...f, localId: e.target.value })}><option value="">Escolha o estoque</option>{locais.data?.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
            <Campo rotulo="Valor do crédito (R$)" ajuda={pb ? `Sugestão: ${reais(etiqueta)} de etiqueta − ${pb / 100}% de comissão = ${reais(sugerido)}` : `Sugestão: ${reais(etiqueta)} (valor de etiqueta)`}><input inputMode="decimal" value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder={centavosParaTexto(sugerido)} /></Campo>
            <Campo rotulo="Motivo" className="l2"><input value={f.motivo} onChange={(e) => setF({ ...f, motivo: e.target.value })} /></Campo>
            <div className="campo"><label>&nbsp;</label><button className="botao" disabled={!f.localId || f.motivo.trim().length < 3 || gerar.isPending} onClick={() => gerar.mutate()}>Gerar crédito e PDF</button></div>
          </div>
          {gerar.error && <Erro erro={gerar.error} />}
        </>
      )}
    </div>
  );
}
