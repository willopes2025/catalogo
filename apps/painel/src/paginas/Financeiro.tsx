import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, pode } from '../api';
import { data, paraCentavos, reais } from '../formato';
import { ConciliarCartao } from './ConciliarCartao';
import { Abas, Campo, Carregando, Erro, Indicador, Topo, camposComErro } from '../componentes/ui';
import { Dre } from './financeiro/Dre';
import { PlanoContas } from './financeiro/PlanoContas';
import { ContasBancarias } from './financeiro/ContasBancarias';
import { Asaas } from './financeiro/Asaas';
import { SeletorPlano, usePlano } from './financeiro/comum';
import './financeiro/financeiro.css';
import { comVisao, usarVisao } from '../visao';
import { ConversaCobranca, EmitirCobranca } from '../componentes/CobrancaPessoa';
import { PixRecebidos } from './financeiro/PixRecebidos';
import { VendasPorForma } from './financeiro/VendasPorForma';
import { ComprovantePagamento } from '../componentes/Comprovante';
import { LinhaFiltro, filtrarPorColunas, useFiltroColunas } from '../componentes/Peca';
import { exportarCsv, exportarPdf, exportarXlsx, type ColunaExport } from '../componentes/Exportar';

/** Eventos cadastrados (cada um é um centro de custo). */
export const usarEventos = () => useQuery({ queryKey: ['eventos'], queryFn: () => api<{ id: string; nome: string; ativo: boolean; inicio: string | null; empresaId?: string }[]>('/eventos'), staleTime: 60_000 });

type Secao = 'lancamentos' | 'dre' | 'plano' | 'contas' | 'asaas';

/** Financeiro: lançamentos (contas a receber e a pagar), DRE, plano de contas e contas bancárias. */
export function Financeiro() {
  const [params, setParams] = useSearchParams();
  const secao = (['lancamentos', 'dre', 'plano', 'contas', 'asaas'] as Secao[]).includes(params.get('secao') as Secao) ? (params.get('secao') as Secao) : 'lancamentos';
  const ir = (s: Secao, extra: Record<string, string> = {}) => setParams(s === 'lancamentos' && !Object.keys(extra).length ? {} : { secao: s, ...extra });
  const secoes = <Abas ativa={secao} mudar={(s) => ir(s)} abas={[['lancamentos', 'Lançamentos'], ['dre', 'DRE'], ['plano', 'Plano de contas'], ['contas', 'Contas bancárias'], ['asaas', 'Asaas']]} />;
  if (secao === 'dre') return <><Topo eb="Financeiro" titulo="DRE" sub="Resultado mês a mês, aberto por conta do plano, com o peso de cada uma" />{secoes}<Dre irParaTitulos={() => ir('lancamentos', { semPlano: '1' })} /></>;
  if (secao === 'plano') return <><Topo eb="Financeiro" titulo="Plano de contas" sub="As contas em que cada receita e despesa é classificada" />{secoes}<PlanoContas verLancamentos={(id) => ir('lancamentos', { plano: id })} /></>;
  if (secao === 'asaas') return <><Topo eb="Financeiro" titulo="Asaas" sub="A conta do Asaas inteira: cobranças, extrato, transferências, Pix, antecipação, notas e o resto" />{secoes}<Asaas /></>;
  if (secao === 'contas') return <><Topo eb="Financeiro" titulo="Contas bancárias e caixas" sub="Onde o dinheiro entra e sai" />{secoes}<ContasBancarias /></>;
  return <Titulos secoes={secoes} />;
}

type Aba = 'abertos' | 'vencidos' | 'renegociados' | 'pagos' | 'protestados' | 'cartoes' | 'pix' | 'vendas';

/** Datas (AAAA-MM-DD) de um período rápido, no horário de Brasília. */
function periodoRapido(p: string): [string, string] | null {
  const h = new Date(Date.now() - 3 * 3600_000);
  const y = h.getUTCFullYear(), m = h.getUTCMonth();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const mes = (dy: number, dm: number) => [iso(new Date(Date.UTC(dy, dm, 1))), iso(new Date(Date.UTC(dy, dm + 1, 0)))] as [string, string];
  if (p === 'este_mes') return mes(y, m);
  if (p === 'mes_passado') return mes(y, m - 1);
  if (p === 'proximo_mes') return mes(y, m + 1);
  if (p === 'hoje') return [iso(h), iso(h)];
  return null;
}

