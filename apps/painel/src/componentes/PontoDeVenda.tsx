import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, lerSessao, pode } from '../api';
import { centavosParaTexto, paraCentavos, reais } from '../formato';
import { Campo, Erro } from './ui';
import { Leitor, type ItemLido } from './Leitor';
import { apagarRascunho, AvisoRascunho, usarRascunho } from './rascunho';

export const FORMAS: [string, string][] = [['dinheiro', 'Dinheiro'], ['pix', 'Pix'], ['debito', 'Cartão de débito'], ['credito', 'Cartão de crédito'], ['credito_loja', 'Crédito da cliente'], ['boleto', 'Boleto / crediário']];
const MAQUININHAS = ['PagBank', 'Stone', 'InfinitePay'];
const BANDEIRAS = ['Visa', 'Mastercard', 'Elo', 'Hipercard', 'American Express', 'Outra'];

interface Pag { forma: string; valor: string; parcelas: number; maquininha: string; bandeira?: string; contaId?: string }

/**
 * Tela de venda: leitor, cliente, desconto e pagamentos (podem ser várias formas).
 * Usada no caixa da loja e dos eventos (tipo balcão) e nas vendas avulsas e de revenda da matriz.
 */
export function PontoDeVenda({ localId, tipo, aoConcluir, caixaRetroativo, diaDoCaixa }: { localId: string; tipo: 'balcao' | 'avulsa' | 'revenda'; aoConcluir: (venda: any) => void; /** Caixa de outro dia: a venda entra nele, com a data dele. */ caixaRetroativo?: { id: string; data: string }; /** Dia em que o caixa aberto começou, quando não é hoje (feira que passou da meia-noite). */ diaDoCaixa?: string }) {
  const qc = useQueryClient();
  // Venda em andamento fica guardada neste aparelho: saiu da tela, ao voltar os itens e a cliente estão lá.
  const [itens, setItens, rItens] = usarRascunho<ItemLido[]>(`venda.${tipo}.${localId}${caixaRetroativo ? `.${caixaRetroativo.id}` : ''}`, []);
  const [buscaCliente, setBuscaCliente] = useState('');
  const [cliente, setCliente] = usarRascunho<{ id: string; nome: string } | null>(`venda.${tipo}.${localId}${caixaRetroativo ? `.${caixaRetroativo.id}` : ''}.cliente`, null, (v) => !v);
  const [descTexto, setDescTexto] = useState('');
  const [freteTexto, setFreteTexto] = useState('');
  const hojeBR = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const minData = new Date(Date.now() - (3 + 24 * 90) * 3600_000).toISOString().slice(0, 10);
  // De madrugada, com o caixa de ontem ainda aberto, o que se lança é a venda de ontem.
  const madrugada = Number(new Date(Date.now() - 3 * 3600_000).toISOString().slice(11, 13)) < 8;
  const dataPadrao = diaDoCaixa && madrugada ? diaDoCaixa : hojeBR;
  const [dataVenda, setDataVenda] = useState(dataPadrao);
  // Vendedor(a): da equipe (u:id) ou freelancer (f:id). Quem lança fica registrado à parte.
  const eu = lerSessao()?.usuario?.id ?? '';
  const [vendedor, setVendedor] = useState(eu ? `u:${eu}` : '');
  const setFreelancerId = (_: string) => setVendedor(eu ? `u:${eu}` : '');
  const setVendedorId = setFreelancerId;
  const freelancerId = vendedor.startsWith('f:') ? vendedor.slice(2) : '';
  const vendedorId = vendedor.startsWith('u:') ? vendedor.slice(2) : '';
  const vendedores = useQuery({ queryKey: ['vendas', 'vendedores'], queryFn: () => api<{ equipe: { id: string; nome: string }[]; freelancers: { id: string; nome: string }[] }>('/vendas/vendedores'), staleTime: 60_000 });
  const [novoVend, setNovoVend] = useState<{ nome: string; telefone: string } | null>(null);
  const criarVend = useMutation({
    mutationFn: () => api<{ id: string; nome: string }>('/vendas/vendedores', { corpo: { nome: novoVend!.nome.trim(), telefone: novoVend!.telefone.trim() || null } }),
    onSuccess: (f) => { setNovoVend(null); setVendedor(`f:${f.id}`); qc.invalidateQueries({ queryKey: ['vendas', 'vendedores'] }); },
  });
  const contasPix = useQuery({ queryKey: ['vendas', 'contas-pix', localId], queryFn: () => api<{ id: string; nome: string }[]>(`/vendas/contas-pix?localId=${localId}`), staleTime: 60_000, enabled: !!localId });
  const retroativa = !!dataVenda && dataVenda < hojeBR;
  const [acrescTexto, setAcrescTexto] = useState('');
  const [pags, setPags] = useState<Pag[]>([{ forma: 'pix', valor: '', parcelas: 1, maquininha: '' }]);
  const regras = useQuery({ queryKey: ['regras-venda'], queryFn: () => api<any>('/configuracoes/regras-venda') });
  const maquininhas: string[] = regras.data?.maquininhas?.length ? regras.data.maquininhas : MAQUININHAS;
  // Na loja e na venda avulsa, a compradora pode ser cliente ou revendedora; na revenda, só revendedora.
  const tipos: ('cliente' | 'representante')[] = tipo === 'revenda' ? ['representante'] : ['cliente', 'representante'];
  const clientes = useQuery({
    queryKey: ['busca-cliente', tipos.join(','), buscaCliente],
    queryFn: async () => {
      const listas = await Promise.all(tipos.map((t) => api<{ itens: any[] }>(`/pessoas?tipo=${t}&status=ativo&busca=${encodeURIComponent(buscaCliente)}`).then((r) => r.itens.map((c) => ({ ...c, tipo: t }))).catch(() => [] as any[])));
      return { itens: listas.flat().sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR')) };
    },
    enabled: buscaCliente.trim().length >= 2,
  });
  const [nova, setNova] = useState<{ nome: string; telefone1: string; documento: string; cidade: string } | null>(null);
  const cadastrar = useMutation({
    mutationFn: (d: NonNullable<typeof nova>) => api<{ id: string; nome: string }>('/pessoas', { corpo: { tipo: 'cliente', status: 'ativo', nome: d.nome, telefone1: d.telefone1 || null, documento: d.documento || null, cidade: d.cidade || null } }),
    onSuccess: (p) => { setCliente({ id: p.id, nome: p.nome }); setNova(null); setBuscaCliente(''); qc.invalidateQueries({ queryKey: ['busca-cliente'] }); },
  });

  // Revenda usa o preço de atacado de cada peça.
  const linhas = itens.map((i) => ({ ...i, precoUsado: tipo === 'revenda' ? i.precoAtacado ?? i.preco : i.preco }));
  const subtotal = linhas.reduce((a, i) => a + i.precoUsado * i.quantidade, 0);
  const desconto = Math.min(paraCentavos(descTexto || '0'), subtotal);
  const frete = paraCentavos(freteTexto || '0');
  const acrescimo = paraCentavos(acrescTexto || '0');
  const total = subtotal - desconto + frete + acrescimo;
  /** Acréscimo que leva o total ao próximo real inteiro (ou ao próximo múltiplo de 5, se já for inteiro). */
  const arredondar = () => {
    const semAcresc = subtotal - desconto + frete;
    const alvo = semAcresc % 100 ? Math.ceil(semAcresc / 100) * 100 : Math.ceil((semAcresc + 1) / 500) * 500;
    setAcrescTexto(centavosParaTexto(alvo - semAcresc));
  };
  const pago = pags.reduce((a, p) => a + paraCentavos(p.valor || '0'), 0);
  const falta = Math.max(0, total - pago);
  const troco = Math.max(0, pago - total);
  const dinheiro = pags.filter((p) => p.forma === 'dinheiro').reduce((a, p) => a + paraCentavos(p.valor || '0'), 0);
  const limitePct = (regras.data?.descontoMaximoPb ?? 1000) / 100;
  const acimaLimite = tipo !== 'revenda' && subtotal > 0 && desconto > (subtotal * limitePct) / 100;
  const problemas = useMemo(() => {
    const p: string[] = [];
    if (!itens.length) p.push('Inclua as peças.');
    if (falta > 0) p.push(`Falta receber ${reais(falta)}.`);
    if (troco > dinheiro) p.push('Troco só para pagamento em dinheiro.');
    if (tipo === 'revenda' && !cliente) p.push('Escolha a representante.');
    if (pags.some((x) => ['credito_loja', 'boleto'].includes(x.forma)) && !cliente) p.push('Identifique a cliente para usar crédito ou boleto.');
    if (acimaLimite && !pode('configuracoes', 'editar')) p.push(`Desconto acima de ${limitePct}% precisa de autorização da gerência.`);
    if (dataVenda && (dataVenda > hojeBR || dataVenda < minData)) p.push('A data da venda pode ser de hoje até 90 dias atrás.');
    return p;
  }, [itens, falta, troco, dinheiro, tipo, cliente, pags, acimaLimite, limitePct, dataVenda, hojeBR, minData]);

  const vender = useMutation({
    mutationFn: (semEstoque?: boolean) =>
      api<any>('/vendas', {
        corpo: {
          localId,
          tipo,
          clienteId: cliente?.id ?? null,
          freelancerId: freelancerId || null,
          vendedorId: vendedorId || null,
          itens: itens.map((i) => ({ codigoBarras: i.codigoBarras, quantidade: i.quantidade })),
          descontoTotal: desconto || undefined,
          frete: frete || undefined,
          acrescimo: acrescimo || undefined,
          pagamentos: pags.filter((p) => paraCentavos(p.valor || '0') > 0).map((p) => ({ forma: p.forma, valor: paraCentavos(p.valor), parcelas: p.parcelas, maquininha: p.maquininha || null, bandeira: p.bandeira || null, contaId: p.forma === 'pix' ? p.contaId || null : null })),
          semEstoque: semEstoque === true || undefined,
          ...(caixaRetroativo ? { caixaId: caixaRetroativo.id } : { dataVenda: retroativa ? dataVenda : undefined }),
        },
      }),
    onSuccess: (v) => {
      // Apaga já do aparelho: a tela pode fechar antes de o rascunho ser regravado, e a cliente iria para a próxima venda.
      apagarRascunho(`venda.${tipo}.${localId}${caixaRetroativo ? `.${caixaRetroativo.id}` : ''}`);
      apagarRascunho(`venda.${tipo}.${localId}${caixaRetroativo ? `.${caixaRetroativo.id}` : ''}.cliente`);
      setItens([]);
      setCliente(null);
      setFreelancerId('');
      setVendedorId('');
      setDescTexto('');
      setFreteTexto('');
      setAcrescTexto('');
      setDataVenda(dataPadrao);
      setPags([{ forma: 'pix', valor: '', parcelas: 1, maquininha: '' }]);
      qc.invalidateQueries({ queryKey: ['caixa-atual'] });
      qc.invalidateQueries({ queryKey: ['vendas'] });
      aoConcluir(v);
    },
  });

  const setPag = (i: number, campos: Partial<Pag>) => setPags(pags.map((p, j) => (j === i ? { ...p, ...campos } : p)));
  const tudoEm = (forma: string) => setPags([{ forma, valor: centavosParaTexto(total), parcelas: 1, maquininha: '' }]);

  return (
    <div className="pdv">
      <div className="cartao">
        <AvisoRascunho em={rItens.restaurado} descartar={() => { rItens.descartar(); setCliente(null); }} texto={`Continuando a venda de onde parou: ${itens.reduce((a, i) => a + i.quantidade, 0)} peça(s)`} />
        <Leitor itens={itens} mudar={setItens} usarAtacado={tipo === 'revenda'} localId={localId} buscarTodas />
      </div>
      <div className="coluna pdv-lado">
        <div className="cartao coluna">
          <Campo rotulo={tipo === 'revenda' ? 'Representante (compradora)' : 'Cliente ou revendedora (opcional)'}>
            {cliente ? (
              <div className="flex entre"><b>{cliente.nome}</b><button className="botao claro pequeno" onClick={() => setCliente(null)}>Trocar</button></div>
            ) : nova ? (
              <div className="coluna" style={{ gap: 6 }}>
                <input placeholder="Nome completo" value={nova.nome} onChange={(e) => setNova({ ...nova, nome: e.target.value })} autoFocus />
                <input placeholder="Telefone / WhatsApp" inputMode="tel" value={nova.telefone1} onChange={(e) => setNova({ ...nova, telefone1: e.target.value })} />
                <input placeholder="CPF (opcional)" inputMode="numeric" value={nova.documento} onChange={(e) => setNova({ ...nova, documento: e.target.value })} />
                <input placeholder="Cidade (opcional)" value={nova.cidade} onChange={(e) => setNova({ ...nova, cidade: e.target.value })} />
                {cadastrar.error && <Erro erro={cadastrar.error} />}
                <div className="flex" style={{ gap: 6 }}>
                  <button className="botao pequeno" disabled={nova.nome.trim().length < 2 || cadastrar.isPending} onClick={() => cadastrar.mutate(nova)}>{cadastrar.isPending ? 'Salvando…' : 'Cadastrar e usar'}</button>
                  <button className="botao claro pequeno" onClick={() => setNova(null)}>Cancelar</button>
                </div>
              </div>
            ) : (
              <>
                <input placeholder="Nome, CPF ou telefone" value={buscaCliente} onChange={(e) => setBuscaCliente(e.target.value)} />
                {clientes.data?.itens.slice(0, 8).map((c) => (
                  <button key={`${c.tipo}-${c.id}`} className="botao claro pequeno" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', textAlign: 'left', height: 'auto' }} onClick={() => { setCliente({ id: c.id, nome: c.nome }); setBuscaCliente(''); }}>
                    {c.nome}{c.cidade ? ` · ${c.cidade}` : ''}{tipos.length > 1 && <span className={`etiqueta ${c.tipo === 'representante' ? 'ok' : 'neutra'}`} style={{ marginLeft: 6 }}>{c.tipo === 'representante' ? 'Revendedora' : 'Cliente'}</span>}
                  </button>
                ))}
                {tipo !== 'revenda' && pode('cadastros', 'criar') && (
                  <button className="botao claro pequeno" style={{ justifyContent: 'flex-start' }} onClick={() => setNova({ nome: /\d/.test(buscaCliente) ? '' : buscaCliente.trim(), telefone1: /^[\d\s()+-]{8,}$/.test(buscaCliente.trim()) ? buscaCliente.trim() : '', documento: '', cidade: '' })}>+ Cadastrar nova cliente</button>
                )}
              </>
            )}
          </Campo>
          <div className="flex entre" style={{ gap: 6 }}>
            <span title="Quem fez a venda (para a comissão). Quem está lançando fica registrado à parte.">Vendedor(a)</span>
            <select style={{ maxWidth: 220 }} value={vendedor} onChange={(e) => { if (e.target.value === 'novo') setNovoVend({ nome: '', telefone: '' }); else setVendedor(e.target.value); }}>
              {!vendedores.data?.equipe.some((u) => `u:${u.id}` === vendedor) && !vendedores.data?.freelancers.some((f) => `f:${f.id}` === vendedor) && <option value={vendedor}>Eu</option>}
              {!!vendedores.data?.equipe.length && <optgroup label="Equipe">{vendedores.data.equipe.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.nome}{u.id === eu ? ' (eu)' : ''}</option>)}</optgroup>}
              {!!vendedores.data?.freelancers.length && <optgroup label="Freelancers">{vendedores.data.freelancers.map((f) => <option key={f.id} value={`f:${f.id}`}>{f.nome}</option>)}</optgroup>}
              {(pode('vendas', 'criar') || pode('lojas', 'criar')) && <option value="novo">+ Cadastrar vendedor(a)…</option>}
            </select>
          </div>
          {novoVend && (
            <div className="coluna" style={{ gap: 6, padding: 8, border: '1px dashed var(--linha)', borderRadius: 8 }}>
              <b>Novo(a) vendedor(a)</b>
              <input autoFocus placeholder="Nome" value={novoVend.nome} onChange={(e) => setNovoVend({ ...novoVend, nome: e.target.value })} />
              <input placeholder="Telefone (opcional)" inputMode="tel" value={novoVend.telefone} onChange={(e) => setNovoVend({ ...novoVend, telefone: e.target.value })} />
              <span className="muted" style={{ fontSize: 12 }}>Fica em Configurações › Freelancers, onde dá para completar CPF e Pix.</span>
              {criarVend.error && <Erro erro={criarVend.error} />}
              <div className="flex"><button className="botao pequeno" disabled={novoVend.nome.trim().length < 2 || criarVend.isPending} onClick={() => criarVend.mutate()}>Cadastrar e escolher</button><button className="botao claro pequeno" onClick={() => setNovoVend(null)}>Cancelar</button></div>
            </div>
          )}
          {caixaRetroativo ? (
            <div className="flex entre"><span>Data da venda</span><b>{caixaRetroativo.data.split('-').reverse().join('/')} (caixa retroativo)</b></div>
          ) : (
          <div className="flex entre">
            <span title="Para lançar hoje uma venda feita em outro dia">Data da venda</span>
            <input type="date" style={{ maxWidth: 170 }} value={dataVenda} min={minData} max={hojeBR} onChange={(e) => setDataVenda(e.target.value || hojeBR)} />
          </div>
          )}
          {retroativa && !caixaRetroativo && <span className="muted" style={{ color: 'var(--aviso, #8a5a00)' }}>Venda de {dataVenda.split('-').reverse().join('/')}: entra nos relatórios e no financeiro nesse dia{diaDoCaixa && dataVenda >= diaDoCaixa ? ' e neste caixa' : ' e não mexe no caixa de hoje'}.</span>}
          <div className="resumo-linha"><span>Subtotal</span><span>{reais(subtotal)}</span></div>
          <div className="flex entre">
            <span>Desconto (R$)</span>
            <input style={{ maxWidth: 120, textAlign: 'right' }} inputMode="decimal" value={descTexto} onChange={(e) => setDescTexto(e.target.value)} placeholder="0,00" />
          </div>
          {acimaLimite && <span className="muted" style={{ color: 'var(--erro)' }}>Acima do limite de {limitePct}%.</span>}
          <div className="flex entre">
            <span title="Só para pedido enviado; quem retira na loja fica sem frete">Frete (R$)</span>
            <input style={{ maxWidth: 120, textAlign: 'right' }} inputMode="decimal" value={freteTexto} onChange={(e) => setFreteTexto(e.target.value)} placeholder="0,00" />
          </div>
          <div className="flex entre">
            <span title="Para arredondar o valor ou cobrar algo a mais">Acréscimo (R$)</span>
            <span className="flex" style={{ gap: 6 }}>
              {subtotal > 0 && <button type="button" className="botao claro pequeno" onClick={arredondar} title="Arredondar o total para cima">Arredondar</button>}
              <input style={{ maxWidth: 120, textAlign: 'right' }} inputMode="decimal" value={acrescTexto} onChange={(e) => setAcrescTexto(e.target.value)} placeholder="0,00" />
            </span>
          </div>
          <div className="resumo-linha total"><span>Total</span><span>{reais(total)}</span></div>
        </div>
        <div className="cartao coluna">
          <div className="flex entre"><h3>Pagamento</h3><span className="muted">Tudo em:</span></div>
          <div className="flex" style={{ flexWrap: 'wrap', gap: 6 }}>
            {['pix', 'dinheiro', 'debito', 'credito'].map((f) => <button key={f} className="botao claro pequeno" onClick={() => tudoEm(f)}>{FORMAS.find((x) => x[0] === f)![1]}</button>)}
          </div>
          {pags.map((p, i) => (
            <div key={i} className="coluna" style={{ gap: 6, borderTop: i ? '1px dashed var(--linha)' : undefined, paddingTop: i ? 8 : 0 }}>
              <div className="flex">
                <select value={p.forma} onChange={(e) => setPag(i, { forma: e.target.value })}>{FORMAS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
                <input style={{ maxWidth: 110, textAlign: 'right' }} inputMode="decimal" placeholder="0,00" value={p.valor} onChange={(e) => setPag(i, { valor: e.target.value })} />
                {pags.length > 1 && <button className="botao perigo pequeno" onClick={() => setPags(pags.filter((_, j) => j !== i))}>×</button>}
              </div>
              {['debito', 'credito'].includes(p.forma) && (
                <div className="flex">
                  <select value={p.maquininha} onChange={(e) => setPag(i, { maquininha: e.target.value })}><option value="">Maquininha</option>{maquininhas.map((m) => <option key={m}>{m}</option>)}</select>
                  <select value={p.bandeira ?? ''} onChange={(e) => setPag(i, { bandeira: e.target.value })} title="A taxa muda por bandeira"><option value="">Bandeira</option>{BANDEIRAS.map((b) => <option key={b}>{b}</option>)}</select>
                  {p.forma === 'credito' && <select value={p.parcelas} onChange={(e) => setPag(i, { parcelas: Number(e.target.value) })}>{Array.from({ length: 12 }, (_, k) => <option key={k} value={k + 1}>{k + 1}x</option>)}</select>}
                </div>
              )}
              {p.forma === 'pix' && (
                <select value={p.contaId ? `c:${p.contaId}` : p.maquininha ? `m:${p.maquininha}` : ''} onChange={(e) => { const v = e.target.value; setPag(i, v.startsWith('c:') ? { contaId: v.slice(2), maquininha: '' } : v.startsWith('m:') ? { maquininha: v.slice(2), contaId: '' } : { contaId: '', maquininha: '' }); }} title="Onde o Pix caiu">
                  <option value="">Como recebeu o Pix?</option>
                  {!!contasPix.data?.length && <optgroup label="Direto na conta">{contasPix.data.map((c) => <option key={c.id} value={`c:${c.id}`}>{c.nome}</option>)}</optgroup>}
                  <optgroup label="QR Code da maquininha">{maquininhas.map((m) => <option key={m} value={`m:${m}`}>{m}</option>)}</optgroup>
                </select>
              )}
              {p.forma === 'boleto' && <select value={p.parcelas} onChange={(e) => setPag(i, { parcelas: Number(e.target.value) })}>{Array.from({ length: 6 }, (_, k) => <option key={k} value={k + 1}>{k + 1}x de 30 dias</option>)}</select>}
            </div>
          ))}
          <button className="botao claro" onClick={() => setPags([...pags, { forma: pags.some((x) => x.forma === 'dinheiro') ? 'debito' : 'dinheiro', valor: falta ? centavosParaTexto(falta) : '', parcelas: 1, maquininha: '' }])}>+ Adicionar outra forma de pagamento (dividir: parte em dinheiro, parte no cartão…)</button>
          {falta > 0 && <div className="resumo-linha"><span>Falta</span><b style={{ color: 'var(--erro)' }}>{reais(falta)}</b></div>}
          {troco > 0 && <div className="resumo-linha total"><span>Troco</span><span>{reais(troco)}</span></div>}
        </div>
        {problemas.length > 0 && itens.length > 0 && <div className="aviso alerta"><ul style={{ margin: 0 }}>{problemas.map((p) => <li key={p}>{p}</li>)}</ul></div>}
        {vender.error && <Erro erro={vender.error} />}
        {/* Peça sem saldo no sistema (cadastro atrasado, inventário a acertar): vende mesmo assim e o estoque fica negativo. */}
        {vender.error && /Estoque insuficiente/.test((vender.error as Error).message) && (
          <button className="botao claro" disabled={vender.isPending} onClick={() => vender.mutate(true)}>Vender mesmo sem estoque (o saldo fica negativo até o inventário)</button>
        )}
        <button className="botao pdv-finalizar" style={{ padding: 14, fontSize: 17 }} disabled={problemas.length > 0 || vender.isPending} onClick={() => vender.mutate(undefined)}>{vender.isPending ? 'Registrando…' : `Finalizar venda · ${reais(total)}`}</button>
      </div>
    </div>
  );
}
