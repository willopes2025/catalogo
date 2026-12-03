import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { Link, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ErroApi } from '../../api';
import './loja.css';

// ───────────── Tipos e utilidades ─────────────

interface Peca { id: string; referencia: string; codigo: string; descricao: string; categoria: string | null; categoriaId: string | null; preco: number; foto: string | null; slug: string; disponivel: number; novo: boolean }
interface Inicio { ativo: boolean; whatsapp: string; telefone: string; reservaHoras: number; textoCarrinho: string; perguntasFrequentes: string; categorias: { id: string; nome: string; n: number }[] }
interface ItemCarrinho { produtoId: string; quantidade: number; descricao: string; preco: number; foto: string | null; slug: string }

const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const slugCat = (n: string) => n.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const idDoSlug = (s: string) => s.split('--').pop() ?? '';
const fone = (t: string) => { const d = t.replace(/\D/g, '').replace(/^55/, ''); return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : t; };
const linkWhats = (n: string, texto?: string) => `https://wa.me/55${n.replace(/\D/g, '').replace(/^55/, '')}${texto ? `?text=${encodeURIComponent(texto)}` : ''}`;
const CHAVE = 'aritana-loja-carrinho';
const ler = <T,>(k: string, padrao: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : padrao; } catch { return padrao; } };
const gravar = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento: o carrinho vale só nesta aba */ } };

interface Ctx { base: string; carrinho: ItemCarrinho[]; colocar: (p: Omit<ItemCarrinho, 'quantidade'>, q: number, max: number) => void; mudar: (id: string, q: number) => void; tirar: (id: string) => void; limpar: () => void; avisar: (t: string) => void; inicio?: Inicio }
const LojaCtx = createContext<Ctx>(null as unknown as Ctx);
const useLoja = () => useContext(LojaCtx);
const u = (base: string, caminho: string) => `${base}${caminho}` || '/';

// ───────────── Ícones (traço fino, como no site antigo) ─────────────

const Ic = {
  lupa: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  fone: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 14v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="13" width="4" height="6" rx="1.5" /><rect x="17" y="13" width="4" height="6" rx="1.5" /><path d="M19 19c0 1.5-2 2.5-5 2.5" /></svg>,
  conta: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="10" /><circle cx="12" cy="10" r="3.5" /><path d="M5.5 19c1.5-2.8 3.8-4 6.5-4s5 1.2 6.5 4" /></svg>,
  sacola: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M5 8h14l-1 13H6L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></svg>,
  tel: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>,
  whats: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 20l1.3-4A8 8 0 1 1 8 18.7L4 20Z" /><path d="M9 9.5c.3 2 1.8 3.8 4 4.6l1.2-1.1 2 1-.4 1.6c-3.6.2-7.3-3.4-7.1-7.1L10.3 8l1 2L10.2 11" /></svg>,
  cadeado: <svg viewBox="0 0 24 24" fill="#43b05c"><path d="M7 10V7a5 5 0 0 1 10 0v3h1a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1h1Zm2 0h6V7a3 3 0 0 0-6 0v3Z" /></svg>,
  carrinho: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="9" cy="20" r="1.4" /><circle cx="18" cy="20" r="1.4" /><path d="M2 3h3l2.5 12h12l2-8H6.2" /></svg>,
};

// ───────────── Estrutura ─────────────

