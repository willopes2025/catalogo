import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { dataHora, reais } from '../formato';
import { Abas, Campo, Carregando, Erro, Indicador, Topo } from '../componentes/ui';
import { Leitor, type ItemLido } from '../componentes/Leitor';
import { AvisoRascunho, usarRascunho } from '../componentes/rascunho';
import { FotoPeca, LinhaFiltro, useFiltroColunas } from '../componentes/Peca';

const COLUNAS_SALDO = { codigo: (s: any) => s.codigoBarras, ref: (s: any) => s.referencia, descricao: (s: any) => s.descricao, categoria: (s: any) => s.categoria };
import { Inventario, Etiquetas, Lotes } from './EstoqueExtra';
import { BotaoExportar } from '../componentes/BotaoExportar';
import type { ColunaExport } from '../componentes/Exportar';

interface Local { id: string; nome: string; tipo: string; empresa: string }

const TIPO_MOV: Record<string, string> = { cadastro_criar: 'Peça cadastrada', cadastro_editar: 'Cadastro alterado', cadastro_inativar: 'Peça excluída (inativada)', cadastro_reativar: 'Peça reativada', entrada: 'Entrada', ajuste: 'Ajuste', transferencia: 'Transferência', maleta_envio: 'Foi para maleta', maleta_devolucao: 'Voltou da maleta', venda: 'Vendida', perda: 'Perdida', garantia: 'Garantia', devolucao: 'Devolução' };

const COLUNAS_EXPORT_SALDO: ColunaExport<any>[] = [
  { titulo: 'Código', valor: (s) => s.codigoBarras },
  { titulo: 'Referência', valor: (s) => s.referencia },
  { titulo: 'Descrição', valor: (s) => s.descricao },
  { titulo: 'Categoria', valor: (s) => s.categoria },
  { titulo: 'Mínimo', tipo: 'numero', valor: (s) => s.estoqueMinimo },
  { titulo: 'Quantidade', tipo: 'numero', valor: (s) => s.quantidade },
  { titulo: 'Em maletas', tipo: 'numero', valor: (s) => s.emMaletas },
  { titulo: 'Preço', tipo: 'centavos', valor: (s) => s.preco },
  { titulo: 'Valor (venda)', tipo: 'centavos', valor: (s) => s.quantidade * s.preco },
];

export function Estoque() {
  const [params] = useSearchParams();
  const [aba, setAba] = useState<'saldos' | 'entrada' | 'transferencia' | 'inventario' | 'etiquetas' | 'lotes' | 'rastreio' | 'historico'>(params.get('rastreio') ? 'rastreio' : params.get('aba') === 'historico' ? 'historico' : 'saldos');
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<Local[]>('/estoque/locais') });
  return (
    <>
      <Topo eb="Estoque" titulo="Cada peça com endereço" sub="Depósito, loja, eventos e maletas das representantes" />
      <Abas ativa={aba} mudar={setAba} abas={[['saldos', 'Saldos'], ['entrada', 'Entrada'], ['transferencia', 'Transferência'], ['inventario', 'Inventário e ajuste'], ['etiquetas', 'Etiquetas'], ['lotes', 'Lotes de banho'], ['rastreio', 'Rastreio da peça'], ['historico', 'Histórico de movimentação']]} />
      {aba === 'saldos' && <Saldos locais={locais.data ?? []} />}
      {aba === 'entrada' && <Movimentar tipo="entrada" locais={locais.data ?? []} />}
      {aba === 'transferencia' && <Movimentar tipo="transferencia" locais={locais.data ?? []} />}
      {aba === 'inventario' && <Inventario locais={locais.data ?? []} />}
      {aba === 'etiquetas' && <Etiquetas locais={locais.data ?? []} />}
      {aba === 'lotes' && <Lotes />}
      {aba === 'rastreio' && <Rastreio inicial={params.get('rastreio') ?? ''} />}
      {aba === 'historico' && <Historico locais={locais.data ?? []} />}
    </>
  );
}

