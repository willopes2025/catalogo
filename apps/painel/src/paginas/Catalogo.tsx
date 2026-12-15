import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { reais } from '../formato';
import { Carregando, Erro } from '../componentes/ui';
import './catalogo.css';

interface Peca { id: string; codigo?: string | null; referencia: string; descricao: string; categoria: string | null; cor: string | null; tamanho: string | null; preco: number; foto: string | null; disponivel: number; origem?: 'maleta' | 'matriz' }
interface Vitrine {
  representante: { nome: string; cidade: string | null; uf: string | null; whatsapp: string | null; instagram: string | null };
  origem: 'maleta' | 'matriz' | null;
  pedidos: { ativo: boolean; entrega: boolean };
  pecas: Peca[];
}

/** Guarda a sacola no aparelho da cliente (some sozinha se o armazenamento não estiver disponível). */
function usarSacola(slug: string) {
  const chave = `aritana.sacola.${slug}`;
  const [itens, setItens] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(chave) ?? '{}');
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(chave, JSON.stringify(itens));
    } catch {
      /* sem armazenamento: a sacola dura até fechar a página */
    }
  }, [chave, itens]);
  return [itens, setItens] as const;
}

/** UTM do anúncio que trouxe a cliente, para o pedido saber de onde veio. */
const utmDaUrl = () => Object.fromEntries([...new URLSearchParams(window.location.search)].filter(([k]) => /^(utm_[a-z]+|ref)$/.test(k)));

