import { MODULOS } from '@aritana/regras';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@fontsource/titillium-web/400.css';
import '@fontsource/titillium-web/600.css';
import '@fontsource/titillium-web/700.css';
import './estilo.css';
import { lerSessao, pode } from './api';
import { Layout } from './componentes/Layout';
import { Entrar } from './paginas/Entrar';
import { Inicio } from './paginas/Inicio';
import { MeuPonto, Comprovante } from './paginas/rh/MeuPonto';
import { Rh } from './paginas/rh/Rh';
import { Agenda } from './paginas/Agenda';
import { Privacidade } from './paginas/Privacidade';
import { FichaFuncionario } from './paginas/rh/FichaFuncionario';
import { Representantes, FichaRepresentante } from './paginas/Representantes';
import { Produtos, FichaProduto } from './paginas/Produtos';
import { Precificacao } from './paginas/Precificacao';
import { Mesa } from './paginas/Mesa';
import { Scorecard } from './paginas/Scorecard';
import { Indicacoes, LinkIndicacao } from './paginas/Indicacoes';
import { Estoque } from './paginas/Estoque';
import { Maletas } from './paginas/Maletas';
import { NovaMaleta } from './paginas/NovaMaleta';
import { DetalheMaleta } from './paginas/DetalheMaleta';
import { Eventos } from './paginas/Eventos';
import { ConferenciaMaleta } from './paginas/ConferenciaMaleta';
import { Acerto } from './paginas/Acerto';
import { Financeiro } from './paginas/Financeiro';
import { Configuracoes } from './paginas/Configuracoes';
import { EmConstrucao } from './paginas/EmConstrucao';
import { LinkPedido } from './paginas/LinkPedido';
import { Cadastros, FichaCadastro } from './paginas/Cadastros';
import { Niveis } from './paginas/Niveis';
import { Assinar } from './paginas/Assinar';
import { DocumentosCadastro } from './paginas/DocumentosCadastro';
import { Catalogo } from './paginas/Catalogo';
import { ImprimirCredito, ImprimirDocumento, ImprimirMaleta, ImprimirOS, ImprimirVenda } from './paginas/Imprimir';
import { ImprimirCorreios } from './paginas/ImprimirCorreios';
import { Lojas } from './paginas/Lojas';
import { DetalheVenda, NovaVenda, Vendas } from './paginas/Vendas';
import { Fiscal } from './paginas/Fiscal';
import { Relatorios } from './paginas/Relatorios';
import { Suporte } from './paginas/Suporte';
import { MinhaSenha } from './paginas/MinhaSenha';
import { Garantia } from './paginas/Garantia';
import { Comissoes } from './paginas/Comissoes';
import { Auditoria } from './paginas/Auditoria';
import { Manual } from './paginas/Manual';
import { Treinamentos } from './paginas/treinamentos/Treinamentos';
import { MercadoLivre } from './paginas/MercadoLivre';
import { ImprimirEtiquetas } from './paginas/ImprimirEtiquetas';
import { Portal } from './portal/Portal';
import { CrmPagina } from './paginas/crm/CrmPagina';
import { LeadCard } from './paginas/crm/LeadCard';
import { Pontos } from './paginas/Pontos';
import { Formularios } from './paginas/Formularios';
import { FormularioPublico } from './paginas/FormularioPublico';
import { PedidoAvulso } from './paginas/PedidoAvulso';
import { ConsultasCpf } from './paginas/ConsultasCpf';
import { InstalarApp } from './paginas/InstalarApp';
import { Marketing } from './paginas/Marketing';
import { Cadastro } from './paginas/Cadastro';
import { Cobranca } from './paginas/cobranca/Cobranca';
import { Devedor } from './paginas/cobranca/Devedor';
import { Assistente } from './paginas/Assistente';
import { Vinheta } from './componentes/Vinheta';
import { LojaOnline } from './paginas/LojaOnline';
import { CatalogoGestao } from './paginas/CatalogoGestao';

const LojaApp = React.lazy(() => import('./paginas/loja/LojaApp').then((m) => ({ default: m.LojaApp })));

const cliente = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 } } });

function Protegido({ children }: { children: React.ReactNode }) {
  return lerSessao() ? <>{children}</> : <Navigate to="/entrar" replace />;
}

/**
 * Decide na hora (e não quando o sistema abre): quem pode ver o Início vê o painel; quem não pode vai para a
 * Cobrança ou para o Meu ponto. Antes era decidido uma vez só, e quem abria a tela de login caía sempre no ponto.
 */
function PaginaInicial() {
  if (pode('inicio', 'ver')) return <Inicio />;
  // Sem o Início: abre o primeiro módulo que o setor pode ver (antes ia sempre para Cobrança ou Meu ponto).
  const primeiro = MODULOS.find((m) => !['inicio', 'mesa', 'suporte', 'assistente'].includes(m.chave) && pode(m.chave, 'ver'));
  return <Navigate to={primeiro ? `/${primeiro.chave}` : '/meu-ponto'} replace />;
}

