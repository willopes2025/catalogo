import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, pode } from '../api';
import { centavosParaTexto, dataHora, paraCentavos, reais } from '../formato';
import { Abas, Campo, Carregando, Erro, Indicador, Topo } from '../componentes/ui';
import { FORMAS, PontoDeVenda } from '../componentes/PontoDeVenda';
import { NotaDaVenda } from '../componentes/NotaDaVenda';

const nomeForma = (f: string) => FORMAS.find((x) => x[0] === f)?.[1] ?? f;
const CHAVE_LOCAL = 'aritana.pdv.local';

/** Lojas e eventos: caixa do dia e frente de caixa. */
export function Lojas() {
  const qc = useQueryClient();
  const locais = useQuery({ queryKey: ['locais', 'venda'], queryFn: () => api<any[]>('/vendas/locais') });
  const pontos = (locais.data ?? []).filter((l) => l.tipo === 'loja' || l.tipo === 'evento');
  const [localId, setLocalId] = useState(() => { try { return localStorage.getItem(CHAVE_LOCAL) ?? ''; } catch { return ''; } });
  useEffect(() => { if ((!localId || (pontos.length && !pontos.some((p) => p.id === localId))) && pontos.length) setLocalId((pontos.find((p) => p.tipo === 'loja') ?? pontos[0]).id); }, [pontos, localId]);
  useEffect(() => { try { if (localId) localStorage.setItem(CHAVE_LOCAL, localId); } catch { /* sem armazenamento */ } }, [localId]);
  const [aba, setAba] = useState<'vender' | 'caixa' | 'historico'>('vender');
  const [ultima, setUltima] = useState<any | null>(null);
  // Caixa de outro dia (retroativo) escolhido: as vendas entram nele, com a data daquele dia.
  const [retroId, setRetroId] = useState('');
  useEffect(() => setRetroId(''), [localId]);
  const retros = useQuery({ queryKey: ['caixas-retroativos', localId], queryFn: () => api<any[]>(`/caixas/retroativos?localId=${localId}`), enabled: !!localId });
  const retroSel = retros.data?.find((c) => c.id === retroId) ?? null;
  useEffect(() => { if (retroId && retros.data && !retroSel) setRetroId(''); }, [retros.data, retroId, retroSel]);
  const caixa = useQuery({ queryKey: ['caixa-atual', localId, retroSel?.id ?? ''], queryFn: () => api<any>(`/caixas/atual?localId=${localId}${retroSel ? `&caixaId=${retroSel.id}` : ''}`), enabled: !!localId });
  // O caixa normal (sem ser retroativo) pode ter ficado aberto de um dia para o outro: mostra o dia dele, não "Hoje".
  const normal = useQuery({ queryKey: ['caixa-atual', localId, ''], queryFn: () => api<any>(`/caixas/atual?localId=${localId}`), enabled: !!localId });
  const diaNormal = normal.data?.aberto ? new Date(new Date(normal.data.abertoEm).getTime() - 3 * 3600_000).toISOString().slice(0, 10) : null;
  const deOutroDia = !!diaNormal && diaNormal < new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const repetido = diaNormal ? retros.data?.find((c) => c.dataRetroativa === diaNormal) ?? null : null;
  const juntar = useMutation({ mutationFn: (id: string) => api<{ vendas: number; trocoDobrado: number }>(`/caixas/${id}/juntar`, { corpo: {} }), onSuccess: () => { setRetroId(''); qc.invalidateQueries({ queryKey: ['caixas-retroativos'] }); qc.invalidateQueries({ queryKey: ['caixa-atual'] }); qc.invalidateQueries({ queryKey: ['caixas'] }); } });
  const [abrindoRetro, setAbrindoRetro] = useState(false);
  const diaBR = (d: string) => d.split('-').reverse().join('/');
  const local = pontos.find((p) => p.id === localId);

  return (
    <>
      <Topo
        eb="Lojas e eventos"
        titulo="Frente de caixa"
        acoes={
          <div className="flex" style={{ flexWrap: 'wrap' }}>
            <Link className="botao claro" to="/lojas/eventos">Eventos e resultado</Link>
            <select value={localId} onChange={(e) => { setLocalId(e.target.value); setUltima(null); }} style={{ minWidth: 0, maxWidth: '100%' }}>
              {pontos.map((p) => <option key={p.id} value={p.id}>{p.tipo === 'evento' ? `Evento: ${p.nome}` : p.nome}</option>)}
            </select>
          </div>
        }
        sub={caixa.data?.aberto ? (retroSel ? <><span className="etiqueta alerta">Caixa de {diaBR(retroSel.dataRetroativa)} (retroativo)</span> &nbsp; {caixa.data.vendas} vendas · {reais(caixa.data.totalVendas)}</> : <><span className="etiqueta ok">Caixa aberto</span> &nbsp; desde {dataHora(caixa.data.abertoEm)} · {caixa.data.vendas} vendas · {reais(caixa.data.totalVendas)}</>) : caixa.data ? <span className="etiqueta neutra">Caixa fechado</span> : undefined}
      />
      {localId && (
        <div className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          {!!retros.data?.length && (
            <>
              <span className="muted" style={{ fontSize: 13 }}>Caixa:</span>
              <button className={`botao pequeno ${retroSel ? 'claro' : ''}`} onClick={() => setRetroId('')}>{deOutroDia ? `Aberto em ${diaBR(diaNormal!)}` : 'Hoje'}</button>
              {retros.data.map((c) => <button key={c.id} className={`botao pequeno ${retroSel?.id === c.id ? '' : 'claro'}`} onClick={() => { setRetroId(c.id); setUltima(null); }}>Dia {diaBR(c.dataRetroativa)}</button>)}
            </>
          )}
          {pode('lojas', 'criar') && <button className="botao claro pequeno" onClick={() => setAbrindoRetro(true)}>Abrir caixa de outro dia</button>}
        </div>
      )}
      {abrindoRetro && <AbrirCaixaRetroativo localId={localId} nome={local?.nome ?? ''} fechar={() => setAbrindoRetro(false)} aoAbrir={(c) => { setAbrindoRetro(false); setRetroId(c.id); setUltima(null); }} />}
      {repetido && (
        <div className="aviso alerta" style={{ marginBottom: 12 }}>
          Há <b>dois caixas abertos de {diaBR(repetido.dataRetroativa)}</b>, por isso a conferência fica dividida. Juntar passa todas as vendas para um só, sem mudar venda, estoque nem financeiro.
          {pode('lojas', 'criar') && <div style={{ marginTop: 8 }}><button className="botao pequeno" disabled={juntar.isPending} onClick={() => window.confirm(`Juntar os dois caixas de ${diaBR(repetido.dataRetroativa)} em um só?`) && juntar.mutate(repetido.id)}>Juntar os dois caixas</button></div>}
          {juntar.error && <Erro erro={juntar.error} />}
        </div>
      )}
      {!repetido && deOutroDia && !retroSel && <div className="aviso alerta" style={{ marginBottom: 12 }}>Este é o <b>caixa de {diaBR(diaNormal!)}</b>, que ainda está aberto. Lance aqui as vendas que faltam desse dia (confira a data da venda) e feche antes de começar as de hoje.</div>}
      {juntar.data && <div className="aviso ok" style={{ marginBottom: 12 }}>Caixas juntados: {juntar.data.vendas} venda(s) passaram para este caixa.{juntar.data.trocoDobrado ? ` Os dois tinham troco inicial: se era o mesmo dinheiro, registre uma sangria de ${reais(juntar.data.trocoDobrado)}.` : ''}</div>}
      {retroSel && <div className="aviso alerta" style={{ marginBottom: 12 }}>Você está no <b>caixa de {diaBR(retroSel.dataRetroativa)}</b>. As vendas lançadas aqui entram nesse dia nos relatórios e no financeiro. Depois de lançar tudo, feche este caixa na aba "Caixa do dia".</div>}
      {!localId || caixa.isLoading ? <Carregando /> : !caixa.data?.aberto ? (
        <AbrirCaixa localId={localId} nome={local?.nome ?? ''} />
      ) : (
        <>
          <Abas ativa={aba} mudar={setAba} abas={[['vender', 'Vender'], ['caixa', 'Caixa do dia'], ['historico', 'Caixas anteriores']]} />
          {aba === 'vender' && (
            <>
              {ultima && (
                <div className="aviso ok flex entre" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
                  <span>Venda nº <b>{ultima.numero}</b> registrada · {reais(ultima.total)}{ultima.troco ? <> · <b>troco {reais(ultima.troco)}</b></> : ''}<br /><span className="muted">A próxima venda já pode ser bipada abaixo.</span></span>
                  <span className="flex" style={{ flexWrap: 'wrap' }}>
                    <button className="botao pequeno" onClick={() => setUltima(null)}>+ Nova venda</button>
                    <a className="botao claro pequeno" href={`/imprimir/venda/${ultima.id}`} target="_blank" rel="noreferrer">Recibo</a>
                    <Link className="botao claro pequeno" to={`/vendas/${ultima.id}`}>Detalhes e enviar à cliente</Link>
                  </span>
                  <div style={{ flexBasis: '100%', marginTop: 8 }}><NotaDaVenda vendaId={ultima.id} /></div>
                </div>
              )}
              {pode('lojas', 'criar') ? <PontoDeVenda key={retroSel?.id ?? diaNormal ?? 'hoje'} localId={localId} tipo="balcao" diaDoCaixa={!retroSel && deOutroDia ? diaNormal! : undefined} caixaRetroativo={retroSel ? { id: retroSel.id, data: retroSel.dataRetroativa } : undefined} aoConcluir={(v) => { setUltima(v); qc.invalidateQueries({ queryKey: ['caixa-atual', localId] }); }} /> : <div className="aviso alerta">Sem permissão para vender.</div>}
            </>
          )}
          {aba === 'caixa' && <CaixaDoDia caixa={caixa.data} aoFechar={() => { qc.invalidateQueries({ queryKey: ['caixas-retroativos', localId] }); if (retroSel) setRetroId(''); }} />}
          {aba === 'historico' && <HistoricoCaixas localId={localId} />}
        </>
      )}
    </>
  );
}

