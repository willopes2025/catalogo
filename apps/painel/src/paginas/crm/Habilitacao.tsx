import { linkWhatsappDocumento } from '../../componentes/DocumentosPessoa';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { abrirArquivo, api } from '../../api';
import { dataHora } from '../../formato';
import { Carregando, Erro } from '../../componentes/ui';

interface Arquivo { id: string; nome: string; mime: string; tamanho: number; status: 'enviado' | 'aprovado' | 'recusado'; motivo: string | null; origem: string; criadoEm: string; conferidoPor: string | null; conferidoEm: string | null }
interface Item { chave: string; nome: string; dica: string; obrigatorio: boolean; status: 'pendente' | 'enviado' | 'aprovado' | 'recusado'; motivo: string | null; arquivos: Arquivo[] }
export interface EstadoHabilitacao {
  aplica: boolean;
  ativo: boolean;
  etapa: string | null;
  link: string;
  modeloTrabalho: string | null;
  comercial: { em: string; por: string | null } | null;
  final: { em: string; por: string | null } | null;
  pessoa: { id: string; status: string | null } | null;
  contato?: { nome: string | null; telefone: string | null };
  itens: Item[];
  referencias: { id: string; nome: string; telefone: string; relacao: string | null }[];
  referenciasMin: number;
  pendencias: string[];
  aConferir: number;
  completo: boolean;
  contrato: { id: string; status: string; assinadoEm: string | null; link: string } | null;
  contratoAutomatico?: boolean;
  pedido?: { numero: number; maletaId: string; documento: { status: string; assinadoEm: string | null; link: string } | null } | null;
  dadosFaltando?: string[];
  excecao?: { em: string; por: string | null; motivo: string | null } | null;
  lembretes: number;
  ultimoLembreteEm: string | null;
  midiasConversa: { id: string; tipo: string; midia: string; midiaNome: string | null; criadoEm: string }[];
  podeComercial: boolean;
  podeJuridico: boolean;
}

const COR: Record<string, string> = { pendente: 'neutra', enviado: 'alerta', aprovado: 'ok', recusado: 'erro' };
const ROTULO: Record<string, string> = { pendente: 'Pendente', enviado: 'Aguardando conferência', aprovado: 'Aprovado', recusado: 'Recusado' };
const ORIGEM: Record<string, string> = { candidata: 'pela candidata', equipe: 'pela equipe', whatsapp: 'do WhatsApp' };

export function usarHabilitacao(leadId: string, ligado = true) {
  return useQuery({ queryKey: ['crm', 'habilitacao', leadId], queryFn: () => api<EstadoHabilitacao | { aplica: false }>(`/crm/leads/${leadId}/habilitacao`), enabled: ligado, refetchInterval: 20_000 });
}

function lerArquivo(f: File) {
  return new Promise<string>((ok, erro) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => erro(new Error('Não foi possível ler o arquivo.'));
    r.readAsDataURL(f);
  });
}

/** Passos da habilitação no topo da aba. */
function Passos({ h }: { h: EstadoHabilitacao }) {
  const passos: [string, boolean, string][] = [
    ['Aprovação comercial', !!h.comercial, h.comercial ? `${h.comercial.por ?? ''} · ${dataHora(h.comercial.em)}` : 'Comercial'],
    ['Documentos e referências', h.completo, h.completo ? 'Completo' : h.aConferir ? `${h.aConferir} para conferir` : `${h.pendencias.length} pendência(s)`],
    h.contratoAutomatico === false
      ? ['Contrato e pedido assinados', h.contrato?.status === 'assinado' && h.pedido?.documento?.status === 'assinado', `Contrato: ${h.contrato ? (h.contrato.status === 'assinado' ? 'assinado' : 'aguardando') : 'sem link'} · Pedido: ${h.pedido ? (h.pedido.documento ? (h.pedido.documento.status === 'assinado' ? 'assinado' : 'aguardando') : 'sem link') : 'não montado'}`]
      : ['Contrato assinado', h.contrato?.status === 'assinado', h.contrato ? (h.contrato.status === 'assinado' ? dataHora(h.contrato.assinadoEm) : 'Aguardando assinatura') : 'Sai com a documentação completa'],
    ['Aprovação final', !!h.final, h.final ? `${h.final.por ?? ''} · ${dataHora(h.final.em)}` : 'Jurídico'],
  ];
  return (
    <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
      {passos.map(([nome, feito, det], i) => (
        <div key={nome} className="cartao" style={{ flex: '1 1 150px', padding: '8px 10px', borderLeft: `4px solid ${feito ? 'var(--ok)' : 'var(--linha)'}` }}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>{feito ? '✅' : `${i + 1}.`} {nome}</div>
          <div className="muted" style={{ fontSize: 12 }}>{det}</div>
        </div>
      ))}
    </div>
  );
}