/** Site da Aritana. `base` = "" no domínio da loja; "/loja" para ver de dentro do painel. */
export function LojaApp({ base = '' }: { base?: string }) {
  const [carrinho, setCarrinho] = useState<ItemCarrinho[]>(() => ler(CHAVE, []));
  const [toast, setToast] = useState<string | null>(null);
  const inicio = useQuery({ queryKey: ['loja', 'inicio'], queryFn: () => api<Inicio>('/publico/loja'), staleTime: 5 * 60_000 });
  useEffect(() => gravar(CHAVE, carrinho), [carrinho]);
  useEffect(() => {
    const id = 'fonte-titillium';
    if (!document.getElementById(id)) {
      const l = document.createElement('link');
      l.id = id;
      l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=Titillium+Web:wght@400;600;700&display=swap';
      document.head.appendChild(l);
    }
    document.body.style.background = '#f5f5f5';
    return () => { document.body.style.background = ''; };
  }, []);
  const ctx: Ctx = useMemo(
    () => ({
      base,
      carrinho,
      inicio: inicio.data,
      avisar: (t) => { setToast(t); setTimeout(() => setToast(null), 2500); },
      colocar: (p, q, max) =>
        setCarrinho((c) => {
          const ja = c.find((i) => i.produtoId === p.produtoId);
          if (ja) return c.map((i) => (i.produtoId === p.produtoId ? { ...i, quantidade: Math.min(max, i.quantidade + q) } : i));
          return [...c, { ...p, quantidade: Math.min(max, q) }];
        }),
      mudar: (id, q) => setCarrinho((c) => c.map((i) => (i.produtoId === id ? { ...i, quantidade: Math.max(1, q) } : i))),
      tirar: (id) => setCarrinho((c) => c.filter((i) => i.produtoId !== id)),
      limpar: () => setCarrinho([]),
    }),
    [base, carrinho, inicio.data],
  );
  return (
    <LojaCtx.Provider value={ctx}>
      <div className="lj">
        <Topo />
        <main className="lj-principal">
          <Routes>
            <Route index element={<Home />} />
            <Route path="produtos" element={<Lista />} />
            <Route path="produtos/:categoria" element={<Lista />} />
            <Route path="busca" element={<Lista />} />
            <Route path="produto/:slug" element={<PecaPagina />} />
            <Route path="carrinho" element={<Carrinho />} />
            <Route path="perguntas-frequentes" element={<Perguntas />} />
            <Route path="*" element={<div className="lj-largura lj-vazio">Página não encontrada. <Link to={u(base, '/')}>Voltar para a loja</Link></div>} />
          </Routes>
        </main>
        <Rodape />
        <Cookies />
        {toast && <div className="lj-toast" role="status">{toast}</div>}
      </div>
    </LojaCtx.Provider>
  );
}

function Topo() {
  const { base, carrinho, inicio } = useLoja();
  const navegar = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState('');
  const qtd = carrinho.reduce((a, i) => a + i.quantidade, 0);
  const cats = inicio?.categorias ?? [];
  useEffect(() => { document.title = 'Aritana - Semijoias'; }, [loc.pathname]);
  return (
    <header>
      <div className="lj-topo">
        <div className="lj-largura">
          <form className="lj-busca" onSubmit={(e) => { e.preventDefault(); if (q.trim()) navegar(u(base, `/busca?q=${encodeURIComponent(q.trim())}`)); }}>
            <span style={{ display: 'flex', width: 22, color: '#333' }}>{Ic.lupa}</span>
            <input placeholder="O que deseja procurar?" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar peças" />
          </form>
          <Link to={u(base, '/')} className="lj-logo" aria-label="Aritana Semijoias - início"><img src="/logo-marrom.png" alt="Aritana Semijoias" /></Link>
          <div className="lj-icones">
            {inicio?.whatsapp && <a href={linkWhats(inicio.whatsapp, 'Olá! Vim pelo site da Aritana.')} target="_blank" rel="noreferrer" title="Atendimento" aria-label="Atendimento pelo WhatsApp">{Ic.fone}</a>}
            <Link to={u(base, '/perguntas-frequentes')} title="Ajuda" aria-label="Ajuda">{Ic.conta}</Link>
            <Link to={u(base, '/carrinho')} title="Carrinho" aria-label={`Carrinho com ${qtd} peça(s)`}>{Ic.sacola}{qtd > 0 && <span className="lj-bolinha">{qtd}</span>}</Link>
          </div>
        </div>
      </div>
      <div className="lj-menu">
        <nav className="lj-largura" aria-label="Categorias">
          {cats.map((c) => <Link key={c.id} to={u(base, `/produtos/${slugCat(c.nome)}`)} className={loc.pathname.endsWith(`/produtos/${slugCat(c.nome)}`) ? 'ativo' : ''}>{c.nome}</Link>)}
          <Link to={u(base, '/produtos')} className={loc.pathname.endsWith('/produtos') ? 'ativo' : ''}>Todas</Link>
        </nav>
      </div>
    </header>
  );
}

