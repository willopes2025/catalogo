import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { abrirArquivo, api, pode } from '../api';
import { data, dataHora } from '../formato';
import { Erro } from './ui';

/** Link do WhatsApp (wa.me) com a mensagem pronta: abre a conversa no WhatsApp de quem está usando o sistema. */
export function linkWhatsappDocumento(telefone: string | null | undefined, nome: string | null | undefined, tipo: string, link: string) {
  const num = (telefone ?? '').replace(/\D/g, '');
  if (num.length < 10) return null;
  const primeiro = (nome ?? '').trim().split(/\s+/)[0] ?? '';
  const doc = tipo === 'promissoria' ? 'a sua nota promissória' : tipo === 'aditivo' ? 'o aditivo do seu contrato' : 'o seu contrato de revendedora Aritana';
  const texto = `Olá${primeiro ? `, ${primeiro}` : ''}! Segue o link para ler e assinar ${doc}:\n${link}\n\nNa página, peça o código de assinatura pelo WhatsApp ou pelo e-mail. Qualquer dúvida, é só responder aqui.`;
  return `https://wa.me/${num.length <= 11 ? `55${num}` : num}?text=${encodeURIComponent(texto)}`;
}

const TIPO: Record<string, string> = { contrato: 'Contrato', promissoria: 'Promissória', aditivo: 'Aditivo' };
const STATUS: Record<string, [string, string]> = { pendente: ['alerta', 'Aguardando assinatura'], assinado: ['ok', 'Assinado'], cancelado: ['neutra', 'Cancelado'], expirado: ['neutra', 'Expirado'] };

