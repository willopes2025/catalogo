import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, pode } from '../api';
import { data, paraCentavos, pct, reais } from '../formato';
import { Campo, Carregando, Erro, Indicador } from '../componentes/ui';

interface Item { id: string; descricao: string; valor: number; vencimento: string; forma: string; maquininha: string; empresaId: string; empresa: string; taxaPrevista?: number }
interface Grupo { chave: string; vencimento: string; forma: string; maquininha: string; empresaId: string; empresa: string; total: number; taxaPrevista?: number; ids: string[] }
interface Resp { hoje: string; itens: Item[]; grupos: Grupo[]; resumo: { vencido: number; hoje: number; aVencer: number } }

const FORMA: Record<string, string> = { debito: 'Débito', credito: 'Crédito' };

/**
 * Conciliação de cartão: marque o que a maquininha depositou (por dia, por forma, por maquininha),
 * digite o valor que caiu na conta e o sistema baixa tudo e lança a taxa como despesa.
 */
export function ConciliarCartao({ contas }: { contas: any[] }) {
  const qc = useQueryClient();
  const [ate, setAte] = useState('');
  const q = useQuery({ queryKey: ['cartao', ate], queryFn: () => api<Resp>(`/financeiro/cartao${ate ? `?ate=${ate}` : ''}`) });
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [abertos, setAbertos] = useState<Set<string>>(new Set());
  const [recebido, setRecebido] = useState('');
  const [recebidoEm, setRecebidoEm] = useState('');
  const [contaId, setContaId] = useState('');
  const [aceitar, setAceitar] = useState(false);
  const [feito, setFeito] = useState<any | null>(null);
  const porId = useMemo(() => new Map(q.data?.itens.map((i) => [i.id, i]) ?? []), [q.data]);
  const sel = [...marcados].map((id) => porId.get(id)).filter((x): x is Item => !!x);
  const bruto = sel.reduce((a, t) => a + t.valor, 0);
  const previsto = sel.reduce((a, t) => a + (t.taxaPrevista ?? 0), 0);
  const empresaSel = sel[0]?.empresaId;
  const valor = recebido ? paraCentavos(recebido) : 0;
  const taxa = valor ? bruto - valor : 0;
  const contasDaEmpresa = contas.filter((c) => !sel[0] || c.empresa === sel[0].empresa);
  const conta = contaId && contasDaEmpresa.some((c) => c.id === contaId) ? contaId : contasDaEmpresa.length === 1 ? contasDaEmpresa[0].id : '';
  const conciliar = useMutation({
    mutationFn: () => api<any>('/financeiro/cartao/conciliar', { corpo: { ids: sel.map((t) => t.id), valorRecebido: valor, recebidoEm: recebidoEm || q.data!.hoje, contaId: conta, aceitarDiferenca: aceitar } }),
    onSuccess: (r) => {
      setFeito(r); setMarcados(new Set()); setRecebido(''); setAceitar(false);
      qc.invalidateQueries({ queryKey: ['cartao'] }); qc.invalidateQueries({ queryKey: ['titulos'] }); qc.invalidateQueries({ queryKey: ['contas'] });
    },
  });
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const d = q.data!;
  const editar = pode('financeiro', 'editar');
  const alternar = (ids: string[], ligar: boolean) => {
    const n = new Set(marcados);
    ids.forEach((id) => (ligar ? n.add(id) : n.delete(id)));
    setMarcados(n);
    setFeito(null);
  };
  const outraEmpresa = (g: Grupo) => !!empresaSel && g.empresaId !== empresaSel;
  const pedeConfirmacao = conciliar.error && /confirme a diferença/i.test(String((conciliar.error as Error).message));

  return (
    <div className="coluna" style={{ gap: 14 }}>
      <ExtratoPagbank itens={d.itens} />
      <div className="grade g3">
        <Indicador rotulo="Já devia ter caído" valor={reais(d.resumo.vencido)} detalhe="previsto até ontem e ainda em aberto" />
        <Indicador rotulo="Previsto para hoje" valor={reais(d.resumo.hoje)} />
        <Indicador rotulo="A receber das maquininhas" valor={reais(d.resumo.aVencer)} detalhe="próximos dias e parcelas" />
      </div>
      <div className="busca">
        <span className="muted" style={{ alignSelf: 'center' }}>Mostrar previstos até</span>
        <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} style={{ maxWidth: 180 }} />
        <span className="muted" style={{ alignSelf: 'center' }}>Confira o extrato da operadora, marque o que caiu e informe o valor depositado.</span>
      </div>
      {feito && (
        <div className="aviso ok">
          {feito.quantidade} recebimento(s) baixado(s): bruto {reais(feito.bruto)}, caiu {reais(feito.recebido)}
          {feito.taxa > 0 ? `, taxa ${reais(feito.taxa)} (${pct(feito.taxaPb)}) lançada em Contas a pagar › Taxas de cartão.` : ', sem taxa.'}
        </div>
      )}
      {!d.grupos.length ? <div className="cartao vazio">Nenhum recebimento de cartão em aberto.</div> : (
        <table className="tabela">
          <thead><tr><th style={{ width: 32 }}></th><th>Previsto</th><th>Forma</th><th>Maquininha</th><th>Empresa</th><th className="num">Vendas</th><th className="num">Valor bruto</th><th className="num">Deve cair</th></tr></thead>
          <tbody>
            {d.grupos.map((g) => {
              const todos = g.ids.every((id) => marcados.has(id));
              const alguns = !todos && g.ids.some((id) => marcados.has(id));
              const aberto = abertos.has(g.chave);
              return [
                <tr key={g.chave} style={{ opacity: outraEmpresa(g) ? 0.45 : 1 }}>
                  <td><input type="checkbox" disabled={!editar || outraEmpresa(g)} checked={todos} ref={(el) => { if (el) el.indeterminate = alguns; }} onChange={(e) => alternar(g.ids, e.target.checked)} /></td>
                  <td>{data(g.vencimento)} {g.vencimento < d.hoje && <span className="etiqueta erro">atrasado</span>}</td>
                  <td>{FORMA[g.forma] ?? g.forma}</td>
                  <td>{g.maquininha}</td>
                  <td>{g.empresa}</td>
                  <td className="num"><button className="botao claro pequeno" onClick={() => { const n = new Set(abertos); aberto ? n.delete(g.chave) : n.add(g.chave); setAbertos(n); }}>{g.ids.length} {aberto ? '▴' : '▾'}</button></td>
                  <td className="num"><b>{reais(g.total)}</b></td>
                  <td className="num" title={g.taxaPrevista ? `Taxa prevista da maquininha: ${reais(g.taxaPrevista)}` : 'Maquininha sem taxa cadastrada'}>{g.taxaPrevista ? reais(g.total - g.taxaPrevista) : <span className="muted">—</span>}</td>
                </tr>,
                ...(aberto
                  ? g.ids.map((id) => {
                      const t = porId.get(id)!;
                      return (
                        <tr key={id} style={{ background: 'var(--fundo)' }}>
                          <td></td>
                          <td colSpan={5}><label className="check"><input type="checkbox" disabled={!editar || outraEmpresa(g)} checked={marcados.has(id)} onChange={(e) => alternar([id], e.target.checked)} /> {t.descricao}</label></td>
                          <td className="num">{reais(t.valor)}</td>
                          <td className="num muted">{t.taxaPrevista ? reais(t.valor - t.taxaPrevista) : ''}</td>
                        </tr>
                      );
                    })
                  : []),
              ];
            })}
          </tbody>
        </table>
      )}

      {editar && sel.length > 0 && (
        <div className="cartao form" style={{ position: 'sticky', bottom: 10, boxShadow: '0 6px 24px rgba(0,0,0,.12)' }}>
          <div className="secao" style={{ marginTop: 0 }}>{sel.length} recebimento(s) marcado(s) · bruto {reais(bruto)}</div>
          <Campo rotulo="Valor que caiu na conta (R$)"><input inputMode="decimal" value={recebido} onChange={(e) => { setRecebido(e.target.value); setAceitar(false); }} placeholder={((bruto - previsto) / 100).toFixed(2).replace('.', ',')} autoFocus /></Campo>
          <Campo rotulo="Data do depósito" ajuda="Em branco = hoje"><input type="date" value={recebidoEm} onChange={(e) => setRecebidoEm(e.target.value)} /></Campo>
          <Campo rotulo="Conta onde caiu" className="l2">
            <select value={conta} onChange={(e) => setContaId(e.target.value)}>
              <option value="">Escolha a conta…</option>
              {contasDaEmpresa.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          </Campo>
          <div className="l4" style={{ fontSize: 14 }}>
            {previsto > 0 && <div className="muted" style={{ fontSize: 13 }}>Pelas taxas cadastradas deve cair <b>{reais(bruto - previsto)}</b> (taxa prevista {reais(previsto)}).{' '}<button type="button" className="botao claro pequeno" onClick={() => setRecebido(((bruto - previsto) / 100).toFixed(2).replace('.', ','))}>Usar este valor</button></div>}
            {!valor ? <span className="muted">Digite o valor depositado; a diferença vira a taxa da maquininha (e substitui a prevista).</span>
              : taxa < 0 ? <span style={{ color: 'var(--erro)' }}>Caiu {reais(-taxa)} a mais do que o marcado. Falta marcar algum recebimento?</span>
              : <>Taxa da maquininha: <b>{reais(taxa)}</b> ({pct(Math.round((taxa * 10000) / bruto))} do bruto){taxa === 0 ? ' · sem taxa' : ' · será lançada como despesa paga'}</>}
          </div>
          {conciliar.error && <div className="l4"><Erro erro={conciliar.error} /></div>}
          {pedeConfirmacao && <label className="check l4"><input type="checkbox" checked={aceitar} onChange={(e) => setAceitar(e.target.checked)} /> Conferi: a diferença está certa (taxa de antecipação, aluguel da máquina descontado etc.)</label>}
          <div className="l4 flex" style={{ gap: 8 }}>
            <button className="botao" disabled={conciliar.isPending || !valor || taxa < 0 || !conta} onClick={() => conciliar.mutate()}>Conciliar e dar baixa</button>
            <button className="botao claro" onClick={() => setMarcados(new Set())}>Limpar</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** PagBank: o sistema lê o extrato da maquininha e baixa sozinho; aqui ficam os pagamentos que ele não conseguiu casar. */
function ExtratoPagbank({ itens }: { itens: Item[] }) {
  const qc = useQueryClient();
  const bancos = useQuery({ queryKey: ['bancos-cobranca'], queryFn: () => api<{ edi: boolean }>('/financeiro/bancos-cobranca') });
  const [de, setDe] = useState('');
  const [ate, setAte] = useState('');
  const mov = useQuery({ queryKey: ['pagbank-mov'], queryFn: () => api<{ m: any; titulo: string | null }[]>('/financeiro/pagbank/movimentos?status=pendente'), enabled: !!bancos.data?.edi });
  const [escolha, setEscolha] = useState<Record<string, string>>({});
  const sync = useMutation({
    mutationFn: () => api<{ dias: number; movimentos: number; conciliados: number; pendentes: number }>('/financeiro/pagbank/sincronizar', { corpo: { de: de || undefined, ate: ate || undefined } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pagbank-mov'] }); qc.invalidateQueries({ queryKey: ['cartao'] }); qc.invalidateQueries({ queryKey: ['titulos'] }); },
  });
  const casar = useMutation({
    mutationFn: (d: { id: string; tituloId: string | null }) => api(`/financeiro/pagbank/movimentos/${encodeURIComponent(d.id)}/casar`, { corpo: { tituloId: d.tituloId } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pagbank-mov'] }); qc.invalidateQueries({ queryKey: ['cartao'] }); qc.invalidateQueries({ queryKey: ['titulos'] }); },
  });
  if (!bancos.data?.edi) return null;
  const pend = mov.data ?? [];
  return (
    <div className="cartao coluna" style={{ gap: 8 }}>
      <div className="flex entre" style={{ flexWrap: 'wrap', gap: 8 }}>
        <b>PagBank: conciliação automática</b>
        <span className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="date" value={de} onChange={(e) => setDe(e.target.value)} aria-label="De" style={{ maxWidth: 150 }} />
          <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Até" style={{ maxWidth: 150 }} />
          {pode('financeiro', 'editar') && <button className="botao pequeno" disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? 'Buscando…' : 'Buscar no PagBank agora'}</button>}
        </span>
      </div>
      <div className="muted" style={{ fontSize: 13 }}>A cada 4 horas o sistema lê o extrato da maquininha (até ontem) e baixa sozinho cada cartão a receber que bate em data da venda, parcela e valor, lançando a taxa como despesa. Em branco, busca os últimos 5 dias.</div>
      {sync.data && <div className="aviso ok">{sync.data.dias} dia(s) lido(s): {sync.data.movimentos} pagamento(s) novo(s), {sync.data.conciliados} baixado(s) sozinho(s){sync.data.pendentes ? `, ${sync.data.pendentes} para conferir abaixo` : ''}.</div>}
      {(sync.error || casar.error) && <Erro erro={sync.error ?? casar.error} />}
      {pend.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabela">
            <thead><tr><th>Caiu em</th><th>Venda</th><th>Forma</th><th>Parcela</th><th className="num">Bruto</th><th className="num">Líquido</th><th>Casar com</th><th /></tr></thead>
            <tbody>
              {pend.map(({ m }) => {
                const sugest = itens.filter((t) => Math.abs(t.valor - m.bruto) <= 1);
                return (
                  <tr key={m.id}>
                    <td>{data(m.data)}</td>
                    <td>{m.dataVenda ? data(m.dataVenda) : '—'}</td>
                    <td>{FORMA[m.meio] ?? m.meio}</td>
                    <td>{m.parcela}/{m.totalParcelas}</td>
                    <td className="num">{reais(m.bruto)}</td>
                    <td className="num">{reais(m.liquido)}</td>
                    <td>
                      <select value={escolha[m.id] ?? ''} onChange={(e) => setEscolha({ ...escolha, [m.id]: e.target.value })} style={{ maxWidth: 260 }}>
                        <option value="">{sugest.length ? 'Escolha o recebimento…' : 'Nenhum de mesmo valor'}</option>
                        {(sugest.length ? sugest : itens).slice(0, 80).map((t) => <option key={t.id} value={t.id}>{data(t.vencimento)} · {t.descricao} · {reais(t.valor)}</option>)}
                      </select>
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {pode('financeiro', 'editar') && <>
                        <button className="botao pequeno" disabled={!escolha[m.id] || casar.isPending} onClick={() => casar.mutate({ id: m.id, tituloId: escolha[m.id] })}>Baixar</button>{' '}
                        <button className="botao claro pequeno" disabled={casar.isPending} onClick={() => casar.mutate({ id: m.id, tituloId: null })} title="Não é de venda do sistema (ex.: venda antiga do Jueri)">Ignorar</button>
                      </>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
