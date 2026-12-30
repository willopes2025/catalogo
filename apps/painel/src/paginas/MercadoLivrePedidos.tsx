import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { abrirArquivo, api, pode } from '../api';
import { reais } from '../formato';
import { Carregando, Erro } from '../componentes/ui';

interface Pedido {
  id: string; chave: string; status: string; comprador: string | null; itens: { titulo: string; quantidade: number; preco: number }[]; total: number; tarifa: number;
  envioId: string | null; envioStatus: string | null; envioSubstatus: string | null; vendaId: string | null; vendaNumero: number | null; vendaStatus: string | null; erro: string | null;
  notaEnviadaEm: string | null; notaErro: string | null; compradoEm: string; nota: { id: string; numero: string | null; status: string; mensagem: string | null } | null;
}
const STATUS: Record<string, [string, string]> = { pago: ['pago', 'ok'], aguardando: ['aguardando pagamento', 'alerta'], cancelado: ['cancelado', 'erro'] };
const ENVIO: Record<string, string> = { pending: 'preparando', handling: 'preparando', ready_to_ship: 'pronto para enviar', shipped: 'a caminho', delivered: 'entregue', not_delivered: 'não entregue', cancelled: 'envio cancelado' };

export function PedidosMercadoLivre({ conectado }: { conectado: boolean }) {
  const qc = useQueryClient();
  const [situacao, setSituacao] = useState('');
  const [pagina, setPagina] = useState(1);
  const q = useQuery({ queryKey: ['ml-pedidos', situacao, pagina], queryFn: () => api<{ itens: Pedido[]; temMais: boolean }>(`/marketplace/ml/pedidos?situacao=${situacao}&pagina=${pagina}`), refetchInterval: 60_000 });
  const atualizar = () => qc.invalidateQueries({ queryKey: ['ml-pedidos'] });
  const buscar = useMutation({ mutationFn: () => api<{ conferidos: number }>('/marketplace/ml/pedidos/buscar', { corpo: {} }), onSuccess: atualizar });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  return (
    <div className="coluna">
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={situacao} onChange={(e) => { setSituacao(e.target.value); setPagina(1); }} aria-label="Filtrar pedidos"><option value="">Todos</option><option value="enviar">Para enviar</option><option value="atencao">Precisam de atenção</option></select>
        {pode('vendas', 'editar') && <button className="botao claro pequeno" disabled={!conectado || buscar.isPending} onClick={() => buscar.mutate()}>{buscar.isPending ? 'Buscando…' : 'Buscar pedidos agora'}</button>}
        <span className="muted" style={{ fontSize: 13 }}>Entram sozinhos quando a compra acontece.</span>
        {buscar.error && <Erro erro={buscar.error} />}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tabela">
          <thead><tr><th>Pedido</th><th>Peças</th><th className="num">Total</th><th className="num">Tarifa ML</th><th>Venda</th><th>Nota</th><th>Envio</th></tr></thead>
          <tbody>{q.data!.itens.map((p) => <Linha key={p.id} p={p} atualizar={atualizar} conectado={conectado} />)}{!q.data!.itens.length && <tr><td colSpan={7} className="vazio">Nenhum pedido aqui.</td></tr>}</tbody>
        </table>
      </div>
      {(pagina > 1 || q.data!.temMais) && <div className="flex" style={{ gap: 8 }}><button className="botao claro pequeno" disabled={pagina === 1} onClick={() => setPagina(pagina - 1)}>Anterior</button><button className="botao claro pequeno" disabled={!q.data!.temMais} onClick={() => setPagina(pagina + 1)}>Próxima</button></div>}
    </div>
  );
}

function Linha({ p, atualizar, conectado }: { p: Pedido; atualizar: () => void; conectado: boolean }) {
  const m = useMutation({ mutationFn: (rota: string) => api(`/marketplace/ml/pedidos/${p.id}/${rota}`, { corpo: {} }), onSettled: atualizar });
  const et = useMutation({ mutationFn: () => abrirArquivo(`/marketplace/ml/pedidos/${p.id}/etiqueta`) });
  const [nome, classe] = STATUS[p.status] ?? [p.status, ''];
  const fiscal = pode('fiscal', 'editar') && conectado;
  const notaOk = p.nota && ['processando', 'autorizada'].includes(p.nota.status);
  const erro = m.error ?? et.error;
  return (
    <>
      <tr>
        <td><b>{p.chave}</b> <span className={`etiqueta ${classe}`}>{nome}</span><div className="muted" style={{ fontSize: 12 }}>{new Date(p.compradoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}{p.comprador ? ` · ${p.comprador}` : ''}</div></td>
        <td>{p.itens.map((i, n) => <div key={n} style={{ fontSize: 13 }}>{i.quantidade}× {i.titulo}</div>)}</td>
        <td className="num">{reais(p.total)}</td>
        <td className="num">{reais(p.tarifa)}</td>
        <td>{p.vendaId ? <Link to={`/vendas/${p.vendaId}`}>nº {p.vendaNumero}</Link> : p.status === 'pago' && pode('vendas', 'editar') ? <button className="botao claro pequeno" disabled={m.isPending} onClick={() => m.mutate('venda')}>Lançar venda</button> : '—'}{p.vendaStatus && p.vendaStatus !== 'concluida' && <div className="muted" style={{ fontSize: 12 }}>cancelada</div>}</td>
        <td>
          {p.nota ? <span className={`etiqueta ${p.nota.status === 'autorizada' ? 'ok' : p.nota.status === 'erro' ? 'erro' : 'alerta'}`} title={p.nota.mensagem ?? ''}>{p.nota.numero ? `NF-e ${p.nota.numero} · ` : ''}{p.nota.status}</span> : null}
          {!notaOk && p.vendaId && p.vendaStatus === 'concluida' && p.status === 'pago' && fiscal && <button className="botao claro pequeno" disabled={m.isPending} onClick={() => window.confirm(`Emitir a NF-e da venda nº ${p.vendaNumero} (${reais(p.total)}) com os dados da compradora no Mercado Livre?`) && m.mutate('nota')}>Emitir NF-e</button>}
          {notaOk && p.envioId && (p.notaEnviadaEm ? <div className="muted" style={{ fontSize: 12 }}>enviada ao ML</div> : fiscal && <button className="botao claro pequeno" disabled={m.isPending} onClick={() => m.mutate('enviar-nota')}>Mandar ao ML</button>)}
        </td>
        <td>{p.envioStatus ? ENVIO[p.envioStatus] ?? p.envioStatus : '—'}{p.envioStatus === 'ready_to_ship' && p.envioSubstatus !== 'invoice_pending' && conectado && <div><button className="botao pequeno" disabled={et.isPending} onClick={() => et.mutate()}>Etiqueta</button></div>}{p.envioSubstatus === 'invoice_pending' && !p.notaEnviadaEm && <div className="muted" style={{ fontSize: 12 }}>esperando a nota</div>}</td>
      </tr>
      {(p.erro || p.notaErro || erro) && <tr><td colSpan={7}>{p.erro && <div className="aviso alerta">{p.erro}</div>}{p.notaErro && <div className="aviso alerta">Nota não enviada ao Mercado Livre: {p.notaErro}</div>}{erro && <Erro erro={erro} />}</td></tr>}
    </>
  );
}
