import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, lerSessao, pode } from '../api';
import { centavosParaTexto, data, dataHora, paraCentavos, reais, telefone } from '../formato';
import { Abas, Campo, Carregando, Erro, Indicador, Topo } from '../componentes/ui';
import type { ColunaExport } from '../componentes/Exportar';
import { BotaoExportar } from '../componentes/BotaoExportar';

const TIPO: Record<string, string> = { garantia: 'Garantia', conserto: 'Conserto', interna: 'Interna', orcamento: 'Orçamento' };

const STATUS: Record<string, [string, string]> = {
  aberta: ['alerta', 'Aberta'],
  na_assistencia: ['marrom', 'Na assistência'],
  concluida: ['ok', 'Concluída'],
  cancelada: ['neutra', 'Cancelada'],
};
const DECISAO: Record<string, string> = { troca: 'Troca', credito: 'Crédito para a representante', conserto: 'Conserto', devolucao_fornecedor: 'Devolvida ao fornecedor', recusada: 'Recusada' };

export function Garantia() {
  const [aba, setAba] = useState<'abertas' | 'todas' | 'nova' | 'servicos'>('abertas');
  const [sp] = useSearchParams();
  const [aberta, setAberta] = useState<string | null>(() => sp.get('os'));
  return (
    <>
      <Topo eb="Garantia e consertos" titulo="Peça com defeito tem dono e prazo" sub="Garantia dentro do prazo, troca, envio para a assistência e conserto pago" />
      <Abas
        ativa={aba}
        mudar={(a) => { setAba(a); setAberta(null); }}
        abas={[['abertas', 'Em andamento'], ['todas', 'Todas'], ...(pode('garantia', 'criar') ? ([['nova', 'Nova ordem']] as [typeof aba, string][]) : []), ['servicos', 'Tabela de consertos']]}
      />
      {aberta ? (
        <DetalheOS id={aberta} voltar={() => setAberta(null)} />
      ) : aba === 'nova' ? (
        <NovaOS criada={(id) => { setAba('abertas'); setAberta(id); }} />
      ) : aba === 'servicos' ? (
        <Servicos />
      ) : (
        <Lista filtro={aba} abrir={setAberta} />
      )}
    </>
  );
}

