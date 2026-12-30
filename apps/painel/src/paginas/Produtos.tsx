import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi, pode } from '../api';
import { centavosParaTexto, paraCentavos, pct, reais } from '../formato';
import { Campo, Carregando, Erro, Topo } from '../componentes/ui';
import { BuscaPorFoto, FotosProduto, usarIa } from '../componentes/ia';
import { FotoPeca, LinhaFiltro } from '../componentes/Peca';
import { BotaoExportar } from '../componentes/BotaoExportar';
import type { ColunaExport } from '../componentes/Exportar';


const COLUNAS_EXPORT_PRODUTO: ColunaExport<any>[] = [
  { titulo: 'Código de barras', valor: (p) => p.codigoBarras },
  { titulo: 'Referência', valor: (p) => p.referencia },
  { titulo: 'Descrição', valor: (p) => p.descricao },
  { titulo: 'Categoria', valor: (p) => p.categoria },
  { titulo: 'Cor', valor: (p) => p.cor },
  { titulo: 'Tamanho', valor: (p) => p.tamanho },
  { titulo: 'Custo', tipo: 'centavos', valor: (p) => p.custo },
  { titulo: 'Preço', tipo: 'centavos', valor: (p) => p.preco },
  { titulo: 'Margem (%)', tipo: 'numero', valor: (p) => (p.preco ? Math.round(((p.preco - p.custo) * 1000) / p.preco) / 10 : null) },
  { titulo: 'Estoque', tipo: 'numero', valor: (p) => p.estoque },
  { titulo: 'Em maletas', tipo: 'numero', valor: (p) => p.emMaletas },
  { titulo: 'Situação', valor: (p) => (p.ativo ? 'Ativo' : 'Inativo') },
];

interface Linha { id: string; codigoBarras: string; referencia: string; descricao: string; categoria: string | null; cor: string | null; custo: number; preco: number; foto: string | null; estoque: number; emMaletas: number; ativo: boolean; exibeCatalogo: boolean }