/** Aba "Habilitação" do card do recrutamento. */
export function BlocoHabilitacao({ leadId }: { leadId: string }) {
  const qc = useQueryClient();
  const q = usarHabilitacao(leadId);
  const [modelo, setModelo] = useState('consignado');
  const [recusa, setRecusa] = useState<{ id: string; motivo: string } | null>(null);
  const [refs, setRefs] = useState<{ nome: string; telefone: string; relacao: string }[] | null>(null);
  const [excecao, setExcecao] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [copiadoLink, setCopiadoLink] = useState<string | null>(null);
  const copiarTexto = async (texto: string, qual: string) => {
    try { await navigator.clipboard.writeText(texto); setCopiadoLink(qual); setTimeout(() => setCopiadoLink(null), 2500); } catch { window.prompt('Copie o link:', texto); }
  };
  const gerarLink = useMutation({
    mutationFn: async (qual: 'contrato' | 'pedido') => ({ qual, r: await api<{ link: string }>(`/crm/leads/${leadId}/habilitacao/${qual}/link`, { metodo: 'POST', corpo: {} }) }),
    onSuccess: ({ qual, r }) => { atualizar(); copiarTexto(r.link, qual); },
  });
  const [usar, setUsar] = useState<{ mensagemId: string; item: string } | null>(null);
  const atualizar = () => {
    qc.invalidateQueries({ queryKey: ['crm', 'habilitacao', leadId] });
    qc.invalidateQueries({ queryKey: ['crm', 'lead', leadId] });
    qc.invalidateQueries({ queryKey: ['crm', 'leads'] });
  };
  const acao = useMutation({ mutationFn: (a: { rota: string; corpo?: unknown; metodo?: 'POST' | 'PATCH' | 'PUT' | 'DELETE' }) => api<any>(a.rota, { metodo: a.metodo ?? 'POST', corpo: a.corpo ?? {} }), onSuccess: atualizar });
  const abrir = useMutation({ mutationFn: (id: string) => abrirArquivo(`/crm/habilitacao/documentos/${id}/arquivo`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const h = q.data as EstadoHabilitacao;
  if (!h?.aplica) return null;
  if (!h.ativo) return <div className="bloco muted">A habilitação (documentos, contrato e aprovação final) está desligada em Configurações › Avisos e regras.</div>;
  const enviar = async (item: string, f: File | undefined) => {
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return window.alert('O arquivo pode ter no máximo 10 MB.');
    acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/documentos`, corpo: { item, nome: f.name, mime: f.type, base64: await lerArquivo(f) } });
  };
  const copiar = async () => {
    try { await navigator.clipboard.writeText(h.link); setCopiado(true); setTimeout(() => setCopiado(false), 2000); } catch { window.prompt('Copie o link:', h.link); }
  };
  const editRefs = refs ?? (h.referencias.length ? h.referencias.map((r) => ({ nome: r.nome, telefone: r.telefone, relacao: r.relacao ?? '' })) : Array.from({ length: Math.max(1, h.referenciasMin) }, () => ({ nome: '', telefone: '', relacao: '' })));

  return (
    <div className="coluna" style={{ gap: 12 }}>
      <Passos h={h} />
      {acao.error && <Erro erro={acao.error} />}
      {abrir.error && <Erro erro={abrir.error} />}

      {!h.comercial && !h.pessoa && (
        <div className="bloco">
          <h3>Aprovação comercial</h3>
          {h.podeComercial ? (
            <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select value={modelo} onChange={(e) => setModelo(e.target.value)}><option value="consignado">Consignado (maleta)</option><option value="revenda">Revenda</option><option value="afiliado">Afiliada</option></select>
              <button className="botao" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/aprovar-comercial`, corpo: { modeloTrabalho: modelo } })}>Aprovar (comercial)</button>
              <span className="muted" style={{ fontSize: 12 }}>Cria a revendedora em análise e manda para a candidata o que falta enviar.</span>
            </div>
          ) : <p className="muted">Aguardando a aprovação do comercial.</p>}
        </div>
      )}

      {(h.comercial || h.pessoa) && (
        <>
          <div className="bloco">
            <div className="flex" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ margin: 0 }}>Documentos</h3>
              <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button className="botao claro pequeno" onClick={copiar}>{copiado ? 'Link copiado' : 'Copiar link para a candidata'}</button>
                {h.pendencias.length > 0 && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/cobrar` })}>Cobrar pendências no WhatsApp</button>}
              </div>
            </div>
            {h.pendencias.length > 0 && (
              <div className="aviso alerta" style={{ marginTop: 8 }}>
                Falta a candidata enviar:<ul>{h.pendencias.map((p) => <li key={p}>{p.replace(/^• /, '')}</li>)}</ul>
                <div style={{ fontSize: 12, marginTop: 4 }}>Lembretes automáticos enviados: {h.lembretes}{h.ultimoLembreteEm ? ` · último ${dataHora(h.ultimoLembreteEm)}` : ''}</div>
              </div>
            )}
            {acao.data?.enviado === false && acao.data.motivo && <div className="muted" style={{ fontSize: 13 }}>{acao.data.motivo}</div>}
            <div className="coluna" style={{ gap: 10, marginTop: 10 }}>
              {h.itens.map((i) => (
                <div key={i.chave} style={{ border: '1px solid var(--linha)', borderRadius: 8, padding: 10 }}>
                  <div className="flex" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div>
                      <b>{i.nome}</b> {!i.obrigatorio && <span className="muted">(opcional)</span>} <span className={`etiqueta ${COR[i.status]}`}>{ROTULO[i.status]}</span>
                      {i.dica && <div className="muted" style={{ fontSize: 12 }}>{i.dica}</div>}
                    </div>
                    <EnviarArquivo aoEscolher={(f) => enviar(i.chave, f)} desativado={acao.isPending} />
                  </div>
                  {i.arquivos.map((a) => (
                    <div key={a.id} className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 6, fontSize: 13 }}>
                      <button className="link" onClick={() => abrir.mutate(a.id)}>📎 {a.nome}</button>
                      <span className={`etiqueta ${COR[a.status]}`}>{ROTULO[a.status]}</span>
                      <span className="muted">{ORIGEM[a.origem] ?? a.origem} · {dataHora(a.criadoEm)}{a.conferidoPor ? ` · conferido por ${a.conferidoPor}` : ''}{a.motivo ? ` · ${a.motivo}` : ''}</span>
                      {h.podeJuridico && a.status === 'enviado' && (
                        <>
                          <button className="botao pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/habilitacao/documentos/${a.id}`, metodo: 'PATCH', corpo: { aprovado: true } })}>Aprovar</button>
                          <button className="botao claro pequeno" onClick={() => setRecusa({ id: a.id, motivo: '' })}>Recusar</button>
                        </>
                      )}
                      {a.status !== 'aprovado' && <button className="link" style={{ color: 'var(--erro)' }} onClick={() => window.confirm(`Tirar "${a.nome}"?`) && acao.mutate({ rota: `/crm/habilitacao/documentos/${a.id}`, metodo: 'DELETE' })}>tirar</button>}
                    </div>
                  ))}
                  {recusa && i.arquivos.some((a) => a.id === recusa.id) && (
                    <div className="flex" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                      <input autoFocus placeholder="Motivo (a candidata recebe). Ex.: foto ilegível" value={recusa.motivo} onChange={(e) => setRecusa({ ...recusa, motivo: e.target.value })} style={{ flex: 1, minWidth: 220 }} />
                      <button className="botao perigo pequeno" disabled={!recusa.motivo.trim() || acao.isPending} onClick={() => acao.mutate({ rota: `/crm/habilitacao/documentos/${recusa.id}`, metodo: 'PATCH', corpo: { aprovado: false, motivo: recusa.motivo.trim() } }, { onSuccess: () => setRecusa(null) })}>Recusar e avisar</button>
                      <button className="botao claro pequeno" onClick={() => setRecusa(null)}>Cancelar</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {h.midiasConversa.length > 0 && (
              <details style={{ marginTop: 10 }}>
                <summary style={{ cursor: 'pointer', fontSize: 13 }}>Arquivos que ela mandou no WhatsApp ({h.midiasConversa.length}) — usar como documento</summary>
                <div className="coluna" style={{ gap: 6, marginTop: 6 }}>
                  {h.midiasConversa.map((m) => (
                    <div key={m.id} className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                      <button className="link" onClick={() => abrirArquivo(`/crm/midia/${m.midia}`)}>{m.tipo === 'imagem' ? '🖼' : '📄'} {m.midiaNome ?? (m.tipo === 'imagem' ? 'Foto' : 'Arquivo')}</button>
                      <span className="muted">{dataHora(m.criadoEm)}</span>
                      <select value={usar?.mensagemId === m.id ? usar.item : ''} onChange={(e) => setUsar({ mensagemId: m.id, item: e.target.value })}>
                        <option value="">Usar como…</option>
                        {h.itens.map((i) => <option key={i.chave} value={i.chave}>{i.nome}</option>)}
                      </select>
                      {usar?.mensagemId === m.id && usar.item && <button className="botao pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/documentos`, corpo: { item: usar.item, mensagemId: m.id } }, { onSuccess: () => setUsar(null) })}>Anexar</button>}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>

          <div className="bloco">
            <h3>Referências ({h.referencias.length}/{h.referenciasMin})</h3>
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Contatos de pessoas que conhecem a candidata. Ela também pode preencher pelo link.</p>
            <div className="coluna" style={{ gap: 6 }}>
              {editRefs.map((r, i) => (
                <div key={i} className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <input placeholder="Nome" value={r.nome} onChange={(e) => setRefs(editRefs.map((x, j) => (j === i ? { ...x, nome: e.target.value } : x)))} style={{ flex: '2 1 160px' }} />
                  <input placeholder="Telefone" inputMode="tel" value={r.telefone} onChange={(e) => setRefs(editRefs.map((x, j) => (j === i ? { ...x, telefone: e.target.value } : x)))} style={{ flex: '1 1 130px' }} />
                  <input placeholder="Relação (mãe, amiga…)" value={r.relacao} onChange={(e) => setRefs(editRefs.map((x, j) => (j === i ? { ...x, relacao: e.target.value } : x)))} style={{ flex: '1 1 130px' }} />
                  <button className="botao claro pequeno" onClick={() => setRefs(editRefs.filter((_, j) => j !== i))}>×</button>
                </div>
              ))}
              <div className="flex" style={{ gap: 6 }}>
                <button className="botao claro pequeno" onClick={() => setRefs([...editRefs, { nome: '', telefone: '', relacao: '' }])}>+ Referência</button>
                {refs && <button className="botao pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/referencias`, metodo: 'PUT', corpo: { referencias: refs.filter((r) => r.nome.trim() || r.telefone.trim()).map((r) => ({ ...r, relacao: r.relacao || null })) } }, { onSuccess: () => setRefs(null) })}>Salvar referências</button>}
              </div>
            </div>
          </div>

          <div className="bloco">
            <h3>Contrato e aprovação final</h3>
            {!!h.dadosFaltando?.length && h.pessoa && (
              <div className="aviso alerta" style={{ marginBottom: 10 }}>
                <b>O contrato não sai sem estes dados no cadastro:</b> {h.dadosFaltando.join(', ')}.
                <div className="flex" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  <Link className="botao pequeno" to={`/rede/${h.pessoa.id}`}>Completar o cadastro</Link>
                  <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/completar-cadastro` })}>Puxar das respostas do formulário</button>
                </div>
              </div>
            )}
            {h.excecao && <div className="aviso" style={{ marginBottom: 10 }}>Liberada sem a documentação completa por {h.excecao.por} em {dataHora(h.excecao.em)}{h.excecao.motivo ? `: ${h.excecao.motivo}` : ''}.</div>}
            {h.contratoAutomatico === false && (h.completo || h.excecao) && h.contrato?.status !== 'assinado' && (
              <LinksContratoPedido leadId={leadId} h={h} gerar={(q) => gerarLink.mutate(q)} gerando={gerarLink.isPending} erro={gerarLink.error} copiar={copiarTexto} copiado={copiadoLink} />
            )}
            {h.contratoAutomatico === false && h.contrato?.status === 'assinado' && h.pedido?.documento?.status !== 'assinado' && (
              <LinksContratoPedido leadId={leadId} h={h} gerar={(q) => gerarLink.mutate(q)} gerando={gerarLink.isPending} erro={gerarLink.error} copiar={copiarTexto} copiado={copiadoLink} />
            )}
            {h.contratoAutomatico === false && (h.completo || h.excecao) ? null : !h.completo && !h.excecao ? (
              <>
                <p className="muted">{h.contratoAutomatico === false ? 'Com os documentos aprovados e as referências preenchidas, mova o card para a etapa do contrato e gere aqui os links do contrato e do pedido.' : 'O contrato é gerado e enviado sozinho quando todos os documentos estiverem aprovados e as referências preenchidas.'}</p>
                {h.podeJuridico && h.comercial && (
                  excecao === null ? <button className="botao claro pequeno" onClick={() => setExcecao('')}>Caso excepcional: seguir sem a documentação completa</button> : (
                    <div className="coluna" style={{ gap: 6 }}>
                      <textarea rows={2} placeholder="Motivo (fica registrado no card)" value={excecao} onChange={(e) => setExcecao(e.target.value)} />
                      <div className="flex" style={{ gap: 6 }}>
                        <button className="botao pequeno" disabled={excecao.trim().length < 5 || acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/excecao`, corpo: { motivo: excecao.trim() } }, { onSuccess: () => setExcecao(null) })}>Liberar e gerar o contrato</button>
                        <button className="botao claro pequeno" onClick={() => setExcecao(null)}>Cancelar</button>
                      </div>
                    </div>
                  )
                )}
              </>
            ) : h.contrato ? (
              <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className={`etiqueta ${h.contrato.status === 'assinado' ? 'ok' : 'alerta'}`}>{h.contrato.status === 'assinado' ? `Assinado ${dataHora(h.contrato.assinadoEm)}` : 'Aguardando assinatura'}</span>
                {h.contrato.status !== 'assinado' && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/contrato` })}>Reenviar contrato (WhatsApp e e-mail)</button>}
                {h.contrato.status !== 'assinado' && linkWhatsappDocumento(h.contato?.telefone, h.contato?.nome, 'contrato', h.contrato.link) && <a className="botao pequeno" href={linkWhatsappDocumento(h.contato?.telefone, h.contato?.nome, 'contrato', h.contrato.link)!} target="_blank" rel="noreferrer">📲 Enviar pelo meu WhatsApp</a>}
                {h.contrato.status !== 'assinado' && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => window.confirm('Cancelar o link deste contrato? A candidata não vai conseguir assinar por ele; depois gere outro.') && acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/contrato/cancelar` })}>Cancelar link do contrato</button>}
                <button className="link" onClick={() => window.open(h.contrato!.link, '_blank')}>Ver contrato</button>
              </div>
            ) : (
              <button className="botao claro" disabled={acao.isPending || !!h.dadosFaltando?.length} title={h.dadosFaltando?.length ? 'Complete o cadastro antes' : undefined} onClick={() => acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/contrato` })}>Gerar e enviar contrato</button>
            )}
            {h.final ? (
              <div className="aviso ok" style={{ marginTop: 10 }}>Aprovada por {h.final.por} em {dataHora(h.final.em)}. Revendedora ativa e liberada para o pedido. {h.pessoa && <Link to={`/rede/${h.pessoa.id}`}>Abrir a ficha</Link>}</div>
            ) : h.contrato?.status === 'assinado' && (h.contratoAutomatico !== false || h.pedido?.documento?.status === 'assinado') && (
              h.podeJuridico ? (
                <div style={{ marginTop: 10 }}>
                  <button className="botao" disabled={acao.isPending} onClick={() => window.confirm('Dar a aprovação final? A revendedora fica ativa e o primeiro pedido é liberado.') && acao.mutate({ rota: `/crm/leads/${leadId}/habilitacao/aprovar-final` })}>Aprovação final: liberar pedido</button>
                </div>
              ) : <p className="muted" style={{ marginTop: 10 }}>Aguardando a aprovação final do jurídico.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Modo manual: a equipe gera e copia os links do contrato e do pedido e manda ela mesma para a candidata. */
function LinksContratoPedido({ leadId, h, gerar, gerando, erro, copiar, copiado }: { leadId: string; h: EstadoHabilitacao; gerar: (q: 'contrato' | 'pedido') => void; gerando: boolean; erro: unknown; copiar: (t: string, q: string) => void; copiado: string | null }) {
  const c = h.contrato;
  const p = h.pedido;
  const sit = (st?: string) => (st === 'assinado' ? <span className="etiqueta ok">Assinado</span> : <span className="etiqueta alerta">Aguardando assinatura</span>);
  const ambos = c && p?.documento && c.status !== 'assinado' && p.documento.status !== 'assinado';
  return (
    <div className="coluna" style={{ gap: 8, marginBottom: 10 }}>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <b style={{ minWidth: 70 }}>Contrato</b>
        {c ? (
          <>
            {sit(c.status)}
            {c.status !== 'assinado' && <button className="botao pequeno" onClick={() => copiar(c.link, 'contrato')}>{copiado === 'contrato' ? 'Link copiado ✓' : 'Copiar link do contrato'}</button>}
            <button className="link" onClick={() => window.open(c.link, '_blank')}>Ver</button>
          </>
        ) : (
          <button className="botao pequeno" disabled={gerando || !!h.dadosFaltando?.length} title={h.dadosFaltando?.length ? 'Complete o cadastro antes' : undefined} onClick={() => gerar('contrato')}>Gerar link do contrato</button>
        )}
      </div>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <b style={{ minWidth: 70 }}>Pedido</b>
        {!p ? (
          <span className="muted">Aparece aqui quando o pedido (maleta) dela for montado.</span>
        ) : p.documento ? (
          <>
            <span className="muted">nº {p.numero}</span>
            {sit(p.documento.status)}
            {p.documento.status !== 'assinado' && <button className="botao pequeno" onClick={() => copiar(p.documento!.link, 'pedido')}>{copiado === 'pedido' ? 'Link copiado ✓' : 'Copiar link do pedido'}</button>}
            <button className="link" onClick={() => window.open(p.documento!.link, '_blank')}>Ver</button>
          </>
        ) : (
          <>
            <span className="muted">nº {p.numero}</span>
            <button className="botao pequeno" disabled={gerando} onClick={() => gerar('pedido')}>Gerar link do pedido</button>
          </>
        )}
      </div>
      <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
        {((c && c.status !== 'assinado') || !c || (p && p.documento?.status !== 'assinado')) && <EnviarLinksWhatsapp leadId={leadId} temPedido={!!p} />}
        {ambos && <button className="botao claro pequeno" onClick={() => copiar(`Contrato: ${c!.link}\nPedido nº ${p!.numero}: ${p!.documento!.link}`, 'ambos')}>{copiado === 'ambos' ? 'Os dois links copiados ✓' : 'Copiar os dois links'}</button>}
      </div>
      {!!erro && <Erro erro={erro} />}
      <p className="muted" style={{ fontSize: 12, margin: 0 }}>Quando o contrato e o pedido estiverem assinados, o card vai sozinho para a etapa seguinte.</p>
    </div>
  );
}

/** Contrato e pedido para assinar, numa mensagem só, pelo WhatsApp do sistema (sem abrir o WhatsApp do computador). */
function EnviarLinksWhatsapp({ leadId, temPedido }: { leadId: string; temPedido: boolean }) {
  const qc = useQueryClient();
  const enviar = useMutation({
    mutationFn: () => api(`/crm/leads/${leadId}/habilitacao/enviar-links`, { corpo: { contrato: true, pedido: temPedido } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['crm'] }),
  });
  return (
    <>
      <button className="botao pequeno" disabled={enviar.isPending} onClick={() => enviar.mutate()}>{enviar.isPending ? 'Enviando…' : enviar.isSuccess ? 'Enviado pelo WhatsApp ✓' : temPedido ? 'Enviar contrato e pedido pelo WhatsApp' : 'Enviar contrato pelo WhatsApp'}</button>
      {enviar.error && <Erro erro={enviar.error} />}
    </>
  );
}

function EnviarArquivo({ aoEscolher, desativado }: { aoEscolher: (f: File | undefined) => void; desativado: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden onChange={(e) => { aoEscolher(e.target.files?.[0]); e.target.value = ''; }} />
      <button className="botao claro pequeno" disabled={desativado} onClick={() => ref.current?.click()}>+ Anexar</button>
    </>
  );
}
