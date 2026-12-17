import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { reais } from '../formato';
import { Campo, Erro, Topo } from '../componentes/ui';
import { Leitor, type ItemLido } from '../componentes/Leitor';
import { usarIa } from '../componentes/ia';
import { paraCentavos } from '../formato';
import { AvisoRascunho, apagarRascunho, usarRascunho } from '../componentes/rascunho';
import { SeloPagamento, usarSituacaoPagamento } from '../componentes/SeloPagamento';

interface Situacao {
  representante: { id: string; nome: string; status: string; modeloTrabalho: string | null };
  limite: number; emMaletas: number; creditoLivre: number; maletasAbertas: number; maiorAtrasoDias: number; titulosVencidos: number; saldoCredito: number; bloqueado: boolean; motivoBloqueio: string | null;
}

export function NovaMaleta() {
  const [params] = useSearchParams();
  const navegar = useNavigate();
  // Saiu da tela no meio da montagem? Ao voltar, a lista e a representante estão como estavam.
  const chaveRascunho = `nova-maleta${params.get('pedido') ? `.pedido.${params.get('pedido')}` : params.get('representante') ? `.rep.${params.get('representante')}` : ''}`;
  const [itens, setItens, rItens] = usarRascunho<ItemLido[]>(`${chaveRascunho}.itens`, []);
  // Os dados do pedido só ficam guardados junto com as peças (sem peça, a próxima montagem começa limpa).
  const [cab, setCab, rCab] = usarRascunho(`${chaveRascunho}.dados`, { repId: params.get('representante') ?? '', origemId: '', entrega: 'retirada' as 'retirada' | 'envio', obs: '' }, () => itens.length === 0);
  const { repId, origemId, entrega, obs } = cab;
  const setRepId = (v: string) => setCab((c) => ({ ...c, repId: v }));
  const setOrigemId = (v: string) => setCab((c) => ({ ...c, origemId: v }));
  const setEntrega = (v: 'retirada' | 'envio') => setCab((c) => ({ ...c, entrega: v }));
  const setObs = (v: string) => setCab((c) => ({ ...c, obs: v }));
  const [buscaRep, setBuscaRep] = useState('');
  const descartarRascunho = () => { rItens.descartar(); rCab.descartar(); };
  const [excecao, setExcecao] = useState(false);
  const pagamento = usarSituacaoPagamento(repId || null);
  const pendente = pagamento.data?.situacao === 'pendente';
  const [liberacao, setLiberacao] = useState<{ email: string; senha: string; motivo: string } | null>(null);
  const [pedindoLiberacao, setPedindoLiberacao] = useState(false);
  useEffect(() => setLiberacao(null), [repId]);
  const travado = pendente && !liberacao;

  const reps = useQuery({ queryKey: ['reps-ativas', buscaRep], queryFn: () => api<{ itens: any[] }>(`/pessoas?tipo=representante&status=ativo&busca=${encodeURIComponent(buscaRep)}`) });
  const locais = useQuery({ queryKey: ['locais'], queryFn: () => api<any[]>('/estoque/locais') });
  const sit = useQuery({ queryKey: ['situacao', repId], queryFn: () => api<Situacao>(`/maletas/situacao/${repId}`), enabled: !!repId });
  // Veio de "Solicitações das representantes": as peças que ela escolheu entram na lista (dá para ajustar).
  const pedidoId = params.get('pedido');
  const doPedido = useQuery({ queryKey: ['pedido-pecas', pedidoId, params.get('separadas')], queryFn: () => api<{ numero: number; status: string; observacao: string | null; pecas: ItemLido[]; indisponiveis: number; totalPedido: number }>(`/portal/admin/pedidos/${pedidoId}/pecas${params.get('separadas') ? '?separadas=1' : ''}`), enabled: !!pedidoId });
  // O pedido inteiro (não só as separadas), para saber se a maleta cobriu tudo o que ela pediu.
  const pedidoTodo = useQuery({ queryKey: ['pedido-pecas', pedidoId, 'todas'], queryFn: () => api<{ status: string; pecas: ItemLido[] }>(`/portal/admin/pedidos/${pedidoId}/pecas`), enabled: !!pedidoId });
  const [fecharPedido, setFecharPedido] = useState<boolean | null>(null);
  const [pedidoCarregado, setPedidoCarregado] = useState(false);
  useEffect(() => {
    if (doPedido.data && !pedidoCarregado) {
      if (!rItens.restaurado) setItens(doPedido.data.pecas);
      setPedidoCarregado(true);
    }
  }, [doPedido.data, pedidoCarregado]);
  useEffect(() => {
    if (!origemId && locais.data?.length) setOrigemId(locais.data.find((l) => l.tipo === 'deposito')?.id ?? locais.data[0].id);
  }, [locais.data, origemId]);

  // Sugestão da IA: escolhe as peças pelo que a representante vende e pelo que tem no estoque de saída.
  const ia = usarIa();
  const [alvo, setAlvo] = useState('');
  const [pedido, setPedido] = useState('');
  const sugerir = useMutation({
    mutationFn: () => api<{ itens: ItemLido[]; total: number; pecas: number; alvo: number; resumo: string; semHistorico: boolean }>('/ia/sugerir-maleta', { corpo: { representanteId: repId, origemId, ...(paraCentavos(alvo) > 0 ? { valorAlvo: paraCentavos(alvo) } : {}), ...(pedido.trim() ? { pedido: pedido.trim() } : {}) } }),
    onSuccess: (r) => setItens(r.itens),
  });

  const valor = itens.reduce((a, i) => a + i.preco * i.quantidade, 0);
  const s = sit.data;
  const motivos: string[] = [];
  if (s) {
    if (s.bloqueado) motivos.push(`Bloqueada: ${s.motivoBloqueio ?? 'sem motivo informado'}`);
    if (s.maletasAbertas > 0) motivos.push(`Já tem ${s.maletasAbertas} maleta aberta.`);
    if (s.maiorAtrasoDias > 0) motivos.push(`Pendência com ${s.maiorAtrasoDias} dias de atraso.`);
    if (valor > s.creditoLivre) motivos.push(`Passa ${reais(valor - s.creditoLivre)} do crédito livre.`);
    if (s.representante.modeloTrabalho !== 'consignado') motivos.push(`Modelo de trabalho: ${s.representante.modeloTrabalho}.`);
  }
  const podeExcecao = pode('configuracoes', 'editar');
  // Peças do pedido que ainda não estão na lista da maleta (comparando pelo código e pela quantidade).
  const faltamDoPedido = (pedidoTodo.data?.pecas ?? []).reduce((t, p) => t + Math.max(0, p.quantidade - itens.filter((i) => i.codigoBarras === p.codigoBarras).reduce((a, i) => a + i.quantidade, 0)), 0);
  const marcarAtendido = pedidoId && pedidoTodo.data?.status === 'novo' ? (fecharPedido ?? faltamDoPedido === 0) : false;

  const criar = useMutation({
    mutationFn: () => api<{ id: string; numero?: number }>('/maletas', { corpo: { representanteId: repId, origemId, entrega, observacao: obs || null, itens: itens.map((i) => ({ codigoBarras: i.codigoBarras, quantidade: i.quantidade })), liberarExcecao: excecao, ...(pendente && liberacao ? { liberarPendencia: { ...(liberacao.email.trim() ? { email: liberacao.email.trim(), senha: liberacao.senha } : {}), motivo: liberacao.motivo } } : {}) } }),
    onSuccess: async (m: { id: string; numero?: number }) => {
      // O pedido da representante fica como atendido, com o número da maleta na resposta para ela.
      // Fecha quando todas as peças do pedido entraram na maleta, ou quando quem montou marcou para fechar mesmo faltando.
      if (marcarAtendido) await api(`/portal/admin/pedidos/${pedidoId}`, { corpo: { status: 'atendido', resposta: `Suas peças entraram no pedido${m.numero ? ` nº ${m.numero}` : ''}.` } }).catch(() => undefined);
      apagarRascunho(`${chaveRascunho}.itens`);
      apagarRascunho(`${chaveRascunho}.dados`);
      navegar(`/maletas/${m.id}?avisar=montagem`);
    },
  });

  return (
    <>
      <Topo eb="Pedidos · Novo" titulo="Montar pedido" />
      <AvisoRascunho em={rItens.restaurado} descartar={descartarRascunho} texto={`Continuando a montagem de onde parou: ${itens.reduce((a, i) => a + i.quantidade, 0)} peça(s) na lista`} />
      <div className="grade lado-a-lado" style={{ gridTemplateColumns: '1fr 340px', alignItems: 'start' }}>
        <div className="coluna">
          <div className="cartao form">
            <div className="secao">1. Representante e retirada</div>
            <Campo rotulo="Buscar representante" className="l2"><input placeholder="Nome ou cidade" value={buscaRep} onChange={(e) => setBuscaRep(e.target.value)} /></Campo>
            <Campo rotulo="Representante" className="l2">
              <select value={repId} onChange={(e) => setRepId(e.target.value)}>
                <option value="">Escolha</option>
                {reps.data?.itens.map((r) => <option key={r.id} value={r.id}>{r.nome}{r.cidade ? ` · ${r.cidade}` : ''}</option>)}
              </select>
            </Campo>
            <Campo rotulo="Peças saem de"><select value={origemId} onChange={(e) => setOrigemId(e.target.value)}>{locais.data?.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></Campo>
            <Campo rotulo="Entrega"><select value={entrega} onChange={(e) => setEntrega(e.target.value as 'retirada')}><option value="retirada">Retirada presencial</option><option value="envio">Envio (Correios ou motoboy)</option></select></Campo>
            <Campo rotulo="Observação para a representante" className="l2"><input value={obs} onChange={(e) => setObs(e.target.value)} /></Campo>
          </div>
          {repId && <SeloPagamento pessoaId={repId} detalhe />}
          {travado && (
            <div className="aviso erro" style={{ margin: 0 }}>
              <b>Montagem travada:</b> esta revendedora tem pagamento vencido e não pago. Ela pode ter feito o pedido, mas as peças só saem depois do pagamento, ou com a autorização da diretoria ou da gerência.
              <div style={{ marginTop: 8 }}><button className="botao" onClick={() => setPedindoLiberacao(true)}>Liberar com autorização</button></div>
            </div>
          )}
          {pendente && liberacao && <div className="aviso alerta" style={{ margin: 0 }}>Liberação pedida: {liberacao.motivo}. A autorização é conferida ao criar a maleta. <button className="botao claro pequeno" onClick={() => setLiberacao(null)}>Desfazer</button></div>}
          {pedindoLiberacao && <PedirLiberacao fechar={() => setPedindoLiberacao(false)} confirmar={(l) => { setLiberacao(l); setPedindoLiberacao(false); }} />}
          <div className="cartao" style={travado ? { pointerEvents: 'none', opacity: 0.45, userSelect: 'none' } : undefined} aria-disabled={travado || undefined}>
            <div className="secao" style={{ marginBottom: 12 }}>2. Peças</div>
            {ia.data?.texto && (
              <div className="coluna" style={{ gap: 8, border: '1px solid var(--linha)', borderRadius: 8, padding: 10, marginBottom: 12, background: 'var(--creme-2)' }}>
                <b>✨ Sugerir as peças com IA</b>
                <span className="muted" style={{ fontSize: 13 }}>A IA olha o que esta representante levou e vendeu, o que mais gira na empresa e o que tem no estoque de saída, e propõe a maleta. Você confere e ajusta antes de criar.</span>
                <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <Campo rotulo="Valor da maleta (R$)" ajuda="Em branco: a média das últimas dela"><input inputMode="decimal" placeholder="automático" value={alvo} onChange={(e) => setAlvo(e.target.value)} style={{ width: 150 }} /></Campo>
                  <Campo rotulo="Pedido (opcional)" ajuda="Ex.: mais colares, peças até R$ 100" className="l2"><input value={pedido} maxLength={500} onChange={(e) => setPedido(e.target.value)} style={{ minWidth: 240 }} /></Campo>
                  {pedidoId && pedidoTodo.data?.status === 'novo' && (
            <label className="check" style={{ margin: '4px 0 8px' }}>
              <input type="checkbox" checked={marcarAtendido} onChange={(e) => setFecharPedido(e.target.checked)} />
              {' '}Dar o pedido nº {doPedido.data?.numero ?? ''} como atendido ao montar
              {faltamDoPedido > 0 ? <span className="muted"> (faltam {faltamDoPedido} peça(s) do pedido nesta maleta; deixe desmarcado se elas ainda vão sair em outra)</span> : <span className="muted"> (todas as peças do pedido estão na lista)</span>}
            </label>
          )}
          <button className="botao" disabled={!repId || !origemId || sugerir.isPending} title={!repId ? 'Escolha a representante primeiro' : undefined} onClick={() => (!itens.length || window.confirm('Trocar as peças que já estão na lista pela sugestão da IA?')) && sugerir.mutate()}>{sugerir.isPending ? 'Pensando…' : 'Sugerir'}</button>
                </div>
                {sugerir.error && <Erro erro={sugerir.error} />}
                {sugerir.data && (
                  <div className="aviso ok" style={{ margin: 0 }}>
                    Sugestão com {sugerir.data.pecas} peça(s), {reais(sugerir.data.total)} (alvo de {reais(sugerir.data.alvo)}). {sugerir.data.resumo}
                    {sugerir.data.semHistorico && ' Ela ainda não tem histórico de maletas, então é um mix equilibrado.'}
                  </div>
                )}
              </div>
            )}
            {pedidoId && doPedido.data && (
              <div className="aviso info" style={{ marginBottom: 12 }}>
                {params.get('separadas') ? 'Peças já separadas' : 'Peças escolhidas pela representante'} no pedido nº {doPedido.data.numero} ({doPedido.data.pecas.length} peça(s)) já estão na lista. Confira, bipe ou tire o que precisar.
                {doPedido.data.indisponiveis > 0 && ` ${doPedido.data.indisponiveis} peça(s) do pedido não estão mais ativas e ficaram de fora.`}
                {doPedido.data.observacao && <div className="muted">Obs. dela: {doPedido.data.observacao}</div>}
              </div>
            )}
            {doPedido.error && <Erro erro={doPedido.error} />}
            <Leitor itens={itens} mudar={setItens} localId={origemId || undefined} exigirSaldo />
          </div>
        </div>
        <div className="coluna" style={{ position: 'sticky', top: 20 }}>
          <div className="cartao">
            <h3 style={{ marginBottom: 10 }}>3. Conferência</h3>
            {!s ? <p className="muted">Escolha a representante para ver o crédito.</p> : (
              <>
                <div className="resumo-linha"><span>Limite</span><b>{reais(s.limite)}</b></div>
                <div className="resumo-linha"><span>Já em maletas</span><span>{reais(s.emMaletas)}</span></div>
                <div className="resumo-linha"><span>Crédito livre</span><b>{reais(s.creditoLivre)}</b></div>
                <div className="resumo-linha"><span>Esta maleta</span><b style={{ color: valor > s.creditoLivre ? 'var(--erro)' : undefined }}>{reais(valor)}</b></div>
                <div className="resumo-linha"><span>Peças</span><span>{itens.reduce((a, i) => a + i.quantidade, 0)}</span></div>
                {s.saldoCredito > 0 && <div className="resumo-linha"><span>Créditos a usar no acerto</span><span>{reais(s.saldoCredito)}</span></div>}
              </>
            )}
          </div>
          {motivos.length > 0 && (
            <div className="aviso alerta">
              <b>Não liberada pelas regras:</b>
              <ul>{motivos.map((m) => <li key={m}>{m}</li>)}</ul>
              {podeExcecao && <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={excecao} onChange={(e) => setExcecao(e.target.checked)} /> Liberar como exceção (fica registrado)</label>}
            </div>
          )}
          {criar.error && <Erro erro={criar.error} />}
          <button className="botao" disabled={!repId || !origemId || !itens.length || criar.isPending || (motivos.length > 0 && !excecao) || travado} onClick={() => criar.mutate()}>
            {criar.isPending ? 'Criando…' : 'Criar maleta e baixar do estoque'}
          </button>
          <p className="muted">Ao criar, as peças saem do estoque de origem e passam a ficar na maleta da representante. O prazo do acerto é contado a partir de hoje.</p>
        </div>
      </div>
    </>
  );
}

/** Diretoria ou gerência libera a montagem de quem está com pagamento pendente (fica registrado quem e por quê). */
function PedirLiberacao({ fechar, confirmar }: { fechar: () => void; confirmar: (l: { email: string; senha: string; motivo: string }) => void }) {
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [motivo, setMotivo] = useState('');
  return (
    <div className="modal-fundo" onClick={fechar}>
      <div className="modal cartao form" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="secao">Liberar montagem com pagamento pendente</div>
        <p className="muted l4" style={{ margin: 0 }}>Quem autoriza digita o próprio login aqui. Se você mesma é da diretoria ou da gerência, deixe e-mail e senha em branco.</p>
        <Campo rotulo="E-mail de quem autoriza" className="l4"><input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></Campo>
        <Campo rotulo="Senha de quem autoriza" className="l4"><input type="password" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} /></Campo>
        <Campo rotulo="Motivo" className="l4" ajuda="Ex.: vai acertar amanhã, kit fica na loja até o pagamento"><input value={motivo} onChange={(e) => setMotivo(e.target.value)} /></Campo>
        <div className="l4 flex"><button className="botao" disabled={motivo.trim().length < 3 || (!!email.trim() && !senha)} onClick={() => confirmar({ email, senha, motivo: motivo.trim() })}>Liberar</button><button className="botao claro" onClick={fechar}>Cancelar</button></div>
      </div>
    </div>
  );
}
