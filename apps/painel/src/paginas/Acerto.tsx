import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ErroApi } from '../api';
import { centavosParaTexto, data, paraCentavos, pct, reais, telefone } from '../formato';
import { Campo, Carregando, Erro, Topo } from '../componentes/ui';
import { BuscaPeca, type PecaSugerida } from '../componentes/BuscaPeca';
import { FotoPeca, LinhaFiltro, PecaBipada, useFiltroColunas } from '../componentes/Peca';
import { FalarNoWhatsapp } from '../componentes/FalarNoWhatsapp';
import { AvisoRascunho, apagarRascunho, usarRascunho } from '../componentes/rascunho';

type RascunhoAcerto = { itens: Record<string, [number, number, number]>; op: Record<string, unknown>; comissao: string; frete: string; bipagem: boolean };

interface Linha { produtoId: string; codigoBarras: string; referencia: string; descricao: string; foto?: string | null; preco: number; custo: number; naMaleta: number; vendida: number; devolvida: number; perdida: number }

const COLUNAS = { referencia: (l: Linha) => `${l.referencia} ${l.codigoBarras}`, descricao: (l: Linha) => l.descricao, preco: (l: Linha) => l.preco / 100, naMaleta: (l: Linha) => l.naMaleta, vendida: (l: Linha) => l.vendida, devolvida: (l: Linha) => l.devolvida, perdida: (l: Linha) => l.perdida };
const NUMERICAS = ['preco', 'naMaleta', 'vendida', 'devolvida', 'perdida'];

