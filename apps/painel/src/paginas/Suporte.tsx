import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MODULOS } from '@aritana/regras';
import { api } from '../api';
import { dataHora } from '../formato';
import { Campo, Carregando, Erro, Topo, camposComErro } from '../componentes/ui';
import { TextoLinks } from '../componentes/TextoLinks';
import { reduzirFoto } from '../componentes/ia';

const STATUS: Record<string, [string, string]> = {
  aberto: ['alerta', 'Aberto'],
  andamento: ['marrom', 'Em andamento'],
  em_analise: ['alerta', 'Em análise'],
  em_desenvolvimento: ['marrom', 'Em desenvolvimento'],
  aguardando_cliente: ['alerta', 'Aguardando você'],
  resolvido: ['ok', 'Resolvido'],
  fechado: ['neutra', 'Encerrado'],
};
const CATEGORIA: Record<string, string> = { erro: 'Erro / problema', duvida: 'Dúvida', melhoria: 'Melhoria / ideia', acesso: 'Acesso / senha', financeiro: 'Financeiro', outro: 'Outro', conteudo: 'Conteúdo' };
const PRIORIDADE: Record<string, string> = { baixa: 'Baixa', media: 'Normal', alta: 'Alta', urgente: 'Urgente (parou a operação)' };
const encerrado = (s: string) => s === 'resolvido' || s === 'fechado';

interface Item { id: string; numero: number; titulo: string; categoria: string; prioridade: string; status: string; autor: string | null; atualizadoEm: string; respondido: boolean }
interface Detalhe { id: string; numero: number; titulo: string; categoria: string; prioridade: string; status: string; criadoEm: string; mensagens: { id: string; daWide: boolean; autor: string | null; texto: string; criadoEm: string }[]; arquivos: { nome: string; url: string }[]; podeEditarTexto: boolean; acompanhar: string | null }
interface Anexo { nome: string; base64: string; tipo: string; previa: string }

/** Prints da tela: ficam leves (reduzidos) para não travar o envio. */
function Anexos({ lista, mudar }: { lista: Anexo[]; mudar: (l: Anexo[]) => void }) {
  const [erro, setErro] = useState<string | null>(null);
  const escolher = async (arquivos: FileList | null) => {
    setErro(null);
    const novos: Anexo[] = [];
    for (const f of Array.from(arquivos ?? []).slice(0, 5 - lista.length)) {
      try {
        if (f.type.startsWith('image/')) {
          const r = await reduzirFoto(f, 1800);
          novos.push({ nome: f.name.replace(/\.\w+$/, '') + '.jpg', base64: r.base64, tipo: r.mime, previa: r.previa });
        } else {
          if (f.size > 8_000_000) throw new Error(`${f.name} é grande demais (máx. 8 MB).`);
          const b64 = await new Promise<string>((ok, falha) => { const l = new FileReader(); l.onload = () => ok(String(l.result).replace(/^data:[^,]+,/, '')); l.onerror = () => falha(new Error('Não deu para ler o arquivo.')); l.readAsDataURL(f); });
          novos.push({ nome: f.name, base64: b64, tipo: f.type || 'application/octet-stream', previa: '' });
        }
      } catch (e) {
        setErro((e as Error).message);
      }
    }
    mudar([...lista, ...novos]);
  };
  return (
    <div className="coluna" style={{ gap: 6 }}>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {lista.map((a, i) => (
          <span key={i} className="etiqueta neutra" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            {a.previa ? <img src={a.previa} alt="" style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 4 }} /> : '📎'} {a.nome}
            <button className="link" aria-label={`Tirar ${a.nome}`} onClick={() => mudar(lista.filter((_, j) => j !== i))}>✕</button>
          </span>
        ))}
        {lista.length < 5 && (
          <label className="botao claro pequeno" style={{ cursor: 'pointer' }}>
            📎 Anexar print ou arquivo
            <input type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { void escolher(e.target.files); e.target.value = ''; }} />
          </label>
        )}
      </div>
      {erro && <span className="muted" style={{ color: 'var(--erro)', fontSize: 13 }}>{erro}</span>}
    </div>
  );
}