function Titulos({ secoes }: { secoes: React.ReactNode }) {
  const [params, setParams] = useSearchParams();
  const filtroPlano = params.get('plano') ?? '';
  const [tipo, setTipo] = useState<'receber' | 'pagar'>(params.get('semPlano') === '1' ? 'pagar' : 'receber');
  const [aba, setAba] = useState<Aba>('abertos');
  const [originais, setOriginais] = useState(false);
  const [situacaoReneg, setSituacaoReneg] = useState('');
  const [contaId, setContaId] = useState('');
  const [busca, setBusca] = useState('');
  const [periodo, setPeriodo] = useState('');
  const [deP, setDeP] = useState('');
  const [ateP, setAteP] = useState('');
  const datasPeriodo = periodo === 'escolher' ? (deP || ateP ? [deP, ateP] : null) : periodoRapido(periodo);
  const [semPessoa, setSemPessoa] = useState(false);
  const [semPlano, setSemPlano] = useState(params.get('semPlano') === '1');
  const [marcados, setMarcados] = useState<string[]>([]);
  const [destino, setDestino] = useState('');
  const [novo, setNovo] = useState(false);
  const [editando, setEditando] = useState<any | null>(null);
  const plano = usePlano();
  const contaFiltro = plano.data?.contas.find((c) => c.id === filtroPlano);
  const [ligando, setLigando] = useState<string | null>(null);
  const [evento, setEvento] = useState(params.get('evento') ?? '');
  const eventos = usarEventos();
  const visao = usarVisao();
  const qc = useQueryClient();
  const filtro = `tipo=${tipo}&aba=${aba}${tipo === 'receber' ? '&separarRenegociados=1' : ''}${aba === 'renegociados' && originais ? '&originais=1' : ''}${aba === 'renegociados' && situacaoReneg && !originais ? `&situacao=${situacaoReneg}` : ''}${evento ? `&centroCustoId=${evento}` : ''}${visao ? `&empresaId=${visao}` : ''}${busca.trim() ? `&busca=${encodeURIComponent(busca.trim())}` : ''}${semPessoa ? '&semPessoa=1' : ''}${semPlano ? '&semPlano=1' : ''}${filtroPlano ? `&planoContaId=${filtroPlano}` : ''}${datasPeriodo?.[0] ? `&de=${datasPeriodo[0]}` : ''}${datasPeriodo?.[1] ? `&ate=${datasPeriodo[1]}` : ''}`;
  const q = useQuery({ queryKey: ['titulos', filtro], queryFn: () => api<{ itens: any[]; total: number; quantidade: number }>(`/financeiro/titulos?${filtro}`) });
  // Filtro no cabeçalho de cada coluna (como no Estoque), em cima do que a lista já trouxe.
  const colunasFiltro = useMemo<Record<string, (t: any) => string | null | undefined>>(() => ({
    Vencimento: (t) => `${data(t.vencimento)} ${t.vencimento}`,
    Descrição: (t) => `${t.descricao} ${t.centroCusto ?? ''}`,
    Conta: (t) => t.planoNome ?? 'sem conta',
    Pessoa: (t) => t.pessoa ?? (['debito', 'credito'].includes(t.formaPagamento) ? 'Maquininha' : 'sem pessoa'),
    Forma: (t) => t.formaPagamento ?? '',
    Valor: (t) => `${reais(t.valor)} ${(t.valor / 100).toFixed(2)}`,
    Situação: (t) => (t.status === 'pago' ? `pago ${data(t.pagoEm)}` : t.diasAtraso > 0 ? `vencido ${t.diasAtraso} dias atrasado` : 'a vencer'),
  }), []);
  // Ordem de verdade para data, valor e situação (o texto da coluna não ordena bem).
  const ordemColunas = useMemo<Record<string, (t: any) => string | number | null>>(() => ({
    Vencimento: (t) => t.vencimento ?? null,
    Valor: (t) => t.valor ?? 0,
    Situação: (t) => (t.status === 'pago' ? `2 ${t.pagoEm ?? ''}` : t.diasAtraso > 0 ? `0 ${String(9999 - t.diasAtraso).padStart(4, '0')}` : `1 ${t.vencimento ?? ''}`),
  }), []);
  const tab = useFiltroColunas(q.data?.itens ?? [], colunasFiltro, [], ordemColunas);
  const linhas = tab.filtrados;
  // Exportar o que está na tela (abas, busca, período, evento e filtros do cabeçalho), sem o limite de 500 da lista.
  const exportar = useMutation({
    mutationFn: async (formato: 'xlsx' | 'csv' | 'pdf') => {
      const r = await api<{ itens: any[] }>(`/financeiro/titulos?${filtro}&limite=10000`);
      const ls = filtrarPorColunas(r.itens, colunasFiltro, tab.filtro);
      const pagar = tipo === 'pagar';
      const situacao = (t: any) => (t.status === 'pago' ? 'Pago' : t.status === 'protestado' ? 'Protestado' : t.status === 'renegociado' ? 'Renegociado' : t.diasAtraso > 0 ? `Vencido (${t.diasAtraso} dias)` : 'A vencer');
      const cols: ColunaExport<any>[] = [
        { titulo: 'Vencimento', tipo: 'data', valor: (t) => t.vencimento },
        { titulo: 'Descrição', valor: (t) => t.descricao },
        { titulo: 'Parcela', valor: (t) => (t.totalParcelas > 1 ? `${t.parcela}/${t.totalParcelas}` : '') },
        { titulo: pagar ? 'Fornecedor' : 'Quem paga', valor: (t) => t.pessoa ?? '' },
        { titulo: 'Empresa', valor: (t) => t.empresa },
        { titulo: 'Conta do plano', valor: (t) => (t.planoNome ? `${t.planoCodigo ? `${t.planoCodigo} ` : ''}${t.planoNome}` : '') },
        { titulo: 'Evento', valor: (t) => t.centroCusto ?? '' },
        { titulo: 'Forma', valor: (t) => t.formaPagamento ?? '' },
        { titulo: 'Valor', tipo: 'centavos', valor: (t) => t.valor },
        { titulo: 'Situação', valor: situacao },
        { titulo: 'Pago em', tipo: 'data', valor: (t) => t.pagoEm },
        { titulo: 'Valor pago', tipo: 'centavos', valor: (t) => t.valorPago },
        { titulo: 'Conta bancária', valor: (t) => t.conta ?? '' },
      ];
      const nomeAba = { abertos: pagar ? 'em aberto' : 'a receber', vencidos: 'vencidos', renegociados: 'renegociado', pagos: 'pagos', protestados: 'protestados' }[aba as string] ?? aba;
      const nome = `${pagar ? 'contas a pagar' : 'contas a receber'} ${nomeAba}`;
      const total = ls.reduce((a, t) => a + t.valor, 0);
      if (formato === 'csv') exportarCsv(nome, cols, ls);
      else if (formato === 'xlsx') exportarXlsx(nome, cols, ls, pagar ? 'Contas a pagar' : 'Contas a receber');
      else {
        const filtros = [busca && `busca "${busca}"`, datasPeriodo && `período ${datasPeriodo.filter(Boolean).map((d) => data(d!)).join(' a ')}`, semPessoa && 'só sem pessoa', semPlano && 'só sem conta do plano', tab.ativo && 'filtros de coluna'].filter(Boolean).join(' · ');
        exportarPdf(pagar ? 'Contas a pagar' : 'Contas a receber', `${nomeAba[0].toUpperCase()}${nomeAba.slice(1)}${filtros ? ` · ${filtros}` : ''} · emitido em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`, cols.filter((c) => !['Empresa', 'Valor pago', 'Conta bancária', 'Pago em'].includes(c.titulo) || aba === 'pagos'), ls, `${ls.length} lançamento(s) · total ${reais(total)}`);
      }
      return ls.length;
    },
  });
  const contas = useQuery({ queryKey: ['contas', visao], queryFn: () => api<any[]>(comVisao('/financeiro/contas', visao)) });
  const [cobranca, setCobranca] = useState<any | null>(null);
  const [emitindo, setEmitindo] = useState<{ t: any; tipo: 'PIX' | 'BOLETO' } | null>(null);
  const [baixa, setBaixa] = useState<any | null>(null);
  const [comprovante, setComprovante] = useState<string | null>(null);
  const enviarWide = useMutation({
    mutationFn: () => api<{ pessoas: number; titulos: number; total: number; fora: { descricao: string; motivo: string }[]; semEndereco: string[] }>('/cobranca/wide/enviar-titulos', { corpo: { tituloIds: marcados } }),
    onSuccess: () => { setMarcados([]); qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['cobranca'] }); },
  });
  const conciliar = useMutation({
    mutationFn: () => api<{ conferidos: number; baixados: number; erros: number; itens: { tituloId: string; descricao: string; valor: number; pagoEm: string }[] }>('/financeiro/asaas/conciliar', { corpo: {} }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['contas'] }); },
  });
  const acao = useMutation({
    mutationFn: ({ id, tipo, motivo }: { id: string; tipo: 'cancelar' | 'estornar'; motivo: string }) => api(`/financeiro/titulos/${id}/${tipo}`, { corpo: { motivo } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['contas'] }); },
  });
  const classificar = useMutation({
    mutationFn: () => api('/financeiro/titulos/classificar', { corpo: { ids: marcados, planoContaId: destino || null } }),
    onSuccess: () => { setMarcados([]); setDestino(''); qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['dre'] }); qc.invalidateQueries({ queryKey: ['plano-contas'] }); },
  });
  const excluir = useMutation({
    mutationFn: (p: { ids?: string[]; todasParcelasDe?: string; motivo: string }) => api<{ excluidos: number; total: number; bloqueados: number; semAsaas: number }>('/financeiro/titulos/excluir', { corpo: p }),
    onSuccess: (r) => {
      setMarcados([]);
      qc.invalidateQueries({ queryKey: ['titulos'] });
      window.alert(`${r.excluidos} lançamento(s) excluído(s), ${reais(r.total)}.${r.bloqueados ? `\n${r.bloqueados} não saíram: já pagos, ou vindos de venda, acerto ou acordo (use o estorno de lá).` : ''}${r.semAsaas ? `\n${r.semAsaas} boleto(s)/Pix não foram cancelados no Asaas: cancele por lá.` : ''}`);
    },
  });
  const pedirExclusao = (p: { ids?: string[]; todasParcelasDe?: string }, texto: string) => {
    const motivo = window.prompt(`${texto}\n\nMotivo da exclusão:`);
    if (motivo && motivo.trim().length >= 3) excluir.mutate({ ...p, motivo: motivo.trim() });
  };
  const pedirMotivo = (id: string, tipo: 'cancelar' | 'estornar') => {
    const motivo = window.prompt(tipo === 'cancelar' ? 'Excluir este lançamento? Motivo:' : 'Motivo do estorno da baixa:');
    if (motivo && motivo.trim().length >= 3) acao.mutate({ id, tipo, motivo: motivo.trim() });
  };
  return (
    <>
      <Topo eb="Financeiro" titulo={tipo === 'receber' ? 'Contas a receber' : 'Contas a pagar'} acoes={<div className="flex">{pode('financeiro', 'criar') && <button className="botao" onClick={() => setNovo(true)}>+ Novo lançamento</button>}<button className={`botao ${tipo === 'receber' ? '' : 'claro'}`} onClick={() => setTipo('receber')}>A receber</button><button className={`botao ${tipo === 'pagar' ? '' : 'claro'}`} onClick={() => { setTipo('pagar'); if (['cartoes', 'renegociados', 'protestados', 'pix', 'vendas'].includes(aba)) setAba('abertos'); }}>A pagar</button></div>} />
      {secoes}
      {contas.data && (
        <div className="grade g4" style={{ marginBottom: 14 }}>
          {contas.data.slice(0, 4).map((c) => <Indicador key={c.id} rotulo={c.nome} valor={reais(c.saldo)} detalhe={c.empresa} />)}
        </div>
      )}
      {tipo === 'receber' && aba !== 'cartoes' && aba !== 'vendas' && <ResumoReceber visao={visao} irPara={(a, sit) => { setAba(a); if (a === 'renegociados') { setOriginais(sit === 'originais'); setSituacaoReneg(sit && sit !== 'originais' ? sit : ''); } }} />}
      <Abas ativa={aba} mudar={setAba} abas={[['abertos', tipo === 'receber' ? 'A receber' : 'Em aberto'], ['vencidos', 'Vencidos'], ...(tipo === 'receber' ? ([['renegociados', 'Renegociado']] as [Aba, string][]) : []), ['pagos', 'Pagos'], ...(tipo === 'receber' ? ([['protestados', 'Protestados'], ['vendas', 'Vendas por forma'], ['cartoes', 'Cartões (conciliar)'], ['pix', 'Pix recebidos']] as [Aba, string][]) : [])]} />
      {aba === 'vendas' ? <VendasPorForma contas={contas.data ?? []} /> : aba === 'cartoes' ? <ConciliarCartao contas={contas.data ?? []} /> : aba === 'pix' ? <PixRecebidos contas={contas.data ?? []} /> : <>
      <div className="busca">
        <input placeholder="Buscar por descrição ou nome…" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="check" style={{ alignSelf: 'center' }}><input type="checkbox" checked={semPessoa} onChange={(e) => setSemPessoa(e.target.checked)} /> Só sem pessoa ligada</label>
        <label className="check" style={{ alignSelf: 'center' }}><input type="checkbox" checked={semPlano} onChange={(e) => setSemPlano(e.target.checked)} /> Só sem conta do plano</label>
        <select value={periodo} onChange={(e) => setPeriodo(e.target.value)} aria-label="Período" style={{ maxWidth: 200 }}>
          <option value="">{aba === 'pagos' ? 'Pago em qualquer data' : 'Qualquer vencimento'}</option>
          <option value="hoje">Hoje</option>
          <option value="este_mes">Este mês</option>
          <option value="mes_passado">Mês passado</option>
          <option value="proximo_mes">Próximo mês</option>
          <option value="escolher">Escolher datas…</option>
        </select>
        {periodo === 'escolher' && <><input type="date" aria-label="De" value={deP} onChange={(e) => setDeP(e.target.value)} style={{ maxWidth: 160 }} /><input type="date" aria-label="Até" value={ateP} onChange={(e) => setAteP(e.target.value)} style={{ maxWidth: 160 }} /></>}
        {(busca || periodo || semPessoa || semPlano || evento) && <button type="button" className="botao claro" onClick={() => { setBusca(''); setPeriodo(''); setDeP(''); setAteP(''); setSemPessoa(false); setSemPlano(false); setEvento(''); }}>Limpar filtros</button>}
        <select value="" disabled={exportar.isPending} onChange={(e) => { const f = e.target.value as 'xlsx' | 'csv' | 'pdf'; if (f) exportar.mutate(f); }} aria-label="Exportar" style={{ maxWidth: 170 }}>
          <option value="">{exportar.isPending ? 'Exportando…' : '⬇ Exportar…'}</option>
          <option value="xlsx">Excel (.xlsx)</option>
          <option value="csv">CSV (.csv)</option>
          <option value="pdf">PDF (imprimir)</option>
        </select>
        {exportar.error && <Erro erro={exportar.error} />}
        {(eventos.data?.length ?? 0) > 0 && (
          <select value={evento} onChange={(e) => setEvento(e.target.value)} aria-label="Evento (centro de custo)" style={{ maxWidth: 240 }}>
            <option value="">Todos os eventos e a operação</option>
            <option value="sem">Sem evento (operação)</option>
            {eventos.data!.map((e) => <option key={e.id} value={e.id}>Evento: {e.nome}</option>)}
          </select>
        )}
      </div>
      {aba === 'renegociados' && (
        <div className="flex" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {([['', 'Em aberto'], ['avencer', 'A vencer'], ['vencido', 'Vencidas'], ['protestado', 'Protestadas'], ['recebido', 'Recebidas']] as [string, string][]).map(([v, n]) => (
            <button key={v} className={`botao pequeno ${!originais && situacaoReneg === v ? '' : 'claro'}`} onClick={() => { setOriginais(false); setSituacaoReneg(v); }}>{n}</button>
          ))}
          <button className={`botao pequeno ${originais ? '' : 'claro'}`} onClick={() => setOriginais(true)}>Títulos originais transferidos</button>
        </div>
      )}
      {contaFiltro && (
        <div className="aviso" style={{ marginBottom: 12 }}>
          Mostrando só a conta <b>{contaFiltro.codigo} {contaFiltro.nome}</b>. <button className="botao claro pequeno" onClick={() => setParams({})}>Ver todas</button>
        </div>
      )}
      {marcados.length > 0 && (
        <div className="cartao flex" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
          <b>{marcados.length} marcado(s)</b>
          <div style={{ minWidth: 280 }}><SeletorPlano valor={destino} mudar={setDestino} tipo={tipo} vazio="Classificar em…" /></div>
          <button className="botao pequeno" disabled={!destino || classificar.isPending} onClick={() => classificar.mutate()}>Classificar</button>
          <button className="botao claro pequeno" onClick={() => setMarcados([])}>Desmarcar</button>
          {pode('financeiro', 'excluir') && aba !== 'pagos' && <button className="botao claro pequeno perigo" disabled={excluir.isPending} onClick={() => pedirExclusao({ ids: marcados }, `Excluir os ${marcados.length} lançamento(s) marcado(s)? Só saem os que estão em aberto.`)}>Excluir marcados</button>}
          {tipo === 'receber' && aba !== 'pagos' && pode('cobranca', 'excluir') && (
            <button className="botao claro pequeno" disabled={enviarWide.isPending} onClick={() => window.confirm(`Enviar ${marcados.length} conta(s) marcada(s) para a Wide Cobranças? A Wide passa a cobrar (e pode protestar); elas saem da trilha de cobrança daqui.`) && enviarWide.mutate()}>
              {enviarWide.isPending ? 'Enviando…' : 'Enviar para cobrança (Wide)'}
            </button>
          )}
          {classificar.error && <Erro erro={classificar.error} />}
          {excluir.error && <Erro erro={excluir.error} />}
          {enviarWide.error && <Erro erro={enviarWide.error} />}
        </div>
      )}
      {enviarWide.data && (
        <div className={`aviso ${enviarWide.data.pessoas ? 'ok' : ''}`} style={{ marginBottom: 12 }}>
          {enviarWide.data.pessoas ? <>✓ Enviado à Wide Cobranças: {enviarWide.data.pessoas} pessoa(s), {enviarWide.data.titulos} conta(s), {reais(enviarWide.data.total)}. Acompanhe em Cobrança › Wide Cobranças.</> : <>Nenhuma conta enviada.</>}
          {enviarWide.data.semEndereco.length > 0 && <div>Sem endereço completo (a Wide cobra, mas não consegue protestar): {enviarWide.data.semEndereco.join(', ')}.</div>}
          {enviarWide.data.fora.length > 0 && <div>Ficaram de fora: {enviarWide.data.fora.slice(0, 12).map((x) => `${x.descricao} — ${x.motivo}`).join('; ')}{enviarWide.data.fora.length > 12 ? ` e mais ${enviarWide.data.fora.length - 12}` : ''}.</div>}
        </div>
      )}
      {aba !== 'pagos' && pode('financeiro', 'editar') && (
        <div className="busca">
          <select value={contaId} onChange={(e) => setContaId(e.target.value)}><option value="">Conta para as baixas…</option>{contas.data?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
          <span className="muted" style={{ alignSelf: 'center' }}>Boleto e Pix são gerados no Asaas; quando a pessoa paga, o título baixa sozinho (e o sistema confere com o Asaas a cada 3 horas).</span>
          {tipo === 'receber' && <button className="botao claro pequeno" disabled={conciliar.isPending} onClick={() => conciliar.mutate()}>{conciliar.isPending ? 'Conferindo com o Asaas…' : 'Conferir pagamentos no Asaas agora'}</button>}
          {conciliar.data && <span className={conciliar.data.baixados ? 'aviso ok' : 'muted'} style={{ margin: 0 }}>{conciliar.data.baixados ? `✓ ${conciliar.data.baixados} pago(s) no Asaas baixado(s): ${conciliar.data.itens.map((i) => `${i.descricao} (${reais(i.valor)})`).join(', ')}` : `Conferidos ${conciliar.data.conferidos} boleto(s)/Pix em aberto: nenhum pago no Asaas.`}{conciliar.data.erros ? ` ${conciliar.data.erros} não responderam.` : ''}</span>}
          {conciliar.error && <Erro erro={conciliar.error} />}
        </div>
      )}
      {acao.error && <Erro erro={acao.error} />}
      {comprovante && <ComprovantePagamento key={comprovante} tituloId={comprovante} titulo="Baixa feita. Comprovante de pagamento" fechar={() => setComprovante(null)} />}
      {baixa && <BaixarTitulo titulo={baixa} contas={contas.data ?? []} contaPadrao={contaId} fechar={() => setBaixa(null)} feito={(id) => { setBaixa(null); setComprovante(id); }} />}
      {cobranca && (
        <div className="aviso ok" style={{ marginBottom: 12 }}>
          {cobranca.tipo === 'PIX' ? 'Pix' : 'Boleto'} emitido para <b>{cobranca.t.pessoa}</b>, vencimento {data(cobranca.vencimento)}. <a href={cobranca.url} target="_blank" rel="noreferrer">Abrir link de pagamento</a>
          {cobranca.pixCopiaCola && <> · <button className="botao claro pequeno" onClick={async () => { try { await navigator.clipboard.writeText(cobranca.pixCopiaCola); } catch { window.prompt('Pix copia e cola:', cobranca.pixCopiaCola); } }}>Copiar Pix copia e cola</button></>}
          <div className="flex" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
            {cobranca.url && <ConversaCobranca pessoaId={cobranca.t.pessoaId} url={cobranca.url} valor={cobranca.t.valor} vencimento={cobranca.vencimento} tipo={cobranca.tipo} />}
            <button className="botao claro pequeno" onClick={() => setCobranca(null)}>Fechar</button>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>O link fica guardado na ficha da pessoa (aba Financeiro), com a situação.</div>
        </div>
      )}
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : q.data!.itens.length === 0 ? <div className="cartao vazio">Nada nesta aba.</div> : (
        <table className="tabela">
          <thead><tr>{pode('financeiro', 'editar') && <th style={{ width: 28 }}><input type="checkbox" aria-label="Marcar todos" checked={marcados.length > 0 && linhas.every((t) => marcados.includes(t.id))} onChange={(e) => setMarcados(e.target.checked ? linhas.map((t) => t.id) : [])} /></th>}<th>Vencimento</th><th>Descrição</th><th>Conta do plano</th><th>{tipo === 'receber' ? 'Quem paga' : 'Fornecedor'}</th><th>Forma</th><th className="num">Valor</th><th>Situação</th><th>{tab.ativo && <button className="link" onClick={tab.limpar}>Limpar filtros</button>}</th></tr>
            <LinhaFiltro celulas={[...(pode('financeiro', 'editar') ? [null] : []), 'Vencimento', 'Descrição', 'Conta', 'Pessoa', 'Forma', 'Valor', 'Situação', null]} filtro={tab.filtro} setFiltro={tab.setFiltro} ordem={tab.ordem} ordenar={tab.ordenar} />
          </thead>
          <tbody>
            {linhas.length === 0 && <tr><td colSpan={9} className="muted">Nenhum lançamento com esses filtros.</td></tr>}
            {linhas.map((t) => (
              <tr key={t.id}>
                {pode('financeiro', 'editar') && <td><input type="checkbox" aria-label={`Marcar ${t.descricao}`} checked={marcados.includes(t.id)} onChange={() => setMarcados((m) => (m.includes(t.id) ? m.filter((x) => x !== t.id) : [...m, t.id]))} /></td>}
                <td>{data(t.vencimento)}</td>
                <td>{t.descricao}{t.centroCusto && <> <span className="etiqueta neutra" title="Centro de custo">Evento: {t.centroCusto}</span></>}</td>
                <td>
                  {t.planoNome ? <span title={t.planoCodigo}>{t.planoNome}</span> : <span className="etiqueta alerta">Sem conta</span>}
                  {pode('financeiro', 'editar') && <> <button className="botao claro pequeno" onClick={() => setEditando(t)}>Editar</button></>}
                </td>
                <td>
                  {t.pessoaId ? <Link to={`/rede/${t.pessoaId}`}>{t.pessoa}</Link> : ['debito', 'credito'].includes(t.formaPagamento) ? 'Maquininha' : '—'}
                  {!t.pessoaId && ['aberto', 'protestado'].includes(t.status) && !t.cobrancaUrl && pode('financeiro', 'editar') && (
                    ligando === t.id ? <LigarPessoa tituloId={t.id} sugestao={sugestaoDe(t.descricao)} fechar={() => setLigando(null)} /> : <> <button className="botao claro pequeno" onClick={() => setLigando(t.id)}>Ligar pessoa</button></>
                  )}
                </td>
                <td>{nomeForma(t.formaPagamento)}</td>
                <td className="num">{reais(t.valor)}</td>
                <td>{t.status === 'pago' ? <span className="etiqueta ok">Pago {data(t.pagoEm)}</span> : t.diasAtraso > 0 ? <span className="etiqueta erro">{t.diasAtraso} dias</span> : <span className="etiqueta alerta">A vencer</span>}</td>
                <td>
                  <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {t.cobrancaUrl && <a className="botao claro pequeno" href={t.cobrancaUrl} target="_blank" rel="noreferrer">{t.cobrancaTipo === 'PIX' ? 'Pix' : 'Boleto'}</a>}
                    {t.status === 'aberto' && tipo === 'receber' && t.pessoaId && !t.cobrancaUrl && !['debito', 'credito'].includes(t.formaPagamento) && pode('financeiro', 'editar') && (
                      <>
                        {emitindo?.t.id === t.id ? (
                          <EmitirCobranca titulo={t} tipo={emitindo!.tipo} fechar={() => setEmitindo(null)} aoEmitir={(r) => { const tipoE = emitindo!.tipo; setEmitindo(null); setCobranca({ ...r, t, tipo: tipoE, vencimento: r.vencimento }); window.scrollTo(0, 0); }} />
                        ) : (
                          <>
                            <button className="botao claro pequeno" onClick={() => setEmitindo({ t, tipo: 'PIX' })}>Gerar Pix</button>
                            <button className="botao claro pequeno" onClick={() => setEmitindo({ t, tipo: 'BOLETO' })}>Gerar boleto</button>
                          </>
                        )}
                      </>
                    )}
                    {t.status === 'aberto' && pode('financeiro', 'editar') && <button className="botao claro pequeno" onClick={() => setBaixa(t)}>Baixar</button>}
                    {t.status === 'aberto' && pode('financeiro', 'excluir') && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => pedirMotivo(t.id, 'cancelar')}>{t.totalParcelas > 1 ? 'Excluir esta parcela' : 'Excluir'}</button>}
                    {t.status === 'aberto' && t.totalParcelas > 1 && pode('financeiro', 'excluir') && <button className="botao claro pequeno" disabled={excluir.isPending} onClick={() => pedirExclusao({ todasParcelasDe: t.id }, `Excluir TODAS as parcelas em aberto de "${t.descricao.replace(/\s*\(\d+\/\d+\)\s*$/, '')}"? As já pagas ficam.`)}>Excluir todas as parcelas</button>}
                    {pode('financeiro', 'editar') && t.status !== 'cancelado' && <button className="botao claro pequeno" onClick={() => setEditando(t)}>Dados da conta</button>}
                    {t.status === 'pago' && <button className="botao claro pequeno" onClick={() => { setComprovante(t.id); window.scrollTo(0, 0); }}>Comprovante</button>}
                    {t.status === 'pago' && pode('financeiro', 'excluir') && !(t.cobrancaUrl && ['pix', 'boleto'].includes(t.formaPagamento)) && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => pedirMotivo(t.id, 'estornar')}>Estornar</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={pode('financeiro', 'editar') ? 6 : 5}>{tab.ativo ? <>Total filtrado ({linhas.length} de {q.data!.itens.length})</> : <>Total{q.data!.quantidade > q.data!.itens.length ? ` (${q.data!.quantidade} títulos; a lista mostra os ${q.data!.itens.length} primeiros, use a busca)` : ` (${q.data!.quantidade} títulos)`}</>}</td><td className="num">{reais(tab.ativo ? linhas.reduce((a, t) => a + t.valor, 0) : q.data!.total)}</td><td colSpan={2}></td></tr></tfoot>
        </table>
      )}
      </>}
      {novo && <Lancamento tipoInicial={tipo} contas={contas.data ?? []} fechar={() => setNovo(false)} />}
      {editando && <Lancamento titulo={editando} tipoInicial={tipo} contas={contas.data ?? []} fechar={() => setEditando(null)} />}
    </>
  );
}

const hojeISO = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

/** Lançamento novo (receita ou despesa, parcelado ou já pago) ou correção de um título que existe. */
export function Lancamento({ titulo, tipoInicial, contas, fechar, centroCustoInicial }: { titulo?: any; tipoInicial: 'receber' | 'pagar'; contas: any[]; fechar: () => void; centroCustoInicial?: string }) {
  const qc = useQueryClient();
  const empresas = useQuery({ queryKey: ['empresas'], queryFn: () => api<any[]>('/empresas') });
  const eventos = usarEventos();
  const visao = usarVisao();
  const [f, setF] = useState({
    centroCustoId: titulo?.centroCustoId ?? centroCustoInicial ?? '',
    tipo: tipoInicial, empresaId: visao, descricao: titulo?.descricao ?? '', planoContaId: titulo?.planoContaId ?? '', valor: titulo ? (titulo.valor / 100).toFixed(2).replace('.', ',') : '',
    vencimento: titulo?.vencimento ?? hojeISO(), parcelas: '1', formaPagamento: '', pago: false, pagoEm: hojeISO(), contaId: '',
    repetir: false, meses: '12', pessoaId: titulo?.pessoaId ?? '',
    observacao: titulo?.observacao ?? '', formaEdit: titulo?.formaPagamento ?? '', contaPaga: titulo?.contaId ?? '', pagoEmEdit: titulo?.pagoEm ?? '',
  });
  const [pessoaNome, setPessoaNome] = useState<string>(titulo?.pessoa ?? '');
  const podeTrocarPessoa = !!titulo && titulo.status === 'aberto' && !titulo.cobrancaUrl && (!titulo.origemTipo || String(titulo.origemTipo).startsWith('jueri') || !titulo.pessoaId);
  const fornecedores = useQuery({ queryKey: ['pessoas', 'fornecedor'], queryFn: () => api<{ itens: { id: string; nome: string }[] }>('/pessoas?tipo=fornecedor&limite=500').then((r) => r.itens).catch(() => []), enabled: !titulo && f.tipo === 'pagar', staleTime: 60_000 });
  const travado = !!titulo && (titulo.status !== 'aberto' || !!titulo.cobrancaUrl);
  const salvar = useMutation({
    mutationFn: () => titulo
      ? api(`/financeiro/titulos/${titulo.id}`, { metodo: 'PATCH', corpo: { descricao: f.descricao, planoContaId: f.planoContaId || null, centroCustoId: f.centroCustoId || null, formaPagamento: f.formaEdit || null, observacao: f.observacao, ...(podeTrocarPessoa && f.pessoaId !== (titulo.pessoaId ?? '') ? { pessoaId: f.pessoaId || null } : {}), ...(titulo.status === 'pago' ? { contaId: f.contaPaga || null, ...(f.pagoEmEdit ? { pagoEm: f.pagoEmEdit } : {}) } : {}), ...(travado ? {} : { vencimento: f.vencimento, ...(titulo.origemTipo && !String(titulo.origemTipo).startsWith('jueri') ? {} : { valor: paraCentavos(f.valor) }) }) } })
      : api('/financeiro/titulos', { corpo: { empresaId: eventos.data?.find((e) => e.id === f.centroCustoId)?.empresaId || f.empresaId || empresas.data?.[0]?.id, tipo: f.tipo, descricao: f.descricao, planoContaId: f.planoContaId || null, centroCustoId: f.centroCustoId || null, valor: paraCentavos(f.valor), vencimento: f.pago ? f.pagoEm : f.vencimento, parcelas: f.pago || f.repetir ? 1 : Number(f.parcelas) || 1, repetirMeses: !f.pago && f.repetir ? Number(f.meses) || 12 : null, pessoaId: f.pessoaId || null, formaPagamento: f.formaPagamento || null, ...(f.pago ? { pagoEm: f.pagoEm, contaId: f.contaId || null } : {}) } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['contas'] }); qc.invalidateQueries({ queryKey: ['dre'] }); qc.invalidateQueries({ queryKey: ['plano-contas'] }); qc.invalidateQueries({ queryKey: ['eventos-resultado'] }); fechar(); },
  });
  const erros = camposComErro(salvar.error);
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="cartao modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
        <h3 style={{ marginTop: 0 }}>{titulo ? 'Dados da conta' : 'Novo lançamento'}</h3>
        {titulo && (
          <p className="muted" style={{ marginTop: -6 }}>
            Lançado em {data(String(titulo.criadoEm ?? '').slice(0, 10))}{titulo.totalParcelas > 1 ? ` · parcela ${titulo.parcela} de ${titulo.totalParcelas}` : ' · única'}
            {titulo.status === 'pago' ? ` · pago em ${data(titulo.pagoEm)} (${reais(titulo.valorPago ?? titulo.valor)})` : ''}
          </p>
        )}
        <div className="form" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {!titulo && (
            <Campo rotulo="Tipo">
              <select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value as 'receber' | 'pagar', planoContaId: '' })}>
                <option value="pagar">Despesa (a pagar)</option>
                <option value="receber">Receita (a receber)</option>
              </select>
            </Campo>
          )}
          {!titulo && (empresas.data?.length ?? 0) > 1 && (
            <Campo rotulo="Empresa" erro={erros.empresaId}><select value={f.empresaId || empresas.data?.[0]?.id} onChange={(e) => setF({ ...f, empresaId: e.target.value })}>{empresas.data?.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}</select></Campo>
          )}
          <Campo rotulo="Descrição" erro={erros.descricao} className="l2"><input autoFocus maxLength={200} value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder={f.tipo === 'pagar' ? 'Ex.: Aluguel da matriz · novembro' : 'Ex.: Conserto de colar'} /></Campo>
          <Campo rotulo="Conta do plano de contas" erro={erros.planoContaId} className="l2" ajuda="É o que define em que linha da DRE o lançamento aparece."><SeletorPlano valor={f.planoContaId} mudar={(id) => setF({ ...f, planoContaId: id })} tipo={titulo ? titulo.tipo ?? tipoInicial : f.tipo} /></Campo>
          {(eventos.data?.length ?? 0) > 0 && (
            <Campo rotulo="Evento (centro de custo)" erro={erros.centroCustoId} className="l2" ajuda="Despesa ou receita de um evento entra no resultado dele (Lojas e eventos › Eventos).">
              <select value={f.centroCustoId} onChange={(e) => { const ev = eventos.data?.find((x) => x.id === e.target.value); setF({ ...f, centroCustoId: e.target.value, ...(ev?.empresaId && !titulo ? { empresaId: ev.empresaId } : {}) }); }}>
                <option value="">Nenhum (operação normal)</option>
                {eventos.data!.filter((e) => e.ativo || e.id === f.centroCustoId).map((e) => <option key={e.id} value={e.id}>{e.nome}{e.inicio ? ` · ${e.inicio.slice(8, 10)}/${e.inicio.slice(5, 7)}` : ''}</option>)}
              </select>
            </Campo>
          )}
          <Campo rotulo="Valor (R$)" erro={erros.valor} ajuda={titulo?.origemTipo && !String(titulo.origemTipo).startsWith('jueri') ? 'Veio de uma venda, acerto ou acordo: não muda aqui.' : travado ? (titulo.cobrancaUrl ? 'Já tem boleto/Pix emitido: emita a 2ª via pela Cobrança.' : 'Só dá para mudar o valor de conta em aberto.') : undefined}><input inputMode="decimal" disabled={travado || (!!titulo?.origemTipo && !String(titulo.origemTipo).startsWith('jueri'))} value={f.valor} onChange={(e) => setF({ ...f, valor: e.target.value })} placeholder="0,00" /></Campo>
          {!f.pago && <Campo rotulo="Vencimento" erro={erros.vencimento}><input type="date" disabled={travado} value={f.vencimento} onChange={(e) => setF({ ...f, vencimento: e.target.value })} /></Campo>}
          {!titulo && !f.pago && !f.repetir && <Campo rotulo="Parcelas" erro={erros.parcelas} ajuda="Divide o valor, uma por mês, a partir do vencimento."><input type="number" min={1} max={48} value={f.parcelas} onChange={(e) => setF({ ...f, parcelas: e.target.value })} /></Campo>}
          {!titulo && !f.pago && f.repetir && <Campo rotulo="Por quantos meses" erro={erros.repetirMeses} ajuda="O mesmo valor todo mês, no mesmo dia."><input type="number" min={2} max={36} value={f.meses} onChange={(e) => setF({ ...f, meses: e.target.value })} /></Campo>}
          {!titulo && !f.pago && <label className="check l2"><input type="checkbox" checked={f.repetir} onChange={(e) => setF({ ...f, repetir: e.target.checked, parcelas: '1' })} /> Repetir todo mês (conta fixa: aluguel, prestador, mensalidade)</label>}
          {!titulo && f.tipo === 'pagar' && (
            <Campo rotulo="Fornecedor / prestador" className="l2" ajuda="Cadastre em Cadastros › Fornecedores se ainda não existir.">
              <select value={f.pessoaId} onChange={(e) => setF({ ...f, pessoaId: e.target.value })}><option value="">Nenhum</option>{fornecedores.data?.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}</select>
            </Campo>
          )}
          {titulo && (
            <Campo rotulo="Forma de pagamento" erro={erros.formaPagamento} ajuda="Finalizou como promissória e ela pagou de outro jeito? Troque aqui, mesmo depois de pago.">
              <select value={f.formaEdit} onChange={(e) => setF({ ...f, formaEdit: e.target.value })}>
                <option value="">Não informada</option>
                {opcoesForma(f.formaEdit).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
              </select>
            </Campo>
          )}
          {titulo && (
            <Campo rotulo={titulo.tipo === 'pagar' ? 'Fornecedor' : 'Contato'} className="l2" ajuda={podeTrocarPessoa ? undefined : titulo.status !== 'aberto' ? 'Título já baixado: o contato não muda.' : titulo.cobrancaUrl ? 'Tem boleto/Pix emitido: não troca o contato.' : 'Veio de uma venda, acerto ou acordo: o contato não muda aqui.'}>
              {podeTrocarPessoa ? <EscolherPessoa nome={pessoaNome} escolher={(id, nome) => { setF({ ...f, pessoaId: id }); setPessoaNome(nome); }} tipo={titulo.tipo} /> : <input disabled value={pessoaNome || '—'} />}
            </Campo>
          )}
          {titulo?.status === 'pago' && <>
            <Campo rotulo="Data do pagamento" erro={erros.pagoEm}><input type="date" max={hojeISO()} value={f.pagoEmEdit} onChange={(e) => setF({ ...f, pagoEmEdit: e.target.value })} /></Campo>
            <Campo rotulo="Conta bancária" erro={erros.contaId}><select value={f.contaPaga} onChange={(e) => setF({ ...f, contaPaga: e.target.value })}><option value="">—</option>{contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></Campo>
            {(titulo.desconto || titulo.acrescimo || titulo.jurosMulta || titulo.tarifa) ? <p className="muted l2" style={{ margin: 0 }}>Na baixa: {[titulo.desconto && `desconto ${reais(titulo.desconto)}`, titulo.acrescimo && `acréscimo ${reais(titulo.acrescimo)}`, titulo.jurosMulta && `juros e multa ${reais(titulo.jurosMulta)}`, titulo.tarifa && `tarifa ${reais(titulo.tarifa)}`].filter(Boolean).join(' · ')}</p> : null}
          </>}
          {titulo && <Campo rotulo="Observação" className="l2"><textarea rows={3} maxLength={1000} value={f.observacao} onChange={(e) => setF({ ...f, observacao: e.target.value })} /></Campo>}
          {!titulo && <label className="check l2"><input type="checkbox" checked={f.pago} onChange={(e) => setF({ ...f, pago: e.target.checked })} /> {f.tipo === 'pagar' ? 'Já foi paga' : 'Já foi recebida'}</label>}
          {!titulo && f.pago && <>
            <Campo rotulo={f.tipo === 'pagar' ? 'Paga em' : 'Recebida em'} erro={erros.pagoEm}><input type="date" max={hojeISO()} value={f.pagoEm} onChange={(e) => setF({ ...f, pagoEm: e.target.value })} /></Campo>
            <Campo rotulo="Conta bancária ou caixa" erro={erros.contaId}><select value={f.contaId} onChange={(e) => setF({ ...f, contaId: e.target.value })}><option value="">Escolha…</option>{contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></Campo>
          </>}
        </div>
        {travado && <p className="muted">Este título está {titulo.status === 'aberto' ? 'com boleto ou Pix emitido' : titulo.status}: valor e vencimento não mudam aqui (a forma de pagamento, a observação e a conta do plano mudam).</p>}
        {salvar.error && <Erro erro={salvar.error} />}
        <div className="flex" style={{ marginTop: 12 }}>
          <button className="botao" disabled={salvar.isPending || f.descricao.trim().length < 2 || (!titulo && (!f.valor || (f.pago && !f.contaId)))} onClick={() => salvar.mutate()}>Salvar</button>
          <button className="botao claro" onClick={fechar}>Voltar</button>
        </div>
      </div>
    </div>
  );
}

/** Nome do contato que veio do Jueri no fim da descrição ("… · Maria da Silva"). */
function sugestaoDe(descricao: string) {
  const i = descricao.lastIndexOf(' · ');
  return i >= 0 ? descricao.slice(i + 3).replace(/\s*\(saldo após pagamento parcial\)$/, '').trim() : '';
}

/** Procura a revendedora ou cliente e liga ao título. */
function LigarPessoa({ tituloId, sugestao, fechar }: { tituloId: string; sugestao: string; fechar: () => void }) {
  const qc = useQueryClient();
  const [busca, setBusca] = useState(sugestao);
  const termo = busca.trim();
  const achadas = useQuery({
    queryKey: ['ligar-pessoa', termo],
    enabled: termo.length >= 2,
    queryFn: async () => {
      const [r, c] = await Promise.all(['representante', 'cliente'].map((tipo) => api<{ itens: any[] }>(`/pessoas?tipo=${tipo}&busca=${encodeURIComponent(termo)}`).catch(() => ({ itens: [] }))));
      return [...r.itens.map((p) => ({ ...p, tipoNome: 'revendedora' })), ...c.itens.map((p) => ({ ...p, tipoNome: 'cliente' }))].slice(0, 8);
    },
  });
  const ligar = useMutation({
    mutationFn: (pessoaId: string) => api(`/financeiro/titulos/${tituloId}/pessoa`, { corpo: { pessoaId } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['titulos'] }); fechar(); },
  });
  return (
    <div className="coluna" style={{ gap: 4, marginTop: 6, minWidth: 240 }}>
      <input autoFocus placeholder="Nome, CPF ou telefone" value={busca} onChange={(e) => setBusca(e.target.value)} />
      {achadas.data?.map((p) => (
        <button key={p.id} className="botao claro pequeno" style={{ justifyContent: 'flex-start' }} disabled={ligar.isPending} onClick={() => ligar.mutate(p.id)}>
          {p.nome} <span className="muted">· {p.tipoNome}{p.cidade ? ` · ${p.cidade}` : ''}</span>
        </button>
      ))}
      {termo.length >= 2 && achadas.data?.length === 0 && <span className="muted">Ninguém com esse nome.</span>}
      {ligar.error && <Erro erro={ligar.error} />}
      <button className="botao claro pequeno" onClick={fechar}>Voltar</button>
    </div>
  );
}

