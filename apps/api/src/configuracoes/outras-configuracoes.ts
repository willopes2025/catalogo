import { z } from 'zod';
import { REGRAS_PONTOS_PADRAO, REGRAS_PRECIFICACAO_PADRAO } from '@aritana/regras';

const regraMetal = z.object({
  coeficiente: z.number().min(0).max(1_000_000),
  faixas: z
    .array(z.object({ ate: z.number().int().min(1).nullable(), multiplicador: z.number().int().min(100, 'O multiplicador mínimo é 1').max(10000) }))
    .min(1, 'Informe ao menos uma faixa')
    .max(8)
    .refine((f) => f.filter((x) => x.ate === null).length === 1, 'Deixe uma única faixa sem limite (a última)'),
});

/**
 * Configurações simples guardadas por chave, com valor padrão e validação.
 * Lidas pelos serviços com `lerConfig` e editadas na tela Configurações.
 */
export const CONFIGS = {
  /** Dia da virada: a partir dele, as baixas de pagamento são feitas só no sistema novo (o Jueri para). */
  virada: {
    padrao: { data: null as string | null },
    schema: z.object({ data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida').nullable() }),
  },
  impressao: {
    padrao: { etiquetaLarguraMm: 50, etiquetaAlturaMm: 25, etiquetaColunas: 1, etiquetaMostrarPreco: true, etiquetaMostrarRef: true, etiquetaTexto: 'Aritana', rodapePedido: '' },
    schema: z.object({
      etiquetaLarguraMm: z.number().min(15).max(120),
      etiquetaAlturaMm: z.number().min(8).max(80),
      etiquetaColunas: z.number().int().min(1).max(4),
      etiquetaMostrarPreco: z.boolean(),
      etiquetaMostrarRef: z.boolean(),
      etiquetaTexto: z.string().max(30),
      rodapePedido: z.string().max(500),
    }),
  },
  /** Modelo de etiqueta de cada categoria, como no Jueri (Brincos → etiqueta de brinco, Anéis → fina...). */
  etiquetas: {
    padrao: { modeloPadrao: 'fina_92x10', porCategoria: {} as Record<string, string>, ajustes: {} as Record<string, { esqMm: number; topoMm: number }> },
    schema: z.object({
      modeloPadrao: z.string().max(40),
      porCategoria: z.record(z.string().uuid(), z.string().max(40)),
      ajustes: z.record(z.string().max(40), z.object({ esqMm: z.number().min(-20).max(40), topoMm: z.number().min(-10).max(10) })),
    }),
  },
  avisos: {
    padrao: { ativo: true, hora: 8, emailsEquipe: [] as string[], diasAntesMaleta: 3, diasAntesTitulo: 1 },
    schema: z.object({
      ativo: z.boolean(),
      hora: z.number().int().min(0).max(23),
      emailsEquipe: z.array(z.string().email('E-mail inválido')).max(20),
      diasAntesMaleta: z.number().int().min(0).max(15),
      diasAntesTitulo: z.number().int().min(0).max(15),
    }),
  },
  /**
   * Mensagens de WhatsApp da Agenda (ao marcar, remarcar, cancelar e os lembretes) e o número que manda.
   * Variáveis: {{primeiro_nome}} {{nome}} {{titulo}} {{dia}} {{hora}} {{onde}} {{link}} {{local}} {{portal}}.
   * Linha que fica vazia depois de trocar as variáveis some sozinha.
   */
  mensagens_agenda: {
    padrao: {
      canalId: null as string | null,
      marcado: 'Oi, {{primeiro_nome}}! Marcamos: *{{titulo}}*\n📅 {{dia}}, às {{hora}}\n{{onde}}\n{{portal}}',
      remarcado: 'Oi, {{primeiro_nome}}! Mudamos o horário: *{{titulo}}*\n📅 agora {{dia}}, às {{hora}}\n{{onde}}\n{{portal}}',
      cancelado: 'Oi, {{primeiro_nome}}! O compromisso *{{titulo}}* de {{dia}}, às {{hora}}, foi cancelado. Qualquer dúvida, é só responder aqui.',
      lembrete_dia: 'Oi, {{primeiro_nome}}! Lembrete: *{{titulo}}* amanhã ({{dia}}), às {{hora}}.\n{{onde}}\n{{portal}}',
      lembrete_hora: 'Oi, {{primeiro_nome}}! Daqui a pouco, às {{hora}}: *{{titulo}}*.\n{{onde}}',
    },
    schema: z.object({
      canalId: z.string().uuid().nullable(),
      marcado: z.string().trim().min(5, 'Escreva a mensagem de compromisso marcado.').max(1500),
      remarcado: z.string().trim().min(5, 'Escreva a mensagem de compromisso remarcado.').max(1500),
      cancelado: z.string().trim().min(5, 'Escreva a mensagem de compromisso cancelado.').max(1500),
      lembrete_dia: z.string().trim().min(5, 'Escreva o lembrete da véspera.').max(1500),
      lembrete_hora: z.string().trim().min(5, 'Escreva o lembrete de pouco antes.').max(1500),
    }),
  },
  /**
   * Quem é convidado no Google Agenda/Meet das reuniões online marcadas pelo sistema (entram direto, sem pedir para
   * participar). Trocou alguém da equipe: muda aqui e vale para as próximas reuniões e para as já marcadas que forem
   * remarcadas.
   */
  /**
   * Habilitação da candidata no recrutamento: quem aprova, documentos pedidos, referências e lembretes.
   * Mensagens aceitam {{primeiro_nome}} {{nome}} {{pendencias}} {{link}} (e {{motivo}} {{documento}} na recusa).
   */
  habilitacao: {
    padrao: {
      ativo: true,
      /** Usuários da aprovação comercial e do jurídico (vazio = quem tem acesso ao CRM e à Rede). */
      comercial: [] as string[],
      juridico: [] as string[],
      /** Diretoria/gerência: autoriza mover o card mesmo com pendência (vazio = quem tem acesso total). */
      gestao: [] as string[],
      documentos: [
        { chave: 'rg', nome: 'RG (frente e verso)', dica: 'Foto da frente e do verso, com tudo legível.', obrigatorio: true },
        { chave: 'cpf', nome: 'CPF', dica: 'Foto do cartão do CPF ou de um documento com o número do CPF.', obrigatorio: true },
        { chave: 'comprovante_residencia', nome: 'Comprovante de residência', dica: 'Conta de luz, água, telefone ou internet dos últimos 90 dias.', obrigatorio: true },
      ] as { chave: string; nome: string; dica: string; obrigatorio: boolean }[],
      referencias: 2,
      lembrete: { ativo: true, intervaloDias: 2, maximo: 5, inicio: '09:00', fim: '18:00', dias: [1, 2, 3, 4, 5, 6] as number[] },
      mensagemPendencias:
        'Olá, {{primeiro_nome}}! Para seguir com o seu cadastro de revendedora Aritana, falta:\n{{pendencias}}\n\nEnvie por este link, de forma rápida e segura (dá para tirar a foto na hora):\n{{link}}\n\nQualquer dúvida, é só responder aqui.',
      mensagemRecusa: 'Olá, {{primeiro_nome}}! O documento "{{documento}}" não pôde ser aceito: {{motivo}}.\n\nEnvie de novo por aqui: {{link}}',
      avisarAprovacao: true,
      /**
       * true: documentação completa leva o card para o contrato, que é gerado e enviado sozinho.
       * false: a equipe move o card para a etapa do contrato e gera os links (contrato e pedido) e manda ela mesma;
       * o card só vai para a etapa seguinte quando o contrato e o pedido estiverem assinados.
       */
      contratoAutomatico: true as boolean,
      mensagemAprovada: 'Parabéns, {{primeiro_nome}}! 🎉 Seu cadastro de revendedora Aritana foi aprovado. Nossa equipe já vai preparar o seu primeiro pedido.',
    },
    schema: z.object({
      ativo: z.boolean(),
      comercial: z.array(z.string().uuid()).max(30),
      juridico: z.array(z.string().uuid()).max(30),
      gestao: z.array(z.string().uuid()).max(30).default([]),
      documentos: z
        .array(z.object({ chave: z.string().trim().regex(/^[a-z0-9_]{2,40}$/, 'Chave: só letras minúsculas, números e _'), nome: z.string().trim().min(2).max(60), dica: z.string().trim().max(200), obrigatorio: z.boolean() }))
        .min(1, 'Peça ao menos um documento')
        .max(15)
        .refine((l) => new Set(l.map((d) => d.chave)).size === l.length, 'Há documentos repetidos'),
      referencias: z.number().int().min(0).max(5),
      lembrete: z.object({
        ativo: z.boolean(),
        intervaloDias: z.number().int().min(1).max(30),
        maximo: z.number().int().min(1).max(30),
        inicio: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        fim: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        dias: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      }),
      mensagemPendencias: z.string().trim().min(10).max(2000),
      mensagemRecusa: z.string().trim().min(10).max(2000),
      avisarAprovacao: z.boolean(),
      contratoAutomatico: z.boolean().default(true),
      mensagemAprovada: z.string().trim().min(5).max(2000),
    }),
  },
  participantes_reunioes: {
    padrao: { participantes: [] as { nome: string; email: string }[], tipos: ['entrevista'] as string[], incluirResponsavel: false, enviarConvite: true },
    schema: z.object({
      participantes: z.array(z.object({ nome: z.string().trim().max(80), email: z.string().trim().toLowerCase().email('E-mail inválido') })).max(30),
      tipos: z.array(z.enum(['entrevista', 'fechamento', 'acerto_video', 'retirada', 'reuniao', 'outro'])).max(6),
      incluirResponsavel: z.boolean(),
      enviarConvite: z.boolean(),
    }),
  },
  /**
   * WhatsApp que sai para a consultora quando ela assina o contrato: explica o app e manda o link.
   * Variáveis: {{primeiro_nome}} {{nome}} {{link_android}} {{link_portal}}.
   */
  portal_consultora: {
    padrao: {
      /** WhatsApp da equipe para o botão "Falar com a Aritana" no portal (só números, com DDD). */
      whatsappMatriz: '',
      /** Serviço de cobrança: a Aritana fica com esta parte (pontos-base) do que receber da cliente da consultora. */
      taxaCobrancaPb: 1000,
      termoCobranca:
        'Ao acionar a cobrança, a Aritana Semijoias passa a cobrar esta venda: emite o boleto para a sua cliente e, quando ela pagar, você recebe a sua parte (o valor menos a taxa do serviço) na sua carteira Asaas ou como crédito no fechamento. Você pode continuar cobrando a sua cliente. Se ela pagar direto para você, registre a parcela como recebida no app: o boleto é cancelado e o percentual da cobrança será descontado das suas comissões no acerto.',
    },
    schema: z.object({
      whatsappMatriz: z.string().trim().max(20),
      taxaCobrancaPb: z.number().int().min(0).max(10000),
      termoCobranca: z.string().trim().min(20).max(3000),
    }),
  },
  /** Boleto da pré-baixa: X dias antes do acerto, para quem lançou vendas no sistema. */
  boleto_prebaixa: {
    padrao: {
      ativo: false,
      diasAntes: 5,
      texto:
        'Oi, {{primeiro_nome}}! 💛 Faltam {{dias}} dias para o acerto do seu pedido nº {{numero}} ({{data_acerto}}).\nPelas vendas que você lançou no sistema ({{pecas}} peça(s)), o valor a pagar já com a sua comissão é *{{valor}}*.\n\nPague pelo boleto: {{link}}\n\nAssim que o pagamento cair, a gente dá a baixa e já separa o seu novo pedido. Se vendeu mais alguma peça, lance no app antes do acerto.',
    },
    schema: z.object({
      ativo: z.boolean(),
      diasAntes: z.number().int().min(1).max(30),
      texto: z.string().trim().min(10, 'Escreva a mensagem.').max(2000),
    }),
  },
  /** Temas das tarefas (aparecem na tarefa e no filtro da Agenda). */
  temas_tarefa: {
    padrao: { temas: ['Ligar', 'Reunião', 'Acompanhar', 'Garantia', 'Cobrança', 'Entrevista', 'Acerto', 'Retirada de maleta', 'Outro'] as string[] },
    schema: z.object({ temas: z.array(z.string().trim().min(2).max(40)).min(1).max(40) }),
  },
  mensagem_app: {
    padrao: {
      ativo: true,
      canalId: null as string | null,
      texto:
        'Oi, {{primeiro_nome}}! Seja bem-vinda à Aritana Semijoias! 💛\nSeu contrato foi assinado. Agora você acompanha tudo pelo *app da consultora*: sua maleta, pedidos, clientes, acertos e comissões, e recebe os avisos no celular.\n\n📱 *Android:* baixe e instale pelo link\n{{link_android}}\n(se o celular pedir, permita instalar apps desconhecidos)\n\n🍎 *iPhone:* abra {{link_portal}} no Safari, toque em Compartilhar e em "Adicionar à Tela de Início".\n\n🔑 *Seu acesso:* {{link_acesso}}\n(link direto, vale 7 dias). Depois, para entrar de novo, digite o seu e-mail e o código chega aqui no WhatsApp.\n\nQualquer dúvida, é só responder aqui.',
    },
    schema: z.object({
      ativo: z.boolean(),
      canalId: z.string().uuid().nullable(),
      texto: z.string().trim().min(10, 'Escreva a mensagem.').max(2000),
    }),
  },
  /** Indique e ganhe: prêmio para quem traz uma nova consultora pelo próprio link. */
  indicacao: {
    padrao: { ativo: true, valor: 5000, valorEquipe: null as number | null, validadeDias: 120, lancarNoFinanceiro: true, prazoPagamentoDias: 10, mensagemConvite: 'Quer ganhar uma renda extra vendendo semijoias? Faça seu cadastro para ser consultora Aritana pelo meu link:' },
    schema: z.object({
      ativo: z.boolean(),
      /** Prêmio por consultora indicada (centavos), pago quando ela paga o primeiro pedido. */
      valor: z.number().int().min(0).max(10_000_000),
      /** Prêmio quando quem indicou é da equipe (null = o mesmo valor). */
      valorEquipe: z.number().int().min(0).max(10_000_000).nullable(),
      /** A nova consultora tem estes dias, depois de aprovada, para pagar o primeiro pedido; depois disso a indicação expira. */
      validadeDias: z.number().int().min(7).max(730),
      lancarNoFinanceiro: z.boolean(),
      prazoPagamentoDias: z.number().int().min(0).max(90),
      mensagemConvite: z.string().trim().max(300),
    }),
  },
  precificacao: {
    padrao: { ...REGRAS_PRECIFICACAO_PADRAO },
    schema: z.object({ ouro: regraMetal, prata: regraMetal, insumos: z.number().int().min(0).max(1_000_000), terminacao: z.number().int().min(0).max(99).nullable() }),
  },
  regras_pontos: {
    padrao: { ...REGRAS_PONTOS_PADRAO },
    schema: z.object({
      ativo: z.boolean(),
      porAcertoEmDia: z.number().int().min(0).max(10000),
      porCemReaisVendidos: z.number().int().min(0).max(10000),
      porMetaBatida: z.number().int().min(0).max(10000),
      porParcelaEmDia: z.number().int().min(0).max(10000),
      desde: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data no formato AAAA-MM-DD')]),
    }),
  },
  regras_garantia: {
    padrao: { prazoDias: 90 },
    schema: z.object({ prazoDias: z.number().int().min(0).max(3650) }),
  },
  /** Mercado Livre: de onde sai o estoque e como os anúncios e pedidos entram. */
  mercado_livre: {
    padrao: { localId: null as string | null, tipoAnuncio: 'gold_special' as 'gold_special' | 'gold_pro', garantiaDias: 90, pesoEmbalagemG: 50, vendaAutomatica: true },
    schema: z.object({
      localId: z.string().uuid().nullable(),
      tipoAnuncio: z.enum(['gold_special', 'gold_pro']),
      garantiaDias: z.number().int().min(0).max(3650),
      pesoEmbalagemG: z.number().int().min(0).max(2000),
      vendaAutomatica: z.boolean(),
    }),
  },
  /** Loja online da Aritana (site da empresa): contato, reserva das peças e textos. */
  loja: {
    padrao: {
      ativo: true,
      /** Endereço do site (ex.: www.aritanasemijoias.com.br); o painel mostra a loja na raiz deste endereço. */
      dominio: 'aritanasemijoias.wideic.com',
      whatsapp: '27996944606',
      telefone: '27996944606',
      /** Horas que as peças do carrinho enviado ficam seguradas no estoque. */
      reservaHoras: 24,
      /** Peça cadastrada há até X dias ganha o selo "Novo". */
      diasNovo: 30,
      textoCarrinho: 'Depois que a compra for finalizada, entraremos em contato com você via WhatsApp para combinarmos a retirada e/ou o pagamento dos produtos. O envio deles fica reservado por até 24h.',
      perguntasFrequentes: '',
      mensagemPedido: 'Olá, {{primeiro_nome}}! Recebemos o seu pedido nº {{numero}} no site da Aritana ({{total}}). As peças ficam reservadas por {{horas}} horas. Já já falamos com você para combinar o pagamento e a entrega. 💛',
    },
    schema: z.object({
      ativo: z.boolean(),
      dominio: z.string().trim().toLowerCase().max(120).regex(/^$|^[a-z0-9.-]+\.[a-z]{2,}$/, 'Domínio inválido (ex.: www.aritanasemijoias.com.br)'),
      whatsapp: z.string().trim().max(20),
      telefone: z.string().trim().max(20),
      reservaHoras: z.number().int().min(1).max(168),
      diasNovo: z.number().int().min(0).max(365),
      textoCarrinho: z.string().trim().max(600),
      perguntasFrequentes: z.string().trim().max(8000),
      mensagemPedido: z.string().trim().max(1000),
    }),
  },
  /** Número de WhatsApp que manda as mensagens do financeiro (comprovante, boleto, cobrança, acerto). Vazio: o padrão. */
  whatsapp_envios: {
    padrao: { financeiroCanalId: '' },
    schema: z.object({ financeiroCanalId: z.union([z.literal(''), z.string().uuid()]) }),
  },
  /** Como o catálogo de onde as revendedoras pedem peças é montado (estoque mínimo, categorias, foto, cadastro, preço). */
  catalogo_revendedoras: {
    padrao: { estoqueMinimo: 1, categoriasOcultas: [] as string[], exigeFoto: false, cadastradoDesde: null as string | null, cadastradoAte: null as string | null, precoMinimo: null as number | null, precoMaximo: null as number | null },
    schema: z.object({
      estoqueMinimo: z.number().int().min(1, 'No mínimo 1').max(1000),
      categoriasOcultas: z.array(z.string().uuid()).max(500),
      exigeFoto: z.boolean(),
      cadastradoDesde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida').nullable(),
      cadastradoAte: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida').nullable(),
      precoMinimo: z.number().int().min(0).nullable(),
      precoMaximo: z.number().int().min(0).nullable(),
    }),
  },
  regras_link: {
    padrao: { ativo: true, localId: '', comissaoPb: 1000, catalogoMatrizSemMaleta: false, catalogoMatrizComMaleta: false, aceitaEntrega: true, mensagemFinal: '' },
    schema: z.object({
      ativo: z.boolean(),
      /** Local do estoque da matriz que abastece os pedidos das afiliadas (vazio: o primeiro depósito ativo). */
      localId: z.union([z.literal(''), z.string().uuid()]),
      /** Comissão da consultora/afiliada sobre pedidos atendidos pela matriz. */
      comissaoPb: z.number().int().min(0).max(10000),
      /** Consultora sem maleta aberta mostra as peças da matriz (em vez de catálogo vazio). */
      catalogoMatrizSemMaleta: z.boolean(),
      /** Consultora com maleta também mostra as peças liberadas da matriz (a matriz envia para a cliente). */
      catalogoMatrizComMaleta: z.boolean().default(true),
      aceitaEntrega: z.boolean(),
      mensagemFinal: z.string().max(300),
    }),
  },
  regras_comissao: {
    padrao: { lojaPadraoPb: 300, redeLiderPb: 0, diaPagamento: 10 },
    schema: z.object({ lojaPadraoPb: z.number().int().min(0).max(10000), redeLiderPb: z.number().int().min(0).max(10000), diaPagamento: z.number().int().min(1).max(28) }),
  },
  regras_rh: {
    padrao: {
      /** Batida fora da cerca do GPS: só sinaliza no espelho ou recusa. */
      cercaGps: 'sinalizar' as 'sinalizar' | 'bloquear',
      exigirFoto: true as boolean,
      /** Confere a selfie com a foto de referência (Claude) e marca para o RH revisar o que não confere. */
      conferirRosto: true as boolean,
      /** Número de registro do programa no INPI (aparece no AFD, no AEJ e no comprovante). */
      inpi: '',
      contabilidadeNome: '',
      contabilidadeEmail: '',
      contabilidadeWhatsapp: '',
      /** Número de WhatsApp da empresa que manda os arquivos para a contabilidade. */
      contabilidadeCanalId: '',
      /** Quem desenvolveu o programa de ponto (identificação obrigatória no AEJ). */
      desenvolvedorDocumento: '',
      desenvolvedorNome: 'Wide Inteligência Comercial',
      desenvolvedorEmail: 'contato@wideic.com',
    },
    schema: z.object({
      cercaGps: z.enum(['sinalizar', 'bloquear']),
      exigirFoto: z.boolean(),
      conferirRosto: z.boolean().default(true),
      inpi: z.string().max(17),
      contabilidadeNome: z.string().max(120),
      contabilidadeEmail: z.union([z.literal(''), z.string().email('E-mail da contabilidade inválido')]),
      contabilidadeWhatsapp: z.string().max(20),
      contabilidadeCanalId: z.string().max(40),
      desenvolvedorDocumento: z.string().max(18),
      desenvolvedorNome: z.string().max(150),
      desenvolvedorEmail: z.string().max(50),
    }),
  },
} as const;

export type ChaveConfig = keyof typeof CONFIGS;
export type ValorConfig<K extends ChaveConfig> = (typeof CONFIGS)[K]['padrao'];