export function Suporte() {
  const qc = useQueryClient();
  const lista = useQuery({ queryKey: ['chamados'], queryFn: () => api<{ conectado: boolean; itens: Item[] }>('/suporte/chamados'), refetchInterval: 60_000 });
  const status = useQuery({ queryKey: ['suporte-status'], queryFn: () => api<any>('/suporte/status') });
  const [sel, setSel] = useState<string | null>(null);
  const [novo, setNovo] = useState(false);
  const [mostrarEncerrados, setMostrarEncerrados] = useState(false);
  const itens = lista.data?.itens ?? [];
  const visiveis = itens.filter((c) => mostrarEncerrados || !encerrado(c.status));
  const voltar = () => { setSel(null); setNovo(false); };
  return (
    <>
      <Topo eb="Suporte" titulo="Fale com a Wide" sub="12 meses de suporte, correções e ajustes incluídos." acoes={!novo && <button className="botao" onClick={() => { setNovo(true); setSel(null); }}>+ Abrir chamado</button>} />
      <div className="suporte">
        <div className="coluna" style={{ minWidth: 0 }}>
          {novo ? (
            <NovoChamado cancelar={voltar} aoCriar={(id) => { setNovo(false); setSel(id); qc.invalidateQueries({ queryKey: ['chamados'] }); }} />
          ) : sel ? (
            <Chamado id={sel} voltar={voltar} />
          ) : lista.isLoading ? (
            <Carregando />
          ) : lista.error ? (
            <Erro erro={lista.error} />
          ) : (
            <>
              {!lista.data!.conectado && <div className="aviso alerta">O suporte ainda não está ligado ao Hub da Wide: os chamados ficam só aqui no sistema.</div>}
              {visiveis.length === 0 ? (
                <div className="cartao vazio">{itens.length ? 'Nenhum chamado aberto agora.' : 'Nenhum chamado ainda. Teve um problema ou uma dúvida? Abra um chamado.'}</div>
              ) : (
                <div className="cartao" style={{ padding: 0 }}>
                  {visiveis.map((c) => {
                    const [k, t] = STATUS[c.status] ?? ['neutra', c.status];
                    return (
                      <button key={c.id} className="suporte-item" onClick={() => setSel(c.id)}>
                        <div style={{ minWidth: 0 }}>
                          <b>Nº {c.numero} · {c.titulo}</b>
                          <div className="muted" style={{ fontSize: 13 }}>{CATEGORIA[c.categoria] ?? c.categoria}{c.autor ? ` · ${c.autor}` : ''} · {dataHora(c.atualizadoEm)}</div>
                        </div>
                        <div className="coluna" style={{ gap: 4, alignItems: 'flex-end' }}>
                          <span className={`etiqueta ${k}`}>{t}</span>
                          {c.respondido && !encerrado(c.status) && <span className="etiqueta ok">Wide respondeu</span>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
              {itens.some((c) => encerrado(c.status)) && <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setMostrarEncerrados(!mostrarEncerrados)}>{mostrarEncerrados ? 'Esconder os encerrados' : `Ver os encerrados (${itens.filter((c) => encerrado(c.status)).length})`}</button>}
            </>
          )}
        </div>
        <div className="cartao coluna">
          <h3>Status do sistema</h3>
          {status.data && (
            <>
              <div className="resumo-linha"><span>Sistema</span><span className="etiqueta ok">No ar</span></div>
              <div className="resumo-linha"><span>Banco de dados</span><span>{status.data.sistema.banco}</span></div>
              {status.data.integracoes.map((i: any) => <div key={i.nome} className="resumo-linha"><span>{i.nome}</span>{i.ligada ? <span className="etiqueta ok">Ligada</span> : <span className="etiqueta neutra">Desligada</span>}</div>)}
              <div className="resumo-linha"><span>Último backup</span><span className="muted">{status.data.ultimoBackup ?? 'configurado na VPS'}</span></div>
              <p className="muted">Versão {status.data.sistema.versao}</p>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function NovoChamado({ aoCriar, cancelar }: { aoCriar: (id: string) => void; cancelar: () => void }) {
  const [f, setF] = useState({ titulo: '', categoria: 'duvida', modulo: '', prioridade: 'media', descricao: '' });
  const [anexos, setAnexos] = useState<Anexo[]>([]);
  const criar = useMutation({ mutationFn: () => api<{ id: string }>('/suporte/chamados', { corpo: { ...f, modulo: f.modulo || null, anexos: anexos.map(({ previa: _p, ...a }) => a) } }), onSuccess: (c) => aoCriar(c.id) });
  const erros = camposComErro(criar.error);
  return (
    <div className="cartao form">
      <div className="secao">Novo chamado</div>
      <Campo rotulo="Assunto" className="l2" erro={erros.titulo}><input value={f.titulo} onChange={(e) => setF({ ...f, titulo: e.target.value })} placeholder="Em poucas palavras" maxLength={150} /></Campo>
      <Campo rotulo="Tipo"><select value={f.categoria} onChange={(e) => setF({ ...f, categoria: e.target.value })}>{['erro', 'duvida', 'melhoria', 'acesso', 'financeiro', 'outro'].map((k) => <option key={k} value={k}>{CATEGORIA[k]}</option>)}</select></Campo>
      <Campo rotulo="Prioridade"><select value={f.prioridade} onChange={(e) => setF({ ...f, prioridade: e.target.value })}>{Object.entries(PRIORIDADE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Campo>
      <Campo rotulo="Onde no sistema" className="l2"><select value={f.modulo} onChange={(e) => setF({ ...f, modulo: e.target.value })}><option value="">—</option>{MODULOS.map((m) => <option key={m.chave} value={m.nome}>{m.nome}</option>)}</select></Campo>
      <Campo rotulo="O que aconteceu" className="l4" erro={erros.descricao}><textarea rows={5} value={f.descricao} onChange={(e) => setF({ ...f, descricao: e.target.value })} placeholder="O que você fez, o que esperava e o que apareceu" /></Campo>
      <div className="l4"><Anexos lista={anexos} mudar={setAnexos} /></div>
      <div className="l4 coluna" style={{ gap: 8 }}>
        {criar.error && !Object.keys(erros).length && <Erro erro={criar.error} />}
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="botao" disabled={f.titulo.trim().length < 5 || f.descricao.trim().length < 10 || criar.isPending} onClick={() => criar.mutate()}>{criar.isPending ? 'Enviando…' : 'Enviar chamado'}</button>
          <button className="botao claro" disabled={criar.isPending} onClick={cancelar}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}

function Chamado({ id, voltar }: { id: string; voltar: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['chamado', id], queryFn: () => api<Detalhe>(`/suporte/chamados/${id}`), refetchInterval: 30_000 });
  const [texto, setTexto] = useState('');
  const [anexos, setAnexos] = useState<Anexo[]>([]);
  const [editando, setEditando] = useState<{ titulo: string; prioridade: string; categoria: string; descricao: string } | null>(null);
  const [cancelando, setCancelando] = useState<string | null>(null);
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['chamado', id] }); qc.invalidateQueries({ queryKey: ['chamados'] }); };
  const responder = useMutation({ mutationFn: () => api(`/suporte/chamados/${id}/mensagens`, { corpo: { texto, anexos: anexos.map(({ previa: _p, ...a }) => a) } }), onSuccess: () => { setTexto(''); setAnexos([]); atualizar(); } });
  const editar = useMutation({
    mutationFn: () => {
      const c = q.data!;
      const e = editando!;
      return api(`/suporte/chamados/${id}/editar`, { corpo: { ...(e.titulo !== c.titulo ? { titulo: e.titulo } : {}), ...(e.prioridade !== c.prioridade ? { prioridade: e.prioridade } : {}), ...(e.categoria !== c.categoria ? { categoria: e.categoria } : {}), ...(c.podeEditarTexto && e.descricao !== c.mensagens[0]?.texto ? { descricao: e.descricao } : {}) } });
    },
    onSuccess: () => { setEditando(null); atualizar(); },
  });
  const cancelar = useMutation({ mutationFn: () => api(`/suporte/chamados/${id}/cancelar`, { corpo: { motivo: cancelando || null } }), onSuccess: () => { setCancelando(null); atualizar(); } });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <div className="coluna"><button className="botao claro pequeno" style={{ alignSelf: 'flex-start' }} onClick={voltar}>← Voltar</button><Erro erro={q.error} /></div>;
  const c = q.data!;
  const [k, t] = STATUS[c.status] ?? ['neutra', c.status];
  const aberto = !encerrado(c.status);
  const errosEd = camposComErro(editar.error);
  return (
    <div className="cartao coluna">
      <div><button className="botao claro pequeno" onClick={voltar}>← Todos os chamados</button></div>
      <div className="flex entre" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, minWidth: 0 }}>Nº {c.numero} · {c.titulo}</h3>
        <span className={`etiqueta ${k}`}>{t}</span>
      </div>
      <div className="muted" style={{ fontSize: 13 }}>{CATEGORIA[c.categoria] ?? c.categoria} · prioridade {PRIORIDADE[c.prioridade]?.toLowerCase() ?? c.prioridade} · aberto em {dataHora(c.criadoEm)}</div>

      {aberto && !editando && cancelando === null && (
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="botao claro pequeno" onClick={() => setEditando({ titulo: c.titulo, prioridade: c.prioridade, categoria: c.categoria, descricao: c.mensagens[0]?.texto ?? '' })}>✏️ Editar</button>
          <button className="botao claro pequeno perigo" onClick={() => setCancelando('')}>Cancelar chamado</button>
        </div>
      )}
      {editando && (
        <div className="cartao form" style={{ background: 'var(--creme-2)' }}>
          <Campo rotulo="Assunto" className="l2" erro={errosEd.titulo}><input value={editando.titulo} onChange={(e) => setEditando({ ...editando, titulo: e.target.value })} maxLength={150} /></Campo>
          <Campo rotulo="Tipo"><select value={editando.categoria} onChange={(e) => setEditando({ ...editando, categoria: e.target.value })}>{['erro', 'duvida', 'melhoria', 'acesso', 'financeiro', 'outro'].map((x) => <option key={x} value={x}>{CATEGORIA[x]}</option>)}</select></Campo>
          <Campo rotulo="Prioridade"><select value={editando.prioridade} onChange={(e) => setEditando({ ...editando, prioridade: e.target.value })}>{Object.entries(PRIORIDADE).map(([x, v]) => <option key={x} value={x}>{v}</option>)}</select></Campo>
          {c.podeEditarTexto ? (
            <Campo rotulo="O que aconteceu" className="l4" erro={errosEd.descricao}><textarea rows={4} value={editando.descricao} onChange={(e) => setEditando({ ...editando, descricao: e.target.value })} /></Campo>
          ) : (
            <p className="muted l4" style={{ margin: 0 }}>A Wide já respondeu: para completar o pedido, mande uma mensagem abaixo.</p>
          )}
          <div className="l4 coluna" style={{ gap: 8 }}>
            {editar.error && !Object.keys(errosEd).length && <Erro erro={editar.error} />}
            <div className="flex" style={{ gap: 8 }}>
              <button className="botao" disabled={editar.isPending} onClick={() => editar.mutate()}>{editar.isPending ? 'Salvando…' : 'Salvar'}</button>
              <button className="botao claro" disabled={editar.isPending} onClick={() => setEditando(null)}>Voltar</button>
            </div>
          </div>
        </div>
      )}
      {cancelando !== null && (
        <div className="cartao coluna" style={{ background: 'var(--creme-2)', gap: 8 }}>
          <b>Cancelar este chamado?</b>
          <Campo rotulo="Motivo (opcional)"><input value={cancelando} onChange={(e) => setCancelando(e.target.value)} placeholder="Ex.: resolvi aqui / abri por engano" /></Campo>
          {cancelar.error && <Erro erro={cancelar.error} />}
          <div className="flex" style={{ gap: 8 }}>
            <button className="botao perigo" disabled={cancelar.isPending} onClick={() => cancelar.mutate()}>{cancelar.isPending ? 'Cancelando…' : 'Cancelar o chamado'}</button>
            <button className="botao claro" disabled={cancelar.isPending} onClick={() => setCancelando(null)}>Voltar</button>
          </div>
        </div>
      )}

      {c.mensagens.map((m) => (
        <div key={m.id} className={`suporte-msg ${m.daWide ? 'wide' : ''}`}>
          <div className="muted" style={{ fontSize: 12 }}>{m.daWide ? 'Wide' : m.autor ?? 'Aritana'} · {dataHora(m.criadoEm)}</div>
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><TextoLinks texto={m.texto} /></div>
        </div>
      ))}
      {c.arquivos.length > 0 && (
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          {c.arquivos.map((a, i) => <a key={i} className="botao claro pequeno" href={a.url} target="_blank" rel="noreferrer">📎 {a.nome}</a>)}
        </div>
      )}
      {aberto ? (
        <>
          <textarea rows={3} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escreva uma mensagem para a Wide" />
          <Anexos lista={anexos} mudar={setAnexos} />
          {responder.error && <Erro erro={responder.error} />}
          <div><button className="botao" disabled={texto.trim().length < 2 || responder.isPending} onClick={() => responder.mutate()}>{responder.isPending ? 'Enviando…' : 'Enviar'}</button></div>
        </>
      ) : (
        <p className="muted">Chamado encerrado. Precisa de mais alguma coisa? Abra um novo chamado.</p>
      )}
    </div>
  );
}