/** Aba Documentos da ficha: gerar contrato, mandar o link de assinatura e acompanhar. */
export function DocumentosPessoa({ pessoa }: { pessoa: any }) {
  const qc = useQueryClient();
  const [copiado, setCopiado] = useState<string | null>(null);
  const atualizar = () => qc.invalidateQueries({ queryKey: ['pessoa', pessoa.id] });
  const gerar = useMutation({ mutationFn: (tipo: string) => api('/documentos', { corpo: { pessoaId: pessoa.id, tipo } }), onSuccess: atualizar });
  const cancelar = useMutation({ mutationFn: (id: string) => api(`/documentos/${id}/cancelar`, { corpo: {} }), onSuccess: atualizar });
  const link = (token: string) => `${window.location.origin}/assinar/${token}`;
  const [enviado, setEnviado] = useState<Record<string, string>>({});
  const enviar = useMutation({
    mutationFn: ({ id, via }: { id: string; via: 'whatsapp' | 'email' }) => api<{ whatsapp?: string; email?: string }>(`/documentos/${id}/enviar`, { corpo: { whatsapp: via === 'whatsapp', email: via === 'email' } }),
    onSuccess: (r, v) => setEnviado((e) => ({ ...e, [v.id]: v.via === 'whatsapp' ? `WhatsApp: ${r.whatsapp}` : `E-mail: ${r.email}` })),
  });
  const editavel = pode('rede', 'editar');
  return (
    <div className="coluna">
      <div className="flex entre">
        <p className="muted">O contrato é assinado uma vez e vale para as próximas maletas. Na página de assinatura, a consultora pede o código pelo WhatsApp ou pelo e-mail do cadastro.</p>
        {editavel && <button className="botao" onClick={() => gerar.mutate('contrato')} disabled={gerar.isPending}>Gerar contrato</button>}
      </div>
      {(gerar.error || cancelar.error || enviar.error) && <Erro erro={gerar.error ?? cancelar.error ?? enviar.error} />}
      {pessoa.documentos?.length ? (
        <table className="tabela">
          <thead><tr><th>Documento</th><th>Gerado</th><th>Visto pela representante</th><th>Situação</th><th></th></tr></thead>
          <tbody>
            {pessoa.documentos.map((d: any) => {
              const [c, t] = STATUS[d.status] ?? ['neutra', d.status];
              return (
                <tr key={d.id}>
                  <td><b>{TIPO[d.tipo]}</b><div className="muted">{d.titulo}</div></td>
                  <td>{dataHora(d.criadoEm)}</td>
                  <td>{d.visualizadoEm ? dataHora(d.visualizadoEm) : '—'}</td>
                  <td><span className={`etiqueta ${c}`}>{t}</span>{d.assinadoEm && <div className="muted">{dataHora(d.assinadoEm)}</div>}</td>
                  <td>
                    <div className="flex" style={{ flexWrap: 'wrap', gap: 6 }}>
                      <a className="botao claro pequeno" href={`/imprimir/documento/${d.id}`} target="_blank" rel="noreferrer">Ver / imprimir</a>
                      {d.status === 'pendente' && (
                        <>
                          <button className="botao claro pequeno" onClick={async () => { try { await navigator.clipboard.writeText(link(d.token)); setCopiado(d.id); } catch { window.prompt('Copie o link:', link(d.token)); } }}>{copiado === d.id ? 'Copiado' : 'Copiar link'}</button>
                          {linkWhatsappDocumento(pessoa.telefone1, pessoa.nome, d.tipo, link(d.token)) && <a className="botao claro pequeno" href={linkWhatsappDocumento(pessoa.telefone1, pessoa.nome, d.tipo, link(d.token))!} target="_blank" rel="noreferrer">Abrir no WhatsApp</a>}
                          {editavel && <button className="botao pequeno" disabled={enviar.isPending || !pessoa.telefone1} title={pessoa.telefone1 ? '' : 'Sem telefone no cadastro'} onClick={() => enviar.mutate({ id: d.id, via: 'whatsapp' })}>Enviar pelo WhatsApp</button>}
                          {editavel && pessoa.email && <button className="botao claro pequeno" disabled={enviar.isPending} onClick={() => enviar.mutate({ id: d.id, via: 'email' })}>Por e-mail</button>}
                          {enviado[d.id] && <span className="muted" style={{ fontSize: 12 }}>{enviado[d.id]}</span>}
                          {editavel && <button className="botao perigo pequeno" onClick={() => cancelar.mutate(d.id)}>Cancelar</button>}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p className="muted">Nenhum documento ainda. A promissória de cada maleta é gerada sozinha quando a maleta é criada.</p>}
      <HistoricoDocumentos pessoaId={pessoa.id} />
    </div>
  );
}

const NOME_ANEXO: Record<string, string> = { pedido_assinado: 'Pedido assinado', promissoria_assinada: 'Promissória assinada', outro: 'Documento' };
const STATUS_PEDIDO: Record<string, string> = { aberta: 'Aberto', acertada: 'Acertado', cancelada: 'Cancelado' };
interface Historico {
  ciclos: { maleta: { id: string; numero: number; status: string; dataRetirada: string; dataLimite: string; criadoEm: string }; documentos: any[]; anexos: { id: string; tipo: string; nome: string; mime: string; criadoEm: string; por: string | null }[] }[];
  cadastro: { id: string; item: string; nome: string; status: string; criadoEm: string }[];
}

const paraBase64 = (f: File) => new Promise<string>((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => erro(r.error); r.readAsDataURL(f); });

/** Histórico de cada ciclo (pedido): promissória e pedido assinados ficam guardados aqui para sempre. */
function HistoricoDocumentos({ pessoaId }: { pessoaId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['pessoa', pessoaId, 'historico-documentos'], queryFn: () => api<Historico>(`/pessoas/${pessoaId}/historico-documentos`) });
  const [tipo, setTipo] = useState<Record<string, string>>({});
  const anexar = useMutation({
    mutationFn: async ({ maletaId, arquivo }: { maletaId: string; arquivo: File }) => api(`/maletas/${maletaId}/anexos`, { corpo: { tipo: tipo[maletaId] ?? 'pedido_assinado', mime: arquivo.type, base64: await paraBase64(arquivo) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pessoa', pessoaId, 'historico-documentos'] }),
  });
  const apagar = useMutation({ mutationFn: (id: string) => api(`/maletas/anexos/${id}`, { metodo: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['pessoa', pessoaId, 'historico-documentos'] }) });
  const abrir = useMutation({ mutationFn: (rota: string) => abrirArquivo(rota) });
  if (!q.data) return q.error ? <Erro erro={q.error} /> : null;
  const { ciclos, cadastro } = q.data;
  return (
    <div className="coluna" style={{ marginTop: 16 }}>
      <div className="secao">Histórico por pedido (todos os ciclos)</div>
      <p className="muted" style={{ marginTop: 0 }}>Em cada pedido ficam a promissória (assinada pelo link) e os papéis assinados que a equipe anexar: pedido assinado, promissória assinada no papel. Nada some quando o pedido é acertado.</p>
      {(anexar.error || apagar.error || abrir.error) && <Erro erro={anexar.error ?? apagar.error ?? abrir.error} />}
      {!ciclos.length && <p className="muted">Nenhum pedido ainda.</p>}
      {ciclos.map(({ maleta: m, documentos: ds, anexos }) => (
        <div key={m.id} className="cartao" style={{ padding: 12 }}>
          <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
            <b>Pedido nº {m.numero} <span className="muted" style={{ fontWeight: 400 }}>· retirada {data(m.dataRetirada)} · acerto até {data(m.dataLimite)} · {STATUS_PEDIDO[m.status] ?? m.status}</span></b>
            <span className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
              <a className="botao claro pequeno" href={`/imprimir/maleta/${m.id}?via=pedido`} target="_blank" rel="noreferrer">Pedido (imprimir)</a>
              {m.status === 'acertada' && <a className="botao claro pequeno" href={`/imprimir/maleta/${m.id}?via=termo`} target="_blank" rel="noreferrer">Pedido detalhado do acerto</a>}
            </span>
          </div>
          <div className="coluna" style={{ gap: 4, marginTop: 8 }}>
            {ds.map((d: any) => {
              const [c, t] = STATUS[d.status] ?? ['neutra', d.status];
              return (
                <div key={d.id} className="resumo-linha">
                  <span>{TIPO[d.tipo] ?? d.tipo} <span className={`etiqueta ${c}`}>{t}</span>{d.assinadoEm && <span className="muted"> {dataHora(d.assinadoEm)}</span>}</span>
                  <a className="link" href={`/imprimir/documento/${d.id}`} target="_blank" rel="noreferrer">ver</a>
                </div>
              );
            })}
            {anexos.map((a) => (
              <div key={a.id} className="resumo-linha">
                <span>📎 {NOME_ANEXO[a.tipo] ?? a.tipo} <span className="muted">· {a.nome} · {dataHora(a.criadoEm)}{a.por ? ` por ${a.por}` : ''}</span></span>
                <span className="flex" style={{ gap: 10 }}>
                  <button className="link" onClick={() => abrir.mutate(`/maletas/anexos/${a.id}/arquivo`)}>abrir</button>
                  {pode('maletas', 'excluir') && <button className="link" style={{ color: 'var(--erro)' }} onClick={() => window.confirm(`Apagar "${a.nome}" do histórico?`) && apagar.mutate(a.id)}>apagar</button>}
                </span>
              </div>
            ))}
            {!ds.length && !anexos.length && <span className="muted">Nenhum documento neste pedido.</span>}
          </div>
          {pode('maletas', 'editar') && (
            <div className="flex" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select value={tipo[m.id] ?? 'pedido_assinado'} onChange={(e) => setTipo({ ...tipo, [m.id]: e.target.value })}>
                <option value="pedido_assinado">Pedido assinado</option>
                <option value="promissoria_assinada">Promissória assinada (papel)</option>
                <option value="outro">Outro documento</option>
              </select>
              <label className="botao claro pequeno" style={{ cursor: 'pointer' }}>
                {anexar.isPending && anexar.variables?.maletaId === m.id ? 'Enviando…' : 'Anexar foto ou PDF'}
                <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) anexar.mutate({ maletaId: m.id, arquivo: f }); }} />
              </label>
            </div>
          )}
        </div>
      ))}
      {!!cadastro.length && (
        <>
          <div className="secao">Documentos do cadastro</div>
          {cadastro.map((d) => (
            <div key={d.id} className="resumo-linha">
              <span>{d.nome} <span className="muted">· {dataHora(d.criadoEm)}</span> <span className={`etiqueta ${d.status === 'aprovado' ? 'ok' : d.status === 'recusado' ? 'erro' : 'alerta'}`}>{d.status}</span></span>
              <button className="link" onClick={() => abrir.mutate(`/pessoas/${pessoaId}/documentos-cadastro/${d.id}/arquivo`)}>abrir</button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