function AbrirCaixa({ localId, nome }: { localId: string; nome: string }) {
  const qc = useQueryClient();
  const [valor, setValor] = useState('');
  const abrir = useMutation({ mutationFn: () => api('/caixas/abrir', { corpo: { localId, valorAbertura: paraCentavos(valor || '0') } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['caixa-atual', localId] }) });
  return (
    <div className="cartao coluna" style={{ maxWidth: 460 }}>
      <h2>Abrir o caixa · {nome}</h2>
      <p className="muted">Conte o dinheiro do troco antes de começar.</p>
      <Campo rotulo="Troco inicial (R$)"><input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="0,00" autoFocus /></Campo>
      {abrir.error && <Erro erro={abrir.error} />}
      <button className="botao" disabled={!pode('lojas', 'criar') || abrir.isPending} onClick={() => abrir.mutate()}>Abrir caixa</button>
    </div>
  );
}

/** Venda que entrou neste caixa por engano (ex.: é de outro dia): sai daqui sem mexer na venda nem no financeiro. */
function TirarDoCaixa({ vendaId, descricao, aoTirar }: { vendaId: string; descricao: string; aoTirar: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState('');
  const tirar = useMutation({ mutationFn: () => api(`/vendas/${vendaId}/tirar-do-caixa`, { corpo: { motivo } }), onSuccess: () => { setAberto(false); aoTirar(); } });
  if (!aberto) return <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => setAberto(true)}>tirar do caixa</button>;
  return (
    <span className="flex" style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
      <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder={`Por que tirar a ${descricao}?`} style={{ maxWidth: 220, padding: '2px 6px', fontSize: 12 }} />
      <button type="button" className="botao pequeno" disabled={motivo.trim().length < 3 || tirar.isPending} onClick={() => tirar.mutate()}>Tirar</button>
      <button type="button" className="botao claro pequeno" onClick={() => setAberto(false)}>Cancelar</button>
      {tirar.error && <Erro erro={tirar.error} />}
    </span>
  );
}

