import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../../api';
import { Abas, Campo, Carregando, Erro, Topo } from '../../componentes/ui';
import { enviarArquivo } from '../AppConsultora';
import { CAPITULOS_GUIA, TUTORIAL } from './tutorial';

interface Video { id: string; titulo: string; descricao: string | null; url: string; mime: string; tamanho: number }

/** Linhas "m:ss Título" da descrição viram capítulos clicáveis; o resto é texto. */
function capitulos(descricao: string | null) {
  const caps: { seg: number; rotulo: string; texto: string }[] = [];
  const texto: string[] = [];
  for (const l of (descricao ?? '').split('\n')) {
    const m = l.trim().match(/^(\d{1,2}):(\d{2})\s+(.+)$/);
    if (m) caps.push({ seg: Number(m[1]) * 60 + Number(m[2]), rotulo: `${m[1]}:${m[2]}`, texto: m[3] });
    else if (l.trim()) texto.push(l.trim());
  }
  return { caps, texto: texto.join(' ') };
}
const tempo = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Treinamentos da equipe: vídeos (com capítulos) e o tutorial passo a passo do sistema. */
export function Treinamentos() {
  const [aba, setAba] = useState<'videos' | 'tutorial'>('videos');
  const [pular, setPular] = useState<{ id: string; seg: number } | null>(null);
  const q = useQuery({ queryKey: ['treinamentos'], queryFn: () => api<Video[]>('/treinamentos') });
  const guia = useMemo(() => (q.data ?? []).find((v) => capitulos(v.descricao).caps.length > 1) ?? null, [q.data]);
  return (
    <div className="coluna">
      <Topo eb="Equipe" titulo="Treinamentos" sub="Vídeos e o tutorial passo a passo da Plataforma Aritana. Use para aprender e para treinar quem chega." />
      <Abas abas={[['videos', 'Vídeos'], ['tutorial', 'Tutorial passo a passo']]} ativa={aba} mudar={setAba} />
      {aba === 'videos' ? (
        q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : <Videos lista={q.data ?? []} pular={pular} pulou={() => setPular(null)} />
      ) : (
        <Tutorial guia={guia} assistir={(seg) => { if (guia) { setPular({ id: guia.id, seg }); setAba('videos'); window.scrollTo({ top: 0 }); } }} />
      )}
    </div>
  );
}

function Videos({ lista, pular, pulou }: { lista: Video[]; pular: { id: string; seg: number } | null; pulou: () => void }) {
  const editavel = pode('configuracoes', 'editar');
  return (
    <div className="coluna">
      {!lista.length && (
        <div className="cartao">
          <b>Nenhum vídeo ainda.</b>
          <p className="muted" style={{ marginBottom: 0 }}>{editavel ? 'Adicione o primeiro vídeo logo abaixo.' : 'Quando a gestão adicionar os vídeos de treinamento, eles aparecem aqui.'} Enquanto isso, veja a aba "Tutorial passo a passo".</p>
        </div>
      )}
      {lista.map((v) => <CartaoVideo key={v.id} v={v} pularPara={pular?.id === v.id ? pular.seg : null} pulou={pulou} />)}
      {editavel && <NovoVideo />}
    </div>
  );
}

