import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { dataHora, documento, reais } from '../formato';
import { Abas, Campo, Carregando, Erro, Topo } from '../componentes/ui';
import { FORMAS, PontoDeVenda } from '../componentes/PontoDeVenda';
import { NotaDaVenda } from '../componentes/NotaDaVenda';
import { FotoPeca } from '../componentes/Peca';
import { PedidosLink } from './PedidosLink';
import { usarVisao } from '../visao';
import { BotaoExportar } from '../componentes/BotaoExportar';
import type { ColunaExport } from '../componentes/Exportar';


const TIPO: Record<string, string> = { balcao: 'Loja / evento', avulsa: 'Avulsa (matriz)', revenda: 'Revenda' };
const nomeForma = (f: string) => FORMAS.find((x) => x[0] === f)?.[1] ?? f;

const COLUNAS_VENDAS: ColunaExport<any>[] = [
  { titulo: 'Nº', tipo: 'numero', valor: (v) => v.numero },
  { titulo: 'Data', valor: (v) => (v.criadoEm ? new Date(v.criadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '') },
  { titulo: 'Tipo', valor: (v) => TIPO[v.tipo] ?? v.tipo },
  { titulo: 'Local', valor: (v) => v.local },
  { titulo: 'Cliente', valor: (v) => v.cliente },
  { titulo: 'Vendedor', valor: (v) => v.vendedor },
  { titulo: 'Freelancer', valor: (v) => v.freelancer ?? '' },
  { titulo: 'Lançada por', valor: (v) => v.cadastradoPor ?? '' },
  { titulo: 'Subtotal', tipo: 'centavos', valor: (v) => v.subtotal },
  { titulo: 'Desconto', tipo: 'centavos', valor: (v) => v.desconto },
  { titulo: 'Total', tipo: 'centavos', valor: (v) => v.total },
];

export function Vendas() {
  const [aba, setAba] = useState<'concluidas' | 'canceladas' | 'link'>('concluidas');
  const [tipo, setTipo] = useState('');
  const [de, setDe] = useState('');
  const [ate, setAte] = useState('');
  const navegar = useNavigate();
  const [params, setParams] = useSearchParams();
  const localId = params.get('localId') ?? '';
  const vendedorId = params.get('vendedorId') ?? '';
  const freelancerId = params.get('freelancerId') ?? '';
  const mudarParam = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p); };
  const visao = usarVisao();
  const filtros = useQuery({ queryKey: ['vendas', 'filtros'], queryFn: () => api<{ locais: { id: string; nome: string }[]; vendedores: { id: string; nome: string }[]; freelancers: { id: string; nome: string }[] }>('/vendas/filtros'), staleTime: 60_000 });
  const qs = (extra: Record<string, string> = {}) => new URLSearchParams({ aba, ...extra, ...(tipo && { tipo }), ...(de && { de }), ...(ate && { ate }), ...(localId && { localId }), ...(vendedorId && { vendedorId }), ...(freelancerId && { freelancerId }), ...(visao && { empresaId: visao }) });
  const q = useQuery({ enabled: aba !== 'link', queryKey: ['vendas', aba, tipo, de, ate, localId, vendedorId, freelancerId, visao], queryFn: () => api<{ itens: any[]; total: number }>(`/vendas?${qs()}`) });
  return (
    <>
      <Topo eb="Vendas" titulo="Vendas" sub={q.data && `${q.data.itens.length} vendas · ${reais(q.data.total)}`} acoes={<>{pode('lojas', 'ver') && <Link className="botao claro" to="/lojas" title="Venda da loja com caixa: abrir, sangria, reforço e fechamento">Frente de caixa (loja)</Link>}{pode('vendas', 'criar') && <><Link className="botao claro" to="/vendas/nova?tipo=revenda">Venda de revenda</Link><Link className="botao" to="/vendas/nova?tipo=avulsa">Venda avulsa</Link></>}</>} />
      <Abas ativa={aba} mudar={setAba} abas={[['concluidas', 'Concluídas'], ['canceladas', 'Canceladas'], ['link', 'Pedidos pelo link']]} />
      {aba === 'link' ? <PedidosLink /> : <>
      <div className="busca">
        <select value={tipo} onChange={(e) => setTipo(e.target.value)}><option value="">Todos os tipos</option>{Object.entries(TIPO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <input type="date" value={de} onChange={(e) => setDe(e.target.value)} style={{ maxWidth: 170 }} />
        <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} style={{ maxWidth: 170 }} />
        <select value={localId} onChange={(e) => mudarParam('localId', e.target.value)} aria-label="Loja ou evento" style={{ maxWidth: 220 }}>
          <option value="">Todas as lojas e eventos</option>
          {(filtros.data?.locais ?? []).map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
          {localId && !filtros.data?.locais.some((l) => l.id === localId) && <option value={localId}>Local escolhido</option>}
        </select>
        <select value={vendedorId} onChange={(e) => mudarParam('vendedorId', e.target.value)} aria-label="Vendedor" style={{ maxWidth: 200 }}>
          <option value="">Todos os vendedores</option>
          {(filtros.data?.vendedores ?? []).map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
        </select>
        {!!filtros.data?.freelancers.length && (
          <select value={freelancerId} onChange={(e) => mudarParam('freelancerId', e.target.value)} aria-label="Freelancer" style={{ maxWidth: 200 }}>
            <option value="">Todas as freelancers</option>
            {filtros.data.freelancers.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        )}
        <BotaoExportar nome={`vendas-${aba}`} titulo={aba === 'canceladas' ? 'Vendas canceladas' : 'Vendas'} colunas={COLUNAS_VENDAS} obter={async () => (await api<{ itens: any[] }>(`/vendas?${qs({ todos: '1' })}`)).itens} tituloTxt={(v) => `Venda nº ${v.numero}`} rodape={(ls) => `${ls.length} venda(s) · ${reais(ls.reduce((a, v) => a + v.total, 0))}`} />
      </div>
      {q.isLoading ? <Carregando /> : q.error ? <Erro erro={q.error} /> : q.data!.itens.length === 0 ? <div className="cartao vazio">Nenhuma venda.</div> : (
        <table className="tabela">
          <thead><tr><th>Nº</th><th>Data</th><th>Tipo</th><th>Local</th><th>Cliente</th><th>Vendedor(a)</th><th>Lançada por</th><th className="num">Desconto</th><th className="num">Total</th></tr></thead>
          <tbody>{q.data!.itens.map((v) => <tr key={v.id} className="clicavel" onClick={() => navegar(`/vendas/${v.id}`)}><td><b>{v.numero}</b></td><td>{dataHora(v.criadoEm)}</td><td>{TIPO[v.tipo]}</td><td>{v.local}</td><td>{v.cliente ?? '—'}</td><td onClick={(e) => e.stopPropagation()}><TrocarVendedor venda={v} /></td><td className="muted">{v.cadastradoPor ?? '—'}</td><td className="num">{v.desconto ? reais(v.desconto) : '—'}</td><td className="num">{reais(v.total)}</td></tr>)}</tbody>
        </table>
      )}
      </>}
    </>
  );
}

/** Vendedor(a) da venda, trocável na lista (equipe ou freelancer; dá para cadastrar uma nova ali mesmo). */
function TrocarVendedor({ venda: v }: { venda: any }) {
  const qc = useQueryClient();
  const podeEditar = pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar');
  const lista = useQuery({ queryKey: ['vendas', 'vendedores'], queryFn: () => api<{ equipe: { id: string; nome: string }[]; freelancers: { id: string; nome: string }[] }>('/vendas/vendedores'), staleTime: 60_000, enabled: podeEditar });
  const trocar = useMutation({
    mutationFn: (corpo: { vendedorId?: string; freelancerId?: string }) => api(`/vendas/${v.id}/vendedor`, { metodo: 'PATCH', corpo }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['vendas'] }),
  });
  const criar = useMutation({
    mutationFn: (nome: string) => api<{ id: string }>('/vendas/vendedores', { corpo: { nome } }),
    onSuccess: (f) => { qc.invalidateQueries({ queryKey: ['vendas', 'vendedores'] }); trocar.mutate({ freelancerId: f.id }); },
  });
  const [novo, setNovo] = useState<string | null>(null);
  if (!podeEditar) return <>{v.vendedor ?? '—'}{v.freelancer && <div className="muted" style={{ fontSize: 12 }}>freelancer</div>}</>;
  const atual = v.freelancerId ? `f:${v.freelancerId}` : v.vendedorId ? `u:${v.vendedorId}` : '';
  if (novo !== null) {
    return (
      <span className="flex" style={{ gap: 4 }}>
        <input autoFocus style={{ maxWidth: 140 }} placeholder="Nome" value={novo} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && novo.trim().length >= 2) { criar.mutate(novo.trim()); setNovo(null); } if (e.key === 'Escape') setNovo(null); }} />
        <button className="botao pequeno" disabled={novo.trim().length < 2} onClick={() => { criar.mutate(novo.trim()); setNovo(null); }}>OK</button>
      </span>
    );
  }
  return (
    <select style={{ maxWidth: 190 }} value={atual} disabled={trocar.isPending || criar.isPending} title={trocar.error ? (trocar.error as Error).message : 'Trocar quem fez a venda'} onChange={(e) => { const x = e.target.value; if (x === 'novo') setNovo(''); else if (x.startsWith('u:')) trocar.mutate({ vendedorId: x.slice(2) }); else if (x.startsWith('f:')) trocar.mutate({ freelancerId: x.slice(2) }); }}>
      {!atual && <option value="">—</option>}
      {atual && !lista.data && <option value={atual}>{v.vendedor ?? '—'}</option>}
      {!!lista.data?.equipe.length && <optgroup label="Equipe">{lista.data.equipe.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.nome}</option>)}</optgroup>}
      {!!lista.data?.freelancers.length && <optgroup label="Freelancers">{lista.data.freelancers.map((f) => <option key={f.id} value={`f:${f.id}`}>{f.nome}</option>)}</optgroup>}
      {(pode('vendas', 'criar') || pode('lojas', 'criar')) && <option value="novo">+ Cadastrar vendedor(a)…</option>}
    </select>
  );
}