interface ResumoCarteira {
  normal: { aVencer: number; aVencerN: number; vencido: number; vencidoN: number; protestado: number; protestadoN: number; total: number };
  renegociado: { transferido: number; transferidoN: number; acordosAtivos: number; valorAcordos: number; recebido: number; aVencer: number; aVencerN: number; vencido: number; vencidoN: number; protestado: number; protestadoN: number; total: number };
  consolidado: { aVencer: number; vencido: number; protestado: number; total: number };
}

/** Carteira a receber em três blocos: o normal, o renegociado (chance menor de receber) e o consolidado. */
function ResumoReceber({ visao, irPara }: { visao: string; irPara: (aba: 'abertos' | 'vencidos' | 'renegociados', situacao?: string) => void }) {
  const q = useQuery({ queryKey: ['titulos', 'resumo-receber', visao], queryFn: () => api<ResumoCarteira>(`/financeiro/receber/resumo${visao ? `?empresaId=${visao}` : ''}`) });
  if (!q.data) return null;
  const { normal: n, renegociado: r, consolidado: c } = q.data;
  const pct = (v: number, t: number) => (t ? ` · ${Math.round((v / t) * 100)}%` : '');
  const linha = (rotulo: string, valor: number, qtd: number | null, cor?: string, acao?: () => void) => (
    <div className="resumo-linha" style={{ cursor: acao ? 'pointer' : undefined }} onClick={acao}>
      <span>{rotulo}{qtd !== null ? <span className="muted"> ({qtd})</span> : null}</span>
      <b style={{ color: cor }}>{reais(valor)}</b>
    </div>
  );
  return (
    <div className="grade" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', marginBottom: 14, alignItems: 'start' }}>
      <div className="cartao">
        <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: 1 }}>A receber (normal)</div>
        <div style={{ fontSize: 24, fontWeight: 700, margin: '4px 0 8px' }}>{reais(n.total)}</div>
        {linha('A vencer', n.aVencer, n.aVencerN, undefined, () => irPara('abertos'))}
        {linha('Vencido', n.vencido, n.vencidoN, n.vencido ? 'var(--erro)' : undefined, () => irPara('vencidos'))}
        {linha('Protestado', n.protestado, n.protestadoN)}
      </div>
      <div className="cartao" style={{ borderLeft: '4px solid var(--dourado)' }}>
        <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: 1 }}>Renegociado <span style={{ textTransform: 'none' }}>(chance menor de receber)</span></div>
        <div style={{ fontSize: 24, fontWeight: 700, margin: '4px 0 8px' }}>{reais(r.total)} <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>a receber dos acordos</span></div>
        {linha('Transferido para renegociação', r.transferido, r.transferidoN, undefined, () => irPara('renegociados', 'originais'))}
        <div className="muted" style={{ fontSize: 12, margin: '-2px 0 6px' }}>{r.acordosAtivos} acordo(s) ativo(s) somando {reais(r.valorAcordos)} · já recebido {reais(r.recebido)}</div>
        {linha('A vencer', r.aVencer, r.aVencerN, undefined, () => irPara('renegociados', 'avencer'))}
        {linha('Vencido', r.vencido, r.vencidoN, r.vencido ? 'var(--erro)' : undefined, () => irPara('renegociados', 'vencido'))}
        {linha('Protestado', r.protestado, r.protestadoN, undefined, () => irPara('renegociados', 'protestado'))}
      </div>
      <div className="cartao" style={{ background: 'var(--marrom, #5c4a3c)', color: '#faf6ef' }}>
        <div style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: 1, opacity: 0.8 }}>Consolidado</div>
        <div style={{ fontSize: 24, fontWeight: 700, margin: '4px 0 8px' }}>{reais(c.total)}</div>
        <div className="resumo-linha"><span>A vencer</span><b>{reais(c.aVencer)}{pct(c.aVencer, c.total)}</b></div>
        <div className="resumo-linha"><span>Vencido</span><b>{reais(c.vencido)}{pct(c.vencido, c.total)}</b></div>
        <div className="resumo-linha"><span>Protestado</span><b>{reais(c.protestado)}{pct(c.protestado, c.total)}</b></div>
        <div className="resumo-linha" style={{ opacity: 0.85 }}><span>Sendo renegociado</span><b>{reais(r.total)}{pct(r.total, c.total)}</b></div>
      </div>
    </div>
  );
}

