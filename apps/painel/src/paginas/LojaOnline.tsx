import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, pode } from '../api';
import { dataHora, paraCentavos, reais } from '../formato';
import { Abas, Campo, Carregando, Erro, Topo } from '../componentes/ui';
import { FORMAS } from '../componentes/PontoDeVenda';

interface PedidoLoja { id: string; numero: number; clienteNome: string; clienteTelefone: string; clienteEmail: string | null; clienteCidade: string | null; entrega: string; endereco: string | null; observacao: string | null; itens: { produtoId: string; referencia: string; descricao: string; preco: number; quantidade: number }[]; total: number; status: string; reservaAte: string; reservaVencida: boolean; vendaId: string | null; leadId: string | null; motivoCancelamento: string | null; criadoEm: string }
const STATUS: Record<string, [string, string]> = { novo: ['Novo', 'alerta'], confirmado: ['Confirmado', 'ok'], faturado: ['Faturado', 'neutra'], cancelado: ['Cancelado', 'erro'] };
const ENTREGA: Record<string, string> = { retirar: 'Retira na Aritana', entregar: 'Receber em casa', combinar: 'Combinar' };

/** Vendas › Loja online: pedidos que chegam pelo site e a configuração do site. */
export function LojaOnline() {
  const [aba, setAba] = useState<'abertos' | 'faturado' | 'cancelado' | 'config'>('abertos');
  const cfg = useQuery({ queryKey: ['config', 'loja'], queryFn: () => api<CfgLoja>('/configuracoes/chave/loja') });
  const site = cfg.data?.dominio ? `https://${cfg.data.dominio}` : `${window.location.origin}/loja`;
  return (
    <>
      <Topo eb="Vendas" titulo="Loja online (site)" sub={<>As peças liberadas no <Link to="/catalogo-gestao">Catálogo</Link> com estoque na matriz aparecem no site. <a href={site} target="_blank" rel="noreferrer">Abrir o site</a></>} />
      <Abas ativa={aba} mudar={setAba} abas={[['abertos', 'Em aberto'], ['faturado', 'Faturados'], ['cancelado', 'Cancelados'], ...(pode('configuracoes', 'editar') ? [['config', 'Configurar o site'] as ['config', string]] : [])]} />
      {aba === 'config' ? <Config /> : <Pedidos status={aba} />}
    </>
  );
}

function Pedidos({ status }: { status: string }) {
  const q = useQuery({ queryKey: ['loja-pedidos', status], queryFn: () => api<PedidoLoja[]>(`/loja/pedidos?status=${status}`), refetchInterval: 30_000 });
  const [aberto, setAberto] = useState<string | null>(null);
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  if (!q.data!.length) return <div className="cartao vazio">Nenhum pedido {status === 'abertos' ? 'em aberto' : status === 'faturado' ? 'faturado' : 'cancelado'}.</div>;
  return (
    <div className="coluna" style={{ gap: 8 }}>
      {q.data!.map((p) => (
        <div key={p.id} className="cartao">
          <div className="flex entre clicavel" style={{ gap: 10, flexWrap: 'wrap' }} onClick={() => setAberto(aberto === p.id ? null : p.id)}>
            <span><b>Nº {p.numero}</b> · {p.clienteNome}{p.clienteCidade ? ` · ${p.clienteCidade}` : ''} · <span className="muted">{dataHora(p.criadoEm)}</span></span>
            <span className="flex" style={{ gap: 8 }}>
              {p.reservaVencida && <span className="etiqueta alerta" title="As peças já não estão mais seguradas">Reserva vencida</span>}
              <span className={`etiqueta ${STATUS[p.status]?.[1] ?? 'neutra'}`}>{STATUS[p.status]?.[0] ?? p.status}</span>
              <b>{reais(p.total)}</b>
            </span>
          </div>
          {aberto === p.id && <Detalhe p={p} />}
        </div>
      ))}
    </div>
  );
}

