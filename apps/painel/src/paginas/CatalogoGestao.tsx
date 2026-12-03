import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, pode } from '../api';
import { dataHora, reais } from '../formato';
import { Carregando, Erro, Topo } from '../componentes/ui';

interface Peca { id: string; codigo: string; referencia: string; descricao: string; categoria: string | null; preco: number; foto: string | null; exibeCatalogo: boolean; alteradoEm: string | null; alteradoPor: string | null; saldo: number; criadoEm: string }
interface Resp { itens: Peca[]; total: number; liberadas: number; pagina: number; porPagina: number; local: string | null }

/** Produtos › Catálogo: a gestão escolhe o que as revendedoras podem pedir e o que aparece no site. */
export function CatalogoGestao() {
  const qc = useQueryClient();
  const [f, setF] = useState({ busca: '', categoriaId: '', situacao: 'fora', estoque: 'com' });
  const [pagina, setPagina] = useState(1);
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const gestao = pode('configuracoes', 'editar');
  const cats = useQuery({ queryKey: ['categorias'], queryFn: () => api<{ id: string; nome: string }[]>('/produtos/categorias') });
  const filtro = { busca: f.busca.trim() || undefined, categoriaId: f.categoriaId || undefined, situacao: f.situacao, estoque: f.estoque };
  const q = useQuery({ queryKey: ['catalogo-gestao', filtro, pagina], queryFn: () => api<Resp>(`/catalogo-gestao/pecas?${new URLSearchParams(Object.entries({ ...filtro, pagina: String(pagina) }).filter(([, x]) => x) as [string, string][])}`) });
  const liberar = useMutation({
    mutationFn: (d: { liberar: boolean; todas: boolean }) => api<{ alteradas: number }>('/catalogo-gestao/liberar', { corpo: d.todas ? { filtro, liberar: d.liberar } : { ids: [...marcadas], liberar: d.liberar } }),
    onSuccess: () => { setMarcadas(new Set()); qc.invalidateQueries({ queryKey: ['catalogo-gestao'] }); },
  });
  const mudar = (n: Partial<typeof f>) => { setF({ ...f, ...n }); setPagina(1); setMarcadas(new Set()); };
  const itens = q.data?.itens ?? [];
  const todasMarcadas = itens.length > 0 && itens.every((i) => marcadas.has(i.id));
  const confirmarTodas = (lib: boolean) => {
    const n = q.data?.total ?? 0;
    if (window.confirm(`${lib ? 'Liberar' : 'Tirar do catálogo'} todas as ${n} peças deste filtro?`)) liberar.mutate({ liberar: lib, todas: true });
  };
  return (
    <>
      <Topo eb="Produtos" titulo="Catálogo" sub={<>Só as peças liberadas aparecem para as revendedoras pedirem, nos catálogos online delas e no <Link to="/loja-online">site da loja</Link>. Peça nova entra fora do catálogo.{q.data?.local ? ` Estoque considerado: ${q.data.local}.` : ''}</>} />
      <div className="busca" style={{ flexWrap: 'wrap' }}>
        <input placeholder="Buscar por descrição, referência ou código" value={f.busca} onChange={(e) => mudar({ busca: e.target.value })} style={{ minWidth: 240 }} />
        <select value={f.categoriaId} onChange={(e) => mudar({ categoriaId: e.target.value })}><option value="">Todas as categorias</option><option value="sem">Sem categoria</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
        <select value={f.situacao} onChange={(e) => mudar({ situacao: e.target.value })}><option value="fora">Fora do catálogo</option><option value="liberadas">Liberadas</option><option value="todas">Liberadas e fora</option></select>
        <select value={f.estoque} onChange={(e) => mudar({ estoque: e.target.value })}><option value="com">Com estoque na matriz</option><option value="sem">Sem estoque</option><option value="todos">Com e sem estoque</option></select>
      </div>
      {gestao ? (
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap', margin: '10px 0' }}>
          <button className="botao" disabled={!marcadas.size || liberar.isPending} onClick={() => liberar.mutate({ liberar: true, todas: false })}>Liberar {marcadas.size || ''} marcada(s)</button>
          <button className="botao claro" disabled={!marcadas.size || liberar.isPending} onClick={() => liberar.mutate({ liberar: false, todas: false })}>Tirar {marcadas.size || ''} do catálogo</button>
          <span className="muted" style={{ alignSelf: 'center' }}>ou, para todas deste filtro:</span>
          <button className="botao claro pequeno" disabled={!q.data?.total || liberar.isPending} onClick={() => confirmarTodas(true)}>Liberar todas ({q.data?.total ?? 0})</button>
          <button className="botao claro pequeno" disabled={!q.data?.total || liberar.isPending} onClick={() => confirmarTodas(false)}>Tirar todas</button>
          {liberar.data && <span className="aviso ok" style={{ padding: '6px 10px' }}>{liberar.data.alteradas} peça(s) alterada(s).</span>}
        </div>
      ) : (
        <div className="aviso alerta" style={{ margin: '10px 0' }}>Só a gestão (diretoria) libera ou tira peças do catálogo.</div>
      )}
      {liberar.error && <Erro erro={liberar.error} />}
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : !itens.length ? <div className="cartao vazio">Nenhuma peça neste filtro.</div> : (
        <>
          <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>{q.data!.total} peça(s) no filtro · {q.data!.liberadas} liberada(s)</div>
          <table className="tabela">
            <thead><tr>{gestao && <th style={{ width: 30 }}><input type="checkbox" checked={todasMarcadas} onChange={(e) => setMarcadas(e.target.checked ? new Set([...marcadas, ...itens.map((i) => i.id)]) : new Set([...marcadas].filter((x) => !itens.some((i) => i.id === x))))} aria-label="Marcar todas desta página" /></th>}<th style={{ width: 52 }}>Foto</th><th>Peça</th><th>Categoria</th><th className="num">Preço</th><th className="num">Estoque</th><th>Catálogo</th></tr></thead>
            <tbody>
              {itens.map((p) => (
                <tr key={p.id}>
                  {gestao && <td><input type="checkbox" checked={marcadas.has(p.id)} onChange={(e) => { const n = new Set(marcadas); if (e.target.checked) n.add(p.id); else n.delete(p.id); setMarcadas(n); }} aria-label={`Marcar ${p.descricao}`} /></td>}
                  <td>{p.foto ? <img src={p.foto} alt="" style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 4, display: 'block' }} loading="lazy" /> : <span className="muted" style={{ fontSize: 11 }}>sem foto</span>}</td>
                  <td><Link to={`/produtos/${p.id}`}>{p.descricao}</Link><div className="muted" style={{ fontSize: 12 }}>{p.codigo} · ref. {p.referencia} · cadastro {dataHora(p.criadoEm)}</div></td>
                  <td>{p.categoria ?? '—'}</td>
                  <td className="num">{reais(p.preco)}</td>
                  <td className="num">{p.saldo}</td>
                  <td>{p.exibeCatalogo ? <span className="etiqueta ok">Liberada</span> : <span className="etiqueta neutra">Fora</span>}{p.alteradoPor && <div className="muted" style={{ fontSize: 11 }}>{p.alteradoPor} · {dataHora(p.alteradoEm)}</div>}{!p.foto && p.exibeCatalogo && <div className="muted" style={{ fontSize: 11, color: 'var(--alerta)' }}>sem foto no site</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex" style={{ gap: 8, justifyContent: 'center', marginTop: 10 }}>
            <button className="botao claro pequeno" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}>Anterior</button>
            <span className="muted" style={{ alignSelf: 'center' }}>Página {pagina} de {Math.max(1, Math.ceil(q.data!.total / q.data!.porPagina))}</span>
            <button className="botao claro pequeno" disabled={pagina * q.data!.porPagina >= q.data!.total} onClick={() => setPagina(pagina + 1)}>Próxima</button>
          </div>
        </>
      )}
    </>
  );
}
