/** Campos que cada integração pede, na ordem em que aparecem na tela Configurações › Integrações. */
export interface CampoIntegracao {
  nome: string;
  rotulo: string;
  /** Senha/chave: nunca volta para a tela, só os últimos caracteres. */
  secreto?: boolean;
  opcoes?: [string, string][];
  ajuda?: string;
  /** O sistema pode gerar o valor (token do webhook). */
  gerar?: boolean;
  /** Pode ser mostrado por inteiro a quem edita configurações (é preciso copiar para outro sistema). */
  mostrar?: boolean;
}

export interface Integracao {
  chave: string;
  nome: string;
  descricao: string;
  campos: CampoIntegracao[];
  ondeConseguir: string;
}

export const INTEGRACOES: Integracao[] = [
  {
    chave: 'ia',
    nome: 'Inteligência artificial',
    descricao: 'Claude (Anthropic): agente que atende no WhatsApp, sugestão de resposta, montar maleta e reconhecer a peça pela foto. OpenAI: gerar a foto de catálogo do produto, transcrever os áudios do chat e a voz do Assistente. ElevenLabs (opcional): voz mais natural para o Assistente. Cada uma funciona sozinha; sem a chave, o recurso fica desligado.',
    ondeConseguir: 'Claude: console.anthropic.com › API keys (precisa de créditos na conta). OpenAI: platform.openai.com › API keys (também com créditos; para gerar imagem a OpenAI pede a verificação da organização). O uso é cobrado por elas, conforme o consumo; o sistema mostra quantas chamadas foram feitas no mês.',
    campos: [
      { nome: 'ANTHROPIC_API_KEY', rotulo: 'Chave do Claude (Anthropic)', secreto: true, ajuda: 'Começa com sk-ant-' },
      { nome: 'IA_MODELO', rotulo: 'Modelo do Claude', ajuda: 'Deixe em branco para usar o padrão (claude-sonnet-5-5). Para gastar menos: claude-haiku-5-5.' },
      { nome: 'IA_MODELO_TRIAGEM', rotulo: 'Modelo da recepção do agente', ajuda: 'A recepção só lê a conversa e escolhe o especialista. Em branco: claude-haiku-5-5 (rápido e barato).' },
      { nome: 'OPENAI_API_KEY', rotulo: 'Chave da OpenAI (fotos)', secreto: true, ajuda: 'Começa com sk-' },
      { nome: 'IA_MODELO_IMAGEM', rotulo: 'Modelo de imagem da OpenAI', ajuda: 'Deixe em branco para usar o padrão da OpenAI.' },
      { nome: 'IA_TRANSCREVER_AUTO', rotulo: 'Áudios recebidos no chat', opcoes: [['sim', 'Transcrever sozinho todo áudio que chegar'], ['nao', 'Só quando clicar em "Transcrever"']] },
      { nome: 'IA_MODELO_TRANSCRICAO', rotulo: 'Modelo de transcrição da OpenAI', ajuda: 'Deixe em branco para usar o padrão (gpt-4o-mini-transcribe). Mais preciso e mais caro: gpt-4o-transcribe.' },
      { nome: 'ELEVENLABS_API_KEY', rotulo: 'Chave da ElevenLabs (voz do assistente)', secreto: true, ajuda: 'Voz mais natural para o Assistente falar. Sem ela, a voz vem da OpenAI. elevenlabs.io › Developers › API keys.' },
      { nome: 'IA_MODELO_VOZ', rotulo: 'Modelo de voz da ElevenLabs', ajuda: 'Em branco: eleven_v3 (o mais expressivo, com emoção; se a conta ou a voz não aceitar, usa eleven_multilingual_v2 sozinho). Mais rápido e barato: eleven_flash_v2_5.' },
    ],
  },
  {
    chave: 'email',
    nome: 'E-mail',
    descricao: 'Código para assinar contrato e promissória, avisos automáticos e resumo da equipe.',
    ondeConseguir: 'Dados do servidor de e-mail da Aritana (o provedor do domínio, Google Workspace, Brevo ou Amazon SES).',
    campos: [
      { nome: 'SMTP_SERVIDOR', rotulo: 'Servidor SMTP', ajuda: 'Ex.: smtp.gmail.com, smtp-relay.brevo.com' },
      { nome: 'SMTP_PORTA', rotulo: 'Porta', opcoes: [['465', '465 (SSL)'], ['587', '587 (STARTTLS)'], ['25', '25']] },
      { nome: 'SMTP_USUARIO', rotulo: 'Usuário' },
      { nome: 'SMTP_SENHA', rotulo: 'Senha', secreto: true, ajuda: 'No Google, use uma "senha de app".' },
      { nome: 'EMAIL_REMETENTE', rotulo: 'Remetente', ajuda: 'Ex.: Aritana Semijoias <naoresponda@aritanaonline.com.br>' },
      { nome: 'EMAIL_SUPORTE', rotulo: 'E-mail que recebe os chamados de suporte' },
    ],
  },
  {
    chave: 'asaas',
    nome: 'Asaas',
    descricao: 'Boleto e Pix das parcelas, com baixa automática quando a pessoa paga.',
    ondeConseguir: 'No painel do Asaas da Aritana: Integrações › Chave de API. No mesmo lugar, cadastre o webhook com o endereço e o token abaixo.',
    campos: [
      { nome: 'ASAAS_AMBIENTE', rotulo: 'Ambiente', opcoes: [['sandbox', 'Testes (sandbox)'], ['producao', 'Produção']] },
      { nome: 'ASAAS_API_KEY', rotulo: 'Chave da API', secreto: true, ajuda: 'Começa com $aact_' },
      { nome: 'ASAAS_WEBHOOK_TOKEN', rotulo: 'Token do webhook', secreto: true, gerar: true, mostrar: true, ajuda: 'Copie para o campo "Token de autenticação" do webhook no Asaas.' },
    ],
  },
  {
    chave: 'pagbank',
    nome: 'PagBank',
    descricao: '1) Pix e boleto pelo PagBank, com baixa automática quando a pessoa paga. 2) Conciliação da maquininha: todo dia o sistema lê o extrato do PagBank, casa cada pagamento de cartão com o "cartão a receber" da venda e dá baixa, lançando a taxa. Para o dinheiro cair na conta certa, tenha no Financeiro uma conta com "PagBank" no nome.',
    ondeConseguir: 'Cobrança: conta PagBank da Aritana › Venda online › Integrações › Gerar token (se já existir, peça o atual por e-mail: gerar outro derruba o antigo). Extrato da maquininha (EDI): o usuário é o número do estabelecimento e o token da API EDI é pedido ao PagBank (developer.pagbank.com.br › EDI).',
    campos: [
      { nome: 'PAGBANK_AMBIENTE', rotulo: 'Ambiente da cobrança', opcoes: [['producao', 'Produção'], ['sandbox', 'Testes (sandbox)']] },
      { nome: 'PAGBANK_TOKEN', rotulo: 'Token de integração (Pix e boleto)', secreto: true },
      { nome: 'PAGBANK_PADRAO', rotulo: 'Banco já marcado ao gerar boleto/Pix', opcoes: [['nao', 'Asaas'], ['sim', 'PagBank']], ajuda: 'Na hora de emitir dá para trocar. Cobranças automáticas, split das consultoras e boletos da maleta continuam no Asaas.' },
      { nome: 'PAGBANK_WEBHOOK_TOKEN', rotulo: 'Token do aviso de pagamento', secreto: true, gerar: true, ajuda: 'Gere uma vez. O sistema manda o endereço do aviso em cada cobrança; não precisa cadastrar nada no PagBank.' },
      { nome: 'PAGBANK_EDI_USUARIO', rotulo: 'Extrato EDI: nº do estabelecimento' },
      { nome: 'PAGBANK_EDI_TOKEN', rotulo: 'Extrato EDI: token da API EDI', secreto: true },
    ],
  },
  {
    chave: 'cra',
    nome: 'Protesto (CRA21 / P21)',
    descricao: 'Manda títulos vencidos a protesto pela Central de Remessa de Arquivos do estado, acompanha o cartório e pede o cancelamento quando a pessoa paga.',
    ondeConseguir: 'Depende do convênio da Aritana com a CRA do estado (IEPTB). A CRA entrega o endereço do webservice, o usuário, a senha e o código de apresentante. Comece pelo endereço de homologação (craUF.cra21.com.br) e só troque para o de produção depois de a CRA aprovar os arquivos de teste.',
    campos: [
      { nome: 'CRA_URL', rotulo: 'Endereço do webservice', ajuda: 'Ex.: https://craes.cra21.com.br/craes/xml/protestos.php (homologação)' },
      { nome: 'CRA_USUARIO', rotulo: 'Usuário' },
      { nome: 'CRA_SENHA', rotulo: 'Senha', secreto: true },
      { nome: 'CRA_CODIGO', rotulo: 'Código de apresentante', ajuda: 'Três dígitos, dado pela CRA no convênio.' },
    ],
  },
  {
    chave: 'wide_cobrancas',
    nome: 'Wide Cobranças',
    descricao: 'Envia as inadimplentes que passaram do prazo para a Wide Cobranças, que cobra e protesta por lá. Quando a pessoa paga aqui, o sistema avisa a Wide sozinho.',
    ondeConseguir: 'Chave de API da Aritana no Wide Cobranças (Configurações › Chaves de API), criada pela Wide. O prazo de atraso fica em Cobrança › Wide Cobranças.',
    campos: [
      { nome: 'WIDE_COBRANCAS_CHAVE', rotulo: 'Chave de API', secreto: true, ajuda: 'Começa com wc_' },
      { nome: 'WIDE_COBRANCAS_URL', rotulo: 'Endereço da API', ajuda: 'Em branco: https://cobrancas.wideic.com (o /v1 entra sozinho)' },
    ],
  },
  {
    chave: 'fiscal',
    nome: 'Focus NFe (notas fiscais)',
    descricao: 'NFC-e da loja e dos eventos, NF-e de remessa da maleta e notas do acerto.',
    ondeConseguir: 'Conta da Aritana na Focus NFe: cadastre a empresa, envie o certificado A1, a série e o CSC da NFC-e no painel deles e copie o token aqui.',
    campos: [
      { nome: 'FOCUS_NFE_AMBIENTE', rotulo: 'Ambiente', opcoes: [['homologacao', 'Homologação (testes, sem valor fiscal)'], ['producao', 'Produção']] },
      { nome: 'FOCUS_NFE_TOKEN', rotulo: 'Token da empresa', secreto: true, ajuda: 'Um token por ambiente: use o de homologação para testar.' },
    ],
  },
  {
    chave: 'meta_ads',
    nome: 'Meta Ads (Facebook e Instagram)',
    descricao: 'Liga a área Marketing › Meta: campanhas e resultados, pausar e orçamento, catálogo de produtos, públicos, leads de formulário e a página. Depois de salvar o token, escolha a conta, a página e o catálogo em Marketing › Meta › Configurar.',
    ondeConseguir: 'No Gerenciador de Negócios da Aritana: crie um usuário do sistema, atribua a ele a conta de anúncios, a página e o catálogo, e gere o token com as permissões ads_read, ads_management, business_management, catalog_management, pages_show_list, pages_read_engagement e pages_manage_ads (e leads_retrieval, para os leads de formulário). Só com ads_read o sistema mostra os gastos, sem as outras funções.',
    campos: [
      { nome: 'META_ADS_CONTA', rotulo: 'Conta de anúncios', ajuda: 'Ex.: act_1234567890. Também dá para escolher numa lista em Marketing › Meta › Configurar.' },
      { nome: 'META_ADS_TOKEN', rotulo: 'Token de acesso', secreto: true },
    ],
  },
  {
    chave: 'mercado_livre',
    nome: 'Mercado Livre',
    descricao: 'Publica as peças, mantém estoque e preço iguais e traz os pedidos como venda. Depois de salvar, clique em "Conectar" na tela Produtos › Mercado Livre.',
    ondeConseguir: 'Com a conta de vendedor da Aritana, em developers.mercadolivre.com.br › Minhas aplicações › Criar uma aplicação. Unidade de negócio: Mercado Livre. Permissões: leitura, escrita e acesso offline. Os endereços de Redirect URI e de notificações estão na tela Produtos › Mercado Livre; copie de lá.',
    campos: [
      { nome: 'ML_APP_ID', rotulo: 'App ID (Client ID)', ajuda: 'Só números' },
      { nome: 'ML_SECRET', rotulo: 'Secret Key (Client Secret)', secreto: true },
    ],
  },
  {
    chave: 'google',
    nome: 'Google Agenda e Meet',
    descricao: 'Compromissos online da Agenda vão para o Google da Aritana com link do Meet. Depois de salvar, clique em "Conectar conta Google" na tela Agenda.',
    ondeConseguir: 'No Google Cloud Console da Aritana: crie um projeto, ative a "Google Calendar API", configure a tela de consentimento e crie uma credencial "ID do cliente OAuth" do tipo Aplicativo da Web. Em "URIs de redirecionamento autorizados", cole o endereço mostrado na tela Agenda (termina em /api/agenda/google/retorno).',
    campos: [
      { nome: 'GOOGLE_CLIENT_ID', rotulo: 'Client ID', ajuda: 'Termina em .apps.googleusercontent.com' },
      { nome: 'GOOGLE_CLIENT_SECRET', rotulo: 'Client secret', secreto: true },
      { nome: 'GOOGLE_AGENDA_ID', rotulo: 'Agenda (opcional)', ajuda: 'Vazio = agenda principal da conta conectada. Para outra, cole o ID dela (Configurações da agenda › Integrar agenda).' },
    ],
  },
  {
    chave: 'push',
    nome: 'Notificações do app da representante',
    descricao: 'Avisa no celular da representante (app da Play Store e da App Store): cliente perto, pedido pelo catálogo e compromisso marcado.',
    ondeConseguir: 'Android: no Firebase da Aritana, Configurações do projeto › Contas de serviço › Gerar nova chave privada (arquivo .json); cole o conteúdo inteiro. iPhone: no Apple Developer da Aritana, Keys › criar chave com "Apple Push Notifications service (APNs)", baixe o .p8 e copie o Key ID e o Team ID.',
    campos: [
      { nome: 'FIREBASE_CONTA_SERVICO', rotulo: 'Firebase: conta de serviço (JSON inteiro)', secreto: true },
      { nome: 'APNS_CHAVE_P8', rotulo: 'Apple: chave .p8 (conteúdo inteiro)', secreto: true },
      { nome: 'APNS_KEY_ID', rotulo: 'Apple: Key ID' },
      { nome: 'APNS_TEAM_ID', rotulo: 'Apple: Team ID' },
      { nome: 'APNS_AMBIENTE', rotulo: 'Apple: ambiente', opcoes: [['producao', 'Produção (App Store e TestFlight)'], ['sandbox', 'Testes (app instalado pelo Xcode)']] },
    ],
  },
  {
    chave: 'assertiva',
    nome: 'Assertiva (consulta de CPF)',
    descricao: 'Preenche o cadastro da representante pelo CPF.',
    ondeConseguir: 'Credenciais de API pedidas ao gerente de conta da Assertiva (a Aritana já usa no Jueri).',
    campos: [
      { nome: 'ASSERTIVA_CLIENT_ID', rotulo: 'Client ID' },
      { nome: 'ASSERTIVA_CLIENT_SECRET', rotulo: 'Client secret', secreto: true },
    ],
  },
  {
    chave: 'jueri',
    nome: 'Jueri (migração)',
    descricao: 'Traz do Jueri produtos, revendedoras, clientes, maletas abertas e contas a receber, em Configurações › Importar.',
    ondeConseguir: 'No Jueri: Configurações › API › Gerar token. O ID do cliente da Aritana no Jueri é 11566. Depois da virada, apague o token no Jueri.',
    campos: [
      { nome: 'JUERI_CLIENTE_ID', rotulo: 'ID do cliente no Jueri', ajuda: 'Da Aritana: 11566' },
      { nome: 'JUERI_TOKEN', rotulo: 'Token da API', secreto: true },
    ],
  },
];

export const NOMES_PERMITIDOS = new Set(INTEGRACOES.flatMap((i) => i.campos.map((c) => c.nome)));
export const SECRETOS = new Set(INTEGRACOES.flatMap((i) => i.campos.filter((c) => c.secreto).map((c) => c.nome)));
