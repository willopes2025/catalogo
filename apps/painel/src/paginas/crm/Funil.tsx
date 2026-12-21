import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { usarHabilitacao, type EstadoHabilitacao } from './Habilitacao';
import { api, ErroApi, pode } from '../../api';
import { reais } from '../../formato';
import { Campo, Carregando, Erro } from '../../componentes/ui';
import { LinhaFiltro, useFiltroColunas } from '../../componentes/Peca';
import { ha, iniciais, telefoneBonito, usarAtendentes, usarCampos, usarFunis, useRelogio, valorLegivel, type Etapa, type Funil as TFunil } from './comum';

interface Card { id: string; numero: number; titulo: string; valor: number; funilId: string; etapaId: string; status: string; etiquetas: string[]; responsavelId: string | null; responsavel: string | null; contato: string; telefone: string; entrouNaEtapaEm: string; naoLidas: number; tarefas: number; tarefaVencida: boolean; camposExtras?: Record<string, string>; contatoExtras?: Record<string, string>; distribuicao?: string | null; consultora?: string | null; habilitacaoFaltam?: number }

const CHAVE_FUNIL = 'aritana.crm.funil';
const CHAVE_VISAO = 'aritana.crm.visao';

/** Quadro do funil, com arrastar e soltar entre etapas. */
export function Funil() {
  const qc = useQueryClient();
  const navegar = useNavigate();
  useRelogio(60);
  const funis = usarFunis();
  const camposDefs = usarCampos();
  const atendentes = usarAtendentes();
  const [funilId, setFunilId] = useState(() => {
    try {
      return localStorage.getItem(CHAVE_FUNIL) ?? '';
    } catch {
      return '';
    }
  });
  const [busca, setBusca] = useState('');
  const [resp, setResp] = useState('');
  const [arrastando, setArrastando] = useState<string | null>(null);
  const [sobre, setSobre] = useState<string | null>(null);
  const [novo, setNovo] = useState<string | null>(null);
  const [perda, setPerda] = useState<{ card: Card; etapa: Etapa } | null>(null);
  const [aprovar, setAprovar] = useState<Card | null>(null);
  const [travado, setTravado] = useState<{ card: Card; etapa: Etapa; erro: string } | null>(null);
  const [visao, setVisao] = useState<'kanban' | 'lista'>(() => { try { return localStorage.getItem(CHAVE_VISAO) === 'lista' ? 'lista' : 'kanban'; } catch { return 'kanban'; } });
  const trocarVisao = (v: 'kanban' | 'lista') => { setVisao(v); try { localStorage.setItem(CHAVE_VISAO, v); } catch { /* sem armazenamento */ } };
  const [etapaLista, setEtapaLista] = useState('');
  const funil: TFunil | undefined = funis.data?.find((f) => f.id === funilId) ?? funis.data?.[0];
  /** Campos marcados para aparecer no quadro deste funil. */
  const noQuadro = (camposDefs.data ?? []).filter((c) => c.noQuadro && (c.entidade === 'contato' || !c.funilId || c.funilId === funil?.id));
  useEffect(() => {
    if (funil) {
      try {
        localStorage.setItem(CHAVE_FUNIL, funil.id);
      } catch {
        /* sem armazenamento */
      }
    }
  }, [funil]);
  const filtro = `funilId=${funil?.id ?? ''}${busca.trim() ? `&busca=${encodeURIComponent(busca.trim())}` : ''}${resp ? `&responsavelId=${resp}` : ''}`;
  const cards = useQuery({ queryKey: ['crm', 'leads', filtro], queryFn: () => api<Card[]>(`/crm/leads?${filtro}`), enabled: !!funil, refetchInterval: 20_000 });
  const mover = useMutation({
    mutationFn: ({ id, etapaId, motivoPerda }: { id: string; etapaId: string; motivoPerda?: string }) => api(`/crm/leads/${id}`, { metodo: 'PATCH', corpo: { etapaId, motivoPerda } }),
    onMutate: async ({ id, etapaId }) => {
      // Move na tela na hora; se o servidor recusar, volta.
      await qc.cancelQueries({ queryKey: ['crm', 'leads', filtro] });
      const antes = qc.getQueryData<Card[]>(['crm', 'leads', filtro]);
      qc.setQueryData<Card[]>(['crm', 'leads', filtro], (l) => l?.map((c) => (c.id === id ? { ...c, etapaId, entrouNaEtapaEm: new Date().toISOString() } : c)));
      return { antes };
    },
    onError: (_e, _v, ctx) => ctx?.antes && qc.setQueryData(['crm', 'leads', filtro], ctx.antes),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['crm', 'leads'] });
      qc.invalidateQueries({ queryKey: ['crm', 'funis'] });
    },
  });

  const porEtapa = useMemo(() => {
    const m = new Map<string, Card[]>();
    for (const c of cards.data ?? []) m.set(c.etapaId, [...(m.get(c.etapaId) ?? []), c]);
    return m;
  }, [cards.data]);

  if (funis.isLoading) return <Carregando />;
  if (funis.error) return <Erro erro={funis.error} />;
  if (!funil) return <div className="cartao vazio">Nenhum funil ativo. Crie um em Configurar.</div>;

  const soltar = (etapa: Etapa) => {
    const card = cards.data?.find((c) => c.id === arrastando);
    setArrastando(null);
    setSobre(null);
    moverPara(card, etapa);
  };
  const moverPara = (card: Card | undefined, etapa: Etapa) => {
    if (!card || card.etapaId === etapa.id) return;
    if (etapa.chave === 'aprovada' && funil.tipo === 'recrutamento') return setAprovar(card);
    if (etapa.tipo === 'perdido') return setPerda({ card, etapa });
    // Recrutamento: sem a aprovação comercial, o servidor recusa a Documentação; abre a aprovação.
    mover.mutate({ id: card.id, etapaId: etapa.id }, { onError: (e) => { if (funil.tipo === 'recrutamento' && /aprovação comercial/.test((e as Error).message)) setAprovar(card); else if (funil.tipo === 'recrutamento' && travaDeDados(e)) setTravado({ card, etapa, erro: mensagemErro(e) }); } });
  };

  return (
    <div>
      <div className="crm-barra">
        <div className="crm-chips">
          {funis.data!.map((f) => <button key={f.id} className={`crm-chip ${f.id === funil.id ? 'ativo' : ''}`} onClick={() => setFunilId(f.id)}>{f.nome}</button>)}
        </div>
        <span style={{ flex: 1 }} />
        <input placeholder="Buscar nome, telefone…" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ minWidth: 220 }} />
        <select value={resp} onChange={(e) => setResp(e.target.value)}>
          <option value="">Todos os responsáveis</option>
          <option value="eu">Meus cards</option>
          <option value="ninguem">Sem responsável</option>
          {atendentes.data?.map((a) => <option key={a.id} value={a.id}>{a.nome}</option>)}
        </select>
        <div className="flex" style={{ gap: 4 }}>
          <button className={`botao pequeno ${visao === 'kanban' ? '' : 'claro'}`} onClick={() => trocarVisao('kanban')}>Kanban</button>
          <button className={`botao pequeno ${visao === 'lista' ? '' : 'claro'}`} onClick={() => trocarVisao('lista')}>Lista</button>
        </div>
      </div>
      {(mover.error || cards.error) && <Erro erro={mover.error ?? cards.error} />}
      {visao === 'lista' ? (
        <ListaFunil funil={funil} cards={cards.data ?? []} etapa={etapaLista} setEtapa={setEtapaLista} noQuadro={noQuadro} abrir={(id) => navegar(`/crm/lead/${id}`)} mover={moverPara} novo={(id) => setNovo(id)} />
      ) : (
      <div className="kanban">
        {funil.etapas.map((e) => {
          const lista = porEtapa.get(e.id) ?? [];
          const soma = lista.reduce((a, c) => a + c.valor, 0);
          return (
            <div
              key={e.id}
              className={`kanban-col ${sobre === e.id ? 'alvo' : ''}`}
              style={{ ['--cor' as string]: e.cor }}
              onDragOver={(ev) => {
                ev.preventDefault();
                if (sobre !== e.id) setSobre(e.id);
              }}
              onDragLeave={() => setSobre((s) => (s === e.id ? null : s))}
              onDrop={() => soltar(e)}
            >
              <div className="kanban-cab">
                <div className="flex entre">
                  <b>{e.nome}</b>
                  {pode('crm', 'criar') && e.tipo === 'aberta' && <button className="botao claro pequeno" title="Novo card nesta etapa" onClick={() => setNovo(e.id)}>+</button>}
                </div>
                <div className="muted">{lista.length} card(s){soma ? ` · ${reais(soma)}` : ''}</div>
              </div>
              <div className="kanban-lista">
                {lista.map((c, i) => (
                  <div
                    key={c.id}
                    className={`kcard ${arrastando === c.id ? 'arrastando' : ''}`}
                    style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}
                    draggable={pode('crm', 'editar')}
                    onDragStart={(ev) => {
                      ev.dataTransfer.effectAllowed = 'move';
                      setArrastando(c.id);
                    }}
                    onDragEnd={() => {
                      setArrastando(null);
                      setSobre(null);
                    }}
                    onClick={() => navegar(`/crm/lead/${c.id}`)}
                  >
                    <div className="flex entre" style={{ alignItems: 'flex-start', gap: 6 }}>
                      <div className="titulo">{c.titulo}</div>
                      {c.naoLidas > 0 && <span className="bolha-n" title="Mensagens não lidas">{c.naoLidas}</span>}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>{c.contato !== c.titulo ? `${c.contato} · ` : ''}{telefoneBonito(c.telefone)}</div>
                    {noQuadro.length > 0 && (() => {
                      const vals = noQuadro.map((d) => [d.nome, valorLegivel(d, (d.entidade === 'lead' ? c.camposExtras : c.contatoExtras)?.[d.nome])] as const).filter(([, v]) => v);
                      return vals.length > 0 && <div className="kcampos">{vals.map(([n, v]) => <span key={n}>{n}: <b>{v}</b></span>)}</div>;
                    })()}
                    {c.consultora && <div className="kc-consultora" title={c.distribuicao === 'aguardando' ? 'Esperando ela aceitar' : 'Com a consultora'}>{c.distribuicao === 'aguardando' ? '⏳' : '📍'} {c.consultora}</div>}
                    {c.habilitacaoFaltam != null && <div className="kc-consultora" title="Documentos e referências que faltam aprovar" style={{ color: c.habilitacaoFaltam ? 'var(--alerta)' : 'var(--ok)' }}>{c.habilitacaoFaltam ? `📂 Faltam ${c.habilitacaoFaltam}` : '📂 Documentação completa'}</div>}
                    {c.etiquetas.length > 0 && <div className="tags">{c.etiquetas.slice(0, 4).map((t) => <span key={t} className="tag">{t}</span>)}</div>}
                    <div className="linha2">
                      <span>{c.valor ? <b style={{ color: 'var(--tinta)' }}>{reais(c.valor)}</b> : null} {c.tarefas > 0 && <span title="Tarefas abertas" style={{ color: c.tarefaVencida ? 'var(--erro)' : undefined }}>☑ {c.tarefas}</span>}</span>
                      <span className="flex" style={{ gap: 6 }}>
                        <span title="Tempo nesta etapa">{ha(c.entrouNaEtapaEm)}</span>
                        {c.responsavel ? <span className="avatar" title={c.responsavel}>{iniciais(c.responsavel)}</span> : <span className="avatar" style={{ background: '#c9bba5' }} title="Sem responsável">?</span>}
                      </span>
                    </div>
                  </div>
                ))}
                {!lista.length && <div className="muted" style={{ fontSize: 13, textAlign: 'center', padding: '14px 0' }}>Arraste cards para cá</div>}
              </div>
            </div>
          );
        })}
      </div>
      )}
      {novo && <NovoCard funil={funil} etapaId={novo} fechar={() => setNovo(null)} />}
      {perda && (
        <Motivo
          titulo={`Mover "${perda.card.titulo}" para ${perda.etapa.nome}`}
          fechar={() => setPerda(null)}
          confirmar={(motivo) => {
            mover.mutate({ id: perda.card.id, etapaId: perda.etapa.id, motivoPerda: motivo });
            setPerda(null);
          }}
        />
      )}
      {aprovar && <Aprovar leadId={aprovar.id} nome={aprovar.titulo} fechar={() => setAprovar(null)} />}
      {travado && <AutorizarMovimento leadId={travado.card.id} etapa={travado.etapa} erro={travado.erro} fechar={(ok) => { setTravado(null); if (ok) { qc.invalidateQueries({ queryKey: ['crm'] }); } }} />}
    </div>
  );
}

