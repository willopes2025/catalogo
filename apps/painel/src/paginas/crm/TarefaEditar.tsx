import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Erro } from '../../componentes/ui';
import { usarUsuariosDoCrm } from './comum';

export const usarTemas = () => useQuery({ queryKey: ['agenda', 'temas'], queryFn: () => api<string[]>('/agenda/temas'), staleTime: 60_000 });

/** Tema da tarefa (Reunião, Garantia, Acompanhar…), com a opção de criar um tema novo na hora. */
export function EscolherTema({ valor, mudar, estilo }: { valor: string; mudar: (t: string) => void; estilo?: React.CSSProperties }) {
  const qc = useQueryClient();
  const temas = usarTemas();
  const [novo, setNovo] = useState<string | null>(null);
  const criar = useMutation({
    mutationFn: (tema: string) => api<string[]>('/agenda/temas', { corpo: { tema } }),
    onSuccess: (lista, tema) => { qc.setQueryData(['agenda', 'temas'], lista); mudar(lista.find((t) => t.toLowerCase() === tema.toLowerCase()) ?? tema); setNovo(null); },
  });
  if (novo !== null) {
    return (
      <span style={{ display: 'inline-flex', gap: 4, ...estilo }}>
        <input autoFocus placeholder="Novo tema" value={novo} maxLength={40} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (novo.trim().length >= 2) criar.mutate(novo.trim()); } if (e.key === 'Escape') setNovo(null); }} style={{ minWidth: 0, width: 130 }} aria-label="Nome do novo tema" />
        <button type="button" className="botao pequeno" disabled={novo.trim().length < 2 || criar.isPending} onClick={() => criar.mutate(novo.trim())}>OK</button>
        <button type="button" className="botao claro pequeno" onClick={() => setNovo(null)}>×</button>
      </span>
    );
  }
  return (
    <select aria-label="Tema da tarefa" value={valor} onChange={(e) => (e.target.value === '__novo' ? setNovo('') : mudar(e.target.value))} style={estilo}>
      <option value="">Sem tema</option>
      {temas.data?.map((t) => <option key={t} value={t}>{t}</option>)}
      <option value="__novo">+ Novo tema…</option>
    </select>
  );
}

/** Data no formato do campo datetime-local, no horário de Brasília. */
const paraCampo = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600_000).toISOString().slice(0, 16);

/** Botões ✏️ e 🗑 de uma tarefa (no card e na conversa), com a edição na própria linha. */
export function AcoesTarefa({ t, aoMudar }: { t: { id: string; titulo: string; venceEm: string; responsavelId?: string | null; tema?: string | null }; aoMudar: () => void }) {
  const [editando, setEditando] = useState(false);
  const [f, setF] = useState({ titulo: t.titulo, venceEm: paraCampo(t.venceEm), responsavelId: t.responsavelId ?? '', tema: t.tema ?? '' });
  const usuarios = usarUsuariosDoCrm();
  const salvar = useMutation({
    mutationFn: () => api(`/crm/tarefas/${t.id}`, { metodo: 'PATCH', corpo: { titulo: f.titulo.trim(), tema: f.tema || null, venceEm: `${f.venceEm}:00-03:00`, responsavelId: f.responsavelId || null } }),
    onSuccess: () => { setEditando(false); aoMudar(); },
  });
  const excluir = useMutation({ mutationFn: () => api(`/crm/tarefas/${t.id}`, { metodo: 'DELETE' }), onSuccess: aoMudar });
  const parar = (e: React.SyntheticEvent) => { e.preventDefault(); e.stopPropagation(); };
  if (editando) {
    return (
      <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        <input value={f.titulo} maxLength={200} onChange={(e) => setF({ ...f, titulo: e.target.value })} aria-label="O que fazer" />
        <EscolherTema valor={f.tema} mudar={(tema) => setF({ ...f, tema })} />
        <input type="datetime-local" value={f.venceEm} onChange={(e) => setF({ ...f, venceEm: e.target.value })} aria-label="Para quando" />
        <select value={f.responsavelId} onChange={(e) => setF({ ...f, responsavelId: e.target.value })} aria-label="Responsável">
          <option value="">Sem responsável</option>
          {usuarios.data?.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
        </select>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="botao pequeno" disabled={f.titulo.trim().length < 2 || !f.venceEm || salvar.isPending} onClick={(e) => { parar(e); salvar.mutate(); }}>Salvar</button>
          <button type="button" className="botao claro pequeno" onClick={(e) => { parar(e); setEditando(false); }}>Cancelar</button>
        </div>
        {salvar.error && <Erro erro={salvar.error} />}
      </div>
    );
  }
  return (
    <span style={{ display: 'inline-flex', gap: 2, marginLeft: 4 }}>
      <button type="button" className="botao claro pequeno" title="Editar tarefa" aria-label={`Editar a tarefa ${t.titulo}`} style={{ padding: '2px 6px' }} onClick={(e) => { parar(e); setF({ titulo: t.titulo, venceEm: paraCampo(t.venceEm), responsavelId: t.responsavelId ?? '', tema: t.tema ?? '' }); setEditando(true); }}>✏️</button>
      <button type="button" className="botao claro pequeno" title="Excluir tarefa" aria-label={`Excluir a tarefa ${t.titulo}`} style={{ padding: '2px 6px' }} disabled={excluir.isPending} onClick={(e) => { parar(e); if (window.confirm(`Excluir a tarefa "${t.titulo}"?`)) excluir.mutate(); }}>🗑</button>
      {excluir.error && <Erro erro={excluir.error} />}
    </span>
  );
}

/** Etiqueta do tema na lista de tarefas. */
export const EtiquetaTema = ({ tema }: { tema?: string | null }) => (tema ? <span className="etiqueta neutra" style={{ fontSize: 11, marginRight: 6 }}>{tema}</span> : null);