function Rodape() {
  const { base, inicio } = useLoja();
  return (
    <footer className="lj-rodape">
      <div className="lj-largura">
        <div className="colunas">
          <div className="col">
            <h4>Institucional</h4>
            <Link to={u(base, '/perguntas-frequentes')}>Perguntas Frequentes</Link>
            {inicio?.whatsapp && <a href={linkWhats(inicio.whatsapp, 'Olá! Vim pelo site da Aritana.')} target="_blank" rel="noreferrer">Fale Conosco</a>}
          </div>
          <div className="col">
            <h4>Contato</h4>
            {inicio?.telefone && <div>{Ic.tel} {fone(inicio.telefone)}</div>}
            {inicio?.whatsapp && <a href={linkWhats(inicio.whatsapp)} target="_blank" rel="noreferrer">{Ic.whats} {fone(inicio.whatsapp)}</a>}
          </div>
          <div className="col">
            <h4>Selo de Segurança</h4>
            <div className="lj-selo-seg"><span>{Ic.cadeado} SITE SEGURO</span><span>HTTPS</span></div>
          </div>
        </div>
        <div className="lj-copy">© {new Date().getFullYear()} Aritana Semijoias - Todos os direitos reservados</div>
      </div>
    </footer>
  );
}

function Cookies() {
  const [ok, setOk] = useState(() => ler('aritana-loja-cookies', false));
  if (ok) return null;
  return (
    <div className="lj-cookies" role="dialog" aria-label="Aviso de cookies">
      <span>Usamos cookies para personalizar sua experiência no site. 🍪 Ao continuar navegando, você concorda com a nossa Política de Privacidade.</span>
      <button onClick={() => { gravar('aritana-loja-cookies', true); setOk(true); }}>Aceito</button>
    </div>
  );
}

// ───────────── Vitrine ─────────────

function Cartao({ p }: { p: Peca }) {
  const { base, colocar, avisar } = useLoja();
  return (
    <div className="lj-card">
      <Link to={u(base, `/produto/${p.slug}`)} className="lj-foto">
        {p.foto ? <img src={p.foto} alt={p.descricao} loading="lazy" /> : <div className="lj-sem-foto">Sem foto</div>}
        {p.novo && <span className="lj-selo">Novo</span>}
      </Link>
      <Link to={u(base, `/produto/${p.slug}`)} className="lj-nome" title={p.descricao}>{p.descricao}</Link>
      <div className="lj-preco">{reais(p.preco)}</div>
      <button className="lj-botao" onClick={() => { colocar({ produtoId: p.id, descricao: p.descricao, preco: p.preco, foto: p.foto, slug: p.slug }, 1, p.disponivel); avisar('Peça adicionada ao carrinho.'); }}>Adicionar ao Carrinho</button>
    </div>
  );
}