function AbrirCaixaRetroativo({ localId, nome, fechar, aoAbrir }: { localId: string; nome: string; fechar: () => void; aoAbrir: (c: any) => void }) {
  const qc = useQueryClient();
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10);
  const min = new Date(Date.now() - (3 + 24 * 90) * 3600_000).toISOString().slice(0, 10);
  const [data, setData] = useState(ontem);
  const [valor, setValor] = useState('');
  const abrir = useMutation({
    mutationFn: () => api<any>('/caixas/abrir', { corpo: { localId, valorAbertura: paraCentavos(valor || '0'), data } }),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['caixas-retroativos', localId] }); aoAbrir(c); },
  });
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="modal cartao coluna" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <h3>Abrir caixa de outro dia · {nome}</h3>
        <p className="muted" style={{ marginTop: 0 }}>Para lançar as vendas de um dia que já passou (ex.: o caixa não foi aberto no sistema). Não mexe no caixa de hoje.</p>
        <Campo rotulo="Dia do caixa"><input type="date" value={data} min={min} max={ontem} onChange={(e) => setData(e.target.value)} /></Campo>
        <Campo rotulo="Troco inicial daquele dia (R$)"><input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="0,00" /></Campo>
        {abrir.error && <Erro erro={abrir.error} />}
        <div className="flex" style={{ gap: 8 }}>
          <button className="botao" disabled={!data || data >= hoje || abrir.isPending} onClick={() => abrir.mutate()}>Abrir caixa de {data ? data.split('-').reverse().join('/') : '…'}</button>
          <button className="botao claro" onClick={fechar}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}