/** Catálogo público da consultora (sem login): escolhe as peças, monta a sacola e envia o pedido. */
export function Catalogo() {
  const { slug = '' } = useParams();
  const q = useQuery({ queryKey: ['catalogo', slug], queryFn: () => api<Vitrine>(`/publico/catalogo/${slug}`) });
  const [busca, setBusca] = useState('');
  const [cat, setCat] = useState('');
  const [faixa, setFaixa] = useState('');
  const [pagina, setPagina] = useState(1);
  useEffect(() => setPagina(1), [busca, cat, faixa]);
  const [sacola, setSacola] = usarSacola(slug);
  const [fechando, setFechando] = useState(false);
  const [feito, setFeito] = useState<{ numero: number; numeros?: number[]; total: number; origem: string; mensagem: string | null } | null>(null);
  const [f, setF] = useState({ nome: '', telefone: '', cidade: '', entrega: 'combinar', endereco: '', observacao: '', consentimento: false, site: '' });
  const pecas = useMemo(() => {
    const lista = q.data?.pecas ?? [];
    const b = busca.trim().toLowerCase();
    const [min, max] = faixa ? faixa.split('-').map(Number) : [0, Infinity];
    return lista.filter((p) => (!cat || p.categoria === cat) && (!b || `${p.descricao} ${p.referencia} ${p.codigo ?? ''}`.toLowerCase().includes(b)) && p.preco >= min * 100 && p.preco <= (max || Infinity) * 100);
  }, [q.data, busca, cat, faixa]);
  const porId = useMemo(() => new Map((q.data?.pecas ?? []).map((p) => [p.id, p])), [q.data]);
  // Peça que acabou (vendida por outra cliente) sai da sacola sozinha.
  const naSacola = Object.entries(sacola).map(([id, qtd]) => ({ peca: porId.get(id), qtd })).filter((x): x is { peca: Peca; qtd: number } => !!x.peca && x.qtd > 0).map((x) => ({ ...x, qtd: Math.min(x.qtd, x.peca.disponivel) }));
  const total = naSacola.reduce((a, x) => a + x.peca.preco * x.qtd, 0);
  const qtdTotal = naSacola.reduce((a, x) => a + x.qtd, 0);
  const enviar = useMutation({
    mutationFn: () =>
      api<{ numero: number; numeros?: number[]; total: number; origem: string; mensagem: string | null }>(`/publico/catalogo/${slug}/pedido`, {
        corpo: { itens: naSacola.map((x) => ({ produtoId: x.peca.id, quantidade: x.qtd })), nome: f.nome, telefone: f.telefone, cidade: f.cidade || null, entrega: f.entrega, endereco: f.entrega === 'entregar' ? f.endereco : null, observacao: f.observacao || null, consentimento: f.consentimento, site: f.site, origem: utmDaUrl() },
      }),
    onSuccess: (r) => { setFeito(r); setSacola({}); setFechando(false); },
  });

  if (q.isLoading) return <Carregando />;
  if (q.error) return <div className="publico"><Erro erro={q.error} /></div>;
  const { representante: r, pedidos } = q.data!;
  const primeiro = r.nome.split(' ')[0];
  const categorias = [...new Set(q.data!.pecas.map((p) => p.categoria).filter(Boolean))] as string[];
  const num = (r.whatsapp ?? '').replace(/\D/g, '');
  const zap = (txt: string) => (num ? `https://wa.me/55${num}?text=${encodeURIComponent(txt)}` : null);
  const mudar = (id: string, qtd: number) => setSacola((s) => { const n = { ...s }; if (qtd <= 0) delete n[id]; else n[id] = qtd; return n; });

  if (feito) {
    return (
      <div className="publico cat-feito">
        <img src="/logo-creme.png" alt="Aritana Semijoias" className="cat-logo-escuro" />
        <h1>{(feito.numeros?.length ?? 1) > 1 ? `Pedidos nº ${feito.numeros!.join(' e ')} enviados!` : `Pedido nº ${feito.numero} enviado!`}</h1>
        <p>{feito.mensagem || `${primeiro} recebeu o seu pedido de ${reais(feito.total)} e vai falar com você pelo WhatsApp para combinar o pagamento e a entrega.`}</p>
        {zap(`Oi, ${primeiro}! Acabei de fazer o pedido nº ${feito.numero} pelo seu catálogo.`) && <a className="botao" href={zap(`Oi, ${primeiro}! Acabei de fazer o pedido nº ${feito.numero} pelo seu catálogo.`)!} target="_blank" rel="noreferrer">Avisar {primeiro} no WhatsApp</a>}
        <button className="botao claro" onClick={() => setFeito(null)}>Voltar ao catálogo</button>
      </div>
    );
  }

  const porPagina = 24;
  const paginas = Math.max(1, Math.ceil(pecas.length / porPagina));
  const pag = Math.min(pagina, paginas);
  const daPagina = pecas.slice((pag - 1) * porPagina, pag * porPagina);
  const irPara = (n: number) => { setPagina(n); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const linkZap = zap(`Oi, ${primeiro}! Vi o seu catálogo da Aritana.`);
  return (
    <div className="vt" style={{ paddingBottom: qtdTotal ? 96 : undefined }}>
      <header className="vt-topo">
        <div className="vt-topo-in">
          <span className="vt-quem" title={[r.cidade, r.uf].filter(Boolean).join(' · ')}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5Z" /></svg>
            {r.nome}
          </span>
          <img className="vt-logo" src="/logo-marrom.png" alt="Aritana Semijoias" />
          <span className="vt-acoes">
            {linkZap && <a className="vt-zap" href={linkZap} target="_blank" rel="noreferrer" aria-label={`Falar com ${primeiro} no WhatsApp`}>WhatsApp</a>}
            {pedidos.ativo && (
              <button className="vt-sacola" onClick={() => qtdTotal && setFechando(true)} aria-label={`Sacola com ${qtdTotal} peça(s)`}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M7 7V6a5 5 0 0 1 10 0v1h3l-1 14H5L4 7h3Zm2 0h6V6a3 3 0 0 0-6 0v1Z" /></svg>
                {qtdTotal > 0 && <b>{qtdTotal}</b>}
              </button>
            )}
          </span>
        </div>
      </header>
      <main className="vt-corpo">
        <div className="vt-busca">
          <input placeholder="Pesquise por descrição, código ou referência" value={busca} onChange={(e) => setBusca(e.target.value)} />
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Categoria"><option value="">Todas as categorias</option>{categorias.map((c) => <option key={c}>{c}</option>)}</select>
          <select value={faixa} onChange={(e) => setFaixa(e.target.value)} aria-label="Preço"><option value="">Qualquer preço</option><option value="0-100">Até R$ 100</option><option value="100-200">R$ 100 a 200</option><option value="200-0">Acima de R$ 200</option></select>
        </div>
        {pecas.length === 0 ? <div className="vt-vazio">Nenhuma peça encontrada. Fale com {primeiro} pelo WhatsApp.</div> : (
          <div className="vt-grade">
            {daPagina.map((p) => {
              const qtd = sacola[p.id] ?? 0;
              const quero = zap(`Oi, ${primeiro}! Vi no seu catálogo e quero: ${p.descricao} (ref. ${p.referencia}) · ${reais(p.preco)}`);
              return (
                <article key={p.id} className="vt-card">
                  <div className="vt-foto">{p.foto ? <img src={p.foto} alt={p.descricao} loading="lazy" /> : <span>{p.categoria ?? 'Semijoia'}</span>}</div>
                  <ul className="vt-dados">
                    {p.codigo && <li><span>Cód.:</span> {p.codigo}</li>}
                    <li><span>Ref.:</span> {p.referencia}</li>
                    {p.cor && <li><span>Cor:</span> {p.cor}</li>}
                    {p.tamanho && <li><span>Tamanho:</span> {p.tamanho}</li>}
                    <li><span>Estoque:</span> {p.disponivel}</li>
                  </ul>
                  <p className="vt-desc">{p.descricao}</p>
                  <div className="vt-preco">{reais(p.preco)}</div>
                  {pedidos.ativo ? (
                    qtd ? (
                      <div className="cat-qtd vt-qtd">
                        <button onClick={() => mudar(p.id, qtd - 1)} aria-label="Menos">−</button>
                        <b>{qtd}</b>
                        <button disabled={qtd >= p.disponivel} onClick={() => mudar(p.id, qtd + 1)} aria-label="Mais">+</button>
                      </div>
                    ) : (
                      <button className="vt-comprar" onClick={() => mudar(p.id, 1)}>
                        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M7 7V6a5 5 0 0 1 10 0v1h3l-1 14H5L4 7h3Zm2 0h6V6a3 3 0 0 0-6 0v1Z" /></svg>
                        Comprar
                      </button>
                    )
                  ) : quero && <a className="vt-comprar" href={quero} target="_blank" rel="noreferrer">Comprar</a>}
                </article>
              );
            })}
          </div>
        )}
        {paginas > 1 && (
          <nav className="vt-paginas" aria-label="Páginas">
            <button disabled={pag <= 1} onClick={() => irPara(pag - 1)} aria-label="Página anterior">‹</button>
            {Array.from({ length: paginas }, (_, i) => i + 1).filter((n) => n === 1 || n === paginas || Math.abs(n - pag) <= 2).map((n, i, arr) => (
              <span key={n} style={{ display: 'contents' }}>
                {i > 0 && n - arr[i - 1] > 1 && <span className="vt-reticencias">…</span>}
                <button className={n === pag ? 'ativo' : ''} onClick={() => irPara(n)}>{n}</button>
              </span>
            ))}
            <button disabled={pag >= paginas} onClick={() => irPara(pag + 1)} aria-label="Próxima página">›</button>
          </nav>
        )}
        <p className="vt-rodape">{pecas.length} peça(s) · Aritana Semijoias{r.instagram ? ` · @${r.instagram.replace(/^@/, '')}` : ''}</p>
      </main>

      {qtdTotal > 0 && !fechando && (
        <div className="cat-barra">
          <span><b>{qtdTotal}</b> peça{qtdTotal > 1 ? 's' : ''} · <b>{reais(total)}</b></span>
          <button className="botao" onClick={() => setFechando(true)}>Fazer pedido</button>
        </div>
      )}

      {fechando && (
        <div className="cat-fundo" onClick={() => setFechando(false)}>
          <form className="cat-painel" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); enviar.mutate(); }}>
            <div className="flex entre"><h2 style={{ margin: 0 }}>Seu pedido</h2><button type="button" className="botao claro pequeno" onClick={() => setFechando(false)} aria-label="Fechar">×</button></div>
            {naSacola.map(({ peca, qtd }) => (
              <div key={peca.id} className="cat-linha">
                <span>{peca.descricao}</span>
                <div className="cat-qtd">
                  <button type="button" onClick={() => mudar(peca.id, qtd - 1)} aria-label="Menos">−</button><b>{qtd}</b><button type="button" disabled={qtd >= peca.disponivel} onClick={() => mudar(peca.id, qtd + 1)} aria-label="Mais">+</button>
                </div>
                <b>{reais(peca.preco * qtd)}</b>
              </div>
            ))}
            <div className="cat-linha"><span>Total</span><b style={{ fontSize: 20 }}>{reais(total)}</b></div>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>O pagamento é combinado com {primeiro} pelo WhatsApp depois do envio.</p>
            <label>Seu nome<input required value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} autoComplete="name" /></label>
            <label>WhatsApp com DDD<input required inputMode="tel" value={f.telefone} onChange={(e) => setF({ ...f, telefone: e.target.value })} autoComplete="tel" placeholder="(27) 99999-0000" /></label>
            <label>Cidade<input value={f.cidade} onChange={(e) => setF({ ...f, cidade: e.target.value })} autoComplete="address-level2" /></label>
            <label>Entrega
              <select value={f.entrega} onChange={(e) => setF({ ...f, entrega: e.target.value })}>
                <option value="combinar">Combinar com {primeiro}</option>
                <option value="retirar">Vou retirar</option>
                {pedidos.entrega && <option value="entregar">Quero receber em casa</option>}
              </select>
            </label>
            {f.entrega === 'entregar' && <label>Endereço<input required value={f.endereco} onChange={(e) => setF({ ...f, endereco: e.target.value })} autoComplete="street-address" /></label>}
            <label>Observação<input value={f.observacao} onChange={(e) => setF({ ...f, observacao: e.target.value })} placeholder="Tamanho, cor, presente…" /></label>
            {/* Campo invisível: só robô preenche. */}
            <input className="cat-mel" tabIndex={-1} autoComplete="off" value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} aria-hidden="true" />
            <label className="check"><input type="checkbox" checked={f.consentimento} onChange={(e) => setF({ ...f, consentimento: e.target.checked })} /> Autorizo a Aritana e {primeiro} a falarem comigo pelo WhatsApp sobre este pedido.</label>
            {enviar.error && <Erro erro={enviar.error} />}
            <button className="botao" disabled={enviar.isPending || !f.consentimento || !naSacola.length}>{enviar.isPending ? 'Enviando…' : `Enviar pedido · ${reais(total)}`}</button>
          </form>
        </div>
      )}
    </div>
  );
}