/** O funil em linhas: uma por card, com filtro e ordem em cada coluna e a etapa trocada ali mesmo. */
function ListaFunil({ funil, cards, etapa, setEtapa, noQuadro, abrir, mover, novo }: { funil: TFunil; cards: Card[]; etapa: string; setEtapa: (e: string) => void; noQuadro: ReturnType<typeof usarCampos>['data']; abrir: (id: string) => void; mover: (c: Card, e: Etapa) => void; novo: (etapaId: string) => void }) {
  const nomeEtapa = useMemo(() => new Map(funil.etapas.map((e) => [e.id, e.nome])), [funil]);
  const ordemEtapa = useMemo(() => new Map(funil.etapas.map((e, i) => [e.id, i])), [funil]);
  const campos = noQuadro ?? [];
  const extra = (c: Card, d: (typeof campos)[number]) => valorLegivel(d, (d.entidade === 'lead' ? c.camposExtras : c.contatoExtras)?.[d.nome]) ?? '';
  const visiveis = etapa ? cards.filter((c) => c.etapaId === etapa) : cards;
  const colunas = useMemo(() => {
    const cols: Record<string, (c: Card) => string | number | null> = {
      nome: (c) => c.titulo,
      contato: (c) => `${c.contato} ${c.telefone}`,
      etapa: (c) => nomeEtapa.get(c.etapaId) ?? '',
      responsavel: (c) => c.responsavel ?? 'Sem responsável',
      valor: (c) => c.valor / 100,
      tempo: (c) => ha(c.entrouNaEtapaEm),
      tarefas: (c) => c.tarefas,
      etiquetas: (c) => c.etiquetas.join(' '),
    };
    for (const d of campos) cols[`x:${d.nome}`] = (c) => extra(c, d);
    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nomeEtapa, campos.map((d) => d.nome).join()]);
  const ordemChaves = useMemo(() => ({ etapa: (c: Card) => ordemEtapa.get(c.etapaId) ?? 0, tempo: (c: Card) => -new Date(c.entrouNaEtapaEm).getTime(), valor: (c: Card) => c.valor }), [ordemEtapa]);
  const tab = useFiltroColunas(visiveis, colunas, ['valor', 'tarefas'], ordemChaves);
  const porEtapa = useMemo(() => { const m = new Map<string, number>(); for (const c of cards) m.set(c.etapaId, (m.get(c.etapaId) ?? 0) + 1); return m; }, [cards]);
  return (
    <>
      <div className="flex" style={{ gap: 6, flexWrap: 'wrap', margin: '8px 0 10px' }}>
        <button className={`botao pequeno ${etapa ? 'claro' : ''}`} onClick={() => setEtapa('')}>Todas ({cards.length})</button>
        {funil.etapas.map((e) => <button key={e.id} className={`botao pequeno ${etapa === e.id ? '' : 'claro'}`} onClick={() => setEtapa(etapa === e.id ? '' : e.id)}>{e.nome} ({porEtapa.get(e.id) ?? 0})</button>)}
        {pode('crm', 'criar') && <button className="botao claro pequeno" onClick={() => novo(etapa || funil.etapas.find((e) => e.tipo === 'aberta')?.id || funil.etapas[0].id)}>+ Novo card</button>}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tabela">
          <thead>
            <tr><th>Nome</th><th>Contato</th><th>Etapa</th><th>Responsável</th><th className="num">Valor</th><th>Na etapa há</th><th className="num">Tarefas</th><th>Etiquetas</th>{campos.map((d) => <th key={d.nome}>{d.nome}</th>)}</tr>
            <LinhaFiltro celulas={['nome', 'contato', 'etapa', 'responsavel', 'valor', 'tempo', 'tarefas', 'etiquetas', ...campos.map((d) => `x:${d.nome}`)]} filtro={tab.filtro} setFiltro={tab.setFiltro} ordem={tab.ordem} ordenar={tab.ordenar} numericas={['valor', 'tarefas']} />
          </thead>
          <tbody>
            {!tab.filtrados.length && <tr><td colSpan={8 + campos.length} className="vazio">Nenhum card{etapa ? ' nesta etapa' : ''}.</td></tr>}
            {tab.filtrados.map((c) => (
              <tr key={c.id} className="clicavel" onClick={() => abrir(c.id)}>
                <td><b>{c.titulo}</b>{c.naoLidas > 0 && <span className="bolha-n" style={{ marginLeft: 6 }} title="Mensagens não lidas">{c.naoLidas}</span>}{c.habilitacaoFaltam != null && <div className="muted" style={{ fontSize: 12, color: c.habilitacaoFaltam ? 'var(--alerta)' : 'var(--ok)' }}>{c.habilitacaoFaltam ? `📂 Faltam ${c.habilitacaoFaltam}` : '📂 Documentação completa'}</div>}</td>
                <td style={{ fontSize: 13 }}>{c.contato !== c.titulo && <div>{c.contato}</div>}<span className="muted">{telefoneBonito(c.telefone)}</span></td>
                <td onClick={(ev) => ev.stopPropagation()}>
                  {pode('crm', 'editar') ? (
                    <select value={c.etapaId} onChange={(ev) => { const e = funil.etapas.find((x) => x.id === ev.target.value); if (e) mover(c, e); }} style={{ padding: '2px 6px', fontSize: 13, minWidth: 150 }}>
                      {funil.etapas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
                    </select>
                  ) : nomeEtapa.get(c.etapaId)}
                </td>
                <td>{c.responsavel ?? <span className="muted">Sem responsável</span>}{c.consultora && <div className="muted" style={{ fontSize: 12 }}>{c.distribuicao === 'aguardando' ? '⏳' : '📍'} {c.consultora}</div>}</td>
                <td className="num">{c.valor ? reais(c.valor) : '—'}</td>
                <td>{ha(c.entrouNaEtapaEm)}</td>
                <td className="num" style={{ color: c.tarefaVencida ? 'var(--erro)' : undefined }}>{c.tarefas || '—'}</td>
                <td>{c.etiquetas.length ? <div className="tags">{c.etiquetas.slice(0, 4).map((t) => <span key={t} className="tag">{t}</span>)}</div> : <span className="muted">—</span>}</td>
                {campos.map((d) => <td key={d.nome} style={{ fontSize: 13 }}>{extra(c, d) || <span className="muted">—</span>}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export const mensagemErro = (e: unknown) => (e instanceof ErroApi ? e.dados.mensagem : (e as Error)?.message) ?? 'Não foi possível mover.';
/** Recusa da etapa por falta de dados (documentos, contrato, aprovação): a diretoria/gerência pode autorizar. */
export const travaDeDados = (e: unknown) => /documentação|contrato|aprovação (comercial|final)|falta/i.test(mensagemErro(e));

/** Card travado por falta de dados: a diretoria/gerência autoriza aqui (ela mesma logada ou digitando o login dela). */
export function AutorizarMovimento({ leadId, etapa, erro, fechar }: { leadId: string; etapa: { id: string; nome: string }; erro: string; fechar: (ok: boolean) => void }) {
  const eu = useQuery({ queryKey: ['crm', 'sou-gestao'], queryFn: () => api<{ gestao: boolean }>('/crm/habilitacao/sou-gestao') });
  const [motivo, setMotivo] = useState('');
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const souGestao = !!eu.data?.gestao;
  const enviar = useMutation({
    mutationFn: () => api(`/crm/leads/${leadId}/mover-autorizado`, { metodo: 'POST', corpo: { etapaId: etapa.id, motivo: motivo.trim(), ...(souGestao ? {} : { email: email.trim(), senha }) } }),
    onSuccess: () => fechar(true),
  });
  const pronto = motivo.trim().length >= 5 && (souGestao || (email.trim() && senha));
  return (
    <div className="modal-fundo" onClick={() => fechar(false)}>
      <div className="cartao modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
        <h3 style={{ marginTop: 0 }}>Mover para "{etapa.nome}" com autorização</h3>
        <div className="aviso" style={{ marginBottom: 10 }}>{erro}</div>
        <p className="muted" style={{ marginTop: 0 }}>
          {souGestao ? 'Você é da diretoria/gerência: pode autorizar mesmo assim. Fica no histórico do card.' : 'Só a diretoria ou a gerência autoriza. Peça para ela digitar o login dela aqui (não fica salvo; só o nome de quem autorizou vai para o histórico).'}
        </p>
        <Campo rotulo="Motivo da autorização"><input autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: comprovante de residência chega amanhã" /></Campo>
        {!souGestao && !eu.isLoading && (
          <>
            <Campo rotulo="E-mail de quem autoriza"><input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Campo>
            <Campo rotulo="Senha de quem autoriza"><input type="password" value={senha} onChange={(e) => setSenha(e.target.value)} autoComplete="new-password" /></Campo>
          </>
        )}
        {enviar.error && <Erro erro={enviar.error} />}
        <div className="flex" style={{ marginTop: 12 }}>
          <button className="botao" disabled={!pronto || enviar.isPending} onClick={() => enviar.mutate()}>{enviar.isPending ? 'Autorizando…' : 'Autorizar e mover'}</button>
          <button className="botao claro" onClick={() => fechar(false)}>Voltar</button>
        </div>
      </div>
    </div>
  );
}

export function Motivo({ titulo, confirmar, fechar }: { titulo: string; confirmar: (m: string) => void; fechar: () => void }) {
  const [m, setM] = useState('');
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="cartao modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
        <h3 style={{ marginTop: 0 }}>{titulo}</h3>
        <Campo rotulo="Motivo"><input autoFocus value={m} onChange={(e) => setM(e.target.value)} placeholder="Ex.: achou caro, sem interesse agora…" onKeyDown={(e) => e.key === 'Enter' && m.trim() && confirmar(m.trim())} /></Campo>
        <div className="flex" style={{ marginTop: 12 }}>
          <button className="botao" disabled={!m.trim()} onClick={() => confirmar(m.trim())}>Confirmar</button>
          <button className="botao claro" onClick={fechar}>Voltar</button>
        </div>
      </div>
    </div>
  );
}

/**
 * Aprovar candidata do recrutamento. Com a habilitação ligada: aprovação comercial (vai para Documentação) ou,
 * com tudo pronto, aprovação final (libera o pedido). Desligada: cria a revendedora ativa e move o card.
 */
export function Aprovar({ leadId, nome, fechar }: { leadId: string; nome: string; fechar: () => void }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [modelo, setModelo] = useState('consignado');
  const lead = useQuery({ queryKey: ['crm', 'lead', leadId], queryFn: () => api<any>(`/crm/leads/${leadId}`) });
  const hab = usarHabilitacao(leadId);
  const h = hab.data && hab.data.aplica && (hab.data as EstadoHabilitacao).ativo ? (hab.data as EstadoHabilitacao) : null;
  const m = useMutation({
    mutationFn: () => api<{ pessoaId: string; contratoId?: string | null }>(`/crm/candidaturas/${lead.data.candidaturaId}/aprovar`, { corpo: { modeloTrabalho: modelo } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['crm'] });
      fechar();
      navegar(r.contratoId ? `/rede/${r.pessoaId}?aba=documentos&contrato=novo` : `/rede/${r.pessoaId}`);
    },
  });
  const passo = useMutation({
    mutationFn: (rota: string) => api(rota, { corpo: rota.endsWith('aprovar-comercial') ? { modeloTrabalho: modelo } : {} }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['crm'] }); fechar(); navegar(`/crm/lead/${leadId}?aba=habilitacao`); },
  });
  const verCard = () => { fechar(); navegar(`/crm/lead/${leadId}?aba=habilitacao`); };
  if (lead.isLoading || hab.isLoading) return null;
  if (h) {
    const comercialFeito = !!h.comercial || !!h.pessoa;
    return (
      <div className="modal-fundo" onClick={fechar}>
        <div className="cartao modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
          <h3 style={{ marginTop: 0 }}>{comercialFeito ? 'Aprovação final' : 'Aprovação comercial'} · {nome}</h3>
          {!comercialFeito ? (
            h.podeComercial ? (
              <>
                <p className="muted">Cria a revendedora em análise. O card vai para Documentação e a candidata recebe no WhatsApp o que falta enviar.</p>
                <Campo rotulo="Modelo de trabalho">
                  <select value={modelo} onChange={(e) => setModelo(e.target.value)}><option value="consignado">Consignado (maleta)</option><option value="revenda">Revenda</option><option value="afiliado">Afiliada</option></select>
                </Campo>
              </>
            ) : <p className="muted">Só o comercial aprova esta etapa.</p>
          ) : h.final ? (
            <p className="muted">Já aprovada por {h.final.por}. Se o card saiu de "Pedido liberado para envio", use o botão abaixo para voltar com ele, sem aprovar de novo.</p>
          ) : !h.completo ? (
            <div className="aviso alerta">A documentação ainda não está completa{h.pendencias.length ? <>:<ul>{h.pendencias.map((p) => <li key={p}>{p.replace(/^• /, '')}</li>)}</ul></> : h.aConferir ? ` (${h.aConferir} documento(s) para conferir).` : '.'}</div>
          ) : h.contrato?.status !== 'assinado' ? (
            <div className="aviso alerta">O contrato ainda não foi assinado.</div>
          ) : h.podeJuridico ? (
            <p className="muted">Documentos aprovados e contrato assinado. A revendedora fica ativa e o primeiro pedido é liberado.</p>
          ) : <p className="muted">Só o jurídico dá a aprovação final.</p>}
          {passo.error && <Erro erro={passo.error} />}
          <div className="flex" style={{ marginTop: 12, flexWrap: 'wrap' }}>
            {!comercialFeito && h.podeComercial && <button className="botao" disabled={passo.isPending} onClick={() => passo.mutate(`/crm/leads/${leadId}/habilitacao/aprovar-comercial`)}>Aprovar (comercial)</button>}
            {comercialFeito && !h.final && h.completo && h.contrato?.status === 'assinado' && h.podeJuridico && <button className="botao" disabled={passo.isPending} onClick={() => passo.mutate(`/crm/leads/${leadId}/habilitacao/aprovar-final`)}>Aprovar e liberar pedido</button>}
            {comercialFeito && h.final && <button className="botao" disabled={passo.isPending} onClick={() => passo.mutate(`/crm/leads/${leadId}/habilitacao/voltar-liberado`)}>Mover para pedido liberado</button>}
            <button className="botao claro" onClick={verCard}>Abrir documentos do card</button>
            <button className="botao claro" onClick={fechar}>Voltar</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="cartao modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
        <h3 style={{ marginTop: 0 }}>Aprovar {nome}</h3>
        {lead.data?.candidatura?.pessoaId ? (
          <p className="muted">Ela já foi aprovada e a revendedora já existe. O card só volta para "Aprovada"; nada é criado de novo.</p>
        ) : lead.data && !lead.data.candidaturaId ? (
          <p className="muted">Este card não veio do formulário de candidatas. Cadastre a revendedora em Rede › Nova revendedora.</p>
        ) : (
          <>
            <p className="muted">Cria a revendedora com o limite inicial das regras e leva você para a ficha dela.</p>
            <Campo rotulo="Modelo de trabalho">
              <select value={modelo} onChange={(e) => setModelo(e.target.value)}><option value="consignado">Consignado (maleta)</option><option value="revenda">Revenda</option><option value="afiliado">Afiliada</option></select>
            </Campo>
          </>
        )}
        {m.error && <Erro erro={m.error} />}
        <div className="flex" style={{ marginTop: 12 }}>
          {lead.data?.candidaturaId && <button className="botao" disabled={m.isPending} onClick={() => m.mutate()}>{lead.data.candidatura?.pessoaId ? 'Voltar para Aprovada' : 'Aprovar e criar revendedora'}</button>}
          <button className="botao claro" onClick={fechar}>Voltar</button>
        </div>
      </div>
    </div>
  );
}

export function NovoCard({ funil, etapaId, fechar }: { funil: TFunil; etapaId?: string; fechar: () => void }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [f, setF] = useState({ nome: '', telefone: '', email: '', titulo: '', valor: '' });
  const m = useMutation({
    mutationFn: () => api<{ id: string }>('/crm/leads', { corpo: { funilId: funil.id, etapaId: etapaId ?? null, nome: f.nome, telefone: f.telefone, email: f.email || null, titulo: f.titulo || null, valor: Math.round(Number(f.valor.replace(/\./g, '').replace(',', '.') || 0) * 100) } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['crm'] });
      fechar();
      navegar(`/crm/lead/${r.id}`);
    },
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="cartao modal form" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <h3 style={{ marginTop: 0, gridColumn: '1 / -1' }}>Novo card em {funil.nome}</h3>
        <Campo rotulo="Nome do contato" className="l2"><input autoFocus value={f.nome} onChange={set('nome')} /></Campo>
        <Campo rotulo="WhatsApp" className="l2"><input inputMode="tel" value={f.telefone} onChange={set('telefone')} placeholder="(27) 99999-9999" /></Campo>
        <Campo rotulo="E-mail" className="l2"><input type="email" value={f.email} onChange={set('email')} /></Campo>
        <Campo rotulo="Valor previsto (R$)" className="l2"><input inputMode="decimal" value={f.valor} onChange={set('valor')} /></Campo>
        <Campo rotulo="Título do card (opcional)" className="l4"><input value={f.titulo} onChange={set('titulo')} placeholder="Igual ao nome se ficar vazio" /></Campo>
        {m.error && <div className="l4"><Erro erro={m.error} /></div>}
        <div className="flex l4">
          <button className="botao" disabled={!f.nome.trim() || !f.telefone.trim() || m.isPending} onClick={() => m.mutate()}>Criar card</button>
          <button className="botao claro" onClick={fechar}>Voltar</button>
        </div>
      </div>
    </div>
  );
}
