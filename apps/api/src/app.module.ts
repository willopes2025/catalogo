import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { DbModule } from './comum/db.module';
import { AuthGuard } from './comum/auth';
import { ErrosFilter } from './comum/erros.filter';
import { AuditoriaService } from './comum/auditoria.service';
import { AuthController } from './auth/auth.controller';
import { PessoasController } from './pessoas/pessoas.controller';
import { HistoricoDocumentosController } from './pessoas/historico-documentos.controller';
import { GruposController, NiveisController, UsuariosController } from './usuarios/usuarios.controller';
import { AssertivaService } from './integracoes/assertiva.service';
import { EmailService } from './integracoes/email.service';
import { IntegracoesController } from './integracoes/integracoes.controller';
import { DocumentoPublicoController, DocumentosController } from './documentos/documentos.controller';
import { DocumentosService } from './documentos/documentos.service';
import { CatalogoController } from './catalogo/catalogo.controller';
import { PrivacidadeController } from './catalogo/privacidade.controller';
import { ConsultasController } from './consultas/consultas.controller';
import { CobrancaController } from './cobranca/cobranca.controller';
import { PlanoContasService } from './financeiro/plano.service';
import { PagBankService } from './integracoes/pagbank.service';
import { DreService } from './financeiro/dre.service';
import { GerencialController } from './financeiro/gerencial.controller';
import { VendasFormasController } from './financeiro/vendas-formas.controller';
import { FreelancersController } from './vendas/freelancers.controller';
import { AsaasModuloController } from './asaas/asaas-modulo.controller';
import { CobrancaConfigService } from './cobranca/cobranca-config.service';
import { CobrancaService } from './cobranca/cobranca.service';
import { CraService } from './cobranca/cra.service';
import { WideCobrancasService } from './cobranca/wide-cobrancas.service';
import { EmpresasController } from './empresas/empresas.controller';
import { VendasController } from './vendas/vendas.controller';
import { VendasService } from './vendas/vendas.service';
import { MarketplaceService } from './marketplace/marketplace.service';
import { MarketplaceController } from './marketplace/marketplace.controller';
import { MlController } from './marketplace/ml.controller';
import { MlClienteService } from './marketplace/ml-cliente.service';
import { MlAnunciosService } from './marketplace/ml-anuncios.service';
import { MlPedidosService } from './marketplace/ml-pedidos.service';
import { AsaasService } from './integracoes/asaas.service';
import { LancamentosService } from './financeiro/lancamentos.service';
import { BoasVindasAppService } from './documentos/boas-vindas-app.service';
import { EnvioDocumentoService } from './documentos/envio-documento.service';
import { PixRecebidosService } from './financeiro/pix-recebidos.service';
import { PixController } from './financeiro/pix.controller';
import { ConsultoraService } from './portal/consultora.service';
import { ConsultoraAdminController, PortalConsultoraController } from './portal/consultora.controller';
import { AvisarMaletaService } from './maletas/avisar-maleta.service';
import { EnviarVendaService } from './vendas/enviar-venda.service';
import { ComprovanteService } from './financeiro/comprovante.service';
import { BoletoPrebaixaService } from './maletas/boleto-prebaixa.service';
import { WebhooksController } from './integracoes/webhooks.controller';
import { FiscalController } from './fiscal/fiscal.controller';
import { FiscalService } from './fiscal/fiscal.service';
import { FiscalLoteService } from './fiscal/fiscal-lote.service';
import { IndicadoresController } from './relatorios/indicadores.controller';
import { MetasController } from './relatorios/metas.controller';
import { RelatoriosController } from './relatorios/relatorios.controller';
import { SuporteController } from './suporte/suporte.controller';
import { ImportacaoController } from './importacao/importacao.controller';
import { ImportacaoService } from './importacao/importacao.service';
import { ProdutosController } from './produtos/produtos.controller';
import { PrecificacaoController } from './precificacao/precificacao.controller';
import { MesaController } from './mesa/mesa.controller';
import { ScorecardController } from './scorecard/scorecard.controller';
import { IndicacoesController } from './indicacoes/indicacoes.controller';
import { IndicacoesService } from './indicacoes/indicacoes.service';
import { EstoqueController } from './estoque/estoque.controller';
import { EstoqueService } from './estoque/estoque.service';
import { MaletaPublicaController, MaletasController } from './maletas/maletas.controller';
import { MaletasService } from './maletas/maletas.service';
import { ConfiguracoesController } from './configuracoes/configuracoes.controller';
import { ConfiguracoesService } from './configuracoes/configuracoes.service';
import { FinanceiroController } from './financeiro/financeiro.controller';
import { PainelController } from './painel/painel.controller';
import { SaudeController } from './saude.controller';
import { GarantiaController, LotesController } from './garantia/garantia.controller';
import { GarantiaService } from './garantia/garantia.service';
import { ComissoesController } from './comissoes/comissoes.controller';
import { ComissoesService } from './comissoes/comissoes.service';
import { PontoController, RhController } from './rh/rh.controller';
import { RhService } from './rh/rh.service';
import { ContabilidadeService } from './rh/contabilidade.service';
import { AvisosController } from './avisos/avisos.controller';
import { AvisosService } from './avisos/avisos.service';
import { AuditoriaController } from './auditoria/auditoria.controller';
import { SegredosService } from './segredos/segredos.service';
import { ImplantacaoController } from './implantacao/implantacao.controller';
import { HubImplantacaoController } from './implantacao/hub.controller';
import { PortalController } from './portal/portal.controller';
import { CrmController } from './crm/crm.controller';
import { PontosController } from './pontos/pontos.controller';
import { FormulariosController } from './formularios/formularios.controller';
import { MarketingController } from './marketing/marketing.controller';
import { MetaController } from './marketing/meta.controller';
import { MetaService } from './marketing/meta.service';
import { PontosService } from './pontos/pontos.service';
import { JueriController } from './jueri/jueri.controller';
import { AtendimentoController } from './crm/atendimento.controller';
import { EnviosController } from './crm/envios.controller';
import { EventosController } from './estoque/eventos.controller';
import { FilaEnvioService } from './crm/fila-envio.service';
import { CrmService } from './crm/crm.service';
import { HabilitacaoService } from './crm/habilitacao.service';
import { LojaService } from './loja/loja.service';
import { LojaController, LojaPublicaController } from './loja/loja.controller';
import { HabilitacaoController, HabilitacaoPublicaController } from './crm/habilitacao.controller';
import { CanaisService } from './crm/canais.service';
import { HistoricoWhatsappService } from './crm/historico.service';
import { TarefasMensagemService } from './crm/tarefas-mensagem.service';
import { TranscricaoService } from './crm/transcricao.service';
import { FerramentasAgenteService } from './crm/ferramentas-agente.service';
import { AprendizadoService } from './crm/aprendizado.service';
import { ConsultaDonosService } from './crm/consulta-donos.service';
import { AprendizadoController } from './crm/aprendizado.controller';
import { AgenteService } from './crm/agente.service';
import { IaService } from './ia/ia.service';
import { IaController } from './ia/ia.controller';
import { AutomacaoService } from './crm/automacao.service';
import { DistribuicaoService } from './crm/distribuicao.service';
import { AgendaService } from './agenda/agenda.service';
import { PedidosLinkService } from './catalogo/pedidos.service';
import { PushService } from './portal/push.service';
import { GoogleService } from './agenda/google.service';
import { AgendaController } from './agenda/agenda.controller';
import { DistribuicaoController } from './crm/distribuicao.controller';
import { ArquivosController } from './arquivos/arquivos.controller';
import { ArquivosService } from './arquivos/arquivos.service';
import { JueriService } from './jueri/jueri.service';
import { AssistenteController } from './assistente/assistente.controller';
import { AssistenteService } from './assistente/assistente.service';
import { FerramentasAssistente } from './assistente/ferramentas';

