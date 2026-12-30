import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { centavosParaTexto, dataHora, documento, paraCentavos, reais } from '../formato';
import { Abas, Campo, Carregando, Erro, Topo } from '../componentes/ui';
import { FORMAS, PontoDeVenda } from '../componentes/PontoDeVenda';
import { NotaDaVenda } from '../componentes/NotaDaVenda';
import { FotoPeca } from '../componentes/Peca';
import { BuscaPeca } from '../componentes/BuscaPeca';
import { PedidosLink } from './PedidosLink';
import { usarVisao } from '../visao';
import { BotaoExportar } from '../componentes/BotaoExportar';
import type { ColunaExport } from '../componentes/Exportar';


const TIPO: Record<string, string> = { balcao: 'Loja / evento', avulsa: 'Avulsa (matriz)', revenda: 'Revenda' };
const nomeForma = (f: string) => FORMAS.find((x) => x[0] === f)?.[1] ?? f;

const COLUNAS_VENDAS: ColunaExport<any>[] = [
  { titulo: 'Nº', tipo: 'numero', valor: (v) => v.numero },
  { titulo: 'Data', valor: (v) => (v.criadoEm ? new Date(v.criadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '') },
  { titulo: 'Tipo', valor: (v) => TIPO[v.tipo] ?? v.tipo },
  { titulo: 'Local', valor: (v) => v.local },
  { titulo: 'Cliente', valor: (v) => v.cliente },
  { titulo: 'Vendedor', valor: (v) => v.vendedor },
  { titulo: 'Freelancer', valor: (v) => v.freelancer ?? '' },
  { titulo: 'Lançada por', valor: (v) => v.cadastradoPor ?? '' },
  { titulo: 'Peças', tipo: 'numero', valor: (v) => v.pecas ?? 0 },
  { titulo: 'Pagamento', valor: (v) => (v.pagamentos ?? []).map((x: any) => `${x.forma}${x.parcelas > 1 ? ` ${x.parcelas}x` : ''}${x.maquininha ? ` (${x.maquininha})` : ''}`).join(' + ') },
  { titulo: 'Nota', valor: (v) => v.nota ?? 'sem nota' },
  { titulo: 'Subtotal', tipo: 'centavos', valor: (v) => v.subtotal },
  { titulo: 'Desconto', tipo: 'centavos', valor: (v) => v.desconto },
  { titulo: 'Total', tipo: 'centavos', valor: (v) => v.total },
];

const hojeISO = (d = new Date()) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
/** Atalhos de período: [rótulo, de, até]. */
function atalhosPeriodo(): [string, string, string][] {
  const hoje = new Date(Date.now() - 3 * 3600_000);
  const dia = (n: number) => { const d = new Date(hoje); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const semana = (hoje.getUTCDay() + 6) % 7; // segunda = 0
  const mes = hoje.toISOString().slice(0, 8) + '01';
  const fimMesPassado = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 0)).toISOString().slice(0, 10);
  const iniMesPassado = fimMesPassado.slice(0, 8) + '01';
  return [['Hoje', dia(0), dia(0)], ['Ontem', dia(-1), dia(-1)], ['Esta semana', dia(-semana), dia(0)], ['Últimos 7 dias', dia(-6), dia(0)], ['Este mês', mes, dia(0)], ['Mês passado', iniMesPassado, fimMesPassado]];
}
const NOTA_ROTULO: Record<string, [string, string]> = { autorizada: ['ok', 'Nota emitida'], pendente: ['alerta', 'Nota pendente'], processando: ['alerta', 'Nota processando'], erro: ['erro', 'Nota com erro'], cancelada: ['', 'Nota cancelada'], denegada: ['erro', 'Nota denegada'] };
const diaBR = (iso: string) => { const [, m, d] = iso.split('-'); return `${d}/${m}`; };
const variacao = (a: number, b: number | undefined) => (b === undefined || b === 0 ? null : Math.round(((a - b) / b) * 100));