/** Formas de pagamento de um título (as mesmas do Jueri). */
export const FORMAS_TITULO: [string, string][] = [
  ['promissoria', 'Promissória'], ['pix', 'Pix'], ['boleto', 'Boleto'], ['dinheiro', 'Dinheiro'], ['debito', 'Cartão de débito'], ['credito', 'Cartão de crédito'],
  ['cartao', 'Cartão'], ['deposito', 'Depósito/transferência'], ['transferencia', 'Transferência'], ['cheque', 'Cheque'], ['debito_em_conta', 'Débito em conta'], ['acordo', 'Acordo'], ['cartorio', 'Cartório'],
];
export const nomeForma = (f?: string | null) => (f ? FORMAS_TITULO.find(([k]) => k === f)?.[1] ?? f : '—');
const opcoesForma = (atual: string) => (atual && !FORMAS_TITULO.some(([k]) => k === atual) ? [...FORMAS_TITULO, [atual, atual] as [string, string]] : FORMAS_TITULO);

/** Busca a revendedora, cliente ou fornecedor para o contato do título. */
function EscolherPessoa({ nome, escolher, tipo }: { nome: string; escolher: (id: string, nome: string) => void; tipo: string }) {
  const [busca, setBusca] = useState('');
  const [aberto, setAberto] = useState(false);
  const termo = busca.trim();
  const achadas = useQuery({
    queryKey: ['escolher-pessoa', tipo, termo],
    enabled: aberto && termo.length >= 2,
    queryFn: async () => {
      const tipos = tipo === 'pagar' ? ['fornecedor'] : ['representante', 'cliente'];
      const rs = await Promise.all(tipos.map((t) => api<{ itens: any[] }>(`/pessoas?tipo=${t}&busca=${encodeURIComponent(termo)}`).catch(() => ({ itens: [] }))));
      return rs.flatMap((r, i) => r.itens.map((p) => ({ ...p, tipoNome: tipos[i] === 'representante' ? 'revendedora' : tipos[i] }))).slice(0, 8);
    },
  });
  if (!aberto) return <div className="flex"><input disabled value={nome || '—'} /><button type="button" className="botao claro pequeno" onClick={() => setAberto(true)}>Trocar</button></div>;
  return (
    <div className="coluna" style={{ gap: 4 }}>
      <input autoFocus placeholder="Nome, CPF ou telefone" value={busca} onChange={(e) => setBusca(e.target.value)} />
      {achadas.data?.map((p) => (
        <button type="button" key={p.id} className="botao claro pequeno" style={{ justifyContent: 'flex-start' }} onClick={() => { escolher(p.id, p.nome); setAberto(false); setBusca(''); }}>
          {p.nome} <span className="muted">· {p.tipoNome}{p.cidade ? ` · ${p.cidade}` : ''}</span>
        </button>
      ))}
      {termo.length >= 2 && achadas.data?.length === 0 && <span className="muted">Ninguém com esse nome.</span>}
      <button type="button" className="botao claro pequeno" onClick={() => setAberto(false)}>Voltar</button>
    </div>
  );
}

