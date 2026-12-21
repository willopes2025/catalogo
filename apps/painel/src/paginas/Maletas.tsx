import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { data, dataHora, reais } from '../formato';
import { Abas, Carregando, ETAPAS_MALETA, Erro, StatusMaleta, Topo, EtapaMaleta } from '../componentes/ui';
import { AutorizacoesDaMaleta } from './DetalheMaleta';
import { BotaoExportar } from '../componentes/BotaoExportar';
import type { ColunaExport } from '../componentes/Exportar';
import { SeloPagamento, usarSituacoesPagamento } from '../componentes/SeloPagamento';
import { casa, LinhaFiltro, useFiltroColunas } from '../componentes/Peca';

type Aba = 'abertas' | 'vencendo' | 'atrasadas' | 'acertadas' | 'canceladas' | 'pedidos';

const hojeBr = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const somar = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** De-até de cada período rápido. */
function periodoDe(p: string, de: string, ate: string): [string, string] | null {
  const h = hojeBr();
  const [a, m] = h.split('-').map(Number);
  const ini = (ano: number, mes: number) => new Date(Date.UTC(ano, mes - 1, 1)).toISOString().slice(0, 10);
  const fim = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
  switch (p) {
    case 'hoje': return [h, h];
    case 'ontem': return [somar(h, -1), somar(h, -1)];
    case '7': return [somar(h, -6), h];
    case '30': return [somar(h, -29), h];
    case 'mes': return [ini(a, m), fim(a, m)];
    case 'mesPassado': return m === 1 ? [ini(a - 1, 12), fim(a - 1, 12)] : [ini(a, m - 1), fim(a, m - 1)];
    case 'ano': return [`${a}-01-01`, `${a}-12-31`];
    case 'personalizado': return de || ate ? [de, ate] : null;
    default: return null;
  }
}

const NOME_ETAPA = Object.fromEntries(ETAPAS_MALETA) as Record<string, string>;
const SIT_MALETA: Record<string, string> = { aberta: 'Aberto', acertada: 'Baixado', cancelada: 'Cancelado' };
const docFmt = (d?: string | null) => { const x = String(d ?? '').replace(/\D/g, ''); return x.length === 11 ? x.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : x.length === 14 ? x.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : d ?? ''; };
const telFmt = (t?: string | null) => { const x = String(t ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''); return x.length === 11 ? x.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3') : x.length === 10 ? x.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3') : t ?? ''; };
/** Colunas da exportação da lista de pedidos (todas as abas). */
const COLUNAS_PEDIDOS: ColunaExport<any>[] = [
  { titulo: 'Nº', tipo: 'numero', valor: (m) => m.numero },
  { titulo: 'Representante', valor: (m) => m.representante },
  { titulo: 'CPF', valor: (m) => docFmt(m.documento) },
  { titulo: 'Telefone', valor: (m) => telFmt(m.telefone) },
  { titulo: 'Cidade', valor: (m) => m.cidade },
  { titulo: 'UF', valor: (m) => m.uf },
  { titulo: 'Peças na maleta', tipo: 'numero', valor: (m) => (m.status === 'aberta' ? m.pecas : null) },
  { titulo: 'Valor em peças', tipo: 'centavos', valor: (m) => (m.status === 'aberta' ? m.valor : m.valorEnviado) },
  { titulo: 'Valor enviado', tipo: 'centavos', valor: (m) => m.valorEnviado },
  { titulo: 'Vendido', tipo: 'centavos', valor: (m) => m.valorVendido },
  { titulo: 'Retirada', tipo: 'data', valor: (m) => m.dataRetirada },
  { titulo: 'Acerto até', tipo: 'data', valor: (m) => m.dataLimite },
  { titulo: 'Baixado em', tipo: 'data', valor: (m) => (m.acertadaEm ? String(m.acertadaEm).slice(0, 10) : '') },
  { titulo: 'Entrega', valor: (m) => (m.entrega === 'envio' ? 'Envio' : 'Retirada') },
  { titulo: 'Onde está', valor: (m) => (m.status === 'aberta' ? NOME_ETAPA[m.etapa] ?? m.etapa : '') },
  { titulo: 'Pré-baixa', valor: (m) => (m.prebaixaPagaEm ? 'Boleto pago' : m.prebaixaBoleto ? 'Boleto enviado' : m.prebaixa ? 'Informada' : '') },
  { titulo: 'Situação', valor: (m) => (m.status === 'aberta' && m.diasAtraso > 0 ? `Atrasado (${m.diasAtraso} dia(s))` : SIT_MALETA[m.status] ?? m.status) },
];
const COLUNAS_PEDIDOS_PDF = COLUNAS_PEDIDOS.filter((c) => !['CPF', 'UF', 'Valor enviado', 'Pré-baixa', 'Onde está'].includes(c.titulo));