function CartaoVideo({ v, pularPara, pulou }: { v: Video; pularPara: number | null; pulou: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const { caps, texto } = capitulos(v.descricao);
  const [agora, setAgora] = useState(0);
  const ir = (s: number) => {
    const el = ref.current;
    if (!el) return;
    el.currentTime = s;
    void el.play().catch(() => undefined);
  };
  useEffect(() => {
    if (pularPara === null) return;
    const el = ref.current;
    if (!el) return;
    const fazer = () => { ir(pularPara); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); pulou(); };
    if (el.readyState >= 1) fazer();
    else el.addEventListener('loadedmetadata', fazer, { once: true });
  }, [pularPara]);
  const atual = caps.filter((c) => c.seg <= agora + 0.5).pop();
  const ehVideo = v.mime.startsWith('video/');
  return (
    <div className="cartao coluna" style={{ gap: 12 }}>
      <h3 style={{ margin: 0 }}>{v.titulo}</h3>
      {texto && <p className="muted" style={{ margin: 0 }}>{texto}</p>}
      <div className="video-grade" style={{ display: 'grid', gridTemplateColumns: caps.length ? 'minmax(0, 3fr) minmax(220px, 1fr)' : '1fr', gap: 16, alignItems: 'start' }}>
        {ehVideo ? (
          <video ref={ref} src={v.url} controls preload="metadata" playsInline style={{ width: '100%', borderRadius: 10, background: '#000', aspectRatio: '16 / 9' }} onTimeUpdate={(e) => setAgora(e.currentTarget.currentTime)} />
        ) : (
          <a className="botao" href={v.url} target="_blank" rel="noreferrer">Abrir {v.mime.includes('pdf') ? 'o PDF' : 'o arquivo'}</a>
        )}
        {caps.length > 0 && (
          <div className="coluna" style={{ gap: 2, maxHeight: 520, overflowY: 'auto' }}>
            <div className="secao" style={{ marginTop: 0 }}>Capítulos</div>
            {caps.map((c) => (
              <button key={c.seg} className="botao claro pequeno" style={{ justifyContent: 'flex-start', textAlign: 'left', fontWeight: atual?.seg === c.seg ? 700 : 400, borderColor: atual?.seg === c.seg ? 'var(--dourado)' : undefined }} onClick={() => ir(c.seg)}>
                <span className="muted" style={{ minWidth: 42, display: 'inline-block' }}>{c.rotulo}</span> {c.texto}
              </button>
            ))}
          </div>
        )}
      </div>
      <GerirVideo v={v} />
    </div>
  );
}

function GerirVideo({ v }: { v: Video }) {
  const qc = useQueryClient();
  const ocultar = useMutation({ mutationFn: () => api(`/conteudos/${v.id}`, { metodo: 'PATCH', corpo: { ativo: false } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['treinamentos'] }) });
  const apagar = useMutation({ mutationFn: () => api(`/conteudos/${v.id}`, { metodo: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['treinamentos'] }) });
  const [confirmar, setConfirmar] = useState(false);
  if (!pode('configuracoes', 'editar')) return null;
  return (
    <div className="flex" style={{ gap: 6 }}>
      <span className="muted" style={{ fontSize: 12 }}>{(v.tamanho / 1024 / 1024).toFixed(0)} MB</span>
      <button className="botao claro pequeno" disabled={ocultar.isPending} onClick={() => ocultar.mutate()}>Ocultar</button>
      {confirmar ? (
        <>
          <span className="muted" style={{ fontSize: 12 }}>Apagar de vez?</span>
          <button className="botao perigo pequeno" disabled={apagar.isPending} onClick={() => apagar.mutate()}>Sim, apagar</button>
          <button className="botao claro pequeno" onClick={() => setConfirmar(false)}>Não</button>
        </>
      ) : (
        <button className="botao perigo pequeno" onClick={() => setConfirmar(true)}>Apagar</button>
      )}
    </div>
  );
}

function NovoVideo() {
  const qc = useQueryClient();
  const [f, setF] = useState({ titulo: '', descricao: '' });
  const [arq, setArq] = useState<File | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const escolher = (a: File | null) => {
    setArq(a);
    // O vídeo-guia que a Wide entregou já vem com título e capítulos.
    if (a && /guia da plataforma aritana/i.test(a.name) && !f.titulo && !f.descricao) setF({ titulo: 'Guia completo da Plataforma Aritana', descricao: CAPITULOS_GUIA });
  };
  const adicionar = async () => {
    if (!arq) return;
    setErro(null);
    try {
      setPct(0);
      const up = await enviarArquivo(arq, setPct);
      await api('/conteudos', { corpo: { secao: 'equipe', categoria: 'sistema', titulo: f.titulo, descricao: f.descricao || null, ...up, ordem: 0 } });
      setF({ titulo: '', descricao: '' });
      setArq(null);
      qc.invalidateQueries({ queryKey: ['treinamentos'] });
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setPct(null);
    }
  };
  return (
    <div className="cartao form">
      <div className="secao l4" style={{ marginTop: 0 }}>Adicionar vídeo ou PDF de treinamento</div>
      <Campo rotulo="Arquivo" className="l2"><input type="file" accept="video/mp4,video/quicktime,video/webm,application/pdf" onChange={(e) => escolher(e.target.files?.[0] ?? null)} /></Campo>
      <Campo rotulo="Título" className="l2"><input value={f.titulo} onChange={(e) => setF({ ...f, titulo: e.target.value })} /></Campo>
      <Campo rotulo="Descrição e capítulos" className="l4" ajuda='Cada linha no formato "2:12 Pedidos e maletas" vira um capítulo clicável.'><textarea rows={5} value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} /></Campo>
      <div className="l4 flex" style={{ alignItems: 'center' }}>
        <button className="botao" disabled={!arq || f.titulo.trim().length < 2 || pct !== null} onClick={() => void adicionar()}>{pct !== null ? `Enviando… ${pct}%` : 'Adicionar'}</button>
        {arq && <span className="muted">{arq.name} · {(arq.size / 1024 / 1024).toFixed(1)} MB</span>}
      </div>
      {erro && <div className="l4"><Erro erro={new Error(erro)} /></div>}
    </div>
  );
}