export function NovaVenda() {
  const [params] = useSearchParams();
  const tipo = (params.get('tipo') === 'revenda' ? 'revenda' : 'avulsa') as 'avulsa' | 'revenda';
  const navegar = useNavigate();
  // Só os locais em que este usuário vende (configurado em Configurações › Usuários).
  const locais = useQuery({ queryKey: ['locais', 'venda'], queryFn: () => api<any[]>('/vendas/locais') });
  const [localId, setLocalId] = useState('');
  const id = localId || (locais.data?.find((l) => l.tipo === 'deposito') ?? locais.data?.[0])?.id || '';
  return (
    <>
      <Topo eb="Vendas" titulo={tipo === 'revenda' ? 'Venda de revenda' : 'Venda avulsa'} sub={tipo === 'revenda' ? 'Compra da representante no modelo revenda, pelo preço de atacado, sem pedido mínimo.' : 'Venda direta da matriz para uma cliente.'} acoes={(locais.data?.length ?? 0) > 1 ? <select value={id} onChange={(e) => setLocalId(e.target.value)}>{locais.data?.map((l) => <option key={l.id} value={l.id}>Sai de: {l.nome}</option>)}</select> : locais.data?.[0] ? <span className="etiqueta neutra">Sai de: {locais.data[0].nome}</span> : null} />
      {pode('lojas', 'ver') && <div className="aviso" style={{ marginBottom: 12 }}>Esta venda não passa pelo caixa da loja. Para vender no balcão com caixa (abrir o caixa com o troco, sangria, reforço e fechamento do dia), use a <Link className="link" to="/lojas">Frente de caixa</Link>.</div>}
      {locais.data && !locais.data.length && <div className="aviso alerta">Você não tem nenhum local de venda liberado. Peça para liberar em Configurações › Usuários.</div>}
      {id && <PontoDeVenda localId={id} tipo={tipo} aoConcluir={(v) => navegar(`/vendas/${v.id}`)} />}
    </>
  );
}

