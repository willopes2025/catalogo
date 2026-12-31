/**
 * Simuladores do Asaas e da Focus NFe para os testes automáticos.
 * Respondem no formato das APIs reais e guardam o que receberam, para o teste conferir.
 * Uso: node test/simuladores.mjs (porta 3199)
 */
import http from 'node:http';
import http2 from 'node:http2';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const recebidos = [];
/** Empresa sem CSC na Focus: toda NFC-e volta com erro. */
let semCsc = false;
const wa = { n: 0, zapiConectado: true, webhookZapi: null };
/** Evolution API (servidor próprio de WhatsApp por QR code): instâncias por nome. */
const evo = new Map();
// Notificações recebidas pelos simuladores do Firebase e da Apple
const pushes = [];
const asaas = { pagamentos: new Map(), transferencias: [], webhooks: [], contas: [] };
const cra = { chamadas: [], titulos: [], confirmacoes: [], retornos: [] };
const fcmChaves = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const apnsChaves = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
// O e2e lê as chaves privadas de teste daqui, para colar na tela de integrações.
writeFileSync(join(tmpdir(), 'aritana-push-teste.json'), JSON.stringify({
  firebase: { type: 'service_account', project_id: 'aritana-teste', client_email: 'push@aritana-teste.iam.gserviceaccount.com', private_key: fcmChaves.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'http://localhost:3199/fcm/token' },
  apns: apnsChaves.privateKey.export({ type: 'pkcs8', format: 'pem' }),
}));
// Mercado Livre: conta, anúncios, pedidos e envios simulados. Os tokens giram: o de renovação só vale uma vez.
const ml = { seq: 0, acesso: null, renovacao: null, desafio: null, tags: ['user_product_seller'], itens: new Map(), pedidos: new Map(), packs: new Map(), envios: new Map(), billing: new Map(), notas: [], renovacoes: 0 };
// Google: eventos criados na agenda simulada
const googleEventos = new Map();
let googleSeq = 0;

/** Dados fictícios do Jueri (CPFs gerados, válidos só no dígito). */
const jueri = {
  limitou: false,
  categorias: [{ id: 1, nome: 'Anel API' }, { id: 2, nome: 'Solitário API' }],
  niveis: [{ id: 1, nome: 'Ouro API', meta_mensal: '1000.00', multiplicar_pontos: 2, comissao_personalizada: [{ comissao_minimo: 0, comissao_maximo: null, comissao_porcentagem: 35 }] }],
  fornecedores: [{ id: 1, nome_fantasia: 'Fornecedor API', razao_social: 'Fornecedor API LTDA', cnpj: '11.222.333/0001-81', fk_status_id: 1 }],
  produtos: [
    { id: 9001, fk_fornecedor_id: 1, codigo_barras_fornecedor: '7890000000017', descricao: 'Anel API Jueri', referencia: 'API-01', fk_categoria_id: 1, fk_subcategoria_id: 2, custo_compra_bruto: 10, custo_banho_ouro: 5, quantidade: 7, numero_ncm: '71179000', cfop: '5102', fk_status_id: 1, cor: 'Dourado', fcp: 2, numero_peca: 'P-77', largura: 2.5, peso: 3.1, codigo_barras: '7899990090010', tipo_preco: [{ id: 1, nome: 'Varejo', pivot: { preco: 59.9 } }, { id: 2, nome: 'Atacado', pivot: { preco: 39.9 } }], numero_ean: '7891112223334', custo_total_insumos: 1.5, status_catalogo: 1, imagem: 'http://localhost:3199/jueri-img/a.png', fotos_adicionais: ['http://localhost:3199/jueri-img/b.jpg', 'http://localhost:3199/jueri-img/falsa.jpg'] },
    { id: 9002, imagem: 'https://jueri.com.br/sis/images/foto-padrao.jpg', fk_fornecedor_id: null, descricao: 'Brinco API Jueri', referencia: 'API-02', fk_categoria_id: 1, quantidade: 3, fk_status_id: 1, codigo_barras: '7899990090027', tipo_preco: [{ id: 1, nome: 'Varejo', pivot: { preco: 30 } }] },
    { id: 9003, descricao: 'Sem preço API', referencia: 'API-03', quantidade: 1, fk_status_id: 1, codigo_barras: '7899990090034', tipo_preco: [] },
  ],
  revendedores: [
    { id: 501, nome: 'Líder API Jueri', cpf: '291.417.776-38', fk_tipo_revendedor_id: 1, fk_status_id: 1, telefone_1: '(27) 99999-1111', local: 'Escola Estadual', referencia_nome: 'Maria Referência', referencia_telefone: '(27) 98888-0000', supervisor_nome: 'Supervisora X', comissao_lider: '[]' },
    { id: 502, nome: 'Revendedora API Jueri', cpf: '011.524.493-03', fk_tipo_revendedor_id: 2, gerente: 501, fk_status_id: 1, telefone_3: '(27) 3333-4444', fk_genero_id: 2, fk_estado_civil_id: 2 },
  ],
  representantes: [{ id: 77, fisico: { nome: 'Representante API Jueri', cpf: '398.259.791-94' }, meta_mensal: '2500.00', fk_status_id: 1 }],
  clientes: [{ id: 801, fisico: { nome: 'Cliente API Jueri', cpf: null }, telefone_1: '(27) 97777-0000', fk_revendedor_id: 502, fk_status_id: 1 }],
  pedidos: [
    { id: 3001, codigo_pedido: 45, status: 'Aberto', fk_revendedor_id: 502, comissao_porcentagem: 30, data_criacao: '2026-11-01 10:00', data_acerto: '2026-12-01 00:00', observacao_interna: 'Obs interna', itens: [{ id: 1, fk_produto_id: 9001, quantidade: 2, valor_unitario: 59.9 }, { id: 2, fk_produto_id: 9002, quantidade: 1 }, { id: 3, fk_produto_id: 9001, quantidade: 1, quantidade_vendida: 1 }] },
    { id: 3002, codigo_pedido: 46, status: 'Aberto', fk_representante_id: 77, comissao_porcentagem: 10, data_criacao: '2026-11-05 10:00', itens: [{ id: 4, fk_produto_id: 9999, quantidade: 1 }] },
  ],
  // Acertos já baixados no Jueri (histórico): a listagem vem resumida, o detalhe traz os itens.
  baixados: [
    { id: 2001, codigo_pedido: 30, status: 'Baixado', fk_revendedor_id: 502, data_criacao: '2026-08-01 10:00', data_baixa: '2026-09-02 15:00', valor_comissao: '35.94', itens: [{ id: 21, fk_produto_id: 9001, quantidade: 3, quantidade_vendida: 2, quantidade_devolvida: 1, valor_unitario: 59.9 }, { id: 22, fk_produto_id: 9002, quantidade: 2, quantidade_vendida: 0, quantidade_devolvida: 2, valor_unitario: 30 }] },
    { id: 2002, codigo_pedido: 31, status: 'Baixado', fk_revendedor_id: 502, data_criacao: '2026-09-03 10:00', data_baixa: '2026-10-05 11:00', itens: [{ id: 23, fk_produto_id: 9002, quantidade: 4, quantidade_vendida: 3, quantidade_devolvida: 1, valor_unitario: 30 }] },
    { id: 2003, codigo_pedido: 12, status: 'Baixado', fk_revendedor_id: 99999, data_baixa: '2026-10-10', itens: [{ id: 24, fk_produto_id: 8888, quantidade: 1, quantidade_vendida: 1, valor_unitario: 10 }] },
    // Como o Jueri da Aritana manda de verdade: sem quantidade_vendida no item; o valor_total do pedido é o vendido (a comissão confirma).
    { id: 2004, codigo_pedido: 33, status: 'Baixado', fk_revendedor_id: 502, data_baixa: '2026-11-05', quantidade: 2, valor_total: '100.00', valor_comissao: '30.00', comissao_porcentagem: '30.00', itens: [{ id: 25, produto: { id: 9001 }, quantidade: 5, valor_unitario: 59.9, valor_total: 299.5 }] },
  ],
  contas: [
    { id: 1, descricao: 'Parcela acerto 1/2', valor: '150.00', data_vencimento: '2026-12-10', fk_revendedor_id: 502, numero_parcela: 1 },
    { id: 2, descricao: 'Já paga', valor: 80, data_vencimento: '2026-10-01', data_pagamento: '2026-10-01' },
    { id: 3, descricao: 'Nomes fora da documentação', valor_pago: 0, vl_parcela: '45,00', dt_venc: '2026-12-20', fk_revendedor_id: 501 },
    // Formato real do Jueri: pessoa no "contato", valor em valor_cobrado, mesmo id em cada parcela.
    { id: 10, contato: { id: 502, nome: 'Revendedora API Jueri', tipo: 'revendedor' }, valor_cobrado: '100.00', valor_pago: '40.00', data_vencimento: '2026-12-05', numero_parcela: '10', parcela: '1/2', data_pagamento: null, status_protestado: false },
    { id: 10, contato: 'Líder API Jueri', valor_cobrado: '100.00', valor_pago: '0.00', data_vencimento: '2027-01-05', numero_parcela: '10', parcela: '2/2', data_pagamento: null, status_protestado: false },
    { id: 10, contato: 'Líder API Jueri', valor_cobrado: '100.00', valor_pago: '0.00', data_vencimento: '2027-01-05', numero_parcela: '10', parcela: '2/2', data_pagamento: null, status_protestado: false },
    { id: 11, contato: 'Ninguém Conhecido', valor_cobrado: '0.00', valor_pago: '0.00', data_vencimento: '2027-01-05', data_pagamento: null },
  ],
  // Contas a pagar: fornecedor pelo id, pelo objeto e sem cadastro; uma já paga.
  contasPagar: [
    { id: 70, descricao: 'Banho de ouro lote 12', valor: '1200.00', data_vencimento: '2026-12-15', fk_fornecedor_id: 1, categoria: { nome: 'Aluguel e condomínio' } },
    { id: 71, fornecedor: { id: 1, nome_fantasia: 'Fornecedor API', tipo: 'fornecedor' }, valor_cobrado: '300.00', valor_pago: '100.00', data_vencimento: '2026-12-20', parcela: '1/3' },
    { id: 72, contato: 'Energia ES', valor: '250.00', data_vencimento: '2026-12-08' },
    { id: 73, descricao: 'Já paga', valor: '90.00', data_vencimento: '2026-11-01', data_pagamento: '2026-11-01' },
    // Conta recorrente: mesmo id, outro mês (não é repetida). E uma linha realmente repetida, e uma sem valor.
    { id: 70, descricao: 'Banho de ouro lote 12', valor: '1200.00', data_vencimento: '2027-01-15', fk_fornecedor_id: 1 },
    { id: 72, contato: 'Energia ES', valor: '250.00', data_vencimento: '2026-12-08' },
    { id: 74, descricao: 'Sem valor no Jueri', valor_cobrado: null, valor_pago: null, data_vencimento: '2026-12-20' },
  ],
};
let seq = 0;
const notas = new Map();

// Estado do simulador do Meta (campanhas mudam de status e orçamento; guarda o que o sistema enviou).
const metaSim = {
  campanhas: [
    { id: '120000001', name: 'Revendedoras novembro', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '5000', objective: 'OUTCOME_LEADS' },
    { id: '120000002', name: 'Clientes Black Friday', status: 'PAUSED', effective_status: 'PAUSED', lifetime_budget: '90000', objective: 'OUTCOME_SALES' },
  ],
  publicos: [{ id: '600000', name: 'Visitantes do site', description: '', subtype: 'WEBSITE', approximate_count_lower_bound: 1000, approximate_count_upper_bound: 2000 }],
  enviados: {},
  catalogo: null,
  semLeadsRetrieval: false,
  ultimoPeriodo: null,
};

const hubChamados = [];
const wide = { carteiras: [], baixas: [] };
const pagbank = { pedidos: new Map(), edi: {}, n: 0 };
function responder(res, status, corpo) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(corpo));
}