function Detalhe({ p }: { p: PedidoLoja }) {
  const qc = useQueryClient();
  const [pag, setPag] = useState({ forma: 'pix', valor: (p.total / 100).toFixed(2).replace('.', ','), parcelas: 1 });
  const [faturando, setFaturando] = useState(false);
  const acao = useMutation({
    mutationFn: ({ rota, corpo }: { rota: string; corpo?: unknown }) => api<any>(`/loja/pedidos/${p.id}/${rota}`, { corpo: corpo ?? {} }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['loja-pedidos'] }); setFaturando(false); },
  });
  const abertoP = p.status === 'novo' || p.status === 'confirmado';
  const whats = `https://wa.me/${p.clienteTelefone.replace(/\D/g, '').replace(/^(?!55)/, '55')}`;
  return (
    <div className="coluna" style={{ gap: 8, paddingTop: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
        <div>
          {p.itens.map((i) => <div key={i.produtoId} className="flex entre" style={{ gap: 12, padding: '4px 0', borderBottom: '1px dashed var(--linha)' }}><span>{i.quantidade}× {i.descricao} <span className="muted">ref. {i.referencia}</span></span><span style={{ whiteSpace: 'nowrap' }}>{reais(i.preco * i.quantidade)}</span></div>)}
          <div className="flex entre" style={{ gap: 12, padding: '6px 0' }}><b>Total</b><b>{reais(p.total)}</b></div>
        </div>
        <div>
          <div className="par"><span>WhatsApp</span><span><a href={whats} target="_blank" rel="noreferrer">{p.clienteTelefone}</a></span></div>
          {p.clienteEmail && <div className="par"><span>E-mail</span><span>{p.clienteEmail}</span></div>}
          <div className="par"><span>Entrega</span><span>{ENTREGA[p.entrega] ?? p.entrega}{p.endereco ? ` · ${p.endereco}` : ''}</span></div>
          {p.observacao && <div className="par"><span>Observação</span><span>{p.observacao}</span></div>}
          {p.status === 'novo' && <div className="par"><span>Reserva até</span><span>{dataHora(p.reservaAte)}</span></div>}
          {p.leadId && <div className="par"><span>CRM</span><span><Link to={`/crm/lead/${p.leadId}`}>Abrir card</Link></span></div>}
          {p.vendaId && <div className="par"><span>Venda</span><span><Link to={`/vendas/${p.vendaId}`}>Abrir venda</Link></span></div>}
          {p.motivoCancelamento && <div className="par"><span>Motivo</span><span>{p.motivoCancelamento}</span></div>}
        </div>
      </div>
      {abertoP && pode('vendas', 'editar') && (
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          {p.status === 'novo' && <button className="botao claro pequeno" disabled={acao.isPending} onClick={() => acao.mutate({ rota: 'confirmar' })}>Confirmar (segura as peças até faturar)</button>}
          {pode('vendas', 'criar') && !faturando && <button className="botao pequeno" onClick={() => setFaturando(true)}>Faturar</button>}
          <button className="botao claro pequeno perigo" disabled={acao.isPending} onClick={() => { const m = window.prompt('Cancelar o pedido? Motivo (opcional):'); if (m !== null) acao.mutate({ rota: 'cancelar', corpo: { motivo: m || null } }); }}>Cancelar</button>
        </div>
      )}
      {faturando && (
        <div className="cartao form">
          <Campo rotulo="Como a cliente pagou"><select value={pag.forma} onChange={(e) => setPag({ ...pag, forma: e.target.value })}>{FORMAS.filter(([f]) => f !== 'credito_loja').map(([f, n]) => <option key={f} value={f}>{n}</option>)}</select></Campo>
          <Campo rotulo="Valor (R$)"><input inputMode="decimal" value={pag.valor} onChange={(e) => setPag({ ...pag, valor: e.target.value })} /></Campo>
          {pag.forma === 'credito' && <Campo rotulo="Parcelas"><input inputMode="numeric" value={pag.parcelas} onChange={(e) => setPag({ ...pag, parcelas: Math.min(12, Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1)) })} /></Campo>}
          <div className="l4 flex" style={{ gap: 8 }}>
            <button className="botao" disabled={acao.isPending} onClick={() => acao.mutate({ rota: 'faturar', corpo: { pagamentos: [{ forma: pag.forma, valor: paraCentavos(pag.valor), ...(pag.forma === 'credito' ? { parcelas: pag.parcelas } : {}) }] } })}>Faturar (sai do estoque)</button>
            <button className="botao claro" onClick={() => setFaturando(false)}>Voltar</button>
          </div>
        </div>
      )}
      {acao.error && <Erro erro={acao.error} />}
      {acao.data?.venda && <div className="aviso ok">Faturado: venda nº {acao.data.venda.numero}.</div>}
    </div>
  );
}