export function DetalheVenda() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['venda', id], queryFn: () => api<any>(`/vendas/${id}`) });
  const [dev, setDev] = useState<Record<string, number>>({});
  const [destino, setDestino] = useState<'credito' | 'dinheiro'>('credito');
  const [devolvendo, setDevolvendo] = useState(false);
  const atualizar = () => { qc.invalidateQueries({ queryKey: ['venda', id] }); qc.invalidateQueries({ queryKey: ['vendas'] }); };
  const cancelar = useMutation({ mutationFn: (motivo: string) => api(`/vendas/${id}/cancelar`, { corpo: { motivo } }), onSuccess: atualizar });
  const devolver = useMutation({ mutationFn: () => api<any>(`/vendas/${id}/devolver`, { corpo: { destino, itens: Object.entries(dev).filter(([, q]) => q > 0).map(([produtoId, quantidade]) => ({ produtoId, quantidade })) } }), onSuccess: () => { setDev({}); atualizar(); } });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const v = q.data;
  const ativa = v.status === 'concluida';
  return (
    <>
      <Topo
        eb={`Vendas · ${TIPO[v.tipo]}`}
        titulo={`Venda nº ${v.numero}`}
        sub={<>{dataHora(v.criadoEm)} · {v.local}{v.vendedor ? ` · vendedor(a) ${v.vendedor}` : ''}{v.cadastradoPor && v.cadastradoPor !== v.vendedor ? ` · lançada por ${v.cadastradoPor}` : ''}{v.cliente ? ` · ${v.cliente}` : ''}{v.clienteDocumento ? ` (${documento(v.clienteDocumento)})` : ''} &nbsp; {ativa ? <span className="etiqueta ok">Concluída</span> : <span className="etiqueta neutra">Cancelada · {v.motivoCancelamento}</span>}</>}
        acoes={<>
          <Link className="botao" to={v.tipo === 'balcao' ? '/lojas' : `/vendas/nova?tipo=${v.tipo}`}>+ Nova venda</Link>
          <a className="botao claro" href={`/imprimir/venda/${id}`} target="_blank" rel="noreferrer">Recibo</a>
        </>}
      />
      {devolver.isSuccess && <div className="aviso ok" style={{ marginBottom: 12 }}>Devolução registrada: {reais((devolver.data as any).valor)} {(devolver.data as any).destino === 'credito' ? 'em crédito para a cliente' : 'devolvidos em dinheiro'}.</div>}
      {(cancelar.error || devolver.error) && <div style={{ marginBottom: 12 }}><Erro erro={cancelar.error ?? devolver.error} /></div>}
      <div className="pdv">
        <div className="coluna">
          {/* No celular: um cartão por peça. */}
          <div className="cartao leitor-cartoes venda-itens">
            {v.itens.map((i: any) => (
              <div key={i.id} className="leitor-cartao">
                <FotoPeca src={i.foto} alt={i.descricao} tamanho={52} />
                <div className="leitor-info">
                  <b>{i.descricao}</b>
                  <span className="muted">Ref. {i.referencia || '—'} · {i.codigoBarras}</span>
                  <span>{i.quantidade} × {reais(i.preco)}{i.desconto ? ` − ${reais(i.desconto)}` : ''}{i.devolvida ? <span className="muted"> · {i.devolvida} devolvida(s)</span> : null}</span>
                </div>
                <div className="leitor-acoes">
                  <b>{reais(i.total)}</b>
                  {ativa && devolvendo && i.quantidade > i.devolvida && (
                    <label className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>Devolver
                      <input type="number" min={0} max={i.quantidade - i.devolvida} value={dev[i.produtoId] ?? 0} onChange={(e) => setDev({ ...dev, [i.produtoId]: Math.max(0, Math.min(i.quantidade - i.devolvida, Number(e.target.value) || 0)) })} style={{ width: 54, fontSize: 16 }} />
                    </label>
                  )}
                </div>
              </div>
            ))}
          </div>
          <table className="tabela leitor-tabela">
            <thead><tr><th></th><th>Ref.</th><th>Descrição</th><th className="num">Qtd.</th><th className="num">Preço</th><th className="num">Desconto</th><th className="num">Total</th><th className="num">Devolvida</th>{ativa && devolvendo && <th className="num">Devolver</th>}</tr></thead>
            <tbody>
              {v.itens.map((i: any) => (
                <tr key={i.id}>
                  <td><FotoPeca src={i.foto} alt={i.descricao} /></td>
                  <td>{i.referencia}<div className="muted" style={{ fontSize: 12 }}>{i.codigoBarras}</div></td><td>{i.descricao}</td><td className="num">{i.quantidade}</td><td className="num">{reais(i.preco)}</td><td className="num">{i.desconto ? reais(i.desconto) : '—'}</td><td className="num">{reais(i.total)}</td><td className="num">{i.devolvida || '—'}</td>
                  {ativa && devolvendo && <td className="num"><input type="number" min={0} max={i.quantidade - i.devolvida} value={dev[i.produtoId] ?? 0} onChange={(e) => setDev({ ...dev, [i.produtoId]: Math.max(0, Math.min(i.quantidade - i.devolvida, Number(e.target.value) || 0)) })} disabled={i.quantidade === i.devolvida} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
          {ativa && !devolvendo && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && !v.itens.some((i: any) => i.devolvida > 0) && <EditarPecas venda={v} />}
        </div>
        <div className="coluna">
          {pode('fiscal', 'ver') && (
            <div className="cartao coluna" style={{ gap: 8 }}>
              <h3 style={{ margin: 0 }}>Nota fiscal</h3>
              <NotaDaVenda vendaId={id!} revenda={v.tipo === 'revenda'} podeEmitir={ativa} />
            </div>
          )}
          <div className="cartao">
            <div className="resumo-linha"><span>Subtotal</span><span>{reais(v.subtotal)}</span></div>
            {v.desconto > 0 && <div className="resumo-linha"><span>Desconto</span><span className="menos">− {reais(v.desconto)}</span></div>}
            {v.frete > 0 && <div className="resumo-linha"><span>Frete</span><span>{reais(v.frete)}</span></div>}
            {v.acrescimo > 0 && <div className="resumo-linha"><span>Acréscimo</span><span>{reais(v.acrescimo)}</span></div>}
            <div className="resumo-linha total"><span>Total</span><span>{reais(v.total)}</span></div>
            {v.pagamentos.map((p: any) => <PagamentoDaVenda key={p.id} p={p} venda={v} />)}
            {v.troco > 0 && <div className="resumo-linha"><span className="muted">Troco</span><span>{reais(v.troco)}</span></div>}
          </div>
          {ativa && <EnviarParaCliente vendaId={id!} />}
          {ativa && !devolvendo && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && v.itens.some((i: any) => i.quantidade > i.devolvida) && <button className="botao claro" onClick={() => setDevolvendo(true)}>Devolver ou trocar peças</button>}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && <TrocarData vendaId={id!} dataAtual={v.criadoEm} />}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && !v.itens.some((i: any) => i.devolvida > 0) && <TrocarLocal vendaId={id!} localAtual={v.localId} nomeAtual={v.local} />}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'editar') && Object.values(dev).some((x) => x > 0) && (
            <div className="cartao coluna">
              <h3>Devolução ou troca</h3>
              <Campo rotulo="Como devolver o valor"><select value={destino} onChange={(e) => setDestino(e.target.value as 'credito')}><option value="credito">Crédito para a cliente usar depois</option><option value="dinheiro">Dinheiro, pelo caixa aberto</option></select></Campo>
              <button className="botao" onClick={() => devolver.mutate()} disabled={devolver.isPending}>Registrar devolução</button>
            </div>
          )}
          {ativa && pode(v.tipo === 'balcao' ? 'lojas' : 'vendas', 'excluir') && <button className="botao perigo" onClick={() => { const m = window.prompt('Motivo do cancelamento:'); if (m && m.trim().length >= 3) cancelar.mutate(m.trim()); }}>Cancelar venda</button>}
        </div>
      </div>
    </>
  );
}