export function Vendas() {
  const [aba, setAba] = useState<'concluidas' | 'canceladas' | 'link'>('concluidas');
  const navegar = useNavigate();
  const [params, setParams] = useSearchParams();
  const p = (k: string) => params.get(k) ?? '';
  const tipo = p('tipo'), de = p('de'), ate = p('ate'), localId = p('localId'), vendedorId = p('vendedorId'), freelancerId = p('freelancerId'), forma = p('forma'), maquininha = p('maquininha'), nota = p('nota'), busca = p('busca');
  const pagina = Number(p('pagina')) || 1;
  const mudar = (mud: Record<string, string>) => { const n = new URLSearchParams(params); for (const [k, v] of Object.entries(mud)) { if (v) n.set(k, v); else n.delete(k); } if (!('pagina' in mud)) n.delete('pagina'); setParams(n, { replace: true }); };
  const mudarParam = (k: string, v: string) => mudar({ [k]: v });
  const [buscaTexto, setBuscaTexto] = useState(busca);
  useEffect(() => { const t = setTimeout(() => { if (buscaTexto.trim() !== busca) mudar({ busca: buscaTexto.trim() }); }, 400); return () => clearTimeout(t); }, [buscaTexto]);
  const [verPainel, setVerPainel] = useState(() => { try { return localStorage.getItem('vendas.painel') !== '0'; } catch { return true; } });
  const [porDia, setPorDia] = useState(false);
  const visao = usarVisao();
  const filtros = useQuery({ queryKey: ['vendas', 'filtros'], queryFn: () => api<{ locais: { id: string; nome: string }[]; vendedores: { id: string; nome: string }[]; freelancers: { id: string; nome: string }[] }>('/vendas/filtros'), staleTime: 60_000 });
  const maquininhas = useQuery({ queryKey: ['vendas', 'maquininhas'], queryFn: () => api<string[]>('/vendas/maquininhas'), staleTime: 300_000 });
  const qs = (extra: Record<string, string> = {}) => new URLSearchParams({ aba, ...extra, ...(tipo && { tipo }), ...(de && { de }), ...(ate && { ate }), ...(localId && { localId }), ...(vendedorId && { vendedorId }), ...(freelancerId && { freelancerId }), ...(forma && { forma }), ...(maquininha && { maquininha }), ...(nota && { nota }), ...(busca && { busca }), ...(visao && { empresaId: visao }) });
  const chave = [aba, tipo, de, ate, localId, vendedorId, freelancerId, forma, maquininha, nota, busca, visao];
  const q = useQuery({ enabled: aba !== 'link', queryKey: ['vendas', 'lista', ...chave, pagina], queryFn: () => api<{ itens: any[]; total: number; quantidade: number; pagina: number; paginas: number }>(`/vendas?${qs({ pagina: String(pagina) })}`), placeholderData: (x) => x });
  const painel = useQuery({ enabled: aba === 'concluidas' && verPainel, queryKey: ['vendas', 'painel', ...chave], queryFn: () => api<Painel>(`/vendas/painel?${qs()}`), placeholderData: (x) => x });
  const atalhos = atalhosPeriodo();
  const atalhoAtivo = atalhos.find(([, d, a]) => d === de && a === ate)?.[0];
  const filtrando = !!(tipo || de || ate || localId || vendedorId || freelancerId || forma || maquininha || nota || busca);
  const quem = vendedorId ? `u:${vendedorId}` : freelancerId ? `f:${freelancerId}` : '';
  const grupos = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const v of q.data?.itens ?? []) { const d = hojeISO(new Date(v.criadoEm)); m.set(d, [...(m.get(d) ?? []), v]); }
    return [...m];
  }, [q.data]);
  const linha = (v: any) => (
    <tr key={v.id} className="clicavel" onClick={() => navegar(`/vendas/${v.id}`)}>
      <td><b>{v.numero}</b></td>
      <td>{dataHora(v.criadoEm)}</td>
      <td>{TIPO[v.tipo]}<div className="muted" style={{ fontSize: 12 }}>{v.local}</div></td>
      <td>{v.cliente ?? '—'}</td>
      <td style={{ fontSize: 13 }}>{v.pecas} peça{v.pecas === 1 ? '' : 's'}{v.primeiraPeca && <div className="muted" style={{ fontSize: 12, maxWidth: 220, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={v.primeiraPeca}>{v.primeiraPeca}{v.pecas > 1 ? '…' : ''}</div>}</td>
      <td style={{ fontSize: 13 }}>{(v.pagamentos ?? []).map((x: any, i: number) => <div key={i}>{nomeForma(x.forma)}{x.parcelas > 1 ? ` ${x.parcelas}x` : ''}{x.maquininha ? <span className="muted"> · {x.maquininha}</span> : ''}{v.pagamentos.length > 1 && <span className="muted"> · {reais(x.valor)}</span>}</div>)}</td>
      <td onClick={(e) => e.stopPropagation()}><TrocarVendedor venda={v} /></td>
      <td>{v.nota ? <span className={`etiqueta ${NOTA_ROTULO[v.nota]?.[0] ?? ''}`}>{NOTA_ROTULO[v.nota]?.[1] ?? v.nota}</span> : <span className="muted" style={{ fontSize: 12 }}>Sem nota</span>}</td>
      <td className="num">{v.desconto ? reais(v.desconto) : '—'}</td>
      <td className="num"><b>{reais(v.total)}</b></td>
    </tr>
  );
  const cabecalho = <thead><tr><th>Nº</th><th>Data</th><th>Tipo / local</th><th>Cliente</th><th>Peças</th><th>Pagamento</th><th>Vendedor(a)</th><th>Nota</th><th className="num">Desconto</th><th className="num">Total</th></tr></thead>;
  return (
    <>
      <Topo eb="Vendas" titulo="Vendas" sub={q.data && `${q.data.quantidade} venda${q.data.quantidade === 1 ? '' : 's'}${filtrando ? ' no filtro' : ''} · ${reais(q.data.total)}`} acoes={<>{pode('lojas', 'ver') && <Link className="botao claro" to="/lojas" title="Venda da loja com caixa: abrir, sangria, reforço e fechamento">Frente de caixa (loja)</Link>}{pode('vendas', 'criar') && <><Link className="botao claro" to="/vendas/nova?tipo=revenda">Venda de revenda</Link><Link className="botao" to="/vendas/nova?tipo=avulsa">Venda avulsa</Link></>}</>} />
      <Abas ativa={aba} mudar={setAba} abas={[['concluidas', 'Concluídas'], ['canceladas', 'Canceladas'], ['link', 'Pedidos pelo link']]} />
      {aba === 'link' ? <PedidosLink /> : <>
      <div className="cartao" style={{ padding: '12px 14px', marginBottom: 12 }}>
        <input type="search" value={buscaTexto} onChange={(e) => setBuscaTexto(e.target.value)} placeholder="Buscar por nº da venda, cliente, CPF, peça (nome, referência ou código), vendedor(a) ou valor (ex.: 39,90)" style={{ width: '100%', fontSize: 15 }} />
        <div className="flex" style={{ gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          {atalhos.map(([r, d, a]) => <button key={r} className={`botao pequeno ${atalhoAtivo === r ? '' : 'claro'}`} onClick={() => mudar(atalhoAtivo === r ? { de: '', ate: '' } : { de: d, ate: a })}>{r}</button>)}
          <span className="muted" style={{ fontSize: 13, alignSelf: 'center' }}>ou de</span>
          <input type="date" value={de} onChange={(e) => mudarParam('de', e.target.value)} style={{ maxWidth: 160 }} />
          <span className="muted" style={{ fontSize: 13, alignSelf: 'center' }}>até</span>
          <input type="date" value={ate} onChange={(e) => mudarParam('ate', e.target.value)} style={{ maxWidth: 160 }} />
        </div>
        <div className="busca" style={{ marginTop: 10, marginBottom: 0 }}>
          <select value={tipo} onChange={(e) => mudarParam('tipo', e.target.value)}><option value="">Todos os tipos</option>{Object.entries(TIPO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <select value={localId} onChange={(e) => mudarParam('localId', e.target.value)} aria-label="Loja ou evento" style={{ maxWidth: 220 }}>
            <option value="">Todas as lojas e eventos</option>
            {(filtros.data?.locais ?? []).map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            {localId && !filtros.data?.locais.some((l) => l.id === localId) && <option value={localId}>Local escolhido</option>}
          </select>
          <select value={vendedorId} onChange={(e) => mudarParam('vendedorId', e.target.value)} aria-label="Vendedor" style={{ maxWidth: 200 }}>
            <option value="">Todos os vendedores</option>
            {(filtros.data?.vendedores ?? []).map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
          </select>
          {!!filtros.data?.freelancers.length && (
            <select value={freelancerId} onChange={(e) => mudarParam('freelancerId', e.target.value)} aria-label="Freelancer" style={{ maxWidth: 200 }}>
              <option value="">Todas as freelancers</option>
              {filtros.data.freelancers.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
            </select>
          )}
          <select value={forma} onChange={(e) => mudarParam('forma', e.target.value)} aria-label="Forma de pagamento" style={{ maxWidth: 200 }}>
            <option value="">Todas as formas de pagamento</option>
            {FORMAS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
          </select>
          {!!maquininhas.data?.length && (
            <select value={maquininha} onChange={(e) => mudarParam('maquininha', e.target.value)} aria-label="Maquininha" style={{ maxWidth: 180 }}>
              <option value="">Todas as maquininhas</option>
              {maquininhas.data.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          )}
          <select value={nota} onChange={(e) => mudarParam('nota', e.target.value)} aria-label="Nota fiscal" style={{ maxWidth: 170 }}>
            <option value="">Com e sem nota</option>
            <option value="com">Com nota emitida</option>
            <option value="sem">Sem nota</option>
          </select>
          {filtrando && <button className="botao claro pequeno" onClick={() => { setBuscaTexto(''); setParams(new URLSearchParams(), { replace: true }); }}>Limpar filtros</button>}
          <BotaoExportar nome={`vendas-${aba}`} titulo={aba === 'canceladas' ? 'Vendas canceladas' : 'Vendas'} colunas={COLUNAS_VENDAS} obter={async () => (await api<{ itens: any[] }>(`/vendas?${qs({ todos: '1' })}`)).itens} tituloTxt={(v) => `Venda nº ${v.numero}`} rodape={(ls) => `${ls.length} venda(s) · ${reais(ls.reduce((a, v) => a + v.total, 0))}`} />
        </div>
      </div>

      {aba === 'concluidas' && (
        <div style={{ marginBottom: 14 }}>
          <div className="flex" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Painel {atalhoAtivo ? `· ${atalhoAtivo.toLowerCase()}` : de || ate ? `· ${de ? diaBR(de) : '…'} a ${ate ? diaBR(ate) : 'hoje'}` : '· todo o período'}</h3>
            <div className="flex" style={{ gap: 6 }}>
              {verPainel && painel.data && <Fechamento painel={painel.data} titulo={[atalhoAtivo ?? (de || ate ? `${de ? diaBR(de) : ''} a ${ate ? diaBR(ate) : ''}` : 'todo o período'), localId ? filtros.data?.locais.find((l) => l.id === localId)?.nome : ''].filter(Boolean).join(' · ')} />}
              <button className="botao claro pequeno" onClick={() => { setVerPainel(!verPainel); try { localStorage.setItem('vendas.painel', verPainel ? '0' : '1'); } catch { /* sem armazenamento */ } }}>{verPainel ? 'Esconder painel' : 'Mostrar painel'}</button>
            </div>
          </div>
          {verPainel && (painel.isLoading ? <Carregando /> : painel.error ? <Erro erro={painel.error} /> : painel.data && (
            <PainelVendas d={painel.data} filtro={{ localId, quem, forma, maquininha }} mudar={mudar} />
          ))}
        </div>
      )}

      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : q.data!.itens.length === 0 ? <div className="cartao vazio">Nenhuma venda{filtrando ? ' com esses filtros' : ''}.</div> : (
        <>
          <div className="flex" style={{ justifyContent: 'space-between', alignItems: 'center', margin: '4px 0 8px' }}>
            <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={porDia} onChange={(e) => setPorDia(e.target.checked)} /> Agrupar por dia (com subtotal)</label>
            {q.data!.paginas > 1 && <Paginas pagina={pagina} paginas={q.data!.paginas} ir={(n) => mudar({ pagina: n > 1 ? String(n) : '' })} />}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="tabela">
              {cabecalho}
              {porDia ? grupos.map(([d, vs]) => (
                <tbody key={d}>
                  <tr style={{ background: 'var(--fundo-suave, #f1ebe2)' }}><td colSpan={8}><b>{new Date(`${d}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })}</b> <span className="muted">· {vs.length} venda(s)</span></td><td className="num muted">{reais(vs.reduce((a, v) => a + v.desconto, 0))}</td><td className="num"><b>{reais(vs.reduce((a, v) => a + v.total, 0))}</b></td></tr>
                  {vs.map(linha)}
                </tbody>
              )) : <tbody>{q.data!.itens.map(linha)}</tbody>}
            </table>
          </div>
          {q.data!.paginas > 1 && <div className="flex" style={{ justifyContent: 'flex-end', marginTop: 8 }}><Paginas pagina={pagina} paginas={q.data!.paginas} ir={(n) => mudar({ pagina: n > 1 ? String(n) : '' })} /></div>}
        </>
      )}
      </>}
    </>
  );
}

type Painel = {
  atual: { quantidade: number; total: number; desconto: number; pecas: number; ticket: number };
  anterior: { quantidade: number; total: number; desconto: number; pecas: number; ticket: number } | null;
  semNota: number;
  porDia: { dia: string; quantidade: number; total: number }[];
  porLocal: { id: string; nome: string; quantidade: number; total: number }[];
  porVendedor: { id: string; nome: string; freelancer: boolean; quantidade: number; total: number }[];
  porForma: { forma: string; maquininha: string | null; quantidade: number; total: number }[];
  topPecas: { id: string; descricao: string; referencia: string | null; codigo: string; foto: string | null; quantidade: number; total: number }[];
};

function Paginas({ pagina, paginas, ir }: { pagina: number; paginas: number; ir: (n: number) => void }) {
  return (
    <div className="flex" style={{ gap: 6, alignItems: 'center' }}>
      <button className="botao claro pequeno" disabled={pagina <= 1} onClick={() => ir(pagina - 1)}>‹ Anterior</button>
      <span className="muted" style={{ fontSize: 13 }}>Página {pagina} de {paginas}</span>
      <button className="botao claro pequeno" disabled={pagina >= paginas} onClick={() => ir(pagina + 1)}>Próxima ›</button>
    </div>
  );
}

function Indicador({ rotulo, valor, atual, antes, destaque, detalhe }: { rotulo: string; valor: string; atual: number; antes?: number; destaque?: boolean; detalhe?: string }) {
  const v = variacao(atual, antes);
  return (
    <div className={`cartao indicador${destaque ? ' destaque' : ''}`}>
      <div className="rotulo">{rotulo}</div>
      <div className="valor" style={{ fontSize: 24 }}>{valor}</div>
      <div className="detalhe">{v === null ? detalhe ?? '\u00a0' : <span style={{ color: destaque ? undefined : v >= 0 ? 'var(--ok)' : 'var(--erro)' }}>{v >= 0 ? '▲' : '▼'} {Math.abs(v)}% vs. período anterior</span>}</div>
    </div>
  );
}

/** Lista com barra proporcional; clicar filtra a lista de vendas. */
function Ranking({ titulo, itens, ativo, clicar }: { titulo: string; itens: { id: string; nome: string; sub?: string; total: number }[]; ativo?: string; clicar?: (id: string) => void }) {
  const max = Math.max(1, ...itens.map((i) => i.total));
  const [todos, setTodos] = useState(false);
  const vis = todos ? itens : itens.slice(0, 6);
  return (
    <div className="cartao" style={{ padding: '14px 16px' }}>
      <h4 style={{ margin: '0 0 10px' }}>{titulo}</h4>
      {!itens.length && <p className="muted" style={{ margin: 0 }}>Nada no período.</p>}
      {vis.map((i) => (
        <div key={i.id} onClick={clicar ? () => clicar(i.id) : undefined} title={clicar ? (ativo === i.id ? 'Tirar o filtro' : 'Filtrar a lista') : undefined} style={{ cursor: clicar ? 'pointer' : undefined, padding: '4px 6px', borderRadius: 6, marginBottom: 4, background: ativo === i.id ? 'rgba(176,129,63,.15)' : undefined }}>
          <div className="flex" style={{ justifyContent: 'space-between', fontSize: 13, gap: 8 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.nome}{i.sub && <span className="muted"> · {i.sub}</span>}</span>
            <b style={{ whiteSpace: 'nowrap' }}>{reais(i.total)}</b>
          </div>
          <div style={{ height: 6, background: 'var(--linha)', borderRadius: 3, marginTop: 3 }}><div style={{ height: 6, width: `${(i.total / max) * 100}%`, background: 'var(--dourado, #B0813F)', borderRadius: 3 }} /></div>
        </div>
      ))}
      {itens.length > 6 && <button className="link" style={{ fontSize: 12 }} onClick={() => setTodos(!todos)}>{todos ? 'Ver menos' : `Ver todos (${itens.length})`}</button>}
    </div>
  );
}

function PainelVendas({ d, filtro, mudar }: { d: Painel; filtro: { localId: string; quem: string; forma: string; maquininha: string }; mudar: (m: Record<string, string>) => void }) {
  const a = d.atual, b = d.anterior ?? undefined;
  const maxDia = Math.max(1, ...d.porDia.map((x) => x.total));
  const formas = new Map<string, { total: number; quantidade: number; maquininhas: { nome: string; total: number }[] }>();
  for (const f of d.porForma) {
    const x = formas.get(f.forma) ?? { total: 0, quantidade: 0, maquininhas: [] };
    x.total += f.total; x.quantidade += f.quantidade;
    if (f.maquininha) x.maquininhas.push({ nome: f.maquininha, total: f.total });
    formas.set(f.forma, x);
  }
  return (
    <div className="coluna" style={{ gap: 12 }}>
      <div className="grade" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        <Indicador rotulo="Total vendido" valor={reais(a.total)} atual={a.total} antes={b?.total} destaque />
        <Indicador rotulo="Vendas" valor={String(a.quantidade)} atual={a.quantidade} antes={b?.quantidade} />
        <Indicador rotulo="Ticket médio" valor={reais(a.ticket)} atual={a.ticket} antes={b?.ticket} />
        <Indicador rotulo="Peças vendidas" valor={String(a.pecas)} atual={a.pecas} antes={b?.pecas} detalhe={a.quantidade ? `${(a.pecas / a.quantidade).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} por venda` : undefined} />
        <Indicador rotulo="Descontos" valor={reais(a.desconto)} atual={a.desconto} antes={b?.desconto} detalhe={a.total ? `${((a.desconto / (a.total + a.desconto)) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% do bruto` : undefined} />
        <div className={`cartao indicador${d.semNota ? ' atencao' : ''}`} style={{ cursor: 'pointer' }} onClick={() => mudar({ nota: 'sem' })} title="Ver as vendas sem nota">
          <div className="rotulo">Sem nota fiscal</div><div className="valor" style={{ fontSize: 24 }}>{d.semNota}</div><div className="detalhe">clique para ver</div>
        </div>
      </div>
      {d.porDia.length > 1 && (
        <div className="cartao" style={{ padding: '14px 16px' }}>
          <h4 style={{ margin: '0 0 10px' }}>Vendas por dia</h4>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 140, overflowX: 'auto' }}>
            {d.porDia.map((x) => (
              <div key={x.dia} onClick={() => mudar({ de: x.dia, ate: x.dia })} title={`${diaBR(x.dia)}: ${reais(x.total)} em ${x.quantidade} venda(s). Clique para ver o dia.`} style={{ flex: '1 0 14px', maxWidth: 46, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', cursor: 'pointer' }}>
                <div style={{ width: '100%', height: `${Math.max(2, (x.total / maxDia) * 110)}px`, background: 'var(--dourado, #B0813F)', borderRadius: '4px 4px 0 0' }} />
                <div className="muted" style={{ fontSize: 10, marginTop: 3, whiteSpace: 'nowrap' }}>{diaBR(x.dia)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="grade" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <Ranking titulo="Por loja ou evento" itens={d.porLocal.map((x) => ({ id: x.id, nome: x.nome, sub: `${x.quantidade}`, total: x.total }))} ativo={filtro.localId} clicar={(id) => mudar({ localId: filtro.localId === id ? '' : id })} />
        <Ranking titulo="Por vendedor(a)" itens={d.porVendedor.map((x) => ({ id: x.id, nome: x.nome, sub: `${x.quantidade}${x.freelancer ? ' · freelancer' : ''}`, total: x.total }))} ativo={filtro.quem} clicar={(id) => { if (!id) return; const tira = filtro.quem === id; mudar(id.startsWith('u:') ? { vendedorId: tira ? '' : id.slice(2), freelancerId: '' } : { freelancerId: tira ? '' : id.slice(2), vendedorId: '' }); }} />
        <Ranking titulo="Por forma de pagamento" itens={[...formas].sort((x, y) => y[1].total - x[1].total).map(([k, x]) => ({ id: k, nome: nomeForma(k), sub: x.maquininhas.length ? x.maquininhas.map((m) => `${m.nome} ${reais(m.total)}`).join(' · ') : `${x.quantidade}`, total: x.total }))} ativo={filtro.forma} clicar={(id) => mudar({ forma: filtro.forma === id ? '' : id })} />
      </div>
      {!!d.topPecas.length && (
        <div className="cartao" style={{ padding: '14px 16px' }}>
          <h4 style={{ margin: '0 0 10px' }}>Peças mais vendidas</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10 }}>
            {d.topPecas.map((x, i) => (
              <div key={x.id} style={{ border: '1px solid var(--linha)', borderRadius: 10, overflow: 'hidden', cursor: 'pointer' }} title="Ver as vendas desta peça" onClick={() => mudar({ busca: x.codigo })}>
                <div style={{ aspectRatio: '1', background: '#f1ebe2', position: 'relative' }}>
                  {x.foto ? <img src={x.foto} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <div className="muted" style={{ display: 'grid', placeItems: 'center', height: '100%', fontSize: 12 }}>sem foto</div>}
                  <span className="etiqueta" style={{ position: 'absolute', top: 6, left: 6, background: '#fff' }}>{i + 1}º</span>
                </div>
                <div style={{ padding: 8, fontSize: 12, lineHeight: 1.3 }}>
                  <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={x.descricao}>{x.descricao}</div>
                  <div><b>{x.quantidade} un.</b> · {reais(x.total)}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Fechamento: resumo do que está filtrado (local e período), pronto para copiar e mandar no WhatsApp. */
function Fechamento({ painel: d, titulo }: { painel: Painel; titulo: string }) {
  const [aberto, setAberto] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const formas = new Map<string, number>();
  for (const f of d.porForma) { const k = `${nomeForma(f.forma)}${f.maquininha ? ` (${f.maquininha})` : ''}`; formas.set(k, (formas.get(k) ?? 0) + f.total); }
  const texto = [
    `*Fechamento de vendas · ${titulo}*`,
    `Total: ${reais(d.atual.total)} em ${d.atual.quantidade} venda(s) · ${d.atual.pecas} peça(s)`,
    `Ticket médio: ${reais(d.atual.ticket)}${d.atual.desconto ? ` · Descontos: ${reais(d.atual.desconto)}` : ''}`,
    '',
    '*Por forma de pagamento*',
    ...[...formas].sort((a, b) => b[1] - a[1]).map(([k, v]) => `• ${k}: ${reais(v)}`),
    '',
    '*Por vendedor(a)*',
    ...d.porVendedor.map((v) => `• ${v.nome}: ${reais(v.total)} (${v.quantidade})`),
    ...(d.porLocal.length > 1 ? ['', '*Por loja ou evento*', ...d.porLocal.map((l) => `• ${l.nome}: ${reais(l.total)} (${l.quantidade})`)] : []),
    ...(d.semNota ? ['', `Vendas sem nota fiscal: ${d.semNota}`] : []),
  ].join('\n');
  const copiar = async () => { try { await navigator.clipboard.writeText(texto); setCopiado(true); setTimeout(() => setCopiado(false), 2500); } catch { /* o texto fica visível para copiar à mão */ } };
  return (
    <>
      <button className="botao claro pequeno" onClick={() => setAberto(true)}>Fechamento</button>
      {aberto && (
        <div className="modal-fundo" onClick={() => setAberto(false)}>
          <div className="modal cartao" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <h3>Fechamento</h3>
            <p className="muted" style={{ marginTop: 0 }}>Resumo do que está filtrado agora. Para o caixa de um dia, escolha a loja ou o evento e o dia (ex.: "Hoje").</p>
            <textarea readOnly value={texto} rows={14} style={{ width: '100%', fontFamily: 'inherit', fontSize: 13 }} onFocus={(e) => e.target.select()} />
            <div className="flex" style={{ gap: 8, marginTop: 10, justifyContent: 'flex-end' }}>
              <button className="botao" onClick={copiar}>{copiado ? 'Copiado ✓' : 'Copiar para o WhatsApp'}</button>
              <button className="botao claro" onClick={() => setAberto(false)}>Fechar</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Vendedor(a) da venda, trocável na lista (equipe ou freelancer; dá para cadastrar uma nova ali mesmo). */
function TrocarVendedor({ venda: v }: { venda: any }) {
  const qc = useQueryClient();
  const podeEditar = pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar');
  const lista = useQuery({ queryKey: ['vendas', 'vendedores'], queryFn: () => api<{ equipe: { id: string; nome: string }[]; freelancers: { id: string; nome: string }[] }>('/vendas/vendedores'), staleTime: 60_000, enabled: podeEditar });
  const trocar = useMutation({
    mutationFn: (corpo: { vendedorId?: string; freelancerId?: string }) => api(`/vendas/${v.id}/vendedor`, { metodo: 'PATCH', corpo }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vendas'] }),
  });
  const criar = useMutation({
    mutationFn: (nome: string) => api<{ id: string }>('/vendas/vendedores', { corpo: { nome } }),
    onSuccess: (f) => { qc.invalidateQueries({ queryKey: ['vendas', 'vendedores'] }); trocar.mutate({ freelancerId: f.id }); },
  });
  const [novo, setNovo] = useState<string | null>(null);
  if (!podeEditar) return <>{v.vendedor ?? '—'}{v.freelancer && <div className="muted" style={{ fontSize: 12 }}>freelancer</div>}</>;
  const atual = v.freelancerId ? `f:${v.freelancerId}` : v.vendedorId ? `u:${v.vendedorId}` : '';
  if (novo !== null) {
    return (
      <span className="flex" style={{ gap: 4 }}>
        <input autoFocus style={{ maxWidth: 140 }} placeholder="Nome" value={novo} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && novo.trim().length >= 2) { criar.mutate(novo.trim()); setNovo(null); } if (e.key === 'Escape') setNovo(null); }} />
        <button className="botao pequeno" disabled={novo.trim().length < 2} onClick={() => { criar.mutate(novo.trim()); setNovo(null); }}>OK</button>
      </span>
    );
  }
  return (
    <select style={{ maxWidth: 190 }} value={atual} disabled={trocar.isPending || criar.isPending} title={trocar.error ? (trocar.error as Error).message : 'Trocar quem fez a venda'} onChange={(e) => { const x = e.target.value; if (x === 'novo') setNovo(''); else if (x.startsWith('u:')) trocar.mutate({ vendedorId: x.slice(2) }); else if (x.startsWith('f:')) trocar.mutate({ freelancerId: x.slice(2) }); }}>
      {!atual && <option value="">—</option>}
      {atual && !lista.data && <option value={atual}>{v.vendedor ?? '—'}</option>}
      {!!lista.data?.equipe.length && <optgroup label="Equipe">{lista.data.equipe.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.nome}</option>)}</optgroup>}
      {!!lista.data?.freelancers.length && <optgroup label="Freelancers">{lista.data.freelancers.map((f) => <option key={f.id} value={`f:${f.id}`}>{f.nome}</option>)}</optgroup>}
      {(pode('vendas', 'criar') || pode('lojas', 'criar')) && <option value="novo">+ Cadastrar vendedor(a)…</option>}
    </select>
  );
}

export function NovaVenda() {
  const [params] = useSearchParams();
  const tipo = (params.get('tipo') === 'revenda' ? 'revenda' : 'avulsa') as 'avulsa' | 'revenda';
  const navegar = useNavigate();
  // Só os locais em que este usuário vende (configurado em Configurações › Usuários).
  const locais = useQuery({ queryKey: ['locais', 'venda'], queryFn: () => api<any[]>('/vendas/locais') });
  const [localId, setLocalId] = useState('');
  // Padrão: o depósito da matriz (não o de avarias/garantia).
  const id = localId || (locais.data?.find((l) => l.tipo === 'deposito' && !/avaria|garantia/i.test(l.nome)) ?? locais.data?.find((l) => !/avaria|garantia/i.test(l.nome)) ?? locais.data?.[0])?.id || '';
  return (
    <>
      <Topo eb="Vendas" titulo={tipo === 'revenda' ? 'Venda de revenda' : 'Venda avulsa'} sub={tipo === 'revenda' ? 'Compra da representante no modelo revenda, pelo preço de atacado, sem pedido mínimo.' : 'Venda direta da matriz para uma cliente.'} acoes={(locais.data?.length ?? 0) > 1 ? <select value={id} onChange={(e) => setLocalId(e.target.value)}>{locais.data?.map((l) => <option key={l.id} value={l.id}>Sai de: {l.nome}</option>)}</select> : locais.data?.[0] ? <span className="etiqueta neutra">Sai de: {locais.data[0].nome}</span> : null} />
      {pode('lojas', 'ver') && <div className="aviso" style={{ marginBottom: 12 }}>Esta venda não passa pelo caixa da loja. Para vender no balcão com caixa (abrir o caixa com o troco, sangria, reforço e fechamento do dia), use a <Link className="link" to="/lojas">Frente de caixa</Link>.</div>}
      {locais.data && !locais.data.length && <div className="aviso alerta">Você não tem nenhum local de venda liberado. Peça para liberar em Configurações › Usuários.</div>}
      {id && <PontoDeVenda localId={id} tipo={tipo} aoConcluir={(v) => navegar(`/vendas/${v.id}`)} />}
    </>
  );
}

export function DetalheVenda() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['venda', id], queryFn: () => api<any>(`/vendas/${id}`) });
  const [dev, setDev] = useState<Record<string, number>>({});
  const [destino, setDestino] = useState<'credito' | 'dinheiro'>('credito');
  const [devolvendo, setDevolvendo] = useState(false);
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['venda', id] }); qc.invalidateQueries({ queryKey: ['vendas'] }); };
  const cancelar = useMutation({ mutationFn: (motivo: string) => api(`/vendas/${id}/cancelar`, { corpo: { motivo } }), onSuccess: atualizar });
  const devolver = useMutation({ mutationFn: () => api<any>(`/vendas/${id}/devolver`, { corpo: { destino, itens: Object.entries(dev).filter(([, q]) => q > 0).map(([produtoId, quantidade]) => ({ produtoId, quantidade })) } }), onSuccess: () => { setDev({}); atualizar(); } });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const v = q.data;
  const ativa = v.status === 'concluida';
  return (
    <>
      <Topo
        eb={`Vendas · ${TIPO[v.tipo]}`}
        titulo={`Venda nº ${v.numero}`}
        sub={<>{dataHora(v.criadoEm)} · {v.local}{v.vendedor ? ` · vendedor(a) ${v.vendedor}` : ''}{v.cadastradoPor && v.cadastradoPor !== v.vendedor ? ` · lançada por ${v.cadastradoPor}` : ''}{v.cliente ? ` · ${v.cliente}` : ''}{v.clienteDocumento ? ` (${documento(v.clienteDocumento)})` : ''} &nbsp; {ativa ? <span className="etiqueta ok">Concluída</span> : <span className="etiqueta neutra">Cancelada · {v.motivoCancelamento}</span>}</>}
        acoes={<>
          <Link className="botao" to={v.tipo === 'balcao' ? '/lojas' : `/vendas/nova?tipo=${v.tipo}`}>+ Nova venda</Link>
          <a className="botao claro" href={`/imprimir/venda/${id}`} target="_blank" rel="noreferrer">Recibo</a>
        </>}
      />
      {devolver.isSuccess && <div className="aviso ok" style={{ marginBottom: 12 }}>Devolução registrada: {reais((devolver.data as any).valor)} {(devolver.data as any).destino === 'credito' ? 'em crédito para a cliente' : 'devolvidos em dinheiro'}.</div>}
      {(cancelar.error || devolver.error) && <div style={{ marginBottom: 12 }}><Erro erro={cancelar.error ?? devolver.error} /></div>}
      <div className="pdv">
        <div className="coluna">
          {/* No celular: um cartão por peça. */}
          <div className="cartao leitor-cartoes venda-itens">
            {v.itens.map((i: any) => (
              <div key={i.id} className="leitor-cartao">
                <FotoPeca src={i.foto} alt={i.descricao} tamanho={52} />
                <div className="leitor-info">
                  <b>{i.descricao}</b>
                  <span className="muted">Ref. {i.referencia || '—'} · {i.codigoBarras}</span>
                  <span>{i.quantidade} × {reais(i.preco)}{i.desconto ? ` − ${reais(i.desconto)}` : ''}{i.devolvida ? <span className="muted"> · {i.devolvida} devolvida(s)</span> : null}</span>
                </div>
                <div className="leitor-acoes">
                  <b>{reais(i.total)}</b>
                  {ativa && devolvendo && i.quantidade > i.devolvida && (
                    <label className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>Devolver
                      <input type="number" min={0} max={i.quantidade - i.devolvida} value={dev[i.produtoId] ?? 0} onChange={(e) => setDev({ ...dev, [i.produtoId]: Math.max(0, Math.min(i.quantidade - i.devolvida, Number(e.target.value) || 0)) })} style={{ width: 54, fontSize: 16 }} />
                    </label>
                  )}
                </div>
              </div>
            ))}
          </div>
          <table className="tabela leitor-tabela">
            <thead><tr><th></th><th>Ref.</th><th>Descrição</th><th className="num">Qtd.</th><th className="num">Preço</th><th className="num">Desconto</th><th className="num">Total</th><th className="num">Devolvida</th>{ativa && devolvendo && <th className="num">Devolver</th>}</tr></thead>
            <tbody>
              {v.itens.map((i: any) => (
                <tr key={i.id}>
                  <td><FotoPeca src={i.foto} alt={i.descricao} /></td>
                  <td>{i.referencia}<div className="muted" style={{ fontSize: 12 }}>{i.codigoBarras}</div></td><td>{i.descricao}</td><td className="num">{i.quantidade}</td><td className="num">{reais(i.preco)}</td><td className="num">{i.desconto ? reais(i.desconto) : '—'}</td><td className="num">{reais(i.total)}</td><td className="num">{i.devolvida || '—'}</td>
                  {ativa && devolvendo && <td className="num"><input type="number" min={0} max={i.quantidade - i.devolvida} value={dev[i.produtoId] ?? 0} onChange={(e) => setDev({ ...dev, [i.produtoId]: Math.max(0, Math.min(i.quantidade - i.devolvida, Number(e.target.value) || 0)) })} disabled={i.quantidade === i.devolvida} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
          {ativa && !devolvendo && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && !v.itens.some((i: any) => i.devolvida > 0) && <EditarPecas venda={v} />}
        </div>
        <div className="coluna">
          {pode('fiscal', 'ver') && (
            <div className="cartao coluna" style={{ gap: 8 }}>
              <h3 style={{ margin: 0 }}>Nota fiscal</h3>
              <NotaDaVenda vendaId={id!} revenda={v.tipo === 'revenda'} podeEmitir={ativa} />
            </div>
          )}
          <div className="cartao">
            <div className="resumo-linha"><span>Subtotal</span><span>{reais(v.subtotal)}</span></div>
            {v.desconto > 0 && <div className="resumo-linha"><span>Desconto</span><span className="menos">− {reais(v.desconto)}</span></div>}
            {v.frete > 0 && <div className="resumo-linha"><span>Frete</span><span>{reais(v.frete)}</span></div>}
            {v.acrescimo > 0 && <div className="resumo-linha"><span>Acréscimo</span><span>{reais(v.acrescimo)}</span></div>}
            <div className="resumo-linha total"><span>Total</span><span>{reais(v.total)}</span></div>
            {v.pagamentos.map((p: any) => <PagamentoDaVenda key={p.id} p={p} venda={v} />)}
            {v.troco > 0 && <div className="resumo-linha"><span className="muted">Troco</span><span>{reais(v.troco)}</span></div>}
          </div>
          {ativa && v.tipo === 'balcao' && !v.caixaId && pode('vendas', 'editar') && <ColocarNoCaixa vendaId={id!} />}
          {ativa && <EnviarParaCliente vendaId={id!} />}
          {ativa && !devolvendo && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && v.itens.some((i: any) => i.quantidade > i.devolvida) && <button className="botao claro" onClick={() => setDevolvendo(true)}>Devolver ou trocar peças</button>}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && <TrocarData vendaId={id!} dataAtual={v.criadoEm} />}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && !v.itens.some((i: any) => i.devolvida > 0) && <TrocarLocal vendaId={id!} localAtual={v.localId} nomeAtual={v.local} />}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && Object.values(dev).some((x) => x > 0) && (
            <div className="cartao coluna">
              <h3>Devolução ou troca</h3>
              <Campo rotulo="Como devolver o valor"><select value={destino} onChange={(e) => setDestino(e.target.value as 'credito')}><option value="credito">Crédito para a cliente usar depois</option><option value="dinheiro">Dinheiro, pelo caixa aberto</option></select></Campo>
              <button className="botao" onClick={() => devolver.mutate()} disabled={devolver.isPending}>Registrar devolução</button>
            </div>
          )}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'excluir') && <button className="botao perigo" onClick={() => { const m = window.prompt('Motivo do cancelamento:'); if (m && m.trim().length >= 3) cancelar.mutate(m.trim()); }}>Cancelar venda</button>}
        </div>
      </div>
    </>
  );
}

/** Manda para a cliente, por WhatsApp e/ou e-mail, o resumo da compra e o link da nota fiscal (quando já emitida). */
/** Venda de balcão fora de caixa (ex.: lançada com outra data): entra no caixa aberto do dia dela. */
function ColocarNoCaixa({ vendaId }: { vendaId: string }) {
  const qc = useQueryClient();
  const [motivo, setMotivo] = useState('');
  const colocar = useMutation({ mutationFn: () => api(`/vendas/${vendaId}/colocar-no-caixa`, { corpo: { motivo } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['venda', vendaId] }); qc.invalidateQueries({ queryKey: ['caixa-atual'] }); } });
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <h3 style={{ margin: 0 }}>Fora do caixa</h3>
      <p className="muted" style={{ margin: 0 }}>Esta venda de balcão não entrou em nenhum caixa, então não aparece no fechamento. Coloque-a no caixa aberto do dia dela.</p>
      <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (ex.: lançada com a data de ontem)" />
      {colocar.error && <Erro erro={colocar.error} />}
      {colocar.isSuccess ? <span className="etiqueta ok" style={{ alignSelf: 'flex-start' }}>Colocada no caixa ✓</span> : <button className="botao" style={{ alignSelf: 'flex-start' }} disabled={motivo.trim().length < 3 || colocar.isPending} onClick={() => colocar.mutate()}>Colocar no caixa</button>}
    </div>
  );
}

function EnviarParaCliente({ vendaId }: { vendaId: string }) {
  const previa = useQuery({ queryKey: ['venda-envio', vendaId], queryFn: () => api<{ texto: string; email: string | null; telefone: string | null; temNota: boolean }>(`/vendas/${vendaId}/envio`) });
  const [tel, setTel] = useState<string | null>(null);
  const [mail, setMail] = useState<string | null>(null);
  const [ver, setVer] = useState(false);
  const enviar = useMutation({ mutationFn: (c: { telefone?: string; email?: string }) => api<{ email?: string; whatsapp?: string }>(`/vendas/${vendaId}/enviar`, { corpo: c }) });
  const p = previa.data;
  const telefone = tel ?? p?.telefone ?? '';
  const email = mail ?? p?.email ?? '';
  return (
    <div className="cartao coluna">
      <h3 style={{ margin: 0 }}>Enviar para a cliente</h3>
      <p className="muted" style={{ margin: 0 }}>Vai o resumo da compra{p?.temNota ? ' e o link da nota fiscal' : '. Emita a nota antes, se quiser mandar o link dela junto'}.</p>
      {previa.error && <Erro erro={previa.error} />}
      <Campo rotulo="WhatsApp">
        <div className="flex" style={{ gap: 8 }}>
          <input inputMode="tel" placeholder="(27) 99999-9999" value={telefone} onChange={(e) => setTel(e.target.value)} style={{ flex: 1, minWidth: 0, fontSize: 16 }} />
          <button className="botao" disabled={!telefone.trim() || enviar.isPending} onClick={() => enviar.mutate({ telefone })}>Enviar</button>
        </div>
      </Campo>
      <Campo rotulo="E-mail">
        <div className="flex" style={{ gap: 8 }}>
          <input type="email" inputMode="email" placeholder="cliente@email.com" value={email} onChange={(e) => setMail(e.target.value)} style={{ flex: 1, minWidth: 0, fontSize: 16 }} />
          <button className="botao claro" disabled={!email.trim() || enviar.isPending} onClick={() => enviar.mutate({ email })}>Enviar</button>
        </div>
      </Campo>
      {enviar.error && <Erro erro={enviar.error} />}
      {enviar.data && (
        <div className={`aviso ${Object.values(enviar.data).every((x) => x === 'enviado') ? 'ok' : 'alerta'}`}>
          {enviar.data.whatsapp && <div>WhatsApp: {enviar.data.whatsapp}</div>}
          {enviar.data.email && <div>E-mail: {enviar.data.email}</div>}
        </div>
      )}
      {p && <button className="botao claro pequeno" style={{ alignSelf: 'flex-start' }} onClick={() => setVer(!ver)}>{ver ? 'Esconder a mensagem' : 'Ver a mensagem'}</button>}
      {ver && p && <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, background: 'var(--creme-2)', padding: 10, borderRadius: 8, margin: 0 }}>{p.texto}</pre>}
    </div>
  );
}

/** Venda lançada no estoque errado: passa para o local certo (as peças voltam ao antigo e saem do novo). */
/** Corrige a data de uma venda já lançada (a venda passa a contar no dia certo; recebimentos acompanham). */
function TrocarData({ vendaId, dataAtual }: { vendaId: string; dataAtual: string }) {
  const qc = useQueryClient();
  const atual = new Date(new Date(dataAtual).getTime() - 3 * 3600_000).toISOString().slice(0, 10);
  const hojeBR = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const [aberto, setAberto] = useState(false);
  const [data, setData] = useState(atual);
  const [motivo, setMotivo] = useState('Lançada em outro dia');
  const trocar = useMutation({
    mutationFn: () => api(`/vendas/${vendaId}/data`, { metodo: 'PATCH', corpo: { data, motivo } }),
    onSuccess: () => { setAberto(false); qc.invalidateQueries({ queryKey: ['venda', vendaId] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  if (!aberto) return <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setAberto(true)}>Data errada? Corrigir a data da venda</button>;
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <h3 style={{ margin: 0 }}>Corrigir a data da venda</h3>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>A venda passa a contar no dia escolhido nos relatórios e no resultado do evento. Pix e dinheiro ficam recebidos nesse dia; cartão e boleto têm o prazo contado a partir dele. O caixa não muda.</p>
      <Campo rotulo="Data certa"><input type="date" value={data} max={hojeBR} onChange={(e) => setData(e.target.value)} style={{ fontSize: 16 }} /></Campo>
      <Campo rotulo="Motivo"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} style={{ fontSize: 16 }} /></Campo>
      {trocar.error && <Erro erro={trocar.error} />}
      <div className="flex"><button className="botao" disabled={!data || data === atual || motivo.trim().length < 3 || trocar.isPending} onClick={() => trocar.mutate()}>{trocar.isPending ? 'Corrigindo…' : 'Corrigir a data'}</button><button className="botao claro" onClick={() => setAberto(false)}>Cancelar</button></div>
    </div>
  );
}

function TrocarLocal({ vendaId, localAtual, nomeAtual }: { vendaId: string; localAtual: string; nomeAtual: string }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [localId, setLocalId] = useState('');
  const [motivo, setMotivo] = useState('Lançada no estoque errado');
  const locais = useQuery({ queryKey: ['locais', 'venda'], queryFn: () => api<any[]>('/vendas/locais'), enabled: aberto });
  const trocar = useMutation({
    mutationFn: (semEstoque?: boolean) => api<{ local: string }>(`/vendas/${vendaId}/trocar-local`, { corpo: { localId, motivo, semEstoque: semEstoque === true || undefined } }),
    onSuccess: () => { setAberto(false); setLocalId(''); qc.invalidateQueries({ queryKey: ['venda', vendaId] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  if (!aberto) return <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setAberto(true)}>Saiu do estoque errado? Trocar o local</button>;
  const opcoes = (locais.data ?? []).filter((l) => l.id !== localAtual);
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <h3 style={{ margin: 0 }}>Trocar o local da venda</h3>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Hoje sai de <b>{nomeAtual}</b>. As peças voltam para lá e saem do local escolhido; caixa, financeiro e a empresa da nota passam junto. Se já tem nota emitida, cancele a nota antes.</p>
      <Campo rotulo="Passar para">
        <select value={localId} onChange={(e) => setLocalId(e.target.value)} style={{ fontSize: 16 }}>
          <option value="">Escolha</option>
          <option value="" disabled>{nomeAtual} (a venda já está aqui)</option>
          {opcoes.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
        </select>
      </Campo>
      <Campo rotulo="Motivo"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} style={{ fontSize: 16 }} /></Campo>
      {trocar.error && <Erro erro={trocar.error} />}
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="botao" disabled={!localId || motivo.trim().length < 5 || trocar.isPending} onClick={() => trocar.mutate(false)}>{trocar.isPending ? 'Trocando…' : 'Trocar o local'}</button>
        {/não tem estoque/.test((trocar.error as Error | null)?.message ?? '') && <button className="botao perigo" disabled={trocar.isPending} onClick={() => trocar.mutate(true)}>Trocar mesmo sem estoque (fica negativo)</button>}
        <button className="botao claro" disabled={trocar.isPending} onClick={() => setAberto(false)}>Voltar</button>
      </div>
    </div>
  );
}

const BANDEIRAS_CARTAO = ['Visa', 'Mastercard', 'Elo', 'Hipercard', 'American Express', 'Outra'];

/** Linha de pagamento da venda, com a correção de maquininha, bandeira e conta (para a conciliação bater). */
function PagamentoDaVenda({ p, venda }: { p: any; venda: any }) {
  const qc = useQueryClient();
  const [editando, setEditando] = useState(false);
  const cartao = p.forma === 'debito' || p.forma === 'credito';
  const corrigivel = (cartao || p.forma === 'pix') && venda.status !== 'cancelada' && pode(venda.tipo === 'revenda' ? 'revenda' : 'vendas', 'editar');
  const regras = useQuery({ queryKey: ['regras-venda'], queryFn: () => api<{ maquininhas: string[] }>('/configuracoes/regras-venda'), enabled: editando });
  const contas = useQuery({ queryKey: ['vendas', 'contas-pix', venda.localId], queryFn: () => api<{ id: string; nome: string }[]>(`/vendas/contas-pix?localId=${venda.localId}`), enabled: editando && p.forma === 'pix' && !!venda.localId });
  const [maq, setMaq] = useState<string>(p.maquininha ?? '');
  const [band, setBand] = useState<string>(p.bandeira ?? '');
  const [conta, setConta] = useState<string>(p.contaId ?? '');
  const [avisos, setAvisos] = useState<string[]>([]);
  const salvar = useMutation({
    mutationFn: () => api<{ avisos?: string[] }>(`/vendas/${venda.id}/pagamentos/${p.id}`, { metodo: 'PATCH', corpo: { maquininha: maq || null, ...(cartao ? { bandeira: band || null } : {}), ...(p.forma === 'pix' ? { contaId: conta || null } : {}) } }),
    onSuccess: (r) => { setAvisos(r?.avisos ?? []); setEditando(false); qc.invalidateQueries({ queryKey: ['venda', venda.id] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  const maquininhas = [...new Set([...(regras.data?.maquininhas ?? []), ...(p.maquininha ? [p.maquininha] : [])])];
  return (
    <div className="coluna" style={{ gap: 4 }}>
      <div className="resumo-linha">
        <span className="muted">{nomeForma(p.forma)}{p.parcelas > 1 ? ` ${p.parcelas}x` : ''}{p.maquininha ? ` · ${p.maquininha}` : ''}{p.bandeira ? ` · ${p.bandeira}` : ''}{corrigivel && !editando && <> · <button className="link" style={{ fontSize: 12 }} onClick={() => setEditando(true)}>corrigir</button></>}</span>
        <span>{reais(p.valor)}</span>
      </div>
      {avisos.length > 0 && <div className="aviso alerta" style={{ fontSize: 13 }}>{avisos.join(' ')}</div>}
      {editando && (
        <div className="coluna" style={{ gap: 6, padding: 8, border: '1px solid var(--linha)', borderRadius: 8 }}>
          <select value={maq} onChange={(e) => setMaq(e.target.value)}><option value="">{p.forma === 'pix' ? 'Pix direto na conta' : 'Maquininha'}</option>{maquininhas.map((m) => <option key={m} value={m}>{p.forma === 'pix' ? `QR Code ${m}` : m}</option>)}</select>
          {cartao && <select value={band} onChange={(e) => setBand(e.target.value)}><option value="">Bandeira</option>{BANDEIRAS_CARTAO.map((b) => <option key={b}>{b}</option>)}</select>}
          {p.forma === 'pix' && !maq && <select value={conta} onChange={(e) => setConta(e.target.value)}><option value="">Conta do Pix (padrão)</option>{contas.data?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>}
          {salvar.error && <Erro erro={salvar.error} />}
          <div className="flex" style={{ gap: 6 }}><button className="botao pequeno" disabled={salvar.isPending} onClick={() => salvar.mutate()}>Salvar</button><button className="botao claro pequeno" onClick={() => setEditando(false)}>Cancelar</button></div>
        </div>
      )}
    </div>
  );
}

interface LinhaEd { codigoBarras: string; descricao: string; referencia: string | null; preco: number; quantidade: number; desconto: number; nova?: boolean; saldo?: number }

/** Edita as peças de uma venda já lançada (sem nota emitida): muda quantidade, tira e inclui peças. */
function EditarPecas({ venda }: { venda: any }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const inicial = (): LinhaEd[] => venda.itens.map((i: any) => ({ codigoBarras: i.codigoBarras, descricao: i.descricao, referencia: i.referencia, preco: i.preco, quantidade: i.quantidade, desconto: i.desconto ?? 0 }));
  const [linhas, setLinhas] = useState<LinhaEd[]>(inicial);
  const [codigo, setCodigo] = useState('');
  const [erroCod, setErroCod] = useState('');
  const [semEstoque, setSemEstoque] = useState(false);
  const [pagamentoId, setPagamentoId] = useState('');
  const [motivo, setMotivo] = useState('');
  const descontoGeral0 = Math.max(0, venda.desconto - venda.itens.reduce((t: number, i: any) => t + (i.desconto ?? 0), 0));
  const [descTexto, setDescTexto] = useState(centavosParaTexto(descontoGeral0));
  const [acrTexto, setAcrTexto] = useState(centavosParaTexto(venda.acrescimo ?? 0));
  const descontoGeral = Math.max(0, paraCentavos(descTexto || '0') || 0);
  const acrescimo = Math.max(0, paraCentavos(acrTexto || '0') || 0);
  const subtotal = linhas.reduce((t, l) => t + l.preco * l.quantidade, 0);
  const total = subtotal - linhas.reduce((t, l) => t + (l.quantidade ? l.desconto : 0), 0) - descontoGeral + (venda.frete ?? 0) + acrescimo;
  const diferenca = total - venda.total;
  // Pagamento: o que foi lançado é estornado e as formas abaixo são lançadas de novo (no caixa e no financeiro).
  type Pag = { forma: string; valorTexto: string; parcelas: number; maquininha: string };
  const pagsIniciais = (): Pag[] => venda.pagamentos.map((p: any) => ({ forma: p.forma, valorTexto: centavosParaTexto(p.valor), parcelas: p.parcelas ?? 1, maquininha: p.maquininha ?? '' }));
  const [pags, setPags] = useState<Pag[]>(pagsIniciais);
  const valorPag = (x: Pag) => Math.max(0, paraCentavos(x.valorTexto || '0') || 0);
  const somaPags = pags.reduce((t, x) => t + valorPag(x), 0);
  const faltaPagar = total - somaPags;
  const mudouPagamento = JSON.stringify(pags.map((x) => [x.forma, valorPag(x), x.parcelas, x.maquininha])) !== JSON.stringify(venda.pagamentos.map((p: any) => [p.forma, p.valor, p.parcelas ?? 1, p.maquininha ?? '']));
  const refazerPagamento = diferenca !== 0 || mudouPagamento;
  const regrasVenda = useQuery({ queryKey: ['regras-venda'], queryFn: () => api<any>('/configuracoes/regras-venda'), enabled: aberto });
  const maquininhas: string[] = regrasVenda.data?.maquininhas?.length ? regrasVenda.data.maquininhas : ['PagBank', 'Stone', 'InfinitePay'];
  const setPag = (i: number, n: Partial<Pag>) => setPags(pags.map((x, k) => (k === i ? { ...x, ...n } : x)));
  const incluir = async (cod?: string) => {
    const c = (cod ?? codigo).trim();
    if (!c) return;
    setErroCod('');
    const ja = linhas.find((l) => l.codigoBarras === c);
    if (ja) { setLinhas(linhas.map((l) => (l === ja ? { ...l, quantidade: l.quantidade + 1 } : l))); setCodigo(''); return; }
    try {
      const p = await api<any>(`/produtos/codigo/${encodeURIComponent(c)}?localId=${venda.localId}`);
      const preco = venda.tipo === 'revenda' ? p.precoAtacado ?? p.preco : p.preco;
      setLinhas([...linhas, { codigoBarras: p.codigoBarras, descricao: p.descricao, referencia: p.referencia, preco, quantidade: 1, desconto: 0, nova: true, saldo: p.saldo }]);
      setCodigo('');
    } catch (e: any) { setErroCod(e?.message ?? 'Peça não encontrada.'); }
  };
  const salvar = useMutation({
    mutationFn: () => api<{ total: number; diferenca: number }>(`/vendas/${venda.id}/itens`, { metodo: 'PATCH', corpo: { itens: linhas.filter((l) => l.quantidade > 0).map((l) => ({ codigoBarras: l.codigoBarras, quantidade: l.quantidade, desconto: l.desconto })), motivo: motivo.trim(), ...(semEstoque ? { semEstoque: true } : {}), descontoGeral, acrescimo, ...(refazerPagamento ? { pagamentos: pags.filter((x) => valorPag(x) > 0).map((x) => ({ forma: x.forma, valor: valorPag(x), parcelas: x.forma === 'credito' || x.forma === 'boleto' ? x.parcelas : 1, maquininha: (x.forma === 'debito' || x.forma === 'credito' || x.forma === 'pix') && x.maquininha ? x.maquininha : null })) } : {}) } }),
    onSuccess: () => { setAberto(false); qc.invalidateQueries({ queryKey: ['venda', venda.id] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  if (!aberto) return (
    <div style={{ marginTop: 8 }}>
      {salvar.isSuccess && <div className="aviso ok" style={{ marginBottom: 8 }}>Peças da venda atualizadas.</div>}
      <button className="botao claro" onClick={() => { setLinhas(inicial()); setMotivo(''); setPagamentoId(''); setPags(pagsIniciais()); setDescTexto(centavosParaTexto(descontoGeral0)); setAcrTexto(centavosParaTexto(venda.acrescimo ?? 0)); salvar.reset(); setAberto(true); }}>Editar peças, valor ou pagamento</button>
    </div>
  );
  return (
    <div className="cartao coluna" style={{ marginTop: 10, gap: 10 }}>
      <b>Editar peças da venda</b>
      <span className="muted" style={{ fontSize: 13 }}>Mude a quantidade (0 tira a peça) ou bipe uma peça para incluir. O estoque acompanha a diferença. Só dá para editar enquanto a venda não tem nota fiscal.</span>
      <div style={{ overflowX: 'auto' }}>
        <table className="tabela">
          <thead><tr><th>Ref.</th><th>Descrição</th><th className="num">Preço</th><th className="num">Qtd.</th><th className="num">Total</th><th /></tr></thead>
          <tbody>
            {linhas.map((l, k) => (
              <tr key={l.codigoBarras} style={l.quantidade === 0 ? { opacity: 0.45, textDecoration: 'line-through' } : undefined}>
                <td>{l.referencia || '—'}<div className="muted" style={{ fontSize: 12 }}>{l.codigoBarras}</div></td>
                <td>{l.descricao}{l.nova && <span className="etiqueta alerta" style={{ marginLeft: 6 }}>nova</span>}{l.nova && l.saldo != null && l.saldo <= 0 && <div className="menos" style={{ fontSize: 12 }}>Sem estoque neste local</div>}</td>
                <td className="num">{reais(l.preco)}</td>
                <td className="num"><input type="number" min={0} value={l.quantidade} onChange={(e) => setLinhas(linhas.map((x, i) => (i === k ? { ...x, quantidade: Math.max(0, Number(e.target.value) || 0) } : x)))} style={{ width: 64 }} /></td>
                <td className="num">{reais(l.preco * l.quantidade - (l.quantidade ? l.desconto : 0))}</td>
                <td>{l.quantidade > 0 ? <button className="botao claro pequeno" onClick={() => setLinhas(linhas.map((x, i) => (i === k ? { ...x, quantidade: 0 } : x)))}>Tirar</button> : <button className="botao claro pequeno" onClick={() => setLinhas(linhas.map((x, i) => (i === k ? { ...x, quantidade: 1 } : x)))}>Voltar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <BuscaPeca aoCodigo={(c) => void incluir(c)} aoEscolher={(p) => void incluir(p.codigoBarras)} localId={venda.localId} mostrarSemSaldo placeholder="Bipe a peça ou digite o nome para incluir (ex.: anel ouro)" />
      {erroCod && <div className="menos" style={{ fontSize: 13 }}>{erroCod}</div>}
      {linhas.some((l) => l.nova && l.quantidade > 0 && l.saldo != null && l.saldo < l.quantidade) && (
        <label className="check" style={{ margin: 0 }}>
          <input type="checkbox" checked={semEstoque} onChange={(e) => setSemEstoque(e.target.checked)} /> Incluir mesmo sem estoque neste local (o saldo fica negativo e é acertado no inventário)
        </label>
      )}
      <div className="grade" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
        <Campo rotulo="Desconto (R$)" ajuda="Desconto no total da venda"><input value={descTexto} onChange={(e) => setDescTexto(e.target.value)} inputMode="decimal" placeholder="0,00" /></Campo>
        <Campo rotulo="Acréscimo (R$)" ajuda="Ex.: a peça é 39,90 e ela pagou 40,00"><input value={acrTexto} onChange={(e) => setAcrTexto(e.target.value)} inputMode="decimal" placeholder="0,00" /></Campo>
      </div>
      <div className="resumo-linha"><span>Total antes</span><span>{reais(venda.total)}</span></div>
      <div className="resumo-linha"><b>Total novo</b><b>{reais(total)}</b></div>
      <div className="cartao coluna" style={{ gap: 8, padding: '10px 12px' }}>
        <b>Pagamento</b>
        <span className="muted" style={{ fontSize: 12 }}>{refazerPagamento ? 'Ao salvar, o pagamento lançado é estornado (caixa e financeiro) e estas formas são lançadas de novo.' : 'Sem mudança no valor: o pagamento fica como está. Mude aqui se ela pagou de outro jeito.'}</span>
        {pags.map((x, i) => (
          <div key={i} className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <select value={x.forma} onChange={(e) => setPag(i, { forma: e.target.value })} style={{ maxWidth: 170 }}>{FORMAS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
            <input value={x.valorTexto} onChange={(e) => setPag(i, { valorTexto: e.target.value })} inputMode="decimal" placeholder="0,00" style={{ maxWidth: 110 }} />
            {(x.forma === 'credito' || x.forma === 'boleto') && <select value={x.parcelas} onChange={(e) => setPag(i, { parcelas: Number(e.target.value) })} style={{ maxWidth: 90 }}>{Array.from({ length: 12 }, (_, k) => <option key={k + 1} value={k + 1}>{k + 1}x</option>)}</select>}
            {(x.forma === 'debito' || x.forma === 'credito' || x.forma === 'pix') && <select value={x.maquininha} onChange={(e) => setPag(i, { maquininha: e.target.value })} style={{ maxWidth: 160 }}><option value="">{x.forma === 'pix' ? 'Pix direto na conta' : 'Maquininha'}</option>{maquininhas.map((m) => <option key={m} value={m}>{m}</option>)}</select>}
            {pags.length > 1 && <button className="botao claro pequeno" onClick={() => setPags(pags.filter((_, k) => k !== i))}>Tirar</button>}
          </div>
        ))}
        <div className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {pags.length < 6 && <button className="botao claro pequeno" onClick={() => setPags([...pags, { forma: 'pix', valorTexto: faltaPagar > 0 ? centavosParaTexto(faltaPagar) : '', parcelas: 1, maquininha: '' }])}>+ Outra forma</button>}
          {faltaPagar !== 0 && pags.length > 0 && <button className="botao claro pequeno" onClick={() => setPag(pags.length - 1, { valorTexto: centavosParaTexto(Math.max(0, valorPag(pags[pags.length - 1]) + faltaPagar)) })}>Ajustar a última forma para fechar {reais(total)}</button>}
          <span className={faltaPagar === 0 ? 'muted' : 'menos'} style={{ fontSize: 13 }}>{faltaPagar === 0 ? `Pagamentos: ${reais(somaPags)} ✓` : faltaPagar > 0 ? `Falta lançar ${reais(faltaPagar)}` : `Passou ${reais(-faltaPagar)} do total`}</span>
        </div>
      </div>
      <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (ex.: faltou lançar um brinco)" />
      {salvar.error && <Erro erro={salvar.error} />}
      <div className="flex" style={{ gap: 6 }}>
        <button className="botao" disabled={salvar.isPending || motivo.trim().length < 3 || (refazerPagamento && faltaPagar !== 0) || !linhas.some((l) => l.quantidade > 0)} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Salvar alterações'}</button>
        <button className="botao claro" onClick={() => setAberto(false)}>Cancelar</button>
      </div>
    </div>
  );
}