function CaixaDoDia({ caixa, aoFechar }: { caixa: any; aoFechar?: () => void }) {
  const qc = useQueryClient();
  const [mov, setMov] = useState({ tipo: 'sangria', valor: '', descricao: '' });
  const formas = Object.keys(caixa.porForma);
  const [contado, setContado] = useState<Record<string, string>>({});
  const [obs, setObs] = useState('');
  const atualizar = () => qc.invalidateQueries({ queryKey: ['caixa-atual'] });
  const movimentar = useMutation({ mutationFn: () => api(`/caixas/${caixa.id}/movimento`, { corpo: { tipo: mov.tipo, valor: paraCentavos(mov.valor || '0'), descricao: mov.descricao } }), onSuccess: () => { setMov({ ...mov, valor: '', descricao: '' }); atualizar(); } });
  const fechar = useMutation({ mutationFn: () => api<any>(`/caixas/${caixa.id}/fechar`, { corpo: { contado: Object.fromEntries(formas.map((f) => [f, paraCentavos(contado[f] ?? '0')])), observacao: obs || null } }), onSuccess: () => { atualizar(); aoFechar?.(); } });
  // Diferença só das formas já contadas (campo vazio ainda não conta como zero).
  const preenchidas = formas.filter((f) => (contado[f] ?? '') !== '');
  const dif = preenchidas.reduce((a, f) => a + paraCentavos(contado[f]) - caixa.porForma[f], 0);
  const faltam = formas.length - preenchidas.length;
  const diasAberto = Math.floor((Date.now() - new Date(caixa.abertoEm).getTime()) / 86_400_000);
  return (
    <div className="grade g2 caixa-dia" style={{ alignItems: 'start' }}>
      <div className="coluna">
        <div className="grade g2">
          {formas.map((f) => <Indicador key={f} rotulo={nomeForma(f)} valor={reais(caixa.porForma[f])} detalhe={f === 'dinheiro' ? 'na gaveta' : 'esperado'} tipo={f === 'dinheiro' ? 'destaque' : undefined} />)}
        </div>
        <div className="cartao form">
          <div className="secao" style={{ gridColumn: 'span 2' }}>Sangria ou reforço</div>
          <Campo rotulo="Tipo"><select value={mov.tipo} onChange={(e) => setMov({ ...mov, tipo: e.target.value })}><option value="sangria">Sangria (retirar)</option><option value="reforco">Reforço (colocar)</option></select></Campo>
          <Campo rotulo="Valor (R$)"><input inputMode="decimal" value={mov.valor} onChange={(e) => setMov({ ...mov, valor: e.target.value })} /></Campo>
          <Campo rotulo="Motivo" className="l2" ><input value={mov.descricao} onChange={(e) => setMov({ ...mov, descricao: e.target.value })} placeholder="Ex.: depósito no banco" /></Campo>
          <div style={{ gridColumn: 'span 2' }}>{movimentar.error && <Erro erro={movimentar.error} />}<button className="botao claro" disabled={!mov.valor || mov.descricao.length < 3 || movimentar.isPending} onClick={() => movimentar.mutate()}>Registrar</button></div>
        </div>
        <div className="cartao">
          <h3 style={{ marginBottom: 8 }}>Movimentos</h3>
          {caixa.movimentos.slice().reverse().map((m: any) => <div key={m.id} className="resumo-linha"><span>{caixa.dataRetroativa ? 'lançado ' : ''}{dataHora(m.criadoEm)} · {m.descricao ?? m.tipo} · {nomeForma(m.forma)}{m.vendaId && m.tipo === 'venda' && pode('vendas', 'editar') && <> · <TirarDoCaixa vendaId={m.vendaId} descricao={m.descricao ?? 'venda'} aoTirar={atualizar} /></>}</span><b style={{ color: m.valor < 0 ? 'var(--erro)' : undefined }}>{reais(m.valor)}</b></div>)}
        </div>
      </div>
      <div className="cartao coluna">
        <h3>Fechar o caixa</h3>
        <p className="muted">Conte o dinheiro da gaveta e confira os comprovantes de cada forma. Digite em cada campo o valor que você conferiu (o número cinza é só o esperado).</p>
        {diasAberto >= 1 && !caixa.dataRetroativa && <div className="aviso alerta" style={{ margin: 0 }}>Este caixa está aberto desde {dataHora(caixa.abertoEm)} ({diasAberto} dia{diasAberto > 1 ? 's' : ''}). O certo é fechar no fim de cada dia.</div>}
        {formas.map((f) => (
          <div key={f} className="flex entre">
            <span style={{ flex: 1 }}>{nomeForma(f)} <span className="muted">(esperado {reais(caixa.porForma[f])})</span></span>
            <input style={{ maxWidth: 130, textAlign: 'right' }} inputMode="decimal" placeholder={centavosParaTexto(caixa.porForma[f])} value={contado[f] ?? ''} onChange={(e) => setContado({ ...contado, [f]: e.target.value })} />
          </div>
        ))}
        {formas.length > 0 && <button type="button" className="botao claro pequeno" style={{ alignSelf: 'flex-start' }} onClick={() => setContado(Object.fromEntries(formas.map((f) => [f, centavosParaTexto(caixa.porForma[f])])))}>Conferi tudo: bate com o esperado</button>}
        <div className="resumo-linha total"><span>Diferença{faltam ? <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}> (faltam {faltam} forma{faltam > 1 ? 's' : ''})</span> : ''}</span><span style={{ color: dif ? 'var(--erro)' : 'var(--ok)' }}>{reais(dif)}</span></div>
        <Campo rotulo="Observação"><input value={obs} onChange={(e) => setObs(e.target.value)} /></Campo>
        {fechar.error && <Erro erro={fechar.error} />}
        <button className="botao" disabled={formas.some((f) => contado[f] === undefined || contado[f] === '') || fechar.isPending} onClick={() => fechar.mutate()}>Fechar caixa</button>
      </div>
    </div>
  );
}