function Carrossel({ titulo, pecas, normal }: { titulo: string; pecas: Peca[]; normal?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const mover = (d: number) => ref.current?.scrollBy({ left: d * ref.current.clientWidth, behavior: 'smooth' });
  if (!pecas.length) return null;
  return (
    <section className="lj-secao lj-largura">
      <h2 className={`lj-titulo${normal ? ' normal' : ''}`}>{titulo}</h2>
      <div className="lj-carrossel">
        <button className="lj-seta esq" aria-label="Anteriores" onClick={() => mover(-1)}>‹</button>
        <div className="lj-trilho" ref={ref}>{pecas.map((p) => <Cartao key={p.id} p={p} />)}</div>
        <button className="lj-seta dir" aria-label="Próximas" onClick={() => mover(1)}>›</button>
      </div>
    </section>
  );
}

function Home() {
  const q = useQuery({ queryKey: ['loja', 'destaques'], queryFn: () => api<{ novidades: Peca[]; maisVistos: Peca[] }>('/publico/loja/destaques') });
  if (q.isLoading) return <div className="lj-largura lj-vazio">Carregando…</div>;
  if (q.error) return <div className="lj-largura lj-vazio">Não foi possível abrir a loja agora. Tente de novo em instantes.</div>;
  return (
    <>
      <Carrossel titulo="Novidades" pecas={q.data!.novidades} />
      <Carrossel titulo="Mais vistos" pecas={q.data!.maisVistos} />
      {!q.data!.novidades.length && <div className="lj-largura lj-vazio">Em breve, novas peças por aqui.</div>}
    </>
  );
}

function Lista() {
  const { base, inicio } = useLoja();
  const { categoria } = useParams();
  const [sp] = useSearchParams();
  const busca = sp.get('q') ?? '';
  const [ordem, setOrdem] = useState('relevancia');
  const [filtro, setFiltro] = useState(false);
  const [faixa, setFaixa] = useState({ min: '', max: '' });
  const [aplicada, setAplicada] = useState({ min: '', max: '' });
  const cat = categoria ? inicio?.categorias.find((c) => slugCat(c.nome) === categoria) : null;
  const titulo = busca ? `Busca: ${busca}` : categoria ? cat?.nome ?? '' : 'Todas';
  const paraCent = (v: string) => (v ? Math.round(Number(v.replace(',', '.')) * 100) : undefined);
  const q = useInfiniteQuery({
    queryKey: ['loja', 'lista', cat?.id ?? '', busca, ordem, aplicada.min, aplicada.max],
    enabled: !categoria || !!inicio,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ pagina: String(pageParam), ordem });
      if (cat) p.set('categoriaId', cat.id);
      if (busca) p.set('busca', busca);
      const mi = paraCent(aplicada.min);
      const ma = paraCent(aplicada.max);
      if (mi) p.set('precoMin', String(mi));
      if (ma) p.set('precoMax', String(ma));
      return api<{ itens: Peca[]; temMais: boolean; total: number; pagina: number }>(`/publico/loja/produtos?${p}`);
    },
    getNextPageParam: (ult) => (ult.temMais ? ult.pagina + 1 : undefined),
  });
  const itens = q.data?.pages.flatMap((p) => p.itens) ?? [];
  if (categoria && inicio && !cat) return <div className="lj-largura lj-vazio">Categoria não encontrada. <Link to={u(base, '/produtos')}>Ver todas as peças</Link></div>;
  return (
    <div className="lj-largura">
      <div className="lj-migalha"><Link to={u(base, '/')}>Home</Link> / <Link to={u(base, '/produtos')}>Produtos</Link>{titulo !== 'Todas' && <> / {titulo}</>}</div>
      <div className="lj-cab-lista">
        <h1>{titulo}</h1>
        <div className="lj-ferramentas">
          <button onClick={() => setFiltro(!filtro)}>☰ Filtro</button>
          <select value={ordem} onChange={(e) => setOrdem(e.target.value)} aria-label="Ordenar">
            <option value="relevancia">Relevância</option>
            <option value="novidades">Novidades</option>
            <option value="menor_preco">Menor preço</option>
            <option value="maior_preco">Maior preço</option>
            <option value="nome">Nome (A-Z)</option>
          </select>
        </div>
      </div>
      {filtro && (
        <div className="lj-filtro">
          <span>Preço de R$</span><input inputMode="decimal" value={faixa.min} onChange={(e) => setFaixa({ ...faixa, min: e.target.value })} placeholder="0,00" />
          <span>até R$</span><input inputMode="decimal" value={faixa.max} onChange={(e) => setFaixa({ ...faixa, max: e.target.value })} placeholder="999,00" />
          <button className="lj-botao" style={{ width: 'auto', padding: '8px 18px' }} onClick={() => setAplicada(faixa)}>Aplicar</button>
          {(aplicada.min || aplicada.max) && <button className="lj-botao" style={{ width: 'auto', padding: '8px 18px', background: '#999' }} onClick={() => { setFaixa({ min: '', max: '' }); setAplicada({ min: '', max: '' }); }}>Limpar</button>}
        </div>
      )}
      {q.isLoading ? <div className="lj-vazio">Carregando…</div> : !itens.length ? <div className="lj-vazio">Nenhuma peça encontrada.</div> : <div className="lj-grade">{itens.map((p) => <Cartao key={p.id} p={p} />)}</div>}
      {q.hasNextPage && <div className="lj-mais"><button disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Carregando…' : 'Ver mais peças'}</button></div>}
    </div>
  );
}

