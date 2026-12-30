import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Campo, Carregando, Erro } from '../componentes/ui';

interface Atributo { id: string; value_id?: string; value_name?: string }
export interface AnuncioMl { itemId: string | null; status: string; link: string | null; erro: string | null; atributos: Atributo[]; categoriaNome: string | null }
interface Ficha { categoria: { id: string; nome: string } | null; sugestoes: { id: string; nome: string }[]; campos: { id: string; nome: string; obrigatorio: boolean; opcoes: { id: string; nome: string }[]; livre: boolean; dica: string | null }[]; valores: Atributo[]; copiados: boolean }

export const STATUS_ML: Record<string, { nome: string; classe: string }> = {
  active: { nome: 'no ar', classe: 'ok' }, paused: { nome: 'pausado', classe: 'alerta' }, closed: { nome: 'encerrado', classe: '' }, under_review: { nome: 'em revisão no ML', classe: 'alerta' }, inactive: { nome: 'inativo no ML', classe: 'erro' }, publicando: { nome: 'publicando…', classe: 'alerta' },
};

/** Categoria, ficha técnica e publicação de uma peça. */
export function AnuncioPeca({ id, anuncio, pendencias, disponivel }: { id: string; anuncio: AnuncioMl | null; pendencias: string[]; disponivel: number }) {
  const qc = useQueryClient();
  const publicado = !!anuncio?.itemId && anuncio.status !== 'closed';
  const [categoria, setCategoria] = useState<string | undefined>();
  const [valores, setValores] = useState<Record<string, Atributo>>({});
  const [codigo, setCodigo] = useState('');
  const f = useQuery({ queryKey: ['ml-ficha', id, categoria], queryFn: () => api<Ficha>(`/marketplace/ml/${id}/ficha${categoria ? `?categoria=${categoria}` : ''}`), enabled: !publicado, staleTime: Infinity });
  useEffect(() => { if (f.data) setValores(Object.fromEntries(f.data.valores.map((v) => [v.id, v]))); }, [f.data]);
  const fim = () => { qc.invalidateQueries({ queryKey: ['ml-preparo'] }); qc.invalidateQueries({ queryKey: ['ml-conta'] }); };
  const salvar = () => api(`/marketplace/ml/${id}/ficha`, { metodo: 'PUT', corpo: { categoriaId: f.data!.categoria!.id, atributos: Object.values(valores).filter((v) => v.value_id || v.value_name?.trim()) } });
  const acao = useMutation({
    mutationFn: async (q: 'salvar' | 'conferir' | 'publicar' | 'active' | 'paused' | 'vincular') => {
      if (q === 'active' || q === 'paused') return api(`/marketplace/ml/${id}/status`, { corpo: { status: q } });
      if (q === 'vincular') return api(`/marketplace/ml/${id}/vincular`, { corpo: { codigo } });
      await salvar();
      if (q !== 'salvar') return api(`/marketplace/ml/${id}/${q}`, { corpo: {} });
    },
    onSettled: fim,
  });
  if (publicado) {
    const st = STATUS_ML[anuncio!.status] ?? { nome: anuncio!.status, classe: '' };
    return (
      <div className="coluna" style={{ gap: 8 }}>
        <div className="secao" style={{ marginTop: 0 }}>Anúncio</div>
        <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className={`etiqueta ${st.classe}`}>{st.nome}</span><b>{anuncio!.itemId}</b>
          {anuncio!.link && <a className="botao claro pequeno" href={anuncio!.link} target="_blank" rel="noreferrer">Ver no Mercado Livre</a>}
          {anuncio!.status === 'active' && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => acao.mutate('paused')}>Pausar</button>}
          {anuncio!.status === 'paused' && <button className="botao pequeno" disabled={acao.isPending} onClick={() => acao.mutate('active')}>Reativar</button>}
        </div>
        {anuncio!.erro && <div className="aviso alerta">{anuncio!.erro}</div>}
        {acao.error && <Erro erro={acao.error} />}
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>Estoque e preço são mandados sozinhos quando mudam aqui. Título, fotos e ficha técnica de um anúncio que já está no ar se alteram no Mercado Livre.</p>
      </div>
    );
  }
  const d = f.data;
  const ops = d ? [...d.sugestoes, ...(d.categoria && !d.sugestoes.some((s) => s.id === d.categoria!.id) ? [d.categoria] : [])] : [];
  return (
    <div className="coluna" style={{ gap: 8 }}>
      <div className="secao" style={{ marginTop: 0 }}>Publicar no Mercado Livre</div>
      {f.isLoading ? <Carregando /> : f.error ? <Erro erro={f.error} /> : d && (
        <>
          {d.copiados && <div className="aviso" style={{ fontSize: 13 }}>Preenchido igual à última peça desta categoria. Confira antes de publicar.</div>}
          <div className="form">
            <Campo rotulo="Categoria" className="l4" ajuda={d.categoria?.nome}><select value={d.categoria?.id ?? ''} onChange={(e) => setCategoria(e.target.value)}>{!d.categoria && <option value="">Nenhuma sugestão: melhore o título e salve</option>}{ops.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            {d.campos.map((c) => {
              const v = valores[c.id];
              const por = (nome: string) => { const o = c.opcoes.find((x) => x.nome.toLowerCase() === nome.trim().toLowerCase()); setValores({ ...valores, [c.id]: o ? { id: c.id, value_id: o.id, value_name: o.nome } : { id: c.id, value_name: nome } }); };
              return (
                <Campo key={c.id} rotulo={`${c.nome}${c.obrigatorio ? ' *' : ''}`} ajuda={c.dica ?? undefined}>
                  {c.livre ? <><input list={c.opcoes.length ? `ml-${id}-${c.id}` : undefined} value={v?.value_name ?? ''} onChange={(e) => por(e.target.value)} />{c.opcoes.length > 0 && <datalist id={`ml-${id}-${c.id}`}>{c.opcoes.map((o) => <option key={o.id} value={o.nome} />)}</datalist>}</>
                    : <select value={v?.value_name ?? ''} onChange={(e) => por(e.target.value)}><option value="">Escolha…</option>{c.opcoes.map((o) => <option key={o.id} value={o.nome}>{o.nome}</option>)}</select>}
                </Campo>
              );
            })}
          </div>
        </>
      )}
      {pendencias.length > 0 && <div className="aviso alerta">Complete e salve os dados da peça (acima) antes de publicar.</div>}
      {disponivel <= 0 && <div className="aviso alerta">Sem peça no local do Mercado Livre. <Link to="/estoque">Transfira pelo Estoque</Link> a quantidade que vai ser vendida lá.</div>}
      {anuncio?.erro && !acao.isPending && !acao.error && <div className="aviso alerta">{anuncio.erro}</div>}
      {acao.error && <Erro erro={acao.error} />}
      {acao.isSuccess && acao.variables === 'conferir' && <div className="aviso ok">O Mercado Livre aceitou os dados. Pode publicar.</div>}
      {acao.isSuccess && acao.variables === 'salvar' && <div className="aviso ok">Ficha salva.</div>}
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="botao claro" disabled={!d?.categoria || acao.isPending} onClick={() => acao.mutate('salvar')}>Salvar ficha</button>
        <button className="botao claro" disabled={!d?.categoria || acao.isPending || !!pendencias.length || disponivel <= 0} onClick={() => acao.mutate('conferir')}>Conferir com o Mercado Livre</button>
        <button className="botao" disabled={!d?.categoria || acao.isPending || !!pendencias.length || disponivel <= 0} onClick={() => window.confirm(`Publicar agora? O anúncio entra no ar com ${disponivel} peça(s).`) && acao.mutate('publicar')}>{acao.isPending && acao.variables === 'publicar' ? 'Publicando…' : 'Publicar'}</button>
      </div>
      <details><summary className="muted">Esta peça já tem anúncio feito à mão?</summary>
        <div className="flex" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}><input placeholder="Código MLB… ou link do anúncio" value={codigo} onChange={(e) => setCodigo(e.target.value)} style={{ maxWidth: 360 }} /><button className="botao claro pequeno" disabled={!codigo.trim() || acao.isPending} onClick={() => acao.mutate('vincular')}>Ligar o anúncio</button></div>
        <p className="muted" style={{ fontSize: 12 }}>O preço de lá é mantido, e o estoque do anúncio passa a seguir o local do Mercado Livre.</p>
      </details>
    </div>
  );
}
