import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ACOES, MODULOS } from '@aritana/regras';
import { api, pode } from '../api';
import { dataHora } from '../formato';
import { Campo, Carregando, Erro } from '../componentes/ui';
import { soVazios, useConsulta } from '../componentes/consultas';

// ───────────── Usuários ─────────────

export function Usuarios() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['usuarios'], queryFn: () => api<any[]>('/usuarios') });
  const [editandoNome, setEditandoNome] = useState<{ id: string; nome: string } | null>(null);
  const grupos = useQuery({ queryKey: ['grupos'], queryFn: () => api<any[]>('/grupos') });
  const [novo, setNovo] = useState({ nome: '', email: '', grupoId: '' });
  const [senha, setSenha] = useState<{ email: string; senha: string } | null>(null);
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<any[]>('/estoque/locais') });
  const [locaisDe, setLocaisDe] = useState<{ id: string; sel: string[] } | null>(null);
  const nomeLocal = (id: string) => locais.data?.find((l) => l.id === id)?.nome ?? '?';
  const criar = useMutation({
    mutationFn: () => api<any>('/usuarios', { corpo: novo }),
    onSuccess: (u) => { setSenha({ email: u.email, senha: u.senhaProvisoria }); setNovo({ nome: '', email: '', grupoId: '' }); qc.invalidateQueries({ queryKey: ['usuarios'] }); qc.invalidateQueries({ queryKey: ['grupos'] }); },
  });
  const editar = useMutation({ mutationFn: ({ id, corpo }: { id: string; corpo: any }) => api(`/usuarios/${id}`, { metodo: 'PATCH', corpo }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['usuarios'] }); qc.invalidateQueries({ queryKey: ['grupos'] }); } });
  const nova = useMutation({ mutationFn: (u: any) => api<any>(`/usuarios/${u.id}/nova-senha`, { corpo: {} }).then((r) => ({ ...r, email: u.email })), onSuccess: (r) => setSenha({ email: r.email, senha: r.senhaProvisoria }) });
  if (q.isLoading) return <Carregando />;
  return (
    <div className="coluna">
      {senha && (
        <div className="aviso ok">
          Senha provisória de <b>{senha.email}</b>: <code style={{ fontSize: 16, fontWeight: 700 }}>{senha.senha}</code><br />
          Ela aparece só agora. Repasse à pessoa por um canal seguro e peça para trocar no primeiro acesso.
        </div>
      )}
      {(criar.error || editar.error || nova.error) && <Erro erro={criar.error ?? editar.error ?? nova.error} />}
      <table className="tabela">
        <thead><tr><th>Nome</th><th>E-mail</th><th>Grupo</th><th title="Locais de onde a pessoa pode vender e ver o estoque na venda">Vende em</th><th>Último acesso</th><th>Situação</th><th></th></tr></thead>
        <tbody>
          {q.data!.map((u) => (
            <tr key={u.id}>
              <td>
                {editandoNome?.id === u.id ? (
                  <form className="flex" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); const nome = (editandoNome?.nome ?? "").trim(); if (nome.length >= 2 && nome !== u.nome) editar.mutate({ id: u.id, corpo: { nome } }, { onSuccess: () => setEditandoNome(null) }); else setEditandoNome(null); }}>
                    <input autoFocus value={editandoNome?.nome ?? ""} maxLength={120} onChange={(e) => setEditandoNome({ id: u.id, nome: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && setEditandoNome(null)} aria-label="Nome do usuário" />
                    <button className="botao pequeno" disabled={editar.isPending}>Salvar</button>
                    <button type="button" className="botao claro pequeno" onClick={() => setEditandoNome(null)}>Cancelar</button>
                  </form>
                ) : (
                  <span className="flex" style={{ gap: 6 }}>
                    <b>{u.nome}</b>
                    {pode('configuracoes', 'editar') && <button className="link" title="Editar o nome" aria-label={`Editar o nome de ${u.nome}`} onClick={() => setEditandoNome({ id: u.id, nome: u.nome })}>✎ editar</button>}
                  </span>
                )}
              </td>
              <td>{u.email}</td>
              <td>
                <select value={u.grupoId} disabled={!pode('configuracoes', 'editar')} onChange={(e) => editar.mutate({ id: u.id, corpo: { grupoId: e.target.value } })}>
                  {grupos.data?.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}
                </select>
              </td>
              <td style={{ maxWidth: 260 }}>
                {locaisDe && locaisDe.id === u.id ? (
                  <div className="coluna" style={{ gap: 4 }}>
                    {locais.data?.map((l) => (
                      <label key={l.id} className="check"><input type="checkbox" checked={(locaisDe?.sel ?? []).includes(l.id)} onChange={(e) => setLocaisDe({ id: u.id, sel: e.target.checked ? [...(locaisDe?.sel ?? []), l.id] : (locaisDe?.sel ?? []).filter((x) => x !== l.id) })} /> {l.nome}</label>
                    ))}
                    <span className="muted" style={{ fontSize: 12 }}>Nenhum marcado = vende em todos.</span>
                    <div className="flex" style={{ gap: 6 }}>
                      <button className="botao pequeno" disabled={editar.isPending} onClick={() => editar.mutate({ id: u.id, corpo: { locaisVenda: (locaisDe?.sel ?? []) } }, { onSuccess: () => setLocaisDe(null) })}>Salvar</button>
                      <button className="botao claro pequeno" onClick={() => setLocaisDe(null)}>Cancelar</button>
                    </div>
                  </div>
                ) : (
                  <span>
                    {u.locaisVenda?.length ? u.locaisVenda.map(nomeLocal).join(', ') : <span className="muted">Todos</span>}
                    {pode('configuracoes', 'editar') && <> <button className="link" onClick={() => setLocaisDe({ id: u.id, sel: u.locaisVenda ?? [] })}>✎ alterar</button></>}
                  </span>
                )}
              </td>
              <td>{dataHora(u.ultimoAcesso)}</td>
              <td>{u.ativo ? <span className="etiqueta ok">Ativo</span> : <span className="etiqueta neutra">Inativo</span>}</td>
              <td className="flex">
                {pode('configuracoes', 'editar') && <button className="botao claro pequeno" onClick={() => editar.mutate({ id: u.id, corpo: { ativo: !u.ativo } })}>{u.ativo ? 'Desativar' : 'Reativar'}</button>}
                {pode('configuracoes', 'editar') && <button className="botao claro pequeno" onClick={() => nova.mutate(u)}>Nova senha</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {pode('configuracoes', 'criar') && (
        <div className="cartao form">
          <div className="secao">Novo usuário</div>
          <Campo rotulo="Nome"><input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} /></Campo>
          <Campo rotulo="E-mail"><input type="email" value={novo.email} onChange={(e) => setNovo({ ...novo, email: e.target.value })} /></Campo>
          <Campo rotulo="Grupo"><select value={novo.grupoId} onChange={(e) => setNovo({ ...novo, grupoId: e.target.value })}><option value="">Escolha</option>{grupos.data?.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}</select></Campo>
          <div className="campo"><label>&nbsp;</label><button className="botao" disabled={!novo.nome || !novo.email || !novo.grupoId || criar.isPending} onClick={() => criar.mutate()}>Criar usuário</button></div>
        </div>
      )}
    </div>
  );
}

// ───────────── Grupos e permissões ─────────────

const NOME_ACAO: Record<string, string> = { ver: 'Ver', criar: 'Criar', editar: 'Editar', excluir: 'Excluir', exportar: 'Exportar' };

export function Grupos() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['grupos'], queryFn: () => api<any[]>('/grupos') });
  const [selId, setSelId] = useState<string>('');
  const [perm, setPerm] = useState<Record<string, string[]>>({});
  const [alterado, setAlterado] = useState(false);
  const [nome, setNome] = useState('');
  const [novoNome, setNovoNome] = useState('');
  const [excluindo, setExcluindo] = useState(false);
  const sel = q.data?.find((g) => g.id === selId) ?? q.data?.[0];
  // Carrega as permissões só ao trocar de grupo (antes recarregava a cada atualização da lista e apagava o que
  // estava marcado sem salvar, por exemplo ao voltar para a aba do navegador).
  useEffect(() => {
    if (!sel) return;
    setSelId(sel.id);
    setPerm(expandir(sel.permissoes ?? {}));
    setNome(sel.nome);
    setAlterado(false);
    setExcluindo(false);
  }, [sel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = !!perm['*']?.includes('*');
  const salvar = useMutation({
    mutationFn: () => api(`/grupos/${sel.id}`, { metodo: 'PATCH', corpo: { permissoes: perm['*'] ? perm : { mesa: [], ...perm }, ...(nome.trim() && nome.trim() !== sel.nome ? { nome: nome.trim() } : {}) } }),
    onSuccess: () => { setAlterado(false); qc.invalidateQueries({ queryKey: ['grupos'] }); qc.invalidateQueries({ queryKey: ['eu'] }); },
  });
  const criar = useMutation({ mutationFn: () => api<any>('/grupos', { corpo: { nome: novoNome.trim(), permissoes: { inicio: ['ver'], mesa: ['ver'] } } }), onSuccess: (g) => { setNovoNome(''); setSelId(g.id); qc.invalidateQueries({ queryKey: ['grupos'] }); } });
  const excluir = useMutation({ mutationFn: () => api(`/grupos/${sel.id}`, { metodo: 'DELETE' }), onSuccess: () => { setSelId(''); qc.invalidateQueries({ queryKey: ['grupos'] }); } });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const editavel = pode('configuracoes', 'editar');
  const mudar = (p: Record<string, string[]>) => { setPerm(p); setAlterado(true); };
  const alternar = (mod: string, acao: string) => {
    const atual = new Set(perm[mod] ?? []);
    atual.has(acao) ? atual.delete(acao) : atual.add(acao);
    if (acao !== 'ver' && atual.has(acao)) atual.add('ver');
    if (acao === 'ver' && !atual.has('ver')) atual.clear();
    const p = { ...perm };
    if (atual.size) p[mod] = ACOES.filter((a) => atual.has(a));
    else delete p[mod];
    mudar(p);
  };
  const linhaToda = (mod: string) => {
    const tudo = ACOES.every((a) => (perm[mod] ?? []).includes(a));
    const p = { ...perm };
    if (tudo) delete p[mod];
    else p[mod] = [...ACOES];
    mudar(p);
  };
  const trocar = (id: string) => {
    if (alterado && !window.confirm('Há permissões marcadas que não foram salvas. Trocar de grupo e descartar?')) return;
    setSelId(id);
  };
  return (
    <div className="grade lado-a-lado" style={{ gridTemplateColumns: '240px 1fr', alignItems: 'start' }}>
      <div className="cartao coluna" style={{ gap: 6 }}>
        {q.data!.map((g) => (
          <button key={g.id} className={`botao ${g.id === sel?.id ? '' : 'claro'}`} style={{ justifyContent: 'space-between' }} onClick={() => trocar(g.id)}>
            {g.nome} <span style={{ fontWeight: 400 }} title="Usuários neste grupo">{g.usuarios}</span>
          </button>
        ))}
        {pode('configuracoes', 'criar') && (
          <div className="flex" style={{ marginTop: 8 }}>
            <input placeholder="Novo grupo (setor)" value={novoNome} onChange={(e) => setNovoNome(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && novoNome.trim().length >= 2) criar.mutate(); }} />
            <button className="botao pequeno" disabled={novoNome.trim().length < 2 || criar.isPending} onClick={() => criar.mutate()}>+</button>
          </div>
        )}
      </div>
      {sel && (
        <div className="coluna">
          {(salvar.error || criar.error || excluir.error) && <Erro erro={salvar.error ?? criar.error ?? excluir.error} />}
          {salvar.isSuccess && !alterado && <div className="aviso ok">Permissões salvas. Valem em até 1 minuto para quem já está usando o sistema, sem precisar sair e entrar.</div>}
          {alterado && <div className="aviso">Você alterou as permissões deste grupo. Clique em <b>Salvar permissões</b> para valer.</div>}
          <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
            {editavel ? (
              <input style={{ maxWidth: 280 }} value={nome} onChange={(e) => { setNome(e.target.value); setAlterado(true); }} aria-label="Nome do grupo" />
            ) : <b>{sel.nome}</b>}
            <label className="check"><input type="checkbox" checked={total} disabled={!editavel} onChange={(e) => mudar(e.target.checked ? { '*': ['*'] } : expandir(sel.permissoes?.['*'] ? { inicio: ['ver'] } : sel.permissoes ?? {}))} /> Acesso total (diretoria)</label>
            {editavel && <button className="botao" onClick={() => salvar.mutate()} disabled={salvar.isPending || !alterado}>Salvar permissões</button>}
          </div>
          {!total && (
            <>
              <p className="muted" style={{ margin: 0 }}>Marque o que este setor pode fazer em cada módulo. Clique no nome do módulo para marcar ou desmarcar a linha toda. Sem "Ver", o módulo some do menu.</p>
              <table className="tabela">
                <thead><tr><th>Módulo</th>{ACOES.map((a) => <th key={a} style={{ textAlign: 'center' }}>{NOME_ACAO[a]}</th>)}</tr></thead>
                <tbody>
                  {MODULOS.map((m) => (
                    <tr key={m.chave}>
                      <td>{editavel ? <button type="button" className="link" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit', textAlign: 'left' }} onClick={() => linhaToda(m.chave)}>{m.nome}</button> : m.nome}{(m.versao as number) === 2 && <span className="muted"> · V2</span>}</td>
                      {ACOES.map((a) => <td key={a} style={{ textAlign: 'center' }}><input type="checkbox" style={{ width: 'auto' }} disabled={!editavel} checked={(perm[m.chave] ?? []).includes(a)} onChange={() => alternar(m.chave, a)} /></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {pode('configuracoes', 'excluir') && sel.usuarios === 0 && (
            excluindo ? (
              <div className="flex" style={{ gap: 6 }}><span>Excluir o grupo <b>{sel.nome}</b>?</span><button className="botao pequeno" disabled={excluir.isPending} onClick={() => excluir.mutate()}>Excluir</button><button className="botao claro pequeno" onClick={() => setExcluindo(false)}>Não</button></div>
            ) : <div><button className="botao claro pequeno" onClick={() => setExcluindo(true)}>Excluir este grupo (não tem usuários)</button></div>
          )}
        </div>
      )}
    </div>
  );
}

/** "*" num módulo vira todas as ações marcadas (para a tabela mostrar certo); módulos que não existem mais saem. */
function expandir(p: Record<string, string[]>): Record<string, string[]> {
  if (p['*']?.includes('*')) return { '*': ['*'] };
  const chaves = new Set<string>(MODULOS.map((m) => m.chave));
  const out: Record<string, string[]> = {};
  for (const [mod, acoes] of Object.entries(p)) {
    if (!chaves.has(mod) || !acoes?.length) continue;
    out[mod] = acoes.includes('*') ? [...ACOES] : ACOES.filter((a) => acoes.includes(a));
  }
  // Grupo de antes da "Minha mesa" virar módulo: ela segue o "Início".
  if (!('mesa' in p) && out.inicio?.length) out.mesa = ['ver'];
  return out;
}

// ───────────── Modelos de documento ─────────────

const TIPO_DOC: Record<string, string> = { contrato: 'Contrato', promissoria: 'Promissória', aditivo: 'Aditivo' };

export function Modelos() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['modelos'], queryFn: () => api<any[]>('/documentos/modelos') });
  const vars = useQuery({ queryKey: ['variaveis'], queryFn: () => api<{ chave: string; descricao: string }[]>('/documentos/variaveis') });
  const [sel, setSel] = useState<any | null>(null);
  const salvar = useMutation({
    mutationFn: () => {
      const { id, tipo, modeloTrabalho, titulo, conteudo, ativo } = sel;
      const corpo = { tipo, modeloTrabalho: modeloTrabalho || null, titulo, conteudo, ativo };
      return id ? api<any>(`/documentos/modelos/${id}`, { metodo: 'PATCH', corpo }) : api<any>('/documentos/modelos', { corpo });
    },
    onSuccess: (m) => { setSel(m); qc.invalidateQueries({ queryKey: ['modelos'] }); },
  });
  if (q.isLoading) return <Carregando />;
  const editavel = pode('configuracoes', 'editar');
  return (
    <div className="grade lado-a-lado" style={{ gridTemplateColumns: '300px 1fr', alignItems: 'start' }}>
      <div className="coluna">
        {q.data!.map((m) => (
          <button key={m.id} className="cartao" style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', borderColor: sel?.id === m.id ? 'var(--dourado)' : undefined, boxShadow: sel?.id === m.id ? '0 0 0 2px var(--areia)' : undefined }} onClick={() => setSel(m)}>
            <b>{TIPO_DOC[m.tipo]}</b> · v{m.versao} {!m.ativo && <span className="etiqueta neutra">inativo</span>}<div className="muted">{m.titulo}</div>
          </button>
        ))}
        {editavel && <button className="botao claro" onClick={() => setSel({ tipo: 'contrato', modeloTrabalho: 'consignado', titulo: '', conteudo: '', ativo: true })}>Novo modelo</button>}
      </div>
      {!sel ? <div className="cartao vazio">Escolha um modelo para ver ou editar.</div> : (
        <div className="coluna">
          {salvar.error && <Erro erro={salvar.error} />}
          {salvar.isSuccess && <div className="aviso ok">Modelo salvo (versão {sel.versao}). Documentos já gerados mantêm o texto antigo.</div>}
          <div className="cartao form">
            <Campo rotulo="Tipo"><select value={sel.tipo} onChange={(e) => setSel({ ...sel, tipo: e.target.value })} disabled={!editavel || !!sel.id}>{Object.entries(TIPO_DOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Campo>
            <Campo rotulo="Vale para"><select value={sel.modeloTrabalho ?? ''} onChange={(e) => setSel({ ...sel, modeloTrabalho: e.target.value || null })} disabled={!editavel}><option value="">Todos os modelos</option><option value="consignado">Consignado</option><option value="revenda">Revenda</option><option value="afiliado">Afiliada</option></select></Campo>
            <Campo rotulo="Título" className="l2"><input value={sel.titulo} onChange={(e) => setSel({ ...sel, titulo: e.target.value })} disabled={!editavel} /></Campo>
            <Campo rotulo="Texto" className="l4"><textarea rows={22} style={{ fontFamily: 'inherit', lineHeight: 1.5 }} value={sel.conteudo} onChange={(e) => setSel({ ...sel, conteudo: e.target.value })} disabled={!editavel} /></Campo>
            <div className="flex l4 entre">
              <label className="check"><input type="checkbox" checked={sel.ativo} onChange={(e) => setSel({ ...sel, ativo: e.target.checked })} disabled={!editavel} /> Ativo</label>
              {editavel && <button className="botao" onClick={() => salvar.mutate()} disabled={salvar.isPending}>Salvar modelo</button>}
            </div>
          </div>
          <div className="cartao">
            <h3 style={{ marginBottom: 8 }}>Variáveis que podem ser usadas no texto</h3>
            <div className="grade g3" style={{ gap: 4 }}>{vars.data?.map((v) => <div key={v.chave} className="muted"><code>{`{{${v.chave}}}`}</code> {v.descricao}</div>)}</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────── Integrações ─────────────

export function Integracoes() {
  const q = useQuery({ queryKey: ['integracoes-campos'], queryFn: () => api<any[]>('/integracoes') });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  return (
    <div className="coluna">
      <p className="muted" style={{ margin: 0 }}>
        Preencha cada integração quando a Aritana tiver o acesso. As senhas e chaves ficam cifradas no servidor e nunca voltam para a tela: depois de salvas, aparecem só os últimos caracteres.
      </p>
      {q.data!.map((i) => <CartaoIntegracao key={i.chave} i={i} />)}
      <div className="cartao">
        <div className="secao" style={{ marginTop: 0 }}>Próximas integrações</div>
        <p className="muted" style={{ margin: 0 }}>
          Serasa (consulta de crédito da candidata), Google Ads pela API (até lá, lance o gasto em Marketing › Mês a mês e gastos),
          PagBank e Sicoob para baixar o extrato sozinho (até lá, use Financeiro › Cartões (conciliar) e a baixa manual).
          Cada uma precisa do acesso da Aritana ao serviço; quando tiver, é só pedir para ligar.
        </p>
      </div>
    </div>
  );
}

function CartaoIntegracao({ i }: { i: any }) {
  const qc = useQueryClient();
  const editavel = pode('configuracoes', 'editar');
  const [v, setV] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const salvar = useMutation({
    mutationFn: () => api<{ ligada: boolean }>(`/integracoes/${i.chave}`, { metodo: 'PUT', corpo: { valores: v } }),
    onSuccess: (r) => { setV({}); setMsg(r.ligada ? 'Salvo. Integração ligada.' : 'Salvo.'); qc.invalidateQueries({ queryKey: ['integracoes-campos'] }); qc.invalidateQueries({ queryKey: ['implantacao'] }); },
  });
  const apagar = useMutation({
    mutationFn: (nome: string) => api(`/integracoes/${i.chave}`, { metodo: 'PUT', corpo: { valores: { [nome]: null } } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['integracoes-campos'] }),
  });
  const gerar = useMutation({ mutationFn: (nome: string) => api(`/integracoes/${i.chave}/gerar/${nome}`, { corpo: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['integracoes-campos'] }) });
  const testar = useMutation({ mutationFn: () => api<{ mensagem: string }>(`/integracoes/${i.chave}/testar`, { corpo: {} }) });
  const mudou = Object.keys(v).length > 0;
  const copiar = async (t: string) => { try { await navigator.clipboard.writeText(t); } catch { window.prompt('Copie:', t); } };
  return (
    <div className="cartao form">
      <div className="secao flex entre" style={{ gridColumn: 'span 4' }}>
        <span>{i.nome}</span>
        <span>{i.ligada ? <span className="etiqueta ok">Ligada{i.ambiente ? ` · ${i.ambiente}` : ''}</span> : <span className="etiqueta neutra">Aguardando acesso</span>}</span>
      </div>
      <p className="muted" style={{ gridColumn: 'span 4', margin: 0 }}>{i.descricao} <b>Onde conseguir:</b> {i.ondeConseguir}</p>
      {i.campos.map((c: any) => {
        const ajuda = [c.ajuda, c.origem === 'servidor' ? 'Hoje vem do arquivo do servidor; o que for salvo aqui passa a valer.' : null, c.ilegivel ? 'Não foi possível ler o valor salvo; preencha de novo.' : null].filter(Boolean).join(' ');
        return (
          <Campo key={c.nome} rotulo={c.rotulo} ajuda={ajuda || undefined} className={c.nome.includes('REMETENTE') || c.nome.includes('SUPORTE') ? 'l2' : ''}>
            {c.opcoes ? (
              <select disabled={!editavel} value={v[c.nome] ?? c.valor ?? ''} onChange={(e) => setV({ ...v, [c.nome]: e.target.value })}>
                <option value="">{c.origem === 'servidor' ? 'Definido no servidor' : 'Escolha'}</option>
                {c.opcoes.map(([o, r]: [string, string]) => <option key={o} value={o}>{r}</option>)}
              </select>
            ) : c.secreto ? (
              <div className="flex" style={{ gap: 6 }}>
                <input
                  type={c.mostrar && c.valor ? 'text' : 'password'}
                  autoComplete="new-password"
                  disabled={!editavel}
                  style={{ flex: 1, minWidth: 0 }}
                  placeholder={c.preenchido ? `Salvo${c.final ? ` (final ${c.final})` : ''}; em branco mantém` : ''}
                  value={v[c.nome] ?? (c.mostrar ? c.valor ?? '' : '')}
                  onChange={(e) => setV({ ...v, [c.nome]: e.target.value })}
                />
                {c.mostrar && c.valor && <button type="button" className="botao claro pequeno" onClick={() => void copiar(c.valor)}>Copiar</button>}
                {c.gerar && editavel && <button type="button" className="botao claro pequeno" disabled={gerar.isPending} onClick={() => (!c.preenchido || window.confirm('Gerar um token novo? O antigo para de valer e precisa ser trocado no Asaas.')) && gerar.mutate(c.nome)}>Gerar</button>}
                {c.preenchido && c.origem === 'tela' && editavel && !c.gerar && <button type="button" className="botao claro pequeno" onClick={() => window.confirm(`Apagar ${c.rotulo}?`) && apagar.mutate(c.nome)}>Apagar</button>}
              </div>
            ) : (
              <input disabled={!editavel} value={v[c.nome] ?? c.valor ?? ''} onChange={(e) => setV({ ...v, [c.nome]: e.target.value })} />
            )}
          </Campo>
        );
      })}
      {i.extra?.webhookUrl && (
        <Campo rotulo="Endereço do webhook (cole no Asaas)" className="l2">
          <div className="flex" style={{ gap: 6 }}><input readOnly value={i.extra.webhookUrl} style={{ flex: 1, minWidth: 0 }} /><button type="button" className="botao claro pequeno" onClick={() => void copiar(i.extra.webhookUrl)}>Copiar</button></div>
        </Campo>
      )}
      <div className="coluna" style={{ gridColumn: 'span 4', gap: 8 }}>
        {(salvar.error || testar.error || gerar.error || apagar.error) && <Erro erro={salvar.error ?? testar.error ?? gerar.error ?? apagar.error} />}
        {msg && !mudou && <div className="aviso ok">{msg}</div>}
        {testar.data && <div className="aviso ok">{testar.data.mensagem}</div>}
        {editavel && (
          <div className="flex">
            <button className="botao" disabled={!mudou || salvar.isPending} onClick={() => { setMsg(null); testar.reset(); salvar.mutate(); }}>Salvar</button>
            <button className="botao claro" disabled={!i.ligada || mudou || testar.isPending} onClick={() => testar.mutate()}>{testar.isPending ? 'Testando…' : 'Testar conexão'}</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────── Empresas ─────────────

export function Empresas() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['empresas', 'todas'], queryFn: () => api<any[]>('/empresas?todas=1') });
  const [edit, setEdit] = useState<Record<string, any>>({});
  const cnpj = useConsulta('cnpj');
  const salvar = useMutation({
    mutationFn: (e: any) => api(`/empresas/${e.id}`, { metodo: 'PATCH', corpo: { nome: e.nome, razaoSocial: e.razaoSocial, cnpj: e.cnpj, inscricaoEstadual: e.inscricaoEstadual, cidade: e.cidade, uf: e.uf, endereco: e.endereco, telefone: e.telefone, email: e.email } }),
    onSuccess: () => { setEdit({}); qc.invalidateQueries({ queryKey: ['empresas'] }); },
  });
  if (q.isLoading) return <Carregando />;
  const editavel = pode('configuracoes', 'editar');
  return (
    <div className="coluna">
      <p className="muted">Razão social, CNPJ, inscrição estadual, cidade, endereço, telefone e e-mail da <b>matriz</b> entram nos contratos e nas promissórias; sem eles o contrato não é gerado.</p>
      {editavel && <AtualizarContratos />}
      {salvar.error && <Erro erro={salvar.error} />}
      {q.data!.map((e0) => {
        const e = edit[e0.id] ?? e0;
        const set = (k: string) => (ev: { target: { value: string } }) => {
          setEdit({ ...edit, [e0.id]: { ...e, [k]: ev.target.value } });
          // CNPJ completo traz razão social, inscrição estadual, cidade e UF (só o que estiver vazio).
          if (k === 'cnpj') cnpj.buscar(ev.target.value, (d) => setEdit((x) => ({ ...x, [e0.id]: soVazios(x[e0.id] ?? e0, { razaoSocial: d.razaoSocial, nome: d.nomeFantasia ?? d.razaoSocial, inscricaoEstadual: d.inscricaoEstadual, cidade: d.cidade, uf: d.uf, endereco: [d.logradouro, d.numero, d.complemento, d.bairro, d.cidade && d.uf ? `${d.cidade}/${d.uf}` : d.cidade, d.cep ? `CEP ${d.cep.replace(/(\d{5})(\d{3})/, '$1-$2')}` : null].filter(Boolean).join(', ') || null, telefone: d.telefone, email: d.email }) })), e0.id);
        };
        const avisoCnpj = cnpj.aviso?.alvo === e0.id ? cnpj.aviso : null;
        return (
          <div key={e0.id} className="cartao form">
            <div className="secao">{e0.tipo === 'matriz' ? 'Matriz' : 'Loja'}</div>
            <Campo rotulo="Nome de exibição" className="l2"><input value={e.nome ?? ''} onChange={set('nome')} disabled={!editavel} /></Campo>
            <Campo rotulo="Razão social" className="l2"><input value={e.razaoSocial ?? ''} onChange={set('razaoSocial')} disabled={!editavel} /></Campo>
            <Campo rotulo="CNPJ" erro={avisoCnpj?.erro ? avisoCnpj.texto : undefined} ajuda={avisoCnpj?.texto}><input value={e.cnpj ?? ''} onChange={set('cnpj')} disabled={!editavel} inputMode="numeric" /></Campo>
            <Campo rotulo="Inscrição estadual"><input value={e.inscricaoEstadual ?? ''} onChange={set('inscricaoEstadual')} disabled={!editavel} /></Campo>
            <Campo rotulo="Cidade"><input value={e.cidade ?? ''} onChange={set('cidade')} disabled={!editavel} /></Campo>
            <Campo rotulo="UF"><input value={e.uf ?? ''} maxLength={2} onChange={set('uf')} disabled={!editavel} /></Campo>
            <Campo rotulo="Endereço da sede" className="l4" ajuda="Como sai no contrato: rua, número, sala, bairro, cidade/UF e CEP."><input value={e.endereco ?? ''} onChange={set('endereco')} disabled={!editavel} /></Campo>
            <Campo rotulo="Telefone" className="l2"><input value={e.telefone ?? ''} onChange={set('telefone')} disabled={!editavel} /></Campo>
            <Campo rotulo="E-mail" className="l2"><input value={e.email ?? ''} onChange={set('email')} disabled={!editavel} /></Campo>
            {editavel && <div className="l4"><button className="botao" disabled={!edit[e0.id] || salvar.isPending} onClick={() => salvar.mutate(e)}>Salvar</button></div>}
          </div>
        );
      })}
      <Lojas empresasLista={q.data!} editavel={editavel} />
    </div>
  );
}

interface LojaLinha { id: string; nome: string; cidade: string | null; ativo: boolean; empresaId: string; empresa: string; empresaCnpj: string | null }

/** Lojas (pontos de venda fixos): cada uma tem estoque, caixa e relatórios próprios; vende pelo CNPJ próprio ou de outra empresa. */
/** Depois de completar os dados da Aritana: refaz o texto dos contratos ainda não assinados (o link continua o mesmo). */
function AtualizarContratos() {
  const ir = useMutation({ mutationFn: () => api<{ pendentes: number; atualizados: number }>('/documentos/atualizar-pendentes', { corpo: { tipo: 'contrato' } }) });
  return (
    <div className="aviso" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <span>Mudou os dados da Aritana? Os contratos já enviados e ainda não assinados podem ser refeitos com os dados novos, sem trocar o link.</span>
      <button className="botao claro pequeno" disabled={ir.isPending} onClick={() => ir.mutate()}>{ir.isPending ? 'Atualizando…' : 'Atualizar contratos não assinados'}</button>
      {ir.data && <b>{ir.data.atualizados} de {ir.data.pendentes} contrato(s) atualizado(s).</b>}
      {ir.error && <Erro erro={ir.error} />}
    </div>
  );
}

function Lojas({ empresasLista, editavel }: { empresasLista: any[]; editavel: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['lojas-cadastro'], queryFn: () => api<LojaLinha[]>('/empresas/lojas') });
  const [nova, setNova] = useState<null | { nome: string; cidade: string; cnpjProprio: boolean; empresaId: string; cnpj: string; razaoSocial: string; inscricaoEstadual: string; uf: string; endereco: string }>(null);
  const [edit, setEdit] = useState<Record<string, Partial<LojaLinha>>>({});
  const [aviso, setAviso] = useState<string | null>(null);
  const cnpj = useConsulta('cnpj');
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['lojas-cadastro'] }); qc.invalidateQueries({ queryKey: ['empresas'] }); qc.invalidateQueries({ queryKey: ['locais'] }); };
  const criar = useMutation({
    mutationFn: (n: NonNullable<typeof nova>) => api('/empresas/lojas', { corpo: { nome: n.nome, cidade: n.cidade || null, cnpjProprio: n.cnpjProprio, ...(n.cnpjProprio ? { empresa: { nome: n.nome, cnpj: n.cnpj, razaoSocial: n.razaoSocial || null, inscricaoEstadual: n.inscricaoEstadual || null, cidade: n.cidade || null, uf: n.uf || null, endereco: n.endereco || null } } : { empresaId: n.empresaId }) } }),
    onSuccess: (_r, n) => { setNova(null); setAviso(`✓ Loja "${n.nome}" criada. Ela já tem estoque e caixa próprios: coloque as peças por Estoque › Transferência ou Entrada.`); atualizar(); },
  });
  const salvar = useMutation({
    mutationFn: ({ id, d }: { id: string; d: Partial<LojaLinha> }) => api(`/empresas/lojas/${id}`, { metodo: 'PATCH', corpo: d }),
    onSuccess: (_r, v) => { setEdit((x) => { const n = { ...x }; delete n[v.id]; return n; }); setAviso(v.d.ativo === undefined ? `✓ Alterações da loja salvas.` : v.d.ativo ? '✓ Loja reativada.' : '✓ Loja desativada.'); atualizar(); },
  });
  const matriz = empresasLista.find((e) => e.tipo === 'matriz');
  return (
    <div className="cartao" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="flex" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div className="secao" style={{ margin: 0 }}>Lojas</div>
        {editavel && !nova && <button className="botao" onClick={() => setNova({ nome: '', cidade: '', cnpjProprio: false, empresaId: matriz?.id ?? empresasLista[0]?.id ?? '', cnpj: '', razaoSocial: '', inscricaoEstadual: '', uf: 'ES', endereco: '' })}>+ Nova loja</button>}
      </div>
      <p className="muted" style={{ margin: 0 }}>Cada loja tem estoque, caixa e vendas próprios (Vendas › Lojas) e aparece separada nos relatórios. Feiras e bazares são cadastrados em Vendas › Lojas › Eventos.</p>
      {nova && (
        <div className="form" style={{ border: '1px solid var(--linha)', borderRadius: 8, padding: 12 }}>
          <Campo rotulo="Nome da loja" className="l2" ajuda="Como aparece no caixa e nos relatórios, ex.: Loja Guarapari"><input value={nova.nome} onChange={(e) => setNova({ ...nova, nome: e.target.value })} autoFocus /></Campo>
          <Campo rotulo="Cidade"><input value={nova.cidade} onChange={(e) => setNova({ ...nova, cidade: e.target.value })} /></Campo>
          <Campo rotulo="CNPJ da loja">
            <select value={nova.cnpjProprio ? 'sim' : 'nao'} onChange={(e) => setNova({ ...nova, cnpjProprio: e.target.value === 'sim' })}>
              <option value="nao">Vende pelo CNPJ de outra empresa</option>
              <option value="sim">Tem CNPJ próprio</option>
            </select>
          </Campo>
          {!nova.cnpjProprio ? (
            <Campo rotulo="Vende pelo CNPJ de" className="l2"><select value={nova.empresaId} onChange={(e) => setNova({ ...nova, empresaId: e.target.value })}>{empresasLista.map((e) => <option key={e.id} value={e.id}>{e.nome}{e.cnpj ? ` · ${e.cnpj}` : ''}</option>)}</select></Campo>
          ) : (
            <>
              <Campo rotulo="CNPJ" erro={cnpj.aviso?.alvo === 'nova' && cnpj.aviso.erro ? cnpj.aviso.texto : undefined} ajuda={cnpj.aviso?.alvo === 'nova' ? cnpj.aviso.texto : undefined}>
                <input inputMode="numeric" value={nova.cnpj} onChange={(e) => { const v = e.target.value; setNova({ ...nova, cnpj: v }); cnpj.buscar(v, (d) => setNova((x) => (x ? { ...x, ...soVazios(x, { razaoSocial: d.razaoSocial, inscricaoEstadual: d.inscricaoEstadual, cidade: d.cidade, uf: d.uf }) } : x)), 'nova'); }} />
              </Campo>
              <Campo rotulo="Razão social" className="l2"><input value={nova.razaoSocial} onChange={(e) => setNova({ ...nova, razaoSocial: e.target.value })} /></Campo>
              <Campo rotulo="Inscrição estadual"><input value={nova.inscricaoEstadual} onChange={(e) => setNova({ ...nova, inscricaoEstadual: e.target.value })} /></Campo>
              <Campo rotulo="UF"><input maxLength={2} value={nova.uf} onChange={(e) => setNova({ ...nova, uf: e.target.value.toUpperCase() })} /></Campo>
              <Campo rotulo="Endereço" className="l2"><input value={nova.endereco} onChange={(e) => setNova({ ...nova, endereco: e.target.value })} /></Campo>
            </>
          )}
          {criar.error && <div className="l4"><Erro erro={criar.error} /></div>}
          <div className="l4 flex" style={{ gap: 8 }}>
            <button className="botao" disabled={nova.nome.trim().length < 2 || criar.isPending} onClick={() => criar.mutate(nova)}>{criar.isPending ? 'Criando…' : 'Criar loja'}</button>
            <button className="botao claro" onClick={() => setNova(null)}>Cancelar</button>
          </div>
        </div>
      )}
      {aviso && <div className="aviso ok flex entre" style={{ gap: 8 }}><span>{aviso}</span><button className="link" onClick={() => setAviso(null)}>✕</button></div>}
      {salvar.error && <Erro erro={salvar.error} />}
      {q.isLoading ? <Carregando /> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabela">
            <thead><tr><th>Loja</th><th>Cidade</th><th>Vende pelo CNPJ de</th><th>Situação</th>{editavel && <th />}</tr></thead>
            <tbody>
              {(q.data ?? []).map((l) => {
                const e = { ...l, ...edit[l.id] };
                const mudar = (d: Partial<LojaLinha>) => setEdit({ ...edit, [l.id]: { ...edit[l.id], ...d } });
                return (
                  <tr key={l.id} style={{ opacity: l.ativo ? 1 : 0.6 }}>
                    <td>{editavel ? <input value={e.nome} onChange={(ev) => mudar({ nome: ev.target.value })} /> : l.nome}</td>
                    <td>{editavel ? <input value={e.cidade ?? ''} onChange={(ev) => mudar({ cidade: ev.target.value })} /> : l.cidade ?? '—'}</td>
                    <td>{editavel ? <select value={e.empresaId} onChange={(ev) => mudar({ empresaId: ev.target.value })}>{empresasLista.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select> : l.empresa}</td>
                    <td>{l.ativo ? <span className="etiqueta ok">Ativa</span> : <span className="etiqueta neutra">Desativada</span>}</td>
                    {editavel && (
                      <td className="flex" style={{ gap: 6 }}>
                        <button className="botao pequeno" disabled={!edit[l.id] || salvar.isPending} onClick={() => { setAviso(null); salvar.mutate({ id: l.id, d: { nome: e.nome, cidade: e.cidade || null, empresaId: e.empresaId } }); }}>{salvar.isPending && salvar.variables?.id === l.id ? 'Salvando…' : edit[l.id] ? 'Salvar' : 'Salvo'}</button>
                        <button className="botao claro pequeno" disabled={salvar.isPending} onClick={() => salvar.mutate({ id: l.id, d: { ativo: !l.ativo } })}>{l.ativo ? 'Desativar' : 'Reativar'}</button>
                      </td>
                    )}
                  </tr>
                );
              })}
              {!q.data?.length && <tr><td colSpan={5} className="vazio">Nenhuma loja.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
