import { useEffect, useMemo, useState } from 'react';
import { AvisoRascunho, usarRascunho } from '../componentes/rascunho';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, pode } from '../api';
import { centavosParaTexto, data, dataHora, paraCentavos, reais, telefone } from '../formato';
import { Carregando, ETAPAS_MALETA, Erro, StatusMaleta, Topo } from '../componentes/ui';
import { Leitor, type ItemLido } from '../componentes/Leitor';
import { type PecaSugerida } from '../componentes/BuscaPeca';
import { FotoPeca, LinhaFiltro, useFiltroColunas } from '../componentes/Peca';
import { ComprovantePagamento } from '../componentes/Comprovante';
import { FalarNoWhatsapp } from '../componentes/FalarNoWhatsapp';
import { fmtDoc, type DadosCorreios } from './ImprimirCorreios';

const COLUNAS_ITENS = { codigo: (i: any) => i.codigoBarras ?? '', ref: (i: any) => i.referencia, descricao: (i: any) => i.descricao, preco: (i: any) => i.preco / 100, enviada: (i: any) => i.enviada, vendida: (i: any) => i.vendida ?? 0, devolvida: (i: any) => i.devolvida ?? 0, perdida: (i: any) => i.perdida ?? 0, garantia: (i: any) => i.garantia ?? 0, naMaleta: (i: any) => i.naMaleta, prebaixa: (i: any) => i.prebaixaVendida ?? null };
const NUMERICAS_ITENS = ['preco', 'enviada', 'vendida', 'devolvida', 'perdida', 'garantia', 'naMaleta', 'prebaixa'];