http
  .createServer(async (req, res) => {
    let txt = '';
    for await (const c of req) txt += c;
    let corpo = null;
    const mlForm = req.url === '/ml/oauth/token' ? Object.fromEntries(new URLSearchParams(txt)) : null;
    try {
      corpo = txt ? JSON.parse(txt) : null;
    } catch {
      corpo = { bruto: txt.slice(0, 200) }; // multipart (upload de mídia)
    }
    const url = new URL(req.url, 'http://x');
    // ── PagBank: pedidos (Pix/boleto) e extrato EDI ──
    if (url.pathname === '/pagbank/orders' && req.method === 'POST') {
      if (req.headers.authorization !== 'Bearer pb-teste') return responder(res, 401, { error_messages: [{ description: 'token' }] });
      const id = `ORDE_SIM${++pagbank.n}`;
      const ped = { id, reference_id: corpo.reference_id, corpo, qr_codes: corpo.qr_codes ? [{ id: `QRCO_${pagbank.n}`, text: `00020101PIXPAGBANK${pagbank.n}`, links: [{ rel: 'QRCODE.PNG', href: `http://localhost:3199/pagbank/qr/${pagbank.n}.png` }] }] : [], charges: corpo.charges ? [{ id: `CHAR_${pagbank.n}`, status: 'WAITING', amount: corpo.charges[0].amount, payment_method: { type: 'BOLETO', boleto: { formatted_barcode: '00190.00009 01234.567890 12345.678901 1 00000000000000', due_date: corpo.charges[0].payment_method.boleto.due_date } }, links: [{ rel: 'SELF', media: 'application/pdf', href: `http://localhost:3199/pagbank/boleto/${pagbank.n}.pdf` }] }] : [] };
      pagbank.pedidos.set(id, ped);
      return responder(res, 201, ped);
    }
    if (url.pathname.startsWith('/pagbank/orders/') && req.method === 'GET') {
      const ped = pagbank.pedidos.get(url.pathname.split('/').pop());
      return ped ? responder(res, 200, ped) : responder(res, 404, { error_messages: [{ description: 'not found' }] });
    }
    if (url.pathname.startsWith('/pagbank/charges/') && url.pathname.endsWith('/cancel')) {
      for (const p of pagbank.pedidos.values()) for (const c of p.charges) if (url.pathname.includes(c.id)) c.status = 'CANCELED';
      return responder(res, 200, {});
    }
    if (url.pathname === '/__pagbank/pagar') {
      const ped = pagbank.pedidos.get(url.searchParams.get('id'));
      if (!ped) return responder(res, 404, {});
      const valor = ped.corpo.qr_codes?.[0]?.amount?.value ?? ped.corpo.charges?.[0]?.amount?.value;
      if (ped.charges.length) Object.assign(ped.charges[0], { status: 'PAID', paid_at: '2026-12-09T10:00:00-03:00', amount: { value: valor, summary: { paid: valor } } });
      else ped.charges = [{ id: `CHAR_P${pagbank.n}`, status: 'PAID', paid_at: '2026-12-09T10:00:00-03:00', amount: { value: valor, summary: { paid: valor } }, payment_method: { type: 'PIX' } }];
      return responder(res, 200, ped);
    }
    if (url.pathname === '/__pagbank/edi' && req.method === 'POST') { pagbank.edi[corpo.data] = corpo.linhas; return responder(res, 200, { ok: true }); }
    if (url.pathname === '/__pagbank') return responder(res, 200, { pedidos: [...pagbank.pedidos.values()] });
    if (url.pathname.startsWith('/pagbank-edi/movement/v3.00/financial/')) {
      if (req.headers.authorization !== `Basic ${Buffer.from('123:edi-teste').toString('base64')}`) return responder(res, 401, {});
      const d = url.pathname.split('/').pop();
      res.setHeader('validado', 'TRUE');
      return responder(res, 200, { detalhes: pagbank.edi[d] ?? [], pagination: { totalPages: 1 } });
    }
    // ── Wide Cobranças: API pública (x-api-key) ──
    if (url.pathname === '/__wide') return responder(res, 200, wide);
    if (url.pathname.startsWith('/wide/v1/api/')) {
      if (req.headers['x-api-key'] !== 'wc_teste') return responder(res, 401, { message: 'Chave inválida ou revogada.' });
      const rota = url.pathname.replace('/wide/v1/api/', '');
      if (rota === 'empresas') return responder(res, 200, [{ id: '00000000-0000-0000-0000-0000000000aa', nome: 'Aritana Semijoias', cnpj: '58577837000188' }]);
      if (rota === 'carteira') {
        wide.carteiras.push(corpo);
        const titulos = corpo.devedores.reduce((t, d) => t + d.titulos.length, 0);
        return responder(res, 200, { devedoresNovos: corpo.devedores.length, devedoresAtualizados: 0, titulosNovos: titulos, titulosAtualizados: 0, titulosIgnorados: 0 });
      }
      if (rota === 'titulos/baixa') {
        wide.baixas.push(corpo);
        return responder(res, 200, { ok: true, status: corpo.cancelar ? 'cancelado' : 'pago' });
      }
    }
    // ── Hub da Wide: suporte pela ponte (x-hub-chave) ──
    if (url.pathname.startsWith('/hub/v1/ponte/suporte/')) {
      if (req.headers['x-hub-chave'] !== 'chave-hub-teste') return responder(res, 401, { message: 'Chave do Hub inválida.' });
      const partes = url.pathname.replace('/hub/v1/ponte/suporte/', '').split('/');
      const agora = () => new Date().toISOString();
      if (partes[0] === 'chamados' && partes.length === 1) {
        if (req.method === 'GET') return responder(res, 200, hubChamados.map((c) => ({ numero: c.numero, titulo: c.titulo, categoria: c.categoria, prioridade: c.prioridade, status: c.status, solicitante: c.solicitante, contato: c.contato, criado_em: c.criado_em, atualizado_em: c.atualizado_em, token: c.token, mensagens: c.mensagens.length, ultimo_autor: c.mensagens.at(-1)?.autor ?? null })).reverse());
        const c = { numero: hubChamados.length + 101, token: `tok${hubChamados.length}`, titulo: corpo.titulo, categoria: corpo.categoria, prioridade: corpo.prioridade, status: 'aberto', solicitante: corpo.solicitante, contato: corpo.contato, criado_em: agora(), atualizado_em: agora(), mensagens: [{ autor: 'cliente', nome: corpo.solicitante, texto: corpo.descricao, em: agora() }], arquivos: (corpo.anexos ?? []).map((a) => ({ nome: a.nome, url: `http://hub/arquivo/${a.nome}` })), tela: corpo.tela };
        hubChamados.push(c);
        return responder(res, 201, { numero: c.numero, token: c.token });
      }
      const c = hubChamados.find((x) => x.numero === Number(partes[1]));
      if (!c) return responder(res, 404, { message: 'Chamado não encontrado.' });
      if (partes.length === 2) return responder(res, 200, { numero: c.numero, titulo: c.titulo, categoria: c.categoria, prioridade: c.prioridade, status: c.status, criado_em: c.criado_em, token: c.token, mensagens: c.mensagens, arquivos: c.arquivos });
      if (partes[2] === 'responder') { c.mensagens.push({ autor: 'cliente', nome: corpo.nome, texto: corpo.texto, em: agora() }); return responder(res, 201, { ok: true }); }
      if (partes[2] === 'editar') { if (corpo.descricao) c.mensagens[0].texto = corpo.descricao; for (const k of ['titulo', 'categoria', 'prioridade']) if (corpo[k]) c[k] = corpo[k]; return responder(res, 201, { ok: true }); }
      if (partes[2] === 'cancelar') { c.status = 'fechado'; c.mensagens.push({ autor: 'cliente', nome: corpo.nome, texto: `Chamado cancelado pelo cliente.${corpo.motivo ? ` Motivo: ${corpo.motivo}` : ''}`, em: agora() }); return responder(res, 201, { ok: true }); }
      if (partes[2] === 'wide') { c.mensagens.push({ autor: 'wide', nome: 'Wide', texto: corpo.texto, em: agora() }); c.status = 'andamento'; return responder(res, 200, { ok: true }); }
    }
    // ── CRA21 (protesto): SOAP rpc/encoded com autenticação básica ──
    if (url.pathname === '/cra/xml/protestos.php') {
      if (req.headers.authorization !== `Basic ${Buffer.from('cra-usuario:cra-senha').toString('base64')}`) { res.writeHead(401); return res.end('Unauthorized'); }
      const metodo = /<ns1:(\w+)>/.exec(txt)?.[1];
      const des = (v) => (v ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      const p = (n) => des(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`).exec(txt)?.[1]);
      const esc = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const soap = (ret) => { res.writeHead(200, { 'content-type': 'text/xml' }); res.end(`<?xml version="1.0"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body><ns1:${metodo}Response><return xsi:type="xsd:string">${esc(ret)}</return></ns1:${metodo}Response></SOAP-ENV:Body></SOAP-ENV:Envelope>`); };
      cra.chamadas.push({ metodo, arquivo: p('userArq'), dados: p('userDados') });
      if (metodo === 'Remessa') {
        const dados = p('userDados');
        if (/RECUSAR/.test(dados)) return soap('<relatorio><erro>Arquivo rejeitado: devedor invalido</erro></relatorio>');
        for (const m of dados.matchAll(/<tr ([^>]*)\/>/g)) cra.titulos.push(Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]])));
        return soap('<relatorio><codigo>0000</codigo><mensagem>Arquivo recebido com sucesso</mensagem></relatorio>');
      }
      const regs = (lista, raiz) => `<${raiz}><comarca CodMun="3205200"><hd h01="0"/>${lista.map((r) => `<tr ${Object.entries(r).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('')}<tl t01="9"/></comarca></${raiz}>`;
      if (metodo === 'Confirmacao') return soap(cra.confirmacoes.length ? regs(cra.confirmacoes, 'confirmacao') : '');
      if (metodo === 'Retorno') return soap(cra.retornos.length ? regs(cra.retornos, 'retorno') : '');
      if (metodo === 'Desistencia' || metodo === 'Autoriza_Cancelamento' || metodo === 'Cancelamento') return soap('<relatorio><codigo>0000</codigo><mensagem>Arquivo recebido com sucesso</mensagem></relatorio>');
      res.writeHead(500, { 'content-type': 'text/xml' });
      return res.end('<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"><SOAP-ENV:Body><SOAP-ENV:Fault><faultcode>Client</faultcode><faultstring>Metodo desconhecido</faultstring></SOAP-ENV:Fault></SOAP-ENV:Body></SOAP-ENV:Envelope>');
    }
    // Controle do teste: o cartório protocola (confirmação) ou devolve uma ocorrência (retorno).
    if (url.pathname === '/__cra/confirmar') {
      const t = cra.titulos.find((x) => Number(x.t11) === Number(corpo.numero));
      cra.confirmacoes.push({ ...t, t31: '01', t32: String(corpo.protocolo ?? '0000012345'), t34: '17112026', t35: '45.30', t38: corpo.irregularidade ?? '' });
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/__cra/retornar') {
      const t = cra.titulos.find((x) => Number(x.t11) === Number(corpo.numero));
      cra.retornos = cra.retornos.filter((x) => Number(x.t11) !== Number(corpo.numero));
      cra.retornos.push({ ...t, t31: '01', t32: '0000012345', t33: corpo.ocorrencia, t34: '17112026', t37: '18112026', t35: '45.30' });
      return responder(res, 200, { ok: true });
    }
    if (url.pathname === '/__cra') return responder(res, 200, cra);
    recebidos.push({ metodo: req.method, caminho: url.pathname + url.search, headers: req.headers, corpo });

    if (url.pathname === '/__focus') { semCsc = !!corpo?.semCsc; return responder(res, 200, { ok: true }); }
    if (url.pathname === '/__recebidos') return responder(res, 200, recebidos);
    // Simula o Jueri sendo usado até a virada.
    if (url.pathname === '/__jueri/virada') {
      const passo = url.searchParams.get('passo');
      if (passo === '1') {
        jueri.pedidos[0].itens.push({ id: 9, fk_produto_id: 9002, quantidade: 1 }); // troca: mais uma peça na maleta 45
        jueri.pedidos.push({ id: 3004, codigo_pedido: 47, status: 'Aberto', fk_revendedor_id: 501, data_criacao: '2026-11-20 10:00', itens: [{ id: 10, fk_produto_id: 9001, quantidade: 1 }] });
        jueri.contas = jueri.contas.filter((c) => c.id !== 1); // parcela paga no Jueri
      }
      if (passo === '2') jueri.pedidos = jueri.pedidos.filter((p) => p.id !== 3001); // maleta 45 acertada no Jueri
      if (passo === '3') jueri.pedidos.find((p) => p.id === 3004).fk_revendedor_id = 502; // pedido 47 passado para outra revendedora
      return responder(res, 200, { ok: true });
    }
    // Fotos do Jueri: PNG e JPEG mínimos de verdade; "quebrada" responde 404.
    if (url.pathname === '/jueri-img/a.png') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(Buffer.from('89504e470d0a1a0a0000000d49484452000000030000000308060000005628b5bf0000000970485973000003e8000003e801b57b526b0000000e49444154789c63f88f0418707200bb8723dd93f9e43c0000000049454e44ae426082', 'hex')); }
    if (url.pathname === '/jueri-img/b.jpg') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(Buffer.from('ffd8ffdb00430006040506050406060506070706080a100a0a09090a140e0f0c1017141818171416161a1d251f1a1b231c1616202c20232627292a29191f2d302d283025282928ffdb0043010707070a080a130a0a13281a161a2828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828282828ffc00011080004000403012200021101031101ffc4001500010100000000000000000000000000000006ffc40014100100000000000000000000000000000000ffc4001501010100000000000000000000000000000005ffc40014110100000000000000000000000000000000ffda000c03010002110311003f00b8005b7fffd9', 'hex')); }
    if (url.pathname === '/jueri-img/falsa.jpg') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end('<html>não é foto</html>'); }

    // ── Instagram (Direct pela API da Meta) ──
    if (url.pathname.startsWith('/meta-ig/')) {
      const r = url.pathname.replace('/meta-ig/', '');
      if (url.searchParams.get('access_token') !== 'token-meta-ig') return responder(res, 401, { error: { message: 'Invalid OAuth access token', code: 190 } });
      if (req.method === 'POST' && r === 'IG1/messages') return responder(res, 200, { recipient_id: corpo?.recipient?.id, message_id: `mid.saida.${Date.now()}` });
      if (req.method === 'GET' && r === 'IG1') return responder(res, 200, { id: 'IG1', username: 'aritanajoias', name: 'Aritana Semijoias' });
      if (req.method === 'GET') return responder(res, 200, { name: 'Bruna Insta', username: 'bruna.insta' });
    }
    // ── WhatsApp oficial (API Cloud da Meta) ──
    if (url.pathname.startsWith('/meta-wa/')) {
      const r = url.pathname.replace('/meta-wa/', '');
      if (req.headers.authorization !== 'Bearer token-meta-wa' && !r.startsWith('arquivo/')) return responder(res, 401, { error: { message: 'Invalid OAuth access token', code: 190 } });
      if (req.method === 'POST' && r === 'PN1/messages') {
        if (corpo?.to === '5599999999999') return responder(res, 400, { error: { message: 'Re-engagement message', code: 131047 } });
        return responder(res, 200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.${++wa.n}` }] });
      }
      if (req.method === 'POST' && r === 'PN1/media') return responder(res, 200, { id: 'midia-enviada-1' });
      if (r === 'PN1') return responder(res, 200, { display_phone_number: '+55 27 3333-0000', verified_name: 'Aritana Semijoias', quality_rating: 'GREEN' });
      if (r === 'WABA1/message_templates') return responder(res, 200, { data: [
        { name: 'boas_vindas', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Olá {{1}}, bem-vinda à Aritana! Sua etapa: {{2}}.' }] },
        { name: 'em_analise', language: 'pt_BR', status: 'PENDING', category: 'UTILITY', components: [{ type: 'BODY', text: 'Aguarde.' }] },
      ] });
      if (r === 'midia-recebida-1') return responder(res, 200, { url: 'http://localhost:3199/meta-wa/arquivo/1', mime_type: 'image/png' });
      if (r === 'arquivo/1') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')); }
      return responder(res, 404, { error: { message: 'not found' } });
    }

    // ── WhatsApp por QR code no servidor próprio (Evolution API v2) ──
    if (url.pathname === '/__evo/conectar') {
      const i = evo.get(url.searchParams.get('i'));
      if (i) i.estado = 'open';
      return responder(res, 200, { ok: !!i });
    }
    // Sessão que caiu mas o servidor ainda diz "open": 'reinicia' volta com um restart; 'sempre' só recriando do zero.
    if (url.pathname === '/__evo/derrubar') { const i = evo.get(url.searchParams.get('i')); if (i) i.caida = url.searchParams.get('modo') ?? 'reinicia'; return responder(res, 200, { ok: !!i }); }
    if (url.pathname === '/__evo/orfa') { evo.set(url.searchParams.get('i'), { estado: 'open', webhook: null }); return responder(res, 200, { ok: true }); }
    if (url.pathname === '/__evo/apagar') { evo.delete(url.searchParams.get('i')); return responder(res, 200, { ok: true }); }
    // Histórico que o servidor guardou (no real, vem do celular ao ler o QR com syncFullHistory ligado).
    if (url.pathname === '/__evo/historico') {
      const i = evo.get(url.searchParams.get('i')) ?? (url.searchParams.get('i') === 'loja-centro' ? (evo.set('loja-centro', { estado: 'open', webhook: null }), evo.get('loja-centro')) : null);
      if (i) i.historico = corpo;
      return responder(res, 200, { ok: !!i });
    }
    // ───── Firebase (FCM v1): token da conta de serviço e envio ─────
    if (url.pathname === '/fcm/token' && req.method === 'POST') {
      const f = new URLSearchParams(txt);
      const partes = (f.get('assertion') ?? '').split('.');
      if (f.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || partes.length !== 3) return responder(res, 400, { error: 'invalid_grant' });
      // Confere a assinatura RS256 com a chave pública de teste (o sistema tem que assinar certo).
      const ok = crypto.createVerify('RSA-SHA256').update(`${partes[0]}.${partes[1]}`).verify(fcmChaves.publicKey, Buffer.from(partes[2], 'base64url'));
      if (!ok) return responder(res, 400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
      return responder(res, 200, { access_token: 'fcm-acesso', expires_in: 3600 });
    }
    const fcm = url.pathname.match(/^\/fcm\/v1\/projects\/([^/]+)\/messages:send$/);
    if (fcm) {
      if (req.headers.authorization !== 'Bearer fcm-acesso') return responder(res, 401, { error: { status: 'UNAUTHENTICATED' } });
      const token = corpo?.message?.token;
      if (String(token).startsWith('morto')) return responder(res, 404, { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } });
      pushes.push({ via: 'fcm', projeto: fcm[1], token, titulo: corpo.message.notification.title, texto: corpo.message.notification.body, link: corpo.message.data?.link });
      return responder(res, 200, { name: `projects/${fcm[1]}/messages/1` });
    }
    if (url.pathname === '/__pushes') return responder(res, 200, pushes);

    // ───── Google (OAuth + Agenda + Meet) ─────
    if (url.pathname === '/google/token' && req.method === 'POST') {
      const f = new URLSearchParams(txt);
      if (f.get('client_secret') !== 'segredo-google-teste-123') return responder(res, 401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        if (f.get('code') !== 'codigo-bom') return responder(res, 400, { error: 'invalid_grant', error_description: 'Bad code' });
        const idToken = `x.${Buffer.from(JSON.stringify({ email: 'agenda@aritana.com.br' })).toString('base64url')}.y`;
        return responder(res, 200, { access_token: 'acesso-1', refresh_token: 'refresh-google-1', expires_in: 3600, id_token: idToken });
      }
      if (f.get('grant_type') === 'refresh_token') return f.get('refresh_token') === 'refresh-google-1' ? responder(res, 200, { access_token: 'acesso-2', expires_in: 3600 }) : responder(res, 400, { error: 'invalid_grant' });
      return responder(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/google/revoke') return responder(res, 200, {});
    const gev = url.pathname.match(/^\/google\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    if (gev) {
      if (!/^Bearer acesso-/.test(req.headers.authorization ?? '')) return responder(res, 401, { error: { message: 'Invalid Credentials' } });
      if (req.method === 'POST') {
        const id = `ev${++googleSeq}`;
        const comMeet = !!corpo?.conferenceData?.createRequest && url.searchParams.get('conferenceDataVersion') === '1';
        const ev = { id, ...corpo, sendUpdates: url.searchParams.get('sendUpdates'), agenda: decodeURIComponent(gev[1]), hangoutLink: comMeet ? `https://meet.google.com/abc-defg-${String(googleSeq).padStart(3, '0')}` : undefined };
        googleEventos.set(id, ev);
        return responder(res, 200, ev);
      }
      const ev = googleEventos.get(gev[2]);
      if (!ev) return responder(res, 404, { error: { message: 'Not Found' } });
      if (req.method === 'PATCH') {
        Object.assign(ev, corpo, { sendUpdates: url.searchParams.get('sendUpdates') });
        if (corpo?.conferenceData?.createRequest && !ev.hangoutLink) ev.hangoutLink = `https://meet.google.com/abc-defg-${ev.id}`;
        return responder(res, 200, ev);
      }
      if (req.method === 'DELETE') { googleEventos.delete(gev[2]); res.writeHead(204); return res.end(); }
    }
    if (url.pathname === '/google/__eventos') return responder(res, 200, [...googleEventos.values()]);

    // Servidor Evolution de fora (ligado pelo token da instância): mesma API, outra chave, instância "loja-centro" já existente.
    let evoFora = false;
    if (url.pathname.startsWith('/evofora/')) {
      if (!evo.has('loja-centro')) evo.set('loja-centro', { estado: 'open', webhook: null });
      if (req.headers.apikey !== 'token-da-instancia-fora') return responder(res, 401, { status: 401, error: 'Unauthorized', response: { message: 'Unauthorized' } });
      url.pathname = url.pathname.replace('/evofora/', '/evo/');
      evoFora = true;
    }
    if (url.pathname === '/__evo/ver') return responder(res, 200, evo.get(url.searchParams.get('i')) ?? null);
    if (url.pathname.startsWith('/evo/')) {
      if (!evoFora && req.headers.apikey !== 'chave-evo-teste') return responder(res, 401, { status: 401, error: 'Unauthorized', response: { message: 'Unauthorized' } });
      const partes = url.pathname.slice(5).split('/').map(decodeURIComponent);
      const qr = { base64: `data:image/png;base64,iVBORw0KGgoQR${++wa.n}`, code: `2@qr${wa.n}`, count: 1 };
      if (partes[0] === 'instance' && partes[1] === 'create') {
        if (evo.has(corpo.instanceName)) return responder(res, 403, { status: 403, error: 'Forbidden', response: { message: [`This name "${corpo.instanceName}" is already in use.`] } });
        evo.set(corpo.instanceName, { estado: 'connecting', webhook: corpo.webhook });
        return responder(res, 201, { instance: { instanceName: corpo.instanceName, status: 'connecting' }, hash: 'h', qrcode: qr });
      }
      if (partes[0] === 'instance' && partes[1] === 'fetchInstances' && !url.searchParams.get('instanceName')) return responder(res, 200, [...evo.entries()].map(([name, v]) => ({ name, connectionStatus: v.estado })));
      if (partes[0] === 'instance' && partes[1] === 'fetchInstances') {
        const n = url.searchParams.get('instanceName');
        return responder(res, 200, evo.has(n) ? [{ name: n, connectionStatus: evo.get(n).estado, ownerJid: '5527977776666@s.whatsapp.net', profileName: 'Aritana Loja' }] : []);
      }
      const inst = evo.get(partes[2] ?? partes[1]);
      if (!inst) return responder(res, 404, { status: 404, error: 'Not Found', response: { message: [`The "${partes[2]}" instance does not exist`] } });
      const r = `${partes[0]}/${partes[1]}`;
      if (r === 'instance/connectionState') return responder(res, 200, { instance: { instanceName: partes[2], state: inst.estado } });
      if (r === 'instance/connect') return responder(res, 200, inst.estado === 'open' ? { instance: { state: 'open' } } : qr);
      if (r === 'instance/logout') { inst.estado = 'close'; return responder(res, 200, { status: 'SUCCESS' }); }
      if (r === 'instance/restart') { inst.reiniciada = (inst.reiniciada ?? 0) + 1; if (inst.caida === 'reinicia') inst.caida = null; return responder(res, 200, { instance: { instanceName: partes[2], state: inst.estado } }); }
      if (r === 'instance/delete') { evo.delete(partes[2]); return responder(res, 200, { status: 'SUCCESS' }); }
      if (url.pathname === '/evo/__existe') return responder(res, 200, { existe: evo.has(url.searchParams.get('i')) });
      if (r === 'webhook/set') { inst.webhook = corpo.webhook; return responder(res, 201, { webhook: corpo.webhook }); }
      if (r === 'settings/set') { inst.settings = corpo; return responder(res, 201, { settings: corpo }); }
      if (r === 'chat/findMessages') {
        // Como o v2: filtro por data (ISO), mais novas primeiro, paginado.
        const ts = corpo?.where?.messageTimestamp ?? {};
        const de = ts.gte ? Date.parse(ts.gte) / 1000 : 0;
        const ate = ts.lte ? Date.parse(ts.lte) / 1000 : Infinity;
        const todas = (inst.historico ?? []).filter((m) => m.messageTimestamp >= de && m.messageTimestamp <= ate).sort((a, b) => b.messageTimestamp - a.messageTimestamp);
        const porPag = corpo.offset ?? 50;
        const pag = corpo.page ?? 1;
        return responder(res, 201, { messages: { total: todas.length, pages: Math.ceil(todas.length / porPag), currentPage: pag, records: todas.slice((pag - 1) * porPag, pag * porPag) } });
      }
      if (r === 'message/sendReaction') return responder(res, 201, { key: corpo.key, status: 'PENDING' });
      if (r === 'chat/deleteMessageForEveryone') return responder(res, 201, { key: { id: corpo.id }, status: 'PENDING' });
      if (r === 'message/sendText' || r === 'message/sendMedia' || r === 'message/sendWhatsAppAudio') {
        if (inst.estado !== 'open' || inst.caida) return responder(res, 400, { status: 400, error: 'Bad Request', response: { message: ['Connection Closed'] } });
        if (String(corpo.number).endsWith('0000')) return responder(res, 400, { status: 400, error: 'Bad Request', response: { message: [{ exists: false, jid: `${corpo.number}@s.whatsapp.net`, number: corpo.number }] } });
        return responder(res, 201, { key: { remoteJid: `${corpo.number}@s.whatsapp.net`, fromMe: true, id: `EVO${++wa.n}` }, status: 'PENDING' });
      }
      if (r === 'chat/getBase64FromMediaMessage') {
        // Como o servidor real com o banco de mensagens desligado: só acha a mídia se receber a mensagem inteira.
        if (!corpo?.message?.message) return responder(res, 400, { status: 400, error: 'Bad Request', response: { message: ['Message not found'] } });
        const audio = corpo.message.message.audioMessage;
        if (audio) return responder(res, 201, { mediaType: 'audioMessage', mimetype: 'audio/ogg; codecs=opus', base64: Buffer.from(`OggS${/falha/.test(audio.url ?? '') ? 'AUDIO-FALHA' : 'fala-do-cliente'}${audio.url ?? ''}`).toString('base64') });
        return responder(res, 201, { mediaType: 'imageMessage', mimetype: 'image/jpeg', base64: Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex').toString('base64') });
      }
      return responder(res, 404, { status: 404, error: 'Not Found', response: { message: ['rota'] } });
    }

    // ── WhatsApp por QR code (Z-API) ──
    if (url.pathname.startsWith('/zapi/instances/I1/token/T1/')) {
      if (req.headers['client-token'] !== 'CT1') return responder(res, 400, { error: 'unauthorized', message: 'client-token inválido' });
      const r = url.pathname.replace('/zapi/instances/I1/token/T1/', '');
      if (r.startsWith('send-')) return responder(res, 200, { zaapId: `z${++wa.n}`, messageId: `ZMSG${wa.n}`, id: `ZMSG${wa.n}` });
      if (r === 'status') return responder(res, 200, { connected: wa.zapiConectado, smartphoneConnected: true });
      if (r === 'device') return responder(res, 200, { phone: '5527988887777' });
      if (r === 'qr-code/image') return responder(res, 200, { value: 'data:image/png;base64,iVBORw0KGgo=' });
      if (r === 'update-every-webhooks') { wa.webhookZapi = corpo?.value; return responder(res, 200, { value: true }); }
      if (r === 'disconnect') { wa.zapiConectado = false; return responder(res, 200, { value: true }); }
      return responder(res, 404, { error: 'not found' });
    }
    // ── Voz do assistente: ElevenLabs e OpenAI devolvem um "MP3" ──
    const mp3 = Buffer.from('ID3fake-mp3-audio');
    if (url.pathname.startsWith('/elevenlabs/v1/text-to-speech/')) {
      if (req.headers['xi-api-key'] !== 'chave-eleven-teste') return responder(res, 401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } });
      if (url.pathname.endsWith('/naoexiste12345')) return responder(res, 404, { detail: { status: 'voice_not_found', message: 'A voice with the voice_id was not found.' } });
      if (url.pathname.includes('/semv3voz1234') && corpo?.model_id === 'eleven_v3') return responder(res, 400, { detail: { status: 'model_not_supported', message: 'This voice does not support eleven_v3' } });
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(mp3);
    }
    if (url.pathname === '/openai/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      return res.end(mp3);
    }
    // ── IA: Claude (texto e leitura de imagem) e OpenAI (gerar imagem) ──
    if (url.pathname === '/claude/v1/messages') {
      if (req.headers['x-api-key'] !== 'chave-claude-teste') return responder(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      const blocos = (m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content);
      const ultima = corpo.messages.at(-1);
      const texto = blocos(ultima).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
      const fotos = corpo.messages.flatMap((m) => blocos(m)).filter((b) => b.type === 'image').length;
      const papeis = corpo.messages.map((m) => m.role).join(',');
      if (/user,user|assistant,assistant/.test(papeis) || corpo.messages[0].role !== 'user') return responder(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'roles must alternate' } });
      // ── Assistente da equipe (com ferramentas) ──
      const sistemaTxt = Array.isArray(corpo.system) ? corpo.system.map((b) => b.text).join('\n\n') : String(corpo.system ?? '');
      if (sistemaTxt.includes('Dê um título curto')) return responder(res, 200, { content: [{ type: 'text', text: '"Cobrança dos inadimplentes".' }], stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 5 } });
      if (sistemaTxt.includes('assistente de operação')) {
        // Como a API: todo uso de ferramenta tem de ser respondido logo na mensagem seguinte.
        for (let i = 0; i < corpo.messages.length; i++) {
          const usos = blocos(corpo.messages[i]).filter((b) => b.type === 'tool_use');
          if (!usos.length) continue;
          const prox = corpo.messages[i + 1] ? blocos(corpo.messages[i + 1]) : [];
          if (usos.some((u, k) => prox[k]?.type !== 'tool_result' || prox[k].tool_use_id !== u.id)) return responder(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'tool_use ids were found without tool_result blocks immediately after' } });
        }
        const resp = (content, stop_reason = 'end_turn') => responder(res, 200, { content, stop_reason, usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 40 } });
        const ult = blocos(ultima);
        const resultado = ult.find((b) => b.type === 'tool_result');
        if (resultado?.is_error) return resp([{ type: 'text', text: `Resultado: erro ${String(resultado.content).slice(0, 120)}` }]);
        if (resultado) {
          const uso = blocos(corpo.messages.at(-2)).find((b) => b.type === 'tool_use' && b.id === resultado.tool_use_id);
          const primeira = blocos(corpo.messages[0]).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
          if (primeira.includes('[Rotina agendada')) {
            const email = /[\w.+-]+@[\w-]+(\.[a-z]+)+/i.exec(primeira)?.[0];
            if (uso?.name === 'consultar_inadimplentes') {
              const d = JSON.parse(String(resultado.content));
              return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'enviar_email', input: { para: [email], assunto: 'Inadimplentes de hoje', texto: `Total em atraso: ${d.totalAtualizado} (${d.quantidadeTotal} pessoas).\n${d.porFaixaDeAtraso.map((f) => `- ${f.faixa}: ${f.valorAtualizado}`).join('\n')}`, anexo: 'inadimplentes' } }], 'tool_use');
            }
            if (uso?.name === 'enviar_email') return resp([{ type: 'text', text: `Resumo: e-mail ${String(resultado.content).includes('aguardando_confirmacao') ? 'esperando confirmação' : 'enviado'}.` }]);
          }
          const c = String(resultado.content);
          if (c.includes('aguardando_confirmacao')) return resp([{ type: 'text', text: 'Preparei o envio. Confirma?' }]);
          if (uso?.name === 'consultar_inadimplentes') {
            const d = JSON.parse(c);
            return resp([{ type: 'text', text: `Achei ${d.quantidadeTotal} pessoa(s).` }, { type: 'tool_use', id: `tu_${++wa.n}`, name: 'enviar_whatsapp_em_lote', input: { pessoaIds: d.pessoas.map((x) => x.pessoaId), texto: 'Oi, {primeiro_nome}! Sua parcela de {valor_atualizado} está {maior_atraso} dias em atraso.' } }], 'tool_use');
          }
          if (uso?.name === 'pagamentos_vendas') {
            const d = JSON.parse(c);
            const maq = /maquininha da venda \d+ para (.+)$/i.exec(primeira)?.[1]?.trim() ?? 'Facility Pay';
            return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'corrigir_maquininha_vendas', input: { pagamentoIds: d.pagamentos.map((x) => x.pagamentoId), maquininha: maq } }], 'tool_use');
          }
          if (uso?.name === 'consultar_financeiro') {
            const d = JSON.parse(String(resultado.content));
            return resp([{ type: 'text', text: `Vence hoje: ${d.total} em ${d.quantidade} parcela(s).` }]);
          }
          if (uso?.name === 'amostra_conversas') {
            const d = JSON.parse(String(resultado.content));
            return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'ler_conversa', input: { conversaId: d.amostra[0].conversaId } }], 'tool_use');
          }
          if (uso?.name === 'ler_conversa') return resp([{ type: 'text', text: `Li ${JSON.parse(String(resultado.content)).mensagens.length} mensagens.` }]);
          if (uso?.name === 'consultar_dados') {
            const d = JSON.parse(String(resultado.content));
            return resp([{ type: 'text', text: `Dados (${d.conjunto}): ${d.linhas.length} linha(s); primeira: ${JSON.stringify(d.linhas[0] ?? {})}` }]);
          }
          if (uso?.name === 'resumo_negocio') {
            const d = JSON.parse(c);
            return resp([{ type: 'text', text: `${sistemaTxt.includes('CONVERSA FALADA') ? '[excited] ' : ''}No período vendemos ${d.vendas.liquido} (${d.vendas.variacao}); inadimplência hoje: ${d.hoje.inadimplencia}.` }]);
          }
          return resp([{ type: 'text', text: `Resultado: ${resultado.is_error ? 'erro ' : ''}${c.slice(0, 120)}` }]);
        }
        const fala = ult.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
        if (ult.some((x) => x.type === 'image' || x.type === 'document') || /\[arquivo anexado/.test(fala)) {
          const tipos = ult.map((x) => (x.type === 'text' && x.text.startsWith('[arquivo anexado') ? `texto:${x.text.split('\n')[1]?.slice(0, 30)}` : x.type)).filter((t) => t !== 'text');
          return resp([{ type: 'text', text: `Recebi: ${tipos.join(' | ')}` }]);
        }
        if (/a pessoa confirmou/.test(fala)) return resp([{ type: 'text', text: 'Feito!' }]);
        if (fala.includes('[Rotina agendada')) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'consultar_inadimplentes', input: { limite: 5 } }], 'tool_use');
        const agenda = /todo dia às (\d+) me manda e-?mail com os inadimplentes para (\S+)/i.exec(fala);
        if (agenda) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'agendar_rotina', input: { titulo: 'Inadimplentes por e-mail', instrucao: `Consulte os inadimplentes e envie por e-mail para ${agenda[2]} o total, o resumo por faixa e a planilha anexa.`, horario: `${agenda[1].padStart(2, '0')}:00`, emails: [agenda[2]] } }], 'tool_use');
        if (/de hora em hora das 8 às 18/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'agendar_rotina', input: { titulo: 'Candidatas novas', instrucao: 'Veja se entrou candidata nova desde a última execução e, se entrou, avise com nome e cidade.', intervaloMinutos: 60, janela: { inicio: '08:00', fim: '18:00' }, dias: [1, 2, 3, 4, 5] } }], 'tool_use');
        if (/cria um especialista de pós-venda/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'alterar_agentes_whatsapp', input: { acao: 'criar', especialista: { chave: 'posvenda', nome: 'Pós-venda', atendeQuando: 'Cliente que já comprou e quer trocar, consertar ou tirar dúvida da peça.', instrucoes: 'Seja atenciosa, peça o número da venda e passe para a equipe quando for troca.' } } }], 'tool_use');
        if (/quanto vence hoje/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'consultar_financeiro', input: { situacao: 'a_vencer' } }], 'tool_use');
        if (/analisa as conversas/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'amostra_conversas', input: { quantidade: 20 } }], 'tool_use');
        if (/mais vendidos/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'consultar_dados', input: { conjunto: 'vendas_itens', metricas: ['pecas', 'faturamento'], agruparPor: ['produto'], limite: 5 } }], 'tool_use');
        if (/estoque por loja e categoria/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'consultar_dados', input: { conjunto: 'estoque', metricas: ['quantidade', 'valor_venda'], agruparPor: ['local', 'categoria'] } }], 'tool_use');
        if (/marca uma reunião amanhã às 10h/i.test(fala)) {
          const am = new Date(Date.now() - 3 * 3600_000 + 86400_000).toISOString().slice(0, 10);
          return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'criar_compromisso', input: { tipo: 'reuniao', inicio: `${am}T10:00`, titulo: 'Reunião de resultados', online: false, local: 'Matriz' } }], 'tool_use');
        }
        if (/liga o áudio do agente/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'alterar_agentes_whatsapp', input: { acao: 'editar_geral', geral: { respostaAudio: 'espelhar', vozProvedor: 'openai', voz: 'nova' } } }], 'tool_use');
        const busca = /inadimplentes (.+)$/i.exec(fala)?.[1];
        if (busca) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'consultar_inadimplentes', input: { busca, limite: 20 } }], 'tool_use');
        if (/como foi o m[eê]s/i.test(fala)) {
          const h = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
          return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'resumo_negocio', input: { de: `${h.slice(0, 8)}01`, ate: h } }], 'tool_use');
        }
        const trocaMaq = /troca a maquininha da venda (\d+) para/i.exec(fala);
        if (trocaMaq) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'pagamentos_vendas', input: { numeros: [Number(trocaMaq[1])] } }], 'tool_use');
        const multa = /multa da cobran[cç]a para (\d+)/i.exec(fala)?.[1];
        if (multa) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'alterar_regras', input: { area: 'cobranca', mudancas: { multa: Number(multa) } } }], 'tool_use');
        if (/ferramenta inexistente/i.test(fala)) return resp([{ type: 'tool_use', id: `tu_${++wa.n}`, name: 'apagar_tudo', input: {} }], 'tool_use');
        return resp([{ type: 'text', text: `Oi! Tenho ${(corpo.tools ?? []).length} ferramentas.` }]);
      }
      let saida;
      if (texto.includes('O contato parou de responder. Escreva UMA mensagem de retomada')) {
        const temMaterial = /Materiais que você pode mandar junto/.test(texto);
        saida = JSON.stringify({ texto: `Oi! Ficou alguma dúvida sobre a maleta? Posso te mostrar como funciona 😊 (tentativa ${/tentativa nº (\d+)/.exec(texto)?.[1] ?? '?'})`, material: temMaterial ? 1 : null });
      } else if (sistemaTxt.includes('anúncios do Mercado Livre')) {
        const d = JSON.parse(texto);
        saida = JSON.stringify({ titulo: `${d.peca} Banhado a Ouro 18k Aritana Semijoias Linda Peça Para Presente`, descricao: `${d.peca}.\nEvite contato com água e perfume.` });
      } else if (sistemaTxt.includes('ficha de memória de um cliente')) {
        saida = JSON.stringify({ memoria: `${/FICHA ATUAL:\n\(vazia\)/.test(texto) ? '' : 'Já tinha ficha. '}Perguntou sobre prazo de troca. Prefere falar com atendente.` });
      } else if (sistemaTxt.includes('revisa o atendimento de uma IA')) {
        saida = JSON.stringify({ licoes: /30 dias/.test(texto) ? [{ funcao: null, quando: 'O cliente pergunta qual é o prazo de troca', resposta: 'O prazo de troca é de 30 dias, com a nota.' }, { funcao: null, quando: 'x', resposta: 'curta demais' }] : [] });
      } else if (sistemaTxt.includes('recepção do WhatsApp')) {
        const tudo = corpo.messages.filter((m) => m.role === 'user').flatMap(blocos).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
        const r = /atendente/i.test(texto) ? { agente: 'equipe', motivo: 'Pediu atendente' } : sistemaTxt.includes('"cobranca"') && /pix|pagar|parcel|comprovante|devo|boleto/i.test(tudo) ? { agente: 'cobranca', certeza: 0.95, motivo: 'Respondeu à cobrança' } : /revender|revendedora|trabalhar com voc/i.test(tudo) ? { agente: 'recrutamento', certeza: 0.9, motivo: 'Quer revender' } : /acerto|minha maleta/i.test(tudo) ? { agente: 'revendedora', certeza: 0.9, motivo: 'Fala da maleta' } : /preço|brinco|colar|anel|argola/i.test(tudo) ? { agente: 'vendas', certeza: 0.95, motivo: 'Quer comprar peça' } : sistemaTxt.includes('Você já perguntou') ? { agente: 'equipe', motivo: 'Assunto não ficou claro' } : { agente: 'perguntar', certeza: 0.2, pergunta: 'Oi! Me conta o que você está procurando? 😊', motivo: 'Só cumprimentou' };
        saida = JSON.stringify(r);
      } else if (sistemaTxt.includes('FERRAMENTAS:') && texto.startsWith('[RESULTADO DA FERRAMENTA')) {
        // Depois da ferramenta, responde ao cliente com o que ela devolveu (ou encadeia a 2ª via depois de consultar).
        const pediu = corpo.messages.filter((m) => m.role === 'user').flatMap(blocos).filter((b) => b.type === 'text').map((b) => b.text).filter((t) => !t.startsWith('[RESULTADO')).pop() ?? '';
        if (/ferramenta infinita/i.test(pediu)) saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'consultar_estoque', busca: 'argola' } });
        else if (texto.startsWith('[RESULTADO DA FERRAMENTA consultar_parcelas') && /segunda via|pix/i.test(pediu) && texto.includes('1. ')) saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'segunda_via', parcela: 1, forma: /boleto/i.test(pediu) ? 'boleto' : 'pix' } });
        else saida = JSON.stringify({ resposta: texto.split('\n').slice(1).join(' ').replace(/Agora responda ao cliente.*$/, '').trim().slice(0, 900), passar: /passe para a equipe|passe a conversa/i.test(texto) });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /me manda o pix/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'consultar_parcelas' } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /comprovante de ([\d.,]+) pago por (.+?) em (\d{4}-\d{2}-\d{2})/i.test(texto)) {
        const mm = /comprovante de ([\d.,]+) pago por (.+?) em (\d{4}-\d{2}-\d{2})/i.exec(texto);
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'registrar_comprovante', valor: Number(mm[1].replace('.', '').replace(',', '.')), pagador: mm[2], data: mm[3] } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /parcelar em (\d+)x/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'simular_acordo', parcelas: Number(/parcelar em (\d+)x/i.exec(texto)[1]), entrada: null } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /^aceito/i.test(texto.trim())) {
        const tudo = corpo.messages.filter((m) => m.role === 'user').flatMap(blocos).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'aceitar_acordo', parcelas: Number(/parcelar em (\d+)x/i.exec(tudo)?.[1] ?? 1), entrada: null, forma: 'pix' } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /segunda via|quanto eu devo/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'consultar_parcelas' } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /pago (no )?dia (\d{4}-\d{2}-\d{2})/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'registrar_promessa', data: /(\d{4}-\d{2}-\d{2})/.exec(texto)[1], valor: null } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /tem (.+) em estoque/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'consultar_estoque', busca: /tem (.+) em estoque/i.exec(texto)[1] } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /me candidatar/i.test(texto)) {
        const mm = /meu nome é (.+?), moro em (.+?)\/(\w{2})/i.exec(texto);
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'registrar_candidatura', nome: mm?.[1] ?? '', cidade: mm?.[2] ?? '', uf: mm?.[3] ?? '', modelo: 'consignado', experiencia: 'Já vendeu cosméticos' } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /quero ser consultora/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'organizar_card', funil: 'recrutamento', etapa: 'Primeiro contato', resumo: null } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /triagem pronta/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'organizar_card', funil: null, etapa: null, resumo: 'Nome: Bia Funil Teste. Cidade: Serra/ES. Trabalho atual: manicure. Experiência: nenhuma. Modelo preferido: consignado. Motivo: renda extra.' } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /quero comprar uma pulseira/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'organizar_card', funil: 'clientes', etapa: null, resumo: null } });
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /manda em balões/i.test(texto)) {
        // Quebras de linha cruas dentro do texto (JSON inválido): o sistema conserta e manda em balões.
        saida = '{"resposta": "Primeira parte.\n\nSegunda parte.\n\nTerceira parte.", "passar": false}'.replace(/\\n/g, '\n');
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /^preenchido/i.test(texto.trim())) {
        saida = 'Que ótimo! Recebi aqui.'; // sai do formato (texto solto)
      } else if (sistemaTxt.includes('FERRAMENTAS:') && texto.startsWith('[AVISO DO SISTEMA')) {
        saida = '{"resposta": "Recebi seu pré-cadastro, obrigada!", "passar": false}'; // avisada pelo sistema, responde certo
      } else if (sistemaTxt.includes('FERRAMENTAS:') && /ferramenta infinita/i.test(texto)) {
        saida = JSON.stringify({ resposta: '', passar: false, acao: { ferramenta: 'consultar_estoque', busca: 'argola' } });
      } else if (sistemaTxt.includes('SUA ESPECIALIDADE NESTA CONVERSA: Vendas') && /revender/i.test(texto)) {
        saida = '{"resposta": "", "passar": false, "transferir": "recrutamento", "motivo": "Agora quer revender"}';
      } else if (sistemaTxt.includes('SUA ESPECIALIDADE NESTA CONVERSA: Vendas') && /maleta/i.test(texto)) {
        saida = '{"resposta": "", "passar": false, "transferir": "revendedora", "motivo": "Falou da maleta"}';
      } else if (sistemaTxt.includes('SUA ESPECIALIDADE NESTA CONVERSA: Quero revender') && /maleta/i.test(texto)) {
        saida = '{"resposta": "", "passar": false, "transferir": "vendas", "motivo": "Voltou a falar de peça"}';
      } else if (sistemaTxt.includes('SUA ESPECIALIDADE NESTA CONVERSA: Quero revender')) {
        saida = `{"resposta": "Que bom que você quer revender com a gente${sistemaTxt.includes('Seu nome é Ari') ? ', aqui é a Ari' : ''}! Em qual cidade você está?", "passar": false}`;
      } else if (sistemaTxt.includes('SUA ESPECIALIDADE NESTA CONVERSA: Vendas')) {
        saida = `{"resposta": "Temos várias argolas! ${sistemaTxt.includes('revendedora (') ? 'Vi que você é nossa revendedora. ' : ''}Prefere dourada ou prateada?", "passar": false}`;
      } else if (sistemaTxt.includes('"passar"') && texto.includes('[RESPOSTA DOS DONOS')) {
        const resp = /Resposta de [^:]+: (.+)/.exec(texto)?.[1] ?? '';
        saida = JSON.stringify({ resposta: `Confirmei! ${resp}`, passar: false });
      } else if (sistemaTxt.includes('"perguntarDono"') && /prazo de entrega/i.test(texto)) {
        saida = JSON.stringify({ resposta: 'Vou confirmar essa informação e já te retorno 😊', passar: false, perguntarDono: 'Qual é o prazo de entrega para Guarapari?' });
      } else if (sistemaTxt.includes('DÚVIDA EM ANDAMENTO') && /e a[ií]\?/i.test(texto)) {
        saida = JSON.stringify({ resposta: 'Ainda estou confirmando, só um instante!', passar: false, perguntarDono: 'Outra dúvida que não pode sair' });
      } else if (sistemaTxt.includes('"passar"')) {
        if (/sobrecarga/i.test(texto)) return responder(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
        saida = /transcrito: ".*argola/.test(texto) ? '{"resposta": "Temos sim! Vou te mandar as argolas douradas com o preço.", "passar": false}' : /atendente|reclama/i.test(texto) ? '{"resposta": "Claro! Vou chamar alguém da equipe para continuar com você.", "passar": true, "motivo": "Pediu para falar com atendente."}' : `Aqui está:\n\`\`\`json\n{"resposta": "Oi! ${fotos ? 'Que peça linda na foto! ' : ''}Como posso ajudar?", "passar": false}\n\`\`\``;
      } else if (sistemaTxt.includes('SOMENTE com um JSON') && sistemaTxt.includes('descreva')) {
        saida = '{"tipo": "brinco", "descricao": "Brinco de argola dourado, liso", "palavras": ["brinco", "argola", "dourado"]}';
      } else if (sistemaTxt.includes('qual delas é a mesma peça')) {
        const refs = [...texto.matchAll(/Candidata ([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
        saida = JSON.stringify({ ordem: refs.map((ref, i) => ({ ref, confianca: i === 0 ? 92 : 20, motivo: i === 0 ? 'Mesmo formato e acabamento.' : 'Formato diferente.' })) });
      } else if (sistemaTxt.includes('montar a maleta')) {
        const refs = [...texto.matchAll(/^- ([A-Za-z0-9._-]+) \|/gm)].map((m) => m[1]);
        saida = JSON.stringify({ itens: [...refs.slice(0, 3).map((ref) => ({ ref, qtd: 2 })), { ref: 'NAO-EXISTE', qtd: 1 }, { ref: refs[0], qtd: 9999 }], resumo: 'Mais brincos, que é o que ela mais vende.' });
      } else saida = '"Oi! Posso te ajudar com mais alguma coisa?"';
      return responder(res, 200, { id: 'msg_teste', type: 'message', role: 'assistant', model: corpo.model, content: [{ type: 'text', text: saida }], stop_reason: 'end_turn', usage: { input_tokens: 1200 + fotos * 800, output_tokens: 60 } });
    }
    if (url.pathname === '/openai/v1/audio/transcriptions') {
      if (req.headers.authorization !== 'Bearer chave-openai-teste') return responder(res, 401, { error: { message: 'Incorrect API key provided' } });
      if (!/name="file"; filename="audio\.(ogg|mp3|m4a|webm|wav)"/.test(txt) || !/name="language"\r\n\r\npt/.test(txt)) return responder(res, 400, { error: { message: 'multipart inválido' } });
      if (/AUDIO-FALHA/.test(txt)) return responder(res, 400, { error: { message: 'Audio file might be corrupted or unsupported' } });
      return responder(res, 200, { text: 'Oi, vocês têm brinco de argola dourado? Queria ver o preço.', usage: { type: 'tokens', input_tokens: 120, output_tokens: 18 } });
    }
    if (url.pathname === '/openai/v1/images/edits') {
      if (req.headers.authorization !== 'Bearer chave-openai-teste') return responder(res, 401, { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } });
      // PNG de 1x1 válido.
      return responder(res, 200, { created: 1, data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }], usage: { input_tokens: 300, output_tokens: 4000 } });
    }
    // ── Assertiva (Localize) ──
    if (url.pathname === '/assertiva/oauth2/v3/token') return responder(res, 200, { access_token: 'tok-assertiva', expires_in: 3600 });
    if (url.pathname.startsWith('/assertiva/score/v3/pf/credito/')) {
      return responder(res, 200, {
        protocolo: 'PROT-CRED',
        resposta: {
          score: { classe: 'C', faixa: { titulo: 'Médio risco', descricao: 'Chance média de honrar compromissos.' }, pontos: 512, cadastroPositivo: { atrasoRecente: { descricao: 'Atrasou pagamentos recentes', valor: 30, risco: 'ALTO' }, comprometimentoRenda: { descricao: 'Compromete 40% da renda', valor: 40, risco: 'MEDIO' } } },
          protestosPublicos: { erroProtestos: false, protestoCompleto: true, qtdProtestos: 1, valorTotal: 850.5, ultimaOcorrencia: '10/02/2026', list: [{ uf: 'ES', cidade: 'Vila Velha', data: '10/02/2026', valor: 850.5, cartorio: '1º Ofício' }] },
          registrosDebitos: { qtdDebitos: 2, valorTotal: 1320, ultimaOcorrencia: '01/09/2026', list: [{ credor: 'LOJA X', valor: 320, dataOcorrencia: '01/09/2026', cidade: 'Serra', uf: 'ES' }, { credor: 'BANCO Y', valor: 1000, dataOcorrencia: '05/05/2026', cidade: 'Vitória', uf: 'ES' }] },
          cheques: null,
          acoes: { qtdAcoes: 0, list: [] },
          ultimasConsultas: { qtdUltConsultas: 3, ultimaOcorrencia: '30/11/2026', list: [{ consultante: 'LOJA Z', dataOcorrencia: '30/11/2026' }] },
          rendaPresumida: { valor: 2800 },
        },
      });
    }
    if (url.pathname === '/assertiva/localize/v3/cpf') {
      res.setHeader('protocolo', 'PROT-123');
      return responder(res, 200, {
        cabecalho: { protocolo: 'PROT-123', entrada: { cpf: url.searchParams.get('cpf') } },
        resposta: {
          dadosCadastrais: { cpf: url.searchParams.get('cpf'), nome: 'MARIA DAS GRACAS TESTE', sexo: 'F', dataNascimento: '10/05/1985', idade: 41, signo: 'Touro', rg: '1234567', ufRg: 'ES', obitoProvavel: false, situacaoCadastral: 'REGULAR', dataSituacaoCadastral: '2020-01-01', maeNome: 'JOANA TESTE', maeCpf: '11122233344', maeDataNascimento: '1960-02-02' },
          telefones: { moveis: [{ numero: '(27) 99888-7777', relacao: 'Titular', naoPerturbe: false, hotphone: true, plus: true, ultimoContato: '2026-10-01', aplicativos: { whatsApp: true } }], fixos: [{ numero: '(27) 3333-4444', relacao: 'Residencial', naoPerturbe: true, aplicativos: { whatsAppBusiness: false } }] },
          enderecos: [{ tipoLogradouro: 'Rua', logradouro: 'das Flores', numero: '10', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES', cep: '29100-000', latitude: -20.33, longitude: -40.29 }, { tipoLogradouro: 'Av', logradouro: 'Beira Mar', numero: '5', bairro: 'Praia', cidade: 'Vitória', uf: 'ES', cep: '29000-000' }],
          emails: [{ email: 'maria@exemplo.com' }],
          participacoesEmpresas: [{ cnpj: '12345678000199', razaoSocial: 'MARIA ME', cargo: 'Sócia', dataEntrada: '2019-03-01' }],
          possivelHistoricoProfissional: [{ cnpj: '98765432000100', razaoSocial: 'SALAO BELEZA LTDA', setor: 'Serviços', cboDescricao: 'Manicure', dataRegistro: '2021-01-01', faixaSalarial: '1 a 2 SM', rendaEstimada: '2500' }],
          registrosProfissionais: [],
          redesSociais: [{ nome: 'Instagram', url: 'https://instagram.com/maria' }],
          historicoConsultasPorSegmento: { quantidadeTotal: 3, segmentos: [{ segmento: 'Varejo', quantidade: 2 }, { segmento: 'Financeiro', quantidade: 1 }] },
        },
      });
    }
    // ── CEP e CNPJ (ViaCEP, BrasilAPI, CNPJ.ws) ──
    if (url.pathname.startsWith('/viacep/ws/')) {
      const cep = url.pathname.split('/')[3];
      if (cep === '29101010') return responder(res, 200, { cep: '29101-010', logradouro: 'Avenida Champagnat', bairro: 'Centro', localidade: 'Vila Velha', uf: 'ES', ibge: '3205200' });
      if (cep === '29000001') return responder(res, 500, {}); // fora do ar: cai na segunda fonte
      return responder(res, 200, { erro: 'true' });
    }
    if (url.pathname.startsWith('/brasilapi/api/cep/v1/')) {
      const cep = url.pathname.split('/').pop();
      if (cep === '29000001') return responder(res, 200, { cep, state: 'ES', city: 'Vitória', neighborhood: 'Centro', street: 'Rua Sete de Setembro' });
      return responder(res, 404, { message: 'CEP não encontrado' });
    }
    if (url.pathname.startsWith('/brasilapi/api/cnpj/v1/')) {
      const c = url.pathname.split('/').pop();
      if (c === '11222333000181') return responder(res, 200, { cnpj: c, razao_social: 'FORNECEDORA DE SEMIJOIAS DO BRASIL LTDA', nome_fantasia: 'BRILHO FORNECEDORA', descricao_tipo_de_logradouro: 'RUA', logradouro: 'DAS FLORES', numero: '120', complemento: 'SALA 3', bairro: 'CENTRO', municipio: 'LIMEIRA', uf: 'SP', cep: '13480000', ddd_telefone_1: '1933334444', email: 'CONTATO@BRILHO.EXEMPLO', descricao_situacao_cadastral: 'ATIVA' });
      if (c === '11444777000161') return responder(res, 429, {}); // limite estourado: cai na segunda fonte
      return responder(res, 404, { message: 'CNPJ não encontrado' });
    }
    if (url.pathname.startsWith('/cnpjws/cnpj/')) {
      const c = url.pathname.split('/').pop();
      if (c === '11444777000161') return responder(res, 200, { razao_social: 'OUTRA EMPRESA LTDA', estabelecimento: { nome_fantasia: null, tipo_logradouro: 'AVENIDA', logradouro: 'BRASIL', numero: '10', complemento: null, bairro: 'CENTRO', cep: '29100000', ddd1: '27', telefone1: '33221100', email: null, situacao_cadastral: 'Baixada', cidade: { nome: 'Vila Velha' }, estado: { sigla: 'ES' }, inscricoes_estaduais: [{ inscricao_estadual: '082123456', ativo: true }] } });
      return responder(res, 404, {});
    }
    if (url.pathname === '/zapi-arquivo/foto.jpg') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex')); }

    // ── Jueri (API v1, cliente 11566) ──
    if (url.pathname === '/__jueri/lento') {
      jueri.atraso = Number(url.searchParams.get('ms') ?? 0);
      return responder(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/jueri/') && jueri.atraso) await new Promise((r) => setTimeout(r, jueri.atraso));
    if (req.method === 'GET' && url.pathname.startsWith('/jueri/')) {
      if (req.headers.authorization !== 'Bearer token-jueri-teste') return responder(res, 401, { message: 'Unauthenticated.' });
      const rota = url.pathname.replace(/^\/jueri\/api\/v1\/11566\//, '');
      const pagina = Number(url.searchParams.get('page') ?? 1);
      const lista = (dados, ultima = true) => ({ current_page: pagina, data: dados, next_page_url: ultima ? null : `http://localhost:3199${url.pathname}?page=${pagina + 1}`, per_page: 100 });
      const J = jueri;
      if (rota === 'produto/categoria') return responder(res, 200, lista(J.categorias)); // na prática vem paginada, não lista simples
      if (rota === 'revendedor/nivel') return responder(res, 200, { data: J.niveis });
      if (rota === 'fornecedor') return responder(res, 200, lista(J.fornecedores));
      if (rota === 'produto') return responder(res, 200, pagina === 1 ? lista([J.produtos[0]], false) : lista([{ id: 9002, fk_fornecedor_id: null }, J.produtos[2]]));
      const prod = rota.match(/^produto\/(\d+)$/);
      if (prod) return responder(res, 200, J.produtos.find((p) => String(p.id) === prod[1]));
      if (rota === 'revendedor') return responder(res, 200, lista(J.revendedores));
      if (rota === 'representante') return responder(res, 200, lista(J.representantes));
      if (rota === 'cliente') return responder(res, 200, lista(J.clientes));
      if (rota === 'pedido' && url.searchParams.get('status') === '2') return responder(res, 200, { ...lista(J.baixados.map((p) => ({ id: p.id, codigo_pedido: p.codigo_pedido, status: 'Baixado' }))), total: J.baixados.length });
      if (rota === 'pedido') return responder(res, 200, lista(J.pedidos.map((p) => ({ id: p.id, codigo_pedido: p.codigo_pedido, status: 'Aberto', itens: [{ id: 1, '...': '...' }] }))));
      const ped = rota.match(/^pedido\/(\d+)$/);
      if (ped) return responder(res, 200, { data: [...J.pedidos, ...J.baixados].find((p) => String(p.id) === ped[1]) });
      if (rota === 'financeiro/contas_a_pagar') return responder(res, 200, lista(J.contasPagar));
      if (rota === 'financeiro/contas_receber') {
        // A primeira chamada recebe "muitas requisições": o importador deve esperar e tentar de novo.
        if (!J.limitou) {
          J.limitou = true;
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
          return res.end('{"message":"Too Many Attempts."}');
        }
        return responder(res, 200, lista(J.contas));
      }
      return responder(res, 404, { message: 'not found' });
    }

    // ── Asaas ──
    // Meta Ads (Graph API): conta e gasto por campanha, em duas páginas
    if (url.pathname.startsWith('/meta/') && !(req.method === 'GET' && (url.pathname === '/meta/act_999' || (url.pathname === '/meta/act_999/insights' && !url.searchParams.has('time_range'))))) {
      // ── Meta: área Marketing › Meta (campanhas, catálogo, públicos, leads, página) ──
      const auth = req.headers.authorization;
      if (auth !== 'Bearer token-meta-teste' && auth !== 'Bearer token-da-pagina') return responder(res, 401, { error: { message: 'Invalid OAuth access token', code: 190 } });
      const r = url.pathname.replace('/meta/', '');
      const f = new URLSearchParams(req.method === 'POST' ? txt : url.search);
      const m = metaSim;
      if (req.method === 'GET') {
        if (r === 'me/permissions') return responder(res, 200, { data: ['ads_management', 'ads_read', 'business_management', 'catalog_management', 'pages_manage_ads', 'pages_read_engagement', 'pages_show_list'].map((permission) => ({ permission, status: 'granted' })) });
        if (r === 'me/adaccounts') return responder(res, 200, { data: [{ account_id: '999', name: 'Aritana Semijoias', currency: 'BRL', account_status: 1, business: { id: '5550001', name: 'Aritana' } }] });
        if (r === 'me/accounts') return responder(res, 200, { data: [{ id: '700001', name: 'Aritana Semijoias' }] });
        if (r === 'me/businesses') return responder(res, 400, { error: { message: '(#100) Tried accessing nonexisting field (businesses)', code: 100 } });
        if (r === '5550001/owned_product_catalogs') return responder(res, 200, { data: [{ id: '880001', name: 'Catálogo Aritana' }] });
        if (r === 'act_999/campaigns') return responder(res, 200, { data: m.campanhas });
        // Como o Meta: situação que não vale para o nível é recusada.
        if (r === '120000001/adsets') {
          if ((f.get('effective_status') ?? '').includes('ADSET_PAUSED')) return responder(res, 400, { error: { message: '(#100) Param effective_status[3] must be one of {ACTIVE, PAUSED, DELETED, CAMPAIGN_PAUSED, ARCHIVED, IN_PROCESS, WITH_ISSUES}', code: 100 } });
          return responder(res, 200, { data: [{ id: '130000001', name: 'Mulheres 25-45 ES', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '3000', campaign_id: '120000001' }] });
        }
        if (r === '130000001/ads') return responder(res, 200, { data: [
          { id: '140000001', name: 'Anúncio foto maleta', status: 'ACTIVE', effective_status: 'ACTIVE', adset_id: '130000001', campaign_id: '120000001', preview_shareable_link: 'https://fb.me/previa-140000001', creative: { id: '150000001', image_url: 'https://scontent.example/criativo-maleta.jpg', thumbnail_url: 'https://scontent.example/mini-maleta.jpg', object_type: 'PHOTO' } },
          { id: '140000002', name: 'Anúncio vídeo', status: 'PAUSED', effective_status: 'PAUSED', adset_id: '130000001', campaign_id: '120000001', creative: { id: '150000002', thumbnail_url: 'https://scontent.example/mini-video.jpg', object_type: 'VIDEO' } },
        ] });
        if (r === 'act_999/insights') {
          const nivel = f.get('level');
          m.ultimoPeriodo = f.get('time_range');
          if (nivel === 'campaign') return responder(res, 200, { data: [{ campaign_id: '120000001', campaign_name: 'Revendedoras novembro', spend: '150.00', impressions: '10000', reach: '8000', clicks: '260', inline_link_clicks: '200', actions: [{ action_type: 'lead', value: '10' }, { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '5' }] }, { campaign_id: '120000009', campaign_name: 'Campanha antiga apagada', spend: '20.00', impressions: '1000', clicks: '10' }] });
          if (nivel === 'ad') return responder(res, 200, { data: [{ ad_id: '140000001', ad_name: 'Anúncio foto maleta', spend: '90.00', impressions: '6000', inline_link_clicks: '120' }, { ad_id: '140000002', ad_name: 'Anúncio vídeo', spend: '60.00', impressions: '4000', inline_link_clicks: '80' }] });
          return responder(res, 200, { data: [{ adset_id: '130000001', adset_name: 'Mulheres 25-45 ES', spend: '150.00', impressions: '10000', inline_link_clicks: '200' }] });
        }
        if (r === 'act_999/customaudiences') return responder(res, 200, { data: m.publicos });
        if (r === '700001' && f.get('fields') === 'access_token') return responder(res, 200, { access_token: 'token-da-pagina', id: '700001' });
        if (r === '700001') return responder(res, 200, { name: 'Aritana Semijoias', fan_count: 5200, followers_count: 5400, link: 'https://facebook.com/aritana' });
        if (r === '700001/posts') return responder(res, 200, { data: [{ id: '700001_1', message: 'Coleção nova chegou!', created_time: '2026-11-10T12:00:00+0000', permalink_url: 'https://facebook.com/aritana/posts/1', likes: { summary: { total_count: 42 } }, comments: { summary: { total_count: 7 } }, shares: { count: 3 } }] });
        if (r === '700001/leadgen_forms') return auth === 'Bearer token-da-pagina' ? responder(res, 200, { data: [{ id: '900001', name: 'Quero revender', status: 'ACTIVE', leads_count: 3, created_time: '2026-11-01T10:00:00+0000' }] }) : responder(res, 403, { error: { message: '(#200) Requires page token', code: 200 } });
        if (r === '900001/leads') {
          if (m.semLeadsRetrieval) return responder(res, 403, { error: { message: '(#200) Requires leads_retrieval permission to manage the object', code: 200 } });
          return responder(res, 200, { data: [
            { id: '9100001', created_time: '2026-11-15T10:00:00+0000', platform: 'ig', campaign_name: 'Revendedoras novembro', ad_name: 'Vídeo 1', field_data: [{ name: 'full_name', values: ['Lead Do Instagram'] }, { name: 'phone_number', values: ['+5527991112222'] }, { name: 'email', values: ['lead@exemplo.com'] }, { name: 'city', values: ['Vila Velha'] }] },
            { id: '9100002', created_time: '2026-11-15T11:00:00+0000', platform: 'fb', field_data: [{ name: 'full_name', values: ['Lead Sem Telefone'] }, { name: 'email', values: ['sem@exemplo.com'] }] },
            { id: '9100003', created_time: '2026-11-15T12:00:00+0000', platform: 'fb', field_data: [{ name: 'full_name', values: ['Lead Do Facebook'] }, { name: 'phone_number', values: ['27 99333-4444'] }] },
          ] });
        }
        const camp = m.campanhas.find((c) => c.id === r);
        if (camp) return responder(res, 200, { ...camp, account_id: '999' });
        if (r === '120000777') return responder(res, 200, { id: r, name: 'De outra conta', account_id: '111', status: 'ACTIVE', daily_budget: '1000' });
        const pub = m.publicos.find((x) => x.id === r);
        if (pub) return responder(res, 200, { ...pub, account_id: '999' });
        return responder(res, 404, { error: { message: `Unsupported get request: ${r}`, code: 100 } });
      }
      const camp = m.campanhas.find((c) => c.id === r);
      if (camp) {
        if (f.get('status')) camp.status = camp.effective_status = f.get('status');
        if (f.get('daily_budget')) camp.daily_budget = f.get('daily_budget');
        return responder(res, 200, { success: true });
      }
      if (r === '880001/items_batch') {
        m.catalogo = JSON.parse(f.get('requests'));
        return responder(res, 200, { handles: ['h1'], validation_status: m.catalogo.filter((x) => x.method === 'UPDATE' && !x.data.image_link).map((x) => ({ retailer_id: x.data.id, errors: [{ message: 'image_link is required' }] })) });
      }
      if (r === 'act_999/customaudiences') {
        const novo = { id: String(600001 + m.publicos.length), name: f.get('name'), description: f.get('description') ?? '', subtype: f.get('subtype'), origem: f.get('origin_audience_id'), spec: f.get('lookalike_spec') };
        m.publicos.push(novo);
        return responder(res, 200, { id: novo.id });
      }
      const usuarios = r.match(/^(\d+)\/users$/);
      if (usuarios) {
        const carga = JSON.parse(f.get('payload'));
        m.enviados[usuarios[1]] = carga;
        return responder(res, 200, { audience_id: usuarios[1], num_received: carga.data.length, num_invalid_entries: 0 });
      }
      return responder(res, 404, { error: { message: 'not found', code: 100 } });
    }
    if (url.pathname === '/__meta') { if (req.method === 'POST') Object.assign(metaSim, corpo); return responder(res, 200, metaSim); }
    if (req.method === 'GET' && url.pathname.startsWith('/meta/')) {
      if (req.headers.authorization !== 'Bearer token-meta-teste') return responder(res, 401, { error: { message: 'Invalid OAuth access token' } });
      if (url.pathname === '/meta/act_999') return responder(res, 200, { name: 'Aritana Semijoias', currency: 'BRL' });
      if (url.pathname === '/meta/act_999/insights' && !url.searchParams.get('after'))
        return responder(res, 200, { data: [{ campaign_id: '120000001', campaign_name: 'Revendedoras novembro', spend: '100.00', date_start: '2026-10-01' }], paging: { next: 'http://localhost:3199/meta/act_999/insights?after=2' } });
      if (url.pathname === '/meta/act_999/insights') return responder(res, 200, { data: [{ campaign_id: '120000001', campaign_name: 'Revendedoras novembro', spend: '23.45', date_start: '2026-11-01' }, { campaign_id: '777', spend: '9.99', date_start: '2026-11-01' }] });
      return responder(res, 404, { error: { message: 'not found' } });
    }
    if (url.pathname.startsWith('/asaas/')) {
      if (req.headers.access_token !== 'chave-teste') return responder(res, 401, { errors: [{ description: 'Chave inválida' }] });
      if (req.method === 'POST' && url.pathname === '/asaas/customers') {
        if (!corpo?.cpfCnpj) return responder(res, 400, { errors: [{ description: 'cpfCnpj obrigatório' }] });
        return responder(res, 200, { id: `cus_${++seq}`, name: corpo.name });
      }
      if (req.method === 'POST' && url.pathname === '/asaas/accounts') {
        for (const k of ['name', 'email', 'cpfCnpj', 'mobilePhone', 'incomeValue', 'address', 'addressNumber', 'province', 'postalCode']) if (!corpo?.[k]) return responder(res, 400, { errors: [{ description: `O campo ${k} é obrigatório.` }] });
        if (corpo.cpfCnpj.length === 11 && !corpo.birthDate) return responder(res, 400, { errors: [{ description: 'birthDate obrigatório para pessoa física' }] });
        if (asaas.contas.some((c) => c.cpfCnpj === corpo.cpfCnpj)) return responder(res, 400, { errors: [{ description: 'Já existe uma conta com este CPF.' }] });
        const c = { ...corpo, id: `acc_${++seq}`, walletId: `0000aaaa-00aa-4aaa-aaaa-${String(seq).padStart(12, '0')}` };
        asaas.contas.push(c);
        return responder(res, 200, { object: 'account', id: c.id, walletId: c.walletId, apiKey: 'chave-da-subconta-descartada', accountNumber: { agency: '0001', account: '123456', accountDigit: '1' } });
      }
      if (req.method === 'POST' && url.pathname === '/asaas/payments') {
        if (!corpo?.customer || !corpo?.value || !corpo?.dueDate || !corpo?.billingType) return responder(res, 400, { errors: [{ description: 'Campos obrigatórios' }] });
        const id = `pay_${++seq}`;
        asaas.pagamentos.set(id, { id, object: 'payment', status: 'PENDING', value: corpo.value, netValue: corpo.value - 1.99, dueDate: corpo.dueDate, billingType: corpo.billingType, customer: corpo.customer, description: corpo.description ?? null, externalReference: corpo.externalReference ?? null, fine: corpo.fine, interest: corpo.interest, invoiceUrl: `https://sandbox.asaas.com/i/${id}` });
        return responder(res, 200, { id, status: 'PENDING', value: corpo.value, invoiceUrl: `https://sandbox.asaas.com/i/${id}`, bankSlipUrl: corpo.billingType === 'BOLETO' ? `https://sandbox.asaas.com/b/pdf/${id}` : null, externalReference: corpo.externalReference });
      }
      const pix = url.pathname.match(/^\/asaas\/payments\/(pay_\d+)\/pixQrCode$/);
      const del = url.pathname.match(/^\/asaas\/payments\/(pay_\d+)$/);
      if (req.method === 'DELETE' && del) return responder(res, 200, { deleted: true, id: del[1] });
      const cash = url.pathname.match(/^\/asaas\/payments\/(pay_\d+)\/receiveInCash$/);
      if (req.method === 'POST' && cash) return responder(res, 200, { id: cash[1], status: 'RECEIVED_IN_CASH' });
      if (req.method === 'GET' && url.pathname === '/asaas/customers') return responder(res, 200, { totalCount: 0, data: [] });
      // ── Módulo Financeiro › Asaas ──
      const lista = (itens) => { const o = Number(url.searchParams.get('offset') ?? 0), l = Number(url.searchParams.get('limit') ?? 10); return responder(res, 200, { object: 'list', hasMore: itens.length > o + l, totalCount: itens.length, limit: l, offset: o, data: itens.slice(o, o + l) }); };
      const cam = url.pathname.slice('/asaas'.length);
      if (req.method === 'GET' && cam === '/finance/balance') return responder(res, 200, { balance: 1234.56 });
      if (req.method === 'GET' && cam === '/finance/payment/statistics') return responder(res, 200, { quantity: 3, value: 300.5, netValue: 294.53, status: url.searchParams.get('status') });
      if (req.method === 'GET' && cam === '/myAccount/status') return responder(res, 200, { general: 'APPROVED', commercialInfo: 'APPROVED', bankAccountInfo: 'APPROVED', documentation: 'APPROVED' });
      if (req.method === 'GET' && cam === '/myAccount/accountNumber') return responder(res, 200, { agency: '0001', account: '1234567', accountDigit: '8' });
      if (req.method === 'GET' && cam === '/financialTransactions') return lista([{ id: 'ft_2', value: -30, balance: 1234.56, type: 'TRANSFER', date: '2026-11-20', description: 'Transferência para conta bancária' }, { id: 'ft_1', value: 100, balance: 1264.56, type: 'PAYMENT_RECEIVED', date: '2026-11-19', description: 'Cobrança recebida' }]);
      if (req.method === 'GET' && cam === '/payments') { const st = url.searchParams.get('status'); return lista([...asaas.pagamentos.values()].filter((x) => !x.deleted && (!st || x.status === st)).reverse()); }
      const pg = cam.match(/^\/payments\/(pay_\d+)(\/\w+)?$/);
      if (pg && asaas.pagamentos.has(pg[1])) {
        const x = asaas.pagamentos.get(pg[1]);
        if (req.method === 'GET' && !pg[2]) return responder(res, 200, x);
        if (req.method === 'PUT' && !pg[2]) { Object.assign(x, corpo); return responder(res, 200, x); }
        if (req.method === 'POST' && pg[2] === '/refund') { if (corpo?.value > x.value) return responder(res, 400, { errors: [{ description: 'O valor do estorno é maior que o da cobrança.' }] }); x.status = 'REFUNDED'; return responder(res, 200, { ...x, refundedValue: corpo?.value ?? x.value }); }
        if (req.method === 'DELETE' && !pg[2]) { x.deleted = true; return responder(res, 200, { deleted: true, id: x.id }); }
      }
      if (req.method === 'POST' && cam === '/transfers') {
        if (!corpo?.value || !(corpo.pixAddressKey || corpo.bankAccount || corpo.walletId)) return responder(res, 400, { errors: [{ description: 'Informe o valor e o destino.' }] });
        if (corpo.value > 1234.56) return responder(res, 400, { errors: [{ description: 'Saldo insuficiente.' }] });
        const t = { id: `tra_${++seq}`, object: 'transfer', status: 'PENDING', authorized: false, value: corpo.value, operationType: corpo.pixAddressKey ? 'PIX' : (corpo.operationType ?? 'TED'), dateCreated: '2026-11-22', description: corpo.description ?? null, bankAccount: corpo.bankAccount ?? { pixAddressKey: corpo.pixAddressKey } };
        asaas.transferencias.push(t);
        return responder(res, 200, t);
      }
      if (req.method === 'GET' && cam === '/transfers') return lista([...asaas.transferencias].reverse());
      if (req.method === 'POST' && cam === '/bill/simulate') return responder(res, 200, { minimumScheduleDate: '2026-11-23', fee: 0, bankSlipInfo: { identificationField: corpo?.identificationField, value: 150.5, dueDate: '2026-11-30', companyName: 'CONCESSIONARIA DE ENERGIA', allowLinkedPayments: false } });
      if (req.method === 'GET' && cam === '/webhooks') return lista(asaas.webhooks);
      if (req.method === 'POST' && cam === '/webhooks') { if (!corpo?.authToken || corpo.authToken.length < 32) return responder(res, 400, { errors: [{ description: 'O token precisa ter ao menos 32 caracteres.' }] }); const w = { id: `wh_${++seq}`, ...corpo }; asaas.webhooks.push(w); return responder(res, 200, w); }
      const wh = cam.match(/^\/webhooks\/(wh_\d+)$/);
      if (req.method === 'PUT' && wh) { const w = asaas.webhooks.find((x) => x.id === wh[1]); Object.assign(w, corpo); return responder(res, 200, w); }
      if (req.method === 'GET' && cam === '/pix/addressKeys') return lista([{ id: 'key_1', key: 'b6295ee1-f054-47d1-9e90-ee57b74f60d9', type: 'EVP', status: 'ACTIVE' }]);
      if (req.method === 'PUT' && /^\/asaas\/customers\/[\w-]+$/.test(url.pathname)) return responder(res, 200, { id: url.pathname.split('/').pop(), ...corpo });
      if (req.method === 'GET' && pix) return responder(res, 200, { encodedImage: 'iVBOR', payload: `00020126580014br.gov.bcb.pix-${pix[1]}`, expirationDate: '2027-01-01 23:59:59' });
      return responder(res, 404, { errors: [{ description: `Simulador do Asaas: ${req.method} ${url.pathname} não existe` }] });
    }

    // Arquivos das notas (XML autorizado)
    if (/^\/(focus\/)?arquivos\/.+\.xml$/.test(url.pathname)) { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end('<?xml version="1.0"?><nfeProc><NFe/></nfeProc>'); }

    // ── Mercado Livre ──
    if (url.pathname === '/__ml') {
      for (const x of corpo?.pedidos ?? []) ml.pedidos.set(String(x.id), x);
      for (const x of corpo?.packs ?? []) ml.packs.set(String(x.id), x);
      for (const x of corpo?.envios ?? []) ml.envios.set(String(x.id), x);
      for (const x of corpo?.billing ?? []) ml.billing.set(String(x.id), x.dados);
      for (const x of corpo?.itens ?? []) ml.itens.set(x.id, x);
      if (corpo?.desafio) ml.desafio = corpo.desafio;
      if (corpo?.expirar) ml.acesso = 'expirado';
      return responder(res, 200, { itens: [...ml.itens.values()], notas: ml.notas, renovacoes: ml.renovacoes });
    }
    if (url.pathname.startsWith('/ml/')) {
      const r = url.pathname.replace('/ml', '');
      const erro = (http, message, cause = []) => responder(res, http, { message, error: 'validation_error', status: http, cause });
      if (r === '/oauth/token') {
        const f = mlForm;
        if (f.client_id !== '123456' || f.client_secret !== 'ml-segredo') return erro(400, 'invalid client_id or client_secret');
        if (f.grant_type === 'authorization_code') {
          if (f.code !== 'codigo-ml' || crypto.createHash('sha256').update(f.code_verifier ?? '').digest('base64url') !== ml.desafio) return responder(res, 400, { error: 'invalid_grant', message: 'code_verifier' });
        } else { if (f.refresh_token !== ml.renovacao) return responder(res, 400, { error: 'invalid_grant', message: 'refresh token já usado' }); ml.renovacoes++; }
        ml.acesso = `APP-${++ml.seq}`; ml.renovacao = `TG-${ml.seq}`;
        return responder(res, 200, { access_token: ml.acesso, token_type: 'Bearer', expires_in: 21600, user_id: 777, refresh_token: ml.renovacao });
      }
      if (req.headers.authorization !== `Bearer ${ml.acesso}`) return erro(401, 'invalid access token');
      if (r === '/users/me') return responder(res, 200, { id: 777, nickname: 'ARITANA.TESTE', site_id: 'MLB', tags: ml.tags });
      if (r === '/sites/MLB/domain_discovery/search') return responder(res, 200, [{ domain_id: 'MLB-NECKLACES', domain_name: 'Colares', category_id: 'MLB1434', category_name: 'Colares e Correntes' }]);
      if (r === '/categories/MLB1434') return responder(res, 200, { id: 'MLB1434', name: 'Colares e Correntes', path_from_root: [{ name: 'Joias e Bijuterias' }, { name: 'Colares e Correntes' }] });
      if (r === '/categories/MLB1434/attributes') return responder(res, 200, [
        { id: 'BRAND', name: 'Marca', tags: { required: true }, value_type: 'string' },
        { id: 'MATERIAL', name: 'Material', tags: { required: true }, value_type: 'string', values: [{ id: '101', name: 'Latão' }, { id: '102', name: 'Prata' }] },
        { id: 'GENDER', name: 'Gênero', tags: { required: true }, value_type: 'list', values: [{ id: '1', name: 'Mulher' }, { id: '2', name: 'Homem' }] },
        { id: 'COLOR', name: 'Cor', tags: { allow_variations: true }, value_type: 'string', values: [{ id: '55', name: 'Dourado' }] },
        { id: 'GTIN', name: 'Código universal de produto', tags: { conditional_required: true }, value_type: 'string' },
        { id: 'EMPTY_GTIN_REASON', name: 'Motivo de GTIN vazio', tags: { hidden: true }, value_type: 'list', values: [{ id: '17055160', name: 'O produto não tem código cadastrado' }, { id: '17055161', name: 'Outro motivo' }] },
      ]);
      const conferir = (c) => {
        const causas = [];
        if (c.title) causas.push({ code: 'item.title.invalid', type: 'error', message: 'invalid_fields: title not allowed, family_name required' });
        if (!c.family_name) causas.push({ code: 'item.family_name.required', type: 'error', message: 'family_name is required' });
        if (!c.available_quantity) causas.push({ type: 'error', message: 'available_quantity' });
        if (!c.pictures?.length) causas.push({ type: 'error', message: 'pictures' });
        for (const a of ['BRAND', 'MODEL', 'MATERIAL', 'GENDER', 'SELLER_PACKAGE_WEIGHT']) if (!c.attributes?.some((x) => x.id === a && (x.value_id || x.value_name))) causas.push({ type: 'error', message: `Falta ${a}` });
        if (!c.attributes?.some((x) => x.id === 'GTIN' || x.id === 'EMPTY_GTIN_REASON')) causas.push({ type: 'error', message: 'Falta GTIN ou o motivo' });
        return causas;
      };
      if (req.method === 'POST' && r === '/items/validate') { const c = conferir(corpo); if (c.length) return erro(400, 'Validation error', c); res.writeHead(204); return res.end(); }
      if (req.method === 'POST' && r === '/items') {
        const c = conferir(corpo); if (c.length) return erro(400, 'Validation error', c);
        const i = { ...corpo, id: `MLB90000${++ml.seq}`, seller_id: 777, status: 'active', variations: [], permalink: 'https://produto.mercadolivre.com.br/teste' };
        ml.itens.set(i.id, i); return responder(res, 201, i);
      }
      const it = r.match(/^\/items\/(MLB\d+)(\/description)?$/);
      if (it) {
        const i = ml.itens.get(it[1]); if (!i) return erro(404, 'item não encontrado');
        if (it[2]) { i.descricao = corpo.plain_text; return responder(res, 201, {}); }
        if (req.method === 'PUT') Object.assign(i, corpo);
        return responder(res, 200, i);
      }
      if (r === '/users/777/items/search') return responder(res, 200, { results: [...ml.itens.values()].filter((i) => i.attributes?.some((a) => a.id === 'SELLER_SKU' && a.value_name === url.searchParams.get('seller_sku'))).map((i) => i.id) });
      if (r === '/orders/search') return responder(res, 200, { results: [...ml.pedidos.values()] });
      const bi = r.match(/^\/orders\/billing-info\/MLB\/(\w+)$/); if (bi) return ml.billing.has(bi[1]) ? responder(res, 200, ml.billing.get(bi[1])) : erro(404, 'sem billing');
      const od = r.match(/^\/orders\/(\d+)$/); if (od) return ml.pedidos.has(od[1]) ? responder(res, 200, ml.pedidos.get(od[1])) : erro(404, 'pedido não encontrado');
      const pk = r.match(/^\/packs\/(\d+)$/); if (pk) return responder(res, 200, ml.packs.get(pk[1]) ?? {});
      const nf = r.match(/^\/shipments\/(\d+)\/invoice_data\/$/);
      if (nf && req.method === 'POST') { if (!/xml/.test(req.headers['content-type'] ?? '')) return erro(400, 'content-type'); ml.notas.push(nf[1]); Object.assign(ml.envios.get(nf[1]), { substatus: 'ready_to_print' }); return responder(res, 200, { id: 1 }); }
      const en = r.match(/^\/shipments\/(\d+)$/); if (en) return ml.envios.has(en[1]) ? responder(res, 200, ml.envios.get(en[1])) : erro(404, 'envio');
      if (r === '/shipment_labels') { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end('%PDF-1.4 etiqueta'); }
      return erro(404, `Simulador do ML: ${req.method} ${r}`);
    }

    // ── Focus NFe ──
    if (url.pathname.startsWith('/focus/')) {
      const esperado = 'Basic ' + Buffer.from('token-teste:').toString('base64');
      if (req.headers.authorization !== esperado) return responder(res, 403, { codigo: 'permissao_negada', mensagem: 'Token inválido' });
      const m = url.pathname.match(/^\/focus\/v2\/(nfce|nfe)(?:\/(.+))?$/);
      if (!m) return responder(res, 404, { mensagem: 'não encontrado' });
      const [, modelo, refPath] = m;
      if (req.method === 'POST') {
        const ref = url.searchParams.get('ref');
        const faltando = ['cnpj_emitente', 'natureza_operacao', 'items'].filter((k) => !corpo?.[k]);
        if (faltando.length || corpo.items.some((i) => !i.codigo_ncm || !i.cfop)) return responder(res, 422, { status: 'erro_autorizacao', mensagem_sefaz: `Campos obrigatórios: ${faltando.join(', ') || 'items'}` });
        if (modelo === 'nfce') {
          if (semCsc) { const n = { status: 'erro_autorizacao', mensagem: 'Erro de validação (Código CSC não configurado. Solicite ao suporte técnico.)' }; return responder(res, 422, n); }
          const nota = { status: 'autorizado', numero: String(++seq), serie: '1', chave_nfe: `3226110000000000000065001${String(seq).padStart(9, '0')}`, caminho_danfe: `/notas_fiscais_consumidor/${ref}.html`, caminho_xml_nota_fiscal: `/arquivos/${ref}.xml` };
          notas.set(ref, nota);
          return responder(res, 201, nota);
        }
        notas.set(ref, { status: 'processando_autorizacao' });
        return responder(res, 202, { status: 'processando_autorizacao', ref });
      }
      if (req.method === 'GET' && refPath) {
        const n = notas.get(refPath);
        if (!n) return responder(res, 404, { codigo: 'nao_encontrado' });
        if (n.status === 'processando_autorizacao') Object.assign(n, { status: 'autorizado', numero: String(++seq), serie: '1', chave_nfe: `32261100000000000000550010000000${seq}`, caminho_danfe: `/arquivos/${refPath}.pdf`, caminho_xml_nota_fiscal: `/arquivos/${refPath}.xml` });
        return responder(res, 200, n);
      }
      if (req.method === 'DELETE' && refPath) {
        const n = notas.get(refPath);
        if (!n) return responder(res, 404, {});
        n.status = 'cancelado';
        return responder(res, 200, { status: 'cancelado' });
      }
    }
    responder(res, 404, { mensagem: 'rota do simulador não existe' });
  })
  .listen(3199, () => console.log('simuladores na porta 3199'));

// Apple (APNs): HTTP/2 sem TLS na porta 3198, conferindo o JWT ES256 como a Apple faz.
http2
  .createServer((req, res) => {
    let txt = '';
    req.on('data', (c) => (txt += c));
    req.on('end', () => {
      const tok = String(req.headers.authorization ?? '').replace(/^bearer /, '');
      const [h, c, a] = tok.split('.');
      const valido = h && c && a && crypto.createVerify('SHA256').update(`${h}.${c}`).verify({ key: apnsChaves.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(a, 'base64url'));
      if (!valido) { res.writeHead(403); return res.end(JSON.stringify({ reason: 'InvalidProviderToken' })); }
      const token = req.url.replace('/3/device/', '');
      if (token.startsWith('morto')) { res.writeHead(410); return res.end(JSON.stringify({ reason: 'Unregistered' })); }
      const j = JSON.parse(txt || '{}');
      pushes.push({ via: 'apns', token, topic: req.headers['apns-topic'], titulo: j.aps?.alert?.title, texto: j.aps?.alert?.body, link: j.link });
      res.writeHead(200);
      res.end();
    });
  })
  .listen(3198);