function HistoricoCaixas({ localId }: { localId: string }) {
  const q = useQuery({ queryKey: ['caixas', localId], queryFn: () => api<any[]>(`/caixas?localId=${localId}`) });
  if (q.isLoading) return <Carregando />;
  return (
    <table className="tabela">
      <thead><tr><th>Abertura</th><th>Fechamento</th><th>Quem abriu</th><th className="num">Esperado</th><th className="num">Diferença</th><th>Situação</th></tr></thead>
      <tbody>
        {q.data!.map((c) => {
          const esp = c.esperado ? Object.values(c.esperado as Record<string, number>).reduce((a, b) => a + b, 0) : null;
          return <tr key={c.id}><td>{c.dataRetroativa ? <>Dia {c.dataRetroativa.split('-').reverse().join('/')} <span className="etiqueta alerta">retroativo</span></> : dataHora(c.abertoEm)}</td><td>{dataHora(c.fechadoEm)}</td><td>{c.abertoPor}</td><td className="num">{esp != null ? reais(esp) : '—'}</td><td className="num">{c.diferenca != null ? <span style={{ color: c.diferenca ? 'var(--erro)' : undefined }}>{reais(c.diferenca)}</span> : '—'}</td><td>{c.status === 'aberto' ? <span className="etiqueta ok">Aberto</span> : <span className="etiqueta neutra">Fechado</span>}</td></tr>;
        })}
      </tbody>
    </table>
  );
}

/** Nota fiscal da venda (NFC-e em destaque, NF-e como opção, e só uma nota por venda). */
export function BotaoNfce({ vendaId, revenda = false }: { vendaId: string; revenda?: boolean }) {
  return <NotaDaVenda vendaId={vendaId} revenda={revenda} />;
}
