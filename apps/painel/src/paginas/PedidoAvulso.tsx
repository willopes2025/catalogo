import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { api, ErroApi } from '../api';
import { reais } from '../formato';
import '../portal/portal.css';
import { AvisoRascunho, usarRascunho } from '../componentes/rascunho';

interface Peca { id: string; referencia: string; descricao: string; categoria: string | null; preco: number; foto: string | null }

/**
 * Link avulso (/pedido-pecas): a representante que ainda não usa o portal escolhe as peças da próxima maleta,
 * informa nome e CPF e o pedido cai em "Solicitações das representantes".
 */
export function PedidoAvulso() {
  const [busca, setBusca] = useState('');
  const [buscaAtiva, setBuscaAtiva] = useState('');
  const [cat, setCat] = useState('');
  // O pedido em montagem fica guardado no aparelho: se a pessoa sair da página, ao voltar está tudo lá.
  const [carrinho, setCarrinho, rasc] = usarRascunho<Record<string, { item: Peca; q: number }>>('pedido-avulso.carrinho', {});
  const [revisar, setRevisar] = useState(false);
  const [dados, setDados] = usarRascunho('pedido-avulso.dados', { nome: '', cpf: '', obs: '' }, (v) => !v.nome && !v.cpf && !v.obs);
  const { nome, cpf, obs } = dados;
  const setNome = (nome: string) => setDados((d) => ({ ...d, nome }));
  const setCpf = (cpf: string) => setDados((d) => ({ ...d, cpf }));
  const setObs = (obs: string) => setDados((d) => ({ ...d, obs }));
  useEffect(() => {
    const t = setTimeout(() => setBuscaAtiva(busca.trim()), 350);
    return () => clearTimeout(t);
  }, [busca]);
  const q = useInfiniteQuery({
    queryKey: ['pedido-avulso', buscaAtiva, cat],
    queryFn: ({ pageParam }) => api<{ itens: Peca[]; temMais: boolean; pagina: number; categorias: string[] }>(`/portal/pedido-avulso/catalogo?${new URLSearchParams({ busca: buscaAtiva, categoria: cat, pagina: String(pageParam) })}`),
    initialPageParam: 1,
    getNextPageParam: (u) => (u.temMais ? u.pagina + 1 : undefined),
  });
  const enviar = useMutation({
    mutationFn: () => api<{ numero: number; pecas: number }>('/portal/pedido-avulso', { corpo: { nome, cpf, observacao: obs || null, itens: Object.values(carrinho).map((c) => ({ produtoId: c.item.id, quantidade: c.q })) } }),
    // Enviado: limpa as peças e a observação (nome e CPF ficam para o próximo pedido).
    onSuccess: () => { setCarrinho({}); setObs(''); },
  });
  const itens = q.data?.pages.flatMap((p) => p.itens) ?? [];
  const categorias = q.data?.pages[0]?.categorias ?? [];
  const qtd = Object.values(carrinho).reduce((a, c) => a + c.q, 0);
  const valorPedido = Object.values(carrinho).reduce((a, c) => a + (c.item.preco ?? 0) * c.q, 0);
  const mudar = (item: Peca, d: number) => {
    const n = Math.max(0, Math.min(50, (carrinho[item.id]?.q ?? 0) + d));
    const novo = { ...carrinho };
    if (n === 0) delete novo[item.id];
    else novo[item.id] = { item, q: n };
    setCarrinho(novo);
  };
  const cpfFmt = (v: string) => v.replace(/\D/g, '').slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  const erro = enviar.error instanceof ErroApi ? enviar.error.message : enviar.error ? 'Não foi possível enviar. Tente de novo.' : null;

  if (enviar.isSuccess)
    return (
      <div className="p-app"><div className="p-entrar">
        <img src="/logo-marrom.png" alt="Aritana Semijoias" />
        <h1>Pedido enviado!</h1>
        <p className="p-suave p-centro">Pedido nº {enviar.data.numero} com {enviar.data.pecas} peça(s). A equipe da Aritana separa e fala com você pelo WhatsApp.</p>
      </div></div>
    );

  return (
    <div className="p-app" style={{ paddingBottom: 90 }}>
      <div style={{ maxWidth: 960, margin: '0 auto', padding: '16px max(16px, env(safe-area-inset-left, 0px))' }}>
        <div style={{ textAlign: 'center', marginBottom: 12 }}>
          <img src="/logo-marrom.png" alt="Aritana Semijoias" style={{ height: 54 }} />
          <h1 style={{ margin: '8px 0 4px' }}>Pedido de peças para a maleta</h1>
          <p className="p-suave">Escolha as peças, revise e informe seu nome e CPF. A equipe confirma pelo WhatsApp.</p>
        </div>
        <AvisoRascunho em={rasc.restaurado} descartar={rasc.descartar} texto="Seu pedido continua aqui, do jeito que você deixou" />
        {!revisar ? (
          <>
            <input className="p-busca" placeholder="Buscar por nome ou referência" value={busca} onChange={(e) => setBusca(e.target.value)} />
            {categorias.length > 1 && (
              <div className="p-chips" style={{ margin: '8px 0' }}>
                <button className={!cat ? 'ativo' : ''} onClick={() => setCat('')}>Todas</button>
                {categorias.map((c) => <button key={c} className={cat === c ? 'ativo' : ''} onClick={() => setCat(c)}>{c}</button>)}
              </div>
            )}
            {q.isLoading && <p className="p-suave p-centro">Carregando…</p>}
            {q.error && <div className="p-aviso erro">Não foi possível carregar as peças.</div>}
            <div className="p-vitrine">
              {itens.map((i) => {
                const n = carrinho[i.id]?.q ?? 0;
                return (
                  <div key={i.id} className="p-cartao p-produto">
                    {i.foto ? <img src={i.foto} alt="" loading="lazy" /> : <div className="p-foto" />}
                    <b>{i.descricao}</b>
                    <span className="p-suave">ref. {i.referencia}</span>
                    <span>{reais(i.preco)}</span>
                    {n ? (
                      <div className="p-contador"><button onClick={() => mudar(i, -1)}>−</button><span>{n}</span><button onClick={() => mudar(i, 1)}>+</button></div>
                    ) : (
                      <button className="p-botao claro" onClick={() => mudar(i, 1)}>Quero</button>
                    )}
                  </div>
                );
              })}
            </div>
            {q.data && !itens.length && <div className="p-cartao p-suave">Nenhuma peça encontrada.</div>}
            {q.hasNextPage && <button className="p-botao claro" style={{ marginTop: 12 }} disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Carregando…' : 'Ver mais peças'}</button>}
            {qtd > 0 && <div className="p-rodape-fixo"><b>{qtd} peça(s) · {reais(valorPedido)}</b><button className="p-botao" onClick={() => { setRevisar(true); window.scrollTo(0, 0); }}>Revisar e enviar</button></div>}
          </>
        ) : (
          <div className="p-col" style={{ maxWidth: 560, margin: '0 auto' }}>
            {Object.values(carrinho).map(({ item, q: n }) => (
              <div key={item.id} className="p-cartao p-linha" style={{ gap: 10, padding: '10px 12px' }}>
                {item.foto ? <img src={item.foto} alt="" style={{ width: 52, height: 52, objectFit: 'cover', borderRadius: 8 }} /> : null}
                <span style={{ flex: 1 }}>{item.descricao}<br /><span className="p-suave">ref. {item.referencia} · {reais(item.preco ?? 0)}{n > 1 ? ` · ${reais((item.preco ?? 0) * n)}` : ''}</span></span>
                <div className="p-contador"><button onClick={() => mudar(item, -1)}>−</button><span>{n}</span><button onClick={() => mudar(item, 1)}>+</button></div>
              </div>
            ))}
            <div className="p-cartao p-col">
              <label className="p-rotulo" htmlFor="pa-nome">Seu nome completo</label>
              <input id="pa-nome" className="p-busca" autoComplete="name" value={nome} onChange={(e) => setNome(e.target.value)} />
              <label className="p-rotulo" htmlFor="pa-cpf">Seu CPF</label>
              <input id="pa-cpf" className="p-busca" inputMode="numeric" placeholder="000.000.000-00" value={cpf} onChange={(e) => setCpf(cpfFmt(e.target.value))} />
              <label className="p-rotulo" htmlFor="pa-obs">Observação (opcional)</label>
              <textarea id="pa-obs" className="p-busca" rows={3} placeholder="Ex.: tamanho do anel, para um evento" value={obs} onChange={(e) => setObs(e.target.value)} />
              <span className="p-suave" style={{ fontSize: 12 }}>Usamos nome e CPF só para achar o seu cadastro de representante.</span>
            </div>
            {erro && <div className="p-aviso erro">{erro}</div>}
            <button className="p-botao" disabled={!qtd || nome.trim().length < 3 || cpf.replace(/\D/g, '').length !== 11 || enviar.isPending} onClick={() => enviar.mutate()}>{enviar.isPending ? 'Enviando…' : `Enviar pedido (${qtd} peça(s) · ${reais(valorPedido)})`}</button>
            <button className="p-link" onClick={() => setRevisar(false)}>Continuar escolhendo</button>
          </div>
        )}
      </div>
    </div>
  );
}
