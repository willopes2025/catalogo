import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../api';
import { centavosParaTexto, paraCentavos, reais } from '../formato';
import { Campo, Erro } from './ui';
import { Leitor, type ItemLido } from './Leitor';
import { AvisoRascunho, usarRascunho } from './rascunho';

export const FORMAS: [string, string][] = [['dinheiro', 'Dinheiro'], ['pix', 'Pix'], ['debito', 'Débito'], ['credito', 'Crédito'], ['credito_loja', 'Crédito da cliente'], ['boleto', 'Boleto / crediário']];
const MAQUININHAS = ['PagBank', 'Stone', 'InfinitePay'];

interface Pag { forma: string; valor: string; parcelas: number; maquininha: string }

/**
 * Tela de venda: leitor, cliente, desconto e pagamentos (podem ser várias formas).
 * Usada no caixa da loja e dos eventos (tipo balcão) e nas vendas avulsas e de revenda da matriz.
 */
export function PontoDeVenda({ localId, tipo, aoConcluir }: { localId: string; tipo: 'balcao' | 'avulsa' | 'revenda'; aoConcluir: (venda: any) => void }) {
  const qc = useQueryClient();
  // Venda em andamento fica guardada neste aparelho: saiu da tela, ao voltar os itens e a cliente estão lá.
  const [itens, setItens, rItens] = usarRascunho<ItemLido[]>(`venda.${tipo}.${localId}`, []);
  const [buscaCliente, setBuscaCliente] = useState('');
  const [cliente, setCliente] = usarRascunho<{ id: string; nome: string } | null>(`venda.${tipo}.${localId}.cliente`, null, (v) => !v);
  const [descTexto, setDescTexto] = useState('');
  const [freteTexto, setFreteTexto] = useState('');
  const hojeBR = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const minData = new Date(Date.now() - (3 + 24 * 90) * 3600_000).toISOString().slice(0, 10);
  const [dataVenda, setDataVenda] = useState(hojeBR);
  const [freelancerId, setFreelancerId] = useState('');
  const freelas = useQuery({ queryKey: ['freelancers', 'ativos'], queryFn: () => api<{ id: string; nome: string }[]>('/freelancers?ativos=1'), staleTime: 60_000 });
  const retroativa = !!dataVenda && dataVenda < hojeBR;
  const [acrescTexto, setAcrescTexto] = useState('');
  const [pags, setPags] = useState<Pag[]>([{ forma: 'pix', valor: '', parcelas: 1, maquininha: '' }]);
  const regras = useQuery({ queryKey: ['regras-venda'], queryFn: () => api<any>('/configuracoes/regras-venda') });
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
          itens: itens.map((i) => ({ codigoBarras: i.codigoBarras, quantidade: i.quantidade })),
          descontoTotal: desconto || undefined,
          frete: frete || undefined,
          acrescimo: acrescimo || undefined,
          pagamentos: pags.filter((p) => paraCentavos(p.valor || '0') > 0).map((p) => ({ forma: p.forma, valor: paraCentavos(p.valor), parcelas: p.parcelas, maquininha: p.maquininha || null })),
          semEstoque: semEstoque === true || undefined,
          dataVenda: retroativa ? dataVenda : undefined,
        },
      }),
    onSuccess: (v) => {
      setItens([]);
      setCliente(null);
      setDescTexto('');
      setFreteTexto('');
      setAcrescTexto('');
      setDataVenda(hojeBR);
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
        <Leitor itens={itens} mudar={setItens} usarAtacado={tipo === 'revenda'} localId={localId} />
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
          {!!freelas.data?.length && (
            <div className="flex entre">
              <span title="Quem vendeu, quando foi uma freelancer (cadastro em Configurações › Freelancers)">Vendido por (freelancer)</span>
              <select style={{ maxWidth: 200 }} value={freelancerId} onChange={(e) => setFreelancerId(e.target.value)}>
                <option value="">Ninguém (eu mesma)</option>
                {freelas.data.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
              </select>
            </div>
          )}
          <div className="flex entre">
            <span title="Para lançar hoje uma venda feita em outro dia">Data da venda</span>
            <input type="date" style={{ maxWidth: 170 }} value={dataVenda} min={minData} max={hojeBR} onChange={(e) => setDataVenda(e.target.value || hojeBR)} />
          </div>
          {retroativa && <span className="muted" style={{ color: 'var(--aviso, #8a5a00)' }}>Venda de {dataVenda.split('-').reverse().join('/')}: entra nos relatórios e no financeiro nesse dia e não mexe no caixa de hoje.</span>}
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
                  <select value={p.maquininha} onChange={(e) => setPag(i, { maquininha: e.target.value })}><option value="">Maquininha</option>{MAQUININHAS.map((m) => <option key={m}>{m}</option>)}</select>
                  {p.forma === 'credito' && <select value={p.parcelas} onChange={(e) => setPag(i, { parcelas: Number(e.target.value) })}>{Array.from({ length: 12 }, (_, k) => <option key={k} value={k + 1}>{k + 1}x</option>)}</select>}
                </div>
              )}
              {p.forma === 'boleto' && <select value={p.parcelas} onChange={(e) => setPag(i, { parcelas: Number(e.target.value) })}>{Array.from({ length: 6 }, (_, k) => <option key={k} value={k + 1}>{k + 1}x de 30 dias</option>)}</select>}
            </div>
          ))}
          <button className="botao claro pequeno" onClick={() => setPags([...pags, { forma: 'dinheiro', valor: falta ? centavosParaTexto(falta) : '', parcelas: 1, maquininha: '' }])}>Outra forma de pagamento</button>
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