function Painel() {
  return (
  <React.StrictMode>
    <QueryClientProvider client={cliente}>
      <BrowserRouter>
        {!window.location.pathname.startsWith('/loja') && <Vinheta />}
        <Routes>
          <Route path="/entrar" element={<Entrar />} />
          <Route path="/loja/*" element={<React.Suspense fallback={null}><LojaApp base="/loja" /></React.Suspense>} />
          <Route path="/pedido/:token" element={<LinkPedido />} />
          <Route path="/assinar/:token" element={<Assinar />} />
          <Route path="/documentos-cadastro/:token" element={<DocumentosCadastro />} />
          <Route path="/catalogo/:slug" element={<Catalogo />} />
          <Route path="/privacidade" element={<Privacidade />} />
          <Route path="/portal/*" element={<Portal />} />
          <Route path="/cadastro" element={<Cadastro />} />
          <Route path="/i/:codigo" element={<LinkIndicacao />} />
          <Route path="/f/:slug" element={<FormularioPublico />} />
          <Route path="/pedido-pecas" element={<PedidoAvulso />} />
          <Route path="/app" element={<InstalarApp />} />
          <Route path="/imprimir/maleta/:id" element={<Protegido><ImprimirMaleta /></Protegido>} />
          <Route path="/imprimir/maleta/:id/correios" element={<Protegido><ImprimirCorreios /></Protegido>} />
          <Route path="/imprimir/documento/:id" element={<Protegido><ImprimirDocumento /></Protegido>} />
          <Route path="/imprimir/venda/:id" element={<Protegido><ImprimirVenda /></Protegido>} />
          <Route path="/imprimir/os/:id" element={<Protegido><ImprimirOS /></Protegido>} />
          <Route path="/imprimir/credito/:id" element={<Protegido><ImprimirCredito /></Protegido>} />
          <Route path="/imprimir/etiquetas" element={<Protegido><ImprimirEtiquetas /></Protegido>} />
          <Route path="/ponto/comprovante/:id" element={<Protegido><Comprovante /></Protegido>} />
          <Route
            element={
              <Protegido>
                <Layout />
              </Protegido>
            }
          >
            <Route index element={<PaginaInicial />} />
            <Route path="assistente" element={<Assistente />} />
            <Route path="meu-ponto" element={<MeuPonto />} />
            <Route path="agenda" element={<Agenda />} />
            <Route path="rh" element={<Rh />} />
            <Route path="rh/funcionario/:id" element={<FichaFuncionario />} />
            <Route path="rede" element={<Representantes />} />
            <Route path="rede/nova" element={<FichaRepresentante />} />
            <Route path="rede/niveis" element={<Niveis />} />
            <Route path="cadastros" element={<Cadastros />} />
            <Route path="consultas-cpf" element={<ConsultasCpf />} />
            <Route path="cadastros/novo" element={<FichaCadastro />} />
            <Route path="cadastros/:id" element={<FichaCadastro />} />
            <Route path="rede/:id" element={<FichaRepresentante />} />
            <Route path="mesa" element={<Mesa />} />
            <Route path="scorecard" element={<Scorecard />} />
            <Route path="indicacoes" element={<Indicacoes />} />
            <Route path="produtos" element={<Produtos />} />
            <Route path="produtos/precificacao" element={<Precificacao />} />
            <Route path="produtos/mercado-livre" element={<MercadoLivre />} />
            <Route path="produtos/novo" element={<FichaProduto />} />
            <Route path="produtos/:id" element={<FichaProduto />} />
            <Route path="estoque" element={<Estoque />} />
            <Route path="maletas" element={<Maletas />} />
            <Route path="maletas/nova" element={<NovaMaleta />} />
            <Route path="maletas/:id" element={<DetalheMaleta />} />
            <Route path="maletas/:id/acerto" element={<Acerto />} />
            <Route path="maletas/:id/conferencia" element={<ConferenciaMaleta />} />
            <Route path="financeiro" element={<Financeiro />} />
            <Route path="cobranca" element={<Cobranca />} />
            <Route path="cobranca/devedor/:pessoaId" element={<Devedor />} />
            <Route path="lojas" element={<Lojas />} />
            <Route path="lojas/eventos" element={<Eventos />} />
            <Route path="vendas" element={<Vendas />} />
            <Route path="loja-online" element={<LojaOnline />} />
            <Route path="catalogo-gestao" element={<CatalogoGestao />} />
            <Route path="vendas/nova" element={<NovaVenda />} />
            <Route path="vendas/:id" element={<DetalheVenda />} />
            <Route path="fiscal" element={<Fiscal />} />
            <Route path="relatorios" element={<Relatorios />} />
            <Route path="suporte" element={<Suporte />} />
            <Route path="minha-senha" element={<MinhaSenha />} />
            <Route path="garantia" element={<Garantia />} />
            <Route path="crm" element={<CrmPagina />} />
            <Route path="crm/lead/:id" element={<LeadCard />} />
            <Route path="pontos" element={<Pontos />} />
            <Route path="formularios" element={<Formularios />} />
            <Route path="marketing" element={<Marketing />} />
            <Route path="comissoes" element={<Comissoes />} />
            <Route path="auditoria" element={<Auditoria />} />
            <Route path="manual" element={<Manual />} />
            <Route path="treinamentos" element={<Treinamentos />} />
            <Route path="configuracoes" element={<Configuracoes />} />
            <Route path=":modulo" element={<EmConstrucao />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>
  );
}

/** Site da loja: no domínio configurado em Vendas › Loja online, o mesmo sistema abre como a loja da Aritana. */
function Loja() {
  return (
    <React.StrictMode>
      <QueryClientProvider client={cliente}>
        <BrowserRouter>
          <React.Suspense fallback={null}>
            <Routes>
              <Route path="/*" element={<LojaApp />} />
            </Routes>
          </React.Suspense>
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>
  );
}

async function ehDominioDaLoja() {
  const host = window.location.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === 'aritana.wideic.com') return false;
  try {
    const r = await fetch('/api/publico/loja/dominio');
    const j = (await r.json()) as { dominio: string | null };
    const d = (j.dominio ?? '').replace(/^www\./, '');
    return !!d && (host === d || host === `www.${d}`);
  } catch {
    return false;
  }
}

void ehDominioDaLoja().then((loja) => ReactDOM.createRoot(document.getElementById('raiz')!).render(loja ? <Loja /> : <Painel />));