function PecaPagina() {
  const { base, colocar, avisar } = useLoja();
  const { slug } = useParams();
  const id = idDoSlug(slug ?? '');
  const navegar = useNavigate();
  const [foto, setFoto] = useState(0);
  const [qtd, setQtd] = useState(1);
  const q = useQuery({ queryKey: ['loja', 'peca', id], queryFn: () => api<Peca & { descricaoCompleta: string | null; fotos: string[]; cor: string | null; tamanho: string | null; relacionados: Peca[] }>(`/publico/loja/produtos/${id}`), enabled: /^[0-9a-f-]{36}$/.test(id) });
  useEffect(() => { setFoto(0); setQtd(1); window.scrollTo(0, 0); }, [id]);
  useEffect(() => { if (q.data) document.title = `${q.data.descricao} - Aritana`; }, [q.data]);
  if (q.isLoading) return <div className="lj-largura lj-vazio">Carregando…</div>;
  if (q.error || !q.data) return <div className="lj-largura lj-vazio">Esta peça não está mais disponível. <Link to={u(base, '/produtos')}>Ver outras peças</Link></div>;
  const p = q.data;
  const fotos = p.fotos.length ? p.fotos : [];
  const esgotada = p.disponivel <= 0;
  return (
    <>
      <div className="lj-largura">
        <div className="lj-migalha" style={{ maxWidth: 1060, margin: '10px auto 0' }}><Link to={u(base, '/')}>Home</Link> / {p.categoria ? <Link to={u(base, `/produtos/${slugCat(p.categoria)}`)}>{p.categoria}</Link> : <Link to={u(base, '/produtos')}>Produtos</Link>} / {p.descricao.length > 22 ? `${p.descricao.slice(0, 22)}…` : p.descricao}</div>
        <div className="lj-peca">
          <div className="lj-caixa lj-galeria">
            <div className="lj-miniaturas">
              {fotos.map((f, i) => <button key={f + i} className={i === foto ? 'ativa' : ''} onClick={() => setFoto(i)} aria-label={`Foto ${i + 1}`}><img src={f} alt="" /></button>)}
            </div>
            <div className="lj-foto-grande">{fotos[foto] ? <img src={fotos[foto]} alt={p.descricao} /> : <div className="lj-sem-foto">Sem foto</div>}</div>
          </div>
          <div className="lj-caixa lj-info">
            <h1>{p.descricao}</h1>
            <div className="lj-meta"><span>▦ <b>Cód:</b> {p.codigo}</span><span>▢ <b>Disponibilidade:</b> {esgotada ? 'Esgotado' : 'Em estoque'}</span></div>
            <div className="lj-valor">{reais(p.preco)}</div>
            {!esgotada && (
              <>
                <div className="lj-qtd-rot">Quantidade:</div>
                <div className="lj-qtd"><button aria-label="Menos" onClick={() => setQtd(Math.max(1, qtd - 1))}>−</button><span>{qtd}</span><button aria-label="Mais" onClick={() => setQtd(Math.min(p.disponivel, qtd + 1))}>+</button></div>
              </>
            )}
            <button className="lj-comprar" disabled={esgotada} style={esgotada ? { background: '#aaa' } : undefined} onClick={() => { colocar({ produtoId: p.id, descricao: p.descricao, preco: p.preco, foto: fotos[0] ?? null, slug: p.slug }, qtd, p.disponivel); avisar('Peça adicionada ao carrinho.'); navegar(u(base, '/carrinho')); }}>
              {Ic.carrinho} {esgotada ? 'ESGOTADO' : 'ADICIONAR AO CARRINHO'}
            </button>
          </div>
        </div>
      </div>
      <div className="lj-faixa-branca">
        <div className="lj-largura" style={{ maxWidth: 1092 }}>
          <h2 className="lj-titulo">Descrição</h2>
          <div className="lj-descricao">{p.descricaoCompleta || p.descricao}</div>
        </div>
      </div>
      <Carrossel titulo="Produtos Relacionados" pecas={p.relacionados} normal />
    </>
  );
}