export function DetalheMaleta() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [modo, setModo] = useState<'ver' | 'incluir' | 'retirar' | 'consignataria' | 'data' | 'estornar' | 'imprimir' | 'correios' | 'garantia'>('ver');
  // Incluir/retirar peças: o que já foi bipado fica guardado; saiu da tela, ao voltar continua de onde parou.
  const [troc, setTroc, rTroca] = usarRascunho<{ modo: 'incluir' | 'retirar'; itens: ItemLido[] } | null>(`maleta.${id}.troca`, null, (v) => !v || !v.itens.length);
  const itens = troc && troc.modo === modo ? troc.itens : [];
  const setItens = (i: ItemLido[]) => { if (modo === 'incluir' || modo === 'retirar') setTroc({ modo, itens: i }); };
  useEffect(() => { if (troc?.itens.length && modo === 'ver') setModo(troc.modo); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const [copiado, setCopiado] = useState(false);
  const [qsAviso, setQsAviso] = useSearchParams();
  // Pergunta "Enviar e-mail?" uma vez no fim: ao montar (vem da nova maleta), ao terminar as alterações e no acerto.
  const [aviso, setAviso] = useState<'montagem' | 'alteracao' | 'acerto' | null>(() => (['montagem', 'acerto'].includes(qsAviso.get('avisar') ?? '') ? (qsAviso.get('avisar') as 'montagem' | 'acerto') : null));
  const [alterou, setAlterou] = useState(false);
  const fecharAviso = () => { setAviso(null); if (qsAviso.get('avisar')) { const n = new URLSearchParams(qsAviso); n.delete('avisar'); setQsAviso(n, { replace: true }); } };
  const q = useQuery({ queryKey: ['maleta', id], queryFn: () => api<any>(`/maletas/${id}`) });
  const notas = useQuery({ queryKey: ['notas-maleta', id, q.data?.acertos?.length], queryFn: async () => {
    const daMaleta = await api<any[]>(`/fiscal/notas?origemId=${id}`);
    const dosAcertos = (await Promise.all((q.data?.acertos ?? []).map((a: any) => api<any[]>(`/fiscal/notas?origemId=${a.id}`)))).flat();
    return [...daMaleta, ...dosAcertos];
  }, enabled: !!q.data && pode('fiscal', 'ver') });
  const emitir = useMutation({
    mutationFn: (alvo: { url: string; corpo?: any }) => api(alvo.url, { corpo: alvo.corpo ?? {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notas-maleta', id] }),
  });
  const [semEstoque, setSemEstoque] = useState(false);
  const troca = useMutation({
    mutationFn: () => api(`/maletas/${id}/${modo}`, { corpo: { itens: itens.map((i) => ({ codigoBarras: i.codigoBarras, quantidade: i.quantidade })), ...(modo === 'incluir' && semEstoque ? { semEstoque: true } : {}) } }),
    onSuccess: () => { rTroca.descartar(); setModo('ver'); setAlterou(true); qc.invalidateQueries({ queryKey: ['maleta', id] }); },
  });
  const cancelar = useMutation({
    mutationFn: (motivo: string) => api(`/maletas/${id}/cancelar`, { corpo: { motivo } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['maleta', id] }),
  });
  const tabela = useFiltroColunas<any>(q.data?.itens ?? [], COLUNAS_ITENS, NUMERICAS_ITENS);
  const pecasDaMaleta: PecaSugerida[] = useMemo(() => (q.data?.itens ?? []).filter((i: any) => i.naMaleta > 0).map((i: any) => ({ produtoId: i.produtoId, codigoBarras: i.codigoBarras, referencia: i.referencia, descricao: i.descricao, foto: i.foto, preco: i.preco, quantidade: i.naMaleta })), [q.data]);
  if (q.isLoading) return <Carregando />;
  if (q.error) return <Erro erro={q.error} />;
  const m = q.data;
  const link = `${window.location.origin}/pedido/${m.linkToken}`;
  const linkCatalogo = m.catalogoSlug ? `${window.location.origin}/catalogo/${m.catalogoSlug}` : null;
  const whats = m.telefone ? `https://wa.me/55${m.telefone.replace(/\D/g, '')}?text=${encodeURIComponent(`Oi, ${m.representante.split(' ')[0]}! Aqui está a sua maleta nº ${m.numero} da Aritana. Confira as peças e confirme o recebimento (este link é só seu): ${link}${linkCatalogo ? `\n\nPara divulgar nas redes sociais e mandar para as suas clientes, use o seu catálogo (mostra só as peças e os preços, e a cliente já faz o pedido por ele): ${linkCatalogo}` : ''}`)}` : null;
  const aberta = m.status === 'aberta';
  const temPrebaixa = !!m.prebaixaEm;
  const temGarantia = m.itens.some((i: any) => i.garantia > 0);

  return (
    <>
      <Topo
        eb={`Pedidos · Nº ${m.numero}`}
        titulo={m.representante}
        sub={<><StatusMaleta status={m.status} diasAtraso={m.diasAtraso} /> {m.status === 'aberta' && <MudarEtapa id={m.id} etapa={m.etapa} />} &nbsp; Retirada {data(m.dataRetirada)} · Acerto até <b>{data(m.dataLimite)}</b> · {telefone(m.telefone)} <FalarNoWhatsapp nome={m.representante} telefone={m.telefone} /> · {m.cidade}</>}
        acoes={(
          <>
            <button className="botao claro" onClick={() => setModo(modo === 'imprimir' ? 'ver' : 'imprimir')}>Imprimir…</button>
            {aberta && <a className="botao claro" href={`/imprimir/maleta/${id}?via=separacao`} target="_blank" rel="noreferrer">Separação</a>}
            {m.acertos?.length > 0 && <a className="botao claro" href={`/imprimir/maleta/${id}?via=termo`} target="_blank" rel="noreferrer">Pedido detalhado (acerto)</a>}
            {aberta && <button className="botao claro" onClick={() => setModo(modo === 'correios' ? 'ver' : 'correios')}>Envio pelos Correios</button>}
            {aberta && pode('maletas', 'editar') && <button className="botao claro" onClick={() => { setModo(modo === 'incluir' ? 'ver' : 'incluir'); setItens([]); }}>Incluir peças</button>}
            {aberta && pode('maletas', 'editar') && <button className="botao claro" onClick={() => { setModo(modo === 'retirar' ? 'ver' : 'retirar'); setItens([]); }}>Retirar peças</button>}
            {aberta && pode('garantia', 'criar') && <button className="botao claro" onClick={() => setModo(modo === 'garantia' ? 'ver' : 'garantia')}>Peça com defeito (garantia)</button>}
            {aberta && pode('maletas', 'editar') && <button className="botao claro" onClick={() => setModo(modo === 'consignataria' ? 'ver' : 'consignataria')}>Trocar consignatária</button>}
            {aberta && pode('maletas', 'editar') && <button className="botao claro" onClick={() => setModo(modo === 'data' ? 'ver' : 'data')}>Mudar data do acerto</button>}
            {m.status !== 'cancelada' && m.acertos.length > 0 && pode('maletas', 'excluir') && <button className="botao claro" onClick={() => setModo(modo === 'estornar' ? 'ver' : 'estornar')}>Estornar acerto</button>}
            {aberta && pode('maletas', 'editar') && <Link className="botao claro" to={`/maletas/${id}/conferencia?tipo=saida`}>Conferir saída</Link>}
            {aberta && pode('maletas', 'editar') && <Link className="botao claro" to={`/maletas/${id}/conferencia?tipo=volta`}>Conferir volta</Link>}
            {aberta && pode('maletas', 'editar') && <Link className="botao" to={`/maletas/${id}/acerto`}>Fazer acerto</Link>}
          </>
        )}
      />
      <div className="grade g4" style={{ marginBottom: 14 }}>
        <div className="cartao indicador destaque"><div className="rotulo">Na maleta agora</div><div className="valor">{reais(m.totais.valor)}</div><div className="detalhe">{m.totais.pecas} peças</div></div>
        <div className="cartao indicador"><div className="rotulo">Enviado no total</div><div className="valor">{reais(m.totais.valorEnviado)}</div><div className="detalhe">{m.totais.pecasEnviadas} peças</div></div>
        <div className="cartao indicador"><div className="rotulo">Recebimento</div><div className="valor" style={{ fontSize: 18 }}>{m.recebidaEm ? `Confirmado ${dataHora(m.recebidaEm)}` : 'Aguardando'}</div><div className="detalhe">{m.entrega === 'envio' ? `Envio ${m.codigoRastreio ?? '(sem rastreio)'}` : 'Retirada presencial'}</div></div>
        <div className="cartao indicador"><div className="rotulo">Pré-baixa</div><div className="valor" style={{ fontSize: 18 }}>{temPrebaixa ? `Informada ${dataHora(m.prebaixaEm)}` : 'Não informada'}</div><div className="detalhe">o que ela diz ter vendido</div></div>
      </div>

      {aberta && temPrebaixa && <BoletoPrebaixa m={m} />}

      {aberta && (
        <div className="cartao flex entre" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
          <div>
            <h3>Link do pedido</h3>
            <p className="muted">A representante abre pelo celular, confere as peças, confirma o recebimento e informa o que vendeu.</p>
          </div>
          <div className="flex">
            <button className="botao claro" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopiado(true); } catch { window.prompt('Copie o link:', link); } }}>{copiado ? 'Link copiado' : 'Copiar link'}</button>
            {m.telefone && <EnviarPeloSistema maleta={m} />}
          </div>
          {whats && <div style={{ flexBasis: '100%', textAlign: 'right', fontSize: 12 }}><a className="link" href={whats} target="_blank" rel="noreferrer">ou abrir no WhatsApp deste computador</a></div>}
          {linkCatalogo && (
            <div style={{ flexBasis: '100%', marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--linha)' }}>
              <b>Catálogo para as clientes</b>
              <p className="muted" style={{ margin: '2px 0 6px' }}>Este é o link para ela postar nas redes e mandar às clientes: mostra só as peças da maleta e os preços (sem o total da maleta nem a data do acerto), e a cliente faz o pedido por ele.</p>
              <div className="flex" style={{ flexWrap: 'wrap', gap: 6 }}>
                <a className="link" href={linkCatalogo} target="_blank" rel="noreferrer">{linkCatalogo.replace(/^https?:\/\//, '')}</a>
                <button className="botao claro pequeno" onClick={async () => { try { await navigator.clipboard.writeText(linkCatalogo); } catch { window.prompt('Copie o link:', linkCatalogo); } }}>Copiar link do catálogo</button>
              </div>
            </div>
          )}
        </div>
      )}

      {m.documentos?.map((d: any) => (
        <div key={d.id} className="cartao flex entre" style={{ marginBottom: 14, flexWrap: 'wrap' }}>
          <div>
            <h3>{d.tipo === 'promissoria' ? 'Nota promissória' : d.tipo}</h3>
            <p className="muted">{d.status === 'assinado' ? 'Assinada eletronicamente pela representante.' : 'Aguardando assinatura. Envie o link junto com o do pedido, ou imprima para assinar no papel.'}</p>
          </div>
          <div className="flex">
            <span className={`etiqueta ${d.status === 'assinado' ? 'ok' : 'alerta'}`}>{d.status === 'assinado' ? 'Assinada' : 'Pendente'}</span>
            <a className="botao claro" href={`/imprimir/documento/${d.id}`} target="_blank" rel="noreferrer">Imprimir</a>
            {d.status === 'pendente' && <button className="botao claro" onClick={async () => { const l = `${window.location.origin}/assinar/${d.token}`; try { await navigator.clipboard.writeText(l); } catch { window.prompt('Copie o link:', l); } }}>Copiar link de assinatura</button>}
            {d.status === 'pendente' && m.telefone && <EnviarDocumento id={d.id} />}
          </div>
        </div>
      ))}

      <AutorizacoesDaMaleta maletaId={id!} />
      {modo === 'consignataria' && <TrocarConsignataria maletaId={id!} atual={m.representanteId} valor={m.totais.valor} fechar={() => setModo('ver')} />}
      {m.parcelasAcerto?.length > 0 && <ReceberAcerto maletaId={id!} parcelas={m.parcelasAcerto} />}
      {aviso && <PerguntarEnvio maletaId={id!} momento={aviso} fechar={fecharAviso} />}
      {!aviso && alterou && modo === 'ver' && (
        <div className="aviso" style={{ marginBottom: 14, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>Terminou de alterar a maleta? Finalize para avisar a consultora uma vez só, com tudo atualizado.</span>
          <button className="botao pequeno" onClick={() => { setAlterou(false); setAviso('alteracao'); }}>Finalizar alterações</button>
          <button className="botao claro pequeno" onClick={() => setAlterou(false)}>Não avisar</button>
        </div>
      )}
      {modo === 'imprimir' && <EscolherImpressao m={m} fechar={() => setModo('ver')} />}
      {modo === 'estornar' && <EstornarAcerto maletaId={id!} acerto={m.acertos.at(-1)} itens={m.itens} fechar={() => setModo('ver')} />}
      {modo === 'data' && <MudarDataAcerto maletaId={id!} atual={m.dataLimite} retirada={m.dataRetirada} fechar={() => setModo('ver')} />}
      {modo === 'correios' && <EnvioCorreios id={id!} fechar={() => setModo('ver')} />}
      {modo === 'garantia' && <GarantiaNaMaleta maletaId={id!} origemId={m.origemId} pecasDaMaleta={pecasDaMaleta} fechar={() => setModo('ver')} />}

      {(modo === 'incluir' || modo === 'retirar') && (
        <div className="cartao coluna" style={{ marginBottom: 14 }}>
          <h3>{modo === 'incluir' ? 'Incluir peças (troca no meio do ciclo)' : 'Retirar peças que voltam para a matriz'}</h3>
          {rTroca.restaurado && troc?.modo === modo && itens.length > 0 && <AvisoRascunho em={rTroca.restaurado} descartar={rTroca.descartar} texto={`Continuando de onde parou: ${itens.reduce((a, i) => a + i.quantidade, 0)} peça(s) já bipada(s)`} />}
          {modo === 'incluir' && (
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={semEstoque} onChange={(e) => setSemEstoque(e.target.checked)} /> Incluir mesmo sem estoque no local de saída (o saldo fica negativo e é acertado no inventário)
            </label>
          )}
          <Leitor itens={itens} mudar={setItens} exigirSaldo={modo === 'incluir' && !semEstoque} buscarTodas={modo === 'incluir' && semEstoque} localId={modo === 'incluir' ? m.origemId ?? undefined : undefined} opcoes={modo === 'retirar' ? pecasDaMaleta : undefined} />
          {troca.error && <Erro erro={troca.error} />}
          <div className="flex"><button className="botao" disabled={!itens.length || troca.isPending} onClick={() => troca.mutate()}>Confirmar</button><button className="botao claro" onClick={() => { if (!itens.length || window.confirm('Desistir e apagar as peças já bipadas?')) { rTroca.descartar(); setModo('ver'); } }}>Desistir</button></div>
        </div>
      )}

      <table className="tabela">
        <thead><tr><th></th><th>Código</th><th>Ref.</th><th>Descrição</th><th className="num">Preço</th><th className="num">Enviada</th><th className="num">Vendida</th><th className="num">Devolvida</th><th className="num">Perdida</th>{temGarantia && <th className="num">Garantias</th>}<th className="num">Na maleta</th>{temPrebaixa && <th className="num">Pré-baixa: vendeu</th>}</tr>
          {m.itens.length > 1 && <LinhaFiltro celulas={[null, 'codigo', 'ref', 'descricao', 'preco', 'enviada', 'vendida', 'devolvida', 'perdida', ...(temGarantia ? ['garantia'] : []), 'naMaleta', ...(temPrebaixa ? ['prebaixa'] : [])]} numericas={NUMERICAS_ITENS} filtro={tabela.filtro} setFiltro={tabela.setFiltro} ordem={tabela.ordem} ordenar={tabela.ordenar} />}
        </thead>
        <tbody>
          {tabela.filtrados.map((i: any) => (
            <tr key={i.id}>
              <td><FotoPeca src={i.foto} alt={i.descricao} /></td>
              <td className="muted">{i.codigoBarras}</td><td>{i.referencia}</td><td>{i.descricao}</td><td className="num">{reais(i.preco)}</td>
              <td className="num">{i.enviada}</td><td className="num">{i.vendida || '—'}</td><td className="num">{i.devolvida || '—'}</td><td className="num">{i.perdida || '—'}</td>{temGarantia && <td className="num">{i.garantia || '—'}</td>}<td className="num"><b>{i.naMaleta}</b></td>
              {temPrebaixa && <td className="num">{i.prebaixaVendida ?? '—'}</td>}
            </tr>
          ))}
        </tbody>
      </table>

      {m.conferencias?.length > 0 && (
        <div className="cartao" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Conferências</h3>
          {m.conferencias.map((c: any) => (
            <details key={c.id} className="resumo-linha" style={{ display: 'block' }}>
              <summary style={{ cursor: 'pointer' }}>
                {c.tipo === 'saida' ? 'Saída' : 'Volta'} · {dataHora(c.criadoEm)} · conferido por <b>{c.conferidoPor ?? '—'}</b> · {c.conferidas} de {c.esperadas} peças
                {c.faltando > 0 && <> · <span className="etiqueta alerta">faltaram {c.faltando}</span> {c.tratamento === 'retirar' ? '(tiradas da maleta)' : c.tratamento === 'cobrar' ? '(cobrar pelo custo)' : c.tratamento === 'investigar' ? '(investigar)' : ''}</>}
                {c.sobras.length > 0 && <> · <span className="etiqueta neutra">sobraram {c.sobras.reduce((a: number, x: any) => a + x.quantidade, 0)}</span></>}
              </summary>
              {c.observacao && <p style={{ margin: '6px 0' }}><b>Observação:</b> {c.observacao}</p>}
              {c.itens.filter((i: any) => i.conferido < i.esperado).length > 0 && <p style={{ margin: '6px 0' }}><b>Faltou:</b> {c.itens.filter((i: any) => i.conferido < i.esperado).map((i: any) => `${i.esperado - i.conferido}× ${i.descricao}`).join('; ')}</p>}
              {c.sobras.length > 0 && <p style={{ margin: '6px 0' }}><b>Sobrou:</b> {c.sobras.map((x: any) => `${x.quantidade}× ${x.descricao ?? `código ${x.codigo}`}`).join('; ')}</p>}
            </details>
          ))}
        </div>
      )}

      {m.acertos.length > 0 && (
        <div className="cartao" style={{ marginTop: 14 }}>
          <h3 style={{ marginBottom: 8 }}>Acertos</h3>
          {m.acertos.map((a: any) => (
            <div key={a.id} className="resumo-linha">
              <span>{data(a.data)} · {a.parcial ? 'Parcial' : 'Final'} · {a.forma === 'avista' ? 'à vista' : 'a prazo'} · {a.modalidade} · vendido {reais(a.resultado.totalVendido)} · comissão {reais(a.resultado.comissao)}{a.resultado.multa ? ` · multa e juros ${reais(a.resultado.multa + a.resultado.juros)}` : ''}{a.resultado.frete ? ` · frete ${reais(a.resultado.frete)}` : ''}</span>
              <span className="flex" style={{ gap: 8, alignItems: 'center' }}>
                <b>{reais(a.totalAPagar)}{a.parcelas > 1 ? ` em ${a.parcelas}x` : ''}</b>
                {pode('maletas', 'excluir') && <CorrigirDataAcerto maletaId={id!} acerto={a} />}
              </span>
            </div>
          ))}
        </div>
      )}

      {pode('fiscal', 'ver') && (
        <div className="cartao" style={{ marginTop: 14 }}>
          <div className="flex entre" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
            <h3>Notas fiscais</h3>
            {pode('fiscal', 'criar') && (
              <div className="flex" style={{ flexWrap: 'wrap', gap: 6 }}>
                {!notas.data?.some((n) => n.operacao === 'remessa_consignacao' && n.status !== 'cancelada') && <button className="botao claro pequeno" disabled={emitir.isPending} onClick={() => emitir.mutate({ url: `/fiscal/nfe/maleta/${id}` })}>Emitir NF-e de remessa</button>}
                {m.acertos.map((a: any) => (
                  <span key={a.id} className="flex" style={{ gap: 6 }}>
                    {a.resultado.pecas.devolvidas > 0 && !notas.data?.some((n) => n.origemId === a.id && n.operacao === 'retorno_consignacao' && n.status !== 'cancelada') && <button className="botao claro pequeno" disabled={emitir.isPending} onClick={() => emitir.mutate({ url: `/fiscal/nfe/acerto/${a.id}`, corpo: { operacao: 'retorno_consignacao' } })}>Nota de retorno ({data(a.data)})</button>}
                    {a.resultado.pecas.vendidas > 0 && !notas.data?.some((n) => n.origemId === a.id && n.operacao === 'venda_consignacao' && n.status !== 'cancelada') && <button className="botao claro pequeno" disabled={emitir.isPending} onClick={() => emitir.mutate({ url: `/fiscal/nfe/acerto/${a.id}`, corpo: { operacao: 'venda_consignacao' } })}>Nota de venda ({data(a.data)})</button>}
                  </span>
                ))}
              </div>
            )}
          </div>
          {emitir.error && <Erro erro={emitir.error} />}
          {notas.data?.length ? notas.data.map((n) => (
            <div key={n.id} className="resumo-linha">
              <span>{n.operacao.replace(/_/g, ' ')} · {n.numero ? `nº ${n.numero}` : 'sem número'} · {reais(n.valor)}{n.mensagem && n.status === 'erro' ? ` · ${n.mensagem}` : ''}</span>
              <span className="flex" style={{ gap: 6 }}>
                <span className={`etiqueta ${n.status === 'autorizada' ? 'ok' : n.status === 'erro' ? 'erro' : 'alerta'}`}>{n.status}</span>
                {n.urlDanfe && <a className="botao claro pequeno" href={n.urlDanfe} target="_blank" rel="noreferrer">DANFE</a>}
              </span>
            </div>
          )) : <p className="muted">Nenhuma nota emitida para esta maleta.</p>}
        </div>
      )}

      {aberta && pode('maletas', 'excluir') && m.acertos.length === 0 && (
        <div style={{ marginTop: 20 }}>
          {cancelar.error && <Erro erro={cancelar.error} />}
          <button className="botao perigo" onClick={() => { const motivo = window.prompt('Motivo do cancelamento (todas as peças voltam ao estoque):'); if (motivo && motivo.trim().length >= 3) cancelar.mutate(motivo.trim()); }}>Cancelar maleta</button>
        </div>
      )}
    </>
  );
}

/** Passa a maleta para outra consignatária: confere o crédito dela e gera a promissória nova para assinar. */
function TrocarConsignataria({ maletaId, atual, valor, fechar }: { maletaId: string; atual: string; valor: number; fechar: () => void }) {
  const qc = useQueryClient();
  const [busca, setBusca] = useState('');
  const [escolhida, setEscolhida] = useState<{ id: string; nome: string } | null>(null);
  const [motivo, setMotivo] = useState('');
  const [excecao, setExcecao] = useState(false);
  const reps = useQuery({ queryKey: ['maleta-troca-reps', busca], enabled: busca.trim().length >= 2 && !escolhida, queryFn: () => api<{ itens: { id: string; nome: string; cidade: string | null; status: string }[] }>(`/pessoas?tipo=representante&busca=${encodeURIComponent(busca.trim())}`) });
  const sit = useQuery({ queryKey: ['maleta-troca-previa', maletaId, escolhida?.id], enabled: !!escolhida, queryFn: () => api<{ creditoLivre: number; limite: number; maletasAbertas: number; maiorAtrasoDias: number; impedimentos: string[]; motivos: string[]; podeLiberar: boolean }>(`/maletas/${maletaId}/consignataria/previa?representanteId=${escolhida!.id}`) });
  const trocar = useMutation({
    mutationFn: () => api(`/maletas/${maletaId}/consignataria`, { corpo: { representanteId: escolhida!.id, motivo, liberarExcecao: excecao } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['maleta', maletaId] }); fechar(); },
  });
  // Crédito, atraso ou outra maleta aberta: a gestão pode liberar como exceção. Cadastro inativo ou outro modelo: não.
  const passa = !!sit.data?.motivos.length;
  const impedida = !!sit.data?.impedimentos.length;
  const falta = !escolhida ? 'Escolha a nova consignatária.' : sit.isLoading ? 'Conferindo o cadastro dela…' : impedida ? 'Esta consignatária não pode receber a maleta (veja acima).' : passa && !sit.data?.podeLiberar ? 'Só a gestão pode liberar esta troca.' : passa && !excecao ? 'Marque "Liberar mesmo assim" para seguir.' : motivo.trim().length < 3 ? 'Escreva o motivo da troca.' : null;
  return (
    <div className="cartao coluna" style={{ marginBottom: 14 }}>
      <h3>Trocar a consignatária</h3>
      <p className="muted" style={{ margin: 0 }}>A maleta inteira passa para outra consignatária, com as peças que estão nela ({reais(valor)}). O crédito dela é conferido, a promissória da anterior é cancelada e sai uma nova para a nova consignatária assinar.</p>
      {!escolhida ? (
        <div className="coluna" style={{ gap: 6 }}>
          <input id="troca-busca" autoFocus placeholder="Nome, CPF ou telefone da nova consignatária" value={busca} onChange={(e) => setBusca(e.target.value)} />
          {reps.data?.itens.filter((r) => r.id !== atual).slice(0, 8).map((r) => (
            <button key={r.id} className="botao claro" style={{ justifyContent: 'flex-start' }} onClick={() => setEscolhida({ id: r.id, nome: r.nome })}>{r.nome}{r.cidade ? ` · ${r.cidade}` : ''}{r.status !== 'ativo' ? ` (${r.status})` : ''}</button>
          ))}
          {reps.data && !reps.data.itens.filter((r) => r.id !== atual).length && <span className="muted">Ninguém encontrado.</span>}
        </div>
      ) : (
        <div className="coluna" style={{ gap: 8 }}>
          <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <b>{escolhida.nome}</b>
            {sit.data && <span className={`etiqueta ${valor > sit.data.creditoLivre ? 'erro' : 'ok'}`}>Crédito livre {reais(sit.data.creditoLivre)}</span>}
            <button className="botao claro pequeno" onClick={() => { setEscolhida(null); setExcecao(false); }}>Trocar</button>
          </div>
          {sit.error && <Erro erro={sit.error} />}
          {impedida && <div className="aviso erro">{sit.data!.impedimentos.map((m) => <div key={m}>{m}</div>)}</div>}
          {!impedida && passa && (
            <div className="aviso alerta">
              Pelas regras, ela não poderia ficar com esta maleta:<ul>{sit.data!.motivos.map((m) => <li key={m}>{m}</li>)}</ul>
              {!sit.data!.podeLiberar && 'Só a gestão pode liberar.'}
            </div>
          )}
          {!impedida && passa && sit.data!.podeLiberar && <label className="check"><input type="checkbox" checked={excecao} onChange={(e) => setExcecao(e.target.checked)} /> Liberar mesmo assim (exceção registrada)</label>}
          <textarea id="troca-motivo" rows={2} maxLength={300} placeholder="Motivo da troca (fica no histórico da maleta)" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
        </div>
      )}
      {trocar.error && <Erro erro={trocar.error} />}
      <div className="flex">
        <button className="botao" disabled={!!falta || trocar.isPending} onClick={() => trocar.mutate()}>{trocar.isPending ? 'Trocando…' : 'Confirmar a troca'}</button>
        <button className="botao claro" onClick={fechar}>Desistir</button>
        {falta && escolhida && <span className="muted" style={{ fontSize: 13 }}>{falta}</span>}
      </div>
    </div>
  );
}

/** Data do acerto: a gerência muda direto; os outros mandam o pedido para a gerência autorizar. */
function MudarDataAcerto({ maletaId, atual, retirada, fechar }: { maletaId: string; atual: string; retirada: string; fechar: () => void }) {
  const qc = useQueryClient();
  const gerencia = pode('maletas', 'excluir');
  const [dataNova, setDataNova] = useState(atual);
  const [motivo, setMotivo] = useState('');
  const mudar = useMutation({
    mutationFn: () => api<{ aplicada: boolean }>(`/maletas/${maletaId}/data-acerto`, { corpo: { dataLimite: dataNova, motivo } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['maleta', maletaId] }); qc.invalidateQueries({ queryKey: ['maleta-solicitacoes'] }); if (r.aplicada) fechar(); },
  });
  return (
    <div className="cartao coluna" style={{ marginBottom: 14 }}>
      <h3>Mudar a data do acerto</h3>
      <p className="muted" style={{ margin: 0 }}>{gerencia ? 'Você é da gerência: a data muda na hora e a promissória é refeita.' : 'A mudança vai para a gerência autorizar. Enquanto isso, vale a data atual.'}</p>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="campo">Nova data<input id="data-acerto-nova" type="date" min={retirada} value={dataNova} onChange={(e) => setDataNova(e.target.value)} /></label>
        <span className="muted">hoje: acerto até {data(atual)}</span>
      </div>
      <textarea id="data-acerto-motivo" rows={2} maxLength={300} placeholder="Motivo (ex.: consultora viajou, combinado com a gerência)" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
      {mudar.error && <Erro erro={mudar.error} />}
      {mudar.data && !mudar.data.aplicada && <div className="aviso ok">Pedido enviado para a gerência autorizar.</div>}
      <div className="flex">
        <button className="botao" disabled={!dataNova || dataNova === atual || motivo.trim().length < 3 || mudar.isPending} onClick={() => mudar.mutate()}>{gerencia ? 'Mudar a data' : 'Pedir autorização'}</button>
        <button className="botao claro" onClick={fechar}>Fechar</button>
      </div>
    </div>
  );
}

type Solicitacao = { id: string; maletaId: string; numero: number; representante: string; tipo: string; dados: { de?: string; para?: string }; motivo: string; status: string; pedidoPor: string | null; criadoEm: string };

/** Pedidos de autorização da maleta (ou de todas): a gerência aprova ou recusa aqui. */
export function AutorizacoesDaMaleta({ maletaId }: { maletaId?: string }) {
  const qc = useQueryClient();
  const gerencia = pode('maletas', 'excluir');
  const q = useQuery({ queryKey: ['maleta-solicitacoes', maletaId ?? 'todas'], queryFn: () => api<Solicitacao[]>(`/maletas/solicitacoes${maletaId ? `?maletaId=${maletaId}` : ''}`), refetchInterval: 60_000 });
  const decidir = useMutation({
    mutationFn: (v: { id: string; aprovar: boolean; observacao?: string | null }) => api(`/maletas/solicitacoes/${v.id}/decidir`, { corpo: { aprovar: v.aprovar, observacao: v.observacao ?? null } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['maleta-solicitacoes'] }); qc.invalidateQueries({ queryKey: ['maleta'] }); qc.invalidateQueries({ queryKey: ['maletas'] }); },
  });
  if (!q.data?.length) return null;
  return (
    <div className="cartao coluna" style={{ marginBottom: 14, borderColor: 'var(--dourado)' }}>
      <h3>{gerencia ? 'Pedidos esperando sua autorização' : 'Pedidos esperando a gerência'}</h3>
      {q.data.map((s) => (
        <div key={s.id} className="flex entre" style={{ gap: 10, flexWrap: 'wrap', borderTop: '1px solid var(--linha)', paddingTop: 8 }}>
          <div>
            {!maletaId && <><Link to={`/maletas/${s.maletaId}`}>Maleta nº {s.numero}</Link> · {s.representante} · </>}
            <b>Data do acerto</b> de {data(s.dados.de ?? '')} para <b>{data(s.dados.para ?? '')}</b>
            <div className="muted" style={{ fontSize: 13 }}>{s.pedidoPor ?? 'Alguém'} pediu em {dataHora(s.criadoEm)}: “{s.motivo}”</div>
          </div>
          {gerencia && (
            <div className="flex">
              <button className="botao pequeno" disabled={decidir.isPending} onClick={() => decidir.mutate({ id: s.id, aprovar: true })}>Autorizar</button>
              <button className="botao claro pequeno" disabled={decidir.isPending} onClick={() => { const o = window.prompt('Motivo da recusa (opcional):'); if (o !== null) decidir.mutate({ id: s.id, aprovar: false, observacao: o.trim() || null }); }}>Recusar</button>
            </div>
          )}
        </div>
      ))}
      {decidir.error && <Erro erro={decidir.error} />}
    </div>
  );
}

/** Estorna o último acerto: peças voltam para a maleta, parcelas canceladas, maleta aberta de novo. Só a gerência. */
function EstornarAcerto({ maletaId, acerto, itens, fechar }: { maletaId: string; acerto: any; itens: any[]; fechar: () => void }) {
  const qc = useQueryClient();
  const [tipo, setTipo] = useState<'parcial' | 'total'>('total');
  const navegarAcerto = useNavigate();
  const [motivo, setMotivo] = useState('');
  const [certeza, setCerteza] = useState(false);
  const [qtd, setQtd, rQtd] = usarRascunho<Record<string, { vendida: number; devolvida: number; perdida: number }>>(`estorno-parcial.${maletaId}`, {});
  const lancadas = itens.filter((i) => i.vendida + i.devolvida + i.perdida > 0);
  const escolhidas = Object.entries(qtd).filter(([, q]) => q.vendida + q.devolvida + q.perdida > 0);
  const mudar = (pid: string, k: 'vendida' | 'devolvida' | 'perdida', v: number, max: number) => setQtd((atual) => ({ ...atual, [pid]: { ...(atual[pid] ?? { vendida: 0, devolvida: 0, perdida: 0 }), [k]: Math.max(0, Math.min(max, v || 0)) } }));
  // Bipar ou digitar a peça: acha na lista e soma 1 na coluna escolhida.
  const [busca, setBusca] = useState('');
  const [como, setComo] = useState<'vendida' | 'devolvida' | 'perdida'>('devolvida');
  const [avisoBusca, setAvisoBusca] = useState<string | null>(null);
  const norm = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const termo = norm(busca.trim());
  const visiveis = termo ? lancadas.filter((i) => norm(`${i.descricao} ${i.codigoBarras} ${i.referencia ?? ''}`).includes(termo) || (qtd[i.produtoId] && Object.values(qtd[i.produtoId]).some((x) => x > 0))) : lancadas;
  const bipar = () => {
    const t = busca.trim();
    if (!t) return;
    const achadas = lancadas.filter((i) => i.codigoBarras === t || (i.referencia && i.referencia === t));
    const lista = achadas.length ? achadas : lancadas.filter((i) => norm(`${i.descricao} ${i.codigoBarras}`).includes(norm(t)));
    if (lista.length !== 1) { setAvisoBusca(lista.length ? `${lista.length} peças com "${t}": escolha na lista abaixo.` : `Nenhuma peça "${t}" neste acerto.`); return; }
    const i = lista[0];
    const k = i[como] > 0 ? como : (['devolvida', 'vendida', 'perdida'] as const).find((x) => i[x] > 0)!;
    const ja = qtd[i.produtoId]?.[k] ?? 0;
    if (ja >= i[k]) { setAvisoBusca(`${i.descricao}: já marcou as ${i[k]} ${k}(s) deste acerto.`); return; }
    mudar(i.produtoId, k, ja + 1, i[k]);
    setAvisoBusca(`✓ ${i.descricao}: ${ja + 1} ${k}(s) para estornar.`);
    setBusca('');
  };
  const parcial = useMutation({
    mutationFn: () => api<{ credito: number; pecas: number; parcelaReduzida?: number }>(`/maletas/${maletaId}/estornar-parcial`, { corpo: { motivo: motivo.trim(), itens: escolhidas.map(([produtoId, q]) => ({ produtoId, ...q })) } }),
    onSuccess: () => { rQtd.descartar(); qc.invalidateQueries(); },
  });
  if (parcial.data)
    return (
      <div className="cartao coluna aviso ok" style={{ marginBottom: 14 }}>
        <b>Estorno parcial feito.</b>
        <span>{parcial.data.pecas} peça(s) voltaram para a maleta, que está aberta de novo. A conta do acerto foi refeita sem essas peças. {parcial.data.parcelaReduzida ? `A parcela em aberto baixou ${reais(parcial.data.parcelaReduzida)}. ` : ''}{parcial.data.credito > 0 ? `${reais(parcial.data.credito)} que ela já tinha pago por essas peças viraram crédito, abatido no próximo acerto. ` : ''}Agora inclua a peça esquecida (se for o caso) e faça o acerto do que faltou.</span>
        <div><button className="botao claro" onClick={fechar}>Fechar</button></div>
      </div>
    );
  const estornar = useMutation({
    mutationFn: () => api<{ parcelasCanceladas: number; viraCredito: number }>(`/maletas/${maletaId}/estornar-acerto`, { corpo: { motivo: motivo.trim() } }),
    // Como no Jueri: reabre o acerto e já leva para a tela de acerto com tudo como estava, para corrigir e fechar de novo.
    onSuccess: () => { qc.invalidateQueries(); navegarAcerto(`/maletas/${maletaId}/acerto`); },
  });
  if (estornar.data)
    return (
      <div className="cartao coluna aviso ok" style={{ marginBottom: 14 }}>
        <b>Acerto estornado.</b>
        <span>A maleta está aberta de novo com as peças, e {estornar.data.parcelasCanceladas} parcela(s) do acerto foram canceladas (e os boletos apagados no Asaas).{estornar.data.viraCredito > 0 ? ` ${reais(estornar.data.viraCredito)} que já tinham sido pagos viraram crédito da representante.` : ''}</span>
        <div><button className="botao claro" onClick={fechar}>Fechar</button></div>
      </div>
    );
  return (
    <div className="cartao coluna" style={{ marginBottom: 14 }}>
      <h3 style={{ margin: 0 }}>{tipo === 'total' ? 'Reabrir o acerto' : 'Estornar algumas peças'}{acerto ? ` de ${data(acerto.data)}` : ''}</h3>
      {tipo === 'parcial' ? (
        <>
          <p className="muted" style={{ margin: 0 }}>
            Escolha as peças que voltam para a maleta (ex.: marcada como devolvida mas foi vendida, ou lançada errado). O acerto e as parcelas já lançados ficam como estão;
            o que ela pagou por essas peças vira crédito, abatido no próximo acerto. A maleta volta aberta: inclua a peça esquecida, se for o caso, e faça o acerto do que faltou.
          </p>
          <div className="flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="campo" style={{ flex: '1 1 260px', margin: 0 }}>
              <span>Bipe ou digite a peça (código, referência ou nome)</span>
              <input value={busca} onChange={(e) => { setBusca(e.target.value); setAvisoBusca(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); bipar(); } }} placeholder="Ex.: 17387002 ou anel estrela" autoFocus style={{ fontSize: 16 }} />
            </label>
            <label className="campo" style={{ margin: 0 }}>
              <span>Estornar como</span>
              <select value={como} onChange={(e) => setComo(e.target.value as typeof como)}>
                <option value="devolvida">Devolvida</option>
                <option value="vendida">Vendida</option>
                <option value="perdida">Perdida</option>
              </select>
            </label>
            <button className="botao claro" disabled={!busca.trim()} onClick={bipar}>Incluir</button>
          </div>
          {avisoBusca && <span className={avisoBusca.startsWith('✓') ? 'muted' : ''} style={{ fontSize: 13, color: avisoBusca.startsWith('✓') ? 'var(--ok, #2e7d32)' : 'var(--erro)' }}>{avisoBusca}</span>}
          <div style={{ overflowX: 'auto' }}>
          <table className="tabela">
            <thead><tr><th>Peça</th><th className="num">Vendida</th><th className="num">Devolvida</th><th className="num">Perdida</th></tr></thead>
            <tbody>
              {!visiveis.length && <tr><td colSpan={4} className="muted">Nenhuma peça com "{busca}" neste acerto.</td></tr>}
              {visiveis.map((i) => (
                <tr key={i.produtoId}>
                  <td>{i.descricao}<div className="muted" style={{ fontSize: 12 }}>{i.codigoBarras} · {reais(i.preco)}</div></td>
                  {(['vendida', 'devolvida', 'perdida'] as const).map((k) => (
                    <td key={k} className="num">{i[k] > 0 ? <input type="number" min={0} max={i[k]} value={qtd[i.produtoId]?.[k] ?? 0} onChange={(e) => mudar(i.produtoId, k, Number(e.target.value), i[k])} style={{ width: 64 }} title={`até ${i[k]}`} /> : <span className="muted">—</span>}{i[k] > 0 && <span className="muted" style={{ fontSize: 12 }}> /{i[k]}</span>}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <label className="campo"><span>Motivo</span><input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: esqueci de lançar a venda do anel" maxLength={300} /></label>
          {parcial.error && <Erro erro={parcial.error} />}
          <div className="flex">
            <button className="botao perigo" disabled={motivo.trim().length < 3 || !escolhidas.length || parcial.isPending} onClick={() => parcial.mutate()}>{parcial.isPending ? 'Estornando…' : `Estornar ${escolhidas.length} peça(s)`}</button>
            <button className="botao claro" onClick={fechar}>Desistir</button>
          </div>
          <button className="link" style={{ alignSelf: 'flex-start', fontSize: 13 }} onClick={() => setTipo('total')}>← Voltar: reabrir o acerto inteiro para corrigir</button>
        </>
      ) : <>
      <p style={{ margin: 0 }}>
        Como no Jueri: o acerto volta a ficar aberto e você vai para a tela de acerto <b>com tudo como estava lançado</b> (vendidas, devolvidas e perdidas).
        Corrija só o que estava errado — tire a peça, mude de vendida para devolvida, inclua a que faltou — e feche o acerto de novo.
      </p>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        As parcelas deste acerto são canceladas (boletos apagados no Asaas) e saem de novo no acerto corrigido. O que já foi pago de verdade vira crédito dela e é abatido no acerto novo.
      </p>
      <label className="campo"><span>Motivo</span><input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ex.: lancei o anel como vendido, mas voltou" maxLength={300} /></label>
      <label className="check"><input type="checkbox" checked={certeza} onChange={(e) => setCerteza(e.target.checked)} /> Entendi: o acerto será reaberto para corrigir</label>
      {estornar.error && <Erro erro={estornar.error} />}
      <div className="flex" style={{ flexWrap: 'wrap' }}>
        <button className="botao perigo" disabled={motivo.trim().length < 3 || !certeza || estornar.isPending} onClick={() => estornar.mutate()}>{estornar.isPending ? 'Reabrindo…' : 'Reabrir e corrigir o acerto'}</button>
        <button className="botao claro" onClick={fechar}>Desistir</button>
      </div>
      <button className="link" style={{ alignSelf: 'flex-start', fontSize: 13 }} onClick={() => setTipo('parcial')}>Outra opção: estornar só algumas peças, sem refazer o acerto</button>
      </>}
    </div>
  );
}

const FORMAS: [string, string][] = [['pix', 'Pix'], ['dinheiro', 'Dinheiro'], ['debito', 'Cartão de débito'], ['credito', 'Cartão de crédito'], ['deposito', 'Depósito/transferência']];
const NOME_FORMA: Record<string, string> = Object.fromEntries([...FORMAS, ['boleto', 'Boleto']]);

/** Pagamento do acerto na própria maleta: dar baixa (como pagou e em que conta) ou gerar Pix/boleto. */
function ReceberAcerto({ maletaId, parcelas }: { maletaId: string; parcelas: any[] }) {
  const qc = useQueryClient();
  const [qs] = useSearchParams();
  const destacar = qs.get('receber') === '1';
  const abertas = parcelas.filter((p) => p.status === 'aberto' || p.status === 'protestado');
  const contas = useQuery({ queryKey: ['maletas', 'contas-recebimento'], queryFn: () => api<{ id: string; nome: string }[]>('/maletas/recebimento/contas'), enabled: abertas.length > 0 && pode('maletas', 'editar') });
  const [escolha, setEscolha] = useState<Record<string, { forma: string; contaId: string; valor?: string }>>({});
  const [comprovante, setComprovante] = useState<string | null>(null);
  const receber = useMutation({
    mutationFn: (p: { tituloId: string; formaPagamento: string; contaId: string | null; valorRecebido?: number | null }) => api(`/maletas/${maletaId}/receber`, { corpo: p }),
    onSuccess: (_r, p) => { setComprovante(p.tituloId); qc.invalidateQueries({ queryKey: ['maleta', maletaId] }); },
  });
  const cobrar = useMutation({
    mutationFn: (p: { tituloId: string; tipo: 'PIX' | 'BOLETO' }) => api(`/maletas/${maletaId}/cobrar`, { corpo: p }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['maleta', maletaId] }),
  });
  const copiar = (t: string) => navigator.clipboard?.writeText(t).catch(() => undefined);
  return (
    <div className={`cartao coluna ${destacar && abertas.length ? 'destaque-receber' : ''}`} style={{ marginBottom: 14, ...(destacar && abertas.length ? { outline: '2px solid var(--dourado)' } : {}) }}>
      <div className="flex" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ margin: 0 }}>Pagamento do acerto</h3>
        <a className="botao claro pequeno" href={`/imprimir/maleta/${maletaId}?via=termo`} target="_blank" rel="noreferrer">📄 Pedido detalhado do acerto (PDF)</a>
      </div>
      {comprovante && <ComprovantePagamento key={comprovante} tituloId={comprovante} maletaId={maletaId} titulo="Baixa feita. Comprovante de pagamento" fechar={() => setComprovante(null)} />}
      {destacar && abertas.length > 0 && <div className="aviso">Acerto fechado. Agora registre o pagamento: escolha como ela pagou e clique em <b>Dar baixa</b>, ou gere o Pix/boleto para ela pagar.</div>}
      <table className="tabela">
        <thead><tr><th>Parcela</th><th>Vencimento</th><th className="num">Valor</th><th>Situação</th><th></th></tr></thead>
        <tbody>
          {parcelas.map((p) => {
            const aberta = p.status === 'aberto' || p.status === 'protestado';
            const e = escolha[p.id] ?? { forma: p.formaPagamento && p.formaPagamento !== 'boleto' ? p.formaPagamento : 'pix', contaId: '' };
            return (
              <tr key={p.id}>
                <td>{p.descricao}</td>
                <td>{data(p.vencimento)}</td>
                <td className="num"><b>{reais(p.valor)}</b></td>
                <td>{aberta ? <span className="etiqueta alerta">Em aberto</span> : p.status === 'pago' ? <><span className="etiqueta ok">Pago {data(p.pagoEm)}{p.formaPagamento ? ` · ${NOME_FORMA[p.formaPagamento] ?? p.formaPagamento}` : ''}</span> <button className="link" onClick={() => setComprovante(p.id)}>Comprovante</button></> : <span className="etiqueta neutra">{p.status}</span>}</td>
                <td>
                  {aberta && pode('maletas', 'editar') && (
                    <div className="coluna" style={{ gap: 6 }}>
                      <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <select value={e.forma} onChange={(ev) => setEscolha({ ...escolha, [p.id]: { ...e, forma: ev.target.value } })} aria-label="Como pagou">{FORMAS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
                        <select value={e.contaId} onChange={(ev) => setEscolha({ ...escolha, [p.id]: { ...e, contaId: ev.target.value } })} aria-label="Conta"><option value="">Conta (opcional)</option>{contas.data?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select>
                        <label style={{ fontSize: 12 }} title="Recebeu menos (ex.: multa e juros perdoados)? Digite o valor: a parcela é quitada e a diferença fica como desconto.">Recebido R$ <input value={e.valor ?? centavosParaTexto(p.valor)} onChange={(ev) => setEscolha({ ...escolha, [p.id]: { ...e, valor: ev.target.value } })} inputMode="decimal" style={{ width: 90 }} /></label>
                        <button className="botao pequeno" disabled={receber.isPending} onClick={() => { const v = e.valor != null ? paraCentavos(e.valor) : p.valor; if (v < p.valor && !window.confirm(`Quitar a parcela de ${reais(p.valor)} recebendo ${reais(v)}?\n\nA diferença de ${reais(p.valor - v)} fica como desconto (multa e juros perdoados).`)) return; receber.mutate({ tituloId: p.id, formaPagamento: e.forma, contaId: e.contaId || null, valorRecebido: v }); }}>Dar baixa</button>
                      </div>
                      <div className="flex" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {p.cobrancaUrl ? (
                          <>
                            <a className="link" href={p.cobrancaUrl} target="_blank" rel="noreferrer">Abrir {p.cobrancaTipo === 'PIX' ? 'Pix' : 'boleto'}</a>
                            <button className="link" onClick={() => copiar(p.cobrancaUrl)}>Copiar link</button>
                            {p.pixCopiaCola && <button className="link" onClick={() => copiar(p.pixCopiaCola)}>Copiar Pix copia e cola</button>}
                          </>
                        ) : (
                          <>
                            <button className="botao claro pequeno" disabled={cobrar.isPending} onClick={() => cobrar.mutate({ tituloId: p.id, tipo: 'PIX' })}>Gerar Pix</button>
                            <button className="botao claro pequeno" disabled={cobrar.isPending} onClick={() => cobrar.mutate({ tituloId: p.id, tipo: 'BOLETO' })}>Gerar boleto</button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {receber.error && <Erro erro={receber.error} />}
      {cobrar.error && <Erro erro={cobrar.error} />}
    </div>
  );
}

/** Boleto do que ela deve pelas vendas lançadas (pré-baixa): sai sozinho X dias antes do acerto ou à mão aqui. */
function BoletoPrebaixa({ m }: { m: any }) {
  const qc = useQueryClient();
  const previa = useQuery({ queryKey: ['maleta', m.id, 'prebaixa-boleto', m.prebaixaEm], queryFn: () => api<{ pecas: number; valor: number }>(`/maletas/${m.id}/boleto-prebaixa`) });
  const disparar = useMutation({ mutationFn: () => api<{ url: string | null; valor: number; whatsapp: string; jaExistia: boolean }>(`/maletas/${m.id}/boleto-prebaixa`, { corpo: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['maleta', m.id] }) });
  const atual = m.prebaixaCobrancaId && previa.data && m.prebaixaValor === previa.data.valor;
  return (
    <div className="cartao flex entre" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
      <div>
        <h3>Boleto da pré-baixa</h3>
        <p className="muted" style={{ margin: 0 }}>
          {previa.data ? <>Pelas vendas lançadas ({previa.data.pecas} peça(s)), ela deve <b>{reais(previa.data.valor)}</b> já com a comissão. </> : 'Calculando… '}
          Pago, vira crédito no acerto: é só dar a baixa e mandar o novo pedido.
        </p>
        {m.prebaixaPagaEm ? <div className="aviso ok" style={{ margin: '6px 0 0' }}>Pago em {data(m.prebaixaPagaEm)} ({reais(m.prebaixaValor)}): virou crédito. Faça a baixa e monte o novo pedido.</div>
          : m.prebaixaCobrancaId ? <div className="muted" style={{ marginTop: 4 }}>Boleto de {reais(m.prebaixaValor)} enviado {m.prebaixaBoletoEm ? dataHora(m.prebaixaBoletoEm) : ''}, vence {data(m.prebaixaVencimento)}.{m.prebaixaUrl && <> <a className="link" href={m.prebaixaUrl} target="_blank" rel="noreferrer">Abrir boleto</a></>}{!atual && previa.data && ' As vendas mudaram: ao disparar de novo, o boleto antigo é cancelado.'}</div>
          : m.prebaixaBoletoEm ? <div className="muted" style={{ marginTop: 4 }}>A rotina tentou emitir em {dataHora(m.prebaixaBoletoEm)} e não conseguiu. Dispare à mão.</div> : null}
        {disparar.data && <div className="aviso ok" style={{ margin: '6px 0 0' }}>Boleto de {reais(disparar.data.valor)} {disparar.data.jaExistia ? 'reaproveitado' : 'emitido'} · WhatsApp: {disparar.data.whatsapp}.</div>}
        {disparar.error && <Erro erro={disparar.error} />}
      </div>
      {!m.prebaixaPagaEm && pode('maletas', 'editar') && <button className="botao" disabled={disparar.isPending || !previa.data?.valor} onClick={() => disparar.mutate()}>{disparar.isPending ? 'Enviando…' : m.prebaixaCobrancaId ? 'Reenviar boleto' : 'Emitir e mandar no WhatsApp'}</button>}
    </div>
  );
}

/** Escolhe o que imprimir com o pedido (com fotos): promissória, contrato e/ou boleto de garantia. */
function EscolherImpressao({ m, fechar }: { m: any; fechar: () => void }) {
  const qc = useQueryClient();
  const promissoria = m.documentos?.find((d: any) => d.tipo === 'promissoria');
  const contrato = m.documentos?.find((d: any) => d.tipo === 'contrato');
  const [p, setP] = useState({ promissoria: !!promissoria, contrato: false, boleto: false });
  const valorAgora = m.totais?.valor ?? 0;
  const boletoAtual = m.garantiaCobrancaId && !m.garantiaPagaEm && m.garantiaValor === valorAgora;
  const gerar = useMutation({ mutationFn: () => api(`/maletas/${m.id}/boleto-garantia`, { corpo: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['maleta', m.id] }) });
  const abrir = () => {
    const partes = ['pedido', ...(p.promissoria ? ['promissoria'] : []), ...(p.contrato ? ['contrato'] : []), ...(p.boleto ? ['boleto'] : [])].join(',');
    window.open(`/imprimir/maleta/${m.id}?via=pedido&partes=${partes}`, '_blank');
  };
  const precisaBoleto = p.boleto && !boletoAtual;
  return (
    <div className="cartao coluna" style={{ marginBottom: 14 }}>
      <h3 style={{ margin: 0 }}>Imprimir</h3>
      <label className="check"><input type="checkbox" checked disabled /> Pedido com as fotos das peças</label>
      <label className="check"><input type="checkbox" checked={p.promissoria} disabled={!promissoria} onChange={(e) => setP({ ...p, promissoria: e.target.checked })} /> Nota promissória{!promissoria ? ' (esta maleta não tem)' : ''}</label>
      <label className="check"><input type="checkbox" checked={p.contrato} disabled={!contrato} onChange={(e) => setP({ ...p, contrato: e.target.checked })} /> Contrato da representante{!contrato ? ' (não tem contrato)' : ''}</label>
      <label className="check"><input type="checkbox" checked={p.boleto} onChange={(e) => setP({ ...p, boleto: e.target.checked, promissoria: e.target.checked ? false : p.promissoria })} /> Boleto bancário de garantia (no lugar da promissória)</label>
      {p.boleto && (
        <div className="aviso" style={{ fontSize: 13 }}>
          Boleto do valor da maleta ({reais(valorAgora)}), vencendo no acerto ({data(m.dataLimite)}), emitido no Asaas. No acerto ele é cancelado e sai o boleto só do que ela vendeu; se ela pagar este, vira crédito.
          {m.garantiaCobrancaId && !boletoAtual && !m.garantiaPagaEm && <div style={{ marginTop: 4 }}><b>A maleta mudou desde o último boleto ({reais(m.garantiaValor)}):</b> ao emitir, o antigo é cancelado.</div>}
          {m.garantiaPagaEm && <div style={{ marginTop: 4 }}>O boleto de garantia já foi pago em {data(m.garantiaPagaEm)} (virou crédito).</div>}
          {precisaBoleto && <div style={{ marginTop: 8 }}><button className="botao pequeno" disabled={gerar.isPending} onClick={() => gerar.mutate()}>{gerar.isPending ? 'Emitindo…' : 'Emitir o boleto agora'}</button></div>}
          {boletoAtual && <div style={{ marginTop: 4 }}>Boleto emitido: {reais(m.garantiaValor)}, vence {data(m.garantiaVencimento)}.{m.garantiaUrl && <> <a className="link" href={m.garantiaUrl} target="_blank" rel="noreferrer">Abrir boleto</a></>}</div>}
          {gerar.error && <Erro erro={gerar.error} />}
        </div>
      )}
      <div className="flex">
        <button className="botao" disabled={precisaBoleto} onClick={abrir}>Imprimir</button>
        <a className="botao claro" href={`/imprimir/maleta/${m.id}?via=separacao`} target="_blank" rel="noreferrer">Lista de separação</a>
        {m.acertos?.length > 0 && <a className="botao claro" href={`/imprimir/maleta/${m.id}?via=termo`} target="_blank" rel="noreferrer">Pedido detalhado (acerto)</a>}
        <button className="botao claro" onClick={fechar}>Fechar</button>
      </div>
    </div>
  );
}

/** "Enviar e-mail?" do fim (montagem, alterações, acerto): mostra a mensagem e manda por e-mail e/ou WhatsApp. */
function PerguntarEnvio({ maletaId, momento, fechar }: { maletaId: string; momento: 'montagem' | 'alteracao' | 'acerto'; fechar: () => void }) {
  const previa = useQuery({ queryKey: ['maleta-aviso', maletaId, momento], queryFn: () => api<{ assunto: string; texto: string; email: string | null; telefone: string | null }>(`/maletas/${maletaId}/aviso?momento=${momento}`) });
  const [canais, setCanais] = useState<{ email: boolean; whatsapp: boolean } | null>(null);
  const [ver, setVer] = useState(false);
  const enviar = useMutation({ mutationFn: (c: { email: boolean; whatsapp: boolean }) => api<{ email?: string; whatsapp?: string }>(`/maletas/${maletaId}/avisar`, { corpo: { momento, ...c } }) });
  const p = previa.data;
  const c = canais ?? { email: !!p?.email, whatsapp: !!p?.telefone };
  const titulo = momento === 'montagem' ? 'Maleta pronta' : momento === 'alteracao' ? 'Alterações finalizadas' : 'Acerto fechado';
  if (enviar.data)
    return (
      <div className={`aviso ${Object.values(enviar.data).every((v) => v === 'enviado') ? 'ok' : 'alerta'}`} style={{ marginBottom: 14 }}>
        {enviar.data.email && <div>E-mail: {enviar.data.email}</div>}
        {enviar.data.whatsapp && <div>WhatsApp: {enviar.data.whatsapp}</div>}
        <button className="botao claro pequeno" style={{ marginTop: 6 }} onClick={fechar}>Fechar</button>
      </div>
    );
  return (
    <div className="cartao coluna" style={{ marginBottom: 14, outline: '2px solid var(--dourado)' }}>
      <h3 style={{ margin: 0 }}>{titulo}: enviar para a consultora?</h3>
      {momento === 'acerto' && <div><a className="link" href={`/imprimir/maleta/${maletaId}?via=termo`} target="_blank" rel="noreferrer">📄 Abrir o pedido detalhado do acerto (PDF) para imprimir ou mandar junto</a></div>}
      {previa.isLoading && <Carregando />}
      {previa.error && <Erro erro={previa.error} />}
      {p && (
        <>
          <div className="flex" style={{ gap: 16, flexWrap: 'wrap' }}>
            <label className="check"><input type="checkbox" checked={c.email} disabled={!p.email} onChange={(e) => setCanais({ ...c, email: e.target.checked })} /> E-mail{p.email ? ` (${p.email})` : ' (sem e-mail no cadastro)'}</label>
            <label className="check"><input type="checkbox" checked={c.whatsapp} disabled={!p.telefone} onChange={(e) => setCanais({ ...c, whatsapp: e.target.checked })} /> WhatsApp{p.telefone ? '' : ' (sem telefone no cadastro)'}</label>
          </div>
          <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setVer(!ver)}>{ver ? 'Esconder a mensagem' : 'Ver a mensagem'}</button>
          {ver && <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, background: 'var(--fundo-2, #f4ede3)', padding: 10, borderRadius: 8, margin: 0 }}>{p.texto}</pre>}
          {enviar.error && <Erro erro={enviar.error} />}
          <div className="flex">
            <button className="botao" disabled={(!c.email && !c.whatsapp) || enviar.isPending} onClick={() => enviar.mutate(c)}>{enviar.isPending ? 'Enviando…' : 'Enviar'}</button>
            <button className="botao claro" onClick={fechar}>Não enviar</button>
          </div>
        </>
      )}
    </div>
  );
}

/** Onde a maleta está: a equipe muda por aqui (a conferência da saída e da volta também muda sozinha). */
/** Manda pelo WhatsApp do sistema (sem abrir o WhatsApp do computador), numa mensagem só, os links escolhidos. */
function EnviarPeloSistema({ maleta: m }: { maleta: any }) {
  const pendentes = (m.documentos ?? []).filter((d: any) => d.status === 'pendente');
  const [aberto, setAberto] = useState(false);
  const [sel, setSel] = useState<{ pedido: boolean; catalogo: boolean; docs: string[] }>({ pedido: true, catalogo: !!m.catalogoSlug, docs: pendentes.map((d: any) => d.id) });
  const enviar = useMutation({ mutationFn: () => api<{ itens: number }>(`/maletas/${m.id}/enviar-whatsapp`, { corpo: { pedido: sel.pedido, catalogo: sel.catalogo, documentos: sel.docs } }) });
  const nome = (t: string) => (t === 'promissoria' ? 'Nota promissória' : t === 'contrato' ? 'Contrato' : t);
  if (!aberto) return <button className="botao" onClick={() => { setAberto(true); enviar.reset(); }}>Enviar no WhatsApp</button>;
  return (
    <div className="cartao coluna" style={{ gap: 6, padding: 12, minWidth: 280 }}>
      <b>Enviar pelo WhatsApp do sistema para {m.representante.split(' ')[0]}</b>
      <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={sel.pedido} onChange={(e) => setSel({ ...sel, pedido: e.target.checked })} /> Link do pedido nº {m.numero}</label>
      {m.catalogoSlug && <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={sel.catalogo} onChange={(e) => setSel({ ...sel, catalogo: e.target.checked })} /> Catálogo para as clientes</label>}
      {pendentes.map((d: any) => <label key={d.id} className="check" style={{ margin: 0 }}><input type="checkbox" checked={sel.docs.includes(d.id)} onChange={(e) => setSel({ ...sel, docs: e.target.checked ? [...sel.docs, d.id] : sel.docs.filter((x) => x !== d.id) })} /> {nome(d.tipo)} para assinar</label>)}
      <span className="muted" style={{ fontSize: 12 }}>Vai numa mensagem só, pelo número com que ela já conversa com a Aritana.</span>
      {enviar.isSuccess ? <span className="etiqueta ok" style={{ alignSelf: 'flex-start' }}>Enviado ✓</span> : enviar.error ? <Erro erro={enviar.error} /> : null}
      <div className="flex" style={{ gap: 6 }}>
        <button className="botao" disabled={enviar.isPending || (!sel.pedido && !sel.catalogo && !sel.docs.length)} onClick={() => enviar.mutate()}>{enviar.isPending ? 'Enviando…' : 'Enviar agora'}</button>
        <button className="botao claro" onClick={() => setAberto(false)}>Fechar</button>
      </div>
    </div>
  );
}

/** Um documento só pelo WhatsApp do sistema. */
function EnviarDocumento({ id }: { id: string }) {
  const enviar = useMutation({ mutationFn: () => api<{ whatsapp?: string }>(`/documentos/${id}/enviar`, { corpo: { whatsapp: true, email: false } }) });
  const r = enviar.data?.whatsapp;
  return (
    <>
      <button className="botao claro" disabled={enviar.isPending} onClick={() => enviar.mutate()}>{enviar.isPending ? 'Enviando…' : r === 'enviado' ? 'Enviado ✓' : 'Enviar pelo WhatsApp'}</button>
      {r && r !== 'enviado' && <span className="menos" style={{ fontSize: 12 }}>{r}</span>}
      {enviar.error && <Erro erro={enviar.error} />}
    </>
  );
}

function MudarEtapa({ id, etapa }: { id: string; etapa?: string | null }) {
  const qc = useQueryClient();
  const m = useMutation({ mutationFn: (e: string) => api(`/maletas/${id}/etapa`, { corpo: { etapa: e } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['maleta', id] }) });
  if (!pode('maletas', 'editar')) return <span className="etiqueta neutra">{ETAPAS_MALETA.find((e) => e[0] === etapa)?.[1] ?? 'Criada'}</span>;
  return (
    <select aria-label="Onde a maleta está" value={etapa ?? 'criada'} disabled={m.isPending} onChange={(e) => m.mutate(e.target.value)} style={{ width: 'auto', padding: '2px 6px', fontSize: 13 }}>
      {ETAPAS_MALETA.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
    </select>
  );
}


/** Corrige a data em que o acerto foi feito (só a gerência). Não recalcula multa, juros, comissão nem parcelas. */
function CorrigirDataAcerto({ maletaId, acerto }: { maletaId: string; acerto: { id: string; data: string } }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [dataNova, setDataNova] = useState(acerto.data);
  const [motivo, setMotivo] = useState('');
  const salvar = useMutation({
    mutationFn: () => api(`/maletas/${maletaId}/acertos/${acerto.id}/data`, { corpo: { data: dataNova, motivo } }),
    onSuccess: () => { setAberto(false); qc.invalidateQueries({ queryKey: ['maleta', maletaId] }); },
  });
  if (!aberto) return <button className="link" onClick={() => setAberto(true)}>Corrigir data</button>;
  return (
    <span className="flex" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <input type="date" value={dataNova} max={new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)} onChange={(e) => setDataNova(e.target.value)} />
      <input placeholder="Motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} style={{ width: 160 }} />
      <button className="botao pequeno" disabled={salvar.isPending || motivo.trim().length < 3 || dataNova === acerto.data} onClick={() => salvar.mutate()}>Salvar</button>
      <button className="botao claro pequeno" onClick={() => setAberto(false)}>Cancelar</button>
      <span className="muted" style={{ fontSize: 12, width: '100%' }}>Muda só a data registrada (relatórios e comprovante). Multa, juros, comissão e parcelas não são recalculados.</span>
      {salvar.error && <Erro erro={salvar.error} />}
    </span>
  );
}

/** Envio pelos Correios: confere o endereço, imprime etiqueta e declaração de conteúdo e registra o rastreio. */
function EnvioCorreios({ id, fechar }: { id: string; fechar: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['correios', id], queryFn: () => api<DadosCorreios>(`/maletas/${id}/correios`) });
  const [codigo, setCodigo] = useState<string | null>(null);
  const [avisar, setAvisar] = useState(true);
  const salvar = useMutation({
    mutationFn: () => api<{ ok: true; aviso: { whatsapp?: string; email?: string } | null }>(`/maletas/${id}/envio`, { corpo: { codigoRastreio: (codigo ?? '').trim(), avisar } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['maleta', id] }); qc.invalidateQueries({ queryKey: ['correios', id] }); },
  });
  if (q.isLoading) return <div className="cartao"><Carregando /></div>;
  if (q.error) return <div className="cartao"><Erro erro={q.error} /></div>;
  const c = q.data!;
  const d = c.destinatario;
  const cod = codigo ?? c.codigoRastreio ?? '';
  const abrir = (qs: string) => window.open(`/imprimir/maleta/${id}/correios?${qs}`, '_blank');
  return (
    <div className="cartao" style={{ marginBottom: 16 }}>
      <h3 style={{ marginTop: 0 }}>Envio pelos Correios</h3>
      <div className="grade-2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        <div>
          <div className="rotulo">Destinatário</div>
          <div><b>{d.nome}</b></div>
          <div>{[d.logradouro, d.numero].filter(Boolean).join(', ')}{d.complemento ? ` · ${d.complemento}` : ''}</div>
          <div>{[d.bairro, d.cidade, d.uf].filter(Boolean).join(' · ')}</div>
          <div>CEP {d.cep || '—'}</div>
          <div style={{ marginTop: 6 }}>CPF: {d.documento ? fmtDoc(d.documento) : '—'}</div>
          <div>Telefone: {d.telefone ? telefone(d.telefone) : '—'}{d.telefone2 ? ` · ${telefone(d.telefone2)}` : ''}</div>
          <div>E-mail: {d.email || '—'}</div>
          {c.faltando.length > 0 && <div className="alerta-texto" style={{ color: '#a5452f', marginTop: 6 }}>Falta no cadastro: <b>{c.faltando.join(', ')}</b>. <Link to={`/rede/${c.pessoaId}`}>Completar o cadastro</Link></div>}
        </div>
        <div>
          <div className="rotulo">Remetente</div>
          <div><b>{c.remetente.nome}</b></div>
          <div>{c.remetente.endereco || '—'}</div>
          <div>CEP {c.remetente.cep || '—'}</div>
          {c.faltandoRemetente.length > 0 && <div style={{ color: '#a5452f', marginTop: 6 }}>Falta {c.faltandoRemetente.join(' e ')} da empresa (Configurações › Empresas).</div>}
          <div style={{ marginTop: 6 }}>{c.pecas} peça(s) · {reais(c.valor)} · {c.notaFiscal?.numero ? `NF-e de remessa nº ${c.notaFiscal.numero}` : 'sem NF-e de remessa'}</div>
        </div>
      </div>
      <div className="flex" style={{ flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
        <button className="botao" onClick={() => abrir('via=etiqueta&formato=10x15')}>Etiqueta 10×15 (impressora térmica)</button>
        <button className="botao claro" onClick={() => abrir('via=etiqueta&formato=a4')}>Etiqueta em folha A4</button>
        <button className="botao claro" onClick={() => abrir('via=declaracao')}>Declaração de conteúdo</button>
      </div>
      <p style={{ fontSize: 12, color: '#776', margin: '8px 0 0' }}>Com NF-e de remessa autorizada, a etiqueta sai com o número da nota e a declaração de conteúdo não é necessária. Depois de postar, informe o código de rastreio: ele entra na etiqueta (se reimprimir) e vai para a consignatária.</p>
      <div className="flex" style={{ flexWrap: 'wrap', gap: 8, marginTop: 12, alignItems: 'center' }}>
        <input style={{ maxWidth: 240, textTransform: 'uppercase' }} placeholder="Código de rastreio (ex.: AB123456789BR)" value={cod} onChange={(e) => setCodigo(e.target.value)} />
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={avisar} onChange={(e) => setAvisar(e.target.checked)} /> Avisar a consignatária no WhatsApp e e-mail</label>
        <button className="botao" disabled={cod.trim().length < 5 || salvar.isPending} onClick={() => salvar.mutate()}>{salvar.isPending ? 'Salvando…' : 'Salvar rastreio (maleta em trânsito)'}</button>
        <button className="botao claro" onClick={fechar}>Fechar</button>
      </div>
      {salvar.error && <Erro erro={salvar.error} />}
      {salvar.data && <div style={{ marginTop: 8, color: '#3d6b3d' }}>Rastreio salvo e maleta marcada como em trânsito.{salvar.data.aviso ? ` WhatsApp: ${salvar.data.aviso.whatsapp ?? '—'} · E-mail: ${salvar.data.aviso.email ?? '—'}.` : ''}</div>}
    </div>
  );
}

/**
 * Peça com defeito dentro da maleta (como a coluna "Garantias" do pedido no Jueri): a peça sai da maleta sem ser
 * cobrada no acerto, vai para "Avarias e garantia" e abre uma ordem de garantia. Pode já colocar a peça nova no lugar.
 */
function GarantiaNaMaleta({ maletaId, origemId, pecasDaMaleta, fechar }: { maletaId: string; origemId?: string | null; pecasDaMaleta: PecaSugerida[]; fechar: () => void }) {
  const qc = useQueryClient();
  const navegar = useNavigate();
  const [pecas, setPecas] = useState<ItemLido[]>([]);
  const [novas, setNovas] = useState<ItemLido[]>([]);
  const [trocar, setTrocar] = useState(false);
  const [defeito, setDefeito] = useState('');
  const salvar = useMutation({
    mutationFn: () => api<{ id: string; numero: number; troca: boolean }>(`/garantia/maleta/${maletaId}`, {
      corpo: {
        itens: pecas.map((i) => ({ codigo: i.codigoBarras, quantidade: i.quantidade })),
        defeito,
        codigosTroca: trocar ? novas.flatMap((i) => Array.from({ length: i.quantidade }, () => i.codigoBarras)) : null,
      },
    }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['maleta', maletaId] }); qc.invalidateQueries({ queryKey: ['os'] }); setResultado(r); },
  });
  const [resultado, setResultado] = useState<{ id: string; numero: number; troca: boolean } | null>(null);
  const qtd = pecas.reduce((a, i) => a + i.quantidade, 0);
  if (resultado) {
    return (
      <div className="cartao coluna" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: 0 }}>Garantia registrada · OS nº {resultado.numero}</h3>
        <p style={{ margin: 0 }}>{resultado.troca ? 'A peça com defeito saiu da maleta e a peça nova já entrou no lugar.' : 'A peça com defeito saiu da maleta e não será cobrada no acerto. Decida a garantia (troca, crédito ou conserto) na ordem de serviço.'}</p>
        <div className="flex"><button className="botao" onClick={() => navegar(`/garantia?os=${resultado.id}`)}>Abrir a ordem</button><button className="botao claro" onClick={fechar}>Fechar</button></div>
      </div>
    );
  }
  return (
    <div className="cartao coluna" style={{ marginBottom: 14 }}>
      <h3 style={{ margin: 0 }}>Peça com defeito (garantia)</h3>
      <p className="muted" style={{ margin: 0 }}>A peça sai da maleta, não é cobrada no acerto e vai para "Avarias e garantia". Abre uma ordem de garantia no nome da revendedora.</p>
      <Leitor itens={pecas} mudar={setPecas} opcoes={pecasDaMaleta} />
      <label className="campo"><span>Defeito</span><input value={defeito} onChange={(e) => setDefeito(e.target.value)} placeholder="Ex.: pedra caiu, banho escureceu, fecho quebrado" /></label>
      <label className="check"><input type="checkbox" checked={trocar} onChange={(e) => setTrocar(e.target.checked)} /> Já colocar uma peça nova no lugar (troca na hora)</label>
      {trocar && (
        <div className="coluna">
          <div className="muted">Peças novas que entram na maleta (saem do estoque de origem):</div>
          <Leitor itens={novas} mudar={setNovas} exigirSaldo localId={origemId ?? undefined} />
        </div>
      )}
      {salvar.error && <Erro erro={salvar.error} />}
      <div className="flex">
        <button className="botao" disabled={!qtd || defeito.trim().length < 3 || (trocar && !novas.length) || salvar.isPending} onClick={() => salvar.mutate()}>{trocar ? 'Registrar garantia e trocar' : `Tirar ${qtd || ''} peça(s) para a garantia`}</button>
        <button className="botao claro" onClick={fechar}>Desistir</button>
      </div>
    </div>
  );
}