const sem = (t: unknown) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function Maletas() {
  const [params, setParams] = useSearchParams();
  const aba = (params.get('aba') as Aba) ?? 'abertas';
  const [busca, setBusca] = useState('');
  const [buscaAtiva, setBuscaAtiva] = useState('');
  const [periodo, setPeriodo] = useState('');
  const [campoData, setCampoData] = useState('retirada');
  const [de, setDe] = useState('');
  const [ate, setAte] = useState('');
  const [col, setCol] = useState<Record<string, string>>({});
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  const navegar = useNavigate();
  const faixa = periodoDe(periodo, de, ate);
  const qs = new URLSearchParams({ aba, ...(buscaAtiva && { busca: buscaAtiva }), ...(faixa && { campoData, ...(faixa[0] && { de: faixa[0] }), ...(faixa[1] && { ate: faixa[1] }) }) });
  const q = useQuery({ queryKey: ['maletas', aba, buscaAtiva, faixa?.[0], faixa?.[1], campoData], queryFn: () => api<any[]>(`/maletas?${qs}`), enabled: aba !== 'pedidos' });
  // Busca no cabeçalho: filtra a lista por coluna, sem acento.
  // Ordem das linhas: clique no título da coluna. Padrão: baixados pela data da baixa (mais recente primeiro).
  const [ordem, setOrdem] = useState<{ campo: string; desc: boolean } | null>(null);
  const ordemAtual = ordem ?? (aba === 'acertadas' ? { campo: 'baixa', desc: true } : null);
  const valorOrdem: Record<string, (m: any) => string | number> = {
    numero: (m) => m.numero, representante: (m) => sem(m.representante ?? ''), cidade: (m) => sem(m.cidade ?? ''),
    pecas: (m) => (m.status === 'aberta' ? m.pecas ?? 0 : 0), valor: (m) => (m.status === 'aberta' ? m.valor : m.valorEnviado) ?? 0, vendido: (m) => m.valorVendido ?? 0,
    retirada: (m) => m.dataRetirada ?? '', acerto: (m) => m.dataLimite ?? '', baixa: (m) => (m.acertadaEm ? String(m.acertadaEm) : ''),
  };
  const ordenar = (campo: string) => setOrdem((o) => { const at = o ?? ordemAtual; return at?.campo === campo ? { campo, desc: !at.desc } : { campo, desc: campo === 'baixa' || campo === 'vendido' || campo === 'valor' }; });
  const Th = ({ campo, children, num }: { campo: string; children: React.ReactNode; num?: boolean }) => (
    <th className={`${num ? 'num ' : ''}ordenavel`} onClick={() => ordenar(campo)} title="Clique para ordenar" style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>
      {children}{ordemAtual?.campo === campo ? (ordemAtual.desc ? ' ▼' : ' ▲') : ''}
    </th>
  );
  const pagLote = usarSituacoesPagamento(col.pagamento ? (q.data ?? []).map((m) => m.representanteId) : []);
  const situacaoPag = (id: string) => pagLote.data?.[id]?.situacao ?? 'em_dia';
  const passa = (m: any, c: Record<string, string> = col) => {
    const tem = (k: string, v: unknown) => !c[k]?.trim() || sem(v).includes(sem(c[k].trim()));
    // Colunas de número aceitam ">10", "<500" ou faixa "100-300"; datas, parte de dd/mm/aaaa.
    const num = (k: string, v: number) => !c[k]?.trim() || casa(String(v), c[k]);
    const dia = (k: string, v: string | null | undefined) => !c[k]?.trim() || (v ? data(String(v).slice(0, 10)) : '').includes(c[k].trim());
    return (tem('numero', m.numero) || (!!m.numeroJueri && tem('numero', m.numeroJueri))) && tem('representante', m.representante) && tem('cidade', m.cidade)
      && num('pecas', m.status === 'aberta' ? m.pecas ?? 0 : 0) && num('valor', ((m.status === 'aberta' ? m.valor : m.valorEnviado) ?? 0) / 100) && num('vendido', (m.valorVendido ?? 0) / 100)
      && dia('retirada', m.dataRetirada) && dia('acerto', m.dataLimite) && dia('baixa', m.acertadaEm) && (!c.pagamento || c.pagamento === situacaoPag(m.representanteId))
      && (!c.entrega || m.entrega === c.entrega) && (!c.etapa || m.etapa === c.etapa) && (!c.prebaixa || (c.prebaixa === 'pago' ? !!m.prebaixaPagaEm : (c.prebaixa === 'sim') === !!m.prebaixa))
      && (!c.situacao || (c.situacao === 'atrasado' ? m.diasAtraso > 0 : c.situacao === 'em_dia' ? m.status === 'aberta' && !m.diasAtraso : true));
  };
  const ordenarLista = (lista: any[]) => {
    if (!ordemAtual) return lista;
    const f = valorOrdem[ordemAtual.campo];
    return [...lista].sort((a, b) => { const x = f(a), y = f(b); const r = x < y ? -1 : x > y ? 1 : 0; return ordemAtual.desc ? -r : r; });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const linhasFiltradas = useMemo(() => (q.data ?? []).filter((m) => passa(m)), [q.data, col, pagLote.data]);
  // Quantos pedidos abertos em cada etapa (com os outros filtros aplicados, menos o da etapa).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const semFiltroEtapa = useMemo(() => (q.data ?? []).filter((m) => m.status === 'aberta' && passa(m, { ...col, etapa: '' })), [q.data, col, pagLote.data]);
  const porEtapa = useMemo(() => { const r: Record<string, number> = {}; for (const m of semFiltroEtapa) { const e = m.etapa || 'criada'; r[e] = (r[e] ?? 0) + 1; } return r; }, [semFiltroEtapa]);
  const [visaoQuadro, setVisaoQuadro] = useState(() => { try { return localStorage.getItem('pedidos.quadro') === '1'; } catch { return false; } });
  const trocarVisao = (v: boolean) => { setVisaoQuadro(v); try { localStorage.setItem('pedidos.quadro', v ? '1' : '0'); } catch { /* sem armazenamento */ } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const linhas = useMemo(() => ordenarLista(linhasFiltradas), [linhasFiltradas, ordemAtual?.campo, ordemAtual?.desc]);
  // Exportar: busca a aba inteira (sem o limite da tela) e aplica os mesmos filtros e a mesma ordem.
  const nomeAba: Record<string, string> = { abertas: 'abertos', atrasadas: 'atrasados', vencendo: 'acerto em 7 dias', acertadas: 'baixados', canceladas: 'cancelados' };
  const obterTodos = async () => ordenarLista((await api<any[]>(`/maletas?${qs}&todos=1`)).filter((m) => passa(m)));
  const total = linhas.reduce((a, m) => a + (m.status === 'aberta' ? m.valor : m.valorEnviado), 0);
  const baixados = aba === 'acertadas';
  const totalVendido = linhas.reduce((a, m) => a + (m.valorVendido ?? 0), 0);
  const filtrando = Object.values(col).some((v) => v?.trim());
  const campoTxt = campoData === 'acerto' ? 'acerto até' : campoData === 'baixa' ? 'baixa' : 'retirada';
  return (
    <>
      <Topo eb="Pedidos" titulo="Consignado" sub={q.data && `${linhas.length} pedido${linhas.length === 1 ? '' : 's'}${filtrando ? ` (de ${q.data.length})` : ''} · ${reais(total)} em peças${baixados ? ` · ${reais(totalVendido)} vendido` : ''}`} acoes={pode('maletas', 'criar') && <Link className="botao" to="/maletas/nova">Novo pedido</Link>} />
      <AutorizacoesDaMaleta />
      <Abas ativa={aba} mudar={(a) => setParams({ aba: a })} abas={[['abertas', 'Abertos'], ...(aba === 'atrasadas' ? [['atrasadas', 'Atrasados'] as [Aba, string]] : []), ...(aba === 'vencendo' ? [['vencendo', 'Acerto em 7 dias'] as [Aba, string]] : []), ['acertadas', 'Baixados'], ['canceladas', 'Cancelados'], ['pedidos', 'Solicitações das representantes']]} />
      {aba === 'pedidos' ? <PedidosRepresentantes /> : <>
      <form className="busca" style={{ flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); setBuscaAtiva(busca); }}>
        <input placeholder="Nº do pedido ou nome da representante" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <select value={campoData} onChange={(e) => setCampoData(e.target.value)} aria-label="Data usada no período">
          <option value="retirada">Data de retirada</option>
          <option value="acerto">Data do acerto</option>
          <option value="baixa">Data da baixa</option>
        </select>
        <select value={periodo} onChange={(e) => setPeriodo(e.target.value)} aria-label="Período">
          <option value="">Qualquer data</option>
          <option value="hoje">Hoje</option>
          <option value="ontem">Ontem</option>
          <option value="7">Últimos 7 dias</option>
          <option value="30">Últimos 30 dias</option>
          <option value="mes">Este mês</option>
          <option value="mesPassado">Mês passado</option>
          <option value="ano">Este ano</option>
          <option value="personalizado">Personalizado…</option>
        </select>
        {periodo === 'personalizado' && <>
          <input type="date" value={de} onChange={(e) => setDe(e.target.value)} aria-label="De" style={{ maxWidth: 160 }} />
          <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Até" style={{ maxWidth: 160 }} />
        </>}
        <button className="botao claro">Buscar</button>
        <button type="button" className="botao claro" onClick={() => setFiltrosAbertos(!filtrosAbertos)}>{filtrosAbertos ? 'Esconder filtros' : 'Filtrar colunas'}</button>
        {(filtrando || periodo || buscaAtiva) && <button type="button" className="botao claro" onClick={() => { setCol({}); setPeriodo(''); setDe(''); setAte(''); setBusca(''); setBuscaAtiva(''); }}>Limpar</button>}
        <BotaoExportar nome={`pedidos-${nomeAba[aba] ?? aba}`} titulo={`Pedidos ${nomeAba[aba] ?? ''}`.trim()} colunas={COLUNAS_PEDIDOS} colunasPdf={COLUNAS_PEDIDOS_PDF} obter={obterTodos} tituloTxt={(m) => `Pedido nº ${m.numero} · ${m.representante}`} rodape={(ls) => `${ls.length} pedido(s) · ${reais(ls.reduce((a, m) => a + (m.status === 'aberta' ? m.valor : m.valorEnviado), 0))} em peças · ${reais(ls.reduce((a, m) => a + (m.valorVendido ?? 0), 0))} vendido`} />
      </form>
      {aba !== 'acertadas' && aba !== 'canceladas' && q.data && (
        <div className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', margin: '4px 0 10px' }}>
          <span className="muted" style={{ fontSize: 13 }}>Onde estão:</span>
          <button className={`botao pequeno ${col.etapa ? 'claro' : ''}`} onClick={() => setCol({ ...col, etapa: '' })}>Todas ({semFiltroEtapa.length})</button>
          {ETAPAS_MALETA.map(([k, n]) => <button key={k} className={`botao pequeno ${col.etapa === k ? '' : 'claro'}`} onClick={() => setCol({ ...col, etapa: col.etapa === k ? '' : k })}>{n} ({porEtapa[k] ?? 0})</button>)}
          <span style={{ flex: 1 }} />
          <button className={`botao pequeno ${visaoQuadro ? 'claro' : ''}`} onClick={() => trocarVisao(false)}>Lista</button>
          <button className={`botao pequeno ${visaoQuadro ? '' : 'claro'}`} onClick={() => trocarVisao(true)}>Quadro por etapa</button>
        </div>
      )}
      {faixa && <div className="muted" style={{ fontSize: 13 }}>Período pela {campoTxt}: {faixa[0] ? data(faixa[0]) : 'início'} a {faixa[1] ? data(faixa[1]) : 'hoje'}</div>}
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : visaoQuadro && aba !== 'acertadas' && aba !== 'canceladas' ? (
        <QuadroEtapas pedidos={ordenarLista(semFiltroEtapa)} abrir={(id) => navegar(`/maletas/${id}`)} />
      ) : (
        <table className="tabela">
          <thead>
            <tr><Th campo="numero">Nº</Th><Th campo="representante">Representante</Th><Th campo="cidade">Cidade</Th><Th campo="pecas" num>Peças</Th><Th campo="valor" num>Valor</Th>{baixados && <Th campo="vendido" num>Vendido</Th>}{baixados && <th>Pagamento</th>}<Th campo="retirada">Retirada</Th>{baixados ? <Th campo="baixa">Baixado em</Th> : <Th campo="acerto">Acerto até</Th>}<th>Entrega</th><th>Onde está</th><th>Pré-baixa</th><th>Situação</th></tr>
            {filtrosAbertos && (
              <tr className="filtros-cabecalho">
                <th><input value={col.numero ?? ''} onChange={(e) => setCol({ ...col, numero: e.target.value })} placeholder="Nº" style={{ width: 70 }} /></th>
                <th><input value={col.representante ?? ''} onChange={(e) => setCol({ ...col, representante: e.target.value })} placeholder="Nome" /></th>
                <th><input value={col.cidade ?? ''} onChange={(e) => setCol({ ...col, cidade: e.target.value })} placeholder="Cidade" style={{ width: 110 }} /></th>
                <th><input value={col.pecas ?? ''} onChange={(e) => setCol({ ...col, pecas: e.target.value })} placeholder=">10" title="Número, >10, <50 ou 10-50" style={{ width: 60 }} /></th>
                <th><input value={col.valor ?? ''} onChange={(e) => setCol({ ...col, valor: e.target.value })} placeholder=">500" title="Em reais: 300, >500, <1000 ou 300-800" style={{ width: 75 }} /></th>
                {baixados && <th><input value={col.vendido ?? ''} onChange={(e) => setCol({ ...col, vendido: e.target.value })} placeholder=">0" title="Em reais: >0, <200 ou 100-300" style={{ width: 75 }} /></th>}
                {baixados && <th><select value={col.pagamento ?? ''} onChange={(e) => setCol({ ...col, pagamento: e.target.value })}><option value="">Todos</option><option value="pendente">Pendente</option><option value="a_vencer">A vencer</option><option value="em_dia">Em dia</option></select></th>}
                <th><input value={col.retirada ?? ''} onChange={(e) => setCol({ ...col, retirada: e.target.value })} placeholder="dd/mm" style={{ width: 70 }} /></th>
                <th><input value={col[baixados ? 'baixa' : 'acerto'] ?? ''} onChange={(e) => setCol({ ...col, [baixados ? 'baixa' : 'acerto']: e.target.value })} placeholder="dd/mm" style={{ width: 70 }} /></th>
                <th><select value={col.entrega ?? ''} onChange={(e) => setCol({ ...col, entrega: e.target.value })}><option value="">Todas</option><option value="retirada">Retirada</option><option value="envio">Envio</option></select></th>
                <th><select value={col.etapa ?? ''} onChange={(e) => setCol({ ...col, etapa: e.target.value })}><option value="">Todas</option>{ETAPAS_MALETA.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></th>
                <th><select value={col.prebaixa ?? ''} onChange={(e) => setCol({ ...col, prebaixa: e.target.value })}><option value="">Todas</option><option value="sim">Informada</option><option value="pago">Boleto pago</option><option value="nao">Sem</option></select></th>
                <th>{aba === 'abertas' && <select value={col.situacao ?? ''} onChange={(e) => setCol({ ...col, situacao: e.target.value })}><option value="">Todas</option><option value="em_dia">Em dia</option><option value="atrasado">Atrasados</option></select>}</th>
              </tr>
            )}
          </thead>
          <tbody>
            {!linhas.length && <tr><td colSpan={baixados ? 13 : 11} className="vazio">Nenhum pedido{faixa || filtrando || buscaAtiva ? ' com esses filtros' : ' nesta aba'}.</td></tr>}
            {linhas.map((m) => (
              <tr key={m.id} className="clicavel" onClick={() => navegar(`/maletas/${m.id}`)}>
                <td><b>{m.numero}</b>{m.numeroJueri ? <div className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }} title="Número deste pedido no Jueri">Jueri {m.numeroJueri}</div> : null}</td>
                <td>{m.representante}</td>
                <td>{m.cidade ?? '—'}</td>
                <td className="num">{m.status === 'aberta' ? m.pecas : '—'}</td>
                <td className="num">{reais(m.status === 'aberta' ? m.valor : m.valorEnviado)}</td>
                {baixados && <td className="num"><b>{reais(m.valorVendido ?? 0)}</b>{m.valorEnviado > 0 && <div className="muted" style={{ fontSize: 12 }}>{Math.round(((m.valorVendido ?? 0) * 100) / m.valorEnviado)}% do enviado</div>}</td>}
                {baixados && <td><SeloPagamento pessoaId={m.representanteId} /></td>}
                <td>{data(m.dataRetirada)}</td>
                {baixados ? (
                  <td><b>{m.acertadaEm ? data(String(m.acertadaEm).slice(0, 10)) : '—'}</b><div className="muted" style={{ fontSize: 12 }}>acerto até {data(m.dataLimite)}</div></td>
                ) : (
                  <td>{data(m.dataLimite)}{m.acertadaEm && <div className="muted" style={{ fontSize: 12 }}>baixado {data(String(m.acertadaEm).slice(0, 10))}</div>}</td>
                )}
                <td>{m.entrega === 'envio' ? 'Envio' : 'Retirada'}</td>
                <td>{m.status === 'aberta' ? <EtapaMaleta etapa={m.etapa} /> : <span className="muted">—</span>}</td>
                <td>{m.prebaixaPagaEm ? <span className="etiqueta ok">Boleto pago</span> : m.prebaixaBoleto ? <span className="etiqueta alerta">Boleto enviado</span> : m.prebaixa ? <span className="etiqueta alerta">Informada</span> : <span className="muted">—</span>}</td>
                <td><StatusMaleta status={m.status} diasAtraso={m.diasAtraso} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </>}
    </>
  );
}

/** Pedidos abertos em colunas, uma por etapa; dá para mudar a etapa no próprio cartão. */
function QuadroEtapas({ pedidos, abrir }: { pedidos: any[]; abrir: (id: string) => void }) {
  const qc = useQueryClient();
  const mover = useMutation({ mutationFn: (x: { id: string; etapa: string }) => api(`/maletas/${x.id}/etapa`, { corpo: { etapa: x.etapa } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['maletas'] }) });
  const podeMover = pode('maletas', 'editar');
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${ETAPAS_MALETA.length}, minmax(200px, 1fr))`, gap: 10, overflowX: 'auto', alignItems: 'start' }}>
      {ETAPAS_MALETA.map(([k, n]) => {
        const lista = pedidos.filter((m) => (m.etapa || 'criada') === k);
        return (
          <div key={k} className="cartao" style={{ padding: 10, minHeight: 120, background: 'var(--fundo-suave, #f4efe8)' }}>
            <div className="flex" style={{ justifyContent: 'space-between', marginBottom: 8 }}><b>{n}</b><span className="muted">{lista.length} · {reais(lista.reduce((a, m) => a + (m.valor ?? 0), 0))}</span></div>
            {!lista.length && <div className="muted" style={{ fontSize: 12 }}>Nenhum pedido.</div>}
            {lista.map((m) => (
              <div key={m.id} className="cartao clicavel" style={{ padding: '8px 10px', marginBottom: 6, cursor: 'pointer' }} onClick={() => abrir(m.id)}>
                <div className="flex" style={{ justifyContent: 'space-between', gap: 6 }}><b>nº {m.numero}</b><StatusMaleta status={m.status} diasAtraso={m.diasAtraso} /></div>
                <div style={{ fontSize: 13 }}>{m.representante}</div>
                <div className="muted" style={{ fontSize: 12 }}>{m.pecas} peças · {reais(m.valor ?? 0)} · acerto até {data(m.dataLimite)}{m.entrega === 'envio' ? ' · envio' : ''}</div>
                {podeMover && (
                  <select value={k} disabled={mover.isPending} onClick={(e) => e.stopPropagation()} onChange={(e) => mover.mutate({ id: m.id, etapa: e.target.value })} style={{ marginTop: 6, width: '100%', fontSize: 12, padding: '2px 6px' }} aria-label="Mover para a etapa">
                    {ETAPAS_MALETA.map(([k2, n2]) => <option key={k2} value={k2}>{k2 === k ? n2 : `Mover para: ${n2}`}</option>)}
                  </select>
                )}
              </div>
            ))}
          </div>
        );
      })}
      {mover.error && <div style={{ gridColumn: '1 / -1' }}><Erro erro={mover.error} /></div>}
    </div>
  );
}

/** Peças que as representantes pediram pelo portal. */
/** Link para a representante que ainda não usa o portal pedir peças (com nome e CPF). */
function LinkAvulso() {
  const [copiado, setCopiado] = useState(false);
  const url = `${window.location.origin}/pedido-pecas`;
  const copiar = async () => {
    try { await navigator.clipboard.writeText(url); setCopiado(true); setTimeout(() => setCopiado(false), 2500); } catch { window.prompt('Copie o link:', url); }
  };
  return (
    <span className="flex" style={{ gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
      <button className="botao claro pequeno" onClick={() => void copiar()} title={url}>{copiado ? 'Link copiado!' : 'Copiar link de pedido avulso'}</button>
      <a className="botao claro pequeno" href={`https://wa.me/?text=${encodeURIComponent(`Oi! Para pedir as peças da sua próxima maleta, escolha aqui e informe seu nome e CPF: ${url}`)}`} target="_blank" rel="noreferrer">Mandar no WhatsApp</a>
    </span>
  );
}

const SIT_SOLIC: Record<string, string> = { novo: 'Aguardando', atendido: 'Atendido', recusado: 'Recusado' };
const COLUNAS_SOLIC: ColunaExport<any>[] = [
  { titulo: 'Nº', tipo: 'numero', valor: (p) => p.numero },
  { titulo: 'Representante', valor: (p) => p.representante },
  { titulo: 'Telefone', valor: (p) => telFmt(p.telefone) },
  { titulo: 'Tipo', valor: (p) => (p.tipo === 'venda' ? 'Venda do catálogo' : 'Reposição') },
  { titulo: 'Pedido em', valor: (p) => (p.criadoEm ? new Date(p.criadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '') },
  { titulo: 'Modelos', tipo: 'numero', valor: (p) => p.itens.length },
  { titulo: 'Peças', tipo: 'numero', valor: (p) => p.itens.reduce((a: number, i: any) => a + i.quantidade, 0) },
  { titulo: 'Separadas', tipo: 'numero', valor: (p) => p.itens.filter((i: any) => i.separado).length },
  { titulo: 'Situação', valor: (p) => SIT_SOLIC[p.status] ?? p.status },
  { titulo: 'Atendido em', valor: (p) => (p.atendidoEm ? new Date(p.atendidoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '') },
  { titulo: 'Entrega', valor: (p) => (p.tipo === 'venda' ? (p.entrega === 'frete' ? `Frete: ${p.enderecoEntrega ?? ''}` : 'Retira na Aritana') : '') },
  { titulo: 'Observação', valor: (p) => p.observacao },
  { titulo: 'Resposta', valor: (p) => p.resposta },
];
const COLUNAS_SOLIC_PECAS: ColunaExport<any>[] = [
  { titulo: 'Pedido', tipo: 'numero', valor: (i) => i.pedido.numero },
  { titulo: 'Representante', valor: (i) => i.pedido.representante },
  { titulo: 'Situação do pedido', valor: (i) => SIT_SOLIC[i.pedido.status] ?? i.pedido.status },
  { titulo: 'Código', valor: (i) => i.codigoBarras },
  { titulo: 'Ref.', valor: (i) => i.referencia },
  { titulo: 'Descrição', valor: (i) => i.descricao },
  { titulo: 'Qtd.', tipo: 'numero', valor: (i) => i.quantidade },
  { titulo: 'Separada', valor: (i) => (i.separado ? `Sim${i.separadoPor ? ` (${i.separadoPor})` : ''}` : 'Não') },
];

const situacaoPedido = (p: any) => (p.status === 'atendido' ? 'Atendido' : p.status === 'recusado' ? 'Recusado' : p.itens.some((i: any) => i.separado) ? 'Em separação' : 'Aguardando');
const FILTRO_PEDIDOS = {
  numero: (p: any) => p.numero,
  revendedora: (p: any) => p.representante,
  data: (p: any) => `${String(p.criadoEm ?? '')} ${dataHora(p.criadoEm)}`,
  pecas: (p: any) => p.itens.reduce((t: number, i: any) => t + i.quantidade, 0),
  valor: (p: any) => p.itens.reduce((t: number, i: any) => t + (i.preco ?? 0) * i.quantidade, 0) / 100,
  separadas: (p: any) => p.itens.filter((i: any) => i.separado).length,
  situacao: situacaoPedido,
};

function PedidosRepresentantes() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('novo');
  const [params, setParams] = useSearchParams();
  const abertoId = params.get('pedido');
  const abrir = (id: string | null) => { const n = new URLSearchParams(params); id ? n.set('pedido', id) : n.delete('pedido'); setParams(n); window.scrollTo({ top: 0 }); };
  const q = useQuery({ queryKey: ['pedidos-pecas', status], queryFn: () => api<any[]>(`/portal/admin/pedidos?status=${status}`) });
  const listaPed = useFiltroColunas<any>(q.data ?? [], FILTRO_PEDIDOS, ['numero', 'pecas', 'valor', 'separadas']);
  const responder = useMutation({
    mutationFn: (d: { id: string; status: 'atendido' | 'recusado'; resposta: string | null }) => api(`/portal/admin/pedidos/${d.id}`, { corpo: { status: d.status, resposta: d.resposta } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pedidos-pecas'] }); abrir(null); },
  });
  const separar = useMutation({
    mutationFn: (d: { id: string; produtoId?: string; todos?: boolean; separado: boolean }) => api(`/portal/admin/pedidos/${d.id}/separado`, { corpo: { produtoId: d.produtoId, todos: d.todos, separado: d.separado } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pedidos-pecas'] }),
  });
  const reabrir = useMutation({
    mutationFn: (id: string) => api(`/portal/admin/pedidos/${id}/reabrir`, { corpo: {} }),
    onSuccess: () => { setStatus('novo'); qc.invalidateQueries({ queryKey: ['pedidos-pecas'] }); },
  });
  const excluir = useMutation({
    mutationFn: (id: string) => api(`/portal/admin/pedidos/${id}`, { metodo: 'DELETE' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pedidos-pecas'] }); abrir(null); },
  });
  const botaoExcluir = (p: any) => pode('maletas', 'excluir') && !(p.tipo === 'venda' && p.status === 'atendido') && (
    <button className="botao claro" style={{ color: 'var(--erro)' }} disabled={excluir.isPending} onClick={() => window.confirm(`Excluir o pedido nº ${p.numero} de ${p.representante}?\n\nNão mexe no estoque. O pedido some daqui e do aplicativo da representante.`) && excluir.mutate(p.id)}>Excluir pedido</button>
  );
  /** Mensagem pronta para o WhatsApp da representante, com o número e as peças do pedido. */
  const whats = (p: any) => {
    const nome = String(p.representante ?? '').split(' ')[0];
    const pecas = p.itens.map((i: any) => `• ${i.quantidade}× ${i.descricao} (ref. ${i.referencia})`).join('\n');
    const msg = p.status === 'atendido'
      ? `Olá, ${nome}! Seu pedido nº ${p.numero} foi atendido.${p.resposta ? ` ${p.resposta}` : ''}\n\nPeças:\n${pecas}`
      : p.status === 'recusado'
        ? `Olá, ${nome}! Sobre o seu pedido nº ${p.numero}: ${p.resposta ?? 'não conseguimos atender desta vez.'}`
        : `Olá, ${nome}! Recebemos o seu pedido nº ${p.numero} (${p.itens.length} peça(s)) e já estamos separando.`;
    return `https://wa.me/55${String(p.telefone).replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '')}?text=${encodeURIComponent(msg)}`;
  };
  const atenderVenda = useMutation({
    mutationFn: (d: { id: string; resposta: string | null }) => api<{ como: string }>(`/consultoras/pedidos-venda/${d.id}/atender`, { corpo: { resposta: d.resposta } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pedidos-pecas'] }); abrir(null); },
  });
  return (
    <div className="coluna">
      <div className="busca">
        <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="novo">Aguardando</option><option value="atendido">Atendidos</option><option value="recusado">Recusados</option><option value="todos">Todos</option></select>
        <span className="muted" style={{ alignSelf: 'center' }}>A representante pede pelo portal; a resposta aparece para ela no celular.</span>
        <LinkAvulso />
      </div>
      {!!q.data?.length && (
        <div className="flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="muted">Pedidos:</span>
          <BotaoExportar nome={`solicitacoes-${status}`} titulo="Solicitações das representantes" colunas={COLUNAS_SOLIC} obter={() => q.data!} tituloTxt={(p: any) => `Pedido nº ${p.numero} · ${p.representante}`} />
          <span className="muted">Uma linha por peça:</span>
          <BotaoExportar nome={`solicitacoes-pecas-${status}`} titulo="Solicitações · peças" colunas={COLUNAS_SOLIC_PECAS} obter={() => q.data!.flatMap((p: any) => p.itens.map((i: any) => ({ ...i, pedido: p })))} tituloTxt={(i: any) => `Pedido nº ${i.pedido.numero} · ${i.descricao}`} />
        </div>
      )}
      {(responder.error || atenderVenda.error || reabrir.error) && <Erro erro={responder.error ?? atenderVenda.error ?? reabrir.error} />}
      {atenderVenda.data && <div className="aviso ok">Atendido: {atenderVenda.data.como}.</div>}
      {q.isLoading ? <Carregando /> : (() => {
        const aberto = abertoId ? q.data?.find((p) => p.id === abertoId) : null;
        if (abertoId && !aberto) return <div className="cartao coluna"><span>Este pedido não está mais nesta lista (pode ter sido atendido, recusado ou excluído).</span><button className="botao claro" style={{ alignSelf: 'flex-start' }} onClick={() => abrir(null)}>← Voltar para a lista</button></div>;
        if (aberto) return cartaoPedido(aberto);
        if (!q.data?.length) return <div className="cartao vazio">Nenhum pedido.</div>;
        return (
          <div className="cartao" style={{ padding: 0, overflowX: 'auto' }}>
            <table className="tabela">
              <thead><tr><th>Nº</th><th>Revendedora</th><th>Pagamento</th><th>Pedido em</th><th className="num">Peças</th><th className="num">Valor</th><th className="num">Separadas</th><th>Situação</th><th /></tr>
                {q.data.length > 1 && <LinhaFiltro celulas={['numero', 'revendedora', null, 'data', 'pecas', 'valor', 'separadas', 'situacao', null]} numericas={['numero', 'pecas', 'valor', 'separadas']} filtro={listaPed.filtro} setFiltro={listaPed.setFiltro} ordem={listaPed.ordem} ordenar={listaPed.ordenar} />}
              </thead>
              <tbody>
                {listaPed.filtrados.map((p) => {
                  const sep = p.itens.filter((i: any) => i.separado).length;
                  const unid = p.itens.reduce((t: number, i: any) => t + i.quantidade, 0);
                  const sit = p.status === 'atendido' ? ['ok', 'Atendido'] : p.status === 'recusado' ? ['erro', 'Recusado'] : sep ? ['alerta', 'Em separação'] : ['', 'Aguardando'];
                  return (
                    <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => abrir(p.id)}>
                      <td><b>{p.numero}</b></td>
                      <td>{p.representante}{p.tipo === 'venda' && <> <span className="etiqueta alerta">Venda</span></>}</td>
                      <td><SeloPagamento pessoaId={p.pessoaId} /></td>
                      <td>{dataHora(p.criadoEm)}</td>
                      <td className="num">{unid}</td>
                      <td className="num">{reais(p.itens.reduce((t: number, i: any) => t + (i.preco ?? 0) * i.quantidade, 0))}</td>
                      <td className="num">{sep} de {p.itens.length}</td>
                      <td><span className={`etiqueta ${sit[0]}`}>{sit[1]}</span></td>
                      <td><button className="botao claro pequeno" onClick={(e) => { e.stopPropagation(); abrir(p.id); }}>Abrir</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })()}
    </div>
  );

  function cartaoPedido(p: any) {
    return (
        <div key={p.id} className="cartao coluna" style={{ gap: 8 }}>
          <button className="botao claro pequeno" style={{ alignSelf: 'flex-start' }} onClick={() => abrir(null)}>← Voltar para a lista de pedidos</button>
          <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}><div style={{ fontSize: 20 }}><b>Pedido nº {p.numero} · <Link to={`/rede/${p.pessoaId}`}>{p.representante}</Link></b>{p.tipo === 'venda' && <> <span className="etiqueta alerta">Venda do catálogo</span></>}</div><span className="muted">{dataHora(p.criadoEm)}</span></div>
          <SeloPagamento pessoaId={p.pessoaId} detalhe />
          {p.tipo === 'venda' && <div className="aviso" style={{ margin: 0 }}>{p.entrega === 'frete' ? <>Enviar para a cliente (frete por conta dela): <b>{p.enderecoEntrega}</b></> : 'A consultora retira na Aritana.'} Ao atender, as peças entram na maleta aberta dela já como vendidas (cobradas no acerto).</div>}
          {(() => {
            const sep = p.itens.filter((i: any) => i.separado).length;
            const podeSeparar = p.status !== 'recusado' && pode('maletas', 'editar');
            return (
              <>
                <div style={{ overflowX: 'auto' }}>
                  <table className="tabela">
                    <thead><tr><th style={{ width: 70 }}>Separada</th><th style={{ width: 70 }}>Foto</th><th>Código</th><th>Ref.</th><th>Descrição</th><th className="num">Preço</th><th className="num">Qtd.</th><th className="num">Total</th></tr></thead>
                    <tbody>
                      {p.itens.map((i: any) => (
                        <tr key={i.produtoId} style={i.separado ? { background: 'var(--ok-fundo, #eaf5ea)' } : undefined}>
                          <td style={{ textAlign: 'center' }}>
                            <input type="checkbox" style={{ width: 22, height: 22 }} checked={!!i.separado} disabled={!podeSeparar || separar.isPending} onChange={(e) => separar.mutate({ id: p.id, produtoId: i.produtoId, separado: e.target.checked })} aria-label={`Separada: ${i.descricao}`} />
                          </td>
                          <td>{i.foto ? <a href={i.foto} target="_blank" rel="noreferrer"><img src={i.foto} alt="" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, display: 'block' }} /></a> : <span className="muted">sem foto</span>}</td>
                          <td>{i.codigoBarras ?? '—'}</td>
                          <td>{i.referencia}</td>
                          <td>{i.descricao}{i.separado && i.separadoPor && <div className="muted" style={{ fontSize: 12 }}>Separada por {i.separadoPor}{i.separadoEm ? ` em ${dataHora(i.separadoEm)}` : ''}</div>}</td>
                          <td className="num">{i.preco != null ? reais(i.preco) : '—'}</td>
                          <td className="num">{i.quantidade}</td>
                          <td className="num">{i.preco != null ? reais(i.preco * i.quantidade) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr><td colSpan={5}><b>Total do pedido</b>{sep > 0 && <span className="muted"> · separadas: {reais(p.itens.filter((i: any) => i.separado).reduce((t: number, i: any) => t + (i.preco ?? 0) * i.quantidade, 0))}</span>}</td><td /><td className="num"><b>{p.itens.reduce((t: number, i: any) => t + i.quantidade, 0)}</b></td><td className="num"><b>{reais(p.itens.reduce((t: number, i: any) => t + (i.preco ?? 0) * i.quantidade, 0))}</b></td></tr></tfoot>
                  </table>
                </div>
                <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <b>{sep} de {p.itens.length} separada(s)</b>
                  {podeSeparar && sep < p.itens.length && <button className="botao claro pequeno" disabled={separar.isPending} onClick={() => separar.mutate({ id: p.id, todos: true, separado: true })}>Marcar todas</button>}
                  {podeSeparar && sep > 0 && <button className="botao claro pequeno" disabled={separar.isPending} onClick={() => separar.mutate({ id: p.id, todos: true, separado: false })}>Desmarcar todas</button>}
                </div>
              </>
            );
          })()}
          {p.observacao && <div className="muted">Obs.: {p.observacao}</div>}
          {p.resposta && <div className="muted">Resposta: {p.resposta}</div>}
          {p.status === 'novo' && pode('maletas', 'editar') && (
            <div className="flex" style={{ flexWrap: 'wrap' }}>
              {p.tipo === 'venda' ? <button className="botao" disabled={atenderVenda.isPending} onClick={() => { const r = window.prompt('Mensagem para a consultora (opcional):', p.entrega === 'frete' ? 'Enviamos para a sua cliente.' : 'Separado para você retirar.'); if (r !== null) atenderVenda.mutate({ id: p.id, resposta: r || null }); }}>Atender (lançar na maleta)</button> : (() => { const sep = p.itens.filter((i: any) => i.separado).length; return <Link className="botao" to={`/maletas/nova?representante=${p.pessoaId}&pedido=${p.id}${sep ? '&separadas=1' : ''}`}>{sep ? `Montar maleta com as ${sep} separada(s)` : 'Montar maleta com estas peças'}</Link>; })()}
              <button className="botao claro" title="Só muda a situação do pedido e avisa a representante. Não monta a maleta." onClick={() => { const r = window.prompt('Marcar como atendido NÃO monta a maleta (para isso use "Montar maleta").\n\nMensagem para a representante (opcional):', 'Separamos para a sua próxima maleta.'); if (r !== null) responder.mutate({ id: p.id, status: 'atendido', resposta: r || null }); }}>Marcar atendido (sem montar maleta)</button>
              <button className="botao claro" onClick={() => { const r = window.prompt('Motivo (aparece para a representante):'); if (r) responder.mutate({ id: p.id, status: 'recusado', resposta: r }); }}>Recusar</button>
              {p.telefone && <a className="botao claro" href={whats(p)} target="_blank" rel="noreferrer">WhatsApp</a>}
              {botaoExcluir(p)}
            </div>
          )}
          {p.status !== 'novo' && pode('maletas', 'editar') && (
            <div className="flex" style={{ flexWrap: 'wrap' }}>
              <span className={`etiqueta ${p.status === 'atendido' ? 'ok' : 'erro'}`} style={{ alignSelf: 'center' }}>{p.status === 'atendido' ? 'Atendido' : 'Recusado'}{p.atendidoEm ? ` em ${dataHora(p.atendidoEm)}` : ''}</span>
              {p.status === 'atendido' && p.tipo !== 'venda' && (() => { const sep = p.itens.filter((i: any) => i.separado).length; return <Link className="botao" to={`/maletas/nova?representante=${p.pessoaId}&pedido=${p.id}${sep ? '&separadas=1' : ''}`}>{sep ? `Montar maleta com as ${sep} separada(s)` : 'Montar maleta com estas peças'}</Link>; })()}
              <button className="botao claro" disabled={reabrir.isPending} onClick={() => reabrir.mutate(p.id)}>Reabrir pedido</button>
              {p.telefone && <a className="botao claro" href={whats(p)} target="_blank" rel="noreferrer">Mandar no WhatsApp</a>}
              {botaoExcluir(p)}
            </div>
          )}
        </div>
    );
  }
}