const segredo = process.env.JWT_SECRET;
if (!segredo || (process.env.NODE_ENV === 'production' && segredo.length < 32)) {
  throw new Error('Defina JWT_SECRET no .env (mínimo de 32 caracteres em produção).');
}

@Module({
  imports: [DbModule, JwtModule.register({ secret: segredo, signOptions: { expiresIn: '12h' } })],
  controllers: [
    MlController,
    MarketplaceController,
    SaudeController,
    JueriController,
    AtendimentoController,
    EnviosController,
    EventosController,
    ArquivosController,
    AuthController,
    PessoasController,
    HistoricoDocumentosController,
    NiveisController,
    ProdutosController,
    PrecificacaoController,
    MesaController,
    ScorecardController,
    IndicacoesController,
    AprendizadoController,
    EstoqueController,
    MaletasController,
    MaletaPublicaController,
    ConfiguracoesController,
    FinanceiroController,
    PainelController,
    UsuariosController,
    GruposController,
    IntegracoesController,
    DocumentosController,
    DocumentoPublicoController,
    PixController,
    PortalConsultoraController,
    ConsultoraAdminController,
    CatalogoController,
    PrivacidadeController,
    ConsultasController,
    EmpresasController,
    VendasController,
    WebhooksController,
    FiscalController,
    RelatoriosController, IndicadoresController, MetasController, DistribuicaoController, AgendaController, RhController, PontoController,
    SuporteController,
    ImportacaoController,
    GarantiaController,
    LotesController,
    ComissoesController,
    AvisosController,
    AuditoriaController,
    ImplantacaoController,
    HubImplantacaoController,
    PortalController,
    CrmController,
    PontosController,
    FormulariosController,
    MarketingController,
    MetaController,
    IaController,
    CobrancaController,
    GerencialController,
    VendasFormasController,
    FreelancersController,
    AsaasModuloController,
    AssistenteController,
    HabilitacaoController,
    HabilitacaoPublicaController,
    LojaController,
    LojaPublicaController,
  ],
  providers: [
    ImplantacaoController,
    SegredosService,
    JueriService,
    CrmService,
    HabilitacaoService,
    LojaService,
    MetaService,
    CanaisService,
    HistoricoWhatsappService,
    TarefasMensagemService,
    FilaEnvioService,
    TranscricaoService,
    FerramentasAgenteService,
    AprendizadoService,
    ConsultaDonosService,
    IndicacoesService,
    AgenteService,
    IaService,
    AutomacaoService,
    DistribuicaoService,
    GoogleService,
    AgendaService,
    PedidosLinkService,
    PushService,
    ArquivosService,
    PontosService,
    AuditoriaService,
    EstoqueService,
    MaletasService,
    ConfiguracoesService,
    AssertivaService,
    EmailService,
    DocumentosService,
    VendasService,
    MarketplaceService,
    MlClienteService,
    MlAnunciosService,
    MlPedidosService,
    AsaasService,
    LancamentosService,
    BoasVindasAppService,
    EnvioDocumentoService,
    PixRecebidosService,
    ConsultoraService,
    AvisarMaletaService,
    EnviarVendaService,
    ComprovanteService,
    BoletoPrebaixaService,
    FiscalService,
    FiscalLoteService,
    ImportacaoService,
    GarantiaService,
    ComissoesService,
    RhService,
    ContabilidadeService,
    AvisosService,
    CobrancaConfigService,
    PlanoContasService,
    PagBankService,
    DreService,
    CobrancaService,
    CraService,
    WideCobrancasService,
    FerramentasAssistente,
    AssistenteService,
    ConsultasController,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ErrosFilter },
  ],
})
export class AppModule {}