/** Manda para a cliente, por WhatsApp e/ou e-mail, o resumo da compra e o link da nota fiscal (quando já emitida). */
function EnviarParaCliente({ vendaId }: { vendaId: string }) {
  const previa = useQuery({ queryKey: ['venda-envio', vendaId], queryFn: () => api<{ texto: string; email: string | null; telefone: string | null; temNota: boolean }>(`/vendas/${vendaId}/envio`) });
  const [tel, setTel] = useState<string | null>(null);
  const [mail, setMail] = useState<string | null>(null);
  const [ver, setVer] = useState(false);
  const enviar = useMutation({ mutationFn: (c: { telefone?: string; email?: string }) => api<{ email?: string; whatsapp?: string }>(`/vendas/${vendaId}/enviar`, { corpo: c }) });
  const p = previa.data;
  const telefone = tel ?? p?.telefone ?? '';
  const email = mail ?? p?.email ?? '';
  return (
    <div className="cartao coluna">
      <h3 style={{ margin: 0 }}>Enviar para a cliente</h3>
      <p className="muted" style={{ margin: 0 }}>Vai o resumo da compra{p?.temNota ? ' e o link da nota fiscal' : '. Emita a nota antes, se quiser mandar o link dela junto'}.</p>
      {previa.error && <Erro erro={previa.error} />}
      <Campo rotulo="WhatsApp">
        <div className="flex" style={{ gap: 8 }}>
          <input inputMode="tel" placeholder="(27) 99999-9999" value={telefone} onChange={(e) => setTel(e.target.value)} style={{ flex: 1, minWidth: 0, fontSize: 16 }} />
          <button className="botao" disabled={!telefone.trim() || enviar.isPending} onClick={() => enviar.mutate({ telefone })}>Enviar</button>
        </div>
      </Campo>
      <Campo rotulo="E-mail">
        <div className="flex" style={{ gap: 8 }}>
          <input type="email" inputMode="email" placeholder="cliente@email.com" value={email} onChange={(e) => setMail(e.target.value)} style={{ flex: 1, minWidth: 0, fontSize: 16 }} />
          <button className="botao claro" disabled={!email.trim() || enviar.isPending} onClick={() => enviar.mutate({ email })}>Enviar</button>
        </div>
      </Campo>
      {enviar.error && <Erro erro={enviar.error} />}
      {enviar.data && (
        <div className={`aviso ${Object.values(enviar.data).every((x) => x === 'enviado') ? 'ok' : 'alerta'}`}>
          {enviar.data.whatsapp && <div>WhatsApp: {enviar.data.whatsapp}</div>}
          {enviar.data.email && <div>E-mail: {enviar.data.email}</div>}
        </div>
      )}
      {p && <button className="botao claro pequeno" style={{ alignSelf: 'flex-start' }} onClick={() => setVer(!ver)}>{ver ? 'Esconder a mensagem' : 'Ver a mensagem'}</button>}
      {ver && p && <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, background: 'var(--creme-2)', padding: 10, borderRadius: 8, margin: 0 }}>{p.texto}</pre>}
    </div>
  );
}

