import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../../api';
import { dataHora, reais } from '../../formato';
import { Carregando, Erro } from '../../componentes/ui';
import { usarVisao } from '../../visao';

const ORDEM = ['dinheiro', 'pix', 'debito', 'credito', 'credito_loja', 'boleto'];
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

interface Caixa { id: string; status: string; abertoEm: string; fechadoEm: string | null; abertoPor: string | null; fechadoPor: string | null; troco: number; dinheiroNaGaveta: number; sangrias: number; contadoDinheiro: number | null; diferenca: number | null }
interface Local { id: string; nome: string; tipo: string; empresa: string; formas: Record<string, number>; vendas: number; total: number; destinos: { forma: string; nome: string; texto: string; valor: number; semConta: boolean }[]; caixas: Caixa[] }
interface Resumo { de: string; ate: string; locais: Local[]; totais: Record<string, number>; total: number; formas: Record<string, string>; semConta: number }

/**
 * Financeiro › Vendas por forma: quanto cada loja ou evento vendeu em dinheiro, Pix, débito, crédito…,
 * para onde foi cada valor e a situação do caixa (dinheiro na gaveta, sangrias, fechamento conferido).
 */
export function VendasPorForma({ contas }: { contas: { id: string; nome: string; empresaId: string; tipo?: string; ativo?: boolean }[] }) {
  const visao = usarVisao();
  const qc = useQueryClient();
  const [de, setDe] = useState(hoje());
  const [ate, setAte] = useState(hoje());
  const q = useQuery({ queryKey: ['vendas-por-forma', de, ate, visao], queryFn: () => api<Resumo>(`/financeiro/vendas-por-forma?${new URLSearchParams({ de, ate, ...(visao ? { empresaId: visao } : {}) })}`) });
  const empresas = useQuery({ queryKey: ['empresas'], queryFn: () => api<{ id: string; nome: string }[]>('/empresas') });
  const cfg = useQuery({ queryKey: ['contas-venda'], queryFn: () => api<Record<string, { dinheiro?: string | null; pix?: string | null }>>('/financeiro/contas-venda') });
  const [edit, setEdit] = useState<Record<string, { dinheiro?: string | null; pix?: string | null }> | null>(null);
  const salvar = useMutation({
    mutationFn: () => api('/financeiro/contas-venda', { metodo: 'PUT', corpo: edit ?? {} }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['contas-venda'] }); },
  });
  const aplicar = useMutation({
    mutationFn: () => api<{ feitos: number; restantes: number }>('/financeiro/contas-venda/aplicar', { corpo: {} }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['vendas-por-forma'] }); qc.invalidateQueries({ queryKey: ['contas'] }); },
  });
  const valores = edit ?? cfg.data ?? {};
  const mudar = (emp: string, forma: 'dinheiro' | 'pix', id: string) => setEdit({ ...valores, [emp]: { ...valores[emp], [forma]: id || null } });

  return (
    <div className="coluna">
      <div className="cartao flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <label className="flex" style={{ gap: 6, alignItems: 'center' }}>De <input type="date" value={de} onChange={(e) => setDe(e.target.value)} /></label>
        <label className="flex" style={{ gap: 6, alignItems: 'center' }}>até <input type="date" value={ate} min={de} onChange={(e) => setAte(e.target.value)} /></label>
        <button className="botao claro pequeno" onClick={() => { setDe(hoje()); setAte(hoje()); }}>Hoje</button>
        <span className="muted">Vendas concluídas pela data da venda. Dinheiro já sem o troco.</span>
      </div>
      {q.isLoading && <Carregando />}
      {q.error && <Erro erro={q.error} />}
      {q.data && (
        <>
          <div className="grade g4">
            {ORDEM.filter((f) => q.data.totais[f]).map((f) => (
              <div key={f} className="cartao indicador"><div className="muted">{q.data.formas[f]}</div><b style={{ fontSize: 22 }}>{reais(q.data.totais[f])}</b></div>
            ))}
            <div className="cartao indicador"><div className="muted">Total vendido</div><b style={{ fontSize: 22 }}>{reais(q.data.total)}</b></div>
          </div>
          {q.data.semConta > 0 && (
            <div className="aviso">
              {reais(q.data.semConta)} de dinheiro/Pix de vendas entraram como recebidos, mas <b>sem conta no financeiro</b> (não aparecem no saldo de nenhuma conta). Escolha abaixo a conta de cada um
              {pode('financeiro', 'editar') && <> e clique em <button className="link" disabled={aplicar.isPending} onClick={() => aplicar.mutate()}>{aplicar.isPending ? 'colocando…' : 'colocar as vendas sem conta na conta escolhida'}</button></>}.
              {aplicar.data && <div>{aplicar.data.feitos} lançamento(s) colocados na conta.{aplicar.data.restantes ? ` ${aplicar.data.restantes} ficaram sem conta (falta escolher a conta do Pix).` : ''}</div>}
            </div>
          )}
          {aplicar.error && <Erro erro={aplicar.error} />}
          {!q.data.locais.length && <div className="cartao vazio">Nenhuma venda no período.</div>}
          {q.data.locais.map((l) => (
            <div key={l.id} className="cartao">
              <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ margin: 0 }}>{l.nome} <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>· {l.tipo === 'evento' ? 'evento' : 'loja'} · {l.empresa}</span></h3>
                <b>{reais(l.total)} <span className="muted" style={{ fontWeight: 400 }}>em {l.vendas} venda(s)</span></b>
              </div>
              <div className="tabela-rolagem">
                <table className="tabela" style={{ marginTop: 8 }}>
                  <thead><tr><th>Forma</th><th className="num">Vendido</th><th>Para onde foi</th></tr></thead>
                  <tbody>
                    {ORDEM.filter((f) => l.formas[f]).map((f) => {
                      const ds = l.destinos.filter((x) => x.forma === f);
                      return (
                        <tr key={f}>
                          <td><b>{q.data.formas[f] ?? f}</b></td>
                          <td className="num">{reais(l.formas[f])}</td>
                          <td>
                            {f === 'credito_loja' ? <span className="muted">Usou crédito que a cliente já tinha</span> : ds.map((x, i) => (
                              <div key={i} style={{ color: x.semConta ? 'var(--erro)' : undefined }}>{x.texto}: {reais(x.valor)}</div>
                            ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!!l.caixas.length && (
                <>
                  <div className="secao" style={{ marginTop: 10 }}>Caixa (dinheiro físico)</div>
                  {l.caixas.map((c) => (
                    <div key={c.id} className="resumo-linha" style={{ flexWrap: 'wrap', gap: 6 }}>
                      <span>
                        <span className={`etiqueta ${c.status === 'aberto' ? 'alerta' : 'ok'}`}>{c.status === 'aberto' ? 'Aberto' : 'Fechado'}</span>{' '}
                        aberto {dataHora(c.abertoEm)}{c.abertoPor ? ` por ${c.abertoPor}` : ''}
                        {c.fechadoEm && <> · fechado {dataHora(c.fechadoEm)}{c.fechadoPor ? ` por ${c.fechadoPor}` : ''}</>}
                      </span>
                      <span>
                        {c.status === 'aberto'
                          ? <>Dinheiro na gaveta agora: <b>{reais(c.dinheiroNaGaveta)}</b> <span className="muted">(troco inicial {reais(c.troco)}{c.sangrias ? ` · sangrias ${reais(c.sangrias)}` : ''})</span></>
                          : <>Contado no fechamento: <b>{reais(c.contadoDinheiro ?? 0)}</b>{c.diferenca ? <span style={{ color: 'var(--erro)' }}> · diferença {reais(c.diferenca)}</span> : <span className="muted"> · sem diferença</span>}{c.sangrias ? <span className="muted"> · sangrias {reais(c.sangrias)}</span> : null}</>}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>
          ))}
        </>
      )}

      <div className="cartao">
        <h3 style={{ marginTop: 0 }}>Para qual conta vai o dinheiro e o Pix das vendas</h3>
        <p className="muted" style={{ marginTop: 0 }}>Toda venda em dinheiro ou Pix entra como recebida nesta conta, e aparece no saldo dela. Sem escolha, o dinheiro vai para a primeira conta do tipo "caixa" da empresa. Cartão continua como "a receber da maquininha" até cair (aba Cartões).</p>
        {cfg.error && <Erro erro={cfg.error} />}
        {(empresas.data ?? []).filter((e) => !visao || e.id === visao).map((e) => {
          const daEmpresa = contas.filter((c) => c.empresaId === e.id && c.ativo !== false);
          return (
            <div key={e.id} className="grade g2" style={{ alignItems: 'end', marginBottom: 8 }}>
              <label className="campo"><span>{e.nome} · dinheiro</span>
                <select disabled={!pode('financeiro', 'editar')} value={valores[e.id]?.dinheiro ?? ''} onChange={(ev) => mudar(e.id, 'dinheiro', ev.target.value)}>
                  <option value="">Automático (primeira conta tipo caixa)</option>
                  {daEmpresa.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
              </label>
              <label className="campo"><span>{e.nome} · Pix</span>
                <select disabled={!pode('financeiro', 'editar')} value={valores[e.id]?.pix ?? ''} onChange={(ev) => mudar(e.id, 'pix', ev.target.value)}>
                  <option value="">Sem conta (não recomendado)</option>
                  {daEmpresa.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
              </label>
            </div>
          );
        })}
        {salvar.error && <Erro erro={salvar.error} />}
        {edit && <button className="botao" disabled={salvar.isPending} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Salvar contas'}</button>}
      </div>
    </div>
  );
}