interface CfgLoja { ativo: boolean; dominio: string; whatsapp: string; telefone: string; reservaHoras: number; diasNovo: number; textoCarrinho: string; perguntasFrequentes: string; mensagemPedido: string }

function Config() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['config', 'loja'], queryFn: () => api<CfgLoja>('/configuracoes/chave/loja') });
  const [v, setV] = useState<CfgLoja | null>(null);
  useEffect(() => { if (q.data) setV(q.data); }, [q.data]);
  const salvar = useMutation({ mutationFn: () => api('/configuracoes/chave/loja', { metodo: 'PUT', corpo: v }), onSuccess: () => qc.invalidateQueries({ queryKey: ['config', 'loja'] }) });
  if (!v) return <Carregando />;
  const set = (k: keyof CfgLoja) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <div className="cartao form">
      <label className="check l4"><input type="checkbox" checked={v.ativo} onChange={(e) => setV({ ...v, ativo: e.target.checked })} /> Site recebendo pedidos (desligado, o site mostra as peças, mas não aceita pedido)</label>
      <Campo rotulo="Endereço do site" className="l2" ajuda="O domínio novo, sem https (ex.: www.aritanasemijoias.com.br). Aponte o DNS dele para o servidor e rode a atualização com DOMINIO_LOJA no .env."><input value={v.dominio} onChange={set('dominio')} placeholder="www.seudominio.com.br" /></Campo>
      <Campo rotulo="WhatsApp do site" ajuda="Recebe o resumo do pedido e o botão Fale Conosco."><input value={v.whatsapp} onChange={set('whatsapp')} inputMode="tel" /></Campo>
      <Campo rotulo="Telefone (rodapé)"><input value={v.telefone} onChange={set('telefone')} inputMode="tel" /></Campo>
      <Campo rotulo="Reserva das peças (horas)" ajuda="Depois disso, o pedido não confirmado deixa de segurar o estoque."><input type="number" min={1} max={168} value={v.reservaHoras} onChange={(e) => setV({ ...v, reservaHoras: Math.max(1, Math.min(168, Number(e.target.value) || 24)) })} /></Campo>
      <Campo rotulo='Selo "Novo" por (dias)'><input type="number" min={0} max={365} value={v.diasNovo} onChange={(e) => setV({ ...v, diasNovo: Math.max(0, Math.min(365, Number(e.target.value) || 0)) })} /></Campo>
      <Campo rotulo="Texto abaixo do carrinho" className="l4"><textarea rows={2} value={v.textoCarrinho} onChange={set('textoCarrinho')} /></Campo>
      <Campo rotulo="Mensagem automática para a cliente ({{primeiro_nome}}, {{numero}}, {{total}}, {{horas}}); vazio = não manda" className="l4"><textarea rows={3} value={v.mensagemPedido} onChange={set('mensagemPedido')} /></Campo>
      <Campo rotulo="Perguntas frequentes" className="l4"><textarea rows={8} value={v.perguntasFrequentes} onChange={set('perguntasFrequentes')} placeholder={'Qual a garantia das peças?\nResposta…\n\nComo faço a troca?\nResposta…'} /></Campo>
      {salvar.error && <div className="l4"><Erro erro={salvar.error} /></div>}
      <div className="l4 flex" style={{ gap: 8 }}><button className="botao" disabled={salvar.isPending} onClick={() => salvar.mutate()}>Salvar</button>{salvar.isSuccess && <span className="muted">Salvo.</span>}</div>
    </div>
  );
}