export function Produtos() {
  const [params, setParams] = useSearchParams();
  const [busca, setBusca] = useState(params.get('busca') ?? '');
  const navegar = useNavigate();
  const cats = useQuery({ queryKey: ['categorias'], queryFn: () => api<{ id: string; nome: string; caminho: string }[]>('/produtos/categorias') });
  const q = useQuery({ queryKey: ['produtos', params.toString()], queryFn: () => api<{ itens: Linha[]; total: number; pagina: number; porPagina: number }>(`/produtos?${params.toString()}`), placeholderData: (anterior) => anterior });
  // Filtros das colunas vão para o servidor (valem para todos os produtos, não só a página da tela).
  const CAMPOS_FILTRO: Record<string, string> = { codigo: 'fCodigo', ref: 'fRef', descricao: 'fDescricao', categoria: 'fCategoria' };
  const [filtroCol, setFiltroCol] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(CAMPOS_FILTRO).map(([k, v]) => [k, params.get(v) ?? ''])));
  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams(params);
      let mudou = false;
      for (const [k, v] of Object.entries(CAMPOS_FILTRO)) {
        const novo = (filtroCol[k] ?? '').trim();
        if ((p.get(v) ?? '') !== novo) { mudou = true; novo ? p.set(v, novo) : p.delete(v); }
      }
      if (mudou) { p.delete('pagina'); setParams(p, { replace: true }); }
    }, 400);
    return () => clearTimeout(t);
  }, [filtroCol]); // eslint-disable-line react-hooks/exhaustive-deps
  const [precoMin, setPrecoMin] = useState(params.get('precoMin') ?? '');
  const [precoMax, setPrecoMax] = useState(params.get('precoMax') ?? '');
  const ia = usarIa();
  const qc = useQueryClient();
  const gestao = pode('configuracoes', 'editar');
  const editar = pode('produtos', 'editar');
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  useEffect(() => setMarcadas(new Set()), [params.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const paraMl = useMutation({ mutationFn: (ids: string[]) => api<{ alterados: number }>('/marketplace/ml/selecionar', { corpo: { ids, incluir: true } }) });
  const lote = useMutation({
    mutationFn: (d: { ids: string[]; catalogo?: boolean; ativo?: boolean }) => api<{ alteradas: number }>('/produtos/lote', { corpo: d }),
    onSuccess: () => { setMarcadas(new Set()); qc.invalidateQueries({ queryKey: ['produtos'] }); qc.invalidateQueries({ queryKey: ['catalogo-gestao'] }); },
  });
  /** Ação em todas as peças do filtro (todas as páginas), não só nas marcadas. */
  const loteFiltro = async (d: { catalogo?: boolean; ativo?: boolean }, texto: string) => {
    const total = q.data?.total ?? 0;
    if (!total || !window.confirm(`${texto} as ${total} peça(s) deste filtro (todas as páginas)?`)) return;
    const r = await api<{ itens: { id: string }[] }>(`/produtos?${params.toString()}&todos=1`);
    lote.mutate({ ids: r.itens.map((i) => i.id), ...d });
  };
  const setParam = (k: string, v: string) => { const p = new URLSearchParams(params); p.delete('pagina'); v ? p.set(k, v) : p.delete(k); setParams(p); };
  const itensTela = q.data?.itens ?? [];
  const todasMarcadas = itensTela.length > 0 && itensTela.every((i) => marcadas.has(i.id));
  const [porFoto, setPorFoto] = useState(false);
  const pagina = q.data?.pagina ?? 1;
  const porPagina = q.data?.porPagina ?? 50;
  const paginas = Math.max(1, Math.ceil((q.data?.total ?? 0) / porPagina));
  const todas = params.get('porPagina') === 'todas';
  const irPara = (n: number, pp?: number | 'todas') => { const p = new URLSearchParams(params); if (pp) { p.set('porPagina', String(pp)); n = 1; } n > 1 ? p.set('pagina', String(n)) : p.delete('pagina'); setParams(p); window.scrollTo({ top: 0 }); };
  const navegacao = q.data && q.data.total > 0 && (
    <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center', margin: '8px 0' }}>
      <span className="muted">Mostrando {(pagina - 1) * porPagina + 1}–{Math.min(pagina * porPagina, q.data.total)} de {q.data.total}</span>
      <span className="flex" style={{ gap: 6, alignItems: 'center' }}>
        <select value={todas ? 'todas' : porPagina} onChange={(e) => irPara(1, e.target.value === 'todas' ? 'todas' : Number(e.target.value))} aria-label="Produtos por página">{[50, 100, 200, 500].map((n) => <option key={n} value={n}>{n} por página</option>)}<option value="todas">Todas</option></select>
        <button className="botao claro pequeno" disabled={pagina <= 1} onClick={() => irPara(1)}>«</button>
        <button className="botao claro pequeno" disabled={pagina <= 1} onClick={() => irPara(pagina - 1)}>‹ Anterior</button>
        <span>Página {pagina} de {paginas}</span>
        <button className="botao claro pequeno" disabled={pagina >= paginas} onClick={() => irPara(pagina + 1)}>Próxima ›</button>
        <button className="botao claro pequeno" disabled={pagina >= paginas} onClick={() => irPara(paginas)}>»</button>
      </span>
    </div>
  );
  return (
    <>
      <Topo eb="Produtos" titulo="Produtos" sub={q.data ? `${q.data.total} produto(s) ${params.get('situacao') === 'inativos' ? 'inativos' : params.get('situacao') === 'todos' ? 'ativos e inativos' : 'ativos'}` : undefined} acoes={<><Link className="botao claro" to="/catalogo-gestao">Catálogo</Link><Link className="botao claro" to="/produtos/precificacao">Precificação</Link><Link className="botao claro" to="/produtos/mercado-livre">Mercado Livre</Link>{pode('produtos', 'criar') && <Link className="botao" to="/produtos/novo">Novo produto</Link>}</>} />
      <form className="busca" onSubmit={(e) => { e.preventDefault(); const p = new URLSearchParams(params); p.delete('pagina'); busca ? p.set('busca', busca) : p.delete('busca'); precoMin.trim() ? p.set('precoMin', precoMin.trim()) : p.delete('precoMin'); precoMax.trim() ? p.set('precoMax', precoMax.trim()) : p.delete('precoMax'); setParams(p); }}>
        <input placeholder="Descrição, referência ou código de barras" value={busca} onChange={(e) => setBusca(e.target.value)} autoFocus />
        <select value={params.get('categoriaId') ?? ''} onChange={(e) => { const p = new URLSearchParams(params); p.delete('pagina'); e.target.value ? p.set('categoriaId', e.target.value) : p.delete('categoriaId'); setParams(p); }}>
          <option value="">Todas as categorias</option>
          {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.caminho}</option>)}
        </select>
        <select value={params.get('situacao') ?? ''} onChange={(e) => { const p = new URLSearchParams(params); p.delete('pagina'); e.target.value ? p.set('situacao', e.target.value) : p.delete('situacao'); setParams(p); }} aria-label="Situação">
          <option value="">Só ativos</option>
          <option value="inativos">Só inativos</option>
          <option value="todos">Ativos e inativos</option>
        </select>
        <select value={params.get('estoque') ?? ''} onChange={(e) => setParam('estoque', e.target.value)} aria-label="Estoque">
          <option value="">Com e sem estoque</option>
          <option value="com">Com estoque</option>
          <option value="sem">Sem estoque</option>
        </select>
        <select value={params.get('catalogo') ?? ''} onChange={(e) => setParam('catalogo', e.target.value)} aria-label="Catálogo">
          <option value="">No catálogo e fora</option>
          <option value="sim">No catálogo</option>
          <option value="nao">Fora do catálogo</option>
        </select>
        <input style={{ maxWidth: 110 }} inputMode="decimal" placeholder="Preço de R$" aria-label="Preço mínimo" value={precoMin} onChange={(e) => setPrecoMin(e.target.value)} />
        <input style={{ maxWidth: 110 }} inputMode="decimal" placeholder="até R$" aria-label="Preço máximo" value={precoMax} onChange={(e) => setPrecoMax(e.target.value)} />
        <button className="botao claro">Buscar</button>
        {ia.data?.texto && <button type="button" className="botao claro" aria-expanded={porFoto} onClick={() => setPorFoto((v) => !v)}>📷 Buscar por foto</button>}
        <BotaoExportar nome="produtos" titulo="Produtos" colunas={COLUNAS_EXPORT_PRODUTO} colunasPdf={COLUNAS_EXPORT_PRODUTO.filter((c) => !['Cor', 'Tamanho', 'Situação'].includes(c.titulo))} obter={async () => (await api<{ itens: any[] }>(`/produtos?${params.toString()}&todos=1`)).itens} tituloTxt={(p) => `${p.referencia} · ${p.descricao}`} />
      </form>
      {porFoto && <BuscaPorFoto fechar={() => setPorFoto(false)} />}
      {(gestao || editar) && q.data && q.data.total > 0 && (
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '8px 0' }}>
          <span className="muted">{marcadas.size ? `${marcadas.size} marcada(s):` : 'Marque as peças ou use o filtro todo:'}</span>
          {gestao && <button className="botao claro pequeno" disabled={!marcadas.size || lote.isPending} onClick={() => lote.mutate({ ids: [...marcadas], catalogo: false })}>Tirar do catálogo</button>}
          {gestao && <button className="botao claro pequeno" disabled={!marcadas.size || lote.isPending} onClick={() => lote.mutate({ ids: [...marcadas], catalogo: true })}>Colocar no catálogo</button>}
          {editar && <button className="botao claro pequeno" disabled={!marcadas.size || paraMl.isPending} onClick={() => paraMl.mutate([...marcadas])}>Mandar para o Mercado Livre</button>}
          {editar && <button className="botao claro pequeno" disabled={!marcadas.size || lote.isPending} onClick={() => lote.mutate({ ids: [...marcadas], ativo: params.get('situacao') === 'inativos' })}>{params.get('situacao') === 'inativos' ? 'Reativar' : 'Desativar'}</button>}
          <span className="muted">· todas do filtro ({q.data.total}):</span>
          {gestao && <button className="botao claro pequeno" disabled={lote.isPending} onClick={() => loteFiltro({ catalogo: false }, 'Tirar do catálogo')}>Tirar todas do catálogo</button>}
          {editar && params.get('situacao') !== 'inativos' && <button className="botao claro pequeno" disabled={lote.isPending} onClick={() => loteFiltro({ ativo: false }, 'Desativar')}>Desativar todas</button>}
          {lote.data && <span className="aviso ok" style={{ padding: '4px 10px' }}>{lote.data.alteradas} peça(s) alterada(s).</span>}
          {paraMl.data && <span className="aviso ok" style={{ padding: '4px 10px' }}>{paraMl.data.alterados} peça(s) na seleção do <Link to="/produtos/mercado-livre">Mercado Livre</Link>.</span>}
          {paraMl.error && <Erro erro={paraMl.error} />}
          {lote.error && <Erro erro={lote.error} />}
        </div>
      )}
      {navegacao}
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : (
        <table className="tabela">
          <thead><tr>{(gestao || editar) && <th style={{ width: 30 }}><input type="checkbox" checked={todasMarcadas} onChange={(e) => setMarcadas(e.target.checked ? new Set([...marcadas, ...itensTela.map((i) => i.id)]) : new Set([...marcadas].filter((x) => !itensTela.some((i) => i.id === x))))} aria-label="Marcar todas desta página" /></th>}<th></th><th>Código</th><th>Ref.</th><th>Descrição</th><th>Categoria</th><th className="num">Custo</th><th className="num">Preço</th><th className="num">Margem</th><th className="num">Estoque</th><th className="num">Em maletas</th><th>Catálogo</th></tr>
            <LinhaFiltro celulas={[...((gestao || editar) ? [null] : []), null, 'codigo', 'ref', 'descricao', 'categoria', null, null, null, null, null, null]} filtro={filtroCol} setFiltro={setFiltroCol} />
          </thead>
          <tbody>
            {(q.data?.itens ?? []).map((p) => (
              <tr key={p.id} className="clicavel" onClick={() => navegar(`/produtos/${p.id}`)}>
                {(gestao || editar) && <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={marcadas.has(p.id)} onChange={(e) => { const n = new Set(marcadas); if (e.target.checked) n.add(p.id); else n.delete(p.id); setMarcadas(n); }} aria-label={`Marcar ${p.descricao}`} /></td>}
                <td><FotoPeca src={p.foto} alt={p.descricao} /></td>
                <td className="muted">{p.codigoBarras}</td>
                <td>{p.referencia}</td>
                <td><b>{p.descricao}</b>{!p.ativo && <span className="etiqueta neutra" style={{ marginLeft: 6 }}>Inativo</span>}</td>
                <td>{p.categoria ?? '—'}</td>
                <td className="num">{reais(p.custo)}</td>
                <td className="num">{reais(p.preco)}</td>
                <td className="num">{p.preco ? pct(Math.round(((p.preco - p.custo) * 10000) / p.preco)) : '—'}</td>
                <td className="num">{p.estoque}</td>
                <td className="num">{p.emMaletas}</td>
                <td onClick={(e) => e.stopPropagation()}>{gestao
                  ? <button className={`etiqueta ${p.exibeCatalogo ? 'ok' : 'neutra'}`} style={{ border: 0, cursor: 'pointer' }} title={p.exibeCatalogo ? 'Clique para tirar do catálogo' : 'Clique para colocar no catálogo'} disabled={lote.isPending} onClick={() => lote.mutate({ ids: [p.id], catalogo: !p.exibeCatalogo })}>{p.exibeCatalogo ? 'No catálogo' : 'Fora'}</button>
                  : <span className={`etiqueta ${p.exibeCatalogo ? 'ok' : 'neutra'}`}>{p.exibeCatalogo ? 'No catálogo' : 'Fora'}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {navegacao}
    </>
  );
}

const DINHEIRO = ['custo', 'preco', 'precoAtacado'] as const;
/** Composição do custo (opcional; vem do Jueri). */
const CUSTOS: [string, string][] = [['bruto', 'Custo bruto'], ['insumos', 'Insumos'], ['banhoOuro', 'Banho ouro'], ['banhoPrata', 'Banho prata'], ['banhoRodio', 'Banho ródio'], ['verniz', 'Verniz']];
const PCTS: [string, string][] = [['lucroVarejoPb', 'Lucro varejo (%)'], ['lucroAtacadoPb', 'Lucro atacado (%)'], ['fcpPb', 'FCP (%)'], ['impostoPb', 'Imposto (%)']];
const MEDIDAS: [string, string][] = [['largura', 'Largura (mm)'], ['altura', 'Altura (mm)'], ['profundidade', 'Profundidade (mm)'], ['peso', 'Peso (g)']];
const pbTexto = (v: number | null | undefined) => (v == null ? '' : String(v / 100).replace('.', ','));
const textoPb = (t: string) => (t.trim() ? Math.round(Number(t.replace(',', '.')) * 100) : null);

export function FichaProduto() {
  const { id } = useParams();
  const novo = !id;
  const navegar = useNavigate();
  const qc = useQueryClient();
  const [f, setF] = useState<Record<string, any>>({ exibeCatalogo: true, ativo: true, estoqueMinimo: 0 });
  const [din, setDin] = useState<Record<string, string>>({ custo: '', preco: '', precoAtacado: '' });
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [inicial, setInicial] = useState({ localId: '', quantidade: '' });
  const [salvo, setSalvo] = useState<{ id: string; codigoBarras: string; descricao: string; pecas: number } | null>(null);
  const [qtdEtq, setQtdEtq] = useState('1');
  const [outro, setOutro] = useState(false);
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<{ id: string; nome: string; tipo: string }[]>('/estoque/locais'), enabled: novo });
  const q = useQuery({ queryKey: ['produto', id], queryFn: () => api<Record<string, any>>(`/produtos/${id}`), enabled: !novo });
  const cats = useQuery({ queryKey: ['categorias'], queryFn: () => api<{ id: string; nome: string; caminho: string }[]>('/produtos/categorias') });
  const lotes = useQuery({ queryKey: ['lotes'], queryFn: () => api<{ id: string; codigo: string }[]>('/lotes') });
  useEffect(() => {
    if (q.data) {
      setF(q.data);
      setDin(Object.fromEntries(DINHEIRO.map((k) => [k, centavosParaTexto(q.data![k])])));
      const d = q.data;
      setExtra({
        ...Object.fromEntries(CUSTOS.map(([k]) => [`c_${k}`, d.custos?.[k] != null ? centavosParaTexto(d.custos[k]) : ''])),
        ...Object.fromEntries(PCTS.map(([k]) => [k, pbTexto(d[k])])),
        ...Object.fromEntries(MEDIDAS.map(([k]) => [`m_${k}`, d.medidas?.[k] != null ? String(d.medidas[k]).replace('.', ',') : ''])),
        marketplaces: (d.marketplaces ?? []).join(', '),
      });
    }
  }, [q.data]);
  const salvar = useMutation({
    mutationFn: async () => {
      const { estoque, fornecedor, criadoEm, atualizadoEm, id: _i, fotos, idJueri, ...c } = f;
      c.loteBanhoId = c.loteBanhoId || null;
      for (const k of DINHEIRO) c[k] = din[k] ? paraCentavos(din[k]) : k === 'precoAtacado' ? null : 0;
      c.estoqueMinimo = Number(c.estoqueMinimo) || 0;
      c.estoqueMaximo = c.estoqueMaximo === '' || c.estoqueMaximo == null ? null : Number(c.estoqueMaximo) || 0;
      c.custos = Object.fromEntries(CUSTOS.filter(([k]) => extra[`c_${k}`]?.trim()).map(([k]) => [k, paraCentavos(extra[`c_${k}`])]));
      for (const [k] of PCTS) c[k] = textoPb(extra[k] ?? '');
      c.medidas = Object.fromEntries(MEDIDAS.filter(([k]) => extra[`m_${k}`]?.trim()).map(([k]) => [k, Number(extra[`m_${k}`].replace(',', '.')) || 0]));
      c.marketplaces = (extra.marketplaces ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      if (!novo) return api<any>(`/produtos/${id}`, { metodo: 'PATCH', corpo: c });
      const p = await api<any>('/produtos', { corpo: c });
      // Estoque inicial já no cadastro (vira uma entrada de mercadoria no local escolhido).
      const qtd = Number(inicial.quantidade) || 0;
      if (qtd > 0 && inicial.localId) await api('/estoque/entradas', { corpo: { destinoId: inicial.localId, motivo: 'Estoque inicial no cadastro do produto', itens: [{ codigoBarras: p.codigoBarras, quantidade: qtd }] } });
      return { ...p, pecas: qtd > 0 && inicial.localId ? qtd : 0 };
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['produtos'] });
      if (!novo) return;
      setSalvo({ id: p.id, codigoBarras: p.codigoBarras, descricao: p.descricao, pecas: p.pecas });
      setQtdEtq(String(p.pecas || 1));
      if (outro) {
        // Cadastrar outro: mantém o que costuma repetir (categoria, banho, fiscal, custo e preços) e limpa o resto.
        setF((x) => ({ exibeCatalogo: x.exibeCatalogo, ativo: true, estoqueMinimo: 0, categoriaId: x.categoriaId, tipoBanho: x.tipoBanho, pesoBanho: x.pesoBanho, milesimos: x.milesimos, loteBanhoId: x.loteBanhoId, ncm: x.ncm, cfop: x.cfop, cor: x.cor }));
        setInicial((x) => ({ ...x, quantidade: '' }));
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else navegar(`/produtos/${p.id}`, { replace: true, state: { salvo: true } });
    },
  });
  /** Etiquetas desta peça direto na impressão (sem mexer na fila do Estoque). */
  const imprimir = (prod: { codigoBarras: string; referencia?: string; descricao: string; preco?: number }, qtd: number) => {
    try { localStorage.setItem('aritana-etiquetas-avulsas', JSON.stringify([{ codigoBarras: prod.codigoBarras, referencia: prod.referencia ?? prod.codigoBarras, descricao: prod.descricao, preco: prod.preco ?? 0, quantidade: Math.max(1, Math.min(500, qtd || 1)) }])); } catch { /* sem armazenamento: abre a fila normal */ }
    window.open('/imprimir/etiquetas?avulso=1', '_blank');
  };
  // Preço x lucro, como no Jueri: digitar o lucro calcula o preço; digitar o preço calcula o lucro. Atacado sugerido = metade do varejo.
  const lucroDe = (precoC: number, custoC: number) => (custoC > 0 ? String(Math.round(((precoC - custoC) * 10000) / custoC) / 100).replace('.', ',') : '');
  const precoPorLucro = (custoC: number, lucroTxt: string) => { const l = Number(lucroTxt.replace(',', '.')); return custoC > 0 && Number.isFinite(l) && lucroTxt.trim() ? Math.round(custoC * (1 + l / 100)) : null; };
  const mudarPreco = (txt: string) => {
    const c = paraCentavos(din.custo || '0');
    const pv = paraCentavos(txt || '0');
    const atacadoAuto = !din.precoAtacado || paraCentavos(din.precoAtacado) === Math.round(paraCentavos(din.preco || '0') / 2);
    const pa = atacadoAuto && pv ? Math.round(pv / 2) : paraCentavos(din.precoAtacado || '0');
    setDin({ ...din, preco: txt, ...(atacadoAuto && pv ? { precoAtacado: centavosParaTexto(pa) } : {}) });
    setExtra((x) => ({ ...x, lucroVarejoPb: pv ? lucroDe(pv, c) : x.lucroVarejoPb, ...(atacadoAuto && pv ? { lucroAtacadoPb: lucroDe(pa, c) } : {}) }));
  };
  const mudarLucro = (k: 'lucroVarejoPb' | 'lucroAtacadoPb', txt: string) => {
    const c = paraCentavos(din.custo || '0');
    const novoPreco = precoPorLucro(c, txt);
    setExtra((x) => ({ ...x, [k]: txt }));
    if (novoPreco == null) return;
    if (k === 'lucroVarejoPb') {
      const atacadoAuto = !din.precoAtacado || paraCentavos(din.precoAtacado) === Math.round(paraCentavos(din.preco || '0') / 2);
      setDin({ ...din, preco: centavosParaTexto(novoPreco), ...(atacadoAuto ? { precoAtacado: centavosParaTexto(Math.round(novoPreco / 2)) } : {}) });
      if (atacadoAuto) setExtra((x) => ({ ...x, [k]: txt, lucroAtacadoPb: lucroDe(Math.round(novoPreco / 2), c) }));
    } else setDin({ ...din, precoAtacado: centavosParaTexto(novoPreco) });
  };
  const mudarCusto = (txt: string) => {
    const c = paraCentavos(txt || '0');
    const pv = precoPorLucro(c, extra.lucroVarejoPb ?? '');
    setDin({ ...din, custo: txt, ...(pv != null ? { preco: centavosParaTexto(pv) } : {}) });
  };
  const campos = salvar.error instanceof ErroApi ? salvar.error.dados.campos ?? {} : {};
  if (!novo && q.isLoading) return <Carregando />;
  const editavel = novo ? pode('produtos', 'criar') : pode('produtos', 'editar');
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const inp = (k: string, r: string, cls = '', extra = {}) => <Campo rotulo={r} erro={campos[k]} className={cls}><input value={f[k] ?? ''} onChange={set(k)} disabled={!editavel} {...extra} /></Campo>;
  const custo = paraCentavos(din.custo || '0');
  const preco = paraCentavos(din.preco || '0');
  return (
    <>
      <Topo eb={novo ? 'Produtos · Novo' : `Produtos · ${f.codigoBarras ?? ''}`} titulo={novo ? 'Novo produto' : f.descricao} acoes={<div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
        {!novo && f.codigoBarras && (
          <span className="flex" style={{ gap: 4, alignItems: 'center' }}>
            <input type="number" min={1} max={500} value={qtdEtq} onChange={(e) => setQtdEtq(e.target.value)} style={{ width: 64 }} aria-label="Quantidade de etiquetas" />
            <button className="botao claro" onClick={() => imprimir({ codigoBarras: f.codigoBarras, referencia: f.referencia, descricao: f.descricao, preco: paraCentavos(din.preco || '0') }, Number(qtdEtq))}>Imprimir etiquetas</button>
          </span>
        )}
        {editavel && novo && <button className="botao claro" onClick={() => { setOutro(true); salvar.mutate(); }} disabled={salvar.isPending}>Salvar e cadastrar outro</button>}
        {editavel && <button className="botao" onClick={() => { setOutro(false); salvar.mutate(); }} disabled={salvar.isPending}>Salvar</button>}
      </div>} />
      {salvo && novo && (
        <div className="aviso ok flex" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>Produto <b>{salvo.descricao}</b> salvo · código <b>{salvo.codigoBarras}</b>{salvo.pecas ? ` · ${salvo.pecas} peça(s) no estoque` : ''}.</span>
          <input type="number" min={1} max={500} value={qtdEtq} onChange={(e) => setQtdEtq(e.target.value)} style={{ width: 64 }} aria-label="Quantidade de etiquetas" />
          <button className="botao pequeno" onClick={() => imprimir({ codigoBarras: salvo.codigoBarras, descricao: salvo.descricao }, Number(qtdEtq))}>Imprimir etiquetas</button>
          <Link to={`/produtos/${salvo.id}`}>Abrir o produto</Link>
        </div>
      )}
      {salvar.isSuccess && !novo && <div className="aviso ok" style={{ marginBottom: 12 }}>Produto salvo.</div>}
      {salvar.error && <div style={{ marginBottom: 12 }}><Erro erro={salvar.error} /></div>}
      <div className="grade lado-a-lado" style={{ gridTemplateColumns: '2fr 1fr' }}>
        <div className="cartao form">
          <div className="secao">Dados</div>
          {inp('descricao', 'Descrição', 'l2')}
          {inp('referencia', 'Referência', '', { placeholder: 'Opcional (fica o código)' })}
          {inp('codigoBarras', 'Código de barras', '', { placeholder: novo ? 'Gerado se ficar vazio' : '' })}
          {inp('ean', 'EAN de fábrica', '', { placeholder: 'Se diferente do código de barras' })}
          <Campo rotulo="Categoria"><select value={f.categoriaId ?? ''} onChange={(e) => setF({ ...f, categoriaId: e.target.value || null })} disabled={!editavel}><option value="">—</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.caminho}</option>)}</select></Campo>
          {inp('tamanho', 'Tamanho')}
          {inp('cor', 'Cor')}
          {inp('tipoBanho', 'Tipo de banho', '', { placeholder: 'Ouro, prata, ródio…' })}
          {inp('pesoBanho', 'Banho')}
          {inp('milesimos', 'Milésimos')}
          {inp('codigoFornecedor', 'Código do fornecedor')}
          <Campo rotulo="Lote do banho"><select value={f.loteBanhoId ?? ''} onChange={set('loteBanhoId')} disabled={!editavel}><option value="">—</option>{lotes.data?.map((l) => <option key={l.id} value={l.id}>{l.codigo}</option>)}</select></Campo>
          {inp('localizacao', 'Localização na prateleira')}
          {inp('estoqueMinimo', 'Estoque mínimo', '', { type: 'number', min: 0 })}
          {inp('estoqueMaximo', 'Estoque máximo', '', { type: 'number', min: 0 })}
          <Campo rotulo="Descrição completa (catálogo)" className="l4"><textarea rows={2} value={f.descricaoCompleta ?? ''} onChange={set('descricaoCompleta')} disabled={!editavel} /></Campo>
          <div className="secao">Valores</div>
          <Campo rotulo="Custo (R$)" erro={campos.custo}><input value={din.custo} onChange={(e) => mudarCusto(e.target.value)} inputMode="decimal" disabled={!editavel} /></Campo>
          <Campo rotulo="Lucro varejo (%)" ajuda="Digite o lucro e o preço sai sozinho"><input value={extra.lucroVarejoPb ?? ''} onChange={(e) => mudarLucro('lucroVarejoPb', e.target.value)} inputMode="decimal" disabled={!editavel} /></Campo>
          <Campo rotulo="Preço de varejo (R$)" erro={campos.preco}><input value={din.preco} onChange={(e) => mudarPreco(e.target.value)} inputMode="decimal" disabled={!editavel} /></Campo>
          <Campo rotulo="Lucro sobre o custo" ajuda={preco ? `Margem sobre o preço: ${pct(Math.round(((preco - custo) * 10000) / preco))}` : undefined}><input value={custo > 0 && preco ? `${pct(Math.round(((preco - custo) * 10000) / custo))} · ${(preco / custo).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}×` : '—'} disabled /></Campo>
          <Campo rotulo="Lucro atacado (%)"><input value={extra.lucroAtacadoPb ?? ''} onChange={(e) => mudarLucro('lucroAtacadoPb', e.target.value)} inputMode="decimal" disabled={!editavel} /></Campo>
          <Campo rotulo="Preço de atacado (R$)" ajuda="Sugerido: metade do varejo"><input value={din.precoAtacado} onChange={(e) => { const c = paraCentavos(din.custo || '0'); setDin({ ...din, precoAtacado: e.target.value }); setExtra((x) => ({ ...x, lucroAtacadoPb: e.target.value ? lucroDe(paraCentavos(e.target.value), c) : '' })); }} inputMode="decimal" disabled={!editavel} /></Campo>
          <details className="l4"><summary className="muted">Composição do custo</summary><div className="form" style={{ marginTop: 8 }}>
            {CUSTOS.map(([k, r]) => <Campo key={k} rotulo={`${r} (R$)`}><input value={extra[`c_${k}`] ?? ''} onChange={(e) => setExtra({ ...extra, [`c_${k}`]: e.target.value })} inputMode="decimal" disabled={!editavel} /></Campo>)}
          </div></details>
          <div className="secao">Fiscal</div>
          {inp('ncm', 'NCM')}
          {inp('cfop', 'CFOP')}
          {PCTS.slice(2).map(([k, r]) => <Campo key={k} rotulo={r}><input value={extra[k] ?? ''} onChange={(e) => setExtra({ ...extra, [k]: e.target.value })} inputMode="decimal" disabled={!editavel} /></Campo>)}
          <div className="secao">Medidas e vendas online</div>
          {MEDIDAS.map(([k, r]) => <Campo key={k} rotulo={r}><input value={extra[`m_${k}`] ?? ''} onChange={(e) => setExtra({ ...extra, [`m_${k}`]: e.target.value })} inputMode="decimal" disabled={!editavel} /></Campo>)}
          <Campo rotulo="Marketplaces" className="l2" ajuda="Separados por vírgula"><input value={extra.marketplaces ?? ''} onChange={(e) => setExtra({ ...extra, marketplaces: e.target.value })} disabled={!editavel} /></Campo>
          <Campo rotulo="Observação" className="l2"><textarea rows={2} value={f.observacao ?? ''} onChange={set('observacao')} disabled={!editavel} /></Campo>
          {f.camposExtras && Object.keys(f.camposExtras).length > 0 && <div className="l4 muted">Outros dados do Jueri: {Object.entries(f.camposExtras as Record<string, string>).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>}
          <div className="campo l2"><label>&nbsp;</label><div className="flex"><label className="check"><input type="checkbox" checked={!!f.exibeCatalogo} onChange={(e) => setF({ ...f, exibeCatalogo: e.target.checked })} disabled={!editavel || !pode('configuracoes', 'editar')} title={pode('configuracoes', 'editar') ? undefined : 'Só a gestão libera peças no catálogo'} /> Aparece no catálogo</label><label className="check"><input type="checkbox" checked={!!f.ativo} onChange={(e) => setF({ ...f, ativo: e.target.checked })} disabled={!editavel} /> Ativo</label></div></div>
        </div>
        <div className="cartao">
          {novo && (
            <div className="form" style={{ marginBottom: 14 }}>
              <div className="secao l4">Estoque inicial</div>
              <Campo rotulo="Local" className="l2"><select value={inicial.localId} onChange={(e) => setInicial({ ...inicial, localId: e.target.value })} disabled={!editavel || !pode('estoque', 'criar')}><option value="">Não lançar agora</option>{locais.data?.filter((l) => l.tipo !== 'maleta').map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
              <Campo rotulo="Quantidade" className="l2"><input type="number" min={0} value={inicial.quantidade} onChange={(e) => setInicial({ ...inicial, quantidade: e.target.value })} disabled={!editavel || !inicial.localId} /></Campo>
            </div>
          )}
          {novo ? <p className="muted">Salve o produto para colocar as fotos.</p> : <FotosProduto produtoId={f.id} fotos={f.fotos ?? []} mudou={(fotos) => setF((x: any) => ({ ...x, fotos }))} />}
          <h3 style={{ marginBottom: 10 }}>Estoque por local</h3>
          {f.estoque?.length ? f.estoque.map((e: any, i: number) => <div key={i} className="resumo-linha"><span>{e.local}</span><b>{e.quantidade}</b></div>) : <p className="muted">Sem estoque.</p>}
          {!novo && <p style={{ marginTop: 12 }}><Link to={`/estoque?rastreio=${f.codigoBarras}`}>Ver o caminho desta peça</Link></p>}
        </div>
      </div>
    </>
  );
}