function Tutorial({ guia, assistir }: { guia: Video | null; assistir: (seg: number) => void }) {
  const [ampliada, setAmpliada] = useState<string | null>(null);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 260px) minmax(0, 1fr)', gap: 20, alignItems: 'start' }} className="tutorial">
      <nav className="cartao coluna" style={{ position: 'sticky', top: 12, gap: 2, padding: 12 }} aria-label="Índice do tutorial">
        <div className="secao" style={{ marginTop: 0 }}>Índice</div>
        {TUTORIAL.map((s, i) => (
          <a key={s.id} href={`#tut-${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`tut-${s.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} style={{ padding: '5px 6px', borderRadius: 6 }}>
            <span className="muted">{String(i + 1).padStart(2, '0')}</span> {s.titulo}
          </a>
        ))}
      </nav>
      <div className="coluna" style={{ gap: 16, minWidth: 0 }}>
        {TUTORIAL.map((s, i) => (
          <section key={s.id} id={`tut-${s.id}`} className="cartao coluna" style={{ gap: 10, scrollMarginTop: 12 }}>
            <div className="flex" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <h2 style={{ margin: 0 }}><span style={{ color: 'var(--dourado)' }}>{String(i + 1).padStart(2, '0')}</span> {s.titulo}</h2>
              {guia && s.video !== undefined && <button className="botao claro pequeno" onClick={() => assistir(s.video!)}>▶ Ver no vídeo ({tempo(s.video)})</button>}
            </div>
            <div className="muted"><b>Onde fica:</b> {s.onde}</div>
            <div><b>Para que serve:</b> {s.serve}</div>
            <div style={{ display: 'grid', gridTemplateColumns: s.imagem ? 'minmax(0, 1fr) minmax(0, 1fr)' : '1fr', gap: 16, alignItems: 'start' }} className="tutorial-corpo">
              <ol style={{ margin: 0, paddingLeft: 20 }}>
                {s.passos.map((p) => <li key={p.t} style={{ marginBottom: 8 }}><b>{p.t}.</b> {p.d}</li>)}
              </ol>
              {s.imagem && (
                <button type="button" onClick={() => setAmpliada(s.imagem!)} style={{ border: 0, padding: 0, background: 'none', cursor: 'zoom-in', textAlign: s.imagem === 'app' ? 'center' : undefined }} aria-label={`Ampliar a tela de ${s.titulo}`}>
                  <img src={`/treinamentos/${s.imagem}.jpg`} alt={`Tela: ${s.titulo}`} loading="lazy" style={{ width: s.imagem === 'app' ? 'min(260px, 100%)' : '100%', borderRadius: 8, border: '1px solid var(--linha)' }} />
                </button>
              )}
            </div>
            {s.dicas && s.dicas.length > 0 && (
              <div style={{ background: 'var(--creme-2)', borderRadius: 8, padding: '8px 12px' }}>
                {s.dicas.map((d) => <div key={d} style={{ fontSize: 14 }}>💡 {d}</div>)}
              </div>
            )}
          </section>
        ))}
        <p className="muted" style={{ fontSize: 12 }}>As telas deste tutorial usam dados fictícios.</p>
      </div>
      {ampliada && (
        <div role="dialog" aria-label="Tela ampliada" onClick={() => setAmpliada(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(30,22,16,.8)', display: 'grid', placeItems: 'center', zIndex: 100, padding: 24, cursor: 'zoom-out' }}>
          <img src={`/treinamentos/${ampliada}.jpg`} alt="" style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 8 }} />
        </div>
      )}
    </div>
  );
}