/** Venda lançada no estoque errado: passa para o local certo (as peças voltam ao antigo e saem do novo). */
/** Corrige a data de uma venda já lançada (a venda passa a contar no dia certo; recebimentos acompanham). */
function TrocarData({ vendaId, dataAtual }: { vendaId: string; dataAtual: string }) {
  const qc = useQueryClient();
  const atual = new Date(new Date(dataAtual).getTime() - 3 * 3600_000).toISOString().slice(0, 10);
  const hojeBR = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const [aberto, setAberto] = useState(false);
  const [data, setData] = useState(atual);
  const [motivo, setMotivo] = useState('Lançada em outro dia');
  const trocar = useMutation({
    mutationFn: () => api(`/vendas/${vendaId}/data`, { metodo: 'PATCH', corpo: { data, motivo } }),
    onSuccess: () => { setAberto(false); qc.invalidateQueries({ queryKey: ['venda', vendaId] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  if (!aberto) return <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setAberto(true)}>Data errada? Corrigir a data da venda</button>;
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <h3 style={{ margin: 0 }}>Corrigir a data da venda</h3>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>A venda passa a contar no dia escolhido nos relatórios e no resultado do evento. Pix e dinheiro ficam recebidos nesse dia; cartão e boleto têm o prazo contado a partir dele. O caixa não muda.</p>
      <Campo rotulo="Data certa"><input type="date" value={data} max={hojeBR} onChange={(e) => setData(e.target.value)} style={{ fontSize: 16 }} /></Campo>
      <Campo rotulo="Motivo"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} style={{ fontSize: 16 }} /></Campo>
      {trocar.error && <Erro erro={trocar.error} />}
      <div className="flex"><button className="botao" disabled={!data || data === atual || motivo.trim().length < 3 || trocar.isPending} onClick={() => trocar.mutate()}>{trocar.isPending ? 'Corrigindo…' : 'Corrigir a data'}</button><button className="botao claro" onClick={() => setAberto(false)}>Cancelar</button></div>
    </div>
  );
}

function TrocarLocal({ vendaId, localAtual, nomeAtual }: { vendaId: string; localAtual: string; nomeAtual: string }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [localId, setLocalId] = useState('');
  const [motivo, setMotivo] = useState('Lançada no estoque errado');
  const locais = useQuery({ queryKey: ['locais', 'venda'], queryFn: () => api<any[]>('/vendas/locais'), enabled: aberto });
  const trocar = useMutation({
    mutationFn: (semEstoque?: boolean) => api<{ local: string }>(`/vendas/${vendaId}/trocar-local`, { corpo: { localId, motivo, semEstoque: semEstoque === true || undefined } }),
    onSuccess: () => { setAberto(false); setLocalId(''); qc.invalidateQueries({ queryKey: ['venda', vendaId] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  if (!aberto) return <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setAberto(true)}>Saiu do estoque errado? Trocar o local</button>;
  const opcoes = (locais.data ?? []).filter((l) => l.id !== localAtual);
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <h3 style={{ margin: 0 }}>Trocar o local da venda</h3>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Hoje sai de <b>{nomeAtual}</b>. As peças voltam para lá e saem do local escolhido; caixa, financeiro e a empresa da nota passam junto. Se já tem nota emitida, cancele a nota antes.</p>
      <Campo rotulo="Passar para">
        <select value={localId} onChange={(e) => setLocalId(e.target.value)} style={{ fontSize: 16 }}>
          <option value="">Escolha</option>
          <option value="" disabled>{nomeAtual} (a venda já está aqui)</option>
          {opcoes.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
        </select>
      </Campo>
      <Campo rotulo="Motivo"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} style={{ fontSize: 16 }} /></Campo>
      {trocar.error && <Erro erro={trocar.error} />}
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="botao" disabled={!localId || motivo.trim().length < 5 || trocar.isPending} onClick={() => trocar.mutate(false)}>{trocar.isPending ? 'Trocando…' : 'Trocar o local'}</button>
        {/não tem estoque/.test((trocar.error as Error | null)?.message ?? '') && <button className="botao perigo" disabled={trocar.isPending} onClick={() => trocar.mutate(true)}>Trocar mesmo sem estoque (fica negativo)</button>}
        <button className="botao claro" disabled={trocar.isPending} onClick={() => setAberto(false)}>Voltar</button>
      </div>
    </div>
  );
}

const BANDEIRAS_CARTAO = ['Visa', 'Mastercard', 'Elo', 'Hipercard', 'American Express', 'Outra'];

/** Linha de pagamento da venda, com a correção de maquininha, bandeira e conta (para a conciliação bater). */
function PagamentoDaVenda({ p, venda }: { p: any; venda: any }) {
  const qc = useQueryClient();
  const [editando, setEditando] = useState(false);
  const cartao = p.forma === 'debito' || p.forma === 'credito';
  const corrigivel = (cartao || p.forma === 'pix') && venda.status !== 'cancelada' && pode(venda.tipo === 'revenda' ? 'revenda' : 'vendas', 'editar');
  const regras = useQuery({ queryKey: ['regras-venda'], queryFn: () => api<{ maquininhas: string[] }>('/configuracoes/regras-venda'), enabled: editando });
  const contas = useQuery({ queryKey: ['vendas', 'contas-pix', venda.localId], queryFn: () => api<{ id: string; nome: string }[]>(`/vendas/contas-pix?localId=${venda.localId}`), enabled: editando && p.forma === 'pix' && !!venda.localId });
  const [maq, setMaq] = useState<string>(p.maquininha ?? '');
  const [band, setBand] = useState<string>(p.bandeira ?? '');
  const [conta, setConta] = useState<string>(p.contaId ?? '');
  const salvar = useMutation({
    mutationFn: () => api(`/vendas/${venda.id}/pagamentos/${p.id}`, { metodo: 'PATCH', corpo: { maquininha: maq || null, ...(cartao ? { bandeira: band || null } : {}), ...(p.forma === 'pix' ? { contaId: conta || null } : {}) } }),
    onSuccess: () => { setEditando(false); qc.invalidateQueries({ queryKey: ['venda', venda.id] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  const maquininhas = [...new Set([...(regras.data?.maquininhas ?? []), ...(p.maquininha ? [p.maquininha] : [])])];
  return (
    <div className="coluna" style={{ gap: 4 }}>
      <div className="resumo-linha">
        <span className="muted">{nomeForma(p.forma)}{p.parcelas > 1 ? ` ${p.parcelas}x` : ''}{p.maquininha ? ` · ${p.maquininha}` : ''}{p.bandeira ? ` · ${p.bandeira}` : ''}{corrigivel && !editando && <> · <button className="link" style={{ fontSize: 12 }} onClick={() => setEditando(true)}>corrigir</button></>}</span>
        <span>{reais(p.valor)}</span>
      </div>
      {editando && (
        <div className="coluna" style={{ gap: 6, padding: 8, border: '1px solid var(--linha)', borderRadius: 8 }}>
          <select value={maq} onChange={(e) => setMaq(e.target.value)}><option value="">{p.forma === 'pix' ? 'Pix direto na conta' : 'Maquininha'}</option>{maquininhas.map((m) => <option key={m} value={m}>{p.forma === 'pix' ? `QR Code ${m}` : m}</option>)}</select>
          {cartao && <select value={band} onChange={(e) => setBand(e.target.value)}><option value="">Bandeira</option>{BANDEIRAS_CARTAO.map((b) => <option key={b}>{b}</option>)}</select>}
          {p.forma === 'pix' && !maq && <select value={conta} onChange={(e) => setConta(e.target.value)}><option value="">Conta do Pix (padrão)</option>{contas.data?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>}
          {salvar.error && <Erro erro={salvar.error} />}
          <div className="flex" style={{ gap: 6 }}><button className="botao pequeno" disabled={salvar.isPending} onClick={() => salvar.mutate()}>Salvar</button><button className="botao claro pequeno" onClick={() => setEditando(false)}>Cancelar</button></div>
        </div>
      )}
    </div>
  );
}

interface LinhaEd { codigoBarras: string; descricao: string; referencia: string | null; preco: number; quantidade: number; desconto: number; nova?: boolean; saldo?: number }

/** Edita as peças de uma venda já lançada (sem nota emitida): muda quantidade, tira e inclui peças. */
function EditarPecas({ venda }: { venda: any }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const inicial = (): LinhaEd[] => venda.itens.map((i: any) => ({ codigoBarras: i.codigoBarras, descricao: i.descricao, referencia: i.referencia, preco: i.preco, quantidade: i.quantidade, desconto: i.desconto ?? 0 }));
  const [linhas, setLinhas] = useState<LinhaEd[]>(inicial);
  const [codigo, setCodigo] = useState('');
  const [erroCod, setErroCod] = useState('');
  const [pagamentoId, setPagamentoId] = useState('');
  const [motivo, setMotivo] = useState('');
  const descontoGeral = Math.max(0, venda.desconto - venda.itens.reduce((t: number, i: any) => t + (i.desconto ?? 0), 0));
  const subtotal = linhas.reduce((t, l) => t + l.preco * l.quantidade, 0);
  const total = subtotal - linhas.reduce((t, l) => t + (l.quantidade ? l.desconto : 0), 0) - descontoGeral + (venda.frete ?? 0) + (venda.acrescimo ?? 0);
  const diferenca = total - venda.total;
  const precisaPagamento = diferenca !== 0 && venda.pagamentos.length > 1;
  const incluir = async () => {
    const c = codigo.trim();
    if (!c) return;
    setErroCod('');
    const ja = linhas.find((l) => l.codigoBarras === c);
    if (ja) { setLinhas(linhas.map((l) => (l === ja ? { ...l, quantidade: l.quantidade + 1 } : l))); setCodigo(''); return; }
    try {
      const p = await api<any>(`/produtos/codigo/${encodeURIComponent(c)}?localId=${venda.localId}`);
      const preco = venda.tipo === 'revenda' ? p.precoAtacado ?? p.preco : p.preco;
      setLinhas([...linhas, { codigoBarras: p.codigoBarras, descricao: p.descricao, referencia: p.referencia, preco, quantidade: 1, desconto: 0, nova: true, saldo: p.saldo }]);
      setCodigo('');
    } catch (e: any) { setErroCod(e?.message ?? 'Peça não encontrada.'); }
  };
  const salvar = useMutation({
    mutationFn: () => api<{ total: number; diferenca: number }>(`/vendas/${venda.id}/itens`, { metodo: 'PATCH', corpo: { itens: linhas.filter((l) => l.quantidade > 0).map((l) => ({ codigoBarras: l.codigoBarras, quantidade: l.quantidade, desconto: l.desconto })), pagamentoId: pagamentoId || null, motivo: motivo.trim() } }),
    onSuccess: () => { setAberto(false); qc.invalidateQueries({ queryKey: ['venda', venda.id] }); qc.invalidateQueries({ queryKey: ['vendas'] }); },
  });
  if (!aberto) return (
    <div style={{ marginTop: 8 }}>
      {salvar.isSuccess && <div className="aviso ok" style={{ marginBottom: 8 }}>Peças da venda atualizadas.</div>}
      <button className="botao claro" onClick={() => { setLinhas(inicial()); setMotivo(''); setPagamentoId(''); salvar.reset(); setAberto(true); }}>Editar ou incluir peças</button>
    </div>
  );
  return (
    <div className="cartao coluna" style={{ marginTop: 10, gap: 10 }}>
      <b>Editar peças da venda</b>
      <span className="muted" style={{ fontSize: 13 }}>Mude a quantidade (0 tira a peça) ou bipe uma peça para incluir. O estoque acompanha a diferença. Só dá para editar enquanto a venda não tem nota fiscal.</span>
      <div style={{ overflowX: 'auto' }}>
        <table className="tabela">
          <thead><tr><th>Ref.</th><th>Descrição</th><th className="num">Preço</th><th className="num">Qtd.</th><th className="num">Total</th><th /></tr></thead>
          <tbody>
            {linhas.map((l, k) => (
              <tr key={l.codigoBarras} style={l.quantidade === 0 ? { opacity: 0.45, textDecoration: 'line-through' } : undefined}>
                <td>{l.referencia || '—'}<div className="muted" style={{ fontSize: 12 }}>{l.codigoBarras}</div></td>
                <td>{l.descricao}{l.nova && <span className="etiqueta alerta" style={{ marginLeft: 6 }}>nova</span>}{l.nova && l.saldo != null && l.saldo <= 0 && <div className="menos" style={{ fontSize: 12 }}>Sem estoque neste local</div>}</td>
                <td className="num">{reais(l.preco)}</td>
                <td className="num"><input type="number" min={0} value={l.quantidade} onChange={(e) => setLinhas(linhas.map((x, i) => (i === k ? { ...x, quantidade: Math.max(0, Number(e.target.value) || 0) } : x)))} style={{ width: 64 }} /></td>
                <td className="num">{reais(l.preco * l.quantidade - (l.quantidade ? l.desconto : 0))}</td>
                <td>{l.quantidade > 0 ? <button className="botao claro pequeno" onClick={() => setLinhas(linhas.map((x, i) => (i === k ? { ...x, quantidade: 0 } : x)))}>Tirar</button> : <button className="botao claro pequeno" onClick={() => setLinhas(linhas.map((x, i) => (i === k ? { ...x, quantidade: 1 } : x)))}>Voltar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form className="flex" style={{ gap: 6, flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); void incluir(); }}>
        <input value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="Bipe ou digite o código da peça para incluir" style={{ flex: '1 1 240px' }} />
        <button className="botao claro" type="submit">Incluir</button>
      </form>
      {erroCod && <div className="menos" style={{ fontSize: 13 }}>{erroCod}</div>}
      <div className="resumo-linha"><span>Total antes</span><span>{reais(venda.total)}</span></div>
      <div className="resumo-linha"><b>Total novo</b><b>{reais(total)}</b></div>
      {diferenca !== 0 && <div className={`aviso ${diferenca > 0 ? 'alerta' : 'info'}`} style={{ margin: 0 }}>{diferenca > 0 ? `A cliente paga mais ${reais(diferenca)}.` : `A cliente paga ${reais(-diferenca)} a menos.`} A diferença entra no pagamento {venda.pagamentos.length > 1 ? 'escolhido abaixo' : `(${nomeForma(venda.pagamentos[0]?.forma)})`} e na parcela dele no financeiro.</div>}
      {precisaPagamento && (
        <select value={pagamentoId} onChange={(e) => setPagamentoId(e.target.value)}>
          <option value="">Em qual pagamento entra a diferença?</option>
          {venda.pagamentos.filter((p: any) => p.forma !== 'credito_loja').map((p: any) => <option key={p.id} value={p.id}>{nomeForma(p.forma)} · {reais(p.valor)}</option>)}
        </select>
      )}
      <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (ex.: faltou lançar um brinco)" />
      {salvar.error && <Erro erro={salvar.error} />}
      <div className="flex" style={{ gap: 6 }}>
        <button className="botao" disabled={salvar.isPending || motivo.trim().length < 3 || (precisaPagamento && !pagamentoId) || !linhas.some((l) => l.quantidade > 0)} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Salvar peças'}</button>
        <button className="botao claro" onClick={() => setAberto(false)}>Cancelar</button>
      </div>
    </div>
  );
}
