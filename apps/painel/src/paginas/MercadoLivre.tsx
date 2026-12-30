import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { centavosParaTexto, paraCentavos, reais } from '../formato';
import { Campo, Carregando, Erro, Indicador, Topo } from '../componentes/ui';
import { FotoPeca } from '../componentes/Peca';
import { ContaMercadoLivre, usarContaMl } from './MercadoLivreConta';
import { AnuncioPeca, STATUS_ML, type AnuncioMl } from './MercadoLivreAnuncio';
import { PedidosMercadoLivre } from './MercadoLivrePedidos';

interface Pacote { altura: number; largura: number; comprimento: number }
interface Sugestao { fotos: { url: string; estilo: string }[]; titulo?: string; descricao?: string; peso?: number; pacote?: Pacote; preco?: number; estimados: string[]; avisos: string[]; geradoEm: string }
interface Item {
  id: string; referencia: string | null; codigoBarras: string; descricao: string; categoria: string | null; preco: number; precoMarketplace: number | null;
  fotos: string[]; tituloMarketplace: string | null; descricaoCompleta: string | null; medidas: Record<string, number>; dadosEstimados: string[];
  sugestao: Sugestao | null; estoque: number; pendencias: string[]; anuncio: AnuncioMl | null;
}
interface Execucao { rodando: boolean; total: number; feitos: number; atual: string | null; falhas: { peca: string; erro: string }[]; fim: string | null }

const NOME_PEND: Record<string, string> = { sem_foto: 'sem foto real', fotos: 'menos de 3 fotos', titulo: 'título', descricao: 'descrição', peso: 'peso', embalagem: 'embalagem', preco: 'preço ML', estoque: 'sem estoque na matriz' };
const NOME_ESTILO: Record<string, string> = { fundo_branco: 'Fundo branco', modelo: 'Na modelo', ambiente: 'Ambiente' };
const TITULO_MAX = 60;

/** Mercado Livre: conta, peças (preparo e anúncio) e pedidos. */
export function MercadoLivre() {
  const [params, setParams] = useSearchParams();
  const verPedidos = pode('vendas', 'ver');
  const aba = params.get('aba') === 'pedidos' && verPedidos ? 'pedidos' : 'pecas';
  const conta = usarContaMl();
  return (
    <div className="coluna">
      <Topo eb="Produtos" titulo="Mercado Livre" sub="Prepare as peças, publique e acompanhe os pedidos. Estoque e preço seguem o sistema." acoes={<Link className="botao claro" to="/produtos">Voltar a Produtos</Link>} />
      <ContaMercadoLivre />
      {verPedidos && <div className="flex" style={{ gap: 8 }}>
        <button className={`botao pequeno ${aba === 'pecas' ? '' : 'claro'}`} onClick={() => setParams({})}>Peças e anúncios</button>
        <button className={`botao pequeno ${aba === 'pedidos' ? '' : 'claro'}`} onClick={() => setParams({ aba: 'pedidos' })}>Pedidos</button>
      </div>}
      {aba === 'pedidos' ? <PedidosMercadoLivre conectado={!!conta.data?.conectado} /> : <Pecas conectado={!!conta.data?.conectado} disponivel={conta.data?.disponivel ?? {}} />}
    </div>
  );
}