/** Baixa do título (como no Jueri): desconto, acréscimo, tarifa, juros e multa, conta, data, valor pago e observação. */
function BaixarTitulo({ titulo, contas, contaPadrao, fechar, feito }: { titulo: any; contas: any[]; contaPadrao: string; fechar: () => void; feito: (id: string) => void }) {
  const qc = useQueryClient();
  const txt = (c?: number | null) => (c ? (c / 100).toFixed(2).replace('.', ',') : '');
  const [f, setF] = useState({ desconto: '', acrescimo: '', tarifa: '', jurosMulta: '', contaId: contaPadrao || contas[0]?.id || '', pagoEm: hojeISO(), formaPagamento: titulo.formaPagamento && titulo.formaPagamento !== 'promissoria' ? titulo.formaPagamento : '', valorPago: txt(titulo.valor), observacao: titulo.observacao ?? '', quitar: false });
  const c = (v: string) => (v.trim() ? paraCentavos(v) : 0);
  const devido = titulo.valor - c(f.desconto) + c(f.acrescimo) + c(f.jurosMulta);
  const pago = f.valorPago.trim() ? paraCentavos(f.valorPago) : devido;
  const recalcular = () => setF((x) => ({ ...x, valorPago: txt(titulo.valor - c(x.desconto) + c(x.acrescimo) + c(x.jurosMulta)) || '0,00' }));
  const baixar = useMutation({
    mutationFn: () => api(`/financeiro/titulos/${titulo.id}/baixar`, { corpo: { contaId: f.contaId || null, pagoEm: f.pagoEm || undefined, valorPago: pago, desconto: c(f.desconto) || undefined, acrescimo: c(f.acrescimo) || undefined, tarifa: c(f.tarifa) || undefined, jurosMulta: c(f.jurosMulta) || undefined, formaPagamento: f.formaPagamento || undefined, observacao: f.observacao, quitarComDesconto: f.quitar } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['contas'] }); feito(titulo.id); },
  });
  const erros = camposComErro(baixar.error);
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="cartao modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760 }}>
        <h3 style={{ marginTop: 0 }}>Dados da conta</h3>
        <div className="grade g2" style={{ marginBottom: 12 }}>
          <div><b>Descrição:</b> {titulo.descricao}</div>
          <div><b>Valor a pagar:</b> {reais(titulo.valor)}</div>
          <div><b>Contato:</b> {titulo.pessoa ?? '—'}</div>
          <div><b>Data de vencimento:</b> {data(titulo.vencimento)}{titulo.diasAtraso > 0 ? <span className="etiqueta erro" style={{ marginLeft: 6 }}>{titulo.diasAtraso} dias</span> : null}</div>
        </div>
        <div className="secao">Dados do recebimento</div>
        <div className="form" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
          <Campo rotulo="Desconto (R$)" erro={erros.desconto}><input inputMode="decimal" placeholder="0,00" value={f.desconto} onChange={(e) => setF({ ...f, desconto: e.target.value })} /></Campo>
          <Campo rotulo="Acréscimo (R$)" erro={erros.acrescimo}><input inputMode="decimal" placeholder="0,00" value={f.acrescimo} onChange={(e) => setF({ ...f, acrescimo: e.target.value })} /></Campo>
          <Campo rotulo="Valor da tarifa (R$)" erro={erros.tarifa} ajuda={c(f.tarifa) > 0 && titulo.tipo === 'receber' ? `Cai na conta ${reais(pago - c(f.tarifa))}: a taxa sai do saldo e entra como despesa.` : 'Taxa do banco ou maquininha: vira despesa e sai do saldo da conta.'}><input inputMode="decimal" placeholder="0,00" value={f.tarifa} onChange={(e) => setF({ ...f, tarifa: e.target.value })} /></Campo>
          <Campo rotulo="Juros e multa (R$)" erro={erros.jurosMulta}><input inputMode="decimal" placeholder="0,00" value={f.jurosMulta} onChange={(e) => setF({ ...f, jurosMulta: e.target.value })} /></Campo>
          <Campo rotulo="Conta bancária" erro={erros.contaId}><select value={f.contaId} onChange={(e) => setF({ ...f, contaId: e.target.value })}><option value="">Escolha…</option>{contas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select></Campo>
          <Campo rotulo="Data de pagamento" erro={erros.pagoEm} ajuda={titulo.vencimento && titulo.vencimento < hojeISO() && f.pagoEm !== titulo.vencimento ? <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => setF({ ...f, pagoEm: titulo.vencimento })}>Recebeu no dia {data(titulo.vencimento)}? Usar esta data</button> : f.pagoEm === hojeISO() ? 'Hoje. Mude se recebeu em outro dia.' : undefined}><input type="date" max={hojeISO()} value={f.pagoEm} onChange={(e) => setF({ ...f, pagoEm: e.target.value })} /></Campo>
          <Campo rotulo="Forma de pagamento" erro={erros.formaPagamento}>
            <select value={f.formaPagamento} onChange={(e) => setF({ ...f, formaPagamento: e.target.value })}><option value="">{titulo.formaPagamento ? `Manter (${nomeForma(titulo.formaPagamento)})` : 'Não informada'}</option>{FORMAS_TITULO.filter(([k]) => k !== 'promissoria').map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
          </Campo>
          <Campo rotulo="Valor pago (R$)" erro={erros.valorPago} ajuda={`Devido: ${reais(devido)}`}>
            <div className="flex" style={{ gap: 4 }}>
              <button type="button" className="botao claro pequeno" title="Calcular: valor − desconto + acréscimo + juros e multa" onClick={recalcular}>🧮</button>
              <input inputMode="decimal" value={f.valorPago} onChange={(e) => setF({ ...f, valorPago: e.target.value })} />
            </div>
          </Campo>
          {pago < devido && (
            <label className="check" style={{ gridColumn: '1 / -1' }}><input type="checkbox" checked={f.quitar} onChange={(e) => setF({ ...f, quitar: e.target.checked })} /> Dar o restante como desconto (sem isso, abre um título com o saldo de {reais(devido - pago)})</label>
          )}
          <Campo rotulo="Observação" erro={erros.observacao} className="linha-toda"><textarea rows={3} maxLength={1000} value={f.observacao} onChange={(e) => setF({ ...f, observacao: e.target.value })} /></Campo>
        </div>
        {baixar.error && <Erro erro={baixar.error} />}
        <div className="flex" style={{ marginTop: 12 }}>
          <button className="botao" disabled={baixar.isPending || !f.contaId} onClick={() => baixar.mutate()}>{baixar.isPending ? 'Salvando…' : 'Salvar baixa'}</button>
          <button className="botao claro" onClick={fechar}>Voltar</button>
        </div>
      </div>
    </div>
  );
}