// ───────────── Carrinho e pedido ─────────────

function Carrinho() {
  const { base, carrinho, mudar, tirar, limpar, inicio } = useLoja();
  const [f, setF] = useState(() => ler('aritana-loja-cliente', { nome: '', telefone: '', email: '', cidade: '', entrega: 'combinar', endereco: '', observacao: '' }));
  const [aceite, setAceite] = useState(false);
  const [enviado, setEnviado] = useState<{ numero: number; total: number; reservaHoras: number; whatsapp: string | null } | null>(null);
  const conferir = useQuery({ queryKey: ['loja', 'carrinho', carrinho.map((i) => `${i.produtoId}:${i.quantidade}`).join(',')], enabled: carrinho.length > 0, queryFn: () => api<{ produtoId: string; disponivel: number; preco: number }[]>('/publico/loja/carrinho', { corpo: { itens: carrinho.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade })) } }) });
  const enviar = useMutation({
    mutationFn: () => {
      gravar('aritana-loja-cliente', f);
      const origem = Object.fromEntries([...new URLSearchParams(window.location.search)].filter(([k]) => /^utm_|^ref$|clid$/.test(k)));
      return api<{ numero: number; total: number; reservaHoras: number; whatsapp: string | null }>('/publico/loja/pedido', { corpo: { itens: carrinho.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade })), ...f, consentimento: aceite, origem } });
    },
    onSuccess: (r) => {
      setEnviado(r);
      limpar();
      if (r.whatsapp) window.open(r.whatsapp, '_blank');
    },
  });
  const disp = new Map((conferir.data ?? []).map((c) => [c.produtoId, c]));
  const total = carrinho.reduce((a, i) => a + (disp.get(i.produtoId)?.preco ?? i.preco) * i.quantidade, 0);
  const problemas = carrinho.filter((i) => { const d = disp.get(i.produtoId); return d && d.disponivel < i.quantidade; });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  if (enviado)
    return (
      <div className="lj-largura lj-carrinho">
        <div className="lj-ok">
          <h2>Pedido nº {enviado.numero} recebido! 💛</h2>
          <p>Total: <b>{reais(enviado.total)}</b>. As peças ficam reservadas por {enviado.reservaHoras} horas. Vamos falar com você pelo WhatsApp para combinar o pagamento e a entrega.</p>
          {enviado.whatsapp && <a className="lj-enviar-whats" style={{ maxWidth: 360, margin: '14px auto 0' }} href={enviado.whatsapp} target="_blank" rel="noreferrer">{Ic.whats} Abrir o WhatsApp da Aritana</a>}
          <p style={{ marginTop: 18 }}><Link to={u(base, '/')} style={{ color: '#896f4b' }}>Continuar comprando</Link></p>
        </div>
      </div>
    );
  return (
    <div className="lj-largura lj-carrinho">
      <h1>{Ic.carrinho} Minhas Compras</h1>
      {!carrinho.length ? (
        <div className="lj-ok"><p>Seu carrinho está vazio.</p><Link to={u(base, '/produtos')} className="lj-botao" style={{ display: 'inline-block', width: 'auto', padding: '10px 28px' }}>Ver as peças</Link></div>
      ) : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table className="lj-tabela">
              <thead><tr><th>▣</th><th>Produto</th><th>Preço</th><th>Quantidade</th><th>Total</th><th>-</th></tr></thead>
              <tbody>
                {carrinho.map((i) => {
                  const d = disp.get(i.produtoId);
                  const preco = d?.preco ?? i.preco;
                  const max = d?.disponivel ?? 99;
                  return (
                    <tr key={i.produtoId}>
                      <td>{i.foto ? <img src={i.foto} alt="" /> : null}</td>
                      <td><Link to={u(base, `/produto/${i.slug}`)}>{i.descricao}</Link>{d && d.disponivel < i.quantidade && <div style={{ color: '#a3352a', fontWeight: 400 }}>{d.disponivel ? `Só ${d.disponivel} disponível` : 'Esgotou'}</div>}</td>
                      <td>Valor: <b>{reais(preco)}</b></td>
                      <td><span className="lj-mini-qtd"><button aria-label="Menos" onClick={() => mudar(i.produtoId, i.quantidade - 1)}>−</button><span>{i.quantidade}</span><button aria-label="Mais" disabled={i.quantidade >= max} onClick={() => mudar(i.produtoId, i.quantidade + 1)}>+</button></span></td>
                      <td><b>{reais(preco * i.quantidade)}</b></td>
                      <td><button className="lj-lixo" aria-label="Tirar do carrinho" onClick={() => tirar(i.produtoId)}>🗑</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="lj-total"><div>TOTAL: {reais(total)}</div></div>
          <p className="lj-aviso-carrinho">{inicio?.textoCarrinho}</p>
          <div className="lj-form">
            <label>Seu nome<input value={f.nome} onChange={set('nome')} autoComplete="name" /></label>
            <label>WhatsApp com DDD<input value={f.telefone} onChange={set('telefone')} inputMode="tel" autoComplete="tel" placeholder="(27) 99999-9999" /></label>
            <label>E-mail (opcional)<input value={f.email} onChange={set('email')} type="email" autoComplete="email" /></label>
            <label>Cidade<input value={f.cidade} onChange={set('cidade')} autoComplete="address-level2" /></label>
            <label>Como prefere receber<select value={f.entrega} onChange={set('entrega')}><option value="combinar">Combinar pelo WhatsApp</option><option value="retirar">Retirar na Aritana</option><option value="entregar">Receber em casa</option></select></label>
            {f.entrega === 'entregar' ? <label>Endereço completo<input value={f.endereco} onChange={set('endereco')} autoComplete="street-address" placeholder="Rua, número, bairro e CEP" /></label> : <span />}
            <label className="inteiro">Observação (opcional)<textarea rows={2} value={f.observacao} onChange={set('observacao')} /></label>
            <label className="inteiro marcar"><input type="checkbox" checked={aceite} onChange={(e) => setAceite(e.target.checked)} /><span>Autorizo a Aritana a falar comigo pelo WhatsApp sobre este pedido.</span></label>
          </div>
          {problemas.length > 0 && <div className="lj-erro">Algumas peças acabaram ou têm menos unidades agora. Ajuste o carrinho antes de enviar.</div>}
          {enviar.error && <div className="lj-erro">{enviar.error instanceof ErroApi ? enviar.error.dados.mensagem ?? 'Confira os dados.' : 'Não foi possível enviar agora. Tente de novo.'}</div>}
          <button className="lj-enviar-whats" disabled={enviar.isPending || problemas.length > 0 || f.nome.trim().length < 3 || f.telefone.replace(/\D/g, '').length < 10 || !aceite} onClick={() => enviar.mutate()}>{Ic.whats} {enviar.isPending ? 'Enviando…' : 'Enviar por Whatsapp'}</button>
        </>
      )}
    </div>
  );
}

function Perguntas() {
  const { inicio } = useLoja();
  return (
    <div className="lj-largura" style={{ maxWidth: 900 }}>
      <h1 className="lj-titulo" style={{ marginTop: 32 }}>Perguntas Frequentes</h1>
      <div className="lj-caixa" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6, fontSize: 15 }}>
        {inicio?.perguntasFrequentes || 'Fale com a gente pelo WhatsApp: tiramos todas as suas dúvidas sobre as peças, a garantia, o pagamento e a entrega.'}
      </div>
      {inicio?.whatsapp && <p style={{ marginTop: 16 }}><a className="lj-botao" style={{ display: 'inline-block', width: 'auto', padding: '10px 26px' }} href={linkWhats(inicio.whatsapp, 'Olá! Vim pelo site da Aritana.')} target="_blank" rel="noreferrer">Fale Conosco</a></p>}
    </div>
  );
}