export function Acerto() {
  const { id } = useParams();
  const navegar = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['maleta', id], queryFn: () => api<any>(`/maletas/${id}`) });
  // Acerto reaberto para corrigir: começa com o que estava lançado nele.
  const reaberto = useQuery({ queryKey: ['maleta', id, 'acerto-reaberto'], queryFn: () => api<{ itens: Record<string, { vendida: number; devolvida: number; perdida: number }> | null; data?: string; motivo?: string; forma?: string; modalidade?: string; parcial?: boolean; parcelas?: number; frete?: number }>(`/maletas/${id}/acerto-reaberto`) });
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [bipagem, setBipagem] = useState(true);
  const [avisoBip, setAvisoBip] = useState<string | null>(null);
  const [ultimaBip, setUltimaBip] = useState<{ peca: Linha | null; ok: boolean; texto: string } | null>(null);
  const [op, setOp] = useState({ forma: 'avista' as 'avista' | 'prazo', modalidade: 'presencial', parcial: false, parcelas: 1, primeiroVencimento: '', formaPagamento: 'pix', usarCredito: true, dispensarAtraso: false });
  const [comissaoTexto, setComissaoTexto] = useState('');
  const [freteTexto, setFreteTexto] = useState('');
  const leitor = useRef<HTMLInputElement>(null);
  // Saiu da tela no meio do acerto? Ao voltar, as peças bipadas e as opções estão como estavam.
  const chaveRascunho = `acerto.${id}`;
  const [rascunho, setRascunho, rRasc] = usarRascunho<RascunhoAcerto | null>(chaveRascunho, null, (v) => !v);
  const base = useRef<string | null>(null);
  const pularResetBipagem = useRef(false);
  const instantaneo = (ls: Linha[], o: typeof op, c: string, f: string, b: boolean): RascunhoAcerto => ({ itens: Object.fromEntries(ls.map((l) => [l.produtoId, [l.vendida, l.devolvida, l.perdida]])), op: o, comissao: c, frete: f, bipagem: b });

  // Conferência de volta feita depois do último acerto: o acerto começa com ela.
  const conf = useMemo(() => {
    const d = q.data;
    if (!d) return null;
    const ultimoAcerto = d.acertos?.at(-1)?.criadoEm ?? '';
    return [...(d.conferencias ?? [])].reverse().find((c: any) => c.tipo === 'volta' && c.criadoEm > ultimoAcerto) ?? null;
  }, [q.data]);

  const ehReaberto = !!reaberto.data?.itens && !conf;
  useEffect(() => {
    if (!q.data || reaberto.isLoading) return;
    if (ehReaberto) {
      const ant = reaberto.data!.itens!;
      setBipagem(false);
      setLinhas(
        q.data.itens
          .filter((i: any) => i.naMaleta > 0)
          .map((i: any) => {
            const a = ant[i.produtoId];
            if (!a) return { ...i, vendida: i.naMaleta, devolvida: 0, perdida: 0 }; // peça incluída depois: começa como vendida
            const devolvida = Math.min(i.naMaleta, a.devolvida);
            const perdida = Math.min(i.naMaleta - devolvida, a.perdida);
            return { ...i, devolvida, perdida, vendida: Math.max(0, i.naMaleta - devolvida - perdida) };
          }),
      );
      const r = reaberto.data!;
      setOp((o) => ({ ...o, ...(r.forma === 'avista' || r.forma === 'prazo' ? { forma: r.forma } : {}), ...(r.modalidade ? { modalidade: r.modalidade } : {}), parcial: !!r.parcial, parcelas: Math.max(1, r.parcelas ?? 1) }));
      if (r.frete) setFreteTexto(centavosParaTexto(r.frete));
      return;
    }
    if (conf) {
      const porProduto = new Map<string, any>(conf.itens.map((i: any) => [i.produtoId, i]));
      const temPre = !!q.data.prebaixaEm;
      setBipagem(false);
      setLinhas(
        q.data.itens
          .filter((i: any) => i.naMaleta > 0)
          .map((i: any) => {
            const c = porProduto.get(i.produtoId);
            const devolvida = Math.min(i.naMaleta, c?.conferido ?? 0);
            const falta = temPre && c ? Math.max(0, Math.min(c.esperado, i.naMaleta) - devolvida) : 0;
            const perdida = conf.tratamento === 'cobrar' ? falta : 0;
            const pendente = conf.tratamento === 'investigar' ? falta : 0;
            return { ...i, devolvida, perdida, vendida: Math.max(0, i.naMaleta - devolvida - perdida - pendente) };
          }),
      );
      if (conf.tratamento === 'investigar' && conf.faltando > 0) setOp((o) => ({ ...o, parcial: true }));
      return;
    }
    const temPre = !!q.data.prebaixaEm;
    setLinhas(
      q.data.itens
        .filter((i: any) => i.naMaleta > 0)
        .map((i: any) => {
          // Com bipagem: começa tudo como vendido e cada peça bipada vira devolvida.
          // Sem bipagem: usa a pré-baixa da representante, se houver.
          const vendida = temPre && i.prebaixaVendida != null ? Math.min(i.prebaixaVendida, i.naMaleta) : i.naMaleta;
          return { ...i, vendida, devolvida: i.naMaleta - vendida, perdida: 0 };
        }),
    );
    if (temPre) setBipagem(false);
  }, [q.data, reaberto.isLoading, ehReaberto]);

  // Depois de montar a lista: aplica o rascunho (se houver) e guarda a "foto" inicial para saber se mexeram.
  const aplicado = useRef(false);
  useEffect(() => {
    if (aplicado.current || !linhas.length) return;
    aplicado.current = true;
    const r = rascunho;
    if (r) {
      pularResetBipagem.current = true;
      setLinhas((ls) => ls.map((l) => {
        const x = r.itens[l.produtoId];
        if (!x) return l;
        const devolvida = Math.min(l.naMaleta, x[1]);
        const perdida = Math.min(l.naMaleta - devolvida, x[2]);
        return { ...l, devolvida, perdida, vendida: Math.max(0, Math.min(x[0], l.naMaleta - devolvida - perdida)) };
      }));
      setOp((o) => ({ ...o, ...(r.op as Partial<typeof o>) }));
      setComissaoTexto(r.comissao);
      setFreteTexto(r.frete);
      setBipagem(r.bipagem);
    } else {
      base.current = JSON.stringify(instantaneo(linhas, op, comissaoTexto, freteTexto, bipagem));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linhas]);
  // Guarda o que mudou em relação à lista inicial.
  useEffect(() => {
    if (!aplicado.current || !linhas.length) return;
    const atual = instantaneo(linhas, op, comissaoTexto, freteTexto, bipagem);
    if (base.current && JSON.stringify(atual) === base.current) setRascunho(null);
    else setRascunho(atual);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linhas, op, comissaoTexto, freteTexto, bipagem]);

  useEffect(() => {
    if (pularResetBipagem.current) { pularResetBipagem.current = false; return; }
    if (bipagem && !conf && !ehReaberto) setLinhas((ls) => ls.map((l) => ({ ...l, vendida: l.naMaleta - l.perdida, devolvida: 0 })));
  }, [bipagem, conf]);

  const tabela = useFiltroColunas(linhas, COLUNAS, NUMERICAS);
  const opcoes: PecaSugerida[] = useMemo(() => linhas.map((l) => ({ produtoId: l.produtoId, codigoBarras: l.codigoBarras ?? l.referencia, referencia: l.referencia, descricao: l.descricao, foto: l.foto, preco: l.preco, quantidade: l.naMaleta - l.devolvida - l.perdida })), [linhas]);

  function bipar(c: string) {
    if (!c) return;
    const l = linhas.find((x) => x.codigoBarras === c || x.referencia === c);
    if (!l) { setUltimaBip({ peca: null, ok: false, texto: `Peça ${c} não é desta maleta.` }); return setAvisoBip(`Peça ${c} não é desta maleta.`); }
    if (l.devolvida + l.perdida >= l.naMaleta) { setUltimaBip({ peca: l, ok: false, texto: `Todas as unidades já foram conferidas.` }); return setAvisoBip(`Todas as unidades de ${l.descricao} já foram conferidas.`); }
    setLinhas(linhas.map((x) => (x === l ? { ...x, devolvida: x.devolvida + 1, vendida: x.vendida - 1 } : x)));
    setUltimaBip({ peca: l, ok: true, texto: `Devolvida (${l.devolvida + 1} de ${l.naMaleta}). Confira a foto com a etiqueta.` });
    setAvisoBip(`Devolvida: ${l.descricao}`);
    leitor.current?.focus();
  }

  function mudar(l: Linha, campo: 'vendida' | 'devolvida' | 'perdida', valor: number) {
    const v = Math.max(0, Math.min(l.naMaleta, Math.floor(valor) || 0));
    setLinhas(linhas.map((x) => {
      if (x !== l) return x;
      const n = { ...x, [campo]: v };
      // Sem acerto parcial, mantém a soma igual ao que está na maleta, ajustando "vendida".
      if (!op.parcial && campo !== 'vendida') n.vendida = Math.max(0, x.naMaleta - n.devolvida - n.perdida);
      return n;
    }));
  }

  const corpo = useMemo(
    () => ({ ...op, comissaoPb: comissaoTexto.trim() && !Number.isNaN(Number(comissaoTexto.replace(',', '.'))) ? Math.round(Number(comissaoTexto.replace(',', '.')) * 100) : null, primeiroVencimento: op.primeiroVencimento || undefined, frete: Math.max(0, paraCentavos(freteTexto || '0') || 0), pagoAgora: false, itens: linhas.map(({ produtoId, vendida, devolvida, perdida }) => ({ produtoId, vendida, devolvida, perdida })) }),
    [op, linhas, comissaoTexto, freteTexto],
  );
  const sim = useQuery({ queryKey: ['simular', id, corpo], queryFn: () => api<any>(`/maletas/${id}/simular-acerto`, { corpo }), enabled: linhas.length > 0, placeholderData: (p) => p, retry: false });
  // Mais de uma forma de pagamento: a última linha fica com o que falta para fechar o total.
  const [dividir, setDividir] = useState(false);
  const [divisao, setDivisao] = useState<{ forma: string; valorTexto: string; parcelas: number; venc: string; pago: boolean }[]>([
    { forma: 'pix', valorTexto: '', parcelas: 1, venc: '', pago: false },
    { forma: 'boleto', valorTexto: '', parcelas: 1, venc: '', pago: false },
  ]);
  const totalAPagar: number = sim.data?.resultado?.totalAPagar ?? 0;
  const valoresDivisao = divisao.map((l, i) => (i < divisao.length - 1 ? Math.max(0, paraCentavos(l.valorTexto || '0') || 0) : 0));
  valoresDivisao[divisao.length - 1] = totalAPagar - valoresDivisao.slice(0, -1).reduce((a, b) => a + b, 0);
  const divisaoOk = !dividir || (valoresDivisao.every((v) => v > 0) && totalAPagar > 0);
  const corpoFechar = dividir && totalAPagar > 0
    ? { ...corpo, pagamentos: divisao.map((l, i) => ({ formaPagamento: l.forma, valor: valoresDivisao[i], parcelas: op.forma === 'avista' ? 1 : l.parcelas, primeiroVencimento: l.venc || undefined, pagoAgora: l.pago && (op.forma === 'avista' || l.parcelas === 1) })) }
    : corpo;
  const fechar = useMutation({
    mutationFn: () => api<any>(`/maletas/${id}/acerto`, { corpo: corpoFechar }),
    onSuccess: () => {
      // A simulação não vale mais depois de fechar: remove em vez de recalcular.
      qc.removeQueries({ queryKey: ['simular', id] });
      apagarRascunho(chaveRascunho);
      // Depois de fechar, vai direto receber: baixa (Pix, dinheiro, cartão) ou gerar Pix/boleto.
      navegar(`/maletas/${id}?receber=1&avisar=acerto`);
      qc.invalidateQueries({ predicate: (x) => x.queryKey[0] !== 'simular' });
    },
  });

  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const m = q.data;
  if (m.status !== 'aberta') return <div className="aviso alerta">Esta maleta está {m.status}.</div>;
  const r = sim.data?.resultado;
  const faltando = linhas.reduce((a, l) => a + (l.naMaleta - l.vendida - l.devolvida - l.perdida), 0);

  return (
    <>
      <Topo eb={`Acerto · Maleta nº ${m.numero}`} titulo={m.representante} sub={<>{m.telefone && <>{telefone(m.telefone)} <FalarNoWhatsapp nome={m.representante} telefone={m.telefone} /> · </>}Acerto até {data(m.dataLimite)}{m.diasAtraso > 0 && <> · <span className="etiqueta erro">{m.diasAtraso} dias de atraso</span></>}</>} />
      <AvisoRascunho em={rRasc.restaurado} descartar={() => { rRasc.descartar(); base.current = null; window.location.reload(); }} texto="Continuando o acerto de onde parou" />
      {ehReaberto && (
        <div className="aviso" style={{ marginBottom: 12 }}>
          <b>Acerto reaberto para corrigir.</b> As peças já vêm como estavam no acerto{reaberto.data?.data ? ` de ${data(reaberto.data.data)}` : ''}{reaberto.data?.motivo ? ` (motivo: ${reaberto.data.motivo})` : ''}.
          Mude só o que estava errado — ex.: a peça que voltou, de "Vendida" para "Devolvida" — e finalize o acerto de novo.
        </div>
      )}
      <div className="grade lado-a-lado" style={{ gridTemplateColumns: '1fr 380px', alignItems: 'start' }}>
        <div className="coluna">
          <div className="cartao coluna">
            <div className="flex entre">
              <h3>1. Conferência das peças</h3>
              <label className="check"><input type="checkbox" checked={bipagem} onChange={(e) => setBipagem(e.target.checked)} /> Conferir devolução bipando</label>
            </div>
            {bipagem ? (
              <>
                <p className="muted">Bipe cada peça que a representante devolveu. O que não for bipado conta como vendido. Peça perdida ou quebrada: marque na coluna “Perdida”.</p>
                <BuscaPeca entradaRef={leitor} botao="Devolver" placeholder="Bipe a peça devolvida ou digite o nome (peça sem etiqueta)" opcoes={opcoes} aoCodigo={bipar} aoEscolher={(p) => bipar(p.codigoBarras)} />
                {avisoBip && <div className="muted">{avisoBip}</div>}
              </>
            ) : conf ? (
              <div className="aviso">Quantidades preenchidas com a conferência de volta de {conf.conferidoPor ?? '—'} ({conf.conferidas} peça(s) voltaram{conf.faltando ? `; faltaram ${conf.faltando}: ${conf.tratamento === 'cobrar' ? 'cobradas pelo custo' : conf.tratamento === 'investigar' ? 'ficam na maleta para investigar' : 'confira'}` : ''}). Confira antes de fechar.</div>
            ) : m.prebaixaEm ? (
              <div className="aviso alerta">Quantidades preenchidas com a pré-baixa informada pela representante. Confira antes de fechar.</div>
            ) : null}
            <table className="tabela">
              <thead>
                <tr><th></th><th>Ref.</th><th>Descrição</th><th className="num">Preço</th><th className="num">Na maleta</th><th className="num">Vendida</th><th className="num">Devolvida</th><th className="num">Perdida</th></tr>
                {linhas.length > 1 && <LinhaFiltro celulas={[null, 'referencia', 'descricao', 'preco', 'naMaleta', 'vendida', 'devolvida', 'perdida']} numericas={NUMERICAS} filtro={tabela.filtro} setFiltro={tabela.setFiltro} ordem={tabela.ordem} ordenar={tabela.ordenar} />}
              </thead>
              <tbody>
                {tabela.filtrados.map((l) => (
                  <tr key={l.produtoId}>
                    <td><FotoPeca src={l.foto} alt={l.descricao} /></td>
                    <td>{l.referencia}</td>
                    <td>{l.descricao}</td>
                    <td className="num">{reais(l.preco)}</td>
                    <td className="num">{l.naMaleta}</td>
                    <td className="num">{op.parcial ? <input type="number" min={0} value={l.vendida} onChange={(e) => mudar(l, 'vendida', Number(e.target.value))} /> : <b>{l.vendida}</b>}</td>
                    <td className="num"><input type="number" min={0} value={l.devolvida} onChange={(e) => mudar(l, 'devolvida', Number(e.target.value))} /></td>
                    <td className="num"><input type="number" min={0} value={l.perdida} onChange={(e) => mudar(l, 'perdida', Number(e.target.value))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="coluna" style={{ position: 'sticky', top: 20, maxHeight: 'calc(100vh - 40px)', overflowY: 'auto' }}>
          {bipagem && <PecaBipada peca={ultimaBip?.peca ?? null} situacao={ultimaBip ? { texto: ultimaBip.texto, ok: ultimaBip.ok } : null} />}
          <div className="cartao">
            <h3 style={{ marginBottom: 10 }}>2. Conta do acerto</h3>
            {sim.error ? <Erro erro={sim.error} /> : !r ? <p className="muted">Calculando…</p> : (
              <>
                <div className="resumo-linha"><span>Vendido ({r.pecas.vendidas} peças · {pct(r.percentualVendidoPb)})</span><b>{reais(r.totalVendido)}</b></div>
                <div className="resumo-linha"><span>Comissão {op.forma === 'avista' ? 'à vista' : 'a prazo'} ({pct(r.comissaoPb)})</span><span className="menos">− {reais(r.comissao)}</span></div>
                {r.perdidas > 0 && <div className="resumo-linha"><span>Peças perdidas ({r.pecas.perdidas}) pelo {sim.data.regras.perdidaPeloCusto ? 'custo' : 'preço'}</span><span className="mais">+ {reais(r.perdidas)}</span></div>}
                {r.multa > 0 && <div className="resumo-linha"><span>Multa por atraso ({r.diasAtraso} dias)</span><span className="mais">+ {reais(r.multa)}</span></div>}
                {r.juros > 0 && <div className="resumo-linha"><span>Juros</span><span className="mais">+ {reais(r.juros)}</span></div>}
                {r.frete > 0 && <div className="resumo-linha"><span>Frete</span><span className="mais">+ {reais(r.frete)}</span></div>}
                {r.creditoUsado > 0 && <div className="resumo-linha"><span>Créditos usados</span><span className="menos">− {reais(r.creditoUsado)}</span></div>}
                <div className="resumo-linha total"><span>A pagar</span><span>{reais(r.totalAPagar)}</span></div>
                {sim.data.parcelas.length > 1 && sim.data.parcelas.map((p: any) => <div key={p.numero} className="resumo-linha"><span className="muted">{p.numero}ª parcela · {data(p.vencimento)}</span><span>{reais(p.valor)}</span></div>)}
                <p className="muted" style={{ marginTop: 10 }}>Devolvidas: {r.pecas.devolvidas} peças{r.pecas.continuam ? ` · continuam na maleta: ${r.pecas.continuam}` : ''}</p>
                <p className="muted">Limite: {reais(sim.data.limiteAtual)} → <b>{reais(sim.data.limiteNovo)}</b>. {sim.data.motivoLimite}</p>
              </>
            )}
          </div>
          {faltando > 0 && !op.parcial && <div className="aviso alerta">{faltando} peça(s) sem destino. Marque como vendida, devolvida ou perdida, ou faça acerto parcial.</div>}
          {fechar.error && <Erro erro={fechar.error} />}
          {dividir && !divisaoOk && <div className="aviso alerta">Confira as formas de pagamento: cada uma precisa de um valor maior que zero, e juntas pagam {reais(totalAPagar)}.</div>}
          <button className="botao" disabled={!r || fechar.isPending || (faltando > 0 && !op.parcial) || sim.error instanceof ErroApi || !divisaoOk} onClick={() => fechar.mutate()}>
            {fechar.isPending ? 'Fechando…' : op.parcial ? 'Registrar acerto parcial' : 'Fechar acerto'}
          </button>
          <p className="muted">Ao fechar: as devolvidas voltam ao estoque, as vendidas e perdidas saem, os títulos são gerados no financeiro e o limite é atualizado.</p>
          <div className="cartao form" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="secao" style={{ gridColumn: "1 / -1" }}>3. Pagamento</div>
            <Campo rotulo="Forma" ajuda="Define a comissão (à vista ou a prazo)"><select value={op.forma} onChange={(e) => setOp({ ...op, forma: e.target.value as 'avista', parcelas: e.target.value === 'avista' ? 1 : op.parcelas })}><option value="avista">À vista</option><option value="prazo">A prazo</option></select></Campo>
            <div className="campo l2"><label className="check"><input type="checkbox" checked={dividir} onChange={(e) => setDividir(e.target.checked)} /> Mais de uma forma de pagamento (ex.: parte no Pix, parte no boleto)</label></div>
            {!dividir ? (
              <>
                <Campo rotulo="Meio"><select value={op.formaPagamento} onChange={(e) => setOp({ ...op, formaPagamento: e.target.value })}><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option><option value="boleto">Boleto</option><option value="cartao">Cartão</option></select></Campo>
                <Campo rotulo="Parcelas"><select value={op.parcelas} disabled={op.forma === 'avista'} onChange={(e) => setOp({ ...op, parcelas: Number(e.target.value) })}>{Array.from({ length: sim.data?.regras?.parcelasMaximas ?? 3 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}x</option>)}</select></Campo>
                <Campo rotulo="1º vencimento"><input type="date" value={op.primeiroVencimento} onChange={(e) => setOp({ ...op, primeiroVencimento: e.target.value })} /></Campo>
              </>
            ) : (
              <div className="l2 coluna" style={{ gap: 8 }}>
                {divisao.map((l, i) => {
                  const ultima = i === divisao.length - 1;
                  const muda = (n: Partial<typeof l>) => setDivisao(divisao.map((x, k) => (k === i ? { ...x, ...n } : x)));
                  return (
                    <div key={i} style={{ border: '1px solid var(--linha)', borderRadius: 8, padding: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 6, alignItems: 'end' }}>
                      <Campo rotulo={`Forma ${i + 1}`}><select value={l.forma} onChange={(e) => muda({ forma: e.target.value })}><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option><option value="boleto">Boleto</option><option value="cartao">Cartão</option></select></Campo>
                      <Campo rotulo="Valor (R$)" ajuda={ultima ? 'O que falta' : undefined}>{ultima ? <input value={(valoresDivisao[i] / 100).toFixed(2).replace('.', ',')} readOnly style={{ background: 'var(--fundo-suave, #f4efe8)' }} /> : <input value={l.valorTexto} onChange={(e) => muda({ valorTexto: e.target.value })} inputMode="decimal" placeholder="0,00" />}</Campo>
                      <Campo rotulo="Parcelas"><select value={op.forma === 'avista' ? 1 : l.parcelas} disabled={op.forma === 'avista'} onChange={(e) => muda({ parcelas: Number(e.target.value) })}>{Array.from({ length: sim.data?.regras?.parcelasMaximas ?? 3 }, (_, k) => <option key={k + 1} value={k + 1}>{k + 1}x</option>)}</select></Campo>
                      <Campo rotulo="1º vencimento"><input type="date" value={l.venc} onChange={(e) => muda({ venc: e.target.value })} /></Campo>
                      {(op.forma === 'avista' || l.parcelas === 1) && l.forma !== 'boleto' && <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={l.pago} onChange={(e) => muda({ pago: e.target.checked })} /> Já recebido</label>}
                      {divisao.length > 2 && <button type="button" className="botao claro pequeno" onClick={() => setDivisao(divisao.filter((_, k) => k !== i))}>Tirar</button>}
                    </div>
                  );
                })}
                {divisao.length < 6 && <button type="button" className="botao claro pequeno" style={{ alignSelf: 'flex-start' }} onClick={() => setDivisao([...divisao.slice(0, -1), { forma: 'dinheiro', valorTexto: '', parcelas: 1, venc: '', pago: false }, divisao[divisao.length - 1]])}>+ Outra forma</button>}
                <span className="muted" style={{ fontSize: 12 }}>Total do acerto: {reais(totalAPagar)}. Cada forma vira sua própria parcela no financeiro; as de boleto já saem com o boleto emitido.</span>
              </div>
            )}
            <Campo rotulo="Modalidade"><select value={op.modalidade} onChange={(e) => setOp({ ...op, modalidade: e.target.value })}><option value="presencial">Presencial</option><option value="video">Por vídeo</option><option value="envio">Por envio</option></select></Campo>
            <div className="campo l2"><label>&nbsp;</label>
              <div className="flex" style={{ flexWrap: 'wrap' }}>
                <label className="check"><input type="checkbox" checked={op.usarCredito} onChange={(e) => setOp({ ...op, usarCredito: e.target.checked })} /> Usar créditos</label>
                <label className="check"><input type="checkbox" checked={op.parcial} onChange={(e) => setOp({ ...op, parcial: e.target.checked })} /> Acerto parcial</label>
              </div>
            </div>
            <Campo rotulo="Comissão combinada (%)" ajuda={`Só para este acerto. Vazio = a da ficha/regra${sim.data?.resultado ? ` (${pct(sim.data.resultado.comissaoPb)})` : ''}`}><input value={comissaoTexto} onChange={(e) => setComissaoTexto(e.target.value)} inputMode="decimal" placeholder="Ex.: 35" /></Campo>
            <Campo rotulo="Frete (R$)" ajuda="Custo do envio ou da retirada da maleta. Soma no que a consultora paga."><input value={freteTexto} onChange={(e) => setFreteTexto(e.target.value)} inputMode="decimal" placeholder="0,00" /></Campo>
            {m.diasAtraso > 0 && (
              <div className="campo l2"><label>&nbsp;</label>
                <label className="check"><input type="checkbox" checked={op.dispensarAtraso} onChange={(e) => setOp({ ...op, dispensarAtraso: e.target.checked })} /> Atraso combinado: não cobrar multa e juros (e não baixar o limite)</label>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