function Saldos({ locais }: { locais: Local[] }) {
  const [localId, setLocalId] = useState('');
  const [busca, setBusca] = useState('');
  const [critico, setCritico] = useState(false);
  const [zerados, setZerados] = useState(false);
  const comSaldo = !zerados;
  const resumo = useQuery({ queryKey: ['estoque-resumo'], queryFn: () => api<{ locais: any[]; emMaletas: any }>('/estoque/resumo') });
  const q = useQuery({
    queryKey: ['saldos', localId, busca, critico, comSaldo],
    queryFn: () => api<any[]>(`/estoque/saldos?${new URLSearchParams({ ...(localId && { localId }), ...(busca && { busca }), ...(critico && { critico: '1' }), comSaldo: comSaldo ? '1' : '0' })}`),
  });
  const tabela = useFiltroColunas<any>(q.data ?? [], COLUNAS_SALDO);
  const pecas = tabela.filtrados.reduce((a, s) => a + s.quantidade, 0);
  const valor = tabela.filtrados.reduce((a, s) => a + s.quantidade * s.preco, 0);
  return (
    <>
      {resumo.data && (
        <div className="grade g4" style={{ marginBottom: 16 }}>
          {resumo.data.locais.map((l) => <Indicador key={l.localId} rotulo={l.nome} valor={`${l.pecas} peças`} detalhe={`${reais(l.valorVenda)} em venda · ${reais(l.valorCusto)} a custo`} />)}
          <Indicador tipo="destaque" rotulo="Em maletas na rua" valor={`${resumo.data.emMaletas.pecas} peças`} detalhe={`${reais(resumo.data.emMaletas.valorVenda)} em venda`} />
        </div>
      )}
      {pode('estoque', 'editar') && <EstoqueDeExemplo />}
      <div className="busca">
        <select value={localId} onChange={(e) => setLocalId(e.target.value)}><option value="">Todos os locais (sem maletas)</option>{locais.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select>
        <input placeholder="Buscar: anel, brinco ouro, referência…" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="check"><input type="checkbox" checked={zerados} onChange={(e) => setZerados(e.target.checked)} /> Mostrar também os zerados</label>
        <label className="check"><input type="checkbox" checked={critico} onChange={(e) => setCritico(e.target.checked)} /> Só estoque crítico</label>
        <BotaoExportar nome={`estoque-${locais.find((l) => l.id === localId)?.nome ?? 'todos-os-locais'}`} titulo={`Estoque · ${locais.find((l) => l.id === localId)?.nome ?? 'todos os locais'}`} colunas={COLUNAS_EXPORT_SALDO} obter={() => tabela.filtrados} tituloTxt={(s) => `${s.referencia} · ${s.descricao}`} rodape={(ls) => `${ls.length} produto(s) · ${ls.reduce((a, s) => a + s.quantidade, 0)} peça(s) · ${reais(ls.reduce((a, s) => a + s.quantidade * s.preco, 0))} em venda`} />
      </div>
      {q.data && <div className="muted" style={{ fontSize: 13, margin: '4px 0 8px' }}>{tabela.filtrados.length} produto(s) · {pecas} peça(s) · {reais(valor)} em venda{!localId && zerados && q.data.length >= 300 ? ' · mostrando os primeiros 300; escolha um local ou busque para ver o resto' : ''}</div>}
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : (
        <table className="tabela">
          <thead>
            <tr><th></th><th>Código</th><th>Ref.</th><th>Descrição</th><th>Categoria</th><th className="num">Mínimo</th><th className="num">Quantidade</th><th className="num">Em maletas</th><th className="num">Valor (venda)</th></tr>
            <LinhaFiltro celulas={[null, 'codigo', 'ref', 'descricao', 'categoria', null, null, null, null]} filtro={tabela.filtro} setFiltro={tabela.setFiltro} ordem={tabela.ordem} ordenar={tabela.ordenar} />
          </thead>
          <tbody>
            {tabela.filtrados.map((s) => (
              <tr key={s.id}>
                <td><FotoPeca src={s.foto} alt={s.descricao} /></td>
                <td className="muted"><Link to={`/estoque?rastreio=${s.codigoBarras}`} onClick={() => window.scrollTo(0, 0)}>{s.codigoBarras}</Link></td>
                <td>{s.referencia}</td>
                <td>{s.descricao}</td>
                <td>{s.categoria ?? '—'}</td>
                <td className="num">{s.estoqueMinimo}</td>
                <td className="num">{s.quantidade <= s.estoqueMinimo ? <span className="etiqueta erro">{s.quantidade}</span> : s.quantidade}</td>
                <td className="num">{s.emMaletas}</td>
                <td className="num">{reais(s.quantidade * s.preco)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Movimentar({ tipo, locais }: { tipo: 'entrada' | 'transferencia'; locais: Local[] }) {
  const qc = useQueryClient();
  // Transferência/entrada em andamento fica guardada: saiu da tela, ao voltar a lista está lá.
  const [itens, setItens, rItens] = usarRascunho<ItemLido[]>(`estoque.${tipo}`, []);
  const [destinoId, setDestinoId] = useState('');
  const [origemId, setOrigemId] = useState('');
  const [motivo, setMotivo] = useState('');
  const [chaveNota, setChaveNota] = useState('');
  const [semSaldo, setSemSaldo] = useState(false);
  const m = useMutation({
    mutationFn: () =>
      tipo === 'entrada'
        ? api('/estoque/entradas', { corpo: { destinoId, motivo: motivo || undefined, chaveNota: chaveNota || undefined, itens: itens.map((i) => ({ codigoBarras: i.codigoBarras, quantidade: i.quantidade })) } })
        : api('/estoque/transferencias', { corpo: { origemId, destinoId, motivo: motivo || undefined, semSaldo: semSaldo || undefined, itens: itens.map((i) => ({ codigoBarras: i.codigoBarras, quantidade: i.quantidade })) } }),
    onSuccess: () => { rItens.descartar(); setMotivo(''); setChaveNota(''); setSemSaldo(false); qc.invalidateQueries(); },
  });
  if (!pode('estoque', 'criar')) return <div className="aviso alerta">Você não tem permissão para movimentar o estoque.</div>;
  return (
    <div className="coluna">
      <div className="cartao form">
        {tipo === 'transferencia' && <Campo rotulo="De"><select value={origemId} onChange={(e) => setOrigemId(e.target.value)}><option value="">Escolha</option>{locais.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>}
        <Campo rotulo={tipo === 'entrada' ? 'Local que recebe' : 'Para'}><select value={destinoId} onChange={(e) => setDestinoId(e.target.value)}><option value="">Escolha</option>{locais.filter((l) => l.id !== origemId).map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
        {tipo === 'entrada' && <Campo rotulo="Chave da nota do fornecedor"><input value={chaveNota} onChange={(e) => setChaveNota(e.target.value)} /></Campo>}
        <Campo rotulo="Observação" className={tipo === 'entrada' ? '' : 'l2'}><input value={motivo} onChange={(e) => setMotivo(e.target.value)} /></Campo>
        {tipo === 'transferencia' && pode('estoque', 'editar') && (
          <div className="campo" style={{ gridColumn: "1 / -1" }}>
            <label className="check"><input type="checkbox" checked={semSaldo} onChange={(e) => setSemSaldo(e.target.checked)} /> Transferir mesmo sem saldo na origem</label>
            {semSaldo && <div className="aviso alerta" style={{ marginTop: 6 }}>A origem pode ficar com quantidade negativa. Depois faça o inventário (Inventário e ajuste) da origem para acertar a contagem.</div>}
          </div>
        )}
      </div>
      {tipo === 'transferencia' && origemId && <EscolherDoEstoque localId={origemId} itens={itens} mudar={setItens} />}
      <AvisoRascunho em={rItens.restaurado} descartar={rItens.descartar} texto={`Continuando de onde parou: ${itens.reduce((a, i) => a + i.quantidade, 0)} peça(s) na lista`} />
      <div className="cartao"><Leitor itens={itens} mudar={setItens} exigirSaldo localId={tipo === 'transferencia' && origemId && !semSaldo ? origemId : undefined} /></div>
      {m.error && <Erro erro={m.error} />}
      {m.isSuccess && <div className="aviso ok">{tipo === 'entrada' ? 'Entrada registrada.' : 'Transferência registrada.'}</div>}
      <div><button className="botao" disabled={!itens.length || !destinoId || (tipo === 'transferencia' && !origemId) || m.isPending} onClick={() => m.mutate()}>{tipo === 'entrada' ? 'Registrar entrada' : 'Transferir'}</button></div>
    </div>
  );
}

interface LinhaSaldo { id: string; codigoBarras: string; referencia: string; descricao: string; foto: string | null; categoria: string | null; preco: number; custo: number; quantidade: number }

/** Transferência por lista: filtra o estoque da origem (categoria, nome) e marca as peças — uma a uma ou todas. */
function EscolherDoEstoque({ localId, itens, mudar }: { localId: string; itens: ItemLido[]; mudar: (i: ItemLido[]) => void }) {
  const [aberto, setAberto] = useState(false);
  const [categoriaId, setCategoriaId] = useState('');
  const [busca, setBusca] = useState('');
  const [buscaQ, setBuscaQ] = useState('');
  const [marcadas, setMarcadas] = useState<Record<string, number>>({});
  const cats = useQuery({ queryKey: ['categorias'], queryFn: () => api<{ id: string; caminho: string }[]>('/produtos/categorias'), enabled: aberto });
  const q = useQuery({
    queryKey: ['saldos-escolher', localId, categoriaId, buscaQ],
    queryFn: () => api<LinhaSaldo[]>(`/estoque/saldos?${new URLSearchParams({ localId, comSaldo: '1', ...(categoriaId ? { categoriaId } : {}), ...(buscaQ ? { busca: buscaQ } : {}) })}`),
    enabled: aberto,
  });
  useEffect(() => { const t = setTimeout(() => setBuscaQ(busca.trim()), 350); return () => clearTimeout(t); }, [busca]);
  const jaNaLista = new Map(itens.map((i) => [i.produtoId, i.quantidade]));
  const linhas = (q.data ?? []).map((l) => ({ ...l, livre: Math.max(0, l.quantidade - (jaNaLista.get(l.id) ?? 0)) })).filter((l) => l.livre > 0);
  const todasMarcadas = linhas.length > 0 && linhas.every((l) => marcadas[l.id]);
  const nMarcadas = Object.keys(marcadas).length;
  const pecas = Object.values(marcadas).reduce((a, b) => a + b, 0);
  const marcar = (l: (typeof linhas)[number], sim: boolean) => setMarcadas((m) => { const n = { ...m }; if (sim) n[l.id] = l.livre; else delete n[l.id]; return n; });
  const incluir = () => {
    const porId = new Map((q.data ?? []).map((l) => [l.id, l]));
    const novos = [...itens];
    for (const [id, qtd] of Object.entries(marcadas)) {
      const l = porId.get(id);
      if (!l || qtd <= 0) continue;
      const i = novos.findIndex((x) => x.produtoId === id);
      if (i >= 0) novos[i] = { ...novos[i], quantidade: novos[i].quantidade + qtd };
      else novos.push({ produtoId: id, codigoBarras: l.codigoBarras, referencia: l.referencia, descricao: l.descricao, foto: l.foto, preco: l.preco, custo: l.custo, quantidade: qtd });
    }
    mudar(novos);
    setMarcadas({});
  };
  if (!aberto) return <div><button className="botao claro" onClick={() => setAberto(true)}>☑ Escolher peças na lista do estoque (por categoria, uma a uma ou todas)</button></div>;
  return (
    <div className="cartao coluna" style={{ gap: 10 }}>
      <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ margin: 0 }}>Escolher no estoque da origem</h3>
        <button className="link" onClick={() => { setAberto(false); setMarcadas({}); }}>Fechar a lista</button>
      </div>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select value={categoriaId} onChange={(e) => { setCategoriaId(e.target.value); setMarcadas({}); }} style={{ flex: '1 1 220px' }}>
          <option value="">Todas as categorias</option>
          {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.caminho}</option>)}
        </select>
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Filtrar por nome, código ou referência" style={{ flex: '2 1 260px' }} />
      </div>
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : (
        <>
          <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
            <label className="check"><input type="checkbox" checked={todasMarcadas} onChange={(e) => setMarcadas(e.target.checked ? Object.fromEntries(linhas.map((l) => [l.id, l.livre])) : {})} disabled={!linhas.length} /> <b>Selecionar todas ({linhas.length} peça{linhas.length === 1 ? '' : 's'} · {linhas.reduce((a, l) => a + l.livre, 0)} unidades)</b></label>
            <button className="botao" disabled={!nMarcadas} onClick={incluir}>Incluir {nMarcadas ? `${nMarcadas} peça(s) · ${pecas} un.` : 'selecionadas'} na transferência</button>
          </div>
          <div style={{ maxHeight: 420, overflow: 'auto', border: '1px solid var(--linha)', borderRadius: 8 }}>
            <table className="tabela">
              <thead><tr><th style={{ width: 36 }} /><th /><th>Peça</th><th>Categoria</th><th className="num">Tem aqui</th><th className="num">Levar</th></tr></thead>
              <tbody>
                {linhas.map((l) => (
                  <tr key={l.id} className="clicavel" onClick={() => marcar(l, !marcadas[l.id])}>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={!!marcadas[l.id]} onChange={(e) => marcar(l, e.target.checked)} /></td>
                    <td onClick={(e) => e.stopPropagation()}><FotoPeca src={l.foto} alt={l.descricao} /></td>
                    <td>{l.descricao}<div className="muted" style={{ fontSize: 12 }}>{l.referencia} · {l.codigoBarras}</div></td>
                    <td>{l.categoria ?? '—'}</td>
                    <td className="num">{l.livre}</td>
                    <td className="num" onClick={(e) => e.stopPropagation()}>{marcadas[l.id] ? <input type="number" min={1} max={l.livre} value={marcadas[l.id]} onChange={(e) => setMarcadas({ ...marcadas, [l.id]: Math.max(1, Math.min(l.livre, Number(e.target.value) || 1)) })} style={{ width: 64 }} /> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
                {!linhas.length && <tr><td colSpan={6} className="vazio">Nenhuma peça com estoque aqui{categoriaId || buscaQ ? ' com esse filtro' : ''}.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Rastreio({ inicial }: { inicial: string }) {
  const [codigo, setCodigo] = useState(inicial);
  const [busca, setBusca] = useState(inicial);
  const q = useQuery({ queryKey: ['rastreio', busca], queryFn: () => api<any>(`/estoque/rastreio/${encodeURIComponent(busca)}`), enabled: !!busca });
  return (
    <div className="coluna">
      <form className="leitor" onSubmit={(e) => { e.preventDefault(); setBusca(codigo.trim()); }}>
        <input autoFocus placeholder="Bipe ou digite o código da peça" value={codigo} onChange={(e) => setCodigo(e.target.value)} />
        <button className="botao">Rastrear</button>
      </form>
      {q.isLoading && busca && <Carregando />}
      {q.error && <Erro erro={q.error} />}
      {q.data && (
        <>
          <div className="cartao">
            <h2>{q.data.produto.descricao}</h2>
            <p className="muted">{q.data.produto.codigoBarras} · ref. {q.data.produto.referencia} · {reais(q.data.produto.preco)}</p>
            <div className="flex" style={{ marginTop: 12, flexWrap: 'wrap' }}>
              {q.data.porLocal.map((l: any, i: number) => <span key={i} className={`etiqueta ${l.tipo === 'maleta' ? 'marrom' : 'neutra'}`}>{l.tipo === 'maleta' ? `Maleta nº ${l.maletaNumero} · ${l.representante}` : l.local}: {l.quantidade}</span>)}
            </div>
          </div>
          <table className="tabela">
            <thead><tr><th>Quando</th><th>O que aconteceu</th><th className="num">Qtd.</th><th>De</th><th>Para</th><th>Motivo</th><th>Quem</th></tr></thead>
            <tbody>
              {q.data.historico.map((h: any) => (
                <tr key={h.id}>
                  <td>{dataHora(h.criadoEm)}</td>
                  <td>{TIPO_MOV[h.tipo] ?? h.tipo}{h.referenciaTipo === 'maleta' && <> · <Link to={`/maletas/${h.referenciaId}`}>ver maleta</Link></>}</td>
                  <td className="num">{h.quantidade}</td>
                  <td>{h.origem ?? '—'}</td>
                  <td>{h.destino ?? (h.tipo === 'venda' ? 'Cliente' : '—')}</td>
                  <td className="muted">{h.motivo}</td>
                  <td>{h.usuario ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

/** Tudo o que mexeu no estoque e no cadastro das peças: o quê, quando e quem fez. */
function Historico({ locais }: { locais: Local[] }) {
  const mesAtras = new Date(Date.now() - 30 * 86400_000 - 3 * 3600_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ de: mesAtras, ate: '', tipo: 'todos', localId: '', usuarioId: '', busca: '' });
  const [buscaTxt, setBuscaTxt] = useState('');
  const [pagina, setPagina] = useState(1);
  const usuarios = useQuery({ queryKey: ['usuarios-nomes'], queryFn: () => api<{ id: string; nome: string }[]>('/usuarios/nomes'), retry: false });
  const qs = new URLSearchParams(Object.entries({ ...f, pagina: String(pagina) }).filter(([, v]) => v)).toString();
  const q = useQuery({ queryKey: ['estoque-historico', qs], queryFn: () => api<{ itens: any[]; temMais: boolean }>(`/estoque/movimentos?${qs}`) });
  const mudar = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPagina(1); };
  const linhaCsv = (h: any) => [dataHora(h.criadoEm), TIPO_MOV[h.tipo] ?? h.tipo, h.codigoBarras, h.referencia, h.descricao, h.quantidade ?? '', h.origem ?? '', h.destino ?? '', [h.motivo, h.mudou && `mudou: ${h.mudou}`].filter(Boolean).join(' · '), h.usuario ?? ''];
  const exportar = () => {
    const linhas = [['Quando', 'O que aconteceu', 'Código', 'Ref.', 'Descrição', 'Qtd.', 'De', 'Para', 'Detalhe', 'Quem'], ...(q.data?.itens ?? []).map(linhaCsv)];
    const csv = linhas.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `movimentacao-estoque-${f.de || 'inicio'}-a-${f.ate || 'hoje'}.csv`;
    a.click();
  };
  return (
    <div className="coluna">
      <div className="cartao">
        <div className="grade" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>
          <Campo rotulo="De"><input type="date" value={f.de} onChange={(e) => mudar({ de: e.target.value })} /></Campo>
          <Campo rotulo="Até"><input type="date" value={f.ate} onChange={(e) => mudar({ ate: e.target.value })} /></Campo>
          <Campo rotulo="O que aconteceu">
            <select value={f.tipo} onChange={(e) => mudar({ tipo: e.target.value })}>
              <option value="todos">Tudo</option>
              {['entrada', 'venda', 'transferencia', 'ajuste', 'maleta_envio', 'maleta_devolucao', 'perda', 'garantia'].map((t) => <option key={t} value={t}>{TIPO_MOV[t]}</option>)}
              <option value="cadastro">Cadastro das peças (criação, alteração, exclusão)</option>
            </select>
          </Campo>
          <Campo rotulo="Local">
            <select value={f.localId} onChange={(e) => mudar({ localId: e.target.value })}>
              <option value="">Todos</option>
              {locais.filter((l) => l.tipo !== 'maleta').map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          </Campo>
          {usuarios.data && (
            <Campo rotulo="Quem fez">
              <select value={f.usuarioId} onChange={(e) => mudar({ usuarioId: e.target.value })}>
                <option value="">Todos</option>
                {usuarios.data.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
              </select>
            </Campo>
          )}
          <Campo rotulo="Peça">
            <form onSubmit={(e) => { e.preventDefault(); mudar({ busca: buscaTxt.trim() }); }}>
              <input placeholder="Código, ref. ou nome (Enter)" value={buscaTxt} onChange={(e) => setBuscaTxt(e.target.value)} onBlur={() => buscaTxt.trim() !== f.busca && mudar({ busca: buscaTxt.trim() })} />
            </form>
          </Campo>
        </div>
        <div className="flex" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
          <button className="botao claro pequeno" disabled={!q.data?.itens.length} onClick={exportar}>Exportar esta página (CSV)</button>
        </div>
      </div>
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : !q.data!.itens.length ? <div className="cartao vazio">Nada no período.</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabela">
            <thead><tr><th>Quando</th><th>O que aconteceu</th><th>Peça</th><th className="num">Qtd.</th><th>De</th><th>Para</th><th>Detalhe</th><th>Quem</th></tr></thead>
            <tbody>
              {q.data!.itens.map((h) => (
                <tr key={h.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{dataHora(h.criadoEm)}</td>
                  <td>
                    {TIPO_MOV[h.tipo] ?? h.tipo}
                    {h.referenciaTipo === 'venda' && h.referenciaId && <> · <Link to={`/vendas/${h.referenciaId}`}>venda{h.numero ? ` nº ${h.numero}` : ''}</Link></>}
                    {h.referenciaTipo === 'maleta' && h.referenciaId && <> · <Link to={`/maletas/${h.referenciaId}`}>pedido{h.numero ? ` nº ${h.numero}` : ''}</Link></>}
                  </td>
                  <td><Link to={`/estoque?rastreio=${encodeURIComponent(h.codigoBarras)}`}>{h.codigoBarras}</Link> · {h.descricao}<div className="muted">ref. {h.referencia}</div></td>
                  <td className="num">{h.quantidade ?? '—'}</td>
                  <td>{h.origem ?? '—'}</td>
                  <td>{h.destino ?? (h.tipo === 'venda' ? 'Cliente' : '—')}</td>
                  <td className="muted">{[h.motivo, h.mudou && `Mudou: ${h.mudou}`].filter(Boolean).join(' · ') || '—'}</td>
                  <td>{h.usuario ?? 'Sistema'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex" style={{ justifyContent: 'center', gap: 8, marginTop: 10 }}>
            <button className="botao claro pequeno" disabled={pagina === 1} onClick={() => setPagina(pagina - 1)}>Anteriores</button>
            <span className="muted">Página {pagina}</span>
            <button className="botao claro pequeno" disabled={!q.data!.temMais} onClick={() => setPagina(pagina + 1)}>Próximos</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Peças de exemplo da instalação ainda no estoque: mostra e tira com um clique. */
function EstoqueDeExemplo() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['estoque-exemplo'], queryFn: () => api<{ produtos: number; pecas: number }>('/implantacao/limpar-estoque-de-exemplo', { corpo: { simular: true } }), staleTime: 300_000 });
  const limpar = useMutation({ mutationFn: () => api<{ produtos: number; pecas: number }>('/implantacao/limpar-estoque-de-exemplo', { corpo: { simular: false } }), onSuccess: () => qc.invalidateQueries() });
  if (limpar.data) return <div className="aviso ok" style={{ marginBottom: 12 }}>{limpar.data.pecas} peça(s) de exemplo tiradas do estoque ({limpar.data.produtos} produtos desativados).</div>;
  if (!q.data?.pecas) return null;
  return (
    <div className="aviso alerta" style={{ marginBottom: 12 }}>
      Ainda há <b>{q.data.pecas} peças de exemplo</b> da instalação no estoque ({q.data.produtos} produtos como "Anel falange Ouro 18k"). Elas não são reais e entram nas contas acima.
      <div style={{ marginTop: 8 }}><button className="botao pequeno" disabled={limpar.isPending} onClick={() => limpar.mutate()}>{limpar.isPending ? 'Tirando…' : 'Tirar as peças de exemplo'}</button></div>
      {limpar.error && <Erro erro={limpar.error} />}
    </div>
  );
}