/** Preparo das peças: seleção, o que falta e preenchimento com IA (com revisão). */
function Pecas({ conectado, disponivel }: { conectado: boolean; disponivel: Record<string, number> }) {
  const qc = useQueryClient();
  const editar = pode('produtos', 'editar');
  const [rodando, setRodando] = useState(false);
  const q = useQuery({ queryKey: ['ml-preparo'], queryFn: () => api<{ itens: Item[]; execucao: Execucao; prontas: number }>('/marketplace/ml'), refetchInterval: rodando ? 4000 : false });
  useEffect(() => { setRodando(!!q.data?.execucao.rodando); }, [q.data?.execucao.rodando]);
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const [filtro, setFiltro] = useState<'todas' | 'pendentes' | 'revisar' | 'prontas' | 'publicadas'>('todas');
  const [aberta, setAberta] = useState<string | null>(null);
  const itens = q.data?.itens ?? [];
  const noAr = (i: Item) => !!i.anuncio?.itemId && i.anuncio.status !== 'closed';
  const lista = itens.filter((i) => filtro === 'todas' || (filtro === 'publicadas' && noAr(i)) || (filtro === 'pendentes' ? i.pendencias.length > 0 : filtro === 'revisar' ? !!i.sugestao : filtro === 'prontas' && i.pendencias.length === 0));
  const tirar = useMutation({ mutationFn: (ids: string[]) => api('/marketplace/ml/selecionar', { corpo: { ids, incluir: false } }), onSuccess: () => { setMarcadas(new Set()); qc.invalidateQueries({ queryKey: ['ml-preparo'] }); } });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const ex = q.data!.execucao;
  const revisar = itens.filter((i) => i.sugestao).length;
  return (
    <div className="coluna">
      <div className="grade g4">
        <Indicador rotulo="Na seleção" valor={String(itens.length)} />
        <Indicador rotulo="Prontas para anunciar" valor={String(q.data!.prontas)} tipo="destaque" />
        <Indicador rotulo="Esperando revisão" valor={String(revisar)} />
        <Indicador rotulo="Sem foto real" valor={String(itens.filter((i) => i.pendencias.includes('sem_foto')).length)} tipo="atencao" />
      </div>
      {editar && <Adicionar />}
      {(ex.rodando || ex.fim) && (
        <div className={`aviso ${ex.rodando ? 'alerta' : 'ok'}`}>
          {ex.rodando ? <>A IA está completando as peças: {ex.feitos} de {ex.total}{ex.atual ? ` · agora: ${ex.atual}` : ''}. Pode sair da tela; continua sozinho.</> : <>Preenchimento com IA terminado: {ex.feitos} peça(s). Revise as sugestões (filtro "Para revisar").</>}
          {ex.falhas.length > 0 && <div style={{ marginTop: 6 }}>Falharam: {ex.falhas.map((f) => `${f.peca} (${f.erro})`).join('; ')}</div>}
        </div>
      )}
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={filtro} onChange={(e) => setFiltro(e.target.value as typeof filtro)} aria-label="Filtrar">
          <option value="todas">Todas ({itens.length})</option>
          <option value="pendentes">Com pendência ({itens.filter((i) => i.pendencias.length).length})</option>
          <option value="revisar">Para revisar ({revisar})</option>
          <option value="prontas">Prontas ({q.data!.prontas})</option>
          <option value="publicadas">Publicadas ({itens.filter(noAr).length})</option>
        </select>
        {editar && conectado && <Sincronizar />}
        {editar && <>
          <span className="muted">{marcadas.size ? `${marcadas.size} marcada(s):` : 'Marque as peças:'}</span>
          <Completar ids={[...marcadas]} iniciou={() => { setRodando(true); setMarcadas(new Set()); qc.invalidateQueries({ queryKey: ['ml-preparo'] }); }} ocupado={ex.rodando} />
          <button className="botao claro pequeno" disabled={!marcadas.size || tirar.isPending} onClick={() => tirar.mutate([...marcadas])}>Tirar da seleção</button>
        </>}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="tabela">
          <thead><tr>{editar && <th style={{ width: 30 }}><input type="checkbox" aria-label="Marcar todas" checked={lista.length > 0 && lista.every((i) => marcadas.has(i.id))} onChange={(e) => setMarcadas(e.target.checked ? new Set(lista.map((i) => i.id)) : new Set())} /></th>}<th></th><th>Peça</th><th className="num">Matriz</th><th className="num">Local ML</th><th className="num">Preço</th><th className="num">Preço ML</th><th>Situação</th><th></th></tr></thead>
          <tbody>
            {lista.map((i) => (
              <FragmentoLinha key={i.id} i={i} conectado={conectado} disponivel={disponivel[i.id] ?? 0} editar={editar} marcada={marcadas.has(i.id)} marcar={(v) => { const n = new Set(marcadas); v ? n.add(i.id) : n.delete(i.id); setMarcadas(n); }} aberta={aberta === i.id} abrir={() => setAberta(aberta === i.id ? null : i.id)} />
            ))}
            {!lista.length && <tr><td colSpan={9} className="vazio">{itens.length ? 'Nenhuma peça neste filtro.' : 'Nenhuma peça na seleção ainda. Use "Sugerir peças" ou adicione pelo código.'}</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>Peças em maleta não contam: "Matriz" soma depósitos e lojas, e "Local ML" é o que o Mercado Livre pode vender. Fotos geradas pela IA partem da foto real da peça e não podem mudar a peça; confira cada uma antes de aprovar. Peso e embalagem estimados ficam marcados até alguém conferir.</p>
    </div>
  );
}

function FragmentoLinha({ i, conectado, disponivel, editar, marcada, marcar, aberta, abrir }: { i: Item; conectado: boolean; disponivel: number; editar: boolean; marcada: boolean; marcar: (v: boolean) => void; aberta: boolean; abrir: () => void }) {
  return (
    <>
      <tr>
        {editar && <td><input type="checkbox" checked={marcada} onChange={(e) => marcar(e.target.checked)} aria-label={`Marcar ${i.descricao}`} /></td>}
        <td><FotoPeca src={i.fotos[0]} alt={i.descricao} /></td>
        <td><Link to={`/produtos/${i.id}`}>{i.descricao}</Link><div className="muted" style={{ fontSize: 12 }}>{i.referencia ?? i.codigoBarras}{i.categoria ? ` · ${i.categoria}` : ''} · {i.fotos.length} foto(s){i.tituloMarketplace ? ` · "${i.tituloMarketplace}"` : ''}</div></td>
        <td className="num">{i.estoque}</td>
        <td className="num">{disponivel}</td>
        <td className="num">{reais(i.preco)}</td>
        <td className="num">{i.precoMarketplace ? reais(i.precoMarketplace) : '—'}</td>
        <td>
          {i.anuncio?.itemId && <span className={`etiqueta ${STATUS_ML[i.anuncio.status]?.classe ?? ''}`} style={{ marginRight: 4 }}>{STATUS_ML[i.anuncio.status]?.nome ?? i.anuncio.status}</span>}
          {i.anuncio?.erro && <span className="etiqueta erro" title={i.anuncio.erro} style={{ marginRight: 4 }}>ver aviso</span>}
          {i.pendencias.length ? i.pendencias.map((p) => <span key={p} className={`etiqueta ${p === 'sem_foto' || p === 'estoque' ? 'erro' : 'alerta'}`} style={{ marginRight: 4 }}>{NOME_PEND[p] ?? p}</span>) : <span className="etiqueta ok">pronta</span>}
          {i.dadosEstimados.length > 0 && <span className="etiqueta" title="Preenchido por estimativa: confira">estimado: {i.dadosEstimados.join(', ')}</span>}
        </td>
        <td>{editar && <button className={`botao pequeno ${i.sugestao ? '' : 'claro'}`} onClick={abrir}>{aberta ? 'Fechar' : i.sugestao ? 'Revisar IA' : 'Abrir'}</button>}</td>
      </tr>
      {aberta && <tr><td colSpan={9} style={{ background: 'var(--creme-2)' }}><Painel i={i} fechar={abrir} />{conectado && !i.sugestao && <div style={{ padding: 8, borderTop: '1px solid var(--linha)' }}><AnuncioPeca id={i.id} anuncio={i.anuncio} pendencias={i.pendencias.filter((p) => p !== 'estoque')} disponivel={disponivel} /></div>}</td></tr>}
    </>
  );
}

function Painel({ i, fechar }: { i: Item; fechar: () => void }) {
  const qc = useQueryClient();
  const s = i.sugestao;
  const md = i.medidas ?? {};
  const [fotos, setFotos] = useState<Set<string>>(new Set((s?.fotos ?? []).map((f) => f.url)));
  const [titulo, setTitulo] = useState(s?.titulo ?? i.tituloMarketplace ?? '');
  const [descricao, setDescricao] = useState(s?.descricao ?? i.descricaoCompleta ?? '');
  const [peso, setPeso] = useState(String(s?.peso ?? md.peso ?? ''));
  const pac = s?.pacote ?? (md.pacoteAltura ? { altura: md.pacoteAltura, largura: md.pacoteLargura, comprimento: md.pacoteComprimento } : null);
  const [alt, setAlt] = useState(String(pac?.altura ?? ''));
  const [larg, setLarg] = useState(String(pac?.largura ?? ''));
  const [comp, setComp] = useState(String(pac?.comprimento ?? ''));
  const [preco, setPreco] = useState(centavosParaTexto(s?.preco ?? i.precoMarketplace ?? 0) || '');
  const num = (v: string) => (v.trim() ? Number(v.replace(',', '.')) : null);
  const pacote = num(alt) && num(larg) && num(comp) ? { altura: num(alt)!, largura: num(larg)!, comprimento: num(comp)! } : null;
  const fim = () => { qc.invalidateQueries({ queryKey: ['ml-preparo'] }); fechar(); };
  const aprovar = useMutation({
    mutationFn: () => s
      ? api(`/marketplace/ml/${i.id}/aprovar`, { corpo: { fotos: [...fotos], titulo: titulo.trim() || null, descricao: descricao.trim() || null, peso: num(peso) ? Math.round(num(peso)!) : null, pacote, preco: paraCentavos(preco) || null } })
      : api(`/marketplace/ml/${i.id}`, { metodo: 'PATCH', corpo: { titulo: titulo.trim() || null, preco: paraCentavos(preco) || null, ...(num(peso) ? { peso: Math.round(num(peso)!) } : {}), ...(pacote ? { pacote } : {}) } }).then(async (r) => {
        if (descricao.trim() && descricao.trim() !== (i.descricaoCompleta ?? '')) await api(`/produtos/${i.id}`, { metodo: 'PATCH', corpo: { descricaoCompleta: descricao.trim() } });
        return r;
      }),
    onSuccess: fim,
  });
  const descartar = useMutation({ mutationFn: () => api(`/marketplace/ml/${i.id}/descartar`, { metodo: 'POST' }), onSuccess: fim });
  const estimado = (c: string) => s?.estimados?.includes(c) || i.dadosEstimados.includes(c);
  return (
    <div className="coluna" style={{ gap: 12, padding: 8 }}>
      {s?.avisos?.length ? <div className="aviso alerta" style={{ fontSize: 13 }}>{s.avisos.join(' ')}</div> : null}
      <div>
        <div className="secao" style={{ marginTop: 0 }}>Fotos</div>
        <div className="flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {i.fotos.map((f) => <figure key={f} style={{ margin: 0, textAlign: 'center' }}><img src={f} alt="" style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--linha)' }} /><figcaption className="muted" style={{ fontSize: 11 }}>atual</figcaption></figure>)}
          {(s?.fotos ?? []).map((f) => (
            <label key={f.url} style={{ textAlign: 'center', cursor: 'pointer' }}>
              <img src={f.url} alt="" style={{ width: 120, height: 120, objectFit: 'cover', borderRadius: 8, border: `2px solid ${fotos.has(f.url) ? 'var(--dourado)' : 'var(--linha)'}`, opacity: fotos.has(f.url) ? 1 : 0.5 }} />
              <div style={{ fontSize: 12 }}><input type="checkbox" checked={fotos.has(f.url)} onChange={(e) => { const n = new Set(fotos); e.target.checked ? n.add(f.url) : n.delete(f.url); setFotos(n); }} /> IA · {NOME_ESTILO[f.estilo] ?? f.estilo}</div>
            </label>
          ))}
          {!i.fotos.length && <span className="muted">Sem foto real. Abra a <Link to={`/produtos/${i.id}`}>ficha da peça</Link> e envie uma foto (pode ser do celular); depois a IA gera as outras.</span>}
        </div>
        {s?.fotos?.length ? <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Desmarque a foto da IA que não ficou igual à peça (formato, pedras, cor do banho).</p> : null}
      </div>
      <div className="form">
        <Campo rotulo={`Título no Mercado Livre (${titulo.length}/${TITULO_MAX})`} className="l4"><input value={titulo} maxLength={TITULO_MAX} onChange={(e) => setTitulo(e.target.value)} /></Campo>
        <Campo rotulo="Descrição" className="l4"><textarea rows={6} value={descricao} onChange={(e) => setDescricao(e.target.value)} /></Campo>
        <Campo rotulo={`Peso da peça (g)${estimado('peso') ? ' · estimado' : ''}`}><input inputMode="numeric" value={peso} onChange={(e) => setPeso(e.target.value)} /></Campo>
        <Campo rotulo={`Embalagem: altura (cm)${estimado('embalagem') ? ' · estimado' : ''}`}><input inputMode="decimal" value={alt} onChange={(e) => setAlt(e.target.value)} /></Campo>
        <Campo rotulo="Largura (cm)"><input inputMode="decimal" value={larg} onChange={(e) => setLarg(e.target.value)} /></Campo>
        <Campo rotulo="Comprimento (cm)"><input inputMode="decimal" value={comp} onChange={(e) => setComp(e.target.value)} /></Campo>
        <Campo rotulo="Preço no Mercado Livre (R$)" ajuda={`Preço de etiqueta: ${reais(i.preco)}`}><input inputMode="decimal" value={preco} onChange={(e) => setPreco(e.target.value)} /></Campo>
      </div>
      {(aprovar.error || descartar.error) && <Erro erro={aprovar.error ?? descartar.error} />}
      <div className="flex" style={{ gap: 8 }}>
        <button className="botao" disabled={aprovar.isPending} onClick={() => aprovar.mutate()}>{s ? 'Aprovar e salvar na peça' : 'Salvar'}</button>
        {s && <button className="botao claro" disabled={descartar.isPending} onClick={() => descartar.mutate()}>Descartar sugestão</button>}
        <button className="botao claro" onClick={fechar}>Fechar</button>
      </div>
    </div>
  );
}

function Completar({ ids, iniciou, ocupado }: { ids: string[]; iniciou: () => void; ocupado: boolean }) {
  const [aberto, setAberto] = useState(false);
  const [op, setOp] = useState({ fotos: true, textos: true, medidas: true, preco: true, acrescimoPct: '15', altura: '4', largura: '10', comprimento: '12' });
  const ir = useMutation({
    mutationFn: () => api('/marketplace/ml/completar', { corpo: { ids, fotos: op.fotos, textos: op.textos, medidas: op.medidas, preco: op.preco, acrescimoPct: Number(op.acrescimoPct.replace(',', '.')) || 0, pacote: { altura: Number(op.altura.replace(',', '.')), largura: Number(op.largura.replace(',', '.')), comprimento: Number(op.comprimento.replace(',', '.')) } } }),
    onSuccess: () => { setAberto(false); iniciou(); },
  });
  return (
    <>
      <button className="botao pequeno" disabled={!ids.length || ocupado} onClick={() => setAberto((v) => !v)}>✨ Completar com IA</button>
      {aberto && (
        <div className="cartao coluna" style={{ gap: 8, width: '100%' }}>
          <b>Completar {ids.length} peça(s) com IA</b>
          <label><input type="checkbox" checked={op.fotos} onChange={(e) => setOp({ ...op, fotos: e.target.checked })} /> Fotos até 3 (fundo branco, na modelo e ambiente), a partir da foto real</label>
          <label><input type="checkbox" checked={op.textos} onChange={(e) => setOp({ ...op, textos: e.target.checked })} /> Título (até 60 letras) e descrição, só com os dados da peça</label>
          <label><input type="checkbox" checked={op.medidas} onChange={(e) => setOp({ ...op, medidas: e.target.checked })} /> Peso pela mediana de peças parecidas e embalagem padrão</label>
          <div className="flex" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap', paddingLeft: 22 }}>
            <span className="muted">Embalagem (cm):</span>
            <input style={{ width: 60 }} value={op.altura} onChange={(e) => setOp({ ...op, altura: e.target.value })} aria-label="Altura" />×
            <input style={{ width: 60 }} value={op.largura} onChange={(e) => setOp({ ...op, largura: e.target.value })} aria-label="Largura" />×
            <input style={{ width: 60 }} value={op.comprimento} onChange={(e) => setOp({ ...op, comprimento: e.target.value })} aria-label="Comprimento" />
          </div>
          <label><input type="checkbox" checked={op.preco} onChange={(e) => setOp({ ...op, preco: e.target.checked })} /> Preço ML = etiqueta + <input style={{ width: 50 }} value={op.acrescimoPct} onChange={(e) => setOp({ ...op, acrescimoPct: e.target.value })} aria-label="Acréscimo em porcentagem" />% (termina em ,90)</label>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>Roda em segundo plano (cada foto leva uns segundos e usa créditos da OpenAI). O resultado fica como sugestão para revisar.</p>
          {ir.error && <Erro erro={ir.error} />}
          <div className="flex" style={{ gap: 8 }}><button className="botao pequeno" disabled={ir.isPending} onClick={() => ir.mutate()}>Começar</button><button className="botao claro pequeno" onClick={() => setAberto(false)}>Cancelar</button></div>
        </div>
      )}
    </>
  );
}

function Sincronizar() {
  const qc = useQueryClient();
  const m = useMutation({ mutationFn: () => api<{ atualizados: number; erros: number }>('/marketplace/ml/sincronizar', { corpo: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['ml-preparo'] }) });
  return <><button className="botao claro pequeno" disabled={m.isPending} onClick={() => m.mutate()} title="Acontece sozinho a cada 5 minutos">{m.isPending ? 'Atualizando…' : 'Atualizar estoque e preço'}</button>{m.data && <span className="muted">{m.data.atualizados} atualizado(s){m.data.erros ? `, ${m.data.erros} com erro` : ''}</span>}{m.error && <Erro erro={m.error} />}</>;
}

function Adicionar() {
  const qc = useQueryClient();
  const [ver, setVer] = useState(false);
  const [limite, setLimite] = useState(30);
  const [codigo, setCodigo] = useState('');
  const sug = useQuery({ queryKey: ['ml-sugerir', limite], queryFn: () => api<{ id: string; referencia: string | null; descricao: string; preco: number; vendidas: number; estoque: number; foto: string | null }[]>(`/marketplace/ml/sugerir?limite=${limite}`), enabled: ver });
  const [escolha, setEscolha] = useState<Set<string>>(new Set());
  useEffect(() => { if (sug.data) setEscolha(new Set(sug.data.map((x) => x.id))); }, [sug.data]);
  const incluir = useMutation({ mutationFn: (ids: string[]) => api<{ alterados: number }>('/marketplace/ml/selecionar', { corpo: { ids, incluir: true } }), onSuccess: () => { setVer(false); setCodigo(''); qc.invalidateQueries({ queryKey: ['ml-preparo'] }); qc.invalidateQueries({ queryKey: ['ml-sugerir'] }); } });
  const porCodigo = useMutation({
    mutationFn: async () => {
      const cods = codigo.split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean);
      const ids: string[] = [];
      for (const c of cods) { const p = await api<{ id: string }>(`/produtos/codigo/${encodeURIComponent(c)}`).catch(() => null); if (p) ids.push(p.id); }
      if (!ids.length) throw new Error('Nenhum código encontrado.');
      return api<{ alterados: number }>('/marketplace/ml/selecionar', { corpo: { ids, incluir: true } });
    },
    onSuccess: () => { setCodigo(''); qc.invalidateQueries({ queryKey: ['ml-preparo'] }); },
  });
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <b>Adicionar peças</b>
        <button className="botao claro pequeno" onClick={() => setVer((v) => !v)}>{ver ? 'Fechar sugestão' : 'Sugerir peças (mais vendidas com estoque e foto)'}</button>
        <span className="muted">ou</span>
        <input style={{ maxWidth: 320 }} placeholder="Bipe ou digite códigos (separe por espaço)" value={codigo} onChange={(e) => setCodigo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && codigo.trim()) porCodigo.mutate(); }} />
        <button className="botao claro pequeno" disabled={!codigo.trim() || porCodigo.isPending} onClick={() => porCodigo.mutate()}>Adicionar</button>
        {porCodigo.error && <Erro erro={porCodigo.error} />}
      </div>
      {ver && (sug.isLoading ? <Carregando /> : sug.error ? <Erro erro={sug.error} /> : (
        <div className="coluna" style={{ gap: 6 }}>
          <div className="flex" style={{ gap: 8, alignItems: 'center' }}>
            <span className="muted">Quantas:</span>
            <select value={limite} onChange={(e) => setLimite(Number(e.target.value))}>{[10, 20, 30, 50, 100].map((n) => <option key={n}>{n}</option>)}</select>
            <button className="botao pequeno" disabled={!escolha.size || incluir.isPending} onClick={() => incluir.mutate([...escolha])}>Colocar {escolha.size} na seleção</button>
          </div>
          <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
            {(sug.data ?? []).map((p) => (
              <label key={p.id} className="cartao" style={{ padding: 8, width: 210, display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', opacity: escolha.has(p.id) ? 1 : 0.55 }}>
                <input type="checkbox" checked={escolha.has(p.id)} onChange={(e) => { const n = new Set(escolha); e.target.checked ? n.add(p.id) : n.delete(p.id); setEscolha(n); }} />
                <FotoPeca src={p.foto} alt={p.descricao} />
                <span style={{ fontSize: 12 }}>{p.descricao}<br /><span className="muted">{reais(p.preco)} · {p.vendidas} vendida(s) · estoque {p.estoque}</span></span>
              </label>
            ))}
            {!sug.data?.length && <span className="muted">Nenhuma peça com foto e estoque fora da seleção.</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