function Lista({ filtro, abrir }: { filtro: 'abertas' | 'todas'; abrir: (id: string) => void }) {
  const q = useQuery({ queryKey: ['os', filtro], queryFn: () => api<any[]>(`/garantia/ordens${filtro === 'abertas' ? '?status=abertas' : ''}`) });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const l = q.data!;
  const atrasadas = l.filter((o) => o.previsao && o.previsao < new Date().toISOString().slice(0, 10) && ['aberta', 'na_assistencia'].includes(o.status)).length;
  const colunasOs: ColunaExport<any>[] = [
    { titulo: 'Nº', tipo: 'numero', valor: (o: any) => o.numero },
    { titulo: 'Tipo', valor: (o: any) => TIPO[o.tipo] ?? o.tipo },
    { titulo: 'Peça', valor: (o: any) => o.produto },
    { titulo: 'Referência', valor: (o: any) => o.referencia },
    { titulo: 'Peças', tipo: 'numero', valor: (o: any) => o.pecas || (o.produto ? 1 : 0) },
    { titulo: 'Cliente / revendedora', valor: (o: any) => o.cliente ?? o.representante },
    { titulo: 'Maleta', valor: (o: any) => o.maleta },
    { titulo: 'Defeito', valor: (o: any) => o.defeito },
    { titulo: 'Assistência', valor: (o: any) => o.prestador },
    { titulo: 'Valor', tipo: 'centavos', valor: (o: any) => o.valor },
    { titulo: 'Aberta em', tipo: 'data', valor: (o: any) => o.criadoEm },
    { titulo: 'Previsão', tipo: 'data', valor: (o: any) => o.previsao },
    { titulo: 'Situação', valor: (o: any) => STATUS[o.status]?.[1] ?? o.status },
    { titulo: 'Decisão', valor: (o: any) => (o.decisao ? DECISAO[o.decisao] : '') },
  ];
  return (
    <div className="coluna">
      {l.length > 0 && <div className="flex" style={{ justifyContent: 'flex-end' }}><BotaoExportar nome="ordens-de-servico" titulo="Ordens de serviço" colunas={colunasOs} colunasPdf={colunasOs.filter((c) => !['Referência', 'Maleta', 'Decisão'].includes(c.titulo))} obter={() => l} tituloTxt={(o) => `OS nº ${o.numero}`} /></div>}
      {filtro === 'abertas' && (
        <div className="grade g4">
          <Indicador rotulo="Abertas" valor={l.filter((o) => o.status === 'aberta').length} />
          <Indicador rotulo="Na assistência" valor={l.filter((o) => o.status === 'na_assistencia').length} />
          <Indicador rotulo="Com previsão vencida" valor={atrasadas} tipo={atrasadas ? 'atencao' : undefined} />
        </div>
      )}
      {!l.length ? (
        <div className="cartao vazio">Nenhuma ordem {filtro === 'abertas' ? 'em andamento' : 'registrada'}.</div>
      ) : (
        <table className="tabela">
          <thead><tr><th>Nº</th><th>Tipo</th><th>Peça</th><th>De quem</th><th>Defeito</th><th>Garantia até</th><th>Previsão</th><th>Situação</th></tr></thead>
          <tbody>
            {l.map((o) => (
              <tr key={o.id} className="clicavel" onClick={() => abrir(o.id)}>
                <td><b>{o.numero}</b></td>
                <td>{TIPO[o.tipo] ?? o.tipo}</td>
                <td>{o.produto ? <>{o.produto}<div className="muted">ref. {o.referencia}{o.pecas > 1 && <> · <b>{o.pecas} peças</b></>}</div></> : '—'}</td>
                <td>{o.cliente ?? o.representante ?? '—'}{o.maleta && <div className="muted">maleta nº {o.maleta}{o.origem === 'maleta' && ' · garantia na maleta'}</div>}</td>
                <td className="muted">{o.defeito}{o.origem === 'portal' && <> <span className="etiqueta neutra">pelo app</span></>}{o.fotos?.map((f: string, k: number) => <button key={f} className="botao claro pequeno" style={{ marginLeft: 4 }} onClick={(e) => { e.stopPropagation(); void abrirFotoGarantia(f); }}>📷 {k + 1}</button>)}</td>
                <td>{data(o.garantiaAte)}</td>
                <td>{data(o.previsao)}{o.prestador && <div className="muted">{o.prestador}</div>}</td>
                <td><span className={`etiqueta ${STATUS[o.status]?.[0]}`}>{STATUS[o.status]?.[1] ?? o.status}</span>{o.decisao && <div className="muted">{DECISAO[o.decisao]}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface ItemForm { codigo: string; quantidade: number; servicoIds: string[]; descricao?: string; preco?: number }

function NovaOS({ criada }: { criada: (id: string) => void }) {
  const qc = useQueryClient();
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<any[]>('/estoque/locais') });
  const [f, setF] = useState({ localId: '', clienteId: '', tipo: 'garantia', origem: 'venda', vendaNumero: '', maletaNumero: '', dataCompra: '', defeito: '', valor: '', previsao: '', observacao: '' });
  const [itens, setItens] = useState<ItemForm[]>([]);
  const [novo, setNovo] = useState<ItemForm>({ codigo: '', quantidade: 1, servicoIds: [] });
  const [erroItem, setErroItem] = useState<string | null>(null);
  const servicos = useQuery({ queryKey: ['servicos'], queryFn: () => api<any[]>('/garantia/servicos') });
  const ativos = (servicos.data ?? []).filter((x) => x.ativo);
  const valorServ = (ids: string[]) => ids.reduce((a, id) => a + (servicos.data?.find((x) => x.id === id)?.valor ?? 0), 0);
  const cobra = f.tipo === 'conserto' || f.tipo === 'orcamento';
  const soma = itens.reduce((a, i) => a + i.quantidade * valorServ(i.servicoIds), 0);
  const adicionar = async () => {
    const codigo = novo.codigo.trim();
    if (!codigo) return;
    setErroItem(null);
    try {
      const r = await api<any>(`/produtos?busca=${encodeURIComponent(codigo)}&limite=5`).catch(() => null);
      const lista: any[] = r?.itens ?? r ?? [];
      const p = lista.find((x) => x.codigoBarras === codigo || x.referencia === codigo) ?? null;
      if (!p) { setErroItem(`Código ${codigo} não encontrado.`); return; }
      setItens((l) => [...l, { ...novo, codigo, descricao: p.descricao, preco: p.preco }]);
      setNovo({ codigo: '', quantidade: 1, servicoIds: novo.servicoIds });
    } catch (e) { setErroItem((e as Error).message); }
  };
  const m = useMutation({
    mutationFn: () =>
      api<any>('/garantia/ordens', {
        corpo: {
          tipo: f.tipo,
          localId: f.tipo === 'interna' ? f.localId || null : null,
          itens: itens.map((i) => ({ codigo: i.codigo, quantidade: i.quantidade, servicoIds: cobra || f.tipo === 'interna' ? i.servicoIds : [] })),
          clienteId: f.origem === 'outra' && f.clienteId ? f.clienteId : null,
          vendaNumero: f.origem === 'venda' && f.vendaNumero ? Number(f.vendaNumero) : null,
          maletaNumero: f.origem === 'maleta' && f.maletaNumero ? Number(f.maletaNumero) : null,
          dataCompra: f.dataCompra || null,
          defeito: f.defeito,
          valor: cobra ? (f.valor ? paraCentavos(f.valor) : soma) : 0,
          previsao: f.previsao || null,
          observacao: f.observacao || null,
        },
      }),
    onSuccess: (os) => { qc.invalidateQueries({ queryKey: ['os'] }); criada(os.id); },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const marcarServ = (id: string) => setNovo((n) => ({ ...n, servicoIds: n.servicoIds.includes(id) ? n.servicoIds.filter((x) => x !== id) : [...n.servicoIds, id] }));
  return (
    <div className="coluna">
      <div className="cartao form">
        <Campo rotulo="Tipo">
          <select value={f.tipo} onChange={set('tipo')}><option value="garantia">Garantia (defeito no prazo)</option><option value="conserto">Conserto pago</option><option value="orcamento">Orçamento (proposta para a cliente aprovar)</option><option value="interna">Interna (peça da Aritana, sem cliente)</option></select>
        </Campo>
        {f.tipo === 'interna' && (
          <Campo rotulo="Sai de qual estoque" ajuda="As peças saem do estoque de venda e voltam quando o conserto ficar pronto">
            <select value={f.localId} onChange={set('localId')}><option value="">Escolha</option>{locais.data?.filter((l) => l.nome !== 'Avarias e garantia').map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select>
          </Campo>
        )}
        {f.tipo !== 'interna' && <><Campo rotulo="Onde foi comprada">
          <select value={f.origem} onChange={set('origem')}><option value="venda">Na loja ou evento</option><option value="maleta">Com uma representante</option><option value="outra">Não sei / outra</option></select>
        </Campo>
        {f.origem === 'venda' && <Campo rotulo="Nº da venda (recibo)" ajuda="Preenche a cliente e a data sozinho"><input inputMode="numeric" value={f.vendaNumero} onChange={set('vendaNumero')} /></Campo>}
        {f.origem === 'maleta' && <Campo rotulo="Nº da maleta (pedido)"><input inputMode="numeric" value={f.maletaNumero} onChange={set('maletaNumero')} /></Campo>}
        {f.origem === 'outra' && <BuscaCliente valor={f.clienteId} mudar={(id) => setF({ ...f, clienteId: id })} />}
        <Campo rotulo="Data da compra" ajuda={f.origem === 'venda' && f.vendaNumero ? 'Vem da venda; preencha só se for diferente' : undefined}><input type="date" value={f.dataCompra} onChange={set('dataCompra')} /></Campo></>}
        <Campo rotulo="Defeito relatado" className="l2"><input value={f.defeito} onChange={set('defeito')} placeholder="Ex.: banho escurecendo, fecho quebrado" /></Campo>
        <Campo rotulo="Previsão de entrega"><input type="date" value={f.previsao} onChange={set('previsao')} /></Campo>
        <Campo rotulo="Observação"><input value={f.observacao} onChange={set('observacao')} /></Campo>
      </div>

      <div className="cartao">
        <div className="secao">Peças da ordem</div>
        <div className="form" style={{ gridTemplateColumns: '2fr 90px auto' }}>
          <Campo rotulo="Código ou referência"><input value={novo.codigo} onChange={(e) => setNovo({ ...novo, codigo: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void adicionar(); } }} placeholder="Bipe a etiqueta e tecle Enter" /></Campo>
          <Campo rotulo="Qtd."><input type="number" min={1} value={novo.quantidade} onChange={(e) => setNovo({ ...novo, quantidade: Math.max(1, Number(e.target.value) || 1) })} /></Campo>
          <div className="campo"><label>&nbsp;</label><button type="button" className="botao claro" disabled={!novo.codigo.trim()} onClick={() => void adicionar()}>Adicionar peça</button></div>
        </div>
        {f.tipo !== 'garantia' && ativos.length > 0 && (
          <div style={{ marginTop: 6 }}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Serviços da próxima peça (pode marcar mais de um)</div>
            <div className="flex" style={{ flexWrap: 'wrap', gap: 6 }}>
              {ativos.map((x) => <label key={x.id} className="check" style={{ border: '1px solid var(--linha)', borderRadius: 999, padding: '2px 10px' }}><input type="checkbox" checked={novo.servicoIds.includes(x.id)} onChange={() => marcarServ(x.id)} /> {x.descricao}{x.valor > 0 && ` · ${reais(x.valor)}`}</label>)}
            </div>
          </div>
        )}
        {erroItem && <div className="aviso erro" style={{ marginTop: 8 }}>{erroItem}</div>}
        {itens.length > 0 ? (
          <table className="tabela" style={{ marginTop: 10 }}>
            <thead><tr><th>Peça</th><th className="num">Qtd.</th>{f.tipo !== 'garantia' && <th>Serviços</th>}{cobra && <th className="num">Valor</th>}<th></th></tr></thead>
            <tbody>
              {itens.map((i, k) => (
                <tr key={k}>
                  <td>{i.descricao}<div className="muted">{i.codigo}{i.preco != null && ` · etiqueta ${reais(i.preco)}`}</div></td>
                  <td className="num">{i.quantidade}</td>
                  {f.tipo !== 'garantia' && <td>{i.servicoIds.map((id) => servicos.data?.find((x) => x.id === id)?.descricao).join(', ') || '—'}</td>}
                  {cobra && <td className="num">{reais(i.quantidade * valorServ(i.servicoIds))}</td>}
                  <td><button type="button" className="botao claro pequeno" onClick={() => setItens((l) => l.filter((_, x) => x !== k))}>Tirar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div className="muted" style={{ marginTop: 8 }}>Nenhuma peça ainda. {f.tipo === 'interna' ? 'Bipe as peças que vão para o conserto.' : 'Se a etiqueta saiu da peça, pode abrir a ordem sem peça.'}</div>}
        {cobra && (
          <div className="form" style={{ marginTop: 10 }}>
            <Campo rotulo="Valor total (R$)" ajuda={`Soma dos serviços: ${reais(soma)}. Em branco = soma.`}><input inputMode="decimal" value={f.valor} onChange={set('valor')} placeholder={centavosParaTexto(soma)} /></Campo>
          </div>
        )}
      </div>
      {m.error && <Erro erro={m.error} />}
      <div><button className="botao" disabled={f.defeito.length < 3 || (f.tipo === 'interna' && (!f.localId || !itens.length)) || m.isPending} onClick={() => m.mutate()}>{f.tipo === 'orcamento' ? 'Criar orçamento' : 'Abrir ordem'}</button></div>
    </div>
  );
}

function DetalheOS({ id, voltar }: { id: string; voltar: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['os-detalhe', id], queryFn: () => api<any>(`/garantia/ordens/${id}`) });
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<any[]>('/estoque/locais') });
  const assist = useQuery({ queryKey: ['assistencias'], queryFn: () => api<any>('/pessoas?tipo=assistencia').then((r) => r.itens as any[]) });
  const [dec, setDec] = useState({ decisao: 'troca', motivo: '', codigoTroca: '', localId: '', receberPeca: true, valorCredito: '', diferenca: '' });
  // Sugestões: crédito = o que a representante pagou (etiqueta − comissão); na troca, a diferença da peça nova.
  const codigoTroca = dec.decisao === 'troca' && !dec.codigoTroca.includes(',') ? dec.codigoTroca.trim() : '';
  const valores = useQuery({ queryKey: ['os-valores', id, codigoTroca], queryFn: () => api<{ credito: { valor: number; explicacao: string }; troca?: { descricao: string; preco: number; valorPago: number; diferenca: number } | null }>(`/garantia/ordens/${id}/valores${codigoTroca ? `?codigo=${encodeURIComponent(codigoTroca)}` : ''}`) });
  useEffect(() => {
    if (!valores.data) return;
    if (dec.decisao === 'credito' && !dec.valorCredito) setDec((d) => ({ ...d, valorCredito: centavosParaTexto(valores.data!.credito.valor) }));
    if (dec.decisao === 'troca' && valores.data.troca) setDec((d) => ({ ...d, diferenca: centavosParaTexto(valores.data!.troca!.diferenca) }));
  }, [valores.data, dec.decisao]); // eslint-disable-line react-hooks/exhaustive-deps
  const [envio, setEnvio] = useState({ prestadorId: '', previsao: '' });
  const [pago, setPago] = useState({ valor: '', forma: 'pix' });
  const pronto = () => { qc.invalidateQueries({ queryKey: ['os'] }); qc.invalidateQueries({ queryKey: ['os-detalhe', id] }); };
  const decidir = useMutation({ mutationFn: () => api(`/garantia/ordens/${id}/decisao`, { corpo: { decisao: dec.decisao, receberPeca: dec.receberPeca, motivo: dec.motivo || null, codigoTroca: dec.codigoTroca.includes(',') ? null : dec.codigoTroca || null, codigosTroca: dec.codigoTroca.includes(',') ? dec.codigoTroca.split(',').map((c) => c.trim()).filter(Boolean) : null, localId: dec.localId || null, valorCredito: dec.decisao === 'credito' && dec.valorCredito ? paraCentavos(dec.valorCredito) : null, diferenca: dec.decisao === 'troca' && dec.diferenca ? paraCentavos(dec.diferenca) : null } }), onSuccess: pronto });
  const enviar = useMutation({ mutationFn: () => api(`/garantia/ordens/${id}/assistencia`, { corpo: { prestadorId: envio.prestadorId, previsao: envio.previsao || null } }), onSuccess: pronto });
  const concluir = useMutation({ mutationFn: () => api(`/garantia/ordens/${id}/concluir`, { corpo: { valorPago: pago.valor ? paraCentavos(pago.valor) : q.data.valor, formaPagamento: pago.forma } }), onSuccess: pronto });
  const cancelar = useMutation({ mutationFn: (motivo: string) => api(`/garantia/ordens/${id}/cancelar`, { corpo: { motivo } }), onSuccess: pronto });
  const aprovar = useMutation({ mutationFn: () => api(`/garantia/ordens/${id}/aprovar-orcamento`, { corpo: {} }), onSuccess: pronto });
  const [motivoCancel, setMotivoCancel] = useState<string | null>(null);
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const o = q.data;
  const ativa = ['aberta', 'na_assistencia'].includes(o.status);
  const erro = decidir.error ?? enviar.error ?? concluir.error ?? cancelar.error ?? aprovar.error;
  const itens: any[] = o.itens ?? [];
  return (
    <div className="coluna">
      <div><button className="botao claro pequeno" onClick={voltar}>← Voltar</button></div>
      <div className="cartao">
        <div className="flex entre">
          <h2 style={{ margin: 0 }}>{o.tipo === 'orcamento' ? 'Orçamento' : 'OS'} nº {o.numero} · {o.tipo === 'interna' ? 'Interna (peça da Aritana)' : TIPO[o.tipo] ?? o.tipo}</h2>
          <span className="flex" style={{ gap: 6 }}>
            <a className="botao claro pequeno" href={`/imprimir/os/${o.id}`} target="_blank" rel="noreferrer">PDF da cliente</a>
            {o.prestadorId && <a className="botao claro pequeno" href={`/imprimir/os/${o.id}?via=prestador`} target="_blank" rel="noreferrer">PDF do prestador</a>}
            {o.valorPago > 0 && <a className="botao claro pequeno" href={`/imprimir/os/${o.id}?via=recibo`} target="_blank" rel="noreferrer">Recibo</a>}
            <span className={`etiqueta ${STATUS[o.status]?.[0]}`}>{STATUS[o.status]?.[1]}</span>
          </span>
        </div>
        <div className="grade g4" style={{ marginTop: 14 }}>
          <div><div className="muted">Peças</div>{itens.length ? `${itens.reduce((a, i) => a + i.quantidade, 0)} peça(s)` : '—'}{o.maleta && <div className="muted">maleta nº {o.maleta}{o.origem === 'maleta' && ' · saiu da maleta pela garantia'}</div>}</div>
          <div><div className="muted">De quem</div>{o.cliente ?? o.representante ?? '—'}{(o.clienteTelefone ?? o.representanteTelefone) && <div className="muted">{telefone(o.clienteTelefone ?? o.representanteTelefone)}</div>}</div>
          <div>
            <div className="muted">Compra · garantia até</div>
            {data(o.dataCompra)} · {data(o.garantiaAte)}
            {o.dentroDoPrazo === false && <div><span className="etiqueta erro">Fora do prazo</span></div>}
            {o.dentroDoPrazo === true && <div><span className="etiqueta ok">No prazo</span></div>}
          </div>
          <div><div className="muted">Aberta em</div>{dataHora(o.criadoEm)}</div>
        </div>
        <p style={{ marginTop: 14 }}><b>Defeito:</b> {o.defeito}</p>
        {itens.length > 0 && (
          <table className="tabela" style={{ margin: '8px 0' }}>
            <thead><tr><th>Peça</th><th className="num">Qtd.</th><th>Serviços</th><th className="num">Etiqueta</th>{o.valor > 0 && <th className="num">Valor</th>}</tr></thead>
            <tbody>
              {itens.map((i) => (
                <tr key={i.id || i.produtoId}>
                  <td>{i.descricao}<div className="muted">ref. {i.referencia ?? '—'}{i.codigoBarras && ` · ${i.codigoBarras}`}</div></td>
                  <td className="num">{i.quantidade}</td>
                  <td>{i.servicosNomes?.join(', ') || (o.servico && itens.length === 1 ? o.servico : '—')}</td>
                  <td className="num">{reais(i.preco)}</td>
                  {o.valor > 0 && <td className="num">{reais(i.valor)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {o.valor > 0 && <p><b>{o.tipo === 'orcamento' ? 'Valor do orçamento' : 'Valor do serviço'}:</b> {reais(o.valor)}{o.valorPago > 0 && ` · pago ${reais(o.valorPago)}`}</p>}
        {o.prestador && <p><b>Assistência:</b> {o.prestador}{o.previsao && ` · previsão ${data(o.previsao)}`}</p>}
        {o.decisao && <p><b>Decisão:</b> {DECISAO[o.decisao]}{o.motivoDecisao && ` · ${o.motivoDecisao}`}{o.troca && ` · peça entregue: ${o.troca}`}</p>}
        {o.observacao && <p className="muted">{o.observacao}</p>}
      </div>
      {erro && <Erro erro={erro} />}
      {ativa && pode('garantia', 'editar') && (
        <>
          {o.tipo === 'orcamento' && o.status === 'aberta' && (
            <div className="cartao flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>A cliente aprovou o orçamento de <b>{reais(o.valor)}</b>?</span>
              <button className="botao" disabled={aprovar.isPending} onClick={() => aprovar.mutate()}>Aprovado: virar conserto</button>
              {pode('garantia', 'excluir') && <button className="botao claro" onClick={() => setMotivoCancel('Orçamento recusado pela cliente')}>Recusado</button>}
            </div>
          )}
          {o.status === 'aberta' && o.tipo !== 'orcamento' && (
            <div className="cartao form">
              <div className="secao">Mandar para a assistência</div>
              <Campo rotulo="Assistência"><select value={envio.prestadorId} onChange={(e) => setEnvio({ ...envio, prestadorId: e.target.value })}><option value="">Escolha</option>{assist.data?.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}</select></Campo>
              <Campo rotulo="Previsão de volta"><input type="date" value={envio.previsao} onChange={(e) => setEnvio({ ...envio, previsao: e.target.value })} /></Campo>
              <div className="campo"><label>&nbsp;</label><button className="botao claro" disabled={!envio.prestadorId || enviar.isPending} onClick={() => enviar.mutate()}>Enviar</button></div>
            </div>
          )}
          {o.tipo === 'garantia' && !o.decisao && (
            <div className="cartao form">
              <div className="secao">Decisão da garantia</div>
              <Campo rotulo="Decisão">
                <select value={dec.decisao} onChange={(e) => setDec({ ...dec, decisao: e.target.value })}>
                  <option value="troca">Trocar por peça nova</option>
                  {o.representanteId && <option value="credito">Gerar crédito (não tem a peça para trocar)</option>}
                  <option value="conserto">Consertar</option>
                  <option value="devolucao_fornecedor">Devolver ao fornecedor</option>
                  <option value="recusada">Recusar (mau uso, fora do prazo)</option>
                </select>
              </Campo>
              {dec.decisao === 'troca' && (
                <>
                  <Campo rotulo={itens.reduce((a, i) => a + i.quantidade, 0) > 1 ? 'Códigos das peças novas' : 'Código da peça nova'} ajuda={itens.reduce((a, i) => a + i.quantidade, 0) > 1 ? 'Separe por vírgula, uma por peça' : undefined}><input value={dec.codigoTroca} onChange={(e) => setDec({ ...dec, codigoTroca: e.target.value })} placeholder="Bipe a etiqueta" /></Campo>
                  <Campo rotulo="Sai de onde"><select value={dec.localId} onChange={(e) => setDec({ ...dec, localId: e.target.value })}><option value="">Escolha</option>{locais.data?.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
                  {valores.data?.troca && (
                    <Campo rotulo="Diferença a cobrar (R$)" ajuda={`Peça nova: ${valores.data.troca.descricao}, ${reais(valores.data.troca.preco)}. Se for mais cara, a diferença vira conta a receber de quem trouxe a peça.`}>
                      <input value={dec.diferenca} inputMode="decimal" onChange={(e) => setDec({ ...dec, diferenca: e.target.value })} />
                    </Campo>
                  )}
                  {codigoTroca && valores.data && valores.data.troca === null && <div className="muted l2">Código não encontrado.</div>}
                </>
              )}
              {dec.decisao === 'credito' && (
                <>
                  <Campo rotulo="Valor do crédito (R$)" ajuda={valores.data?.credito.explicacao ?? 'O que a representante pagou pela peça, já sem a comissão.'}>
                    <input value={dec.valorCredito} inputMode="decimal" onChange={(e) => setDec({ ...dec, valorCredito: e.target.value })} />
                  </Campo>
                  <div className="muted l2">O crédito fica no cadastro dela e abate no próximo acerto. Ela pode usar para dar outra peça à cliente.</div>
                </>
              )}
              {(dec.decisao === 'recusada' || dec.decisao === 'devolucao_fornecedor') && <Campo rotulo="Motivo" className="l2"><input value={dec.motivo} onChange={(e) => setDec({ ...dec, motivo: e.target.value })} /></Campo>}
              {(dec.decisao === 'troca' || dec.decisao === 'devolucao_fornecedor' || dec.decisao === 'credito') && o.produtoId && o.origem !== 'maleta' && (
                <label className="check l2"><input type="checkbox" checked={dec.receberPeca} onChange={(e) => setDec({ ...dec, receberPeca: e.target.checked })} /> A peça com defeito ficou conosco (entra em "Avarias e garantia")</label>
              )}
              <div className="campo"><label>&nbsp;</label><button className="botao" disabled={decidir.isPending} onClick={() => decidir.mutate()}>Registrar decisão</button></div>
            </div>
          )}
          {(o.tipo === 'conserto' || o.tipo === 'interna' || o.decisao === 'conserto') && !['concluida', 'cancelada'].includes(o.status) && (
            <div className="cartao form">
              <div className="secao">{o.tipo === 'interna' ? 'Peça consertada: volta para o estoque de onde saiu' : 'Peça pronta e entregue'}</div>
              {o.tipo === 'conserto' && o.valor > 0 && (
                <>
                  <Campo rotulo="Valor recebido (R$)" ajuda={`Cobrado: ${reais(o.valor)}. Em branco = valor cheio.`}><input inputMode="decimal" value={pago.valor} onChange={(e) => setPago({ ...pago, valor: e.target.value })} /></Campo>
                  <Campo rotulo="Forma"><select value={pago.forma} onChange={(e) => setPago({ ...pago, forma: e.target.value })}><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option><option value="debito">Débito</option><option value="credito">Crédito</option></select></Campo>
                </>
              )}
              <div className="campo"><label>&nbsp;</label><button className="botao" disabled={concluir.isPending} onClick={() => concluir.mutate()}>{o.tipo === 'interna' ? 'Concluir e devolver ao estoque' : 'Concluir e entregar'}</button></div>
            </div>
          )}
          {o.status === 'aberta' && !o.decisao && pode('garantia', 'excluir') && (
            motivoCancel === null ? (
              <div><button className="botao claro pequeno" onClick={() => setMotivoCancel('')}>Cancelar ordem</button></div>
            ) : (
              <div className="cartao form">
                <Campo rotulo="Motivo do cancelamento" className="l2" ajuda={o.origem === 'maleta' ? 'As peças voltam para a maleta, se ela ainda estiver aberta.' : undefined}><input autoFocus value={motivoCancel} onChange={(e) => setMotivoCancel(e.target.value)} /></Campo>
                <div className="campo"><label>&nbsp;</label><span className="flex" style={{ gap: 6 }}><button className="botao" disabled={motivoCancel.trim().length < 3 || cancelar.isPending} onClick={() => cancelar.mutate(motivoCancel.trim())}>Cancelar a ordem</button><button className="botao claro" onClick={() => setMotivoCancel(null)}>Voltar</button></span></div>
              </div>
            )
          )}
        </>
      )}
    </div>
  );
}

function Servicos() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['servicos'], queryFn: () => api<any[]>('/garantia/servicos') });
  const [novo, setNovo] = useState({ descricao: '', valor: '' });
  const criar = useMutation({ mutationFn: () => api('/garantia/servicos', { corpo: { descricao: novo.descricao, valor: paraCentavos(novo.valor || '0') } }), onSuccess: () => { setNovo({ descricao: '', valor: '' }); qc.invalidateQueries({ queryKey: ['servicos'] }); } });
  const editar = useMutation({ mutationFn: ({ id, corpo }: { id: string; corpo: any }) => api(`/garantia/servicos/${id}`, { metodo: 'PATCH', corpo }), onSuccess: () => qc.invalidateQueries({ queryKey: ['servicos'] }) });
  if (q.isLoading) return <Carregando />;
  return (
    <div className="coluna">
      {(criar.error || editar.error) && <Erro erro={criar.error ?? editar.error} />}
      <table className="tabela">
        <thead><tr><th>Serviço</th><th className="num">Valor</th><th>Situação</th><th></th></tr></thead>
        <tbody>
          {q.data!.map((s) => (
            <tr key={s.id}>
              <td>{s.descricao}</td>
              <td className="num">{reais(s.valor)}</td>
              <td>{s.ativo ? <span className="etiqueta ok">Ativo</span> : <span className="etiqueta neutra">Inativo</span>}</td>
              <td>{pode('garantia', 'editar') && <button className="botao claro pequeno" onClick={() => editar.mutate({ id: s.id, corpo: { ativo: !s.ativo } })}>{s.ativo ? 'Desativar' : 'Reativar'}</button>}</td>
            </tr>
          ))}
          {!q.data!.length && <tr><td colSpan={4} className="vazio">Cadastre os consertos mais comuns e seus preços.</td></tr>}
        </tbody>
      </table>
      {pode('garantia', 'criar') && (
        <div className="cartao form">
          <Campo rotulo="Serviço" className="l2"><input value={novo.descricao} onChange={(e) => setNovo({ ...novo, descricao: e.target.value })} placeholder="Ex.: troca de fecho" /></Campo>
          <Campo rotulo="Valor (R$)"><input inputMode="decimal" value={novo.valor} onChange={(e) => setNovo({ ...novo, valor: e.target.value })} /></Campo>
          <div className="campo"><label>&nbsp;</label><button className="botao" disabled={novo.descricao.length < 2 || criar.isPending} onClick={() => criar.mutate()}>Adicionar</button></div>
        </div>
      )}
    </div>
  );
}

function BuscaCliente({ valor, mudar }: { valor: string; mudar: (id: string) => void }) {
  const [busca, setBusca] = useState('');
  const q = useQuery({ queryKey: ['clientes-busca', busca], queryFn: () => api<any>(`/pessoas?tipo=cliente&busca=${encodeURIComponent(busca)}`).then((r) => r.itens as any[]), enabled: busca.trim().length >= 2 });
  return (
    <Campo rotulo="Cliente" ajuda="Digite parte do nome, CPF ou telefone">
      <div className="flex" style={{ gap: 6 }}>
        <input style={{ flex: 1, minWidth: 0 }} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar" />
        <select style={{ flex: 1, minWidth: 0 }} value={valor} onChange={(e) => mudar(e.target.value)}>
          <option value="">{busca.trim().length < 2 ? '—' : q.data?.length ? 'Escolha' : 'Nenhuma'}</option>
          {q.data?.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
        </select>
      </div>
    </Campo>
  );
}

/** Abre a foto da garantia (precisa do login: busca com o token e abre numa aba). */
async function abrirFotoGarantia(nome: string) {
  const r = await fetch(`/api/consultoras/garantia-foto/${nome}`, { headers: { authorization: `Bearer ${lerSessao()?.token ?? ''}` } });
  if (!r.ok) return;
  window.open(URL.createObjectURL(await r.blob()), '_blank');
}
