/**
 * Teste de ponta a ponta do fluxo do consignado, contra a API rodando.
 * Uso: API_URL=http://localhost:3100/api ADMIN_EMAIL=... ADMIN_SENHA=... node --test test/e2e.test.mjs
 * Requer um banco de TESTE com o seed de exemplos (SEED_EXEMPLOS=1).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
/** Texto das instruções enviadas à IA (string ou blocos com cache). */
const sys = (s) => (Array.isArray(s) ? s.map((b) => b.text).join('\n\n') : String(s ?? ''));
const regras = createRequire(import.meta.url)('../../../packages/regras/dist/index.js');

const API = process.env.API_URL ?? 'http://localhost:3100/api';
let token = '';

async function chamar(metodo, rota, corpo) {
  const r = await fetch(API + rota, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const dados = await r.json().catch(() => ({}));
  return { status: r.status, dados };
}
const ok = async (...a) => {
  const r = await chamar(...a);
  assert.ok(r.status < 300, `${a[0]} ${a[1]} → ${r.status} ${JSON.stringify(r.dados)}`);
  return r.dados;
};

const ctx = {};

test('login errado é recusado e rota protegida exige login', async () => {
  const r = await chamar('POST', '/auth/login', { email: process.env.ADMIN_EMAIL, senha: 'errada' });
  assert.equal(r.status, 401);
  assert.equal((await chamar('GET', '/maletas')).status, 401);
});

test('login', async () => {
  const d = await ok('POST', '/auth/login', { email: process.env.ADMIN_EMAIL, senha: process.env.ADMIN_SENHA });
  token = d.token;
  assert.equal(d.usuario.grupo, 'Diretoria');
  // A habilitação (documentos, contrato e aprovação final) tem teste próprio; os demais usam a aprovação direta.
  const h = await ok('GET', '/configuracoes/chave/habilitacao');
  await ok('PUT', '/configuracoes/chave/habilitacao', { ...h, ativo: false });
});

test('regras padrão são as do Jueri; os testes seguintes ligam multa, juros e bloqueio para exercitar os cálculos', async () => {
  const r = await ok('GET', '/configuracoes/regras-consignado');
  assert.equal(r.comissaoAvistaPb, 3000);
  assert.equal(r.comissaoPrazoPb, 3000, 'comissão fixa');
  assert.equal(r.multaAtrasoPb, 0);
  assert.equal(r.jurosMesPb, 0);
  assert.equal(r.diasParaBloquear, 0, 'não bloqueia');
  await ok('PUT', '/configuracoes/regras-consignado', { ...r, comissaoPrazoPb: 2500, multaAtrasoPb: 200, jurosMesPb: 100, diasParaBloquear: 5 });
});

test('cadastro de representante valida CPF e cria', async () => {
  const ruim = await chamar('POST', '/pessoas', { tipo: 'representante', nome: 'Teste CPF', documento: '111.111.111-11' });
  assert.equal(ruim.status, 400);
  assert.ok(ruim.dados.campos.documento);
  const p = await ok('POST', '/pessoas', {
    tipo: 'representante', nome: 'Representante Teste E2E', documento: '390.533.447-05', telefone1: '27999990000', email: 'teste.e2e@exemplo.com',
    cep: '29100000', logradouro: 'Rua das Flores', numero: '10', bairro: 'Centro', estadoCivil: 'solteira', profissao: 'manicure', cidade: 'Vitória', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 100000,
    referencias: [{ nome: 'Referência 1', telefone: '27988887777', relacao: 'vizinha' }],
  });
  ctx.rep = p;
  assert.equal(p.slug, 'representante-teste-e2e');
  const dup = await chamar('POST', '/pessoas', { tipo: 'representante', nome: 'Duplicada', documento: '39053344705' });
  assert.equal(dup.status, 403);
});

test('maleta acima do crédito é bloqueada com o motivo', async () => {
  const locais = await ok('GET', '/estoque/locais');
  ctx.deposito = locais.find((l) => l.tipo === 'deposito');
  const prods = await ok('GET', '/produtos');
  ctx.prods = prods.itens.slice(0, 3);
  const r = await chamar('POST', '/maletas', {
    representanteId: ctx.rep.id, origemId: ctx.deposito.id,
    itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 15 }],
  });
  assert.equal(r.status, 400);
  assert.ok(r.dados.motivos.some((m) => m.includes('crédito')));
});

test('cria maleta: peças saem do depósito e vão para a maleta', async () => {
  const [a, b] = ctx.prods;
  const antes = await ok('GET', `/estoque/rastreio/${a.codigoBarras}`);
  ctx.saldoAntes = antes.porLocal.find((l) => l.tipo === 'deposito').quantidade;
  const m = await ok('POST', '/maletas', {
    representanteId: ctx.rep.id, origemId: ctx.deposito.id,
    dataRetirada: '2026-10-01',
    itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: b.codigoBarras, quantidade: 1 }, { codigoBarras: a.codigoBarras, quantidade: 1 }],
  });
  ctx.maleta = m;
  assert.equal(m.dataLimite, '2026-10-31');
  assert.ok(m.promissoriaId, 'promissória gerada junto com a maleta');
  const det = await ok('GET', `/maletas/${m.id}`);
  assert.equal(det.totais.pecas, 4);
  assert.equal(det.itens.find((i) => i.codigoBarras === a.codigoBarras).enviada, 3, 'leituras repetidas somam');
  const depois = await ok('GET', `/estoque/rastreio/${a.codigoBarras}`);
  assert.equal(depois.porLocal.find((l) => l.tipo === 'deposito').quantidade, ctx.saldoAntes - 3);
  assert.equal(depois.porLocal.find((l) => l.tipo === 'maleta').quantidade, 3);
});

test('busca de peça sem etiqueta: por palavras da descrição (sem acento, em qualquer ordem), com saldo no local e foto', async () => {
  const [a] = ctx.prods;
  const palavras = a.descricao.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter((p) => p.length > 2);
  const termo = palavras.slice(0, 2).reverse().join(' ');
  const r = await ok('GET', `/produtos?${new URLSearchParams({ busca: termo })}`);
  assert.ok(r.itens.some((p) => p.id === a.id), `"${termo}" acha ${a.descricao}`);
  assert.ok(r.itens.every((p) => 'foto' in p), 'a lista traz a foto');
  const local = await ok('GET', `/produtos?${new URLSearchParams({ busca: termo, localId: ctx.deposito.id, comSaldo: '1' })}`);
  assert.ok(local.itens.length && local.itens.every((p) => p.saldoLocal > 0), 'só peças com saldo no local');
  const nada = await ok('GET', `/produtos?${new URLSearchParams({ busca: termo + ' zzqx' })}`);
  assert.equal(nada.itens.length, 0, 'todas as palavras precisam casar');
  const saldos = await ok('GET', `/estoque/saldos?${new URLSearchParams({ busca: termo })}`);
  assert.ok(saldos.some((s) => s.codigoBarras === a.codigoBarras) && saldos.every((s) => 'foto' in s));
});

test('segunda maleta é bloqueada (máximo de 1 aberta)', async () => {
  const r = await chamar('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[2].codigoBarras, quantidade: 1 }] });
  assert.equal(r.status, 400);
});

test('troca no meio do ciclo: inclui e retira peças', async () => {
  await ok('POST', `/maletas/${ctx.maleta.id}/incluir`, { itens: [{ codigoBarras: ctx.prods[2].codigoBarras, quantidade: 1 }] });
  await ok('POST', `/maletas/${ctx.maleta.id}/retirar`, { itens: [{ codigoBarras: ctx.prods[1].codigoBarras, quantidade: 1 }] });
  const det = await ok('GET', `/maletas/${ctx.maleta.id}`);
  assert.equal(det.totais.pecas, 4);
  ctx.det = det;
});

test('link do pedido: representante vê a maleta, confirma e faz pré-baixa', async () => {
  const salvo = token;
  token = '';
  const pub = await ok('GET', `/publico/maletas/${ctx.maleta.linkToken}`);
  assert.equal(pub.itens.length, 2);
  assert.ok(!('custo' in pub.itens[0]), 'link público não mostra custo');
  await ok('POST', `/publico/maletas/${ctx.maleta.linkToken}/recebida`);
  const a = ctx.det.itens.find((i) => i.codigoBarras === ctx.prods[0].codigoBarras);
  await ok('POST', `/publico/maletas/${ctx.maleta.linkToken}/prebaixa`, { itens: [{ produtoId: a.produtoId, vendida: 2 }] });
  assert.equal((await chamar('GET', '/publico/maletas/token-invalido-xxxxxxxxxxxx')).status, 404);
  token = salvo;
});

test('acerto com 10 dias de atraso, parcelado em 2, com peça perdida', async () => {
  const a = ctx.det.itens.find((i) => i.codigoBarras === ctx.prods[0].codigoBarras);
  const c = ctx.det.itens.find((i) => i.codigoBarras === ctx.prods[2].codigoBarras);
  const dados = {
    forma: 'prazo', modalidade: 'presencial', dataAcerto: '2026-11-10', parcelas: 2, primeiroVencimento: new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10), formaPagamento: 'boleto',
    itens: [
      { produtoId: a.produtoId, vendida: 2, devolvida: 1, perdida: 0 },
      { produtoId: c.produtoId, vendida: 0, devolvida: 0, perdida: 1 },
    ],
  };
  const sim = await ok('POST', `/maletas/${ctx.maleta.id}/simular-acerto`, dados);
  const vendido = a.preco * 2;
  const comissao = Math.round(vendido * 0.25);
  const base = vendido - comissao + c.custo;
  assert.equal(sim.resultado.diasAtraso, 10);
  assert.equal(sim.resultado.comissao, comissao);
  assert.equal(sim.resultado.perdidas, c.custo);
  assert.equal(sim.resultado.multa, Math.round(base * 0.02));
  assert.equal(sim.resultado.juros, Math.round((base * 100 * 10) / 300000));
  assert.equal(sim.limiteNovo, 100000, 'com atraso de 10 dias o limite cai para o inicial (R$ 1.500) ou mantém o menor');
  // Atraso combinado: sem multa, sem juros e sem baixar o limite; comissão combinada só para este acerto.
  const simCombinado = await ok('POST', `/maletas/${ctx.maleta.id}/simular-acerto`, { ...dados, dispensarAtraso: true, comissaoPb: 3500 });
  assert.deepEqual([simCombinado.resultado.diasAtraso, simCombinado.resultado.multa, simCombinado.resultado.juros], [0, 0, 0]);
  assert.equal(simCombinado.resultado.comissaoPb, 3500);
  assert.equal(simCombinado.resultado.comissao, Math.round(vendido * 0.35));
  assert.equal(simCombinado.resultado.totalAPagar, vendido - Math.round(vendido * 0.35) + c.custo);
  assert.ok(simCombinado.limiteNovo >= sim.limiteNovo, 'atraso perdoado não derruba o limite');
  // Frete cobrado no acerto: soma no total a pagar.
  const simFrete = await ok('POST', `/maletas/${ctx.maleta.id}/simular-acerto`, { ...dados, frete: 2500 });
  assert.equal(simFrete.resultado.frete, 2500);
  assert.equal(simFrete.resultado.totalAPagar, sim.resultado.totalAPagar + 2500);

  // a simulação não grava nada
  const aindaAberta = await ok('GET', `/maletas/${ctx.maleta.id}`);
  assert.equal(aindaAberta.status, 'aberta');

  const r = await ok('POST', `/maletas/${ctx.maleta.id}/acerto`, dados);
  assert.equal(r.fechou, true);
  assert.equal(r.parcelas.length, 2);
  assert.equal(r.parcelas[0].valor + r.parcelas[1].valor, sim.resultado.totalAPagar);
  ctx.total = sim.resultado.totalAPagar;
  ctx.produtoA = a;
});

test('depois do acerto: estoque, financeiro e maleta conferem', async () => {
  const det = await ok('GET', `/maletas/${ctx.maleta.id}`);
  assert.equal(det.status, 'acertada');
  assert.equal(det.totais.pecas, 0);
  const rast = await ok('GET', `/estoque/rastreio/${ctx.prods[0].codigoBarras}`);
  assert.equal(rast.porLocal.find((l) => l.tipo === 'deposito').quantidade, ctx.saldoAntes - 2, 'só as 2 vendidas saíram do estoque');
  assert.ok(!rast.porLocal.some((l) => l.tipo === 'maleta'), 'nada ficou na maleta');
  const tit = await ok('GET', `/financeiro/titulos?pessoaId=${ctx.rep.id}`);
  assert.equal(tit.itens.length, 2);
  assert.equal(tit.total, ctx.total);
  await ok('POST', `/financeiro/titulos/${tit.itens[0].id}/baixar`, { pagoEm: '2026-11-20' });
  const t2 = await ok('GET', `/financeiro/titulos?pessoaId=${ctx.rep.id}`);
  assert.equal(t2.itens.length, 1);
});

test('envio pelos Correios: dados da etiqueta, aviso do que falta no endereço e rastreio deixa a maleta em trânsito', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[1].codigoBarras, quantidade: 2 }] });
  const c = await ok('GET', `/maletas/${m.id}/correios`);
  assert.equal(c.numero, m.numero);
  assert.equal(c.pecas, 2);
  assert.ok(c.conteudo.length >= 1);
  assert.equal(c.conteudo.reduce((t, g) => t + g.quantidade, 0), 2);
  assert.ok(Array.isArray(c.faltando) && Array.isArray(c.faltandoRemetente));
  assert.equal(c.notaFiscal, null);
  assert.equal((await chamar('POST', `/maletas/${m.id}/envio`, { codigoRastreio: '12' })).status, 400);
  await ok('POST', `/maletas/${m.id}/envio`, { codigoRastreio: 'ab123456789br' });
  const d = await ok('GET', `/maletas/${m.id}`);
  assert.equal(d.codigoRastreio, 'AB123456789BR');
  assert.equal(d.entrega, 'envio');
  assert.equal(d.etapa, 'em_transito');
  const aviso = await ok('GET', `/maletas/${m.id}/aviso?momento=envio`);
  assert.match(aviso.texto, /AB123456789BR/);
  await ok('POST', `/maletas/${m.id}/cancelar`, { motivo: 'teste automático' });
});

test('acerto completo recusa peça sem destino', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[1].codigoBarras, quantidade: 2 }] });
  const det = await ok('GET', `/maletas/${m.id}`);
  const r = await chamar('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', itens: [{ produtoId: det.itens[0].produtoId, vendida: 1, devolvida: 0, perdida: 0 }] });
  assert.equal(r.status, 400);
  assert.match(r.dados.mensagem, /sem destino/);
  await ok('POST', `/maletas/${m.id}/cancelar`, { motivo: 'teste automático' });
  const c = await ok('GET', `/maletas/${m.id}`);
  assert.equal(c.status, 'cancelada');
});

test('conferência da maleta: saída (tira o que faltou) e volta com pré-baixa (o acerto cobra ou deixa pendente), com quem conferiu e observação', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 3 }, { codigoBarras: ctx.prods[1].codigoBarras, quantidade: 2 }] });
  const det = await ok('GET', `/maletas/${m.id}`);
  const [a, b] = [det.itens.find((i) => i.codigoBarras === ctx.prods[0].codigoBarras), det.itens.find((i) => i.codigoBarras === ctx.prods[1].codigoBarras)];
  assert.equal((await chamar('POST', `/maletas/${m.id}/conferencia`, { tipo: 'saida', itens: [], tratamento: 'cobrar' })).status, 400, 'na saída não se cobra');
  // Saída: só 2 das 3 peças A foram para a maleta; um código estranho sobrou.
  const s1 = await ok('POST', `/maletas/${m.id}/conferencia`, { tipo: 'saida', itens: [{ produtoId: a.produtoId, conferido: 2 }, { produtoId: b.produtoId, conferido: 2 }], sobras: [{ codigo: 'XYZ-999', quantidade: 1 }], observacao: 'Faltou um anel no estoque', tratamento: 'retirar' });
  assert.deepEqual([s1.esperadas, s1.conferidas, s1.faltando, s1.tratamento], [5, 4, 1, 'retirar']);
  const depois = await ok('GET', `/maletas/${m.id}`);
  assert.equal(depois.itens.find((i) => i.produtoId === a.produtoId).naMaleta, 2, 'o que faltou saiu da maleta');
  const cs = depois.conferencias[0];
  assert.equal(cs.conferidoPor, 'Administrador');
  assert.equal(cs.observacao, 'Faltou um anel no estoque');
  assert.deepEqual(cs.sobras, [{ codigo: 'XYZ-999', descricao: null, quantidade: 1 }]);
  // Volta com pré-baixa: disse que vendeu 1 A e devolve 1 A e 2 B; só voltaram 1 A e 1 B.
  await ok('POST', `/maletas/${m.id}/prebaixa`, { itens: [{ produtoId: a.produtoId, vendida: 1, devolvida: 1 }, { produtoId: b.produtoId, vendida: 0, devolvida: 2 }] });
  const v = await ok('POST', `/maletas/${m.id}/conferencia`, { tipo: 'volta', itens: [{ produtoId: a.produtoId, conferido: 1 }, { produtoId: b.produtoId, conferido: 1 }], tratamento: 'cobrar' });
  assert.deepEqual([v.esperadas, v.conferidas, v.faltando, v.tratamento], [3, 2, 1, 'cobrar']);
  // O acerto com a peça que faltou como perdida (cobrada pelo custo).
  await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', modalidade: 'presencial', parcial: false, itens: [{ produtoId: a.produtoId, vendida: 1, devolvida: 1, perdida: 0 }, { produtoId: b.produtoId, vendida: 0, devolvida: 1, perdida: 1 }], parcelas: 1, formaPagamento: 'pix', pagoAgora: true, usarCredito: false });
  const fim = await ok('GET', `/maletas/${m.id}`);
  assert.equal(fim.status, 'acertada');
  assert.equal(fim.conferencias.length, 2);
  assert.equal((await chamar('POST', `/maletas/${m.id}/conferencia`, { tipo: 'volta', itens: [] })).status, 400, 'maleta acertada não confere mais');
  // Pedido detalhado (termo de entrega, como o do Jueri): só as vendidas, com totais e forma de pagamento.
  const termo = await ok('GET', `/maletas/${m.id}/termo`);
  assert.equal(termo.pedido.status, 'acertada');
  assert.ok(termo.pedido.baixadoEm);
  assert.deepEqual(termo.itens.map((i) => i.quantidade), [1]);
  assert.equal(termo.totais.quantidadeVendida, 1);
  assert.equal(termo.totais.valorVendido, termo.itens[0].preco);
  assert.ok(termo.totais.acrescimo > 0, 'a peça perdida entra como acréscimo');
  assert.equal(termo.pagamentos.length, 1);
  // Estorno parcial: a peça marcada como devolvida (na verdade vendida) volta para a maleta; o acerto lançado fica.
  const credAntes = (await ok('GET', `/pessoas/${ctx.rep.id}/creditos`)).saldo;
  assert.equal((await chamar('POST', `/maletas/${m.id}/estornar-parcial`, { motivo: 'teste', itens: [{ produtoId: a.produtoId, vendida: 0, devolvida: 5, perdida: 0 }] })).status, 400, 'não estorna mais do que foi lançado');
  const ep = await ok('POST', `/maletas/${m.id}/estornar-parcial`, { motivo: 'Ela vendeu a peça que marcamos como devolvida', itens: [{ produtoId: a.produtoId, vendida: 1, devolvida: 1, perdida: 0 }] });
  assert.equal(ep.pecas, 2);
  assert.ok(ep.credito > 0 && ep.credito < a.preco, 'o que ela pagou pela vendida (sem a comissão) vira crédito');
  assert.equal((await ok('GET', `/pessoas/${ctx.rep.id}/creditos`)).saldo, credAntes + ep.credito);
  const reab = await ok('GET', `/maletas/${m.id}`);
  assert.equal(reab.status, 'aberta');
  assert.equal(reab.itens.find((i) => i.produtoId === a.produtoId).naMaleta, 2, 'as duas peças voltaram para a maleta');
  assert.equal(reab.parcelasAcerto.length, 1, 'a parcela do primeiro acerto continua');
  // Acerto do que faltou: vende as duas, usando o crédito.
  await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', modalidade: 'presencial', parcial: false, itens: [{ produtoId: a.produtoId, vendida: 2, devolvida: 0, perdida: 0 }], parcelas: 1, formaPagamento: 'pix', pagoAgora: true, usarCredito: true });
  assert.equal((await ok('GET', `/maletas/${m.id}`)).status, 'acertada');
});

test('acerto com mais de uma forma de pagamento: cada forma vira suas parcelas', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 2 }] });
  const det = await ok('GET', `/maletas/${m.id}`);
  const a = det.itens.find((i) => i.codigoBarras === ctx.prods[0].codigoBarras);
  const base = { forma: 'prazo', modalidade: 'presencial', parcial: false, itens: [{ produtoId: a.produtoId, vendida: 2, devolvida: 0, perdida: 0 }], parcelas: 1, formaPagamento: 'pix', pagoAgora: false, usarCredito: false };
  const sim = await ok('POST', `/maletas/${m.id}/simular-acerto`, base);
  const total = sim.resultado.totalAPagar;
  assert.ok(total > 200);
  const errado = await chamar('POST', `/maletas/${m.id}/acerto`, { ...base, pagamentos: [{ formaPagamento: 'pix', valor: 100, parcelas: 1, pagoAgora: true }, { formaPagamento: 'dinheiro', valor: 100, parcelas: 1 }] });
  assert.equal(errado.status, 400, 'soma diferente do total é recusada');
  const ac = await ok('POST', `/maletas/${m.id}/acerto`, { ...base, pagamentos: [{ formaPagamento: 'pix', valor: 100, parcelas: 1, pagoAgora: true }, { formaPagamento: 'dinheiro', valor: total - 100, parcelas: 2 }] });
  const tits = (await ok('GET', `/maletas/${m.id}`)).parcelasAcerto.filter((t) => t.acertoId === ac.acerto.id);
  assert.equal(tits.length, 3);
  assert.equal(tits.reduce((s2, t) => s2 + t.valor, 0), total);
  const pix = tits.filter((t) => t.formaPagamento === 'pix');
  assert.equal(pix.length, 1);
  assert.equal(pix[0].status, 'pago');
  assert.ok(tits.filter((t) => t.formaPagamento === 'dinheiro').every((t) => t.status === 'aberto' && /Dinheiro \(\d\/2\)/.test(t.descricao)));
});

test('estorno parcial com o acerto ainda não pago: refaz a conta e baixa a parcela (sem virar crédito), no acerto em que a peça foi vendida', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 2 }, { codigoBarras: ctx.prods[1].codigoBarras, quantidade: 1 }] });
  const det = await ok('GET', `/maletas/${m.id}`);
  const [a, b] = [det.itens.find((i) => i.codigoBarras === ctx.prods[0].codigoBarras), det.itens.find((i) => i.codigoBarras === ctx.prods[1].codigoBarras)];
  const ac = await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', modalidade: 'presencial', parcial: false, itens: [{ produtoId: a.produtoId, vendida: 2, devolvida: 0, perdida: 0 }, { produtoId: b.produtoId, vendida: 1, devolvida: 0, perdida: 0 }], parcelas: 1, formaPagamento: 'pix', pagoAgora: false, usarCredito: false });
  const pb = ac.resultado.comissaoPb;
  const credAntes = (await ok('GET', `/pessoas/${ctx.rep.id}/creditos`)).saldo;
  // 1º estorno: uma peça A não foi vendida.
  const e1 = await ok('POST', `/maletas/${m.id}/estornar-parcial`, { motivo: 'teste', itens: [{ produtoId: a.produtoId, vendida: 1, devolvida: 0, perdida: 0 }] });
  assert.equal(e1.credito, 0, 'acerto não pago: nada vira crédito');
  assert.ok(e1.parcelaReduzida > 0);
  // Ela devolve a peça (acerto só de devolução, valor zero).
  await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', modalidade: 'presencial', parcial: false, itens: [{ produtoId: a.produtoId, vendida: 0, devolvida: 1, perdida: 0 }], parcelas: 1, formaPagamento: 'pix', pagoAgora: false, usarCredito: false });
  // 2º estorno: a peça B também não foi vendida. Tem de sair do primeiro acerto, não do de devolução.
  const e2 = await ok('POST', `/maletas/${m.id}/estornar-parcial`, { motivo: 'teste', itens: [{ produtoId: b.produtoId, vendida: 1, devolvida: 0, perdida: 0 }] });
  assert.equal(e2.credito, 0);
  await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', modalidade: 'presencial', parcial: false, itens: [{ produtoId: b.produtoId, vendida: 0, devolvida: 1, perdida: 0 }], parcelas: 1, formaPagamento: 'pix', pagoAgora: false, usarCredito: false });
  assert.equal((await ok('GET', `/pessoas/${ctx.rep.id}/creditos`)).saldo, credAntes, 'nenhum crédito parado');
  const vendido = a.preco;
  const comissao = Math.round((vendido * pb) / 10000);
  const termo = await ok('GET', `/maletas/${m.id}/termo`);
  assert.equal(termo.totais.valorVendido, vendido);
  assert.equal(termo.totais.comissao, comissao, 'comissão do termo sobre o que ficou vendido');
  assert.equal(termo.totais.valorAPagar, vendido - comissao);
  const fim = await ok('GET', `/maletas/${m.id}`);
  assert.deepEqual(fim.parcelasAcerto.filter((p) => p.status === 'aberto').map((p) => p.valor), [vendido - comissao], 'a parcela em aberto já é o valor certo');
});

test('alterar a maleta: trocar a consignatária (crédito e promissória) e mudar a data do acerto (gerência direto, os outros pedem autorização)', async () => {
  const cpf = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  const nova = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Nova Consignataria Teste', documento: cpf(772000011), telefone1: '27997720011', cidade: 'Serra', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 100000 });
  const pouca = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Pouco Credito Teste', documento: cpf(772000022), telefone1: '27997720022', cidade: 'Serra', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 100 });
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }] });
  const antes = await ok('GET', `/maletas/${m.id}`);
  // Troca de consignatária: sem motivo não vai; sem crédito não vai; para a mesma não vai.
  assert.equal((await chamar('POST', `/maletas/${m.id}/consignataria`, { representanteId: nova.id, motivo: '' })).status, 400);
  const semCredito = await chamar('POST', `/maletas/${m.id}/consignataria`, { representanteId: pouca.id, motivo: 'teste de crédito' });
  assert.equal(semCredito.status, 400);
  assert.match(semCredito.dados.mensagem, /não pode ficar com esta maleta/);
  assert.equal((await chamar('POST', `/maletas/${m.id}/consignataria`, { representanteId: ctx.rep.id, motivo: 'mesma' })).status, 400);
  // A tela mostra antes o que impede, para o botão não ficar travado sem explicação.
  const pPouca = await ok('GET', `/maletas/${m.id}/consignataria/previa?representanteId=${pouca.id}`);
  assert.ok(pPouca.motivos.some((x) => /crédito livre/.test(x)));
  assert.deepEqual([pPouca.impedimentos, pPouca.podeLiberar], [[], true]);
  const pMesma = await ok('GET', `/maletas/${m.id}/consignataria/previa?representanteId=${ctx.rep.id}`);
  assert.ok(pMesma.impedimentos.some((x) => /já é desta/.test(x)));
  const pNova = await ok('GET', `/maletas/${m.id}/consignataria/previa?representanteId=${nova.id}`);
  assert.deepEqual([pNova.impedimentos, pNova.motivos], [[], []]);
  await ok('POST', `/maletas/${m.id}/consignataria`, { representanteId: nova.id, motivo: 'A consultora viajou' });
  const depois = await ok('GET', `/maletas/${m.id}`);
  assert.equal(depois.representanteId, nova.id);
  assert.equal(depois.representante, 'Nova Consignataria Teste');
  assert.notEqual(depois.linkToken, antes.linkToken, 'a anterior perde o link do pedido');
  assert.match(depois.observacaoInterna, /Consignatária trocada de Representante Teste E2E para Nova Consignataria Teste/);
  assert.ok(depois.documentos.every((d) => d.status !== 'cancelado'), 'documentos da anterior saem da tela');
  // Data do acerto pela gerência (admin): muda na hora.
  const novaData = new Date(Date.parse(depois.dataLimite) + 5 * 86400_000).toISOString().slice(0, 10);
  assert.equal((await ok('POST', `/maletas/${m.id}/data-acerto`, { dataLimite: novaData, motivo: 'combinado' })).aplicada, true);
  assert.equal((await ok('GET', `/maletas/${m.id}`)).dataLimite, novaData);
  // Pessoa comum (Maletas sem "excluir"): vira pedido; a gerência autoriza.
  const g = await ok('POST', '/grupos', { nome: 'Atendimento maletas teste', permissoes: { maletas: ['ver', 'criar', 'editar'] } });
  const u = await ok('POST', '/usuarios', { nome: 'Atendente Maletas Teste', email: 'atend.maletas@aritana.local', grupoId: g.id });
  const admin = token;
  token = (await ok('POST', '/auth/login', { email: 'atend.maletas@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'AtendMaletas2026x' });
  const outraData = new Date(Date.parse(novaData) + 3 * 86400_000).toISOString().slice(0, 10);
  const pedido = await ok('POST', `/maletas/${m.id}/data-acerto`, { dataLimite: outraData, motivo: 'consultora pediu mais prazo' });
  assert.equal(pedido.aplicada, false);
  assert.equal((await ok('GET', `/maletas/${m.id}`)).dataLimite, novaData, 'sem autorização, a data não muda');
  assert.equal((await chamar('POST', `/maletas/solicitacoes/${pedido.solicitacaoId}/decidir`, { aprovar: true })).status, 403, 'quem pediu não autoriza');
  token = admin;
  const pend = await ok('GET', '/maletas/solicitacoes');
  const s = pend.find((x) => x.id === pedido.solicitacaoId);
  assert.deepEqual([s.dados.para, s.pedidoPor, s.motivo], [outraData, 'Atendente Maletas Teste', 'consultora pediu mais prazo']);
  await ok('POST', `/maletas/solicitacoes/${s.id}/decidir`, { aprovar: true });
  assert.equal((await ok('GET', `/maletas/${m.id}`)).dataLimite, outraData);
  assert.equal((await chamar('POST', `/maletas/solicitacoes/${s.id}/decidir`, { aprovar: true })).status, 400, 'não decide duas vezes');
  assert.ok(!(await ok('GET', '/maletas/solicitacoes')).some((x) => x.id === s.id));
  await ok('POST', `/maletas/${m.id}/cancelar`, { motivo: 'fim do teste' });
});

test('painel Início responde com os indicadores', async () => {
  const d = await ok('GET', '/painel/inicio');
  assert.ok(typeof d.maletas.abertas === 'number');
  assert.ok(d.mes.acertos >= 1);
});

// ───────────── Semana 2 ─────────────

test('promissória da maleta traz valor por extenso e dados da representante', async () => {
  const doc = await ok('GET', `/documentos/${ctx.maleta.promissoriaId}`);
  assert.equal(doc.tipo, 'promissoria');
  assert.match(doc.conteudo, /Maleta|maleta nº/);
  assert.match(doc.conteudo, /reais/);
  assert.match(doc.conteudo, /390\.533\.447-05/);
  assert.equal(doc.hash.length, 64);
  assert.match(doc.conteudo, /PEDIDO \(parte integrante[\s\S]*PEDIDO Nº \d+[\s\S]*logo abaixo deste documento/, 'o pedido vai junto na promissória (uma assinatura para os dois)');
  assert.doesNotMatch(doc.conteudo, /• \d+x /, 'as peças não vão listadas no texto, só na grade de fotos');
});

test('contrato: geração, código por e-mail e assinatura com evidências', async () => {
  // Sem endereço, telefone e e-mail da Aritana o contrato não sai com buraco.
  const matriz = (await ok('GET', '/empresas')).find((e) => e.tipo === 'matriz');
  await ok('PATCH', `/empresas/${matriz.id}`, { endereco: null, telefone: null, email: null });
  const semEmpresa = await chamar('POST', '/documentos', { pessoaId: ctx.rep.id, tipo: 'contrato' });
  assert.equal(semEmpresa.status, 400);
  assert.match(semEmpresa.dados.mensagem, /Configurações › Empresas/);
  await ok('PATCH', `/empresas/${matriz.id}`, { cnpj: matriz.cnpj ?? '58577837000188', endereco: 'Avenida Beira Mar, 1566, Praia do Morro, Guarapari/ES, CEP 29216-010', telefone: '(27) 99999-0000', email: 'contato@aritana.com.br' });
  const doc = await ok('POST', '/documentos', { pessoaId: ctx.rep.id, tipo: 'contrato' });
  assert.ok(doc.conteudo.includes('Avenida Beira Mar, 1566') && !doc.conteudo.includes('__________'), 'endereço da Aritana no contrato');
  assert.match(doc.conteudo, /^CONTRATO ESTIMATÓRIO PARA VENDAS EM CONSIGNAÇÃO/, 'o contrato instalado é o da Aritana');
  assert.match(doc.conteudo, /Cláusula 20ª/);
  assert.ok(!doc.conteudo.includes('{{'), 'nenhuma variável sobrando');
  const salvo = token;
  token = '';
  const pub = await ok('GET', `/publico/documentos/${doc.token}`);
  assert.equal(pub.status, 'pendente');
  assert.equal(pub.emailMascarado, 'te***@exemplo.com');
  const c = await ok('POST', `/publico/documentos/${doc.token}/codigo`);
  assert.match(c.codigoDev, /^\d{6}$/);
  const repetido = await chamar('POST', `/publico/documentos/${doc.token}/codigo`);
  assert.equal(repetido.status, 400, 'não deixa pedir código em sequência');
  const errado = await chamar('POST', `/publico/documentos/${doc.token}/assinar`, { codigo: c.codigoDev === '000000' ? '111111' : '000000', nome: 'Representante Teste E2E', cpf: '39053344705', aceite: true });
  assert.equal(errado.status, 400);
  assert.match(errado.dados.mensagem, /incorreto/);
  const nomeErrado = await chamar('POST', `/publico/documentos/${doc.token}/assinar`, { codigo: c.codigoDev, nome: 'Outra Pessoa', cpf: '39053344705', aceite: true });
  assert.match(nomeErrado.dados.mensagem, /nome completo/);
  const cpfErrado = await chamar('POST', `/publico/documentos/${doc.token}/assinar`, { codigo: c.codigoDev, nome: 'representante teste e2e', cpf: '52998224725', aceite: true });
  assert.match(cpfErrado.dados.mensagem, /CPF/);
  const ass = await ok('POST', `/publico/documentos/${doc.token}/assinar`, { codigo: c.codigoDev, nome: 'representante teste E2E', cpf: '390.533.447-05', aceite: true });
  assert.equal(ass.hash, doc.hash);
  const de_novo = await chamar('POST', `/publico/documentos/${doc.token}/assinar`, { codigo: c.codigoDev, nome: 'Representante Teste E2E', cpf: '39053344705', aceite: true });
  assert.equal(de_novo.status, 400);
  token = salvo;
  const final = await ok('GET', `/documentos/${doc.id}`);
  assert.equal(final.status, 'assinado');
  assert.ok(final.ip && final.assinadoEm && final.userAgent !== undefined);
  assert.ok(!('codigoHash' in final), 'hash do código nunca sai da API');
});

test('modelo com variável desconhecida é recusado', async () => {
  const r = await chamar('POST', '/documentos/modelos', { tipo: 'aditivo', titulo: 'Aditivo', conteudo: 'Texto do aditivo com {{variavel_que_nao_existe}} e mais texto.' });
  assert.equal(r.status, 400);
  assert.match(r.dados.campos.conteudo, /variavel_que_nao_existe/);
});

test('catálogo público mostra as peças da maleta, sem custo', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }] });
  ctx.maleta3 = m;
  const salvo = token;
  token = '';
  const cat = await ok('GET', '/publico/catalogo/representante-teste-e2e');
  token = salvo;
  assert.equal(cat.pecas.filter((p) => p.origem === 'maleta').length, 1, 'a da maleta é a pronta entrega; as liberadas da matriz vêm junto');
  assert.ok(!('custo' in cat.pecas[0]));
  assert.ok(!('documento' in cat.representante) && !('id' in cat.representante));
  assert.equal((await chamar('GET', '/publico/catalogo/nao-existe')).status, 404);
  token = salvo;
});

test('nível com comissão própria muda a conta do acerto', async () => {
  const n = await ok('POST', '/niveis', { nome: 'Diamante E2E', ordem: 9, metaMensal: 0, comissaoAvistaPb: 4000, comissaoPrazoPb: 3500 });
  await ok('PATCH', `/pessoas/${ctx.rep.id}`, { nivelId: n.id });
  const det = await ok('GET', `/maletas/${ctx.maleta3.id}`);
  const sim = await ok('POST', `/maletas/${ctx.maleta3.id}/simular-acerto`, { forma: 'avista', itens: [{ produtoId: det.itens[0].produtoId, vendida: 1, devolvida: 0, perdida: 0 }] });
  assert.equal(sim.resultado.comissaoPb, 4000);
  await ok('POST', `/maletas/${ctx.maleta3.id}/cancelar`, { motivo: 'fim do teste' });
});

test('usuário do Financeiro: senha provisória e permissões por módulo', async () => {
  const grupos = await ok('GET', '/grupos');
  const fin = grupos.find((g) => g.nome === 'Financeiro');
  const u = await ok('POST', '/usuarios', { nome: 'Financeiro Teste', email: 'fin.teste@aritana.local', grupoId: fin.id });
  assert.ok(u.senhaProvisoria.length >= 10);
  const salvo = token;
  const login = await ok('POST', '/auth/login', { email: 'fin.teste@aritana.local', senha: u.senhaProvisoria });
  token = login.token;
  assert.equal(login.trocarSenha, true);
  const bloq = await chamar('GET', '/financeiro/titulos');
  assert.equal(bloq.status, 403, 'senha provisória bloqueia até trocar');
  assert.equal(bloq.dados.trocarSenha, true);
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaDoFinanceiro2026' });
  ctx.finId = u.id;
  ctx.finToken = token;
  await ok('GET', '/financeiro/titulos');
  assert.equal((await chamar('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: 'x', quantidade: 1 }] })).status, 403);
  assert.equal((await chamar('GET', '/usuarios')).status, 403);
  token = salvo;
});

test('Assertiva sem credenciais avisa em vez de falhar', async () => {
  const r = await chamar('GET', '/integracoes/assertiva/cpf/39053344705');
  assert.equal(r.status, 503);
  assert.match(r.dados.mensagem, /credenciais/);
  const st = await ok('GET', '/integracoes/status');
  assert.equal(st.find((i) => i.chave === 'assertiva').ligada, false);
});

// ───────────── Semana 3 ─────────────

const SIM = 'http://localhost:3199';
/** Envio em massa a qualquer hora, com 1 segundo entre as mensagens (o mínimo do teste). */
const LIBERADO = { envioIntervaloMinS: 1, envioIntervaloMaxS: 1, envioInicio: '00:00', envioFim: '24:00', envioDias: [0, 1, 2, 3, 4, 5, 6] };
const recebidos = async () => (await fetch(SIM + '/__recebidos')).json();

test('empresas com CNPJ para as notas', async () => {
  const emps = await ok('GET', '/empresas');
  for (const e of emps) await ok('PATCH', `/empresas/${e.id}`, { razaoSocial: `${e.nome} Ltda`, cnpj: '11.222.333/0001-81', cidade: 'Vitória', uf: 'ES' });
  const ruim = await chamar('PATCH', `/empresas/${emps[0].id}`, { cnpj: '11.111.111/1111-11' });
  assert.equal(ruim.status, 400);
});

test('caixa da loja: abrir uma vez só', async () => {
  const locais = await ok('GET', '/estoque/locais');
  ctx.loja = locais.find((l) => l.tipo === 'loja');
  const c = await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 10000 });
  ctx.caixa = c;
  assert.equal((await chamar('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 0 })).status, 400);
  const atual = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  assert.equal(atual.porForma.dinheiro, 10000);
});

test('venda no balcão com desconto, dinheiro com troco e Pix', async () => {
  const prods = (await ok('GET', '/produtos')).itens;
  ctx.pv = prods.slice(10, 13);
  const [a, b] = ctx.pv;
  const antesA = (await ok('GET', `/estoque/rastreio/${a.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade;
  const subtotal = a.preco * 2 + b.preco;
  const desconto = Math.round(subtotal * 0.05);
  const total = subtotal - desconto;
  const pix = 5000;
  const v = await ok('POST', '/vendas', {
    localId: ctx.loja.id, tipo: 'balcao', descontoTotal: desconto,
    itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }, { codigoBarras: b.codigoBarras, quantidade: 1 }, { codigoBarras: a.codigoBarras, quantidade: 1 }],
    pagamentos: [{ forma: 'pix', valor: pix }, { forma: 'dinheiro', valor: total - pix + 1000 }],
  });
  assert.equal(v.total, total);
  assert.equal(v.troco, 1000);
  ctx.venda1 = v;
  const depois = (await ok('GET', `/estoque/rastreio/${a.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade;
  assert.equal(depois, antesA - 2, 'leituras repetidas somam e baixam do estoque da loja');
  const caixa = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  assert.equal(caixa.porForma.dinheiro, 10000 + total - pix, 'caixa recebe o dinheiro líquido do troco');
  assert.equal(caixa.porForma.pix, pix);
});

test('financeiro: vendas por forma de pagamento, para onde foi cada valor e conta do dinheiro/Pix', async () => {
  const r = await ok('GET', '/financeiro/vendas-por-forma');
  const loja = r.locais.find((l) => l.id === ctx.loja.id);
  assert.ok(loja, 'a loja aparece com as vendas de hoje');
  assert.ok(loja.formas.dinheiro > 0 && loja.formas.pix > 0, 'separa dinheiro e Pix');
  assert.ok(loja.caixas.some((c) => c.status === 'aberto' && c.dinheiroNaGaveta > 0), 'mostra o dinheiro na gaveta do caixa aberto');
  // Escolhe a conta do Pix e coloca as vendas antigas sem conta nela.
  const daEmpresa = [await ok('POST', '/financeiro/contas', { empresaId: ctx.loja.empresaId, nome: 'Conta das vendas (teste)', tipo: 'banco' })];
  await ok('PUT', '/financeiro/contas-venda', { [ctx.loja.empresaId]: { pix: daEmpresa[0].id, dinheiro: daEmpresa[0].id } });
  const ap = await ok('POST', '/financeiro/contas-venda/aplicar', {});
  assert.ok(ap.feitos >= 1);
  const depois = (await ok('GET', '/financeiro/vendas-por-forma')).locais.find((l) => l.id === ctx.loja.id);
  assert.ok(depois.destinos.filter((x) => x.forma === 'pix').every((x) => x.texto.includes(daEmpresa[0].nome)), 'Pix na conta escolhida');
  assert.equal((await chamar('PUT', '/financeiro/contas-venda', { [ctx.loja.empresaId]: { pix: '00000000-0000-4000-8000-000000000000' } })).status, 400);
  await ok('PUT', '/financeiro/contas-venda', {});
});

test('freelancer: cadastro com Pix, venda marcada com ela e filtros por vendedor, loja e freelancer', async () => {
  assert.equal((await chamar('POST', '/freelancers', { nome: 'X' })).status, 400);
  const fr = await ok('POST', '/freelancers', { nome: 'Freelancer Feira Teste', cpf: '123.456.789-09', telefone: '(27) 99888-7766', tipoChavePix: 'cpf', chavePix: '12345678909', banco: 'Nubank' });
  assert.equal(fr.cpf, '12345678909');
  const [a] = ctx.pv;
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, freelancerId: fr.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco }] });
  assert.equal((await ok('GET', `/vendas/${v.id}`)).freelancer, 'Freelancer Feira Teste');
  const filtros = await ok('GET', '/vendas/filtros');
  assert.ok(filtros.freelancers.some((x) => x.id === fr.id) && filtros.locais.some((l) => l.id === ctx.loja.id) && filtros.vendedores.length);
  const daFree = await ok('GET', `/vendas?freelancerId=${fr.id}`);
  assert.deepEqual(daFree.itens.map((x) => x.id), [v.id]);
  const eu = filtros.vendedores[0].id;
  assert.ok((await ok('GET', `/vendas?vendedorId=${eu}&localId=${ctx.loja.id}`)).itens.every((x) => x.local));
  await ok('PATCH', `/freelancers/${fr.id}`, { ativo: false });
  assert.equal((await chamar('POST', '/vendas', { localId: ctx.loja.id, freelancerId: fr.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco }] })).status, 400, 'inativa não entra na venda');
  assert.ok(!(await ok('GET', '/freelancers?ativos=1')).some((x) => x.id === fr.id));
  // Vendedor(a) escolhido(a) na venda e quem lançou; cadastro rápido; troca depois; data corrigida; Pix com conta e bandeira.
  const vs = await ok('GET', '/vendas/vendedores');
  assert.ok(vs.equipe.length >= 1);
  const rapida = await ok('POST', '/vendas/vendedores', { nome: 'Vendedora da Feira', telefone: '(27) 99111-2222' });
  const conta = await ok('POST', '/financeiro/contas', { empresaId: ctx.loja.empresaId, nome: 'Conta Pix teste', tipo: 'carteira' });
  const v2 = await ok('POST', '/vendas', { localId: ctx.loja.id, freelancerId: rapida.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: 1000, contaId: conta.id }, { forma: 'credito', valor: a.preco - 1000, maquininha: 'Stone', bandeira: 'Elo', parcelas: 2 }] });
  const d2 = await ok('GET', `/vendas/${v2.id}`);
  assert.equal(d2.vendedor, 'Vendedora da Feira');
  assert.ok(d2.cadastradoPor, 'quem lançou fica registrado');
  assert.equal(d2.pagamentos.find((p) => p.forma === 'pix').contaId, conta.id);
  assert.equal(d2.pagamentos.find((p) => p.forma === 'credito').bandeira, 'Elo');
  const pv = (await ok('GET', '/financeiro/vendas-por-forma')).locais.find((l) => l.id === ctx.loja.id);
  assert.ok(pv.destinos.some((x) => x.forma === 'pix' && x.texto.includes('Conta Pix teste')), 'Pix caiu na conta escolhida');
  await ok('PATCH', `/vendas/${v2.id}/vendedor`, { vendedorId: vs.equipe[0].id });
  const lista = (await ok('GET', `/vendas?vendedorId=${vs.equipe[0].id}`)).itens.find((x) => x.id === v2.id);
  assert.ok(lista && lista.cadastradoPor && !lista.freelancerId);
  assert.equal((await chamar('PATCH', `/vendas/${v2.id}/vendedor`, {})).status, 400);
  const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10);
  const td = await ok('PATCH', `/vendas/${v2.id}/data`, { data: ontem, motivo: 'venda da feira de ontem' });
  assert.equal(td.para, ontem);
  assert.equal(new Date(new Date((await ok('GET', `/vendas/${v2.id}`)).criadoEm).getTime() - 3 * 3600_000).toISOString().slice(0, 10), ontem);
  assert.equal((await chamar('PATCH', `/vendas/${v2.id}/data`, { data: '2999-01-01', motivo: 'futuro' })).status, 400);
  await ok('PATCH', `/vendas/${v2.id}/vendedor`, { freelancerId: rapida.id });
  const mes = ontem.slice(0, 7);
  const com = await ok('GET', `/comissoes?mes=${mes}`);
  assert.ok(com.linhas.some((l) => l.tipo === 'freelancer' && l.detalhes.freelancerId === rapida.id && l.valor > 0), 'comissão da freelancer');
  await ok('PATCH', `/vendas/${v2.id}/data`, { data: new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10), motivo: 'volta para hoje' });
  await ok('POST', `/vendas/${v2.id}/cancelar`, { motivo: 'teste de vendedor' });
  await ok('POST', `/vendas/${v.id}/cancelar`, { motivo: 'teste de freelancer' });
});

test('catálogo: páginas de 50 a todas, filtros das colunas no servidor e faixa de preço', async () => {
  const [a] = ctx.pv;
  const todos = await ok('GET', '/produtos?porPagina=todas');
  assert.equal(todos.itens.length, todos.total, 'todas: vem a lista inteira');
  assert.equal((await ok('GET', '/produtos?porPagina=100')).porPagina, 100);
  assert.equal((await ok('GET', '/produtos?porPagina=999')).porPagina, 50, 'valor estranho volta para 50');
  const porRef = await ok('GET', `/produtos?fRef=${encodeURIComponent(a.referencia ?? a.codigoBarras)}`);
  assert.ok(porRef.itens.some((x) => x.id === a.id));
  const porCod = await ok('GET', `/produtos?fCodigo=${a.codigoBarras}`);
  assert.ok(porCod.itens.every((x) => x.codigoBarras.includes(a.codigoBarras)) && porCod.total >= 1);
  const reais = (c) => String(c / 100).replace('.', ',');
  const faixa = await ok('GET', `/produtos?precoMin=${reais(a.preco)}&precoMax=${reais(a.preco)}&porPagina=todas`);
  assert.ok(faixa.itens.length >= 1 && faixa.itens.every((x) => x.preco === a.preco), 'faixa de preço');
  assert.ok((await ok('GET', `/produtos?precoMin=${reais(a.preco + 1)}&porPagina=todas`)).itens.every((x) => x.preco > a.preco));
});

test('venda recusada: falta pagamento, troco sem dinheiro e desconto acima do limite', async () => {
  const [a] = ctx.pv;
  const falta = await chamar('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco - 1 }] });
  assert.match(falta.dados.mensagem, /Falta receber/);
  const troco = await chamar('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'debito', valor: a.preco + 500 }] });
  assert.match(troco.dados.mensagem, /troco/);
  // Sem saldo: recusa, a não ser que confirme "vender mesmo sem estoque" (o saldo fica negativo até o inventário).
  const semSaldo = await chamar('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 999 }], pagamentos: [{ forma: 'pix', valor: a.preco * 999 }] });
  assert.match(semSaldo.dados.mensagem, /Estoque insuficiente/);
  const forcada = await ok('POST', '/vendas', { localId: ctx.loja.id, semEstoque: true, itens: [{ codigoBarras: a.codigoBarras, quantidade: 999 }], pagamentos: [{ forma: 'pix', valor: a.preco * 999 }] });
  await ok('POST', `/vendas/${forcada.id}/cancelar`, { motivo: 'teste de venda sem estoque' });
  const grupos = await ok('GET', '/grupos');
  const u = await ok('POST', '/usuarios', { nome: 'Vendedora Loja', email: 'loja.teste@aritana.local', grupoId: grupos.find((g) => g.nome === 'Loja').id });
  const salvo = token;
  token = (await ok('POST', '/auth/login', { email: 'loja.teste@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaDaLoja20260' });
  const desc = await chamar('POST', '/vendas', { localId: ctx.loja.id, descontoTotal: Math.round(a.preco * 0.5), itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco }] });
  assert.equal(desc.status, 403);
  assert.match(desc.dados.mensagem, /limite/);
  token = salvo;
  // Vendedora presa a um local (ex.: loja de Guarapari): só ele aparece na venda e só nele ela vende.
  const comoLoja = async () => { token = (await ok('POST', '/auth/login', { email: 'loja.teste@aritana.local', senha: 'SenhaDaLoja20260' })).token; };
  await ok('PATCH', `/usuarios/${u.id}`, { locaisVenda: [ctx.loja.id] });
  assert.deepEqual((await ok('GET', '/usuarios')).find((x) => x.id === u.id).locaisVenda, [ctx.loja.id]);
  await comoLoja();
  assert.deepEqual((await ok('GET', '/vendas/locais')).map((l) => l.id), [ctx.loja.id]);
  token = salvo;
  const outro = (await ok('GET', '/estoque/locais')).find((l) => l.id !== ctx.loja.id);
  await ok('PATCH', `/usuarios/${u.id}`, { locaisVenda: [outro.id] });
  await comoLoja();
  const fora = await chamar('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco }] });
  assert.equal(fora.status, 403);
  assert.match(fora.dados.mensagem, /não vende neste local/);
  assert.equal((await chamar('POST', '/caixas/abrir', { localId: ctx.loja.id })).status, 403);
  token = salvo;
  await ok('PATCH', `/usuarios/${u.id}`, { locaisVenda: [] });
  // Venda lançada no estoque errado: troca o local sem contar duas vezes.
  const saldoEm = async (localId, p) => (await ok('GET', `/produtos?${new URLSearchParams({ busca: p.codigoBarras, localId })}`)).itens.find((x) => x.id === p.id)?.saldoLocal ?? 0;
  const pz = ctx.prods[1];
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: pz.codigoBarras, quantidade: 1 }] });
  const errada = await ok('POST', '/vendas', { localId: ctx.deposito.id, tipo: 'avulsa', itens: [{ codigoBarras: pz.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: pz.preco }] });
  const [dep0, loja0] = [await saldoEm(ctx.deposito.id, pz), await saldoEm(ctx.loja.id, pz)];
  let loja1 = loja0;
  if (loja0 < 1) {
    const semPeca = await chamar('POST', `/vendas/${errada.id}/trocar-local`, { localId: ctx.loja.id, motivo: 'Lançada no estoque errado' });
    assert.equal(semPeca.status, 400);
    assert.match(semPeca.dados.mensagem, /não tem estoque/);
    await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, itens: [{ codigoBarras: pz.codigoBarras, quantidade: 1 }] });
    loja1 = await saldoEm(ctx.loja.id, pz);
  }
  await ok('POST', `/vendas/${errada.id}/trocar-local`, { localId: ctx.loja.id, motivo: 'Lançada no estoque errado' });
  assert.equal(await saldoEm(ctx.deposito.id, pz), dep0 + 1, 'a peça volta ao depósito');
  assert.equal(await saldoEm(ctx.loja.id, pz), loja1 - 1, 'e sai da loja');
  const trocada = await ok('GET', `/vendas/${errada.id}`);
  assert.equal(trocada.localId, ctx.loja.id);
  assert.match(trocada.observacao, /Local trocado de .* para /);
  assert.equal((await chamar('POST', `/vendas/${errada.id}/trocar-local`, { localId: ctx.loja.id, motivo: 'de novo aqui' })).status, 400, 'já está no local');
  // Sem estoque no local certo: dá para trocar mesmo assim (fica negativo, para acertar no inventário).
  const evento = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'evento');
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: pz.codigoBarras, quantidade: 1 }] });
  const errada2 = await ok('POST', '/vendas', { localId: ctx.deposito.id, tipo: 'avulsa', itens: [{ codigoBarras: pz.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: pz.preco }] });
  const ev0 = await saldoEm(evento.id, pz);
  if (ev0 < 1) assert.equal((await chamar('POST', `/vendas/${errada2.id}/trocar-local`, { localId: evento.id, motivo: 'Lançada no estoque errado' })).status, 400);
  await ok('POST', `/vendas/${errada2.id}/trocar-local`, { localId: evento.id, motivo: 'Lançada no estoque errado', semEstoque: true });
  assert.equal(await saldoEm(evento.id, pz), ev0 - 1, 'saiu do evento mesmo sem estoque');
  assert.match((await ok('GET', `/vendas/${errada2.id}`)).observacao, /sem estoque no local/);
  // Aba Vendas: busca (nº, peça, valor), filtro por forma, paginação e painel.
  {
    const porNumero = await ok('GET', `/vendas?busca=${errada2.numero}`);
    assert.ok(porNumero.itens.some((v) => v.id === errada2.id), 'acha pelo número');
    const linhaV = porNumero.itens.find((v) => v.id === errada2.id);
    assert.equal(linhaV.pecas, 1);
    assert.equal(linhaV.pagamentos[0].forma, 'pix');
    assert.ok((await ok('GET', `/vendas?busca=${encodeURIComponent(pz.codigoBarras)}`)).itens.some((v) => v.id === errada2.id), 'acha pelo código da peça');
    const valor = (pz.preco / 100).toFixed(2).replace('.', ',');
    assert.ok((await ok('GET', `/vendas?busca=${encodeURIComponent(valor)}`)).itens.every((v) => v.total === pz.preco), 'busca pelo valor');
    assert.ok((await ok('GET', '/vendas?forma=dinheiro')).itens.every((v) => v.pagamentos.some((x) => x.forma === 'dinheiro')), 'filtro por forma');
    const pag = await ok('GET', '/vendas?porPagina=10&pagina=1');
    assert.ok(pag.quantidade >= pag.itens.length && pag.paginas === Math.max(1, Math.ceil(pag.quantidade / 10)));
    const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const pn = await ok('GET', `/vendas/painel?de=${hoje}&ate=${hoje}`);
    const lista = await ok('GET', `/vendas?de=${hoje}&ate=${hoje}&todos=1`);
    assert.equal(pn.atual.quantidade, lista.quantidade);
    assert.equal(pn.atual.total, lista.total);
    assert.ok(pn.anterior, 'compara com o período anterior');
    assert.equal(pn.porLocal.reduce((t, x) => t + x.total, 0), pn.atual.total);
    assert.ok(pn.topPecas.length > 0 && pn.porForma.length > 0);
  }
  // Enviar para a cliente: resumo da compra (e o link da nota, se houver) por WhatsApp/e-mail.
  const vv = (await ok('GET', '/vendas?aba=concluidas')).itens[0];
  const prev = await ok('GET', `/vendas/${vv.id}/envio`);
  assert.match(prev.texto, new RegExp(`Compra nº ${vv.numero}`));
  assert.match(prev.texto, /Total: /);
  assert.equal((await chamar('POST', `/vendas/${vv.id}/enviar`, {})).status, 400, 'sem destino');
  const env = await ok('POST', `/vendas/${vv.id}/enviar`, { telefone: '27999887766' });
  assert.ok(env.whatsapp, 'responde como foi o WhatsApp');
});

test('histórico de movimentação do estoque: vendas, cancelamento e cadastro, com quem fez e quando', async () => {
  const [a] = ctx.pv;
  const h = await ok('GET', `/estoque/movimentos?busca=${a.codigoBarras}`);
  const venda = h.itens.find((x) => x.tipo === 'venda');
  assert.ok(venda && venda.usuario && venda.criadoEm && venda.referenciaTipo === 'venda' && venda.numero, 'venda com usuário, data e número');
  assert.ok(h.itens.some((x) => x.tipo === 'ajuste' && /Cancelamento da venda/.test(x.motivo)), 'cancelamento devolve ao estoque e aparece');
  await ok('PATCH', `/produtos/${a.id}`, { descricao: `${a.descricao} ` + 'editada' });
  const cad = await ok('GET', `/estoque/movimentos?tipo=cadastro&busca=${a.codigoBarras}`);
  assert.ok(cad.itens.some((x) => x.tipo === 'cadastro_editar' && x.mudou.includes('descrição') && x.usuario));
  await ok('PATCH', `/produtos/${a.id}`, { descricao: a.descricao });
  const soVendas = await ok('GET', '/estoque/movimentos?tipo=venda');
  assert.ok(soVendas.itens.length && soVendas.itens.every((x) => x.tipo === 'venda'));
});

test('NFC-e da venda sai autorizada pelo emissor', async () => {
  const n = await ok('POST', `/fiscal/nfce/venda/${ctx.venda1.id}`);
  assert.equal(n.status, 'autorizada');
  assert.ok(n.chave && n.urlDanfe.startsWith('http'));
  const env = (await recebidos()).filter((r) => r.caminho.startsWith('/focus/v2/nfce')).pop().corpo;
  assert.equal(env.cnpj_emitente, '11222333000181');
  const somaItens = env.items.reduce((a, i) => a + Math.round(Number(i.valor_bruto) * 100) - Math.round(Number(i.valor_desconto ?? 0) * 100), 0);
  assert.equal(somaItens, ctx.venda1.total, 'desconto geral rateado nos itens');
  const somaPag = env.formas_pagamento.reduce((a, p) => a + Math.round(Number(p.valor_pagamento) * 100), 0);
  assert.equal(somaPag, ctx.venda1.total);
  assert.equal((await chamar('POST', `/fiscal/nfce/venda/${ctx.venda1.id}`)).status, 400, 'não emite nota duplicada');
  const outra = await chamar('POST', `/fiscal/nfe/venda/${ctx.venda1.id}`);
  assert.equal(outra.status, 400, 'com NFC-e emitida, não sai NF-e da mesma venda');
  assert.match(outra.dados.mensagem, /já tem NFC-e/);
});

test('devolução vira crédito e o crédito paga outra venda', async () => {
  const clientes = (await ok('GET', '/pessoas?tipo=cliente')).itens;
  ctx.cliente = clientes[0];
  const [, , c] = ctx.pv;
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, clienteId: ctx.cliente.id, itens: [{ codigoBarras: c.codigoBarras, quantidade: 2 }], pagamentos: [{ forma: 'credito', valor: c.preco * 2, parcelas: 2, maquininha: 'Stone' }] });
  const det = await ok('GET', `/vendas/${v.id}`);
  const titCartao = (await ok('GET', '/financeiro/titulos?tipo=receber')).itens.filter((t) => t.descricao.startsWith(`Venda nº ${v.numero}`));
  assert.equal(titCartao.length, 2, 'crédito em 2x vira 2 previsões de recebimento');
  assert.ok(titCartao.every((t) => t.pessoaId === null && /Stone/.test(t.descricao)), 'cartão é cobrado da maquininha, não da cliente');
  assert.equal((await chamar('POST', `/financeiro/titulos/${titCartao[0].id}/cobranca`, { tipo: 'PIX' })).status, 400);
  const d = await ok('POST', `/vendas/${v.id}/devolver`, { itens: [{ produtoId: det.itens[0].produtoId, quantidade: 1 }], destino: 'credito' });
  assert.equal(d.valor, c.preco);
  const mais = await chamar('POST', `/vendas/${v.id}/devolver`, { itens: [{ produtoId: det.itens[0].produtoId, quantidade: 2 }], destino: 'credito' });
  assert.match(mais.dados.mensagem, /Só 1/);
  const v2 = await ok('POST', '/vendas', { localId: ctx.loja.id, clienteId: ctx.cliente.id, itens: [{ codigoBarras: c.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'credito_loja', valor: c.preco }] });
  assert.equal(v2.total, c.preco);
  const semSaldo = await chamar('POST', '/vendas', { localId: ctx.loja.id, clienteId: ctx.cliente.id, itens: [{ codigoBarras: c.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'credito_loja', valor: c.preco }] });
  assert.match(semSaldo.dados.mensagem, /crédito/);
});

test('cancelamento no mesmo dia devolve estoque e estorna o caixa', async () => {
  const [a] = ctx.pv;
  const antes = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'dinheiro', valor: a.preco }] });
  await ok('POST', `/vendas/${v.id}/cancelar`, { motivo: 'cliente desistiu' });
  const depois = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  assert.equal(depois.porForma.dinheiro, antes.porForma.dinheiro);
  assert.equal((await ok('GET', `/vendas/${v.id}`)).status, 'cancelada');
});

test('sangria e fechamento do caixa batem forma por forma', async () => {
  const atual = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  assert.equal((await chamar('POST', `/caixas/${ctx.caixa.id}/movimento`, { tipo: 'sangria', valor: atual.porForma.dinheiro + 1, descricao: 'teste' })).status, 400);
  await ok('POST', `/caixas/${ctx.caixa.id}/movimento`, { tipo: 'sangria', valor: 5000, descricao: 'Depósito no banco' });
  const fim = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  const contado = { ...fim.porForma };
  contado.dinheiro -= 200; // faltaram R$ 2,00
  const f = await ok('POST', `/caixas/${ctx.caixa.id}/fechar`, { contado });
  assert.equal(f.status, 'fechado');
  assert.equal(f.diferenca, -200);
  assert.equal((await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).aberto, false);
});

test('Asaas: Pix gerado para o título e baixa automática pelo aviso de pagamento', async () => {
  const emp0 = (await ok('GET', '/empresas'))[0];
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp0.id, tipo: 'receber', pessoaId: ctx.rep.id, descricao: 'Parcela para Pix E2E', valor: 4321, vencimento: new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10) });
  const vencEscolhido = new Date(Date.now() + 10 * 86400_000 - 3 * 3600_000).toISOString().slice(0, 10);
  assert.equal((await chamar('POST', `/financeiro/titulos/${t.id}/cobranca`, { tipo: 'PIX', vencimento: '2020-01-01' })).status, 400, 'vencimento no passado não');
  const c = await ok('POST', `/financeiro/titulos/${t.id}/cobranca`, { tipo: 'PIX', vencimento: vencEscolhido });
  assert.match(c.url, /asaas\.com/);
  assert.equal(c.vencimento, vencEscolhido, 'emitido com o vencimento escolhido na tela');
  assert.match(c.pixCopiaCola, /^00020126/);
  const env = (await recebidos()).filter((r) => r.caminho === '/asaas/payments').pop().corpo;
  assert.equal(env.value, t.valor / 100);
  assert.equal(env.externalReference, t.id);
  assert.equal(env.dueDate, vencEscolhido);
  const sit = await ok('GET', `/financeiro/titulos/${t.id}/cobranca`);
  assert.equal(sit.texto, 'Aguardando pagamento', 'situação perguntada ao Asaas na hora');
  const ficha = await ok('GET', `/pessoas/${ctx.rep.id}`);
  assert.equal(ficha.titulos.find((x) => x.id === t.id).cobrancaUrl, c.url, 'o link fica na ficha da pessoa');
  const de_novo = await ok('POST', `/financeiro/titulos/${t.id}/cobranca`, { tipo: 'PIX' });
  assert.equal(de_novo.jaExistia, true, 'não cria cobrança duplicada');

  const salvo = token;
  token = '';
  const evento = { id: 'evt_teste_1', event: 'PAYMENT_RECEIVED', payment: { id: c.id, value: t.valor / 100, paymentDate: '2026-11-25', externalReference: t.id } };
  const r0 = await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'errado' }, body: JSON.stringify(evento) });
  assert.equal(r0.status, 401);
  const r1 = await (await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'token-webhook-teste' }, body: JSON.stringify(evento) })).json();
  assert.equal(r1.resultado, 'baixado');
  const r2 = await (await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'token-webhook-teste' }, body: JSON.stringify(evento) })).json();
  assert.equal(r2.repetido, true);
  token = salvo;
  const pagos = await ok('GET', `/financeiro/titulos?pessoaId=${ctx.rep.id}&aba=pagos`);
  assert.ok(pagos.itens.some((x) => x.id === t.id && x.pagoEm === '2026-11-25'));
});

test('NF-e de remessa da maleta: exige endereço, depois processa e autoriza', async () => {
  const m = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[1].codigoBarras, quantidade: 1 }] });
  await ok('PATCH', `/pessoas/${ctx.rep.id}`, { logradouro: null, numero: null, bairro: null, cep: null });
  const sem = await chamar('POST', `/fiscal/nfe/maleta/${m.id}`);
  assert.match(sem.dados.mensagem, /endereço/);
  await ok('PATCH', `/pessoas/${ctx.rep.id}`, { logradouro: 'Rua das Flores', numero: '10', bairro: 'Centro', cidade: 'Vitória', uf: 'ES', cep: '29000000' });
  const n = await ok('POST', `/fiscal/nfe/maleta/${m.id}`);
  assert.equal(n.status, 'processando');
  const env = (await recebidos()).filter((r) => r.caminho.startsWith('/focus/v2/nfe?')).pop().corpo;
  assert.equal(env.items[0].cfop, '5917', 'CFOP de remessa em consignação dentro do estado');
  assert.equal(env.cpf_destinatario, '39053344705');
  const c = await ok('POST', `/fiscal/notas/${n.id}/consultar`);
  assert.equal(c.status, 'autorizada');
  await ok('POST', `/maletas/${m.id}/cancelar`, { motivo: 'fim do teste' });
});

test('relatórios de desempenho, produtos (curva ABC), vendas e financeiro', async () => {
  const d = await ok('GET', '/relatorios/desempenho?de=2026-01-01&ate=2026-12-31');
  const linha = d.linhas.find((l) => l.id === ctx.rep.id);
  assert.ok(linha && linha.vendido > 0 && linha.acertos >= 1);
  const p = await ok('GET', '/relatorios/produtos');
  assert.ok(p.linhas.some((l) => l.curva === 'A'));
  const v = await ok('GET', '/relatorios/vendas');
  assert.ok(v.porForma.some((f) => f.forma === 'pix'));
  const f = await ok('GET', '/relatorios/financeiro');
  assert.ok(Array.isArray(f.fluxo) && Array.isArray(f.faixas));
  const mal = await ok('GET', '/relatorios/maletas');
  assert.ok(Array.isArray(mal.semMaleta));
});

test('suporte ligado ao Hub da Wide: abrir (com print), responder, editar, cancelar e só os próprios chamados', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const c = await ok('POST', '/suporte/chamados', { titulo: 'Dúvida sobre o acerto parcial', categoria: 'duvida', modulo: 'maletas', prioridade: 'media', descricao: 'Como faço acerto parcial por vídeo?', anexos: [{ nome: 'print.png', base64: png, tipo: 'image/png' }] });
  assert.ok(c.numero >= 101, 'número do chamado no Hub');
  await ok('POST', `/suporte/chamados/${c.id}/mensagens`, { texto: 'Complementando: a representante está em outra cidade.' });
  let det = await ok('GET', `/suporte/chamados/${c.id}`);
  assert.equal(det.mensagens.length, 2);
  assert.equal(det.arquivos[0].nome, 'print.png');
  assert.ok(det.podeEditarTexto);
  await ok('POST', `/suporte/chamados/${c.id}/editar`, { titulo: 'Acerto parcial por vídeo', prioridade: 'alta', descricao: 'Como faço o acerto parcial por chamada de vídeo?' });
  det = await ok('GET', `/suporte/chamados/${c.id}`);
  assert.deepEqual([det.titulo, det.prioridade, det.mensagens[0].texto], ['Acerto parcial por vídeo', 'alta', 'Como faço o acerto parcial por chamada de vídeo?']);
  const lista = await ok('GET', '/suporte/chamados');
  assert.equal(lista.conectado, true);
  assert.ok(lista.itens.some((x) => x.numero === c.numero));
  // A Wide respondeu: o texto do pedido não muda mais (só mensagem nova).
  await fetch(`http://localhost:3199/hub/v1/ponte/suporte/chamados/${c.numero}/wide`, { method: 'POST', headers: { 'x-hub-chave': 'chave-hub-teste', 'content-type': 'application/json' }, body: JSON.stringify({ texto: 'Olá! É pela aba Acerto › Por vídeo.' }) });
  det = await ok('GET', `/suporte/chamados/${c.id}`);
  assert.ok(det.mensagens.at(-1).daWide && !det.podeEditarTexto);
  assert.ok((await ok('GET', '/suporte/chamados')).itens.find((x) => x.numero === c.numero).respondido, 'lista mostra que a Wide respondeu');
  assert.equal((await chamar('POST', `/suporte/chamados/${c.id}/editar`, { descricao: 'Outro texto completamente diferente' })).status, 400);
  await ok('POST', `/suporte/chamados/${c.id}/cancelar`, { motivo: 'Resolvi aqui, obrigada!' });
  assert.equal((await ok('GET', `/suporte/chamados/${c.id}`)).status, 'fechado');
  // Outro usuário (sem acesso de gestão) não vê o chamado de quem abriu.
  const grupos = await ok('GET', '/grupos');
  const u = await ok('POST', '/usuarios', { nome: 'Usuária Suporte', email: 'suporte.teste@aritana.local', grupoId: grupos.find((g) => g.nome === 'Loja').id });
  const salvo = token;
  token = (await ok('POST', '/auth/login', { email: 'suporte.teste@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SuporteTeste2026x' });
  assert.ok(!(await ok('GET', '/suporte/chamados')).itens.some((x) => x.numero === c.numero));
  assert.equal((await chamar('GET', `/suporte/chamados/${c.id}`)).status, 403);
  token = salvo;
  const st = await ok('GET', '/suporte/status');
  assert.ok(st.sistema.ok);
  assert.ok(st.integracoes.some((i) => /Hub/.test(i.nome) && i.ligada));
});

test('importação do Jueri: simula sem gravar, importa, e reimportar só atualiza', async () => {
  const planilha = [
    { 'Cód. de barras': '7899990000011', 'Referência': 'JU001', 'Descrição': 'Brinco Jueri Teste', 'Categoria': 'Categoria Importada', 'Preço': 'R$ 89,90', 'Custo': '25,00', 'Estoque': '7', 'NCM': '7117.19.00', 'Fornecedor': 'Fornecedor Importado' },
    { 'Cód. de barras': '7899990000028', 'Referência': 'JU002', 'Descrição': 'Colar Jueri Teste', 'Categoria': 'Colares', 'Preço': '149.9', 'Custo': '40', 'Estoque': '3' },
    { 'Cód. de barras': '', 'Referência': '', 'Descrição': 'Linha ruim', 'Preço': '' },
  ];
  const sim = await ok('POST', '/importacao/produtos', { linhas: planilha, localId: ctx.deposito.id, simular: true });
  assert.equal(sim.criados, 2);
  assert.equal(sim.erros.length, 1);
  assert.equal(sim.erros[0].linha, 4);
  assert.equal((await chamar('GET', '/produtos/codigo/7899990000011')).status, 404, 'simulação não grava');
  const real = await ok('POST', '/importacao/produtos', { linhas: planilha, localId: ctx.deposito.id, simular: false, arquivo: 'produtos-jueri.xlsx' });
  assert.equal(real.criados, 2);
  const p = await ok('GET', '/produtos/codigo/7899990000011');
  {
    const loc = (await ok('GET', '/estoque/locais'))[0];
    const comSaldo = await ok('GET', `/produtos/codigo/7899990000011?localId=${loc.id}`);
    assert.equal(typeof comSaldo.saldo, 'number', 'com o local, diz quanto tem lá (o leitor recusa peça sem estoque)');
  }
  assert.equal(p.preco, 8990);
  assert.equal(p.ncm, '71171900');
  const rast = await ok('GET', '/estoque/rastreio/7899990000011');
  assert.equal(rast.porLocal.find((l) => l.tipo === 'deposito').quantidade, 7);
  planilha[0]['Preço'] = '99,90';
  planilha[0]['Estoque'] = '5';
  const de_novo = await ok('POST', '/importacao/produtos', { linhas: planilha.slice(0, 2), localId: ctx.deposito.id, simular: false });
  assert.equal(de_novo.criados, 0);
  assert.equal(de_novo.atualizados, 2);
  assert.equal((await ok('GET', '/produtos/codigo/7899990000011')).preco, 9990);
  assert.equal((await ok('GET', '/estoque/rastreio/7899990000011')).porLocal.find((l) => l.tipo === 'deposito').quantidade, 5, 'estoque fica igual à planilha');
  // Somar: peças novas entram por cima do que já tem.
  planilha[0]['Estoque'] = '4';
  const soma = await ok('POST', '/importacao/produtos', { linhas: planilha.slice(0, 1), localId: ctx.deposito.id, modoEstoque: 'somar', simular: false });
  assert.ok(soma.avisos.some((x) => x.includes('+4 peças')));
  assert.equal((await ok('GET', '/estoque/rastreio/7899990000011')).porLocal.find((l) => l.tipo === 'deposito').quantidade, 9, 'somou 4 às 5');

  const reps = [
    { Nome: 'Líder Importada', CPF: '153.509.460-56', 'Telefone 1': '(27) 99999-1111', Cidade: 'Vitória', UF: 'ES', 'Nível': 'Ouro', Status: 'Ativo' },
    { Nome: 'Rede Importada', CPF: '', 'Telefone 1': '27999992222', Cidade: 'Serra', UF: 'ES', 'Revendedor líder': 'Líder Importada', 'Nível': 'Nível Novo' },
    { Nome: 'CPF Errado', CPF: '123.456.789-00' },
  ];
  const ir = await ok('POST', '/importacao/pessoas', { tipo: 'representante', linhas: reps, simular: false });
  assert.equal(ir.criados, 2);
  assert.equal(ir.erros.length, 1);
  const lista = await ok('GET', '/pessoas?tipo=representante&busca=Importada');
  const rede = lista.itens.find((x) => x.nome === 'Rede Importada');
  assert.equal(rede.lider, 'Líder Importada');
  assert.equal(rede.nivel, 'Nível Novo');
  // Busca que perdoa: sem acento, palavras fora de ordem, grafia parecida e um erro de digitação.
  const acha = async (b) => (await ok('GET', `/pessoas?tipo=representante&busca=${encodeURIComponent(b)}`)).itens.map((x) => x.nome);
  assert.ok((await acha('lider importada')).includes('Líder Importada'), 'sem acento');
  assert.ok((await acha('importada lider')).includes('Líder Importada'), 'palavras fora de ordem');
  assert.ok((await acha('Lidêr Inportada')).includes('Líder Importada'), 'um erro de digitação');
  assert.ok((await acha('rede importada serra')).includes('Rede Importada'), 'nome e cidade juntos');
  assert.ok(!(await acha('Lider Exportada Fulana')).includes('Líder Importada'), 'nome diferente não aparece');
  assert.equal((await acha('Rede Importada'))[0], 'Rede Importada', 'o nome exato vem primeiro');
});

test('inventário: ajuste pela contagem registra só as diferenças', async () => {
  const p = ctx.pv[2];
  const saldo = (await ok('GET', `/estoque/rastreio/${p.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade;
  const r = await ok('POST', '/estoque/ajustes', { localId: ctx.loja.id, motivo: 'Inventário de teste', itens: [{ codigoBarras: p.codigoBarras, quantidadeContada: saldo + 2 }] });
  assert.equal(r.diferencas.length, 1);
  assert.equal(r.diferencas[0].depois, saldo + 2);
  const igual = await ok('POST', '/estoque/ajustes', { localId: ctx.loja.id, motivo: 'Recontagem', itens: [{ codigoBarras: p.codigoBarras, quantidadeContada: saldo + 2 }] });
  assert.equal(igual.diferencas.length, 0);
});

test('transferência sem saldo: bloqueada por padrão; marcada, a origem fica negativa e o inventário acerta', async () => {
  const p = ctx.pv[2];
  const loja = (await ok('GET', `/estoque/rastreio/${p.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade;
  const pedido = { origemId: ctx.loja.id, destinoId: ctx.deposito.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: loja + 3 }] };
  const r = await chamar('POST', '/estoque/transferencias', pedido);
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.dados), /insuficiente/);
  await ok('POST', '/estoque/transferencias', { ...pedido, semSaldo: true });
  const depois = (await ok('GET', `/estoque/rastreio/${p.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade;
  assert.equal(depois, -3, 'origem negativa até a contagem');
  const aj = await ok('POST', '/estoque/ajustes', { localId: ctx.loja.id, motivo: 'Contagem depois da transferência', itens: [{ codigoBarras: p.codigoBarras, quantidadeContada: 1 }] });
  assert.deepEqual(aj.diferencas[0], { codigoBarras: p.codigoBarras, antes: -3, depois: 1 });
});

test('lotes de banho', async () => {
  await ok('POST', '/lotes', { codigo: 'LOTE-E2E-01', fabricacao: '2026-10-01' });
  assert.ok((await ok('GET', '/lotes')).some((l) => l.codigo === 'LOTE-E2E-01'));
});

test('garantia: troca da peça da venda, prazo calculado e estoque movido', async () => {
  const [a] = ctx.pv;
  const outra = (await ok('GET', '/produtos')).itens[20];
  const sem = await chamar('POST', '/garantia/ordens', { tipo: 'garantia', codigoProduto: outra.codigoBarras, vendaId: ctx.venda1.id, defeito: 'Fecho quebrou' });
  assert.equal(sem.status, 400, 'peça que não é da venda é recusada');
  const os = await ok('POST', '/garantia/ordens', { tipo: 'garantia', codigoProduto: a.codigoBarras, vendaId: ctx.venda1.id, defeito: 'Banho descascando' });
  assert.equal(os.foraDoPrazo, false);
  assert.ok(os.garantiaAte > os.dataCompra);
  const antes = (await ok('GET', `/estoque/rastreio/${a.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade;
  const semMotivo = await chamar('POST', `/garantia/ordens/${os.id}/decisao`, { decisao: 'recusada' });
  assert.equal(semMotivo.status, 400);
  const d = await ok('POST', `/garantia/ordens/${os.id}/decisao`, { decisao: 'troca', codigoTroca: a.codigoBarras, localId: ctx.loja.id });
  assert.equal(d.status, 'concluida');
  const rastreio = await ok('GET', `/estoque/rastreio/${a.codigoBarras}`);
  assert.equal(rastreio.porLocal.find((l) => l.tipo === 'loja').quantidade, antes - 1, 'peça nova saiu da loja');
  assert.equal(rastreio.porLocal.find((l) => l.local === 'Avarias e garantia').quantidade, 1, 'peça com defeito foi para avarias');
});

test('conserto pago: assistência, conclusão e recebimento no financeiro', async () => {
  const assist = (await ok('GET', '/pessoas?tipo=assistencia')).itens[0];
  const s = await ok('POST', '/garantia/servicos', { descricao: 'Solda de corrente', valor: 3500 });
  const os = await ok('POST', '/garantia/ordens', { tipo: 'conserto', defeito: 'Corrente partida', servicoId: s.id, valor: 3500 });
  await ok('POST', `/garantia/ordens/${os.id}/assistencia`, { prestadorId: assist.id, previsao: '2026-12-31' });
  const fim = await ok('POST', `/garantia/ordens/${os.id}/concluir`, { valorPago: 3500, formaPagamento: 'pix' });
  assert.equal(fim.status, 'concluida');
  const abertas = await ok('GET', '/garantia/ordens?status=abertas');
  assert.ok(!abertas.some((o) => o.id === os.id));
});

test('OS interna: peça da Aritana sai do estoque para o conserto e volta quando fica pronta; cancelada também volta', async () => {
  const [, b] = ctx.pv;
  const qtd = async () => (await ok('GET', `/estoque/rastreio/${b.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja')?.quantidade ?? 0;
  const antes = await qtd();
  assert.equal((await chamar('POST', '/garantia/ordens', { tipo: 'interna', codigoProduto: b.codigoBarras, defeito: 'Fecho quebrou no mostruário' })).status, 400, 'precisa dizer de qual estoque sai');
  const os = await ok('POST', '/garantia/ordens', { tipo: 'interna', codigoProduto: b.codigoBarras, localId: ctx.loja.id, defeito: 'Fecho quebrou no mostruário' });
  assert.deepEqual([os.clienteId, os.representanteId, os.dataCompra], [null, null, null]);
  assert.equal(await qtd(), antes - 1, 'saiu da loja');
  assert.equal((await chamar('POST', `/garantia/ordens/${os.id}/decisao`, { decisao: 'credito', valorCredito: 100 })).status, 400, 'OS interna não dá crédito');
  await ok('POST', `/garantia/ordens/${os.id}/concluir`, { valorPago: 0, formaPagamento: null });
  assert.equal(await qtd(), antes, 'consertada, voltou para a loja');
  const os2 = await ok('POST', '/garantia/ordens', { tipo: 'interna', codigoProduto: b.codigoBarras, localId: ctx.loja.id, defeito: 'Pedra caiu' });
  assert.equal(await qtd(), antes - 1);
  await ok('POST', `/garantia/ordens/${os2.id}/cancelar`, { motivo: 'Aberta por engano' });
  assert.equal(await qtd(), antes, 'cancelada, voltou para a loja');
  assert.ok((await ok('GET', '/garantia/ordens?tipo=interna')).some((o) => o.id === os.id));
});

test('crédito manual da revendedora: lança, estorna sem ficar negativo e aparece no extrato e no app', async () => {
  const id = ctx.rep.id;
  const saldo0 = (await ok('GET', `/pessoas/${id}/creditos`)).saldo;
  assert.equal((await chamar('POST', `/pessoas/${id}/creditos`, { valor: 2500, motivo: '' })).status, 400, 'motivo obrigatório');
  const c = await ok('POST', `/pessoas/${id}/creditos`, { valor: 2500, motivo: 'Bonificação da campanha' });
  assert.equal(c.saldo, saldo0 + 2500);
  assert.equal((await chamar('POST', `/pessoas/${id}/creditos`, { valor: -(saldo0 + 9999), motivo: 'Estorno grande' })).status, 400, 'estorno maior que o saldo');
  await ok('POST', `/pessoas/${id}/creditos`, { valor: -500, motivo: 'Lançado a mais' });
  const ext = await ok('GET', `/pessoas/${id}/creditos`);
  assert.equal(ext.saldo, saldo0 + 2000);
  assert.ok(ext.itens.some((i) => i.origemTipo === 'manual' && i.descricao.includes('Bonificação da campanha')));
  assert.equal((await ok('GET', `/pessoas/${id}`)).saldoCredito, saldo0 + 2000, 'a ficha mostra o mesmo saldo');
  await ok('POST', `/pessoas/${id}/creditos`, { valor: -2000, motivo: 'Volta ao saldo do teste' });
});

test('comissões: prévia, fechamento gera contas a pagar, reabrir cancela', async () => {
  const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  const c = await ok('GET', `/comissoes?mes=${mes}`);
  const minha = c.linhas.find((l) => l.tipo === 'loja');
  assert.ok(minha && minha.base > 0, 'vendas do balcão entram na base');
  assert.equal(minha.valor, Math.round((minha.base * minha.percentualPb) / 10000));
  const f = await ok('POST', '/comissoes/fechar', { mes });
  assert.ok(f.linhas >= 1);
  assert.equal((await chamar('POST', '/comissoes/fechar', { mes })).status, 400);
  assert.equal((await ok('GET', `/comissoes?mes=${mes}`)).fechado, true);
  await ok('POST', '/comissoes/reabrir', { mes });
  assert.equal((await ok('GET', `/comissoes?mes=${mes}`)).fechado, false);
});

test('avisos: resumo para a equipe sai uma vez só', async () => {
  const cfg = await ok('GET', '/configuracoes/chave/avisos');
  await ok('PUT', '/configuracoes/chave/avisos', { ...cfg, emailsEquipe: ['equipe@exemplo.com'] });
  assert.equal((await chamar('PUT', '/configuracoes/chave/avisos', { ...cfg, hora: 30 })).status, 400);
  const r1 = await ok('POST', '/avisos/executar');
  assert.ok(r1.enviados >= 1);
  const r2 = await ok('POST', '/avisos/executar');
  assert.equal(r2.enviados, 0);
  assert.ok((await ok('GET', '/avisos/historico')).some((a) => a.para === 'equipe@exemplo.com'));
});

test('auditoria registra e filtra', async () => {
  const r = await ok('GET', '/auditoria?entidade=ordem_servico');
  assert.ok(r.linhas.length >= 2);
  assert.ok(r.linhas.every((l) => l.entidade === 'ordem_servico'));
  const f = await ok('GET', '/auditoria/filtros');
  assert.ok(f.entidades.includes('comissoes'));
});


test('revisão: usuário desativado perde o acesso na hora', async () => {
  await ok('PATCH', `/usuarios/${ctx.finId}`, { ativo: false });
  const salvo = token;
  token = ctx.finToken;
  assert.equal((await chamar('GET', '/financeiro/titulos')).status, 401);
  token = salvo;
  await ok('PATCH', `/usuarios/${ctx.finId}`, { ativo: true });
});

test('revisão: ninguém se dá mais acesso do que tem', async () => {
  const g = await ok('POST', '/grupos', { nome: 'Gerência teste', permissoes: { configuracoes: ['ver', 'criar', 'editar'], financeiro: ['ver'] } });
  const u = await ok('POST', '/usuarios', { nome: 'Gerente Teste', email: 'gerente.teste@aritana.local', grupoId: g.id });
  const salvo = token;
  token = (await ok('POST', '/auth/login', { email: 'gerente.teste@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaDoGerente2026' });
  const diretoria = (await ok('GET', '/grupos')).find((x) => x.nome === 'Diretoria');
  assert.equal((await chamar('PATCH', `/usuarios/${u.id}`, { grupoId: diretoria.id })).status, 403, 'não se coloca na Diretoria');
  assert.equal((await chamar('POST', '/grupos', { nome: 'Total', permissoes: { '*': ['*'] } })).status, 403, 'não cria grupo com tudo');
  assert.equal((await chamar('PATCH', `/grupos/${g.id}`, { permissoes: { configuracoes: ['*'], maletas: ['*'] } })).status, 403, 'não aumenta o próprio grupo');
  token = salvo;
});

test('revisão: valor repetido onde o banco não aceita vira 409 com mensagem, não erro inesperado', async () => {
  const p = (await ok('GET', '/produtos')).itens[0];
  const r = await chamar('POST', '/produtos', { referencia: 'DUP-1', descricao: 'Duplicado', codigoBarras: p.codigoBarras, preco: 1000, custo: 500 });
  assert.equal(r.status, 409);
  assert.match(r.dados.mensagem, /Já existe/);
});

test('revisão: data impossível e local de maleta são recusados', async () => {
  const r = await chamar('POST', '/financeiro/titulos', { empresaId: (await ok('GET', '/empresas'))[0].id, tipo: 'pagar', descricao: 'Teste', valor: 1000, vencimento: '2026-02-31' });
  assert.equal(r.status, 400);
  const maletaLocal = (await ok('GET', '/estoque/locais?incluirMaletas=1')).find((l) => l.tipo === 'maleta');
  const p = (await ok('GET', '/produtos')).itens[0];
  assert.equal((await chamar('POST', '/estoque/ajustes', { localId: maletaLocal.id, motivo: 'tentativa', itens: [{ codigoBarras: p.codigoBarras, quantidadeContada: 99 }] })).status, 400);
  assert.equal((await chamar('POST', '/estoque/entradas', { destinoId: maletaLocal.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }] })).status, 400);
});

test('revisão: baixa parcial abre o saldo; cancelamento e estorno', async () => {
  const emp = (await ok('GET', '/empresas'))[0];
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', descricao: 'Parcial teste', valor: 10000, vencimento: '2027-01-31', parcelas: 2 });
  const lista = await ok('GET', '/financeiro/titulos?tipo=receber&aba=abertos');
  assert.ok(lista.itens.some((x) => x.descricao === 'Parcial teste (2/2)' && x.vencimento === '2027-02-28'), '31/01 + 1 mês cai em 28/02');
  const b = await ok('POST', `/financeiro/titulos/${t.id}/baixar`, { valorPago: 2000 });
  assert.equal(b.saldo.valor, 3000);
  assert.equal(b.valorPago, 2000);
  await ok('POST', `/financeiro/titulos/${b.saldo.id}/cancelar`, { motivo: 'Renegociado' });
  assert.equal((await chamar('POST', `/financeiro/titulos/${b.saldo.id}/cancelar`, { motivo: 'de novo' })).status, 400);
  const e = await ok('POST', `/financeiro/titulos/${t.id}/estornar`, { motivo: 'Baixa por engano' });
  assert.equal(e.status, 'aberto');
  // Excluir parcelas: todas as parcelas em aberto do mesmo lançamento, ou só as marcadas.
  const parc = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Consórcio sala', valor: 30000, vencimento: '2027-03-10', parcelas: 3 });
  const outra = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Consórcio sala extra', valor: 5000, vencimento: '2027-03-10', parcelas: 2 });
  await ok('POST', `/financeiro/titulos/${parc[0].id}/baixar`, {});
  assert.equal((await chamar('POST', '/financeiro/titulos/excluir', { todasParcelasDe: parc[1].id })).status, 400, 'precisa de motivo');
  const ex = await ok('POST', '/financeiro/titulos/excluir', { todasParcelasDe: parc[1].id, motivo: 'Lançado em duplicidade' });
  assert.equal(ex.excluidos, 2, 'as 2 em aberto; a paga fica');
  const abertasP = (await ok('GET', '/financeiro/titulos?tipo=pagar&aba=abertos&busca=Consórcio')).itens;
  assert.deepEqual(abertasP.map((x) => x.descricao).sort(), ['Consórcio sala extra (1/2)', 'Consórcio sala extra (2/2)'], 'outro lançamento parecido não sai');
  const ex2 = await ok('POST', '/financeiro/titulos/excluir', { ids: [outra[0].id, parc[0].id], motivo: 'Teste marcados' });
  assert.deepEqual([ex2.excluidos, ex2.bloqueados], [1, 1], 'a já paga não sai');
  // Conta que veio do Jueri: dá para corrigir o valor (e a próxima importação respeita).
  const [tj] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Conta Jueri teste', valor: 1000, vencimento: '2027-03-10' });
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  await banco.query(`update titulos set origem_tipo = 'jueri', id_jueri = 'cp:teste' where id = $1`, [tj.id]);
  const ed = await ok('PATCH', `/financeiro/titulos/${tj.id}`, { valor: 1500 });
  assert.deepEqual([ed.valor, ed.origemTipo], [1500, 'jueri_editado']);
  await banco.query(`update titulos set origem_tipo = 'acerto' where id = $1`, [tj.id]);
  assert.equal((await chamar('PATCH', `/financeiro/titulos/${tj.id}`, { valor: 1700 })).status, 400, 'de acerto não muda o valor');
  await banco.query(`update titulos set status = 'cancelado' where id = $1`, [tj.id]);
  await banco.end();
});


test('comprovante de pagamento: dados, PDF e envio por WhatsApp/e-mail depois da baixa', async () => {
  const emp = (await ok('GET', '/empresas'))[0];
  const p = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Janaina Comprovante', telefone1: '27997720099', email: 'janaina.comprovante@exemplo.com' });
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Pedido Nº 959', valor: 30310, vencimento: '2026-11-23' });
  assert.equal((await chamar('GET', `/financeiro/titulos/${t.id}/comprovante`)).status, 400, 'sem baixa não tem comprovante');
  await ok('POST', `/financeiro/titulos/${t.id}/baixar`, { valorPago: 30000, pagoEm: '2026-12-01', quitarComDesconto: true });
  const d = await ok('GET', `/financeiro/titulos/${t.id}/comprovante`);
  assert.deepEqual([d.vencimento, d.pagoEm, d.parcela, d.descricao, d.pessoa.nome, d.valorCobrado, d.desconto, d.acrescimo, d.total], ['2026-11-23', '2026-12-01', '1/1', 'Pedido Nº 959', 'Janaina Comprovante', 30310, 310, 0, 30000]);
  const r = await fetch(`${API}/financeiro/titulos/${t.id}/comprovante.pdf`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  const pdf = Buffer.from(await r.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  if (process.env.COMPROVANTE_SAIDA) (await import('node:fs')).writeFileSync(process.env.COMPROVANTE_SAIDA, pdf);
  const env = await ok('POST', `/financeiro/titulos/${t.id}/comprovante/enviar`, { whatsapp: true, email: true });
  assert.equal(env.email, 'enviado');
  assert.ok(env.whatsapp, 'responde o que aconteceu no WhatsApp');
  assert.equal((await chamar('POST', `/financeiro/titulos/${t.id}/comprovante/enviar`, {})).status, 400, 'precisa escolher por onde');
});

test('integrações: senha salva pela tela nunca volta; teste de conexão do Asaas', async () => {
  await ok('PUT', '/integracoes/assertiva', { valores: { ASSERTIVA_CLIENT_ID: 'id-teste', ASSERTIVA_CLIENT_SECRET: 'segredo-muito-secreto-1234' } });
  const lista = await ok('GET', '/integracoes');
  const a = lista.find((i) => i.chave === 'assertiva');
  const sec = a.campos.find((c) => c.nome === 'ASSERTIVA_CLIENT_SECRET');
  assert.equal(sec.valor, null);
  assert.equal(sec.final, '1234');
  assert.equal(sec.origem, 'tela');
  assert.equal(a.ligada, true);
  assert.ok(!JSON.stringify(lista).includes('segredo-muito-secreto'));
  // senha em branco mantém a atual; null apaga
  // Consulta completa: resumo para preencher a ficha + todos os dados guardados no histórico.
  const cons = await ok('GET', '/integracoes/assertiva/cpf/39053344705');
  assert.equal(cons.nome, 'MARIA DAS GRACAS TESTE');
  assert.equal(cons.completo.cadastro.rg, '1234567');
  assert.equal(cons.completo.telefones.length, 2);
  assert.ok(cons.completo.telefones[0].whatsapp && cons.completo.telefones[0].hotphone);
  assert.equal(cons.completo.enderecos.length, 2, 'todos os endereços');
  assert.equal(cons.completo.empresas[0].razaoSocial, 'MARIA ME');
  assert.equal(cons.completo.historicoProfissional[0].profissao, 'Manicure');
  assert.equal(cons.completo.consultasPorSegmento.total, 3);
  // Na mesma busca: análise de crédito (Análise 360).
  assert.deepEqual([cons.credito.score.classe, cons.credito.score.pontos, cons.credito.rendaPresumida], ['C', 512, 2800]);
  const g = Object.fromEntries(cons.credito.grupos.map((x) => [x.chave, x]));
  assert.equal(g.protestosPublicos.quantidade, 1);
  assert.equal(g.registrosDebitos.quantidade, 2);
  assert.equal(g.registrosDebitos.itens[0].credor, 'LOJA X');
  assert.equal(cons.credito.cadastroPositivo.length, 2);
  const ult = await ok('GET', '/integracoes/assertiva/cpf/39053344705/ultima');
  assert.equal(ult.consultaId, cons.consultaId, 'a ficha mostra a última consulta sem pagar de novo');
  const hist = await ok('GET', '/integracoes/assertiva/consultas?busca=maria');
  assert.ok(hist.itens.some((h) => h.id === cons.consultaId && h.cpf === '39053344705'));
  assert.equal((await ok('GET', `/integracoes/assertiva/consultas/${cons.consultaId}`)).completo.redesSociais[0].nome, 'Instagram');
  await ok('PUT', '/integracoes/assertiva', { valores: { ASSERTIVA_CLIENT_SECRET: '' } });
  assert.equal((await ok('GET', '/integracoes')).find((i) => i.chave === 'assertiva').ligada, true);
  await ok('PUT', '/integracoes/assertiva', { valores: { ASSERTIVA_CLIENT_ID: null, ASSERTIVA_CLIENT_SECRET: null } });
  assert.equal((await ok('GET', '/integracoes')).find((i) => i.chave === 'assertiva').ligada, false);
  assert.equal((await chamar('PUT', '/integracoes/asaas', { valores: { ASAAS_AMBIENTE: 'marte' } })).status, 400);
  const t = await ok('POST', '/integracoes/asaas/testar');
  assert.ok(t.ok);
  const aud = await ok('GET', '/auditoria?entidade=integracao:assertiva');
  assert.ok(!JSON.stringify(aud).includes('segredo-muito-secreto'), 'auditoria não guarda a senha');
});

test('implantação: lista o que falta e confirma itens manuais', async () => {
  const i = await ok('GET', '/implantacao');
  assert.ok(i.total > 10);
  assert.equal(i.itens.find((x) => x.chave === 'dados_teste').status, 'pendente');
  await ok('POST', '/implantacao/confirmar', { chave: 'cfop_contador', feito: true });
  const j = await ok('GET', '/implantacao');
  assert.equal(j.itens.find((x) => x.chave === 'cfop_contador').status, 'ok');
  assert.equal(j.feitos, i.feitos + 1);
});

test('portal da representante: entra por CPF e código, vê só o que é dela', async () => {
  const salvo = token;
  token = '';
  const nada = await ok('POST', '/portal/entrar', { cpf: '111.444.777-35' });
  assert.equal(nada.codigoDev, undefined, 'CPF não cadastrado não recebe código, mas a resposta não denuncia');
  const e = await ok('POST', '/portal/entrar', { cpf: '390.533.447-05' });
  assert.ok(e.codigoDev);
  assert.equal((await chamar('POST', '/portal/confirmar', { cpf: '39053344705', codigo: e.codigoDev === '000000' ? '000001' : '000000' })).status, 400);
  const s = await ok('POST', '/portal/confirmar', { cpf: '39053344705', codigo: e.codigoDev });
  assert.equal((await chamar('POST', '/portal/confirmar', { cpf: '39053344705', codigo: e.codigoDev })).status, 400, 'código de uso único');
  token = s.token;
  assert.equal((await chamar('GET', '/maletas')).status, 401, 'token do portal não abre a área da equipe');
  const eu = await ok('GET', '/portal/eu');
  assert.equal(eu.nome, 'Representante Teste E2E');
  const ms = await ok('GET', '/portal/maletas');
  assert.ok(ms.length >= 1);
  const m = await ok('GET', `/portal/maletas/${ms[0].id}`);
  assert.ok(!JSON.stringify(m).includes('"custo"'), 'sem custo');
  const outra = (await (async () => { const t = token; token = salvo; const l = await ok('GET', '/maletas?aba=todas'); token = t; return l; })()).find((x) => x.representanteId !== ctx.rep.id);
  if (outra) assert.equal((await chamar('GET', `/portal/maletas/${outra.id}`)).status, 404, 'maleta de outra representante');
  const fin = await ok('GET', '/portal/financeiro');
  assert.ok(Array.isArray(fin.titulos));
  const cat = await ok('GET', '/portal/catalogo');
  assert.ok(cat.itens.length > 0);
  assert.ok(!('custo' in cat.itens[0]));
  const ped = await ok('POST', '/portal/pedidos', { itens: [{ produtoId: cat.itens[0].id, quantidade: 2 }], observacao: 'Para o evento de sábado' });
  assert.equal(ped.status, 'novo');
  token = salvo;
  const lista = await ok('GET', '/portal/admin/pedidos');
  assert.ok(lista.some((p) => p.id === ped.id));
  // As peças escolhidas vêm prontas para a maleta nova (código, preço e quantidade).
  const pp = await ok('GET', `/portal/admin/pedidos/${ped.id}/pecas`);
  assert.deepEqual([pp.pecas.length, pp.pecas[0].produtoId, pp.pecas[0].quantidade, typeof pp.pecas[0].codigoBarras, typeof pp.pecas[0].preco], [1, cat.itens[0].id, 2, 'string', 'number']);
  // Separar no estoque: marca a peça, a lista traz foto e quem separou; a maleta pode vir só com as separadas.
  await ok('POST', `/portal/admin/pedidos/${ped.id}/separado`, { produtoId: cat.itens[0].id, separado: true });
  const comSep = (await ok('GET', '/portal/admin/pedidos')).find((p) => p.id === ped.id);
  assert.ok(comSep.itens[0].separado && comSep.itens[0].separadoPor && 'foto' in comSep.itens[0]);
  assert.equal((await ok('GET', `/portal/admin/pedidos/${ped.id}/pecas?separadas=1`)).pecas.length, 1);
  await ok('POST', `/portal/admin/pedidos/${ped.id}/separado`, { todos: true, separado: false });
  assert.equal((await ok('GET', `/portal/admin/pedidos/${ped.id}/pecas?separadas=1`)).pecas.length, 0);
  await ok('POST', `/portal/admin/pedidos/${ped.id}`, { status: 'atendido', resposta: 'Vai na próxima maleta' });
  // Marcado como atendido por engano: reabre e volta para "Aguardando"; reabrir de novo não pode.
  await ok('POST', `/portal/admin/pedidos/${ped.id}/reabrir`, {});
  assert.ok((await ok('GET', '/portal/admin/pedidos?status=novo')).some((x) => x.id === ped.id));
  assert.equal((await chamar('POST', `/portal/admin/pedidos/${ped.id}/reabrir`, {})).status, 400);
  await ok('POST', `/portal/admin/pedidos/${ped.id}`, { status: 'atendido', resposta: 'Vai na próxima maleta' });
  // Link avulso (sem login): nome + CPF têm que bater com o cadastro; o pedido cai nas solicitações.
  {
    const salvoAv = token;
    token = '';
    const catAv = await ok('GET', '/portal/pedido-avulso/catalogo');
    assert.ok(catAv.itens.length > 0 && !('custo' in catAv.itens[0]));
    const errado = await chamar('POST', '/portal/pedido-avulso', { nome: 'Outra Pessoa', cpf: '390.533.447-05', itens: [{ produtoId: catAv.itens[0].id, quantidade: 1 }] });
    assert.equal(errado.status, 400);
    const certo = await ok('POST', '/portal/pedido-avulso', { nome: 'representante teste', cpf: '390.533.447-05', itens: [{ produtoId: catAv.itens[0].id, quantidade: 2 }] });
    assert.equal(certo.pecas, 2);
    token = salvoAv;
    const av = (await ok('GET', '/portal/admin/pedidos')).find((p) => p.numero === certo.numero);
    assert.ok(av && av.pessoaId === ctx.rep.id && /link avulso/.test(av.observacao));
    await ok('POST', `/portal/admin/pedidos/${av.id}`, { status: 'recusado', resposta: 'teste' });
    // Excluir o pedido: some da lista (estoque não muda) e não dá para excluir de novo.
    await ok('DELETE', `/portal/admin/pedidos/${av.id}`);
    assert.ok(!(await ok('GET', '/portal/admin/pedidos?status=recusado')).some((x) => x.id === av.id));
    assert.equal((await chamar('DELETE', `/portal/admin/pedidos/${av.id}`)).status, 404);
  }
  const link = await ok('POST', `/portal/gerar-link/${ctx.rep.id}`);
  token = '';
  const s2 = await ok('POST', `/portal/link/${link.token}`);
  assert.ok(s2.token);
  assert.equal((await chamar('POST', `/portal/link/${link.token}`)).status, 400, 'link de uso único');
  token = salvo;
});

test('CRM: formulário público, quadro, recusa e aprovação que vira representante', async () => {
  const salvo = token;
  token = '';
  const ruim = await chamar('POST', '/publico/candidaturas', { nome: 'Ana', telefone: '27', cidade: 'Serra', uf: 'ES' });
  assert.equal(ruim.status, 400);
  assert.ok(ruim.dados.campos.consentimentoLgpd);
  await ok('POST', '/publico/candidaturas', { nome: 'Candidata Formulário Teste', telefone: '(27) 99888-1234', email: 'cand@exemplo.com', cidade: 'Serra', uf: 'es', modeloInteresse: 'consignado', consentimentoLgpd: true, origem: { utm_source: 'instagram', utm_campaign: 'novembro' } });
  await ok('POST', '/publico/candidaturas', { nome: 'Candidata Formulário Teste', telefone: '27998881234', cidade: 'Serra', uf: 'ES', consentimentoLgpd: true, experiencia: 'Vendo roupas' });
  await ok('POST', '/publico/candidaturas', { nome: 'Robô Preenchendo', telefone: '27911112222', cidade: 'X', uf: 'ES', consentimentoLgpd: true, site: 'http://spam' });
  token = salvo;
  const lista = await ok('GET', '/crm/candidaturas?busca=Formulário');
  assert.equal(lista.length, 1, 'reenvio não duplica');
  assert.equal(lista[0].origem.utm_source, 'instagram');
  assert.ok(!(await ok('GET', '/crm/candidaturas?busca=Robô')).length, 'robô ignorado');
  const id = lista[0].id;
  await ok('PATCH', `/crm/candidaturas/${id}`, { etapa: 'entrevista', nota: 'Conversamos pelo WhatsApp' });
  assert.equal((await chamar('PATCH', `/crm/candidaturas/${id}`, { etapa: 'recusada' })).status, 400, 'recusa exige motivo');
  const c = await ok('GET', `/crm/candidaturas/${id}`);
  assert.equal(c.etapa, 'entrevista');
  assert.ok(c.notas.length >= 2);
  const r = await ok('POST', `/crm/candidaturas/${id}/aprovar`, { modeloTrabalho: 'consignado' });
  const p = await ok('GET', `/pessoas/${r.pessoaId}`);
  assert.equal(p.status, 'ativo');
  assert.equal(p.telefone1, '27998881234');
  // Card arrastado de volta sem querer: "aprovar" de novo só devolve o card para Aprovada, sem criar outra revendedora.
  const funilRec = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
  const etapa = (ch) => funilRec.etapas.find((e) => e.chave === ch).id;
  let card = null;
  for (const l of await ok('GET', `/crm/leads?funilId=${funilRec.id}&busca=Formulário`)) if ((await ok('GET', `/crm/leads/${l.id}`)).candidaturaId === id) card = l;
  assert.ok(card, 'card da candidata no recrutamento');
  assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('aprovada'));
  await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('documentos') });
  const r2 = await ok('POST', `/crm/candidaturas/${id}/aprovar`, { modeloTrabalho: 'consignado' });
  assert.deepEqual([r2.pessoaId, r2.jaAprovada], [r.pessoaId, true]);
  assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('aprovada'), 'card voltou para Aprovada');
  assert.equal((await ok('GET', `/crm/candidaturas/${id}`)).pessoaId, r.pessoaId, 'continua ligada à mesma revendedora');
  const res = await ok('GET', '/crm/resumo');
  assert.ok(res.porOrigem.some((o) => o.origem === 'instagram' && o.aprovadas === 1));
});

test('habilitação da candidata: aprovação comercial, documentos com nome, referências, travas, contrato e aprovação final que libera o pedido', async () => {
  const cfg0 = await ok('GET', '/configuracoes/chave/habilitacao');
  await ok('PUT', '/configuracoes/chave/habilitacao', { ...cfg0, ativo: true, comercial: [], juridico: [] });
  try {
    const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
    const etapa = (ch) => funil.etapas.find((e) => e.chave === ch);
    // Card que veio só do WhatsApp (sem formulário): a aprovação comercial cria a candidatura.
    await ok('POST', '/crm/leads', { funilId: funil.id, etapaId: etapa('entrevista').id, nome: 'Candidata Habilitação Teste', telefone: '(27) 99777-4321', email: 'habil@exemplo.com' });
    for (const ch of ['aprovacao_comercial', 'documentos', 'contrato', 'aprovacao_final', 'aprovada', 'desistencia']) assert.ok(etapa(ch), `etapa ${ch}`);
    assert.ok(etapa('aprovacao_comercial').ordem < etapa('documentos').ordem && etapa('documentos').ordem < etapa('contrato').ordem && etapa('contrato').ordem < etapa('aprovacao_final').ordem && etapa('aprovacao_final').ordem < etapa('aprovada').ordem, 'ordem das etapas');
    let card = null;
    for (let i = 0; i < 30 && !card; i++) {
      card = (await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Habilitação`))[0] ?? null;
      if (!card) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(card, 'card no recrutamento');
    const travou = await chamar('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('contrato').id });
    assert.equal(travou.status, 400);
    assert.match(travou.dados.mensagem, /aprovação comercial/);
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('aprovacao_comercial').id });
    const ap = await ok('POST', `/crm/leads/${card.id}/habilitacao/aprovar-comercial`, { modeloTrabalho: 'consignado' });
    assert.equal(ap.habilitacao, true);
    assert.equal((await ok('GET', `/pessoas/${ap.pessoaId}`)).status, 'triagem', 'revendedora em análise');
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('documentos').id, 'foi para Documentação');
    let h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.deepEqual(h.itens.map((i) => [i.chave, i.status]), [['rg', 'pendente'], ['cpf', 'pendente'], ['comprovante_residencia', 'pendente']]);
    assert.equal(h.referenciasMin, 2);
    assert.ok(h.comercial?.por);
    assert.ok(h.podeJuridico && h.podeComercial);
    assert.equal(h.pendencias.length, 4, '3 documentos + referências');
    // Sem aprovação final, não sai pedido.
    const maleta = await chamar('POST', '/maletas', { representanteId: ap.pessoaId, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }] });
    assert.equal(maleta.status, 400);
    assert.match(maleta.dados.mensagem, /ativa/);
    const travou2 = await chamar('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('contrato').id });
    assert.equal(travou2.status, 400);
    assert.match(travou2.dados.mensagem, /documentação não está completa.*RG/);
    const lista = await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Habilitação`);
    assert.equal(lista[0].habilitacaoFaltam, 5, 'selo no quadro: 3 documentos e 2 referências');
    // A candidata manda pelo link.
    const tok = h.link.split('/').pop();
    const pub = await ok('GET', `/publico/habilitacao/${tok}`);
    assert.equal(pub.aberto, true);
    assert.equal(pub.nome, 'Candidata');
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    assert.equal((await chamar('POST', `/publico/habilitacao/${tok}/documentos`, { item: 'rg', mime: 'text/plain', base64: 'b2k=' })).status, 400, 'só foto ou PDF');
    await ok('POST', `/publico/habilitacao/${tok}/documentos`, { item: 'rg', mime: 'image/png', base64: png, nome: 'IMG_123.png' });
    await ok('POST', `/publico/habilitacao/${tok}/documentos`, { item: 'cpf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 teste').toString('base64') });
    assert.equal((await chamar('PUT', `/publico/habilitacao/${tok}/referencias`, { referencias: [{ nome: 'Mãe Dela', telefone: '27997774321' }, { nome: 'Amiga', telefone: '27911110000' }] })).status, 400, 'referência não pode ser ela mesma');
    await ok('PUT', `/publico/habilitacao/${tok}/referencias`, { referencias: [{ nome: 'Maria Mãe', telefone: '(27) 98888-0001', relacao: 'Mãe' }, { nome: 'Joana Amiga', telefone: '(27) 98888-0002', relacao: 'Amiga' }] });
    // A equipe anexa o comprovante.
    await ok('POST', `/crm/leads/${card.id}/habilitacao/documentos`, { item: 'comprovante_residencia', mime: 'image/png', base64: png });
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    const arq = (ch) => h.itens.find((i) => i.chave === ch).arquivos[0];
    assert.equal(arq('rg').nome, 'RG (frente e verso) - Candidata Habilitação Teste.png', 'arquivo com o nome do documento e da candidata');
    assert.equal(arq('cpf').nome, 'CPF - Candidata Habilitação Teste.pdf');
    assert.deepEqual([arq('rg').origem, arq('comprovante_residencia').origem], ['candidata', 'equipe']);
    assert.equal(h.aConferir, 3);
    assert.equal(h.referencias.length, 2);
    const baixado = await fetch(`${API}/crm/habilitacao/documentos/${arq('rg').id}/arquivo`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(baixado.status, 200);
    assert.equal(baixado.headers.get('content-type'), 'image/png');
    // Jurídico recusa o CPF (precisa de motivo) e a candidata vê.
    assert.equal((await chamar('PATCH', `/crm/habilitacao/documentos/${arq('cpf').id}`, { aprovado: false })).status, 400);
    await ok('PATCH', `/crm/habilitacao/documentos/${arq('cpf').id}`, { aprovado: false, motivo: 'foto ilegível' });
    const pub2 = await ok('GET', `/publico/habilitacao/${tok}`);
    assert.deepEqual(pub2.itens.find((i) => i.chave === 'cpf').motivo, 'foto ilegível');
    await ok('POST', `/publico/habilitacao/${tok}/documentos`, { item: 'cpf', mime: 'image/png', base64: png });
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.equal(h.itens.find((i) => i.chave === 'cpf').arquivos[1].nome, 'CPF (2) - Candidata Habilitação Teste.png');
    // Contrato só sai com o cadastro completo: o card mostra o que falta e as respostas do formulário (no card) completam o cadastro.
    assert.ok(h.dadosFaltando?.length, 'mostra os dados que faltam para o contrato');
    await ok('PATCH', `/pessoas/${ap.pessoaId}`, { cep: '29880000', logradouro: 'Rua das Flores', numero: '10', bairro: 'Centro', estadoCivil: 'solteira', profissao: 'manicure', cidade: 'Mucurici', uf: 'ES' });
    {
      const pg0 = createRequire(import.meta.url)('pg');
      const banco0 = new pg0.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
      await banco0.connect();
      await banco0.query(`update crm_leads set campos_extras = campos_extras || '{"E-mail":"habilitacao.e2e@exemplo.com","Qual seu CPF?":"46820135726","Data de nascimento":"05/03/1990"}'::jsonb where id = $1`, [card.id]);
      await banco0.end();
    }
    const comp = await ok('POST', `/crm/leads/${card.id}/habilitacao/completar-cadastro`);
    assert.ok(comp.preenchidos.includes('documento') && comp.preenchidos.includes('nascimento'), `CPF e nascimento vieram das respostas do formulário: ${JSON.stringify(comp)}`);
    assert.deepEqual(comp.faltando, [], 'cadastro completo para o contrato');
    for (const i of h.itens) for (const a of i.arquivos.filter((x) => x.status === 'enviado')) await ok('PATCH', `/crm/habilitacao/documentos/${a.id}`, { aprovado: true });
    // Documentação completa: o card vai sozinho para o contrato, que é gerado uma vez só.
    await new Promise((r) => setTimeout(r, 400));
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.equal(h.completo, true);
    assert.equal(h.etapa, 'contrato');
    assert.equal(h.contrato?.status, 'pendente');
    const pg = createRequire(import.meta.url)('pg');
    const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
    await banco.connect();
    const { rows } = await banco.query(`select count(*)::int as n from documentos where pessoa_id = $1 and tipo = 'contrato'`, [ap.pessoaId]);
    await banco.end();
    assert.equal(rows[0].n, 1, 'um contrato só');
    const cedo = await chamar('POST', `/crm/leads/${card.id}/habilitacao/aprovar-final`, {});
    assert.equal(cedo.status, 400);
    assert.match(cedo.dados.mensagem, /não foi assinado/);
    // Assina pelo link: vai para a aprovação final.
    const tc = h.contrato.link.split('/').pop();
    // Gatilho "Contrato assinado" (ex.: mandar o vídeo do app): aqui marca uma etiqueta no card.
    const video = await ok('POST', '/crm/gatilhos/midia', { nome: 'App da consultora.mp4', mime: 'video/mp4', base64: Buffer.from('video de teste').toString('base64') });
    assert.match(video.arquivo, /^[0-9a-f]{40}\.mp4$/);
    const gAss = await ok('POST', '/crm/gatilhos', { nome: 'Vídeo do app', funilId: funil.id, evento: 'contrato_assinado', acoes: [{ tipo: 'adicionar_etiqueta', etiqueta: 'Contrato assinado' }, { tipo: 'enviar_mensagem', texto: 'Seja bem-vinda!', midia: video }] });
    assert.equal(gAss.acoes[1].midia.arquivo, video.arquivo, 'o vídeo fica salvo na ação');
    assert.equal((await chamar('POST', '/crm/gatilhos', { nome: 'Sem nada', evento: 'contrato_assinado', acoes: [{ tipo: 'enviar_mensagem', texto: '' }] })).status, 400, 'mensagem vazia sem arquivo é recusada');
    const cod = await ok('POST', `/publico/documentos/${tc}/codigo`, { via: 'email' });
    await ok('POST', `/publico/documentos/${tc}/assinar`, { codigo: cod.codigoDev, nome: 'Candidata Habilitação Teste', cpf: '46820135726', aceite: true });
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('aprovacao_final').id, 'contrato assinado → aprovação final');
    for (let i = 0; i < 30 && !(await ok('GET', `/crm/leads/${card.id}`)).etiquetas.includes('Contrato assinado'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok((await ok('GET', `/crm/leads/${card.id}`)).etiquetas.includes('Contrato assinado'), 'gatilho "Contrato assinado" rodou');
    await ok('DELETE', `/crm/gatilhos/${gAss.id}`);
    const pulo = await chamar('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('aprovada').id });
    assert.equal(pulo.status, 400, 'não pula a aprovação final arrastando');
    const fim = await ok('POST', `/crm/leads/${card.id}/habilitacao/aprovar-final`, {});
    assert.equal(fim.pessoaId, ap.pessoaId);
    assert.equal((await ok('GET', `/pessoas/${ap.pessoaId}`)).status, 'ativo', 'liberada para o pedido');
    const depois = await ok('GET', `/crm/leads/${card.id}`);
    assert.equal(depois.etapaId, etapa('aprovada').id);
    assert.equal(depois.status, 'ganho');
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.ok(h.final?.por);
    // Card já aprovado que foi movido para trás: volta para o pedido liberado sem aprovar de novo.
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('aprovacao_final').id });
    assert.equal((await chamar('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('aprovada').id })).status, 400, 'arrastando continua travado');
    await ok('POST', `/crm/leads/${card.id}/habilitacao/voltar-liberado`, {});
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('aprovada').id);
    await ok('POST', '/crm/habilitacao/lembretes', {});
  } finally {
    await ok('PUT', '/configuracoes/chave/habilitacao', { ...cfg0, ativo: false });
  }
});

test('habilitação no modo manual: equipe move para o contrato, gera os links do contrato e do pedido, e o card avança com os dois assinados', async () => {
  const cfg0 = await ok('GET', '/configuracoes/chave/habilitacao');
  await ok('PUT', '/configuracoes/chave/habilitacao', { ...cfg0, ativo: true, comercial: [], juridico: [], contratoAutomatico: false, referencias: 0 });
  try {
    const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
    const etapa = (ch) => funil.etapas.find((e) => e.chave === ch);
    await ok('POST', '/crm/leads', { funilId: funil.id, etapaId: etapa('entrevista').id, nome: 'Candidata Manual Links', telefone: '(27) 99777-5432', email: 'manual.links@exemplo.com' });
    let card = null;
    for (let i = 0; i < 30 && !card; i++) {
      card = (await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Manual Links`))[0] ?? null;
      if (!card) await new Promise((r) => setTimeout(r, 100));
    }
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('aprovacao_comercial').id });
    const ap = await ok('POST', `/crm/leads/${card.id}/habilitacao/aprovar-comercial`, { modeloTrabalho: 'consignado' });
    const cpfNovo = (() => {
      const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
      const dv = (a) => { const r = (a.reduce((t, x, i) => t + x * (a.length + 1 - i), 0) * 10) % 11; return r === 10 ? 0 : r; };
      n.push(dv(n)); n.push(dv(n));
      return n.join('');
    })();
    await ok('PATCH', `/pessoas/${ap.pessoaId}`, { documento: cpfNovo, nascimento: '1991-04-02', email: 'manual.links@exemplo.com', cep: '29880000', logradouro: 'Rua A', numero: '1', bairro: 'Centro', estadoCivil: 'solteira', profissao: 'manicure', cidade: 'Mucurici', uf: 'ES', rg: '1234567' });
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    for (const item of ['rg', 'cpf', 'comprovante_residencia']) await ok('POST', `/crm/leads/${card.id}/habilitacao/documentos`, { item, mime: 'image/png', base64: png });
    let h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    for (const i of h.itens) for (const a of i.arquivos.filter((x) => x.status === 'enviado')) await ok('PATCH', `/crm/habilitacao/documentos/${a.id}`, { aprovado: true });
    await new Promise((r) => setTimeout(r, 400));
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.equal(h.completo, true);
    assert.equal(h.contratoAutomatico, false);
    assert.equal(h.etapa, 'documentos', 'documentação completa não move o card sozinho');
    assert.equal(h.contrato, null, 'nem gera o contrato');
    // A equipe move para a etapa do contrato: nada é gerado sozinho.
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('contrato').id });
    await new Promise((r) => setTimeout(r, 300));
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.equal(h.contrato, null);
    assert.equal(h.pedido, null);
    assert.equal((await chamar('POST', `/crm/leads/${card.id}/habilitacao/pedido/link`, {})).status, 400, 'sem pedido montado ainda');
    const lc = await ok('POST', `/crm/leads/${card.id}/habilitacao/contrato/link`, {});
    assert.match(lc.link, /\/assinar\//);
    assert.equal((await ok('POST', `/crm/leads/${card.id}/habilitacao/contrato/link`, {})).link, lc.link, 'o mesmo link, sem gerar outro');
    // O pedido já pode ser montado com ela em análise (card na etapa do contrato).
    const m = await ok('POST', '/maletas', { representanteId: ap.pessoaId, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }], liberarExcecao: true });
    const lp = await ok('POST', `/crm/leads/${card.id}/habilitacao/pedido/link`, {});
    assert.match(lp.link, /\/assinar\//);
    assert.equal(lp.numero, m.numero);
    h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.equal(h.pedido.numero, m.numero);
    assert.equal(h.pedido.documento.status, 'pendente');
    const assinar = async (link) => {
      const t = link.split('/').pop();
      const cod = await ok('POST', `/publico/documentos/${t}/codigo`, { via: 'email' });
      await ok('POST', `/publico/documentos/${t}/assinar`, { codigo: cod.codigoDev, nome: 'Candidata Manual Links', cpf: cpfNovo, aceite: true });
    };
    await assinar(lc.link);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('contrato').id, 'só o contrato assinado: continua esperando o pedido');
    await assinar(lp.link);
    let etapaId = null;
    for (let i = 0; i < 30 && etapaId !== etapa('aprovacao_final').id; i++) {
      etapaId = (await ok('GET', `/crm/leads/${card.id}`)).etapaId;
      if (etapaId !== etapa('aprovacao_final').id) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(etapaId, etapa('aprovacao_final').id, 'contrato e pedido assinados → etapa seguinte');
    await ok('POST', `/crm/leads/${card.id}/habilitacao/aprovar-final`, {});
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('aprovada').id);
  } finally {
    await ok('PUT', '/configuracoes/chave/habilitacao', { ...cfg0, ativo: false });
  }
});

test('habilitação: diretoria autoriza mover card travado, documento leva o card para Documentação e histórico de documentos do pedido', async () => {
  const cfg0 = await ok('GET', '/configuracoes/chave/habilitacao');
  await ok('PUT', '/configuracoes/chave/habilitacao', { ...cfg0, ativo: true, comercial: [], juridico: [], gestao: [] });
  try {
    const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
    const etapa = (ch) => funil.etapas.find((e) => e.chave === ch);
    await ok('POST', '/crm/leads', { funilId: funil.id, etapaId: etapa('entrevista').id, nome: 'Candidata Autorizada Teste', telefone: '(27) 99777-1212' });
    let card = null;
    for (let i = 0; i < 30 && !card; i++) {
      card = (await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Autorizada Teste`))[0] ?? null;
      if (!card) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(card);
    assert.equal((await chamar('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('contrato').id })).status, 400, 'travado sem aprovação comercial');
    assert.equal((await ok('GET', '/crm/habilitacao/sou-gestao')).gestao, true, 'acesso total é da gestão');
    // Login de quem autoriza errado: recusa.
    assert.equal((await chamar('POST', `/crm/leads/${card.id}/mover-autorizado`, { etapaId: etapa('contrato').id, motivo: 'teste de autorização', email: process.env.ADMIN_EMAIL, senha: 'errada' })).status, 403);
    assert.equal((await chamar('POST', `/crm/leads/${card.id}/mover-autorizado`, { etapaId: etapa('aprovada').id, motivo: 'pular tudo agora' })).status, 400, 'aprovar continua pelo botão');
    const r = await ok('POST', `/crm/leads/${card.id}/mover-autorizado`, { etapaId: etapa('contrato').id, motivo: 'diretoria liberou por telefone' });
    assert.equal(r.precisouAutorizar, true);
    const d = await ok('GET', `/crm/leads/${card.id}`);
    assert.equal(d.etapaId, etapa('contrato').id);
    assert.ok(d.eventos.some((e) => /autorizada por/.test(e.texto) && /diretoria liberou por telefone/.test(e.texto)), 'histórico com quem autorizou e o motivo');
    // Com o login da diretoria digitado (o certo), também passa.
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('entrevista').id });
    await ok('POST', `/crm/leads/${card.id}/mover-autorizado`, { etapaId: etapa('aprovacao_final').id, motivo: 'autorizado no balcão', email: process.env.ADMIN_EMAIL, senha: process.env.ADMIN_SENHA });
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).etapaId, etapa('aprovacao_final').id);

    // Aprovada no comercial e devolvida para Entrevista: documento que chega leva o card para Documentação.
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('aprovacao_comercial').id });
    await ok('POST', `/crm/leads/${card.id}/habilitacao/aprovar-comercial`, { modeloTrabalho: 'consignado' });
    await ok('PATCH', `/crm/leads/${card.id}`, { etapaId: etapa('entrevista').id });
    const h = await ok('GET', `/crm/leads/${card.id}/habilitacao`);
    assert.ok(h.contato?.telefone, 'telefone para o botão do WhatsApp');
    const tok = h.link.split('/').pop();
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await ok('POST', `/publico/habilitacao/${tok}/documentos`, { item: 'rg', mime: 'image/png', base64: png });
    let etapaAgora = null;
    for (let i = 0; i < 30 && etapaAgora !== etapa('documentos').id; i++) {
      etapaAgora = (await ok('GET', `/crm/leads/${card.id}`)).etapaId;
      if (etapaAgora !== etapa('documentos').id) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(etapaAgora, etapa('documentos').id, 'documento chegou: foi para Documentação');

    // Histórico de documentos da revendedora: pedido assinado anexado fica no ciclo.
    const pessoaId = (await ok('GET', `/crm/leads/${card.id}/habilitacao`)).pessoa.id;
    const hist0 = await ok('GET', `/pessoas/${pessoaId}/historico-documentos`);
    assert.ok(hist0.cadastro.some((x) => x.item === 'rg'), 'documentos do cadastro na ficha');
    const doc = hist0.cadastro.find((x) => x.item === 'rg');
    assert.equal((await fetch(`${API}/pessoas/${pessoaId}/documentos-cadastro/${doc.id}/arquivo`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
    const qualquer = (await ok('GET', '/maletas?aba=todas'))[0];
    if (qualquer) {
      assert.equal((await chamar('POST', `/maletas/${qualquer.id}/anexos`, { tipo: 'pedido_assinado', mime: 'text/plain', base64: 'b2kgdGVzdGU=' })).status, 400);
      const a = await ok('POST', `/maletas/${qualquer.id}/anexos`, { tipo: 'pedido_assinado', mime: 'image/png', base64: png });
      const hr = await ok('GET', `/pessoas/${qualquer.representanteId}/historico-documentos`);
      const ciclo = hr.ciclos.find((c) => c.maleta.id === qualquer.id);
      assert.ok(ciclo.anexos.some((x) => x.id === a.id && x.tipo === 'pedido_assinado'), 'anexo no ciclo do pedido');
      assert.equal((await fetch(`${API}/maletas/anexos/${a.id}/arquivo`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
      await ok('DELETE', `/maletas/anexos/${a.id}`);
    }
  } finally {
    await ok('PUT', '/configuracoes/chave/habilitacao', { ...cfg0, ativo: false });
  }
});

test('catálogo e loja online: peça nova fora do catálogo, gestão libera em lote, site mostra só liberadas com estoque, pedido reserva e fatura', async () => {
  const nova = await ok('POST', '/produtos', { descricao: 'Brinco Loja Online E2E', referencia: 'LOJA1', preco: 8990, custo: 2000 });
  assert.equal(nova.exibeCatalogo, false, 'peça nova entra fora do catálogo');
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: nova.codigoBarras, quantidade: 3 }] });
  const fora = await ok('GET', `/catalogo-gestao/pecas?situacao=fora&busca=Loja%20Online`);
  assert.equal(fora.itens[0]?.id, nova.id);
  assert.equal(fora.itens[0].saldo, 3);
  let lista = await ok('GET', '/publico/loja/produtos?busca=Loja%20Online');
  assert.equal(lista.itens.length, 0, 'fora do catálogo não aparece no site');
  assert.equal((await ok('POST', '/catalogo-gestao/liberar', { ids: [nova.id], liberar: true })).alteradas, 1);
  const lib = await ok('GET', `/catalogo-gestao/pecas?situacao=liberadas&busca=Loja%20Online`);
  assert.equal(lib.itens[0].alteradoPor, 'Administrador');
  lista = await ok('GET', '/publico/loja/produtos?busca=Loja%20Online');
  assert.equal(lista.itens.length, 1);
  assert.equal(lista.itens[0].disponivel, 3);
  assert.equal(lista.itens[0].novo, true);
  assert.match(lista.itens[0].slug, new RegExp(`^brinco-loja-online-e2e--${nova.id}$`));
  const inicio = await ok('GET', '/publico/loja');
  assert.ok(Array.isArray(inicio.categorias));
  const dest = await ok('GET', '/publico/loja/destaques');
  assert.ok(dest.novidades.some((p) => p.id === nova.id));
  const det = await ok('GET', `/publico/loja/produtos/${nova.id}`);
  assert.equal(det.preco, 8990);
  // Carrinho e pedido: não deixa passar do estoque; o pedido segura as peças.
  const conf = await ok('POST', '/publico/loja/carrinho', { itens: [{ produtoId: nova.id, quantidade: 5 }] });
  assert.deepEqual([conf[0].pedida, conf[0].disponivel, conf[0].quantidade], [5, 3, 3]);
  const demais = await chamar('POST', '/publico/loja/pedido', { itens: [{ produtoId: nova.id, quantidade: 4 }], nome: 'Cliente Site Teste', telefone: '27991112233', consentimento: true });
  assert.equal(demais.status, 400);
  const ped = await ok('POST', '/publico/loja/pedido', { itens: [{ produtoId: nova.id, quantidade: 2 }], nome: 'Cliente Site Teste', telefone: '(27) 99111-2233', cidade: 'Vitória', entrega: 'combinar', consentimento: true, origem: { utm_source: 'instagram' } });
  assert.ok(ped.numero > 0 && ped.token);
  assert.equal(ped.total, 17980);
  assert.match(ped.whatsapp, /^https:\/\/wa\.me\/55/);
  assert.equal((await ok('GET', `/publico/loja/produtos/${nova.id}`)).disponivel, 1, 'reservado pelo pedido');
  assert.equal((await ok('GET', `/publico/loja/pedido/${ped.token}`)).status, 'novo');
  const abertos = await ok('GET', '/loja/pedidos?status=abertos');
  const meu = abertos.find((p) => p.numero === ped.numero);
  assert.ok(meu);
  await ok('POST', `/loja/pedidos/${meu.id}/confirmar`, {});
  const fat = await ok('POST', `/loja/pedidos/${meu.id}/faturar`, { pagamentos: [{ forma: 'pix', valor: 17980 }] });
  assert.ok(fat.venda.numero);
  assert.equal((await chamar('POST', `/loja/pedidos/${meu.id}/faturar`, { pagamentos: [{ forma: 'pix', valor: 17980 }] })).status, 400, 'não fatura duas vezes');
  assert.equal((await ok('GET', `/publico/loja/produtos/${nova.id}`)).disponivel, 1, 'saiu do estoque');
  // Outro pedido cancelado libera a peça; tirar do catálogo some do site.
  const ped2 = await ok('POST', '/publico/loja/pedido', { itens: [{ produtoId: nova.id, quantidade: 1 }], nome: 'Cliente Site Dois', telefone: '27991112244', consentimento: true });
  assert.equal((await ok('GET', `/publico/loja/produtos/${nova.id}`)).disponivel, 0);
  const p2 = (await ok('GET', '/loja/pedidos?status=abertos')).find((p) => p.numero === ped2.numero);
  await ok('POST', `/loja/pedidos/${p2.id}/cancelar`, { motivo: 'desistiu' });
  assert.equal((await ok('GET', `/publico/loja/produtos/${nova.id}`)).disponivel, 1);
  await ok('POST', '/catalogo-gestao/liberar', { filtro: { busca: 'Loja Online E2E' }, liberar: false });
  assert.equal((await chamar('GET', `/publico/loja/produtos/${nova.id}`)).status, 404);
  // Na lista de Produtos: filtro do catálogo e ações em lote (catálogo e desativar).
  let lp = await ok('GET', `/produtos?busca=Loja%20Online%20E2E&catalogo=nao&estoque=com`);
  assert.ok(lp.itens.some((i) => i.id === nova.id && i.exibeCatalogo === false));
  assert.equal((await ok('POST', '/produtos/lote', { ids: [nova.id], catalogo: true })).alteradas, 1);
  assert.equal((await ok('GET', `/produtos/${nova.id}`)).exibeCatalogo, true);
  assert.equal((await ok('POST', '/produtos/lote', { ids: [nova.id], catalogo: false })).alteradas, 1);
  assert.equal((await ok('GET', `/produtos?busca=Loja%20Online%20E2E&estoque=sem`)).itens.some((i) => i.id === nova.id), false);
  assert.equal((await ok('POST', '/produtos/lote', { ids: [nova.id], ativo: false })).alteradas, 1);
  lp = await ok('GET', `/produtos?busca=Loja%20Online%20E2E`);
  assert.equal(lp.itens.some((i) => i.id === nova.id), false, 'desativada some da lista');
  assert.equal((await ok('POST', '/produtos/lote', { ids: [nova.id], ativo: true })).alteradas, 1);
});

test('gamificação: score, pontos automáticos sem duplicar, prêmio, resgate e cancelamento', async () => {
  const sc = await ok('GET', `/rede/${ctx.rep.id}/score`);
  assert.ok(['A', 'B', 'C', 'D', 'nova'].includes(sc.faixa));
  assert.ok(sc.score === null || (sc.score >= 0 && sc.score <= 1000));
  const rede = await ok('GET', '/rede/score');
  assert.ok(rede.some((x) => x.pessoaId === ctx.rep.id));

  await ok('POST', '/pontos/apurar');
  const s1 = (await ok('GET', `/rede/${ctx.rep.id}/score`)).saldoPontos;
  await ok('POST', '/pontos/apurar');
  assert.equal((await ok('GET', `/rede/${ctx.rep.id}/score`)).saldoPontos, s1, 'apurar de novo não duplica');

  await ok('POST', '/pontos/ajuste', { pessoaId: ctx.rep.id, pontos: 500, motivo: 'Bônus de boas-vindas' });
  assert.equal((await chamar('POST', '/pontos/ajuste', { pessoaId: ctx.rep.id, pontos: -999999, motivo: 'Erro' })).status, 400, 'não fica negativo');
  const premio = await ok('POST', '/pontos/premios', { nome: 'Kit de vitrine', pontos: 300, estoque: 1 });

  const salvo = token;
  const link = await ok('POST', `/portal/gerar-link/${ctx.rep.id}`);
  token = '';
  token = (await ok('POST', `/portal/link/${link.token}`)).token;
  const antes = await ok('GET', '/portal/pontos');
  assert.equal(antes.saldo, s1 + 500);
  assert.ok(antes.premios.some((p) => p.id === premio.id));
  const r = await ok('POST', '/portal/pontos/resgatar', { premioId: premio.id });
  assert.equal((await ok('GET', '/portal/pontos')).saldo, s1 + 200);
  assert.equal((await chamar('POST', '/portal/pontos/resgatar', { premioId: premio.id })).status, 400, 'estoque acabou');
  token = salvo;

  const pend = await ok('GET', '/pontos/resgates');
  assert.ok(pend.some((x) => x.id === r.id));
  await ok('POST', `/pontos/resgates/${r.id}`, { status: 'cancelado', observacao: 'Sem estoque físico' });
  assert.equal((await chamar('POST', `/pontos/resgates/${r.id}`, { status: 'entregue' })).status, 400);
  assert.equal((await ok('GET', `/rede/${ctx.rep.id}/score`)).saldoPontos, s1 + 500, 'cancelamento devolve os pontos');
  assert.equal((await ok('GET', '/pontos/premios')).find((p) => p.id === premio.id).estoque, 1, 'e o prêmio volta');

  const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  const rk = await ok('GET', `/pontos/ranking?mes=${mes}`);
  assert.ok(Array.isArray(rk));
  assert.ok(Array.isArray(await ok('GET', '/pontos/niveis/sugestoes')));
  assert.equal((await chamar('GET', '/pontos/ranking?mes=2026-13')).status, 400);
});

test('formulários: monta, publica, valida, resume o NPS e cadastra cliente sem duplicar', async () => {
  const modelos = await ok('GET', '/formularios/modelos');
  const nps = modelos.find((m) => m.chave === 'nps');
  const semNome = await chamar('POST', '/formularios', { ...modelos.find((m) => m.chave === 'cliente'), campos: [{ id: 'a', tipo: 'texto', rotulo: 'A', obrigatorio: true }] });
  assert.equal(semNome.status, 400, 'cadastrar cliente exige pergunta de nome e de telefone');
  assert.equal((await chamar('POST', '/formularios', { titulo: 'Ruim', campos: [{ id: 'x', tipo: 'escolha', rotulo: 'X', opcoes: ['só uma'] }] })).status, 400);
  const f = await ok('POST', '/formularios', { ...nps, slug: 'pesquisa-loja' });
  assert.equal(f.slug, 'pesquisa-loja');
  const f2 = await ok('POST', '/formularios', { ...nps, slug: 'pesquisa-loja' });
  assert.equal(f2.slug, 'pesquisa-loja-2', 'endereço repetido ganha sufixo');
  const cad = await ok('POST', '/formularios', modelos.find((m) => m.chave === 'cliente'));

  const salvo = token;
  token = '';
  const pub = await ok('GET', '/publico/formularios/pesquisa-loja');
  assert.equal(pub.acao, undefined, 'a página pública não mostra o que acontece por trás');
  const erro = await chamar('POST', '/publico/formularios/pesquisa-loja', { respostas: { nota: 11 } });
  assert.equal(erro.status, 400);
  assert.ok(erro.dados.campos.nota);
  for (const n of [10, 9, 8, 3]) await ok('POST', '/publico/formularios/pesquisa-loja', { respostas: { nota: n, onde: 'Na loja' }, origem: { utm_campaign: 'novembro', hack: 'x' } });
  assert.equal((await chamar('POST', `/publico/formularios/${cad.slug}`, { respostas: { nome: 'Cliente Form', telefone: '27988887777' } })).status, 400, 'sem a autorização LGPD');
  await ok('POST', `/publico/formularios/${cad.slug}`, { respostas: { nome: 'Cliente Formulário', telefone: '(27) 98888-7777', gosta: ['Anéis'] }, consentimento: true });
  await ok('POST', `/publico/formularios/${cad.slug}`, { respostas: { nome: 'Cliente Formulário', telefone: '27988887777', email: 'cli@exemplo.com' }, consentimento: true });
  token = salvo;

  const r = await ok('GET', `/formularios/${f.id}/respostas`);
  assert.equal(r.total, 4);
  const notas = r.resumo.find((x) => x.campo === 'nota');
  assert.equal(notas.nps, 25, '2 promotores, 1 neutro, 1 detrator');
  assert.equal(r.resumo.find((x) => x.campo === 'onde').contagem['Na loja'], 4);
  assert.deepEqual(Object.keys(r.linhas[0].origem), ['utm_campaign'], 'só guarda utm conhecidos');
  const clientes = (await ok('GET', '/pessoas?tipo=cliente&busca=Cliente Formulário')).itens;
  assert.equal(clientes.length, 1, 'mesmo telefone não duplica o cliente');
  assert.equal((await ok('GET', `/pessoas/${clientes[0].id}`)).email, 'cli@exemplo.com', 'segunda resposta completa o cadastro');

  await ok('PATCH', `/formularios/${f.id}`, { ativo: false });
  token = '';
  assert.equal((await chamar('GET', '/publico/formularios/pesquisa-loja')).status, 404, 'encerrado sai do ar');
  token = salvo;
});

test('marketing: custo por candidata e por aprovada, retorno e investimento vindo do Meta', async () => {
  const c = await ok('POST', '/marketing/campanhas', { nome: 'Revendedoras novembro', canal: 'meta', utmCampaign: 'Novembro', investimento: 50000, metaCampanhaId: '120000001' });
  assert.equal(c.utmCampaign, 'novembro');
  assert.equal((await chamar('POST', '/marketing/campanhas', { nome: 'Outra', canal: 'meta', utmCampaign: 'novembro' })).status, 409, 'código repetido');
  let res = await ok('GET', '/marketing/resultados');
  let l = res.linhas.find((x) => x.utm === 'novembro');
  assert.equal(l.candidatas, 1);
  assert.equal(l.aprovadas, 1);
  assert.equal(l.respostas, 4);
  assert.equal(l.custoPorCandidata, 50000);
  assert.equal(l.custoPorAprovada, 50000);
  await ok('POST', '/publico/candidaturas', { nome: 'Candidata Sem Campanha', telefone: '27911223344', cidade: 'Serra', uf: 'ES', consentimentoLgpd: true, origem: { utm_campaign: 'codigo-solto' } });
  const r2 = await ok('GET', '/marketing/resultados');
  const solto = r2.linhas.find((x) => x.utm === 'codigo-solto');
  assert.equal(solto.campanha, null);
  assert.equal(solto.custoPorCandidata, null, 'sem campanha não tem custo');
  assert.equal(r2.totais.candidatas, 1, 'totais contam só campanhas cadastradas');
  assert.equal(r2.totais.candidatasComCodigoSemCampanha, 1);

  assert.equal((await chamar('POST', '/marketing/sincronizar-meta')).status, 503, 'sem a integração ligada');
  await ok('PUT', '/integracoes/meta_ads', { valores: { META_ADS_CONTA: 'act_999', META_ADS_TOKEN: 'token-meta-teste' } });
  assert.ok((await ok('POST', '/integracoes/meta_ads/testar')).mensagem.includes('Aritana Semijoias'));
  const s = await ok('POST', '/marketing/sincronizar-meta');
  assert.equal(s.atualizadas, 1);
  res = await ok('GET', '/marketing/resultados');
  l = res.linhas.find((x) => x.utm === 'novembro');
  assert.equal(l.investimento, 12345, 'soma das duas páginas do Meta');
  assert.equal(l.campanha.sincronizado, true);
  // Meta mês a mês vira lançamento por mês; gastos à mão somam (com campanha) ou entram só no custo geral (sem).
  const gs = await ok('GET', '/marketing/gastos');
  assert.deepEqual(gs.filter((g) => g.origem === 'meta').map((g) => [g.competencia, g.valor]).sort(), [['2026-10', 10000], ['2026-11', 2345]]);
  const mesAtual = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7);
  const g1 = await ok('POST', '/marketing/gastos', { competencia: mesAtual, campanhaId: c.id, descricao: 'Impulsionamento extra', valor: 5000 });
  await ok('POST', '/marketing/gastos', { competencia: mesAtual, descricao: 'Influenciadora', valor: 3000 });
  assert.equal((await chamar('POST', '/marketing/gastos', { competencia: '2026-13', descricao: 'x', valor: 1 })).status, 400);
  assert.equal((await ok('GET', '/marketing/resultados')).linhas.find((x) => x.utm === 'novembro').investimento, 12345 + 5000, 'gasto à mão soma na campanha');
  assert.equal(typeof (await ok('GET', '/marketing/resultados')).linhas.find((x) => x.utm === 'novembro').leads, 'number');
  const mensal = await ok('GET', '/marketing/mensal');
  assert.equal(mensal.linhas.length, 12);
  const atual = mensal.linhas.find((x) => x.mes === mesAtual);
  const esperado = (await ok('GET', `/marketing/gastos?competencia=${mesAtual}`)).reduce((a, g) => a + g.valor, 0);
  assert.equal(atual.investimento, esperado, 'mês = gastos lançados + Meta do mês (campanha com meses do Meta não é rateada)');
  assert.ok(mensal.totais.investimento >= esperado);
  assert.equal((await chamar('DELETE', `/marketing/gastos/${gs.find((g) => g.origem === 'meta').id}`)).status, 400, 'gasto do Meta só muda sincronizando');
  await ok('DELETE', `/marketing/gastos/${g1.id}`);
  // sincronizar de novo não duplica os meses do Meta
  await ok('POST', '/marketing/sincronizar-meta');
  assert.equal((await ok('GET', '/marketing/gastos')).filter((g) => g.origem === 'meta').length, 2);
  await ok('PUT', '/integracoes/meta_ads', { valores: { META_ADS_TOKEN: 'token-errado-123456' } });
  assert.equal((await chamar('POST', '/marketing/sincronizar-meta')).status, 503);
});

test('Marketing › Meta: configurar pela lista, campanhas, pausar, orçamento, catálogo, públicos, leads e página', async () => {
  const sim = async (corpo) => (await fetch('http://localhost:3199/__meta', corpo ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) } : undefined)).json();
  await ok('PUT', '/integracoes/meta_ads', { valores: { META_ADS_CONTA: '', META_ADS_TOKEN: 'token-meta-teste' } });
  // Sem conta escolhida, o painel pede para configurar.
  assert.equal((await chamar('GET', '/marketing/meta/painel')).status, 400);
  // Configuração guiada: o sistema lista o que o token enxerga.
  const op = await ok('GET', '/marketing/meta/opcoes');
  assert.deepEqual(op.contas, [{ id: 'act_999', nome: 'Aritana Semijoias', moeda: 'BRL', ativa: true }]);
  assert.deepEqual(op.paginas, [{ id: '700001', nome: 'Aritana Semijoias' }]);
  assert.deepEqual(op.catalogos, [{ id: '880001', nome: 'Catálogo Aritana', negocio: 'Aritana' }], 'acha o catálogo pelo portfólio da conta de anúncios');
  assert.ok(op.permissoes.includes('catalog_management'));
  const funil = op.funis.find((f) => /client/i.test(f.nome)) ?? op.funis[0];
  assert.equal((await chamar('PUT', '/marketing/meta/config', { catalogoLink: 'http://sem-https.com' })).status, 400);
  const est = await ok('PUT', '/marketing/meta/config', { conta: 'act_999', paginaId: '700001', catalogoId: '880001', catalogoLink: 'https://aritanaonline.com.br/loja', leadsFunilId: funil.id, leadsAuto: true });
  assert.equal(est.conta, 'act_999');
  assert.equal(est.leadsAuto, true);

  // Painel: resultados do período com status e orçamento.
  const p = await ok('GET', '/marketing/meta/painel?de=2026-11-01&ate=2026-11-15');
  assert.equal((await sim()).ultimoPeriodo, '{"since":"2026-11-01","until":"2026-11-15"}');
  const c1 = p.linhas.find((l) => l.id === '120000001');
  assert.deepEqual([c1.gasto, c1.cliques, c1.leads, c1.conversas, c1.custoPorLead, c1.custoPorClique, c1.ctr, c1.orcamentoDiario, c1.situacao], [15000, 200, 10, 5, 1500, 75, 2, 5000, 'ACTIVE']);
  assert.equal(p.linhas.find((l) => l.id === '120000002').gasto, 0, 'pausada sem gasto aparece');
  assert.equal(p.linhas.find((l) => l.id === '120000009').situacao, 'ARCHIVED', 'apagada que gastou no período entra só com os números');
  assert.equal(p.totais.gasto, 17000);
  assert.equal((await ok('GET', '/marketing/meta/painel?nivel=adset&pai=120000001')).linhas[0].nome, 'Mulheres 25-45 ES');
  // Anúncios do conjunto, com a imagem de cada criativo (foto ou miniatura do vídeo) e o link da prévia.
  const ads = (await ok('GET', '/marketing/meta/painel?nivel=ad&pai=130000001')).linhas;
  assert.deepEqual(ads.map((a) => [a.nome, a.imagem, a.previa]), [['Anúncio foto maleta', 'https://scontent.example/criativo-maleta.jpg', 'https://fb.me/previa-140000001'], ['Anúncio vídeo', 'https://scontent.example/mini-video.jpg', null]]);
  assert.equal((await chamar('GET', '/marketing/meta/painel?de=2026-11-20&ate=2026-11-01')).status, 400);

  // Pausar, ativar e orçamento: só na conta escolhida.
  assert.equal((await ok('POST', '/marketing/meta/itens/120000001/status', { status: 'PAUSED' })).para, 'PAUSED');
  assert.equal((await sim()).campanhas[0].status, 'PAUSED');
  await ok('POST', '/marketing/meta/itens/120000001/status', { status: 'ACTIVE' });
  assert.equal((await ok('POST', '/marketing/meta/itens/120000001/orcamento', { diario: 8000 })).de, 5000);
  assert.equal((await sim()).campanhas[0].daily_budget, '8000');
  assert.equal((await chamar('POST', '/marketing/meta/itens/120000002/orcamento', { diario: 8000 })).status, 400, 'orçamento total não muda por aqui');
  assert.equal((await chamar('POST', '/marketing/meta/itens/120000777/status', { status: 'PAUSED' })).status, 400, 'item de outra conta');
  assert.equal((await chamar('POST', '/marketing/meta/itens/120000001/orcamento', { diario: 50 })).status, 400);
  assert.equal((await chamar('POST', '/marketing/meta/itens/abc/status', { status: 'PAUSED' })).status, 400);

  // Catálogo: só produto ativo, do catálogo, com foto https.
  const prods = (await ok('GET', '/produtos?busca=')).itens ?? [];
  const alvo = prods[0];
  {
    const pg = createRequire(import.meta.url)('pg');
    const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
    await banco.connect();
    // Como o sistema guarda (foto enviada pela tela) e uma foto de fora.
    await banco.query(`update produtos set fotos = '["/api/fotos/peca.jpg","https://cdn.exemplo.com/peca-2.jpg"]'::jsonb, ativo = true, exibe_catalogo = true where id = $1`, [alvo.id]);
    await banco.end();
  }
  const cat = await ok('POST', '/marketing/meta/catalogo/sincronizar');
  assert.ok(cat.enviados >= 1);
  const item = (await sim()).catalogo.find((x) => x.data.id === alvo.referencia);
  assert.equal(item.method, 'UPDATE');
  assert.equal(item.data.price, `${(alvo.preco / 100).toFixed(2)} BRL`);
  assert.equal(item.data.link, `https://aritanaonline.com.br/loja?produto=${encodeURIComponent(alvo.referencia)}`);
  assert.equal(item.data.image_link, 'http://localhost:3100/api/fotos/peca.jpg', 'foto do sistema vai com o endereço completo');
  assert.deepEqual(item.data.additional_image_link, ['https://cdn.exemplo.com/peca-2.jpg']);
  assert.ok(['in stock', 'out of stock'].includes(item.data.availability));

  // Públicos: só quem autorizou (LGPD), em SHA-256; menos de 100 o Meta não aceita.
  const antes = await ok('GET', '/marketing/meta/publicos/previa?origem=clientes');
  assert.equal((await chamar('POST', '/marketing/meta/publicos', { origem: 'clientes' })).status, 400);
  for (let i = 0; i < 110; i += 22) await Promise.all(Array.from({ length: 22 }, (_, k) => ok('POST', '/pessoas', { tipo: 'cliente', nome: `Cliente Publico ${i + k}`, telefone1: `2799700${String(1000 + i + k)}`, email: i + k < 5 ? `Publico${i + k}@Exemplo.com ` : null, consentimentoLgpd: i + k < 105 })));
  const previa = await ok('GET', '/marketing/meta/publicos/previa?origem=clientes');
  assert.equal(previa.comAutorizacao - antes.comAutorizacao, 105);
  assert.equal(previa.semAutorizacao - antes.semAutorizacao, 5, 'sem autorização fica de fora');
  const pub = await ok('POST', '/marketing/meta/publicos', { origem: 'clientes' });
  assert.equal(pub.enviados, previa.comAutorizacao);
  const carga = (await sim()).enviados[pub.id];
  assert.deepEqual(carga.schema, ['PHONE', 'EMAIL']);
  const { createHash } = await import('node:crypto');
  const sha = (t) => createHash('sha256').update(t).digest('hex');
  assert.ok(carga.data.some((l) => l[0] === sha('5527997001000') && l[1] === sha('publico0@exemplo.com')), 'telefone com 55 e e-mail minúsculo, embaralhados');
  assert.ok(!JSON.stringify(carga).includes('2799700'), 'nenhum telefone sai em claro');
  const lista = await ok('GET', '/marketing/meta/publicos');
  assert.equal(lista.find((x) => x.id === pub.id).origem, 'clientes');
  assert.equal(lista.find((x) => x.id === '600000').tipo, 'outro');
  assert.equal((await ok('POST', `/marketing/meta/publicos/${pub.id}/atualizar`)).enviados, previa.comAutorizacao);
  assert.equal((await chamar('POST', '/marketing/meta/publicos/600000/atualizar')).status, 400, 'público que não é do sistema');
  const sem = await ok('POST', `/marketing/meta/publicos/${pub.id}/semelhante`, { percentual: 2 });
  assert.equal((await sim()).publicos.find((x) => x.id === sem.id).spec, '{"type":"similarity","ratio":0.02,"country":"BR"}');

  // Leads de formulário: entram no CRM uma vez só; sem telefone não vira card.
  await sim({ semLeadsRetrieval: true });
  const negado = await chamar('POST', '/marketing/meta/leads/importar');
  assert.equal(negado.status, 503);
  assert.equal(negado.dados.permissaoFaltando, 'leads_retrieval', 'diz qual permissão falta');
  await sim({ semLeadsRetrieval: false });
  const imp = await ok('POST', '/marketing/meta/leads/importar');
  assert.deepEqual([imp.novos, imp.semTelefone, imp.repetidos], [2, 1, 0]);
  assert.deepEqual(await ok('POST', '/marketing/meta/leads/importar').then((r) => [r.novos, r.semTelefone]), [0, 0], 'repetir não duplica');
  assert.equal((await ok('GET', '/marketing/meta/leads/formularios'))[0].importados, 3);
  const quadro = await ok('GET', `/crm/funis/${funil.id}/quadro`).catch(() => null);
  if (quadro) assert.ok(JSON.stringify(quadro).includes('Lead Do Instagram'));

  // Página.
  const pg = await ok('GET', '/marketing/meta/pagina');
  assert.deepEqual([pg.seguidores, pg.publicacoes[0].curtidas, pg.publicacoes[0].comentarios, pg.publicacoes[0].compartilhamentos], [5400, 42, 7, 3]);

  // Token vencido: mensagem clara, sem derrubar a tela.
  await ok('PUT', '/integracoes/meta_ads', { valores: { META_ADS_TOKEN: 'token-errado-123456' } });
  const venc = await chamar('GET', '/marketing/meta/painel');
  assert.equal(venc.status, 503);
  assert.match(venc.dados.mensagem, /venceu ou foi revogado/);
});

test('Jueri pela API: testa a conexão, simula sem gravar, importa tudo e repetir não duplica', async () => {
  assert.equal((await ok('GET', '/jueri')).configurado, false);
  const local = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  assert.equal((await chamar('POST', '/jueri/importar', { simular: true, etapas: ['produtos'], localId: local.id })).status, 400, 'sem token');
  await ok('PUT', '/integracoes/jueri', { valores: { JUERI_CLIENTE_ID: '11566', JUERI_TOKEN: 'token-jueri-teste' } });
  assert.match((await ok('POST', '/integracoes/jueri/testar')).mensagem, /2 categoria/);

  const esperar = async () => {
    for (let i = 0; i < 100; i++) {
      const s = (await ok('GET', '/jueri')).execucao;
      if (s.situacao !== 'rodando') return s;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('importação não terminou');
  };
  const todas = ['cadastros', 'produtos', 'pessoas', 'maletas', 'financeiro', 'pagar', 'historico', 'fotos'];
  await ok('POST', '/jueri/importar', { simular: true, etapas: todas, localId: local.id });
  assert.equal((await chamar('POST', '/jueri/importar', { simular: true, etapas: todas, localId: local.id })).status, 400, 'uma de cada vez');
  let ex = await esperar();
  assert.equal(ex.situacao, 'concluida', ex.erro);
  assert.equal(ex.partes['Produtos'].criados, 3, 'o sem preço entra inativo');
  assert.equal(ex.partes['Produtos'].falhas, 0);
  assert.ok(ex.partes['Produtos'].avisos.some((a) => a.startsWith('1 produto(s) sem preço')));
  assert.equal(ex.partes['Revendedoras'].criados, 2);
  assert.equal(ex.partes['Maletas abertas'].criados, 1);
  assert.match(ex.partes['Maletas abertas'].erros[0], /9999/);
  assert.equal(ex.partes['Contas a receber'].criados, 4, 'só as contas em aberto, inclusive com nomes de campo fora da documentação e uma por parcela');
  assert.equal(ex.partes['Contas a receber'].ignorados, 2, 'linha repetida e conta zerada');
  // Contas a pagar: o caminho é descoberto (o primeiro dá 404), só as em aberto, saldo após pagamento parcial.
  assert.equal(ex.partes['Contas a pagar'].criados, 4, JSON.stringify(ex.partes['Contas a pagar']));
  assert.equal(ex.partes['Contas a pagar'].erros?.length ?? 0, 0, 'sem valor no Jueri é aviso, não problema');
  assert.ok(ex.partes['Contas a pagar'].avisos.some((x) => x.startsWith('R$ 2.850,00 a pagar')), JSON.stringify(ex.partes['Contas a pagar'].avisos));
  assert.ok(ex.partes['Contas a pagar'].avisos.some((x) => /1 conta\(s\) a pagar sem valor.*74/.test(x)));
  assert.ok(ex.partes['Contas a pagar'].avisos.some((x) => /1 linha\(s\) repetidas/.test(x)), 'a repetida de verdade continua entrando uma vez só');
  assert.ok(ex.partes['Maletas abertas'].motivos['produto(s) não encontrados: #'] === 1, 'problemas agrupados por motivo');
  assert.ok(ex.estruturas.pedidoItem.includes('fk_produto_id'));
  assert.equal((await chamar('GET', '/produtos/codigo/7899990090010')).status, 404, 'simulação não grava');
  assert.equal(ex.partes['Histórico de acertos'].criados, 4, JSON.stringify(ex.partes['Histórico de acertos']));
  assert.ok(ex.partes['Histórico de acertos'].avisos.some((x) => /1 acerto\(s\) sem a quantidade vendida por peça/.test(x)), JSON.stringify(ex.partes['Histórico de acertos'].avisos));
  assert.ok(ex.estruturas.pedidoBaixadoItem.includes('quantidade_vendida'));
  // Conferência do histórico: contagem e nomes de campos, sem gravar e sem valores pessoais.
  const ver = await ok('POST', '/jueri/historico/verificar');
  assert.equal(ver.acertosBaixados, 4);
  assert.ok(ver.camposDoItem.includes('quantidade_vendida') && ver.temQuantidadeVendida && ver.temPreco);
  assert.ok(!JSON.stringify(ver).includes('Revendedora API Jueri'), 'não mostra nomes');
  assert.equal((await ok('GET', '/indicadores/historico')).jueri.acertos, 0, 'simulação não grava o histórico');

  await ok('POST', '/jueri/importar', { simular: false, etapas: todas, localId: local.id, comissaoRepresentantePb: 1000 });
  ex = await esperar();
  assert.equal(ex.situacao, 'concluida', ex.erro);
  {
    const ap = (await ok('GET', '/financeiro/titulos?tipo=pagar&busca=Jueri')).itens ?? [];
    const todasP = (await ok('GET', '/financeiro/titulos?tipo=pagar')).itens.filter((t) => /Banho de ouro lote 12|Conta a pagar nº (71|72)/.test(t.descricao));
    assert.equal(todasP.length, 4, JSON.stringify(todasP.map((t) => t.descricao)));
    assert.equal(todasP.filter((t) => t.descricao.startsWith('Banho de ouro')).length, 2, 'recorrente: um título por mês');
    const banho = todasP.find((t) => t.descricao.startsWith('Banho de ouro') && t.vencimento === '2026-12-15');
    assert.ok(banho.pessoaId, 'fornecedor ligado pelo id do Jueri');
    assert.ok(banho.planoContaId, 'categoria "Aluguel e condomínio" achou a conta do plano com o mesmo nome');
    assert.ok(todasP.find((t) => t.descricao.includes('nº 71')).pessoaId, 'fornecedor ligado pelo objeto');
    assert.match(todasP.find((t) => t.descricao.includes('nº 72')).descricao, /Energia ES/, 'sem cadastro: nome na descrição');
    void ap;
  }
  // Numeração: a maleta aberta que veio do Jueri fica com o número do pedido de lá (se estiver livre),
  // e as maletas novas continuam depois do maior pedido do Jueri.
  const abertasJ = await ok('GET', '/maletas?aba=abertas');
  assert.equal(abertasJ.find((x) => x.representante === 'Revendedora API Jueri')?.numero, 45, 'mesmo número do pedido no Jueri');
  const maiorAntes = Math.max(...abertasJ.map((x) => x.numero), 46);
  const mNova = await ok('POST', '/maletas', { representanteId: ctx.rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }], liberarExcecao: true });
  assert.ok(mNova.numero > 46, `maleta nova (${mNova.numero}) continua depois do maior pedido do Jueri (46)`);
  assert.ok(mNova.numero > maiorAntes || mNova.numero > 46);
  await ok('POST', `/maletas/${mNova.id}/cancelar`, { motivo: 'teste de numeração' });
  const p = await ok('GET', '/produtos/codigo/7899990090010');
  assert.equal(p.preco, 5990);
  assert.equal(p.precoAtacado, 3990);
  assert.equal(p.custo, 1650, 'sem custo_total: soma bruto + banho + insumos');
  assert.deepEqual(p.custos, { bruto: 1000, insumos: 150, banhoOuro: 500 });
  assert.equal(p.fcpPb, 200);
  assert.equal(p.ean, '7891112223334', 'numero_ean do Jueri');
  assert.equal(p.custos.insumos, 150);
  // Fotos: as duas imagens de verdade foram baixadas e guardadas; a "foto" que é HTML foi recusada.
  assert.equal(p.fotos.length, 2);
  assert.ok(p.fotos.every((f) => /^\/api\/fotos\/[a-f0-9]{40}\.webp$/.test(f)), 'convertidas para WebP leve');
  const img = await fetch(API.replace(/\/api$/, '') + p.fotos[0]);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.equal((await fetch(API + '/fotos/..%2F..%2Fetc%2Fpasswd')).status, 404, 'só nomes de foto válidos');
  assert.equal(ex.partes['Fotos'].criados, 2);
  assert.equal((await ok('GET', '/produtos/codigo/7899990090027')).fotos.length, 0, 'imagem padrão "sem foto" do Jueri não vira foto');
  assert.equal(ex.partes['Fotos'].falhas, 1);
  assert.equal(p.camposExtras['Número da peça'], 'P-77');
  const cat = (await ok('GET', '/produtos/categorias')).find((c) => c.id === p.categoriaId);
  assert.equal(cat.caminho, 'Anel API › Solitário API');
  assert.equal((await ok('GET', '/estoque/rastreio/7899990090010')).porLocal.find((l) => l.tipo === 'deposito').quantidade, 7);

  const reps = (await ok('GET', '/pessoas?tipo=representante&busca=API Jueri')).itens;
  const rev = reps.find((x) => x.nome === 'Revendedora API Jueri');
  assert.equal(rev.lider, 'Líder API Jueri');
  const ficha = await ok('GET', `/pessoas/${rev.id}`);
  assert.equal(ficha.telefone3, '2733334444');
  assert.equal(ficha.genero, 'Feminino');
  assert.equal(ficha.maletas.length, 1);
  const lider = await ok('GET', `/pessoas/${reps.find((x) => x.nome === 'Líder API Jueri').id}`);
  assert.equal(lider.tipoRevendedor, 'Revendedora líder');
  assert.equal(lider.localTrabalho, 'Escola Estadual');
  assert.equal(lider.referencias[0].nome, 'Maria Referência');
  const repJ = await ok('GET', `/pessoas/${reps.find((x) => x.nome === 'Representante API Jueri').id}`);
  assert.equal(repJ.comissaoPb, 1000);
  assert.equal(repJ.metaMensal, 250000);

  const m = await ok('GET', `/maletas/${ficha.maletas[0].id}`);
  assert.equal(m.dataLimite, '2026-12-01');
  const pecas = m.itens.reduce((a, i) => a + i.enviada, 0);
  assert.equal(pecas, 3, 'só o que ainda está com ela; a peça vendida no Jueri não entra');
  assert.equal((await ok('GET', '/estoque/rastreio/7899990090010')).porLocal.find((l) => l.tipo === 'deposito').quantidade, 7, 'maleta não tira do estoque da empresa');

  const fin = await ok('GET', `/pessoas/${rev.id}`);
  assert.ok(fin.titulos.some((t) => t.valor === 15000 && t.status === 'aberto'));
  const finLider = await ok('GET', `/pessoas/${lider.id}`);
  assert.ok(finLider.titulos.some((t) => t.valor === 4500 && t.vencimento === '2026-12-20'), 'valor e vencimento achados por nome parecido');
  assert.ok(finLider.titulos.some((t) => t.valor === 10000 && t.vencimento === '2027-01-05'), 'parcela 2/2 ligada pelo nome do contato');
  assert.ok(fin.titulos.some((t) => t.valor === 6000), 'parcela 1/2 ligada pelo id e tipo do contato, com o saldo após pagamento parcial');

  // Histórico: só relatório. Soma por mês, por consultora e por produto; não mexe em estoque nem maletas.
  const h = await ok('GET', '/indicadores/historico');
  assert.equal(h.jueri.acertos, 4);
  assert.equal(h.jueri.vendido, 2 * 5990 + 3 * 3000 + 1000 + 10000, 'inclui o pedido sem quantidade vendida, pelo total conferido pela comissão');
  assert.equal(h.linhas.find((l) => l.mes === '2026-11').jueri, 10000);
  assert.equal(h.jueri.de, '2026-09-02');
  assert.equal(h.linhas.find((l) => l.mes === '2026-09').jueri, 2 * 5990);
  assert.equal(h.linhas.find((l) => l.mes === '2026-09').sell_through_pb, 4000, '2 de 5 peças');
  assert.equal(h.linhas.find((l) => l.mes === '2026-10').jueri, 3 * 3000 + 1000);
  assert.equal(h.produtos.find((x) => x.referencia === 'API-01').vendidas, 2);
  const hp = await ok('GET', `/indicadores/historico/pessoa/${rev.id}`);
  assert.equal(hp.jueri.acertos, 3, 'o pedido de revendedora não importada fica só no total');
  assert.equal(hp.linhas.find((l) => l.mes === '2026-10').jueri, 9000);
  assert.equal((await ok('GET', `/pessoas/${rev.id}`)).maletas.length, 1, 'acerto antigo não vira maleta');

  // Separar na loja o que é da loja: a próxima importação não devolve para o depósito (o total continua o do Jueri).
  const lojaJ = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'loja' && l.id !== local.id);
  const noLocal = async () => (await ok('GET', `/estoque/inventario/${local.id}`)).find((x) => x.codigoBarras === '7899990090010')?.quantidade ?? 0;
  const naLoja = async () => (await ok('GET', `/estoque/inventario/${lojaJ.id}`)).find((x) => x.codigoBarras === '7899990090010')?.quantidade ?? 0;
  const totalJ = await noLocal();
  const lojaAntes = await naLoja();
  await ok('POST', '/estoque/transferencias', { origemId: local.id, destinoId: lojaJ.id, itens: [{ codigoBarras: '7899990090010', quantidade: 2 }] });

  // Repetir: atualiza, não duplica.
  await ok('POST', '/jueri/importar', { simular: false, etapas: todas, localId: local.id });
  ex = await esperar();
  assert.equal(await naLoja(), lojaAntes + 2, 'o que foi para a loja continua na loja');
  assert.equal(await noLocal(), totalJ - 2, 'o local da importação fica com o resto do total do Jueri');
  assert.equal(ex.partes['Produtos'].criados, 0);
  assert.equal(ex.partes['Produtos'].atualizados, 3);
  assert.equal(ex.partes['Fotos'].ignorados, 2, 'fotos já baixadas não baixam de novo');
  const semPreco = await ok('GET', '/produtos/codigo/7899990090034');
  assert.equal(semPreco.ativo, false);
  assert.equal(semPreco.exibeCatalogo, false);
  assert.equal(ex.partes['Revendedoras'].criados, 0);
  assert.equal(ex.partes['Maletas abertas'].ignorados, 1);
  assert.equal(ex.partes['Contas a receber'].criados, 0);
  assert.equal(ex.partes['Histórico de acertos'].criados, 0);
  assert.equal(ex.partes['Histórico de acertos'].atualizados, 4);
  assert.equal((await ok('GET', '/indicadores/historico')).jueri.acertos, 4, 'repetir não duplica o histórico');
  assert.equal((await ok('GET', `/pessoas/${rev.id}`)).maletas.length, 1);
  const hist = await ok('GET', '/importacao/historico');
  assert.ok(hist.some((h) => h.tipo === 'jueri:api'));
});

test('Jueri: cancelar no meio não grava nada', async () => {
  const local = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  await fetch('http://localhost:3199/__jueri/lento?ms=300', { method: 'POST' });
  try {
    await ok('POST', '/jueri/importar', { simular: false, etapas: ['cadastros', 'produtos', 'pessoas'], localId: local.id });
    await new Promise((r) => setTimeout(r, 400));
    const c = await ok('POST', '/jueri/cancelar', {});
    assert.equal(c.cancelando, true);
    let s;
    for (let i = 0; i < 100; i++) {
      s = (await ok('GET', '/jueri')).execucao;
      if (s.situacao !== 'rodando') break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(s.situacao, 'cancelada');
    assert.match(s.fase, /Nada desta execução foi gravado/);
    assert.equal((await chamar('POST', '/jueri/cancelar', {})).status, 400, 'nada para cancelar');
  } finally {
    await fetch('http://localhost:3199/__jueri/lento?ms=0', { method: 'POST' });
  }
});

test('Jueri na virada: maletas e contas trazidas antes acompanham o que mudou no Jueri', async () => {
  const local = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  const todas = ['cadastros', 'produtos', 'pessoas', 'maletas', 'financeiro'];
  const esperar = async () => {
    for (let i = 0; i < 100; i++) {
      const s = (await ok('GET', '/jueri')).execucao;
      if (s.situacao !== 'rodando') return s;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('importação não terminou');
  };
  const rev = (await ok('GET', '/pessoas?tipo=representante&busca=Revendedora API Jueri')).itens[0];
  const maletaId = (await ok('GET', `/pessoas/${rev.id}`)).maletas[0].id;

  await fetch('http://localhost:3199/__jueri/virada?passo=1', { method: 'POST' });
  await ok('POST', '/jueri/importar', { simular: false, etapas: todas, localId: local.id });
  let ex = await esperar();
  assert.equal(ex.situacao, 'concluida', ex.erro);
  assert.equal(ex.partes['Maletas abertas'].atualizados, 1, 'troca feita no Jueri chega na maleta');
  assert.equal(ex.partes['Maletas abertas'].criados, 1, 'maleta nova do Jueri');
  let m = await ok('GET', `/maletas/${maletaId}`);
  assert.equal(m.itens.reduce((a, i) => a + i.enviada, 0), 4);
  const fin = await ok('GET', `/pessoas/${rev.id}`);
  assert.ok(fin.titulos.some((t) => t.valor === 15000 && t.status === 'cancelado'), 'parcela paga no Jueri encerrada aqui');
  assert.ok(ex.partes['Contas a receber'].avisos.some((a) => a.startsWith('1 conta(s) trazidas antes foram pagas')));

  // Pedido passado para outra revendedora no Jueri (ex.: estava no nome "Aritana"): a maleta acompanha.
  const antesDela = (await ok('GET', `/pessoas/${rev.id}`)).maletas.length;
  await fetch('http://localhost:3199/__jueri/virada?passo=3', { method: 'POST' });
  await ok('POST', '/jueri/importar', { simular: false, etapas: ['maletas'], localId: local.id });
  ex = await esperar();
  assert.equal(ex.situacao, 'concluida', ex.erro);
  assert.ok(ex.partes['Maletas abertas'].avisos.some((a) => /consignatária trocada pelo Jueri \(Líder API Jueri → Revendedora API Jueri\)/.test(a)), JSON.stringify(ex.partes['Maletas abertas'].avisos));
  assert.equal((await ok('GET', `/pessoas/${rev.id}`)).maletas.length, antesDela + 1, 'a maleta passou para a nova consignatária');

  await fetch('http://localhost:3199/__jueri/virada?passo=2', { method: 'POST' });
  await ok('POST', '/jueri/importar', { simular: false, etapas: ['maletas'], localId: local.id });
  ex = await esperar();
  m = await ok('GET', `/maletas/${maletaId}`);
  assert.equal(m.status, 'cancelada', 'maleta acertada no Jueri é encerrada aqui');
  const rast = await ok('GET', '/estoque/rastreio/7899990090027');
  assert.ok(!rast.porLocal.some((l) => l.tipo === 'maleta' && l.quantidade > 0 && l.nome.includes(`nº ${m.numero} `)), 'peças saem do local da maleta');
  // Contas que vieram só com o nome: filtrar e ligar à pessoa.
  const sem = await ok('GET', '/financeiro/titulos?tipo=receber&aba=abertos&semPessoa=1');
  assert.ok(sem.itens.every((t) => !t.pessoaId));
  assert.equal(sem.quantidade, sem.itens.length);
  const implant = await ok('GET', '/implantacao');
  assert.ok(implant.importadosJueri > 0);
  assert.ok(implant.itens.find((i) => i.chave === 'importacao').detalhe.includes('Última importação do Jueri'));
  const busca = await ok('GET', '/financeiro/titulos?tipo=receber&aba=abertos&busca=Revendedora API');
  assert.ok(busca.itens.length >= 1, 'busca pelo nome da pessoa');
  const aberto = busca.itens.find((t) => !t.cobrancaUrl);
  const outra = (await ok('GET', '/pessoas?tipo=cliente&busca=Cliente API Jueri')).itens[0];
  await ok('POST', `/financeiro/titulos/${aberto.id}/pessoa`, { pessoaId: outra.id });
  const depois = await ok('GET', `/pessoas/${outra.id}`);
  assert.ok(depois.titulos.some((t) => t.id === aberto.id), 'título ligado à pessoa escolhida');
});

// Este fica por último: apaga os dados de teste.
test('CRM: funis, números de WhatsApp, fila de atendimento, chat, conversa interna, gatilhos, disparos e campos', async () => {
  const { createHmac } = await import('node:crypto');
  const sim = async () => (await (await fetch('http://localhost:3199/__recebidos')).json()).filter((r) => !r.caminho.startsWith('/__'));
  const funis = await ok('GET', '/crm/funis');
  const rec = funis.find((f) => f.tipo === 'recrutamento');
  const cli = funis.find((f) => f.tipo === 'clientes');
  const revF = funis.find((f) => f.tipo === 'revendedoras');
  assert.ok(rec && cli && revF, 'três funis instalados');

  // Recrutamento: a candidata do formulário virou card, foi aprovada e o card acompanhou.
  const cards = await ok('GET', `/crm/leads?funilId=${rec.id}&busca=Formulário`);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].status, 'ganho', 'aprovada no recrutamento');
  const card = await ok('GET', `/crm/leads/${cards[0].id}`);
  assert.equal(card.origem.utm_source, 'instagram', 'UTM do formulário no card');
  assert.equal(card.contato.camposExtras.Cidade, 'Serra', 'cidade é dado do contato');
  assert.ok(card.pessoa, 'card ligado à revendedora criada');

  // Números: um oficial (Meta) e um por QR code (Z-API).
  const oficial = await ok('POST', '/crm/canais', { nome: 'Matriz oficial', tipo: 'oficial', config: { phoneNumberId: 'PN1', wabaId: 'WABA1', token: 'token-meta-wa', appSecret: 'segredo-app' }, funilEntradaId: cli.id });
  assert.ok(oficial.config.token.startsWith('••••'), 'token nunca volta para a tela');
  const qr = await ok('POST', '/crm/canais', { nome: 'Celular da Ana', tipo: 'qrcode', config: { instancia: 'I1', token: 'T1', clientToken: 'CT1' } });
  assert.ok((await sim()).some((r) => r.caminho.endsWith('update-every-webhooks') && r.corpo.value.includes(`/api/webhooks/whatsapp/${qr.id}/`)), 'webhook da Z-API apontado sozinho');
  assert.equal((await ok('GET', `/crm/canais/${qr.id}/situacao`)).conectado, true);
  assert.match((await ok('GET', `/crm/canais/${oficial.id}/situacao`)).detalhe, /Aritana/);
  const sinc = await ok('POST', `/crm/canais/${oficial.id}/templates`);
  assert.equal(sinc.aprovados, 1);
  const tpl = (await ok('GET', `/crm/templates?canalId=${oficial.id}`)).find((t) => t.nome === 'boas_vindas');
  await ok('PATCH', `/crm/templates/${tpl.id}`, { variaveis: ['primeiro_nome', 'etapa'] });

  // Mensagem chegando pelo oficial, vinda de anúncio "clique para WhatsApp", com assinatura da Meta.
  const hook = oficial.webhook.replace('http://localhost:3100', '');
  const corpoMeta = { entry: [{ changes: [{ value: { contacts: [{ wa_id: '5527911112222', profile: { name: 'Maria Cliente' } }], messages: [{ from: '5527911112222', id: 'wamid.ENTRADA1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Oi, vi o anúncio dos brincos' }, referral: { source_id: 'AD123', source_type: 'ad', headline: 'Brincos dourados', ctwa_clid: 'CLID9' } }] } }] }] };
  const bruto = JSON.stringify(corpoMeta);
  const assinar = (b) => 'sha256=' + createHmac('sha256', 'segredo-app').update(b).digest('hex');
  assert.equal((await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=errada' }, body: bruto })).status, 403, 'assinatura errada recusada');
  assert.equal((await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinar(bruto) }, body: bruto })).status, 200);
  const verif = await fetch(API.replace(/\/api$/, '') + hook + `?hub.mode=subscribe&hub.verify_token=${hook.split('/').pop()}&hub.challenge=XYZ`);
  assert.equal(await verif.text(), 'XYZ', 'verificação do webhook pela Meta');

  // Fila de espera: chegou, ninguém pegou.
  let fila = await ok('GET', '/crm/conversas?aba=fila');
  const conv = fila.find((c) => c.telefone === '5527911112222');
  assert.ok(conv, 'conversa nova cai na fila');
  assert.equal(conv.lead.funil, cli.nome, 'card criado no funil de entrada do número');
  const leadMaria = await ok('GET', `/crm/leads/${conv.lead.id}`);
  assert.equal(leadMaria.origem.anuncio_id, 'AD123', 'anúncio de origem no card');
  assert.equal(leadMaria.origem.ctwa_clid, 'CLID9');
  assert.ok((await ok('GET', '/crm/contadores')).fila >= 1);
  await ok('POST', `/crm/conversas/${conv.id}/pegar`);
  assert.ok(!(await ok('GET', '/crm/conversas?aba=fila')).some((c) => c.id === conv.id), 'saiu da fila');
  assert.ok((await ok('GET', '/crm/conversas?aba=minhas')).some((c) => c.id === conv.id), 'agora é minha');

  // Responder dentro da janela de 24h; status de entregue/lida vem pelo webhook.
  const enviada = await ok('POST', `/crm/conversas/${conv.id}/mensagens`, { texto: 'Olá {{primeiro_nome}}! Temos sim.' });
  assert.equal(enviada.texto, 'Olá Maria! Temos sim.');
  const envioMeta = (await sim()).filter((r) => r.caminho === '/meta-wa/PN1/messages').pop();
  assert.equal(envioMeta.corpo.text.body, 'Olá Maria! Temos sim.');
  const st = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: enviada.idExterno, status: 'delivered' }, { id: enviada.idExterno, status: 'read' }] } }] }] });
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinar(st) }, body: st });
  let msgs = await ok('GET', `/crm/conversas/${conv.id}/mensagens`);
  assert.equal(msgs.mensagens.find((m) => m.id === enviada.id).status, 'lida');
  assert.equal(msgs.conversa.dentroDaJanela, true);

  // Conversa interna: não vai para o WhatsApp.
  const antes = (await sim()).length;
  await ok('POST', `/crm/conversas/${conv.id}/interna`, { texto: 'Cliente quer o brinco da vitrine, separar' });
  assert.equal((await sim()).length, antes, 'interna não sai para o cliente');
  msgs = await ok('GET', `/crm/conversas/${conv.id}/mensagens`);
  assert.ok(msgs.mensagens.some((m) => m.direcao === 'interna'));

  // Resolver; o cliente escreve de novo e volta para a fila.
  await ok('POST', `/crm/conversas/${conv.id}/resolver`);
  const volta = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '5527911112222', profile: { name: 'Maria Cliente' } }], messages: [{ from: '5527911112222', id: 'wamid.ENTRADA2', timestamp: String(Math.floor(Date.now() / 1000)), type: 'image', image: { id: 'midia-recebida-1', mime_type: 'image/png', caption: 'Este aqui' } }] } }] }] });
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinar(volta) }, body: volta });
  fila = await ok('GET', '/crm/conversas?aba=fila');
  assert.ok(fila.some((c) => c.id === conv.id), 'resolvida + mensagem nova = volta para a fila');
  msgs = await ok('GET', `/crm/conversas/${conv.id}/mensagens`);
  const foto = msgs.mensagens.find((m) => m.tipo === 'imagem');
  assert.ok(foto.midia, 'foto recebida guardada');
  assert.equal((await chamar('GET', `/crm/midia/${foto.midia}`)).status, 200);
  assert.equal((await fetch(API + `/crm/midia/${foto.midia}`)).status, 401, 'mídia de conversa só com login');
  await ok('POST', `/crm/conversas/${conv.id}/transferir`, { usuarioId: null });

  // Fora da janela de 24h no oficial: texto livre recusado, template aprovado sai.
  const novo = await ok('POST', '/crm/leads', { funilId: cli.id, nome: 'João Sem Conversa', telefone: '(27) 93333-4444', valor: 15000 });
  const lj = await ok('GET', `/crm/leads/${novo.id}`);
  const cvJ = await ok('POST', `/crm/contatos/${lj.contatoId}/conversa`, { canalId: oficial.id });
  const fora = await chamar('POST', `/crm/conversas/${cvJ.id}/mensagens`, { texto: 'Oi' });
  assert.equal(fora.status, 400);
  assert.match(fora.dados.mensagem, /24h/);
  const t = await ok('POST', `/crm/conversas/${cvJ.id}/mensagens`, { tipo: 'template', templateId: tpl.id, leadId: novo.id });
  assert.equal(t.texto, 'Olá João, bem-vinda à Aritana! Sua etapa: Novo contato.');
  const envioT = (await sim()).filter((r) => r.caminho === '/meta-wa/PN1/messages').pop();
  assert.deepEqual(envioT.corpo.template.components[0].parameters.map((p) => p.text), ['João', 'Novo contato']);
  assert.ok(!(await ok('GET', '/crm/conversas?aba=fila')).some((c) => c.id === cvJ.id), 'conversa aberta pela equipe não entra na fila');

  // Gatilho: entrou em "Em atendimento" → mensagem pelo QR, etiqueta, espera e tarefa.
  const etAtend = cli.etapas.find((e) => e.chave === 'atendimento');
  const g = await ok('POST', '/crm/gatilhos', { nome: 'Boas-vindas atendimento', funilId: cli.id, evento: 'entrou_etapa', etapaId: etAtend.id, acoes: [{ tipo: 'enviar_mensagem', texto: 'Oi {{primeiro_nome}}, já vou te atender!', canalId: qr.id }, { tipo: 'adicionar_etiqueta', etiqueta: 'quente' }, { tipo: 'esperar', minutos: 60 }, { tipo: 'criar_tarefa', titulo: 'Ligar para o João' }] });
  assert.equal((await chamar('POST', '/crm/gatilhos', { nome: 'x', evento: 'entrou_etapa', acoes: [{ tipo: 'enviar_template' }] })).status, 400, 'ação incompleta recusada');
  await ok('PATCH', `/crm/leads/${novo.id}`, { etapaId: etAtend.id });
  await new Promise((r) => setTimeout(r, 400));
  await ok('POST', '/crm/processar');
  const envioZ = (await sim()).filter((r) => r.caminho.endsWith('/send-text')).pop();
  assert.equal(envioZ.corpo.message, 'Oi João, já vou te atender!');
  assert.equal(envioZ.corpo.phone, '5527933334444');
  let lj2 = await ok('GET', `/crm/leads/${novo.id}`);
  assert.ok(lj2.etiquetas.includes('quente'));
  assert.equal(lj2.tarefas.length, 0, 'tarefa só depois da espera');
  assert.equal((await ok('GET', '/crm/gatilhos')).find((x) => x.id === g.id).agendados, 1);

  // Janela de envio do gatilho: fora do horário, a mensagem espera a abertura (não se perde, não sai na hora).
  {
    const hBr = (new Date(Date.now() - 3 * 3600_000).getUTCHours() + 3) % 24;
    const hh = (n) => `${String(n).padStart(2, '0')}:00`;
    assert.equal((await chamar('POST', '/crm/gatilhos', { nome: 'Janela torta', funilId: cli.id, evento: 'lead_criado', envioInicio: '08:00', acoes: [{ tipo: 'enviar_mensagem', texto: 'x' }] })).status, 400, 'janela só com início');
    assert.equal((await chamar('POST', '/crm/gatilhos', { nome: 'Janela torta', funilId: cli.id, evento: 'lead_criado', envioInicio: '18:00', envioFim: '08:00', acoes: [{ tipo: 'enviar_mensagem', texto: 'x' }] })).status, 400, 'fim antes do início');
    const gj = await ok('POST', '/crm/gatilhos', { nome: 'Boas-vindas no horário', funilId: cli.id, evento: 'lead_criado', envioInicio: hh((hBr + 2) % 24), envioFim: hh(((hBr + 2) % 24) + 1), envioDias: [0, 1, 2, 3, 4, 5, 6], acoes: [{ tipo: 'enviar_mensagem', texto: 'Mensagem só na janela', canalId: qr.id }, { tipo: 'adicionar_etiqueta', etiqueta: 'depois-da-janela' }] });
    assert.ok(gj.envioInicio && gj.envioFim);
    const lJ = await ok('POST', '/crm/leads', { funilId: cli.id, nome: 'Maria Janela', telefone: '(27) 93333-5555' });
    await new Promise((r) => setTimeout(r, 300));
    await ok('POST', '/crm/processar');
    assert.ok(!(await sim()).some((r) => r.caminho.endsWith('/send-text') && r.corpo.message === 'Mensagem só na janela'), 'fora da janela não envia');
    assert.equal((await ok('GET', '/crm/gatilhos')).find((x) => x.id === gj.id).agendados, 1, 'fica esperando a janela');
    assert.ok(!(await ok('GET', `/crm/leads/${lJ.id}`)).etiquetas.includes('depois-da-janela'), 'as ações seguintes esperam junto');
    await ok('PATCH', `/crm/gatilhos/${gj.id}`, { ativo: false });
    assert.equal((await ok('GET', '/crm/gatilhos')).find((x) => x.id === gj.id).agendados, 0);
  }

  // Respostas rápidas, templates livres, campos personalizados.
  await ok('POST', '/crm/respostas', { atalho: 'pix', texto: 'Nossa chave Pix é o CNPJ.' });
  const livre = await ok('POST', '/crm/templates', { nome: 'Lembrete de acerto', texto: 'Oi {{primeiro_nome}}, seu acerto vence em breve.' });
  const campo = await ok('POST', '/crm/campos', { entidade: 'lead', nome: 'Peça desejada', tipo: 'texto', funilId: cli.id });
  await ok('PATCH', `/crm/leads/${novo.id}`, { camposExtras: { 'Peça desejada': 'Brinco argola' } });
  await ok('PATCH', `/crm/campos/${campo.id}`, { nome: 'Peça de interesse' });
  assert.equal((await ok('GET', `/crm/leads/${novo.id}`)).camposExtras['Peça de interesse'], 'Brinco argola', 'renomear leva o valor junto');
  await ok('PATCH', `/crm/contatos/${lj.contatoId}`, { camposExtras: { Aniversário: '1990-05-10' } });
  // Campo novo criado pelo card: nome repetido é recusado, ordem muda, aparece no quadro e a busca acha pelo valor.
  assert.equal((await chamar('POST', '/crm/campos', { entidade: 'lead', nome: 'peça de INTERESSE' })).status, 400, 'nome repetido');
  assert.equal((await chamar('POST', '/crm/campos', { entidade: 'lead', nome: 'Tamanhos', tipo: 'multipla' })).status, 400, 'lista sem opções');
  const tam = await ok('POST', '/crm/campos', { entidade: 'lead', nome: 'Tamanhos', tipo: 'multipla', opcoes: ['14', '16', '18'], noQuadro: true });
  assert.equal(tam.noQuadro, true);
  await ok('POST', '/crm/campos/ordem', { ids: [tam.id, campo.id] });
  const defs = (await ok('GET', '/crm/campos')).filter((c) => c.entidade === 'lead');
  assert.ok(defs.findIndex((c) => c.id === tam.id) < defs.findIndex((c) => c.id === campo.id), 'ordem nova');
  await ok('PATCH', `/crm/campos/${tam.id}`, { noQuadro: false, opcoes: ['14', '16', '18', '20'] });
  await ok('PATCH', `/crm/leads/${novo.id}`, { camposExtras: { 'Peça de interesse': 'Brinco argola', Tamanhos: '16; 18' } });
  const achados = await ok('GET', `/crm/leads?funilId=${cli.id}&busca=argola`);
  assert.ok(achados.some((x) => x.id === novo.id && x.camposExtras.Tamanhos === '16; 18'), 'busca pelo valor do campo e lista traz os campos');
  assert.equal(achados.find((x) => x.id === novo.id).contatoExtras['Aniversário'], '1990-05-10');

  // Descadastro: respondeu SAIR pelo QR code.
  const hookQr = qr.webhook.replace('http://localhost:3100', '');
  await fetch(API.replace(/\/api$/, '') + hookQr, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'ReceivedCallback', phone: '5527933334444', messageId: 'ZIN1', momment: Date.now(), senderName: 'João', text: { message: 'SAIR' } }) });
  assert.equal((await ok('GET', `/crm/leads/${novo.id}`)).contato.descadastrado, true);
  assert.equal((await fetch(API.replace(/\/api$/, '') + `/api/webhooks/whatsapp/${qr.id}/token-errado`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);

  // Disparo em massa pelo QR code, para o funil de clientes: quem pediu para sair fica de fora.
  // As vendas da loja com cliente identificada (testes de venda acima) já criaram cards em "Comprou".
  const comprou = cli.etapas.find((e) => e.chave === 'comprou');
  const daLoja = await ok('GET', `/crm/leads?funilId=${cli.id}`);
  assert.ok(daLoja.some((l) => l.etapaId === comprou.id), 'venda da loja move a cliente para Comprou');
  const disp = await ok('POST', '/crm/disparos', { nome: 'Novidades de novembro', canalId: qr.id, templateId: livre.id, filtro: { funilId: cli.id, contatoIds: [leadMaria.contatoId, lj.contatoId] }, ritmo: 60 });
  assert.equal(disp.total, 1, 'só a Maria (o João pediu para sair)');
  assert.equal((await chamar('POST', '/crm/disparos', { nome: 'x', canalId: oficial.id, texto: 'oi', filtro: {} })).status, 400, 'oficial só com template');
  await ok('POST', `/crm/disparos/${disp.id}/iniciar`, {});
  await ok('POST', '/crm/processar');
  await ok('POST', '/crm/processar');
  const fim = await ok('GET', `/crm/disparos/${disp.id}`);
  assert.equal(fim.status, 'concluido');
  assert.equal(fim.enviados, 1);
  assert.equal((await sim()).filter((r) => r.caminho.endsWith('/send-text')).pop().corpo.message, 'Oi Maria, seu acerto vence em breve.');

  // Lista anexada (planilha): card no funil, colunas como variáveis, ritmo detalhado (uma por vez) e IA nas respostas.
  const csv = 'nome;telefone;cidade\nLia Lista;(27) 99999-7001;Serra\nLeo Lista;27999997002;Cariacica\nLeo Lista;27999997002;Cariacica\nsem;123;x\n';
  const lida = await ok('POST', '/crm/disparos/lista', { nome: 'lista.csv', base64: Buffer.from(csv).toString('base64') });
  assert.deepEqual([lida.total, lida.invalidos, lida.repetidos, lida.colunas], [2, 1, 1, ['cidade']]);
  const d2 = await ok('POST', '/crm/disparos', { nome: 'Lista de teste', canalId: qr.id, texto: 'Oi {{primeiro_nome}}, novidades em {{cidade}}!', lista: lida.linhas, funilDestinoId: cli.id, iaAtivar: true, envio: { intervaloMinS: 600, intervaloMaxS: 600, limiteDiario: null, inicio: '00:00', fim: '23:59', dias: [0, 1, 2, 3, 4, 5, 6], loteTamanho: null, lotePausaMin: null } });
  assert.equal(d2.total, 2);
  assert.equal(d2.cardsCriados, 2, 'cada contato da lista ganhou card no funil');
  await ok('POST', `/crm/disparos/${d2.id}/iniciar`, {});
  await ok('POST', '/crm/processar');
  await ok('POST', '/crm/processar');
  const d2b = await ok('GET', `/crm/disparos/${d2.id}`);
  assert.equal(d2b.enviados, 1, 'uma por vez: a segunda espera o intervalo');
  assert.ok(new Date(d2b.proximoEm) > new Date(Date.now() + 500_000));
  const txt = (await sim()).filter((r) => r.caminho.endsWith('/send-text')).pop().corpo.message;
  assert.match(txt, /^Oi (Lia|Leo), novidades em (Serra|Cariacica)!$/);
  const quem = d2b.destinos.find((x) => x.status === 'enviada');
  const cvL = (await ok('GET', '/crm/conversas?aba=todas')).find((x) => x.telefone === quem.telefone);
  assert.equal((await ok('GET', `/crm/conversas/${cvL.id}/mensagens`)).conversa.iaAtiva, true, 'a IA atende quando a pessoa responder');
  assert.ok((await ok('GET', `/crm/leads?funilId=${cli.id}`)).some((l) => l.titulo === 'Lia Lista'));
  await ok('POST', `/crm/disparos/${d2.id}/cancelar`, {});

  // Disparo com vídeo anexado: o texto vai como legenda; dá para anexar num disparo em rascunho.
  const vid = await ok('POST', '/crm/gatilhos/midia', { nome: 'App da consultora.mp4', mime: 'video/mp4', base64: Buffer.from('video do disparo').toString('base64') });
  assert.equal((await chamar('POST', '/crm/disparos', { nome: 'Com template e video', canalId: qr.id, templateId: livre.id, filtro: {}, midia: vid })).status, 400, 'anexo só com mensagem livre');
  const d3 = await ok('POST', '/crm/disparos', { nome: 'Vídeo do app', canalId: qr.id, texto: 'Oi {{primeiro_nome}}, veja o vídeo do app!', lista: [{ nome: 'Vera Video', telefone: '27988776655' }] });
  await ok('PATCH', `/crm/disparos/${d3.id}/midia`, { midia: vid });
  assert.equal((await ok('GET', '/crm/disparos')).find((x) => x.id === d3.id).midia.nome, 'App da consultora.mp4');
  await ok('POST', `/crm/disparos/${d3.id}/iniciar`, {});
  await ok('POST', '/crm/processar');
  const envVideo = (await sim()).filter((r) => r.caminho.endsWith('/send-video')).pop();
  assert.ok(envVideo, 'saiu como vídeo');
  assert.equal(envVideo.corpo.caption, 'Oi Vera, veja o vídeo do app!');
  assert.equal((await chamar('PATCH', `/crm/disparos/${d3.id}/midia`, { midia: null })).status, 400, 'depois de terminar não muda o anexo');
  // Texto maior que a legenda do WhatsApp: vai antes, numa mensagem, e o vídeo logo depois.
  const longo = 'Oi {{primeiro_nome}}! ' + 'Vantagem do app. '.repeat(70);
  const d4 = await ok('POST', '/crm/disparos', { nome: 'Vídeo com texto longo', canalId: qr.id, texto: longo, midia: vid, lista: [{ nome: 'Lara Longo', telefone: '27988776600' }] });
  await ok('POST', `/crm/disparos/${d4.id}/iniciar`, {});
  await ok('POST', '/crm/processar');
  const todos = await sim();
  const ultTexto = todos.filter((r) => r.caminho.endsWith('/send-text')).pop();
  const ultVideo = todos.filter((r) => r.caminho.endsWith('/send-video')).pop();
  assert.ok(ultTexto.corpo.message.startsWith('Oi Lara! Vantagem do app.'), 'texto inteiro numa mensagem');
  assert.equal(ultVideo.corpo.caption, '', 'vídeo sem legenda cortada');
  assert.equal((await ok('GET', `/crm/disparos/${d4.id}`)).enviados, 1, 'conta como um envio');

  // Revendedoras: cada uma num card, na etapa conforme as maletas.
  await ok('POST', '/crm/revendedoras/sincronizar'); // (a sincronização diária pode já ter rodado no ciclo)
  const doFunil = await ok('GET', `/crm/leads?funilId=${revF.id}`);
  assert.ok(doFunil.length >= 1);
  assert.equal((await ok('POST', '/crm/revendedoras/sincronizar')).criados, 0, 'de novo não duplica');

  // Softphone: ramal do atendente e ligação no histórico.
  const eu = await ok('GET', '/auth/eu');
  await ok('POST', '/crm/ramais', { usuarioId: eu.id, servidor: 'wss://voz.exemplo.com:7443', usuarioSip: 'sip:1001@voz.exemplo.com', senha: 'senha-ramal' });
  const ramal = await ok('GET', '/crm/ramal');
  assert.equal(ramal.senha, 'senha-ramal');
  assert.ok(!JSON.stringify(await ok('GET', '/crm/ramais')).includes('senha-ramal'), 'lista de ramais não mostra a senha');
  await ok('POST', `/crm/leads/${novo.id}/ligacoes`, { numero: '27933334444', duracaoSeg: 95, resultado: 'atendida' });
  assert.ok((await ok('GET', `/crm/leads/${novo.id}`)).eventos.some((e) => e.tipo === 'ligacao' && e.texto.includes('1min35s')));

  // Etapa de perda exige motivo.
  const perdido = cli.etapas.find((e) => e.tipo === 'perdido');
  assert.equal((await chamar('PATCH', `/crm/leads/${novo.id}`, { etapaId: perdido.id })).status, 400);
  await ok('PATCH', `/crm/leads/${novo.id}`, { etapaId: perdido.id, motivoPerda: 'Achou caro' });
  assert.equal((await ok('GET', `/crm/leads/${novo.id}`)).status, 'perdido');
  // Gatilho de etapa: o card saiu da etapa durante a espera → a tarefa não é criada.
  await ok('POST', '/crm/processar');
  assert.equal((await ok('GET', `/crm/leads/${novo.id}`)).tarefas.length, 0);
});

test('WhatsApp por QR code no servidor próprio: só o nome, QR na tela, recebe e responde', async () => {
  assert.equal((await ok('GET', '/crm/canais-opcoes')).qrcodeProprio, true);
  const c = await ok('POST', '/crm/canais', { nome: 'Celular da vitrine', tipo: 'evolution' });
  assert.ok(c.qrcode?.startsWith('data:image/png;base64,'), 'QR já vem na criação');
  assert.equal(c.config.instancia, `aritana-${c.id}`, 'instância criada pelo sistema, sem nada digitado');
  let sit = await ok('GET', `/crm/canais/${c.id}/situacao`);
  assert.equal(sit.conectado, false);
  assert.ok(sit.qrcode);
  // Leu o QR no celular.
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  sit = await ok('GET', `/crm/canais/${c.id}/situacao`);
  assert.equal(sit.conectado, true);
  assert.equal(sit.numero, '5527977776666');
  // O webhook foi apontado pela rede interna, com o token do canal.
  const criacao = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop();
  assert.ok(criacao.corpo.webhook.url.startsWith(`http://localhost:3100/api/webhooks/whatsapp/${c.id}/`));
  assert.deepEqual(criacao.corpo.webhook.events.sort(), ['CONNECTION_UPDATE', 'MESSAGES_DELETE', 'MESSAGES_UPDATE', 'MESSAGES_UPSERT']);
  const hook = criacao.corpo.webhook.url.replace('http://localhost:3100', '');
  const postar = (b) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  // Mensagem de conta nova (@lid): o número vem no campo alternativo. Grupo é ignorado.
  await postar({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: '123456789@lid', remoteJidAlt: '5527966665555@s.whatsapp.net', fromMe: false, id: 'EVIN1' }, pushName: 'Simone Prado', message: { conversation: 'Oi, vi a vitrine. Tem brinco de pérola?' }, messageType: 'conversation', messageTimestamp: Math.floor(Date.now() / 1000) } });
  await postar({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: '120363@g.us', fromMe: false, id: 'EVGRUPO' }, message: { conversation: 'grupo' }, messageTimestamp: 1 } });
  await postar({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: '5527966665555@s.whatsapp.net', fromMe: false, id: 'EVIN2' }, pushName: 'Simone Prado', message: { imageMessage: { mimetype: 'image/jpeg', caption: 'este aqui' } }, messageTimestamp: Math.floor(Date.now() / 1000) } });
  const fila = await ok('GET', '/crm/conversas?aba=fila');
  const cv = fila.find((x) => x.telefone === '5527966665555');
  assert.ok(cv, 'conversa entrou na fila');
  assert.equal(cv.canal, 'Celular da vitrine');
  const msgs = await ok('GET', `/crm/conversas/${cv.id}/mensagens`);
  const lista = msgs.mensagens ?? msgs;
  assert.ok(lista.some((m) => m.texto === 'Oi, vi a vitrine. Tem brinco de pérola?'));
  const foto = lista.find((m) => m.tipo === 'imagem');
  assert.ok(foto?.midia, 'foto baixada mandando a mensagem inteira de volta ao servidor');
  assert.ok(!lista.some((m) => m.texto === 'grupo'));
  // Responde pelo sistema: sai pelo servidor próprio, e o "entregue" volta pelo webhook.
  await ok('POST', `/crm/conversas/${cv.id}/pegar`);
  const enviada = await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Tem sim, Simone! Te mando as fotos.' });
  const envio = (await recebidos()).filter((r) => r.caminho.startsWith('/evo/message/sendText/')).pop();
  assert.equal(envio.corpo.number, '5527966665555');
  assert.equal(envio.headers.apikey, 'chave-evo-teste');
  await postar({ event: 'messages.update', instance: c.config.instancia, data: { keyId: enviada.idExterno, remoteJid: '5527966665555@s.whatsapp.net', fromMe: true, status: 'DELIVERY_ACK' } });
  const depois = await ok('GET', `/crm/conversas/${cv.id}/mensagens`);
  assert.ok(enviada.idExterno?.startsWith('EVO'), 'id da mensagem veio do servidor');
  assert.equal((depois.mensagens ?? depois).find((m) => m.texto === 'Tem sim, Simone! Te mando as fotos.')?.status, 'entregue');
  // Webhook com token errado é recusado.
  assert.equal((await fetch(API.replace(/\/api$/, '') + `/api/webhooks/whatsapp/${c.id}/errado`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
  // Instância sumiu do servidor (reinstalação): o sistema recria sozinho e mostra o QR de novo.
  await fetch(`${SIM}/__evo/apagar?i=${encodeURIComponent(c.config.instancia)}`);
  sit = await ok('GET', `/crm/canais/${c.id}/situacao`);
  assert.equal(sit.conectado, false);
  assert.ok(sit.qrcode, 'recriou a instância');
  // Desconectar pelo sistema.
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  await ok('POST', `/crm/canais/${c.id}/desconectar`, {});
  assert.equal((await ok('GET', `/crm/canais/${c.id}/situacao`)).conectado, false);
  // A Z-API (ID da instância e token) continua disponível como antes.
  assert.equal((await chamar('POST', '/crm/canais', { nome: 'Sem dados', tipo: 'qrcode', config: {} })).status, 400);
});

test('Evolution pelo token: liga uma instância que já existe em outro servidor, sem criar nem apagar nada lá', async () => {
  const fora = `${SIM}/evofora`;
  const ver = async () => (await fetch(`${SIM}/__evo/ver?i=loja-centro`)).json();
  // Faltando dado, token errado, instância que não existe e endereço inválido: recusa com o motivo.
  assert.equal((await chamar('POST', '/crm/canais', { nome: 'Loja', tipo: 'evolution', config: { servidor: fora, instancia: 'loja-centro' } })).status, 400);
  const errado = await chamar('POST', '/crm/canais', { nome: 'Loja', tipo: 'evolution', config: { servidor: fora, instancia: 'loja-centro', token: 'token-errado' } });
  assert.equal(errado.status, 400);
  assert.match(errado.dados.mensagem ?? errado.dados.message, /recusou o token/);
  const semInst = await chamar('POST', '/crm/canais', { nome: 'Loja', tipo: 'evolution', config: { servidor: fora, instancia: 'nao-existe', token: 'token-da-instancia-fora' } });
  assert.match(semInst.dados.mensagem ?? semInst.dados.message, /não existe nesse servidor/);
  assert.equal((await chamar('POST', '/crm/canais', { nome: 'Loja', tipo: 'evolution', config: { servidor: 'ftp://x', instancia: 'loja-centro', token: 'token-da-instancia-fora' } })).status, 400);
  const antes = (await ok('GET', '/crm/canais')).length;

  const c = await ok('POST', '/crm/canais', { nome: 'Loja Centro', tipo: 'evolution', config: { servidor: `${fora}/`, instancia: 'loja-centro', token: 'token-da-instancia-fora' } });
  assert.equal((await ok('GET', '/crm/canais')).length, antes + 1, 'as tentativas recusadas não deixaram número pela metade');
  assert.equal(c.conectado, true, 'a instância já estava conectada: não precisa de QR');
  assert.equal(c.config.servidor, fora);
  assert.equal(c.config.token, '••••fora', 'o token não volta para a tela');
  // O webhook da instância foi apontado para o endereço público do sistema.
  const hookUrl = (await ver()).webhook.url;
  assert.ok(hookUrl.includes(`/api/webhooks/whatsapp/${c.id}/`));
  assert.equal((await ver()).webhook.enabled, true);
  const sit = await ok('GET', `/crm/canais/${c.id}/situacao`);
  assert.deepEqual([sit.conectado, sit.numero], [true, '5527977776666']);
  // Recebe e responde por essa instância, com o token dela.
  const hook = new URL(hookUrl).pathname;
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: 'loja-centro', data: { key: { remoteJid: '5527955554444@s.whatsapp.net', fromMe: false, id: 'FORA1' }, pushName: 'Cliente Da Loja', message: { conversation: 'Vocês abrem sábado?' }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const cv = (await ok('GET', '/crm/conversas?aba=fila')).find((x) => x.telefone === '5527955554444');
  assert.equal(cv?.canal, 'Loja Centro');
  await ok('POST', `/crm/conversas/${cv.id}/pegar`);
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Abrimos sim, das 9h às 13h.' });
  const envio = (await recebidos()).filter((r) => r.caminho === '/evofora/message/sendText/loja-centro').pop();
  assert.equal(envio.headers.apikey, 'token-da-instancia-fora');
  // Editar sem mexer no token mantém o token; trocar por um errado é recusado e nada muda.
  await ok('PATCH', `/crm/canais/${c.id}`, { nome: 'Loja Centro 2', config: { servidor: fora, instancia: 'loja-centro', token: '••••fora' } });
  assert.equal((await chamar('PATCH', `/crm/canais/${c.id}`, { config: { servidor: fora, instancia: 'loja-centro', token: 'outro-errado' } })).status, 400);
  assert.equal((await ok('GET', `/crm/canais/${c.id}/situacao`)).conectado, true);
  // Excluir: o sistema para de receber, mas a instância continua existindo no servidor dela.
  await ok('DELETE', `/crm/canais/${c.id}`);
  const depois = await ver();
  assert.ok(depois, 'a instância não foi apagada do servidor de fora');
  assert.equal(depois.webhook.enabled, false);
  assert.equal(depois.estado, 'open', 'nem desconectada');
});

test('chat do CRM: conversa avulsa, responder citando, reagir, apagar para todos, fixar e não lidas', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Chat completo', tipo: 'evolution' });
  const inst = c.config.instancia;
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(inst)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  const postar = (b) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const jid = '5527944443333@s.whatsapp.net';
  const mensagens = async (id) => (await ok('GET', `/crm/conversas/${id}/mensagens`)).mensagens;

  // Conversa avulsa: telefone que nunca falou com a empresa. Já fica com quem abriu, pronta para escrever.
  assert.equal((await chamar('POST', '/crm/conversas/nova', { canalId: c.id, telefone: '123' })).status, 400);
  const nova = await ok('POST', '/crm/conversas/nova', { canalId: c.id, telefone: '(27) 94444-3333', nome: 'Cliente Avulso' });
  assert.equal(nova.status, 'atendimento');
  assert.ok((await ok('GET', '/crm/conversas?aba=minhas')).some((x) => x.id === nova.id && x.contato === 'Cliente Avulso'), 'aparece em "Minhas", sem precisar ter card');
  assert.equal((await ok('POST', '/crm/conversas/nova', { canalId: c.id, telefone: '27944443333' })).id, nova.id, 'o mesmo telefone abre a mesma conversa');
  const primeira = await ok('POST', `/crm/conversas/${nova.id}/mensagens`, { texto: 'Oi! Aqui é da Aritana.' });

  // O contato responde citando a mensagem; a equipe responde citando a dele.
  await postar({ event: 'messages.upsert', instance: inst, data: { key: { remoteJid: jid, fromMe: false, id: 'CIT1' }, pushName: 'Cliente Avulso', message: { extendedTextMessage: { text: 'Quero ver o catálogo', contextInfo: { stanzaId: primeira.idExterno } } }, messageTimestamp: Math.floor(Date.now() / 1000) } });
  let ms = await mensagens(nova.id);
  const dele = ms.find((m) => m.texto === 'Quero ver o catálogo');
  assert.equal(dele.citada.texto, 'Oi! Aqui é da Aritana.', 'a resposta mostra a mensagem citada');
  await ok('POST', `/crm/conversas/${nova.id}/mensagens`, { texto: 'Segue o link!', citarId: dele.id });
  const envio = (await recebidos()).filter((r) => r.caminho.startsWith('/evo/message/sendText/')).pop();
  assert.deepEqual(envio.corpo.quoted, { key: { id: 'CIT1', fromMe: false, remoteJid: jid }, message: { conversation: 'Quero ver o catálogo' } });
  ms = await mensagens(nova.id);
  assert.equal(ms.find((m) => m.texto === 'Segue o link!').citada.id, dele.id);

  // Reações: a equipe reage, o contato reage, e tirar a reação some.
  assert.equal((await chamar('POST', `/crm/conversas/${nova.id}/mensagens/${dele.id}/reagir`, { emoji: 'texto' })).status, 400);
  await ok('POST', `/crm/conversas/${nova.id}/mensagens/${dele.id}/reagir`, { emoji: '❤️' });
  const reacao = (await recebidos()).filter((r) => r.caminho.startsWith('/evo/message/sendReaction/')).pop();
  assert.deepEqual(reacao.corpo, { key: { remoteJid: jid, fromMe: false, id: 'CIT1' }, reaction: '❤️' });
  await postar({ event: 'messages.upsert', instance: inst, data: { key: { remoteJid: jid, fromMe: false, id: 'REAC1' }, message: { reactionMessage: { key: { id: primeira.idExterno, fromMe: true }, text: '👍' } }, messageTimestamp: 1 } });
  ms = await mensagens(nova.id);
  assert.deepEqual(ms.find((m) => m.id === dele.id).reacoes, [{ de: 'equipe', emoji: '❤️' }]);
  assert.deepEqual(ms.find((m) => m.id === primeira.id).reacoes, [{ de: 'contato', emoji: '👍' }]);
  assert.ok(!ms.some((m) => m.texto?.includes('não suportada')), 'reação não vira mensagem');
  await ok('POST', `/crm/conversas/${nova.id}/mensagens/${dele.id}/reagir`, { emoji: '' });
  await postar({ event: 'messages.upsert', instance: inst, data: { key: { remoteJid: jid, fromMe: false, id: 'REAC2' }, message: { reactionMessage: { key: { id: primeira.idExterno, fromMe: true }, text: '' } }, messageTimestamp: 1 } });
  ms = await mensagens(nova.id);
  assert.deepEqual([ms.find((m) => m.id === dele.id).reacoes, ms.find((m) => m.id === primeira.id).reacoes], [[], []]);

  // Apagar para todos: só o que a equipe mandou; o contato apagando a dele também some.
  assert.equal((await chamar('POST', `/crm/conversas/${nova.id}/mensagens/${dele.id}/apagar`)).status, 400);
  await ok('POST', `/crm/conversas/${nova.id}/mensagens/${primeira.id}/apagar`);
  const apagar = (await recebidos()).filter((r) => r.caminho.startsWith('/evo/chat/deleteMessageForEveryone/')).pop();
  assert.equal(apagar.metodo, 'DELETE');
  assert.deepEqual(apagar.corpo, { id: primeira.idExterno, remoteJid: jid, fromMe: true });
  await postar({ event: 'messages.upsert', instance: inst, data: { key: { remoteJid: jid, fromMe: false, id: 'REV1' }, message: { protocolMessage: { type: 'REVOKE', key: { id: 'CIT1' } } }, messageTimestamp: 1 } });
  ms = await mensagens(nova.id);
  for (const id of [primeira.id, dele.id]) assert.deepEqual([ms.find((m) => m.id === id).apagada, ms.find((m) => m.id === id).texto], [true, null]);
  assert.equal((await chamar('POST', `/crm/conversas/${nova.id}/mensagens/${primeira.id}/reagir`, { emoji: '👍' })).status, 400, 'apagada não recebe reação');

  // Cartão de contato recebido vira texto legível.
  await postar({ event: 'messages.upsert', instance: inst, data: { key: { remoteJid: jid, fromMe: false, id: 'CONT1' }, message: { contactMessage: { displayName: 'Maria Vizinha', vcard: 'BEGIN:VCARD\nTEL;waid=5527911112222:+55 27 91111-2222\nEND:VCARD' } }, messageTimestamp: Math.floor(Date.now() / 1000) } });
  assert.ok((await mensagens(nova.id)).some((m) => m.texto === '👤 Maria Vizinha · +5527911112222'));

  // Fixar no topo, marcar como não lida e filtrar só as não lidas.
  await ok('POST', `/crm/conversas/${nova.id}/fixar`, { fixada: true });
  assert.equal((await ok('GET', '/crm/conversas?aba=minhas'))[0].id, nova.id, 'fixada fica em primeiro');
  assert.ok(!(await ok('GET', '/crm/conversas?aba=minhas&naoLidas=1')).some((x) => x.id === nova.id), 'quem está atendendo já leu');
  await ok('POST', `/crm/conversas/${nova.id}/nao-lida`);
  assert.ok((await ok('GET', '/crm/conversas?aba=minhas&naoLidas=1')).some((x) => x.id === nova.id));
  await ok('POST', `/crm/conversas/${nova.id}/fixar`, { fixada: false });

  // A tela de configuração mostra quando o WhatsApp falou com o sistema pela última vez.
  const canal = (await ok('GET', '/crm/canais')).find((x) => x.id === c.id);
  assert.ok(Date.now() - new Date(canal.ultimoWebhookEm).getTime() < 60_000);
  assert.ok(/^https?:\/\/[^/]+\/api\/webhooks\/whatsapp\//.test(canal.webhook), 'o endereço do webhook sempre tem o domínio');
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('conversas: filtros (etiqueta, período, responsável), ações em lote, excluir e unificar contatos repetidos', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Lote e filtros', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  const chegar = (tel, id, texto) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id }, pushName: `Contato ${id}`, message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  await chegar('5527933331111', 'LT1', 'Oi, sou a primeira');
  await chegar('5527933332222', 'LT2', 'Oi, sou a segunda');
  await chegar('5521988887777', 'LT3', 'Mesmo cliente, outro número');
  const lista = async (q) => ok('GET', `/crm/conversas?canalId=${c.id}&${q}`);
  const fila = await lista('aba=fila');
  assert.equal(fila.length, 3);
  const de = (tel) => fila.find((x) => x.telefone === tel);
  const [c1, c2, c3] = [de('5527933331111'), de('5527933332222'), de('5521988887777')];

  // Filtros: etiqueta do contato, período e todas as abas juntas.
  await ok('PATCH', `/crm/contatos/${c1.contatoId}`, { etiquetas: ['vip'] });
  assert.ok((await ok('GET', '/crm/etiquetas')).includes('vip'));
  assert.deepEqual((await lista('aba=fila&etiqueta=vip')).map((x) => x.id), [c1.id]);
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  assert.equal((await lista(`aba=fila&de=${hoje}&ate=${hoje}`)).length, 3);
  assert.equal((await lista('aba=fila&ate=2020-01-01')).length, 0);
  assert.equal((await lista('aba=todas')).length, 3);

  // Em lote: pegar não existe, mas marcar lida, resolver e transferir sim; o que não pode fica de fora com o motivo.
  assert.equal((await ok('POST', '/crm/conversas/lote', { ids: [c1.id, c2.id], acao: 'lida' })).feitas, 2);
  assert.equal((await lista('aba=fila&naoLidas=1')).length, 1);
  const eu = (await ok('GET', '/auth/eu')).id ?? (await ok('GET', '/crm/atendentes'))[0].id;
  const tr = await ok('POST', '/crm/conversas/lote', { ids: [c1.id, c2.id], acao: 'transferir', usuarioId: eu });
  assert.equal(tr.feitas, 2);
  assert.equal((await lista(`aba=atendimento&atendenteId=${eu}`)).length, 2, 'filtro por responsável');
  assert.equal((await chamar('POST', '/crm/conversas/lote', { ids: [c1.id], acao: 'transferir' })).status, 400);
  const rs = await ok('POST', '/crm/conversas/lote', { ids: [c2.id, '00000000-0000-4000-8000-000000000000'], acao: 'resolver' });
  assert.deepEqual([rs.feitas, rs.falhas], [1, 1]);
  assert.equal((await lista('aba=resolvidas')).length, 1);
  assert.equal((await ok('POST', '/crm/conversas/lote', { ids: [c1.id], acao: 'fila' })).feitas, 1);

  // Unificar: o outro número é da mesma pessoa. Mensagens e cards passam para o contato principal; o repetido some.
  const funil = (await ok('GET', '/crm/funis'))[0];
  const card = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Contato LT3', telefone: '21988887777' });
  const un = await ok('POST', `/crm/conversas/${c1.id}/unificar`, { comConversaId: c3.id });
  assert.deepEqual([un.juntadas, un.cards], [1, 1]);
  const msgs = (await ok('GET', `/crm/conversas/${c1.id}/mensagens`));
  assert.deepEqual(msgs.mensagens.map((m) => m.texto).sort(), ['Mesmo cliente, outro número', 'Oi, sou a primeira']);
  assert.equal(msgs.contato.camposExtras['Outro telefone'], '5521988887777');
  assert.equal((await ok('GET', `/crm/leads/${card.id}`)).contato.id, c1.contatoId, 'o card foi para o contato principal');
  assert.equal((await lista('aba=todas')).length, 2, 'a conversa repetida sumiu');
  assert.equal((await chamar('POST', `/crm/conversas/${c1.id}/unificar`, { comConversaId: c1.id })).status, 400);

  // Excluir a conversa: somem as mensagens, o contato e o card continuam.
  const ex = await ok('DELETE', `/crm/conversas/${c1.id}`);
  assert.equal(ex.mensagens, 2);
  assert.equal((await chamar('GET', `/crm/conversas/${c1.id}/mensagens`)).status, 404);
  assert.equal((await ok('GET', `/crm/leads/${card.id}`)).contato.id, c1.contatoId);
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('número excluído e reconectado: juntar as conversas antigas no número atual (sem abas repetidas no card)', async () => {
  const novoCanal = async (nome) => {
    const c = await ok('POST', '/crm/canais', { nome, tipo: 'evolution' });
    await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
    const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
    const chegar = (tel, id, texto) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id }, pushName: `Contato ${id}`, message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
    return { c, chegar };
  };
  const antigo = await novoCanal('Comercial velho');
  await antigo.chegar('5527944451111', 'JN1', 'Mensagem no número antigo');
  await antigo.chegar('5527944452222', 'JN2', 'Só no antigo');
  await ok('DELETE', `/crm/canais/${antigo.c.id}`);
  const atual = await novoCanal('Comercial novo');
  await atual.chegar('5527944451111', 'JN3', 'Mensagem no número novo');
  const exc = (await ok('GET', '/crm/canais-excluidos')).find((x) => x.id === antigo.c.id);
  assert.equal(exc.conversas, 2);
  assert.equal((await chamar('POST', `/crm/canais/${atual.c.id}/juntar`, { destinoId: antigo.c.id })).status, 400, 'só junta número excluído');
  const r = await ok('POST', `/crm/canais/${antigo.c.id}/juntar`, { destinoId: atual.c.id });
  assert.deepEqual([r.conversas, r.juntadas], [2, 1]);
  assert.ok(!(await ok('GET', '/crm/canais-excluidos')).some((x) => x.id === antigo.c.id), 'o antigo some');
  const convs = await ok('GET', `/crm/conversas?canalId=${atual.c.id}&aba=todas`);
  const x = convs.find((v) => v.telefone === '5527944451111');
  assert.deepEqual((await ok('GET', `/crm/conversas/${x.id}/mensagens`)).mensagens.map((m) => m.texto).sort(), ['Mensagem no número antigo', 'Mensagem no número novo']);
  assert.ok(convs.some((v) => v.telefone === '5527944452222'), 'a conversa que só existia no antigo veio junto');
  await ok('DELETE', `/crm/canais/${atual.c.id}`);
});

test('agente de IA no WhatsApp: atende a fila, passa para a equipe, sai quando alguém assume, e sugere resposta', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Com IA', tipo: 'evolution' });
  const c2 = await ok('POST', '/crm/canais', { nome: 'Sem IA', tipo: 'evolution' });
  for (const x of [c, c2]) await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(x.config.instancia)}`);
  const hooks = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').slice(-2).map((r) => r.corpo.webhook.url.replace('http://localhost:3100', ''));
  let n = 0;
  const chegar = (hook, inst, tel, message) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: inst, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `IA${++n}` }, pushName: 'Cliente Da IA', message, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 600) => new Promise((r) => setTimeout(r, ms));
  const conversa = async (canalId, tel) => (await ok('GET', `/crm/conversas?aba=todas&canalId=${canalId}`)).find((x) => x.telefone === tel);
  const msgs = async (id) => ok('GET', `/crm/conversas/${id}/mensagens`);

  // Sem a chave, não liga; com a chave, liga só no primeiro número.
  assert.equal((await chamar('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: '', conhecimento: '', maxRespostas: 3 })).status, 400);
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  // A tela de integrações mostra a IA como ligada e o teste fala com o Claude.
  const ia = (await ok('GET', '/integracoes')).find((i) => i.chave === 'ia');
  assert.deepEqual([ia.ligada, ia.ambiente], [true, 'Claude']);
  assert.match((await ok('POST', '/integracoes/ia/testar', {})).mensagem, /O Claude respondeu/);
  const cfg = await ok('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: 'Trate por você.', conhecimento: 'Loja em Vila Velha, aberta das 9h às 18h.', maxRespostas: 3 });
  assert.equal(cfg.ligada, true);

  // Duas mensagens seguidas viram uma resposta só, marcada como da IA; a conversa continua na fila.
  await chegar(hooks[0], c.config.instancia, '5527922221111', { conversation: 'Oi' });
  await chegar(hooks[0], c.config.instancia, '5527922221111', { conversation: 'Vocês abrem sábado?' });
  await espera();
  const cv = await conversa(c.id, '5527922221111');
  let d = await msgs(cv.id);
  const daIa = d.mensagens.filter((m) => m.ia && m.direcao === 'saida');
  assert.equal(daIa.length, 1);
  assert.equal(daIa[0].texto, 'Oi! Como posso ajudar?', 'aceita o JSON dentro de bloco de código');
  assert.equal(d.conversa.status, 'fila');
  assert.equal(d.iaAtendendo, true);
  const pedido = (await recebidos()).filter((r) => r.caminho === '/claude/v1/messages').pop().corpo;
  assert.equal(pedido.model, 'claude-sonnet-5-5');
  assert.ok(sys(pedido.system).includes('Loja em Vila Velha') && sys(pedido.system).includes('Trate por você.'));
  // Cache: instruções fixas com cache_control; hora e dados da pessoa num bloco à parte (não quebram o cache).
  assert.ok(Array.isArray(pedido.system) && pedido.system[0].cache_control && !pedido.system[0].text.includes('AGORA:') && pedido.system[1].text.includes('AGORA:'));
  assert.deepEqual(pedido.messages.map((m) => m.role), ['user'], 'as duas mensagens do cliente foram juntas');
  // No outro número a IA não atende.
  await chegar(hooks[1], c2.config.instancia, '5527922223333', { conversation: 'Oi' });
  await espera();
  assert.equal((await msgs((await conversa(c2.id, '5527922223333')).id)).mensagens.filter((m) => m.ia).length, 0);

  // Pediu atendente: a IA avisa o cliente, deixa o recado para a equipe e sai da conversa.
  await chegar(hooks[0], c.config.instancia, '5527922221111', { conversation: 'Quero falar com um atendente' });
  await espera();
  d = await msgs(cv.id);
  assert.ok(d.mensagens.some((m) => m.ia && m.texto?.startsWith('Claro! Vou chamar alguém')));
  assert.ok(d.mensagens.some((m) => m.direcao === 'interna' && m.texto?.includes('Pediu para falar com atendente.')));
  assert.equal(d.iaAtendendo, false);
  const antes = d.mensagens.filter((m) => m.ia && m.direcao === 'saida').length;
  await chegar(hooks[0], c.config.instancia, '5527922221111', { conversation: 'Alô?' });
  await espera();
  assert.equal((await msgs(cv.id)).mensagens.filter((m) => m.ia && m.direcao === 'saida').length, antes, 'depois de passar, não responde mais');

  // Sugestão de resposta: volta o texto, não envia nada.
  const sug = await ok('POST', `/crm/conversas/${cv.id}/sugerir`);
  assert.equal(sug.texto, 'Oi! Posso te ajudar com mais alguma coisa?', 'sem as aspas');
  assert.equal((await msgs(cv.id)).mensagens.filter((m) => m.direcao === 'saida').length, antes);

  // "Acionar IA" à mão: responde na hora ao cliente que está esperando; a equipe escrevendo desliga.
  await ok('POST', `/crm/conversas/${cv.id}/ia`, { ativa: true });
  await espera();
  assert.equal((await msgs(cv.id)).mensagens.filter((m) => m.ia && m.direcao === 'saida').length, antes + 1);
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Oi, aqui é a Ana, da equipe.' });
  assert.equal((await msgs(cv.id)).iaAtendendo, false);
  await chegar(hooks[0], c.config.instancia, '5527922221111', { conversation: 'Oi Ana' });
  await espera();
  assert.equal((await msgs(cv.id)).mensagens.filter((m) => m.ia && m.direcao === 'saida').length, antes + 1, 'com a equipe na conversa, a IA fica quieta');

  // Limite de respostas seguidas e IA fora do ar: a conversa fica na fila com o motivo anotado.
  for (const t of ['um', 'dois', 'três', 'quatro', 'cinco']) { await chegar(hooks[0], c.config.instancia, '5527922224444', { conversation: t }); await espera(900); }
  const lim = await msgs((await conversa(c.id, '5527922224444')).id);
  assert.equal(lim.mensagens.filter((m) => m.ia && m.direcao === 'saida').length, 3);
  assert.ok(lim.mensagens.some((m) => m.direcao === 'interna' && m.texto?.includes('limite de 3 respostas')));
  await chegar(hooks[0], c.config.instancia, '5527922225555', { conversation: 'teste de sobrecarga' });
  await espera();
  const fora = await msgs((await conversa(c.id, '5527922225555')).id);
  assert.ok(fora.mensagens.some((m) => m.direcao === 'interna' && m.texto?.includes('sobrecarregada')));
  assert.equal(fora.conversa.status, 'fila');

  // Foto mandada pelo cliente vai para a IA como imagem.
  await chegar(hooks[0], c.config.instancia, '5527922226666', { imageMessage: { mimetype: 'image/jpeg', caption: 'Tem essa?' } });
  await espera(900);
  const comFoto = await msgs((await conversa(c.id, '5527922226666')).id);
  if (comFoto.mensagens.some((m) => m.midia)) assert.ok(comFoto.mensagens.some((m) => m.ia && m.texto?.includes('Que peça linda na foto!')));

  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10 });
  for (const x of [c, c2]) await ok('DELETE', `/crm/canais/${x.id}`);
});

test('IA fora do chat: reconhecer peça pela foto, sugerir maleta e gerar foto de catálogo', async (t) => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const estado = await ok('GET', '/ia/estado');
  assert.deepEqual([estado.texto, estado.imagem], [true, false], 'Claude ligado no teste anterior; OpenAI ainda não');
  assert.equal((await ok('POST', '/ia/testar')).ok, true);

  // Reconhecer: a IA descreve, o cadastro acha as candidatas, e a IA compara com as fotos do cadastro.
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  t.after(() => banco.end());
  const locais = await ok('GET', '/estoque/locais');
  const origem = locais.find((l) => l.tipo === 'deposito') ?? locais[0];
  const cat = (await banco.query(`insert into categorias (nome) values ('Brincos IA') returning id`)).rows[0].id;
  const ids = [];
  for (const [ref, desc] of [['IA-ARG-1', 'Brinco argola dourado liso'], ['IA-ARG-2', 'Brinco argola dourado torcido'], ['IA-COL-1', 'Colar ponto de luz']]) {
    const p = (await banco.query(`insert into produtos (codigo_barras, referencia, descricao, categoria_id, preco, custo) values ($1, $1, $2, $3, 8990, 3000) returning id`, [ref, desc, cat])).rows[0].id;
    await banco.query(`insert into saldos (produto_id, local_id, quantidade) values ($1, $2, 4)`, [p, origem.id]);
    ids.push(p);
  }
  // As duas argolas ganham foto (enviada do computador), para a comparação.
  for (const id of ids.slice(0, 2)) assert.equal((await ok('POST', '/ia/foto-produto/usar', { produtoId: id, base64: PNG + (id === ids[0] ? '' : 'AA'), mime: 'image/png' })).fotos.length, 1);
  const rec = await ok('POST', '/ia/reconhecer-peca', { base64: `data:image/png;base64,${PNG}`, mime: 'image/png' });
  assert.equal(rec.descricao, 'Brinco de argola dourado, liso');
  const refs = rec.candidatos.map((c) => c.referencia);
  assert.ok(refs.includes('IA-ARG-1') && refs.includes('IA-ARG-2'));
  assert.ok(!refs.includes('IA-COL-1'), 'o colar não entra: não bate com a descrição');
  assert.equal(rec.candidatos[0].confianca, 92, 'a mais provável vem primeiro, com a confiança');
  assert.ok(rec.candidatos[0].referencia.startsWith('IA-ARG') && rec.candidatos[0].foto, 'as comparadas são as que têm foto');
  assert.equal(rec.candidatos[1].confianca, 20);
  assert.equal(rec.candidatos[0].estoque, 4);
  const comparacao = (await recebidos()).filter((r) => r.caminho === '/claude/v1/messages').pop().corpo;
  assert.equal(comparacao.messages[0].content.filter((b) => b.type === 'image').length, 3, 'a foto procurada e as duas do cadastro');
  assert.equal((await chamar('POST', '/ia/reconhecer-peca', { base64: 'x', mime: 'image/png' })).status, 400);

  // Maleta: a sugestão só usa o que existe e o que tem estoque, sem passar do valor alvo.
  const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Revendedora Da IA', telefone1: '27991239999', cidade: 'Vitória', uf: 'ES', limiteCredito: 500000 });
  const sug = await ok('POST', '/ia/sugerir-maleta', { representanteId: rep.id, origemId: origem.id, valorAlvo: 40000 });
  assert.ok(sug.itens.length >= 1 && sug.itens.length <= 3);
  assert.ok(sug.itens.every((i) => i.quantidade >= 1 && i.quantidade <= 4 && i.codigoBarras && i.preco > 0), 'quantidade dentro do estoque');
  assert.ok(!sug.itens.some((i) => i.referencia === 'NAO-EXISTE'), 'referência inventada pela IA é descartada');
  assert.equal(new Set(sug.itens.map((i) => i.produtoId)).size, sug.itens.length, 'sem repetir a peça');
  assert.ok(sug.total <= 40000 * 1.05, 'não passa do valor alvo');
  assert.equal(sug.total, sug.itens.reduce((t, i) => t + i.preco * i.quantidade, 0));
  assert.equal(sug.semHistorico, true);
  assert.equal(sug.resumo, 'Mais brincos, que é o que ela mais vende.');
  assert.equal((await chamar('POST', '/ia/sugerir-maleta', { representanteId: rep.id, origemId: origem.id, valorAlvo: 500 })).status, 400);

  // Foto de catálogo: sem a chave da OpenAI avisa; com a chave gera, e só entra no produto quando aprovada.
  const semChave = await chamar('POST', '/ia/foto-produto', { produtoId: ids[2], estilo: 'fundo_branco', base64: PNG, mime: 'image/png' });
  assert.equal(semChave.status, 503);
  await ok('PUT', '/integracoes/ia', { valores: { OPENAI_API_KEY: 'chave-openai-teste' } });
  assert.equal((await chamar('POST', '/ia/foto-produto', { produtoId: ids[2], estilo: 'fundo_branco' })).status, 400, 'sem foto de origem');
  const gerada = await ok('POST', '/ia/foto-produto', { produtoId: ids[2], estilo: 'modelo', base64: PNG, mime: 'image/png', pedido: 'cabelo preso' });
  assert.match(gerada.url, /^\/api\/fotos\/[a-f0-9]{40}\.png$/);
  const pedidoImg = (await recebidos()).filter((r) => r.caminho === '/openai/v1/images/edits').pop().corpo;
  assert.equal(pedidoImg.size, '1024x1536');
  assert.ok(pedidoImg.prompt.includes('Colar ponto de luz') && pedidoImg.prompt.includes('cabelo preso') && pedidoImg.prompt.includes('exatamente a da foto'));
  assert.ok(pedidoImg.images[0].image_url.startsWith('data:image/png;base64,'));
  assert.equal(pedidoImg.model, undefined, 'sem modelo escolhido, usa o padrão da OpenAI');
  assert.equal((await fetch(API.replace(/\/api$/, '') + gerada.url)).status, 200, 'a foto gerada abre');
  assert.deepEqual((await banco.query('select fotos from produtos where id = $1', [ids[2]])).rows[0].fotos, [], 'ainda não entrou no produto');
  assert.deepEqual((await ok('POST', '/ia/foto-produto/usar', { produtoId: ids[2], url: gerada.url, principal: true })).fotos, [gerada.url]);
  // Gerar a partir de uma foto que já é do produto, e tirar uma foto.
  const outra = await ok('POST', '/ia/foto-produto', { produtoId: ids[2], estilo: 'ambiente', fotoAtual: gerada.url });
  assert.ok(outra.url);
  assert.equal((await chamar('POST', '/ia/foto-produto', { produtoId: ids[2], estilo: 'ambiente', fotoAtual: '/api/fotos/de-outro-produto.png' })).status, 400);
  assert.deepEqual((await ok('POST', '/ia/foto-produto/tirar', { produtoId: ids[2], url: gerada.url })).fotos, []);

  // Mercado Livre: seleção, o que falta, completar com IA (vira sugestão) e aprovar.
  await banco.query(`update produtos set medidas = '{"peso": 6}'::jsonb where id = $1`, [ids[0]]);
  const semFoto = (await ok('POST', '/produtos', { descricao: 'Zircônia avulsa sem foto ML', referencia: 'ML-SF', preco: 4990, custo: 1500 })).id;
  const comFoto = ids[2];
  await ok('POST', '/ia/foto-produto/usar', { produtoId: comFoto, url: outra.url, principal: true });
  await ok('POST', '/marketplace/ml/selecionar', { ids: [semFoto, comFoto], incluir: true });
  let ml = await ok('GET', '/marketplace/ml');
  const itemC = ml.itens.find((i) => i.id === comFoto);
  assert.ok(['fotos', 'titulo', 'descricao', 'embalagem', 'preco'].every((p) => itemC.pendencias.includes(p)), JSON.stringify(itemC.pendencias));
  assert.ok(ml.itens.find((i) => i.id === semFoto).pendencias.includes('sem_foto'));
  await ok('POST', '/marketplace/ml/completar', { ids: [semFoto, comFoto], acrescimoPct: 10 });
  assert.equal((await chamar('POST', '/marketplace/ml/completar', { ids: [comFoto] })).status, 400, 'um preenchimento por vez');
  for (let i = 0; i < 80 && (await ok('GET', '/marketplace/ml/execucao')).rodando; i++) await new Promise((r) => setTimeout(r, 250));
  ml = await ok('GET', '/marketplace/ml');
  const sC = ml.itens.find((i) => i.id === comFoto).sugestao;
  assert.equal(sC.fotos.length, 2, 'completa até 3 fotos a partir da foto real');
  assert.ok(sC.titulo.length <= 60 && sC.titulo.startsWith('Colar ponto de luz'), sC.titulo);
  assert.ok(sC.estimados.includes('embalagem') && sC.preco % 100 === 90);
  const sS = ml.itens.find((i) => i.id === semFoto).sugestao;
  assert.equal(sS.fotos.length, 0);
  assert.match(sS.avisos.join(' '), /Sem foto real/);
  assert.deepEqual((await banco.query('select fotos, titulo_marketplace from produtos where id = $1', [comFoto])).rows[0], { fotos: [outra.url], titulo_marketplace: null }, 'nada entra antes de aprovar');
  assert.equal((await chamar('POST', `/marketplace/ml/${comFoto}/aprovar`, { fotos: [], titulo: 'x'.repeat(61) })).status, 400);
  await ok('POST', `/marketplace/ml/${comFoto}/aprovar`, { fotos: [sC.fotos[0].url], titulo: sC.titulo, descricao: sC.descricao + ' Peça linda para o dia a dia, combina com tudo e vem pronta para presente.', peso: 5, pacote: sC.pacote, preco: sC.preco });
  const depois = (await ok('GET', '/marketplace/ml')).itens.find((i) => i.id === comFoto);
  assert.ok(depois.fotos.includes(sC.fotos[0].url), 'a foto aprovada entra na peça');
  assert.equal(depois.sugestao, null);
  assert.ok(depois.dadosEstimados.includes('embalagem') && !depois.dadosEstimados.includes('peso'), 'peso digitado deixa de ser estimado');
  assert.deepEqual(depois.pendencias, ['fotos'], JSON.stringify(depois.pendencias));
  await ok('PATCH', `/marketplace/ml/${comFoto}`, { pacote: sC.pacote });
  assert.ok(!(await ok('GET', '/marketplace/ml')).itens.find((i) => i.id === comFoto).dadosEstimados.includes('embalagem'));
  await ok('POST', '/marketplace/ml/selecionar', { ids: [semFoto], incluir: false });
  assert.ok(!(await ok('GET', '/marketplace/ml')).itens.some((i) => i.id === semFoto));
  await ok('PATCH', `/produtos/${semFoto}`, { ativo: false });

  // O consumo do mês aparece por recurso.
  const uso = await ok('GET', '/ia/uso');
  for (const r of ['agente', 'sugestao', 'reconhecer_peca', 'maleta', 'foto', 'teste']) assert.ok(uso.find((x) => x.recurso === r)?.chamadas >= 1, r);
});

test('transcrição de áudio no chat: sozinha quando chega, o agente responde ao que foi falado, botão para tentar de novo', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Áudios', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const chegar = (tel, message) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `AUD${++n}` }, pushName: 'Cliente do Áudio', message, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 900) => new Promise((r) => setTimeout(r, ms));
  const conversa = async (tel) => (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel);
  const ia = (await ok('GET', '/integracoes')).find((i) => i.chave === 'ia');
  assert.equal(ia.ambiente, 'Claude e OpenAI');
  assert.ok(ia.campos.some((x) => x.nome === 'IA_TRANSCREVER_AUTO'));

  // O agente atende este número: espera a transcrição e responde ao que foi falado.
  await ok('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos brincos, colares e anéis.', maxRespostas: 3 });
  await chegar('5527933331111', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 6, ptt: true, url: 'https://mmg.whatsapp.net/audio-1' } });
  await espera(1500);
  let d = await ok('GET', `/crm/conversas/${(await conversa('5527933331111')).id}/mensagens`);
  assert.equal(d.recursos.transcrever, true);
  const audio = d.mensagens.find((m) => m.tipo === 'audio');
  assert.deepEqual([audio.transcricaoStatus, audio.transcricao], ['feita', 'Oi, vocês têm brinco de argola dourado? Queria ver o preço.']);
  assert.ok(d.mensagens.some((m) => m.ia && m.direcao === 'saida' && m.texto.startsWith('Temos sim!')), 'a IA respondeu ao conteúdo do áudio');
  const chamada = (await recebidos()).filter((r) => r.caminho === '/openai/v1/audio/transcriptions').pop();
  assert.ok(chamada, 'mandou o áudio para a OpenAI');
  assert.match((await conversa('5527933331111')).ultimaMensagem ?? '', /^(🎤 Oi, vocês têm brinco|Temos sim)/, 'a lista mostra o que foi falado (ou a resposta da IA, que veio depois)');
  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10 });

  // Falha: fica marcado com o motivo, e o botão tenta de novo. Transcrição feita não chama a OpenAI outra vez.
  await chegar('5527933332222', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', url: 'https://mmg.whatsapp.net/audio-falha' } });
  await espera();
  const cv2 = (await conversa('5527933332222')).id;
  const ruim = (await ok('GET', `/crm/conversas/${cv2}/mensagens`)).mensagens.find((m) => m.tipo === 'audio');
  assert.equal(ruim.transcricaoStatus, 'falhou');
  assert.match(ruim.transcricaoErro, /corrupted/);
  const r2 = await chamar('POST', `/crm/conversas/${cv2}/mensagens/${ruim.id}/transcrever`);
  assert.equal(r2.status, 400);
  const antes = (await recebidos()).filter((r) => r.caminho === '/openai/v1/audio/transcriptions').length;
  const r3 = await ok('POST', `/crm/conversas/${(await conversa('5527933331111')).id}/mensagens/${audio.id}/transcrever`);
  assert.equal(r3.transcricao, audio.transcricao);
  assert.equal((await recebidos()).filter((r) => r.caminho === '/openai/v1/audio/transcriptions').length, antes, 'não pagou de novo');
  assert.equal((await chamar('POST', `/crm/conversas/${cv2}/mensagens/${audio.id}/transcrever`)).status, 404, 'mensagem de outra conversa');
  const texto = (await ok('GET', `/crm/conversas/${cv2}/mensagens`)).mensagens.find((m) => m.tipo !== 'audio');
  if (texto) assert.equal((await chamar('POST', `/crm/conversas/${cv2}/mensagens/${texto.id}/transcrever`)).status, 400);

  // Desligado o automático: o áudio chega sem transcrição e só transcreve no clique.
  await ok('PUT', '/integracoes/ia', { valores: { IA_TRANSCREVER_AUTO: 'nao' } });
  await chegar('5527933333333', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', url: 'https://mmg.whatsapp.net/audio-3' } });
  await espera();
  const cv3 = (await conversa('5527933333333')).id;
  const manual = (await ok('GET', `/crm/conversas/${cv3}/mensagens`)).mensagens.find((m) => m.tipo === 'audio');
  assert.equal(manual.transcricaoStatus, null);
  assert.match((await ok('POST', `/crm/conversas/${cv3}/mensagens/${manual.id}/transcrever`)).transcricao, /argola/);
  assert.ok((await ok('GET', '/ia/uso')).some((u) => u.recurso === 'transcricao'), 'aparece no consumo da IA');
  // Mesmo com o automático desligado, a IA não responde "não consegui ouvir": transcreve o áudio antes de responder.
  await ok('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos brincos, colares e anéis.', maxRespostas: 3 });
  await chegar('5527933334444', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', url: 'https://mmg.whatsapp.net/audio-4' } });
  let d4;
  for (let i = 0; i < 40; i++) { await espera(150); const cv = await conversa('5527933334444'); d4 = cv && (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)); if (d4?.mensagens.some((m) => m.ia && m.direcao === 'saida')) break; }
  assert.equal(d4.mensagens.find((m) => m.tipo === 'audio').transcricaoStatus, 'feita', 'transcreveu para a IA');
  assert.ok(d4.mensagens.some((m) => m.ia && m.direcao === 'saida' && m.texto.startsWith('Temos sim!')), 'a IA respondeu ao que foi falado');
  // Áudio que não dá para transcrever: a IA diz a verdade e chama a equipe (não pede para repetir).
  await chegar('5527933335555', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', url: 'https://mmg.whatsapp.net/audio-falha' } });
  let d5;
  for (let i = 0; i < 40; i++) { await espera(150); const cv = await conversa('5527933335555'); d5 = cv && (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)); if (d5?.mensagens.some((m) => m.direcao === 'interna' && /passou esta conversa/.test(m.texto))) break; }
  const aviso = d5.mensagens.find((m) => m.ia && m.direcao === 'saida');
  assert.match(aviso.texto, /não consegui ouvir seu áudio.*chamei alguém da equipe/);
  assert.ok(d5.mensagens.some((m) => m.direcao === 'interna' && /não conseguiu transcrever.*corrupted/.test(m.texto)), 'nota com o motivo para a equipe');
  assert.equal(d5.mensagens.filter((m) => m.ia && m.direcao === 'saida').length, 1, 'uma mensagem só');
  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10 });
  await ok('PUT', '/integracoes/ia', { valores: { IA_TRANSCREVER_AUTO: 'sim' } });
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('agente responde em áudio: espelha o áudio do cliente, voz escolhida, sempre com texto junto, exemplo para ouvir', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Áudio de volta', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const chegar = (tel, message) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `VOZ${++n}` }, pushName: 'Cliente da Voz', message, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 1500) => new Promise((r) => setTimeout(r, ms));
  const msgs = async (tel) => (await ok('GET', `/crm/conversas/${(await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel).id}/mensagens`)).mensagens.filter((m) => m.ia && m.direcao === 'saida');

  await ok('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos brincos, colares e anéis.', maxRespostas: 5, respostaAudio: 'espelhar', vozProvedor: 'openai', vozOpenai: 'coral' });
  const cfg = await ok('GET', '/crm/ia-agente');
  assert.equal(cfg.respostaAudio, 'espelhar');
  assert.equal(cfg.voz.disponivel, 'openai');
  // Cliente escreveu: resposta em texto.
  await chegar('5527944441111', { conversation: 'Oi' });
  await espera(900);
  assert.equal((await msgs('5527944441111')).at(-1).tipo, 'texto');
  // Cliente mandou áudio: resposta em áudio, com a voz escolhida; o texto fica guardado para a equipe ler.
  await chegar('5527944441111', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 5, ptt: true, url: 'https://mmg.whatsapp.net/audio-1' } });
  await espera();
  const resposta = (await msgs('5527944441111')).at(-1);
  assert.equal(resposta.tipo, 'audio');
  assert.match(resposta.texto, /^Temos sim!/);
  const tts = (await recebidos()).filter((r) => r.caminho === '/openai/v1/audio/speech').pop();
  assert.equal(tts.corpo.voice, 'coral');
  assert.match(tts.corpo.input, /^Temos sim!/);
  assert.ok((await recebidos()).some((r) => r.caminho.includes('message/sendWhatsAppAudio')), 'saiu como áudio de WhatsApp');
  // "Sempre", com o texto junto.
  await ok('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos brincos.', maxRespostas: 5, respostaAudio: 'sempre', audioComTexto: true });
  await chegar('5527944442222', { conversation: 'Oi' });
  await espera();
  assert.deepEqual((await msgs('5527944442222')).map((m) => m.tipo), ['audio', 'texto']);
  // Exemplo da voz.
  const ex = await fetch(API + '/crm/ia-agente/ouvir', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ texto: 'Oi!', provedor: 'openai', voz: 'nova' }) });
  assert.equal(ex.headers.get('content-type'), 'audio/mpeg');
  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10, respostaAudio: 'nunca', audioComTexto: false });
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('multiagentes: recepção pergunta e escolhe o especialista, troca quando o assunto muda, limite de trocas, mesmo nome', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Multiagentes', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const tel = '5527944445555';
  const chegar = (texto) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `MULTI${++n}` }, pushName: 'Cliente Multi', message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 700) => new Promise((r) => setTimeout(r, ms));
  const msgs = async () => {
    const cv = (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel);
    return (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)).mensagens;
  };

  // Especialistas sugeridos; não duplica se pedir de novo.
  const lista = await ok('POST', '/crm/ia-agentes/sugeridos');
  assert.deepEqual(lista.map((a) => [a.funcao, a.ativo]), [['vendas', true], ['recrutamento', true], ['revendedora', true], ['cobranca', false]], 'o de Cobrança já vem criado, desligado (sem número do Financeiro)');
  assert.equal((await ok('POST', '/crm/ia-agentes/sugeridos')).length, 4);
  assert.equal((await chamar('POST', '/crm/ia-agentes', { funcao: 'vendas', nome: 'Outro', quando: 'Duplicado de propósito' })).status, 400);
  assert.equal((await chamar('POST', '/crm/ia-agentes', { funcao: 'Pós Venda', nome: 'Pós', quando: 'Chave com espaço e maiúscula' })).status, 400);
  const pos = await ok('POST', '/crm/ia-agentes', { funcao: 'posvenda', nome: 'Pós-venda', quando: 'Troca, defeito ou garantia de peça comprada.', ativo: false });
  assert.equal((await ok('GET', '/crm/ia-agente')).especialistas.length, 5);
  await ok('PUT', '/crm/ia-agente', { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos semijoias.', maxRespostas: 8, nome: 'Ari', maxTransferencias: 2 });

  // 1) Só "oi": a recepção pergunta (com o modelo barato).
  await chegar('Oi');
  await espera();
  let m = await msgs();
  assert.equal(m.at(-1).texto, 'Oi! Me conta o que você está procurando? 😊');
  const triagem = (await recebidos()).filter((r) => r.caminho === '/claude/v1/messages' && sys(r.corpo.system).includes('recepção do WhatsApp')).pop();
  assert.equal(triagem.corpo.model, 'claude-haiku-5-5', 'recepção usa o modelo da triagem');
  assert.ok(!sys(triagem.corpo.system).includes('"posvenda"'), 'especialista desligado não entra na triagem');

  // 2) Fala de peça: vai para Vendas, com recado interno, e Vendas responde.
  await chegar('Queria ver brinco de argola');
  await espera();
  m = await msgs();
  assert.ok(m.some((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 Recepção → Vendas')));
  assert.match(m.at(-1).texto, /^Temos várias argolas!/);

  // 3) Muda de assunto: Vendas passa para "Quero revender" sem mandar nada, e ela responde com o mesmo nome.
  await chegar('Na verdade eu quero revender');
  await espera();
  m = await msgs();
  assert.ok(m.some((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 Vendas → Quero revender')));
  assert.equal(m.filter((x) => x.direcao === 'saida' && x.texto === '').length, 0, 'a troca não manda mensagem vazia');
  assert.match(m.at(-1).texto, /aqui é a Ari! Em qual cidade/);

  // 4) Pula de assunto de novo: passa do limite de 2 trocas e vai para a equipe.
  await chegar('E a maleta, como funciona?');
  await espera(1000);
  m = await msgs();
  assert.ok(m.some((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 Quero revender → Vendas')));
  assert.match(m.filter((x) => x.direcao === 'interna').at(-1).texto, /A IA passou esta conversa para a equipe\. Mudou de assunto mais de 2 vez/);

  // A equipe assume e devolve para a fila: começa de novo pela recepção.
  const cv = (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel);
  await ok('POST', `/crm/conversas/${cv.id}/ia`, { ativa: true });
  await espera();
  m = await msgs();
  assert.ok(m.filter((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 Recepção →')).length >= 2, 'religada, a IA começa de novo pela recepção (trocas zeradas)');
  assert.equal(m.at(-1).direcao, 'saida', 'e responde quem estava esperando');

  await ok('PATCH', `/crm/ia-agentes/${pos.id}`, { ativo: true, quando: 'Troca, defeito ou garantia de peça já comprada.' });
  await ok('DELETE', `/crm/ia-agentes/${pos.id}`);
  assert.equal((await ok('GET', '/crm/ia-agente')).especialistas.length, 4);
  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10 });
  for (const a of lista.filter((x) => x.funcao !== 'cobranca')) await ok('DELETE', `/crm/ia-agentes/${a.id}`);
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('RH e ponto: cadastro, login pelo CPF, batida com foto e GPS, ajustes, espelho, ciência, documentos, AFD/AEJ e contabilidade', async () => {
  const gestor = token;
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const menos = (n) => new Date(Date.now() - 3 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
  const empresas = await ok('GET', '/empresas');
  const emp = empresas.find((e) => e.cnpj) ?? empresas[0];
  const escala = (await ok('GET', '/rh/escalas')).find((e) => e.nome === 'Comercial 44h');
  assert.ok(escala, 'escala de exemplo criada pela migração');
  await ok('POST', '/rh/locais', { nome: 'Loja Centro', latitude: -20.3297, longitude: -40.2925, raioM: 150 });
  const cfg = await ok('GET', '/rh/config');
  await ok('PUT', '/rh/config', { ...cfg, cercaGps: 'bloquear', exigirFoto: true, contabilidadeEmail: 'dp@contabil.exemplo' });
  const grupos = await ok('GET', '/rh/grupos');
  const soPonto = grupos.find((g) => g.nome === 'Somente ponto');
  assert.ok(soPonto, 'grupo "Somente ponto" criado pela migração');

  const base = { empresaId: emp.id, nome: 'Carlos Motoboy da Silva', cpf: '529.982.247-25', cargo: 'Motoboy', escalaId: escala.id, dataAdmissao: menos(70), salario: 180000 };
  assert.equal((await chamar('POST', '/rh/funcionarios', { ...base, cpf: '111.111.111-11' })).status, 400, 'CPF inválido');
  const f = await ok('POST', '/rh/funcionarios', { ...base, acesso: { grupoId: soPonto.id } });
  assert.equal(f.acessoCriado.login, '52998224725', 'sem e-mail, o login é o CPF');
  assert.equal((await chamar('POST', '/rh/funcionarios', base)).status, 400, 'CPF repetido');

  // O motoboy entra com o CPF, troca a senha provisória e só enxerga o ponto.
  token = '';
  const login = await ok('POST', '/auth/login', { email: '529.982.247-25', senha: f.acessoCriado.senha });
  assert.equal(login.trocarSenha, true);
  token = login.token;
  await ok('POST', '/auth/trocar-senha', { atual: f.acessoCriado.senha, nova: 'MotoboySenha2026' });
  const eu = await ok('GET', '/ponto/eu');
  assert.equal(eu.eFuncionario, true);
  assert.equal(eu.exigirFoto, true);
  assert.equal((await chamar('GET', '/rh/resumo')).status, 403, 'sem acesso ao RH');
  assert.equal((await chamar('GET', '/maletas')).status, 403, 'sem acesso a nada além do ponto');

  // Batida: sem foto recusa; longe da loja recusa (cerca em "bloquear"); na loja grava com NSR e hash.
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex').toString('base64');
  assert.equal((await chamar('POST', '/ponto/marcar', { latitude: -20.3297, longitude: -40.2925, precisao: 10 })).status, 400, 'foto obrigatória');
  const longe = await chamar('POST', '/ponto/marcar', { latitude: -20.5, longitude: -40.5, precisao: 10, foto: jpeg });
  assert.equal(longe.status, 400);
  assert.match(longe.dados.mensagem, /local de trabalho/);
  const c1 = await ok('POST', '/ponto/marcar', { latitude: -20.3298, longitude: -40.2926, precisao: 15, foto: jpeg });
  assert.equal(c1.titulo, 'Comprovante de Registro de Ponto do Trabalhador');
  assert.match(c1.hash, /^[0-9a-f]{64}$/);
  assert.ok(c1.nsr >= 2, 'o NSR 1 é a inclusão do empregado (registro tipo 5)');
  assert.match(c1.dataHora, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00-0300$/);
  assert.equal((await chamar('POST', '/ponto/marcar', { latitude: -20.3298, longitude: -40.2926, foto: jpeg })).status, 400, 'segunda batida no mesmo minuto é recusada');
  assert.equal((await ok('GET', '/ponto/eu')).marcacoes.length, 1);
  assert.equal((await ok('GET', `/ponto/comprovante/${c1.id}`)).nsr, c1.nsr);

  // Gestor ajusta um dia útil do mês passado (o motoboy esqueceu de bater): inclusões com motivo.
  token = gestor;
  const feriados = new Set([...regras.feriadosNacionais(Number(menos(40).slice(0, 4))).map((x) => x.data)]);
  const mesPassado = (() => { const [a, m] = hoje.split('-').map(Number); return new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 7); })();
  let dia = `${mesPassado}-08`;
  while ([0, 6].includes(new Date(`${dia}T12:00:00Z`).getUTCDay()) || feriados.has(dia)) dia = new Date(new Date(`${dia}T12:00:00Z`).getTime() + 86400e3).toISOString().slice(0, 10);
  for (const hora of ['07:45', '12:00', '13:00', '18:20']) await ok('POST', '/rh/tratamentos', { tipo: 'inclusao', funcionarioId: f.id, data: dia, hora, motivo: 'Esqueceu de bater, confirmado pela gerente' });
  assert.equal((await chamar('POST', '/rh/tratamentos', { tipo: 'inclusao', funcionarioId: f.id, data: dia, hora: '09:00', motivo: 'x' })).status, 400, 'motivo curto demais');
  // Atestado no dia seguinte útil: não é falta.
  let diaAtestado = new Date(new Date(`${dia}T12:00:00Z`).getTime() + 86400e3).toISOString().slice(0, 10);
  while ([0, 6].includes(new Date(`${diaAtestado}T12:00:00Z`).getUTCDay()) || feriados.has(diaAtestado)) diaAtestado = new Date(new Date(`${diaAtestado}T12:00:00Z`).getTime() + 86400e3).toISOString().slice(0, 10);
  await ok('POST', `/rh/funcionarios/${f.id}/ocorrencias`, { tipo: 'atestado', de: diaAtestado, ate: diaAtestado, observacao: 'Atestado de 1 dia' });
  const esp = await ok('GET', `/rh/espelho/${f.id}?competencia=${mesPassado}`);
  const d1 = esp.dias.find((x) => x.data === dia);
  assert.equal(d1.marcacoes.length, 4);
  assert.ok(d1.marcacoes.every((m) => m.origem === 'incluida'));
  assert.equal(d1.extra50, 47, 'chegou 15 min antes e saiu 32 min depois');
  const d2 = esp.dias.find((x) => x.data === diaAtestado);
  assert.equal(d2.faltaDia, false);
  assert.equal(d2.ocorrencia, 'Atestado médico');
  assert.ok(esp.totais.faltasDias > 0, 'os outros dias úteis sem batida são falta');

  // Hoje: desconsidera a batida real (fica guardada, só não conta).
  await ok('POST', '/rh/tratamentos', { tipo: 'desconsiderar', funcionarioId: f.id, registroId: c1.id, motivo: 'Bateu por engano antes de sair de casa' });
  const espHoje = await ok('GET', `/rh/espelho/${f.id}?competencia=${hoje.slice(0, 7)}`);
  assert.equal(espHoje.dias.find((x) => x.data === hoje).marcacoes[0].desconsiderada, true);

  // Fecha o mês passado; o funcionário confirma pelo celular.
  const fech = await ok('POST', '/rh/fechar', { competencia: mesPassado });
  assert.ok(fech.fechados >= 1);
  token = (await ok('POST', '/auth/login', { email: '52998224725', senha: 'MotoboySenha2026' })).token;
  assert.ok((await ok('GET', '/ponto/eu')).espelhosParaConfirmar.includes(mesPassado));
  await ok('POST', `/ponto/espelho/${mesPassado}/ciente`, {});
  assert.equal((await chamar('POST', `/ponto/espelho/${mesPassado}/ciente`, {})).status, 400, 'confirma uma vez só');

  // Contracheque na pasta: o funcionário vê, baixa e confirma o recebimento; o que é só do RH ele não vê.
  token = gestor;
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
  const cc = await ok('POST', `/rh/funcionarios/${f.id}/documentos`, { tipo: 'contracheque', competencia: mesPassado, nomeArquivo: 'holerite.pdf', mime: 'application/pdf', base64: pdf });
  assert.match(cc.titulo, /^Contracheque \d{2}\/\d{4}$/);
  await ok('POST', `/rh/funcionarios/${f.id}/documentos`, { tipo: 'aso_admissional', validade: menos(-20), nomeArquivo: 'aso.pdf', mime: 'application/pdf', base64: pdf, visivelFuncionario: false });
  assert.ok((await ok('GET', '/rh/vencimentos')).some((v) => v.funcionarioId === f.id), 'exame vencendo em 20 dias aparece no alerta');
  token = (await ok('POST', '/auth/login', { email: '52998224725', senha: 'MotoboySenha2026' })).token;
  const meus = await ok('GET', '/ponto/documentos');
  assert.equal(meus.length, 1, 'só o que foi liberado');
  const arq = await fetch(`${API}/ponto/documentos/${meus[0].id}/arquivo`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(arq.status, 200);
  assert.match(await arq.text(), /^%PDF/);
  await ok('POST', `/ponto/documentos/${meus[0].id}/ciente`, {});

  // Arquivos oficiais e pacote para a contabilidade.
  token = gestor;
  const de = `${mesPassado}-01`;
  const afd = await fetch(`${API}/rh/afd?empresaId=${emp.id}&de=${menos(80)}&ate=${hoje}`, { headers: { authorization: `Bearer ${token}` } });
  if (emp.cnpj) {
    assert.equal(afd.status, 200);
    const linhas = Buffer.from(await afd.arrayBuffer()).toString('latin1').split('\r\n').filter(Boolean);
    assert.equal(linhas[0].length, 302);
    assert.ok(linhas.some((l) => l[9] === '5' && l.includes('Carlos Motoboy')), 'registro de inclusão do empregado');
    const m7 = linhas.find((l) => l[9] === '7');
    assert.equal(m7.length, 137);
    assert.equal(m7.slice(73), c1.hash, 'marcação com o mesmo hash do comprovante');
    const aej = await fetch(`${API}/rh/aej?empresaId=${emp.id}&de=${de}&ate=${hoje}`, { headers: { authorization: `Bearer ${token}` } });
    const txt = Buffer.from(await aej.arrayBuffer()).toString('latin1');
    assert.match(txt, /^01\|1\|/);
    assert.match(txt, /\|I\|[^|]*\|Esqueceu de bater/, 'inclusões com motivo no AEJ');
    assert.match(txt, /\|D\|000\|O\|\|Bateu por engano/, 'desconsideração com motivo');

    // Certificado A1 da empresa: o AFD sai num .zip com a assinatura .p7s, conferida pelo OpenSSL.
    const forge = createRequire(import.meta.url)('node-forge');
    const pfx = (cnpj, validade = '2030-01-01') => {
      const k = forge.pki.rsa.generateKeyPair(1024);
      const c = forge.pki.createCertificate();
      c.publicKey = k.publicKey; c.serialNumber = '0a0b';
      c.validity.notBefore = new Date('2026-01-01'); c.validity.notAfter = new Date(validade);
      const n = [{ shortName: 'CN', value: `EMPRESA TESTE:${cnpj}` }];
      c.setSubject(n); c.setIssuer(n); c.sign(k.privateKey, forge.md.sha256.create());
      return Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(k.privateKey, [c], 'senha-cert', { algorithm: '3des' })).getBytes(), 'binary').toString('base64');
    };
    const cnpjEmp = emp.cnpj.replace(/\D/g, '');
    assert.equal((await chamar('POST', `/rh/certificados/${emp.id}`, { base64: pfx(cnpjEmp), senha: 'errada' })).status, 400, 'senha errada');
    assert.match((await chamar('POST', `/rh/certificados/${emp.id}`, { base64: pfx('99888777000166'), senha: 'senha-cert' })).dados.mensagem, /outra empresa/);
    assert.match((await chamar('POST', `/rh/certificados/${emp.id}`, { base64: pfx(cnpjEmp, '2026-02-01'), senha: 'senha-cert' })).dados.mensagem, /venceu/);
    const cert = await ok('POST', `/rh/certificados/${emp.id}`, { base64: pfx(cnpjEmp), senha: 'senha-cert' });
    assert.equal(cert.cnpj, cnpjEmp);
    const lista = await ok('GET', '/rh/certificados');
    assert.equal(lista.find((x) => x.empresaId === emp.id).situacao, 'ok');
    assert.ok(!JSON.stringify(lista).includes('senha-cert') && !JSON.stringify(lista).includes('pfx'), 'nem arquivo nem senha voltam');
    const zip = await fetch(`${API}/rh/afd?empresaId=${emp.id}&de=${menos(80)}&ate=${hoje}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(zip.headers.get('content-type'), 'application/zip');
    const { unzipSync } = createRequire(import.meta.url)('fflate');
    const arqs = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    const nomeAfd = Object.keys(arqs).find((n) => !n.endsWith('.p7s'));
    assert.ok(arqs[`${nomeAfd}.p7s`], 'assinatura com o mesmo nome + .p7s');
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    const dir = mkdtempSync('/tmp/afd-');
    writeFileSync(`${dir}/a.txt`, arqs[nomeAfd]);
    writeFileSync(`${dir}/a.p7s`, arqs[`${nomeAfd}.p7s`]);
    execFileSync('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', `${dir}/a.p7s`, '-content', `${dir}/a.txt`, '-noverify', '-out', '/dev/null'], { stdio: 'pipe' });
    const prevAfd = await ok('POST', '/rh/contabilidade/previa', { competencia: mesPassado, itens: ['afd'] });
    assert.ok(prevAfd.arquivos.some((a) => a.nome.endsWith('.p7s')), 'pacote da contabilidade leva a assinatura');
    await ok('DELETE', `/rh/certificados/${emp.id}`);
    assert.equal((await fetch(`${API}/rh/afd?empresaId=${emp.id}&de=${menos(80)}&ate=${hoje}`, { headers: { authorization: `Bearer ${token}` } })).headers.get('content-type'), 'text/plain; charset=ISO-8859-1');
  }
  const previa = await ok('POST', '/rh/contabilidade/previa', { competencia: mesPassado, itens: ['ponto_resumo', 'ponto_diario', 'ocorrencias', 'movimentacoes', 'vendas', 'comissoes', 'documentos'] });
  const nomes = previa.arquivos.map((a) => a.nome);
  assert.ok(nomes.some((n) => n.startsWith('ponto-resumo-')));
  assert.ok(nomes.some((n) => n.startsWith('comissoes-')));
  const resumoCsv = await fetch(`${API}/rh/contabilidade/arquivo`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ competencia: mesPassado, itens: ['ponto_resumo'], nome: nomes.find((n) => n.startsWith('ponto-resumo-')) }) });
  const csvTxt = await resumoCsv.text();
  assert.match(csvTxt, /Carlos Motoboy da Silva;52998224725;Motoboy;/);
  assert.match(csvTxt, /;sim;\d{2}\/\d{2}\/\d{4}/, 'mês fechado e confirmado pelo funcionário');
  const env = await ok('POST', '/rh/contabilidade/enviar', { competencia: mesPassado, itens: ['ponto_resumo', 'ocorrencias'], canal: 'email', destino: 'dp@contabil.exemplo' });
  assert.equal(env.status, 'enviado');
  const zapi = (await ok('GET', '/crm/canais')).find((c) => c.tipo === 'qrcode');
  if (zapi) {
    const envW = await ok('POST', '/rh/contabilidade/enviar', { competencia: mesPassado, itens: ['ponto_resumo'], canal: 'whatsapp', destino: '27999112233', canalId: zapi.id });
    assert.equal(envW.status, 'enviado');
    assert.ok((await recebidos()).some((r) => r.caminho.includes('/send-document/csv')), 'arquivo foi como documento no WhatsApp');
  }
  assert.ok((await ok('GET', '/rh/envios')).length >= 1);

  // Arquivo que não é PDF nem imagem (ou diz ser HTML) nunca abre dentro do sistema: sai como download.
  const html = await ok('POST', `/rh/funcionarios/${f.id}/documentos`, { tipo: 'outro', nomeArquivo: 'pagina.html', mime: 'text/html', base64: Buffer.from('<script>alert(1)</script>').toString('base64') });
  const baixado = await fetch(`${API}/rh/documentos/${html.id}/arquivo`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(baixado.headers.get('content-type'), 'application/octet-stream');
  assert.match(baixado.headers.get('content-disposition'), /^attachment/);
  const pdfAberto = await fetch(`${API}/rh/documentos/${cc.id}/arquivo`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(pdfAberto.headers.get('content-type'), 'application/pdf');
  assert.match(pdfAberto.headers.get('content-disposition'), /^inline/);

  // Ajuste em mês já fechado e confirmado: o fechamento deixa de valer (fecha de novo, confirma de novo).
  assert.ok((await ok('GET', `/rh/espelho/${f.id}?competencia=${mesPassado}`)).fechamento?.cienteEm, 'estava fechado e confirmado');
  const aj = await ok('POST', '/rh/tratamentos', { tipo: 'inclusao', funcionarioId: f.id, data: `${mesPassado}-10`, hora: '08:00', motivo: 'Batida esquecida, achada depois do fechamento' });
  assert.equal((await ok('GET', `/rh/espelho/${f.id}?competencia=${mesPassado}`)).fechamento, null, 'mês reaberto pelo ajuste');
  await ok('DELETE', `/rh/tratamentos/${aj.id}`);
  await ok('POST', '/rh/fechar', { competencia: mesPassado, funcionarioIds: [f.id] });
  assert.equal((await ok('GET', `/rh/espelho/${f.id}?competencia=${mesPassado}`)).fechamento.cienteEm, null, 'precisa confirmar de novo');

  // Quem cuida do RH não troca a senha nem rebaixa o acesso de quem tem mais acesso que ele.
  const chefe = await ok('POST', '/rh/funcionarios', { ...base, nome: 'Diretora Teste', cpf: '111.444.777-35', cargo: 'Diretora', acesso: { grupoId: grupos.find((g) => g.nome === 'Diretoria').id, email: 'diretora.rh@aritana.local' } });
  const gRh = await ok('POST', '/grupos', { nome: 'RH teste', permissoes: { rh: ['ver', 'criar', 'editar'] } });
  const uRh = await ok('POST', '/usuarios', { nome: 'Analista RH', email: 'rh.teste@aritana.local', grupoId: gRh.id });
  token = (await ok('POST', '/auth/login', { email: 'rh.teste@aritana.local', senha: uRh.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: uRh.senhaProvisoria, nova: 'AnalistaRh2026x' });
  assert.equal((await chamar('POST', `/rh/funcionarios/${chefe.id}/acesso`, { grupoId: soPonto.id })).status, 403, 'não toma a conta da diretora');
  assert.equal((await chamar('POST', `/rh/funcionarios/${f.id}/acesso`, { grupoId: soPonto.id, email: 'diretora.rh@aritana.local' })).status, 400, 'e-mail de outra pessoa');
  assert.ok((await ok('POST', `/rh/funcionarios/${f.id}/acesso`, { grupoId: soPonto.id })).senhaProvisoria.senha, 'do motoboy ela pode refazer');
  token = gestor;

  // Desligamento: o acesso é cortado e o ponto não pode mais ser batido.
  await ok('POST', `/rh/funcionarios/${f.id}/desligar`, { data: hoje, motivo: 'Pedido de demissão' });
  token = '';
  assert.equal((await chamar('POST', '/auth/login', { email: '52998224725', senha: 'MotoboySenha2026' })).status, 401);
  token = gestor;
});

test('limite olha a maleta inteira depois de acerto parcial; indicadores batem entre si', async () => {
  const dia = (n) => new Date(Date.now() - 3 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
  const regras = await ok('GET', '/configuracoes/regras-consignado');
  await ok('PUT', '/configuracoes/regras-consignado', { ...regras, multaAtrasoPb: 0, jurosMesPb: 0, diasParaBloquear: 0 });
  const p = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Parcial Indicadores', telefone1: '27999991234', cidade: 'Serra', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 100000 });
  await ok('PATCH', `/pessoas/${p.id}`, { status: 'ativo' });
  const [a, b] = (await ok('GET', '/produtos')).itens.slice(20, 22).sort((x, y) => y.preco - x.preco);
  const m = await ok('POST', '/maletas', { representanteId: p.id, origemId: ctx.deposito.id, dataRetirada: dia(10), itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: b.codigoBarras, quantidade: 2 }], liberarExcecao: true });
  const base = { forma: 'avista', modalidade: 'presencial', parcelas: 1, formaPagamento: 'pix', pagoAgora: true };
  // 1º acerto (parcial): vendeu as duas peças mais caras. 2º acerto fecha devolvendo o resto.
  await ok('POST', `/maletas/${m.id}/prebaixa`, { itens: [{ produtoId: a.id, vendida: 2, devolvida: 0 }] });
  const r1 = await ok('POST', `/maletas/${m.id}/acerto`, { ...base, parcial: true, itens: [{ produtoId: a.id, vendida: 2, devolvida: 0, perdida: 0 }] });
  assert.equal(r1.fechou, false);
  const depoisParcial = await ok('GET', `/maletas/${m.id}`);
  assert.ok(depoisParcial.itens.every((i) => i.prebaixaVendida == null), 'acerto parcial zera a pré-baixa (já foi acertada)');
  assert.equal(r1.limiteNovo, 100000, 'parcial não mexe no limite');
  const r2 = await ok('POST', `/maletas/${m.id}/acerto`, { ...base, parcial: false, itens: [{ produtoId: b.id, vendida: 0, devolvida: 2, perdida: 0 }] });
  assert.equal(r2.fechou, true);
  assert.equal(r2.resultado.percentualVendidoPb, 0, 'o último pedaço, sozinho, não vendeu nada');
  assert.ok(r2.limiteNovo > 100000, 'mas a maleta inteira bateu a meta: o limite sobe');

  // Indicadores: mesmas fontes, mesmos números.
  const q = `de=${dia(700)}&ate=${dia(0)}`;
  const g = await ok('GET', `/indicadores/geral?${q}`);
  const des = await ok('GET', `/relatorios/desempenho?${q}`);
  assert.equal(g.atual.rede, des.linhas.reduce((s, l) => s + l.vendido, 0), 'rede = soma do desempenho');
  assert.equal(g.atual.lucroBruto, g.atual.faturamento - g.atual.comissaoRede - g.atual.cmv);
  assert.ok(g.atual.devolucoes > 0, 'devolução da loja aparece e já está descontada');
  assert.ok(g.atual.cmv > 0 && g.atual.margemPb > 0 && g.atual.margemPb < 10000);
  assert.equal(g.serie.length, 12);
  assert.ok(Array.isArray(g.alertas));
  const pr = await ok('GET', `/indicadores/produtos?${q}`);
  assert.ok(Math.abs(pr.resumo.faturamento - g.atual.faturamento) < 100, `produtos ${pr.resumo.faturamento} x geral ${g.atual.faturamento}`);
  assert.equal(pr.resumo.cmv, g.atual.cmv);
  assert.equal(typeof pr.maisVendidos[0].codigo_barras, 'string', 'código de barras continua texto');
  const rd = await ok('GET', `/indicadores/rede?${q}`);
  const eu = rd.linhas.find((l) => l.id === p.id);
  assert.equal(eu.acertos, 2);
  assert.equal(eu.vendido, a.preco * 2);
  assert.equal(eu.sell_through_pb, 5000, '2 de 4 peças');
  assert.equal(rd.resumo.vendido, g.atual.rede);
  const fin = await ok('GET', '/indicadores/financeiro');
  assert.equal(fin.meses.length, 6);
  assert.equal(fin.fluxo.length, 8);
  const crm = await ok('GET', `/indicadores/crm?${q}`);
  assert.ok(crm.funis.length >= 3);
  assert.equal((await chamar('GET', '/indicadores/geral?de=2026-02-30&ate=x')).status, 400);
  // Cartão não é inadimplência: a venda no crédito (títulos da maquininha) não entra em "vencido".
  const ini = await ok('GET', '/painel/inicio');
  assert.equal(typeof ini.financeiro.vencido, 'number');
});

test('conciliação de cartão: marca vários, informa o depósito, baixa tudo e lança a taxa como despesa', async () => {
  const loja = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'loja');
  const p = (await ok('GET', '/produtos')).itens.find((x) => x.preco >= 1000);
  await ok('POST', '/estoque/entradas', { destinoId: loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 3 }] });
  for (const forma of ['debito', 'credito', 'credito']) await ok('POST', '/vendas', { localId: loja.id, tipo: 'avulsa', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma, valor: p.preco, maquininha: 'Stone', parcelas: forma === 'credito' ? 2 : 1 }] });
  const c = await ok('GET', '/financeiro/cartao');
  const deb = c.grupos.find((g) => g.forma === 'debito' && g.maquininha === 'Stone');
  assert.ok(deb && deb.total >= p.preco, 'débito agrupado pela maquininha');
  const cred = c.grupos.filter((g) => g.forma === 'credito' && g.maquininha === 'Stone');
  assert.ok(cred.length >= 2, 'parcelas do crédito em dias diferentes');
  const ids = [...deb.ids, ...cred[0].ids];
  const bruto = c.itens.filter((i) => ids.includes(i.id)).reduce((a, i) => a + i.valor, 0);
  const conta = (await ok('GET', '/financeiro/contas')).find((x) => x.empresa === deb.empresa);
  const outra = (await ok('GET', '/financeiro/contas')).find((x) => x.empresa !== deb.empresa);
  if (outra) assert.equal((await chamar('POST', '/financeiro/cartao/conciliar', { ids, valorRecebido: bruto, recebidoEm: c.hoje, contaId: outra.id })).status, 400, 'conta de outra empresa');
  assert.equal((await chamar('POST', '/financeiro/cartao/conciliar', { ids, valorRecebido: bruto + 1, recebidoEm: c.hoje, contaId: conta.id })).status, 400, 'caiu mais que o marcado');
  const alta = await chamar('POST', '/financeiro/cartao/conciliar', { ids, valorRecebido: Math.round(bruto * 0.5), recebidoEm: c.hoje, contaId: conta.id });
  assert.equal(alta.status, 400);
  assert.match(alta.dados.mensagem, /confirme a diferença/);
  const taxa = Math.round(bruto * 0.025);
  const r = await ok('POST', '/financeiro/cartao/conciliar', { ids, valorRecebido: bruto - taxa, recebidoEm: c.hoje, contaId: conta.id });
  assert.equal(r.quantidade, ids.length);
  assert.equal(r.taxa, taxa);
  const contaDepois = (await ok('GET', '/financeiro/contas')).find((x) => x.id === conta.id);
  assert.equal(contaDepois.saldo - conta.saldo, bruto - taxa, 'saldo da conta bate com o extrato');
  const despesas = await ok('GET', '/financeiro/titulos?tipo=pagar&aba=pagos&busca=Taxa da maquininha');
  assert.ok(despesas.itens.some((t) => t.valor === taxa && t.categoria === 'Taxas de cartão'));
  const depois = await ok('GET', '/financeiro/cartao');
  assert.ok(ids.every((id) => !depois.itens.some((i) => i.id === id)), 'saem da lista de cartão');
  assert.equal((await chamar('POST', '/financeiro/cartao/conciliar', { ids, valorRecebido: bruto, recebidoEm: c.hoje, contaId: conta.id })).status, 400, 'não concilia duas vezes');
});

test('agenda: marca, avisa conflito, gera Meet pelo Google, lembra no WhatsApp e a representante confirma no portal', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  const admin = token;
  try {
    const rep = (await ok('GET', '/pessoas?tipo=representante')).itens.find((p) => p.telefone1 && p.status === 'ativo');
    const daqui = (min) => new Date(Date.now() + min * 60_000).toISOString();
    const textos = async () => (await recebidos()).map((r) => JSON.stringify(r.corpo ?? ''));

    // Sem Google: marca, mas avisa que falta o link.
    let t = await ok('GET', '/agenda/tipos');
    assert.equal(t.google.conectado, false);
    assert.match(t.google.retorno, /\/api\/agenda\/google\/retorno$/);
    const a = await ok('POST', '/agenda', { tipo: 'acerto_video', inicio: daqui(48 * 60), duracaoMin: 45, online: true, pessoaId: rep.id, avisar: true });
    assert.match(a.titulo, /Acerto por vídeo/);
    assert.ok(a.avisos.some((x) => /conecte a conta Google/.test(x)));
    assert.equal(a.link, null);
    assert.ok((await textos()).some((x) => x.includes('Marcamos') && x.includes('Acerto por v')), 'aviso de marcado foi pelo WhatsApp');
    // Mensagem editada em Configurações: as variáveis são trocadas e a linha vazia some.
    const padraoMsg = await ok('GET', '/configuracoes/padrao/mensagens_agenda');
    assert.match(padraoMsg.marcado, /\{\{titulo\}\}/);
    assert.equal((await chamar('PUT', '/configuracoes/chave/mensagens_agenda', { ...padraoMsg, marcado: '' })).status, 400, 'mensagem vazia não salva');
    await ok('PUT', '/configuracoes/chave/mensagens_agenda', { ...padraoMsg, marcado: 'Olá {{primeiro_nome}}, combinado: {{titulo}} em {{dia}} às {{hora}}.\n{{local}}\nAté lá!' });
    await ok('POST', '/agenda', { tipo: 'outro', inicio: daqui(20 * 24 * 60 + 17), duracaoMin: 30, online: false, convidadoNome: 'Graça Mensagem Nova', convidadoTelefone: '27966640001', avisar: true });
    const nova = (await recebidos()).filter((r) => (r.corpo?.text ?? r.corpo?.text?.body ?? '').includes?.('Graça') || JSON.stringify(r.corpo ?? '').includes('Olá Graça')).pop();
    assert.ok(nova, 'saiu a mensagem editada');
    const textoNovo = JSON.stringify(nova.corpo);
    assert.ok(textoNovo.includes('Olá Graça, combinado:') && textoNovo.includes('Até lá!') && !textoNovo.includes('{{'), textoNovo);
    assert.ok(!textoNovo.includes('\\n\\n'), 'a linha do {{local}} vazia sumiu');
    await ok('PUT', '/configuracoes/chave/mensagens_agenda', padraoMsg);
    // Mesmo responsável, mesmo horário: avisa; com "marcar mesmo assim", marca.
    const bate = await chamar('POST', '/agenda', { tipo: 'reuniao', titulo: 'Reunião de equipe', inicio: daqui(48 * 60 + 15), duracaoMin: 30, online: false, local: 'Matriz', avisar: false });
    assert.equal(bate.status, 409);
    assert.match(bate.dados.mensagem, /Bate com/);
    await ok('POST', '/agenda', { tipo: 'reuniao', titulo: 'Reunião de equipe', inicio: daqui(48 * 60 + 15), duracaoMin: 30, online: false, local: 'Matriz', avisar: false, forcar: true });
    assert.equal((await chamar('POST', '/agenda', { tipo: 'outro', inicio: daqui(60), duracaoMin: 30, online: true, link: 'javascript:alert(1)', avisar: false })).status, 400, 'link só https');

    // Conecta o Google pelo OAuth (o navegador volta do Google com code e state).
    await ok('PUT', '/integracoes/google', { valores: { GOOGLE_CLIENT_ID: 'cliente.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'segredo-google-teste-123' } });
    assert.match((await ok('POST', '/integracoes/google/testar')).mensagem, /Conectar conta Google/, 'testar antes de conectar explica o próximo passo');
    const { url } = await ok('GET', '/agenda/google/conectar');
    const u = new URL(url);
    assert.equal(u.searchParams.get('client_id'), 'cliente.apps.googleusercontent.com');
    assert.match(u.searchParams.get('scope'), /calendar\.events/);
    assert.equal(u.searchParams.get('access_type'), 'offline');
    const ruim = await fetch(`${API}/agenda/google/retorno?code=codigo-bom&state=inventado`, { redirect: 'manual' });
    assert.match(ruim.headers.get('location'), /google=erro$/, 'state que o sistema não gerou é recusado');
    const volta = await fetch(`${API}/agenda/google/retorno?code=codigo-bom&state=${u.searchParams.get('state')}`, { redirect: 'manual' });
    assert.equal(volta.status, 302);
    assert.match(volta.headers.get('location'), /\/agenda\?google=ok$/);
    assert.equal((await fetch(`${API}/agenda/google/retorno?code=codigo-bom&state=${u.searchParams.get('state')}`, { redirect: 'manual' })).headers.get('location').endsWith('google=erro'), true, 'o mesmo state não serve duas vezes');
    t = await ok('GET', '/agenda/tipos');
    assert.equal(t.google.conectado, true);
    assert.equal(t.google.conta, 'agenda@aritana.com.br');
    assert.match((await ok('POST', '/integracoes/google/testar')).mensagem, /Conectado ao Google Agenda como agenda@aritana\.com\.br/);
    assert.ok(!JSON.stringify(await ok('GET', '/integracoes/status')).includes('refresh-google-1'), 'o token do Google nunca volta para a tela');

    // Online com Google: evento na agenda com Meet.
    const r = await ok('POST', '/agenda', { tipo: 'reuniao', titulo: 'Treinamento de vendas', inicio: daqui(72 * 60), duracaoMin: 60, online: true, pessoaId: rep.id, avisar: false });
    assert.match(r.link, /^https:\/\/meet\.google\.com\//);
    assert.ok(r.googleEventoId);
    let evs = await (await fetch('http://localhost:3199/google/__eventos')).json();
    const ev = evs.find((e) => e.id === r.googleEventoId);
    assert.equal(ev.summary, 'Treinamento de vendas');
    assert.equal(ev.start.timeZone, 'America/Sao_Paulo');
    // Remarcar atualiza o Google e mantém o mesmo Meet.
    const novoInicio = daqui(73 * 60);
    const r2 = await ok('PATCH', `/agenda/${r.id}`, { inicio: novoInicio });
    assert.equal(r2.link, r.link);
    evs = await (await fetch('http://localhost:3199/google/__eventos')).json();
    assert.equal(new Date(evs.find((e) => e.id === r.googleEventoId).start.dateTime).toISOString(), novoInicio);
    // Trocar o responsável pelo card da agenda.
    {
      const outro = (await ok('GET', '/crm/atendentes')).find((x) => x.id !== r.responsavelId) ?? (await ok('GET', '/crm/atendentes'))[0];
      const r3 = await ok('PATCH', `/agenda/${r.id}`, { responsavelId: outro.id, forcar: true });
      assert.equal(r3.responsavelId, outro.id);
      assert.equal(r3.link, r.link, 'o Meet continua o mesmo');
    }
    // Participantes das reuniões (Configurações): entram como convidados no Google, só nos tipos marcados.
    {
      assert.equal((await chamar('PUT', '/configuracoes/chave/participantes_reunioes', { participantes: [{ nome: 'Emily', email: 'nao-e-email' }], tipos: ['entrevista'], incluirResponsavel: false, enviarConvite: true })).status, 400);
      await ok('PUT', '/configuracoes/chave/participantes_reunioes', { participantes: [{ nome: 'Emily', email: 'Emily.Aritana@Gmail.com' }, { nome: 'Gestora', email: 'gestora@exemplo.com' }], tipos: ['entrevista'], incluirResponsavel: false, enviarConvite: true });
      const ent = await ok('POST', '/agenda', { tipo: 'entrevista', inicio: daqui(80 * 60), duracaoMin: 30, online: true, convidadoNome: 'Candidata Convite', convidadoTelefone: '27991237777', avisar: false, forcar: true });
      // Do card da agenda direto para a conversa: abre (ou cria) a conversa com quem vai participar, e reaproveita depois.
      const cv1 = await ok('POST', `/agenda/${ent.id}/conversa`, {});
      assert.ok(cv1.conversaId);
      const cv2 = await ok('POST', `/agenda/${ent.id}/conversa`, {});
      assert.equal(cv2.conversaId, cv1.conversaId, 'mesma conversa');
      let gv = (await (await fetch('http://localhost:3199/google/__eventos')).json()).find((e) => e.id === ent.googleEventoId);
      assert.deepEqual(gv.attendees.map((a) => a.email).sort(), ['emily.aritana@gmail.com', 'gestora@exemplo.com']);
      assert.equal(gv.sendUpdates, 'all', 'manda o convite do Google');
      const reu = await ok('POST', '/agenda', { tipo: 'reuniao', titulo: 'Sem convidados', inicio: daqui(82 * 60), duracaoMin: 30, online: true, pessoaId: rep.id, avisar: false, forcar: true });
      const gr = (await (await fetch('http://localhost:3199/google/__eventos')).json()).find((e) => e.id === reu.googleEventoId);
      assert.deepEqual(gr.attendees ?? [], [], 'tipo não marcado: ninguém convidado');
      // Saiu alguém: tira da lista e reaplica nas reuniões já marcadas.
      await ok('PUT', '/configuracoes/chave/participantes_reunioes', { participantes: [{ nome: 'Emily', email: 'emily.aritana@gmail.com' }], tipos: ['entrevista'], incluirResponsavel: false, enviarConvite: true });
      const ra = await ok('POST', '/agenda/google/reaplicar-convidados', {});
      assert.ok(ra.atualizados >= 1 && ra.erros === 0, JSON.stringify(ra));
      gv = (await (await fetch('http://localhost:3199/google/__eventos')).json()).find((e) => e.id === ent.googleEventoId);
      assert.deepEqual(gv.attendees.map((a) => a.email), ['emily.aritana@gmail.com']);
      await ok('POST', `/agenda/${ent.id}/situacao`, { status: 'cancelado' });
      await ok('POST', `/agenda/${reu.id}/situacao`, { status: 'cancelado' });
      await ok('PUT', '/configuracoes/chave/participantes_reunioes', { participantes: [], tipos: ['entrevista'], incluirResponsavel: false, enviarConvite: true });
    }
    // O que já passou não pode ser marcado como feito antes da hora; cancelar apaga do Google.
    assert.equal((await chamar('POST', `/agenda/${r.id}/situacao`, { status: 'realizado' })).status, 400);
    await ok('POST', `/agenda/${r.id}/situacao`, { status: 'cancelado', motivo: 'Mudou a data do treinamento' });
    evs = await (await fetch('http://localhost:3199/google/__eventos')).json();
    assert.ok(!evs.some((e) => e.id === r.googleEventoId), 'evento apagado do Google');
    assert.ok(!(await ok('GET', `/agenda?de=${daqui(0)}&ate=${daqui(5 * 24 * 60)}`)).some((c) => c.id === r.id), 'cancelado sai da agenda');

    // Lembretes: véspera (para o que foi marcado com antecedência) e uma hora antes; cada um sai uma vez.
    const v = await ok('POST', '/agenda', { tipo: 'retirada', inicio: daqui(20 * 60), duracaoMin: 30, online: false, local: 'Matriz, Vila Velha', pessoaId: rep.id, avisar: true, forcar: true });
    const h = await ok('POST', '/agenda', { tipo: 'entrevista', inicio: daqui(40), duracaoMin: 30, online: true, convidadoNome: 'Candidata Agenda', convidadoTelefone: '27991239999', avisar: true, forcar: true });
    assert.match(h.link, /meet\.google\.com/);
    // Marcado em cima da hora (40 min antes): o aviso de "marcado" já saiu, o de "daqui a pouco" não sai em seguida.
    assert.equal((await ok('POST', '/agenda/lembretes')).enviados, 0);
    assert.ok(!(await textos()).some((x) => x.includes('Daqui a pouco')));
    const h2 = await ok('POST', '/agenda', { tipo: 'entrevista', inicio: daqui(50), duracaoMin: 30, online: true, convidadoNome: 'Candidata Lembrete', convidadoTelefone: '27991238888', avisar: true, forcar: true });
    await banco.query(`update agenda_compromissos set criado_em = now() - interval '3 days', lembrete_dia_em = null where id = any($1)`, [[v.id, h2.id]]);
    // Remarcar um compromisso marcado sem aviso não religa o aviso.
    const semAviso = await ok('POST', '/agenda', { tipo: 'outro', titulo: 'Sem aviso', inicio: daqui(30 * 60), duracaoMin: 30, online: false, local: 'Sala 2', observacao: 'levar mostruário', pessoaId: rep.id, avisar: false, forcar: true });
    const remarcado = await ok('PATCH', `/agenda/${semAviso.id}`, { inicio: daqui(31 * 60), forcar: true });
    assert.equal(remarcado.avisar, false);
    assert.equal(remarcado.local, 'Sala 2', 'remarcar mantém o local');
    assert.equal(remarcado.observacao, 'levar mostruário');
    assert.ok(!(await textos()).some((x) => x.includes('Mudamos o horário') && x.includes('Sem aviso')));
    const l1 = await ok('POST', '/agenda/lembretes');
    assert.ok(l1.enviados >= 2);
    assert.equal((await ok('POST', '/agenda/lembretes')).enviados, 0, 'não repete');
    const tx = await textos();
    assert.ok(tx.some((x) => x.includes('Lembrete') && x.includes('Matriz, Vila Velha')));
    assert.ok(tx.some((x) => x.includes('Daqui a pouco') && x.includes('meet.google.com')));

    // Portal: a representante vê e confirma.
    token = admin;
    const link = await ok('POST', `/portal/gerar-link/${rep.id}`);
    token = (await ok('POST', `/portal/link/${link.token}`)).token;
    const meus = await ok('GET', '/portal/agenda');
    assert.ok(meus.some((c) => c.id === v.id));
    assert.ok(!meus.some((c) => c.id === r.id), 'cancelado não aparece');
    await ok('POST', `/portal/agenda/${v.id}/confirmar`);
    assert.equal((await ok('GET', '/portal/agenda')).find((c) => c.id === v.id).status, 'confirmado');
    assert.equal((await chamar('POST', `/portal/agenda/${h.id}/confirmar`)).status, 404, 'só confirma o que é dela');
    token = admin;

    // Desconectar: volta a marcar sem Google.
    await ok('POST', '/agenda/google/desconectar');
    assert.equal((await ok('GET', '/agenda/tipos')).google.conectado, false);
  } finally {
    token = admin;
    await banco.end();
  }
});

test('números de WhatsApp: excluir apaga o que nunca foi usado e arquiva o que tem conversas', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  try {
    const novo = await ok('POST', '/crm/canais', { nome: 'Número para excluir', tipo: 'evolution' });
    const r1 = await ok('DELETE', `/crm/canais/${novo.id}`);
    assert.equal(r1.apagado, true, 'sem conversas: apaga de vez');
    assert.ok(!(await ok('GET', '/crm/canais')).some((c) => c.id === novo.id));
    const inst = await fetch(`http://localhost:3199/evo/instance/connectionState/aritana-${novo.id}`, { headers: { apikey: 'chave-evo-teste' } });
    assert.equal(inst.status, 404, 'a sessão no servidor de WhatsApp também foi apagada');

    const usado = await ok('POST', '/crm/canais', { nome: 'Número com histórico', tipo: 'evolution' });
    const contato = (await banco.query(`insert into crm_contatos (telefone, nome) values ('5527988887777', 'Cliente Histórico') returning id`)).rows[0];
    const cv = (await banco.query(`insert into crm_conversas (contato_id, canal_id, status) values ($1, $2, 'fila') returning id`, [contato.id, usado.id])).rows[0];
    const r2 = await ok('DELETE', `/crm/canais/${usado.id}`);
    assert.equal(r2.apagado, false);
    assert.equal(r2.conversas, 1);
    assert.ok(!(await ok('GET', '/crm/canais')).some((c) => c.id === usado.id), 'some da tela');
    const linha = (await banco.query('select ativo, excluido_em, config from crm_canais where id = $1', [usado.id])).rows[0];
    assert.equal(linha.ativo, false);
    assert.ok(linha.excluido_em);
    assert.deepEqual(linha.config, {}, 'credenciais apagadas');
    assert.equal((await banco.query('select status from crm_conversas where id = $1', [cv.id])).rows[0].status, 'resolvida', 'conversa continua, encerrada');
    assert.equal((await chamar('PATCH', `/crm/canais/${usado.id}`, { ativo: true })).status, 400, 'não reativa um número excluído');
  } finally {
    await banco.end();
  }
});

test('leads por localização: vai para a consultora mais perto, ela aceita no portal, prazo vencido passa para a próxima', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  try {
    const funis = await ok('GET', '/crm/funis');
    const clientes = funis.find((f) => f.tipo === 'clientes');
    const recrut = funis.find((f) => f.tipo === 'recrutamento');
    await ok('PUT', `/crm/distribuicao/${clientes.id}`, { ativo: true, destino: 'consultoras', raioKm: 40, prazoMinutos: 30, maxTentativas: 2, maxAbertos: 5, avisarWhatsapp: false });
    const cfgs = await ok('GET', '/crm/distribuicao');
    assert.ok(cfgs.funis.some((x) => x.funil.id === clientes.id && x.config.raioKm === 40));
    assert.equal(typeof cfgs.semCidade.total, 'number');
    // Anúncio → formulário de cliente → card no funil Clientes → consultora mais perto.
    const form = await ok('POST', '/formularios', {
      titulo: 'Quero comprar semijoias', acao: 'cliente', funilId: clientes.id,
      campos: [
        { id: 'nome', tipo: 'texto', rotulo: 'Seu nome', obrigatorio: true, papel: 'nome' },
        { id: 'tel', tipo: 'telefone', rotulo: 'WhatsApp', obrigatorio: true, papel: 'telefone' },
        { id: 'cidade', tipo: 'texto', rotulo: 'Cidade', obrigatorio: true, papel: 'cidade' },
        { id: 'peca', tipo: 'escolha', rotulo: 'O que procura', obrigatorio: false, opcoes: ['Brincos', 'Colares'] },
      ],
    });
    const responder = (nome, tel, cidade) => ok('POST', `/publico/formularios/${form.slug}`, { respostas: { nome, tel, cidade, peca: 'Brincos' }, origem: { utm_campaign: 'novembro' } });
    await responder('Cliente Perto Vila Velha', '27991110001', 'Vila Velha');
    // A distribuição roda logo depois de criar o card (em segundo plano): espera ela terminar.
    const acha = async (nome, funil = clientes.id) => {
      for (let i = 0; i < 40; i++) {
        const c = (await ok('GET', `/crm/leads?funilId=${funil}&busca=${encodeURIComponent(nome)}`))[0];
        if (c?.distribuicao) return c;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`card de ${nome} não foi distribuído`);
    };
    let card = await acha('Cliente Perto Vila Velha');
    assert.ok(card, 'formulário de cliente abriu card no funil');
    let det = await ok('GET', `/crm/leads/${card.id}`);
    assert.equal(det.distribuicao, 'aguardando');
    const perto = await ok('GET', `/crm/leads/${card.id}/perto`);
    assert.equal(perto.local.cidade, 'Vila Velha');
    assert.equal(det.consultoraId, perto.lista[0].id, 'a mais perto recebe');
    assert.equal(det.distanciaKm, perto.lista[0].distanciaKm);
    assert.ok(perto.lista.every((x, i, a) => i === 0 || a[i - 1].distanciaKm <= x.distanciaKm), 'lista em ordem de distância');
    assert.equal(det.camposExtras['O que procura'], 'Brincos');
    assert.equal(card.consultora, det.consultora.nome, 'nome da consultora aparece no quadro');

    // Portal: antes de aceitar, só o primeiro nome e sem telefone; depois, tudo.
    const admin = token;
    const entrar = async (pessoaId) => { token = admin; const link = await ok('POST', `/portal/gerar-link/${pessoaId}`); token = (await ok('POST', `/portal/link/${link.token}`)).token; };
    await entrar(det.consultoraId);
    let meus = await ok('GET', '/portal/leads');
    let meu = meus.find((x) => x.id === card.id);
    assert.equal(meu.nome, 'Cliente');
    assert.equal(meu.telefone, null);
    assert.ok(meu.aceitarAte);
    await ok('POST', `/portal/leads/${card.id}/aceitar`);
    meu = (await ok('GET', '/portal/leads')).find((x) => x.id === card.id);
    assert.equal(meu.nome, 'Cliente Perto Vila Velha');
    assert.match(meu.telefone, /991110001$/);
    assert.ok(meu.interesse.some(([k, v]) => k === 'O que procura' && v === 'Brincos'));
    // Campo interno posto pela equipe no card não aparece para a consultora.
    token = admin;
    await ok('PATCH', `/crm/leads/${card.id}`, { camposExtras: { ...det.camposExtras, 'CPF da cliente': '111.444.777-35', 'Observação interna': 'cliente difícil' } });
    await entrar(det.consultoraId);
    const visto = (await ok('GET', '/portal/leads')).find((x) => x.id === card.id).interesse.map(([k]) => k);
    assert.ok(visto.includes('O que procura') && !visto.some((k) => /CPF|Observa/.test(k)), 'dado interno não vai para o portal');
    await ok('POST', `/portal/leads/${card.id}/resultado`, { deuCerto: true });
    token = admin;
    det = await ok('GET', `/crm/leads/${card.id}`);
    const comprou = (await ok('GET', '/crm/funis')).find((f) => f.id === clientes.id).etapas.find((e) => e.chave === 'comprou');
    assert.equal(det.etapaId, comprou.id, 'vendeu: card vai para "Comprou" (segue para o pós-venda)');
    assert.equal(det.distribuicao, 'concluido');

    // Prazo vencido sem aceite → próxima mais perto; esgotadas as tentativas → volta para a equipe.
    await responder('Cliente Prazo Vencido', '27991110002', 'Vitória');
    card = await acha('Cliente Prazo Vencido');
    const primeira = (await ok('GET', `/crm/leads/${card.id}`)).consultoraId;
    await banco.query(`update crm_leads set distribuido_em = now() - interval '31 minutes' where id = $1`, [card.id]);
    assert.ok((await ok('POST', '/crm/distribuicao/verificar-prazos')).movidos >= 1);
    det = await ok('GET', `/crm/leads/${card.id}`);
    assert.notEqual(det.consultoraId, primeira, 'passou para outra');
    assert.equal(det.distribuicao, 'aguardando');
    assert.equal(det.jaOferecido.length, 2);
    await entrar(primeira);
    assert.equal((await chamar('POST', `/portal/leads/${card.id}/aceitar`)).status, 404, 'quem perdeu o prazo não aceita mais');
    await entrar(det.consultoraId);
    await ok('POST', `/portal/leads/${card.id}/recusar`, { motivo: 'Estou viajando' });
    token = admin;
    det = await ok('GET', `/crm/leads/${card.id}`);
    assert.equal(det.distribuicao, 'devolvido', 'duas tentativas: volta para a equipe');
    assert.equal(det.consultoraId, null);
    assert.ok(det.etiquetas.includes('Sem consultora'));
    assert.ok(det.eventos.some((e) => /Estou viajando/.test(e.texto)));
    // A equipe escolhe na mão.
    const escolhida = (await ok('GET', `/crm/leads/${card.id}/perto`)).lista[3];
    await ok('POST', `/crm/leads/${card.id}/distribuir`, { pessoaId: escolhida.id });
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).consultoraId, escolhida.id);
    await ok('POST', `/crm/leads/${card.id}/devolver`);
    assert.equal((await ok('GET', `/crm/leads/${card.id}`)).distribuicao, 'devolvido');

    // Longe de todas (fora do raio): fica com a equipe e o motivo aparece no card.
    await responder('Cliente Manaus Longe', '92991110003', 'Manaus');
    det = await ok('GET', `/crm/leads/${(await acha('Cliente Manaus Longe')).id}`);
    assert.equal(det.distribuicao, 'sem_consultora');
    assert.ok(det.eventos.some((e) => /40 km de Manaus\/AM/.test(e.texto)));

    // Recrutamento: a candidata vai para a líder mais perto; aprovada, essa líder vira a líder dela.
    await ok('PUT', `/crm/distribuicao/${recrut.id}`, { ativo: true, destino: 'lideres', raioKm: 100, prazoMinutos: 60, maxTentativas: 3, maxAbertos: 20, avisarWhatsapp: false });
    await ok('POST', '/crm/candidaturas', { nome: 'Candidata Da Lider Perto', telefone: '27991110004', cidade: 'Vila Velha', uf: 'ES', modeloInteresse: 'consignado', consentimentoLgpd: true });
    const cc = await acha('Candidata Da Lider Perto', recrut.id);
    det = await ok('GET', `/crm/leads/${cc.id}`);
    assert.equal(det.distribuicao, 'aguardando');
    const lider = det.consultoraId;
    assert.ok((await ok('GET', `/pessoas?liderId=${lider}`)).itens.length > 0 || /l[ií]der/i.test(det.consultora.nome), 'foi para uma líder');
    await entrar(lider);
    const minha = (await ok('GET', '/portal/leads')).find((x) => x.id === cc.id);
    assert.equal(minha.tipo, 'candidata');
    await ok('POST', `/portal/leads/${cc.id}/aceitar`);
    await ok('POST', `/portal/leads/${cc.id}/resultado`, { deuCerto: true, motivo: 'Já vende roupas, tem clientela' });
    token = admin;
    det = await ok('GET', `/crm/leads/${cc.id}`);
    assert.ok(det.etiquetas.includes('Líder recomenda'));
    assert.equal(det.status, 'aberto', 'no recrutamento quem aprova é a matriz');
    const nova = await ok('POST', `/crm/candidaturas/${det.candidaturaId}/aprovar`, { modeloTrabalho: 'consignado' });
    const ficha = await ok('GET', `/pessoas/${nova.pessoaId}`);
    assert.equal(ficha.liderId, lider, 'a líder que atendeu vira a líder da nova revendedora');
    await ok('PUT', `/crm/distribuicao/${recrut.id}`, { ativo: false, destino: 'lideres', raioKm: 100, prazoMinutos: 60, maxTentativas: 3, maxAbertos: 20, avisarWhatsapp: false });
    await ok('PUT', `/crm/distribuicao/${clientes.id}`, { ativo: false, destino: 'consultoras', raioKm: 40, prazoMinutos: 30, maxTentativas: 2, maxAbertos: 5, avisarWhatsapp: false });
  } finally {
    await banco.end();
  }
});

test('metas do mês: define, recusa repetida, acompanha venda nova e mostra o ritmo', async () => {
  const comp = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  const loja = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'loja');
  assert.equal((await chamar('PUT', '/metas', { competencia: comp, metas: [{ tipo: 'lojas', valor: 100 }, { tipo: 'lojas', valor: 200 }] })).status, 400, 'meta repetida');
  assert.equal((await chamar('PUT', '/metas', { competencia: comp, metas: [{ tipo: 'local', valor: 100 }] })).status, 400, 'local sem loja');
  assert.equal((await chamar('PUT', '/metas', { competencia: '2026-13', metas: [] })).status, 400);
  const r = await ok('PUT', '/metas', { competencia: comp, metas: [{ tipo: 'faturamento', valor: 10_000_000 }, { tipo: 'local', localId: loja.id, valor: 5_000_000 }, { tipo: 'novas_revendedoras', valor: 3 }] });
  assert.equal(r.linhas.length, 3);
  const antes = r.linhas.find((l) => l.tipo === 'local');
  assert.equal(antes.nome, loja.nome);
  assert.ok(['no_ritmo', 'perto', 'abaixo', 'batida', 'nao_batida'].includes(antes.situacao));
  assert.equal(r.linhas.find((l) => l.tipo === 'novas_revendedoras').dinheiro, false);
  // uma venda nova na loja entra no realizado da loja e do faturamento
  const p = (await ok('GET', '/produtos')).itens.find((x) => x.preco > 0);
  await ok('POST', '/estoque/entradas', { destinoId: loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }] });
  await ok('POST', '/vendas', { localId: loja.id, tipo: 'avulsa', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: p.preco }] });
  const d = await ok('GET', `/metas?competencia=${comp}`);
  const depois = d.linhas.find((l) => l.tipo === 'local');
  assert.equal(depois.realizado - antes.realizado, p.preco);
  assert.equal(d.linhas.find((l) => l.tipo === 'faturamento').realizado - r.linhas.find((l) => l.tipo === 'faturamento').realizado, p.preco);
  assert.equal(depois.falta, Math.max(0, 5_000_000 - depois.realizado));
  // mês sem metas devolve lista vazia; gravar vazio apaga as do mês
  assert.equal((await ok('GET', '/metas?competencia=2020-01')).linhas.length, 0);
  assert.equal((await ok('PUT', '/metas', { competencia: '2020-01', metas: [] })).linhas.length, 0);
});

test('venda pelo link: afiliada vende do estoque da matriz com comissão; consultora vende da maleta e a peça vai para a pré-baixa', async () => {
  const admin = token;
  const mes = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7);
  try {
    await ok('PUT', '/configuracoes/chave/regras_link', { ativo: true, localId: ctx.deposito.id, comissaoPb: 1000, catalogoMatrizSemMaleta: true, aceitaEntrega: true, mensagemFinal: 'Obrigada! Já já falamos com você.' });
    const prod = (await ok('GET', '/produtos')).itens.find((x) => x.preco >= 1000 && x.codigoBarras);
    await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: prod.codigoBarras, quantidade: 5 }] });
    const af = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Afiliada Link Teste', modeloTrabalho: 'afiliado', telefone1: '27991230001', cidade: 'Serra', uf: 'ES' });
    token = '';
    // Afiliada: catálogo com o estoque da matriz.
    let cat = await ok('GET', `/publico/catalogo/${af.slug}`);
    assert.equal(cat.origem, 'matriz');
    assert.equal(cat.pedidos.ativo, true);
    const peca = cat.pecas.find((x) => x.id === prod.id);
    assert.ok(peca.disponivel >= 5);
    const antes = peca.disponivel;
    const pedir = (slug, corpo) => chamar('POST', `/publico/catalogo/${slug}/pedido`, { nome: 'Cliente do Link', telefone: '(27) 99888-1001', cidade: 'Serra', entrega: 'combinar', consentimento: true, ...corpo });
    assert.equal((await pedir(af.slug, { itens: [{ produtoId: prod.id, quantidade: antes + 1 }] })).status, 400, 'mais do que tem');
    assert.equal((await pedir(af.slug, { itens: [{ produtoId: prod.id, quantidade: 1 }], consentimento: false })).status, 400, 'sem autorização de contato');
    assert.equal((await pedir(af.slug, { itens: [{ produtoId: prod.id, quantidade: 1 }], entrega: 'entregar' })).status, 400, 'entrega sem endereço');
    const r = await pedir(af.slug, { itens: [{ produtoId: prod.id, quantidade: 2, preco: 1 }] });
    assert.equal(r.status, 201);
    assert.equal(r.dados.total, prod.preco * 2, 'preço do servidor, nunca o que veio do navegador');
    assert.equal(r.dados.origem, 'matriz');
    assert.equal(r.dados.mensagem, 'Obrigada! Já já falamos com você.');
    cat = await ok('GET', `/publico/catalogo/${af.slug}`);
    assert.equal(cat.pecas.find((x) => x.id === prod.id).disponivel, antes - 2, 'o pedido segura as peças');
    token = admin;
    // Equipe: lista, card no CRM, fatura → venda, estoque e comissão.
    const lista = await ok('GET', '/pedidos-link?status=abertos');
    const ped = lista.find((x) => x.numero === r.dados.numero);
    assert.equal(ped.consultora, 'Afiliada Link Teste');
    assert.ok(ped.leadId, 'card no CRM');
    assert.ok((await ok('GET', `/crm/leads/${ped.leadId}`)).etiquetas.includes('Pedido pelo link'));
    const comAntes = await ok('GET', `/comissoes?mes=${mes}`);
    const lojaAntes = comAntes.linhas.filter((l) => l.tipo === 'loja').reduce((a, l) => a + l.base, 0);
    // Dois cliques ao mesmo tempo em "Faturar": uma venda só.
    const corpoFat = { pagamentos: [{ forma: 'pix', valor: prod.preco * 2 }] };
    const [f1, f2] = await Promise.all([chamar('POST', `/pedidos-link/${ped.id}/faturar`, corpoFat), chamar('POST', `/pedidos-link/${ped.id}/faturar`, corpoFat)]);
    assert.deepEqual([f1.status, f2.status].sort(), [201, 400], 'um fatura, o outro é recusado');
    const fat = f1.status === 201 ? f1.dados : f2.dados;
    assert.equal(fat.status, 'entregue');
    assert.ok(fat.venda.numero);
    assert.equal((await ok('GET', '/vendas?aba=concluidas')).itens.filter((v) => v.observacao === `Pedido pelo link nº ${ped.numero}` || v.id === fat.venda.id).length, 1);
    const com = await ok('GET', `/comissoes?mes=${mes}`);
    const linha = com.linhas.find((l) => l.tipo === 'link' && l.pessoaId === af.id);
    assert.equal(linha.base, prod.preco * 2);
    assert.equal(linha.valor, Math.round(prod.preco * 2 * 0.1));
    assert.equal(com.linhas.filter((l) => l.tipo === 'loja').reduce((a, l) => a + l.base, 0), lojaAntes, 'venda do link não vira comissão de loja de quem faturou');
    token = '';
    assert.equal((await ok('GET', `/publico/catalogo/${af.slug}`)).pecas.find((x) => x.id === prod.id).disponivel, antes - 2, 'faturado: saiu do estoque');
    // Pedido novo esquecido há mais de 3 dias para de segurar as peças.
    const pg = createRequire(import.meta.url)('pg');
    const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
    await banco.connect();
    const velho = await pedir(af.slug, { itens: [{ produtoId: prod.id, quantidade: 1 }] });
    assert.equal((await ok('GET', `/publico/catalogo/${af.slug}`)).pecas.find((x) => x.id === prod.id).disponivel, antes - 3);
    await banco.query(`update pedidos_link set criado_em = now() - interval '4 days' where numero = $1`, [velho.dados.numero]);
    assert.equal((await ok('GET', `/publico/catalogo/${af.slug}`)).pecas.find((x) => x.id === prod.id).disponivel, antes - 2, 'pedido novo com mais de 3 dias não segura mais');
    await banco.end();
    // Pedido cancelado libera a reserva.
    const r2 = await pedir(af.slug, { itens: [{ produtoId: prod.id, quantidade: 1 }] });
    token = admin;
    const p2 = (await ok('GET', '/pedidos-link?status=abertos')).find((x) => x.numero === r2.dados.numero);
    await ok('POST', `/pedidos-link/${p2.id}/cancelar`, { motivo: 'Cliente desistiu' });
    token = '';
    assert.equal((await ok('GET', `/publico/catalogo/${af.slug}`)).pecas.find((x) => x.id === prod.id).disponivel, antes - 2);

    // Consultora com maleta: o pedido sai da maleta; entregue, vai para a pré-baixa.
    token = admin;
    const cons = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Consultora Link Maleta', modeloTrabalho: 'consignado', telefone1: '27991230002', cidade: 'Vitória', uf: 'ES', limiteCredito: 500000 });
    const m = await ok('POST', '/maletas', { representanteId: cons.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: prod.codigoBarras, quantidade: 2 }] });
    token = '';
    cat = await ok('GET', `/publico/catalogo/${cons.slug}`);
    assert.equal(cat.origem, 'maleta');
    assert.equal(cat.pecas.find((x) => x.id === prod.id).disponivel, 2);
    const r3 = await pedir(cons.slug, { itens: [{ produtoId: prod.id, quantidade: 1 }], entrega: 'entregar', endereco: 'Rua das Flores, 10' });
    assert.equal(r3.dados.origem, 'maleta');
    token = admin;
    const link = await ok('POST', `/portal/gerar-link/${cons.id}`);
    token = (await ok('POST', `/portal/link/${link.token}`)).token;
    const meus = await ok('GET', '/portal/pedidos-link');
    const meu = meus.find((x) => x.numero === r3.dados.numero);
    assert.equal(meu.endereco, 'Rua das Flores, 10');
    await ok('POST', `/portal/pedidos-link/${meu.id}/confirmar`);
    await ok('POST', `/portal/pedidos-link/${meu.id}/entregue`);
    const mal = await ok('GET', `/portal/maletas/${m.id}`);
    assert.equal(mal.itens.find((i) => i.produtoId === prod.id).prebaixaVendida, 1, 'peça entregue entra como vendida na pré-baixa');
    assert.equal((await chamar('POST', `/portal/pedidos-link/${meu.id}/entregue`)).status, 400, 'não entrega duas vezes');
    // A afiliada não mexe em pedido da matriz pelo portal.
    token = admin;
    const linkAf = await ok('POST', `/portal/gerar-link/${af.id}`);
    token = (await ok('POST', `/portal/link/${linkAf.token}`)).token;
    const doAf = (await ok('GET', '/portal/pedidos-link')).find((x) => x.numero === r.dados.numero);
    assert.equal(doAf.status, 'entregue');
    assert.equal((await chamar('POST', `/portal/pedidos-link/${doAf.id}/cancelar`)).status, 400);
    token = '';
    assert.equal((await ok('GET', `/publico/catalogo/${cons.slug}`)).pecas.find((x) => x.id === prod.id).disponivel, 1, 'a vendida sai do catálogo');
    // Catálogo online: com maleta também mostra as liberadas da matriz; no modo manual, só as escolhidas.
    const outra = (await ok('GET', `/publico/catalogo/${af.slug}`)).pecas.find((x) => x.id !== prod.id);
    token = admin;
    const linkC = await ok('POST', `/portal/gerar-link/${cons.id}`);
    const tokC = (await ok('POST', `/portal/link/${linkC.token}`)).token;
    token = tokC;
    const pv = await ok('GET', '/portal/catalogo');
    assert.ok(pv.porCategoria.length > 0 && pv.total >= pv.itens.length && pv.itens.length <= 60);
    assert.equal(pv.meuCatalogo.manual, false);
    if (outra) {
      token = '';
      let c = await ok('GET', `/publico/catalogo/${cons.slug}`);
      assert.equal(c.pecas.find((x) => x.id === outra.id)?.origem, 'matriz', 'com maleta, também mostra as liberadas da matriz');
      assert.equal(c.pecas.find((x) => x.id === prod.id).origem, 'maleta', 'a da maleta aparece como pronta entrega');
      token = tokC;
      await ok('POST', '/portal/meu-catalogo/modo', { manual: true });
      token = '';
      c = await ok('GET', `/publico/catalogo/${cons.slug}`);
      assert.ok(!c.pecas.some((x) => x.origem === 'matriz'), 'manual sem escolha: só a maleta');
      token = tokC;
      assert.equal((await ok('POST', '/portal/meu-catalogo/pecas', { incluir: true, produtoIds: [outra.id] })).escolhidas, 1);
      assert.equal((await ok('GET', '/portal/catalogo?escolhidas=1')).total, 1);
      token = '';
      c = await ok('GET', `/publico/catalogo/${cons.slug}`);
      assert.deepEqual(c.pecas.filter((x) => x.origem === 'matriz').map((x) => x.id), [outra.id]);
      token = tokC;
      assert.equal((await ok('POST', '/portal/meu-catalogo/pecas', { incluir: false, todas: true })).escolhidas, 0);
      await ok('POST', '/portal/meu-catalogo/modo', { manual: false });
    }
  } finally {
    token = admin;
  }
});

test('app da representante: registra o celular e recebe notificações pelo Firebase (Android) e pela Apple (iPhone)', async () => {
  const admin = token;
  const { readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const chaves = JSON.parse(readFileSync(`${tmpdir()}/aritana-push-teste.json`, 'utf8'));
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  try {
    // Como alguém cola na tela: o JSON numa linha e a chave .p8 sem as quebras de linha.
    await ok('PUT', '/integracoes/push', { valores: { FIREBASE_CONTA_SERVICO: JSON.stringify(chaves.firebase), APNS_CHAVE_P8: chaves.apns.replace(/\n/g, ' '), APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'TEAM123456' } });
    const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Representante App Celular', telefone1: '27991239876', cidade: 'Vitória', uf: 'ES' });
    const link = await ok('POST', `/portal/gerar-link/${rep.id}`);
    token = (await ok('POST', `/portal/link/${link.token}`)).token;
    const and = 'fcm_token_android_' + 'a'.repeat(40);
    const ios = 'a1b2c3d4'.repeat(8);
    assert.equal((await chamar('POST', '/portal/dispositivos', { token: 'curto', plataforma: 'android' })).status, 400);
    assert.equal((await chamar('POST', '/portal/dispositivos', { token: 'x'.repeat(30) + '<script>', plataforma: 'android' })).status, 400);
    await ok('POST', '/portal/dispositivos', { token: and, plataforma: 'android' });
    await ok('POST', '/portal/dispositivos', { token: ios, plataforma: 'ios' });
    await ok('POST', '/portal/dispositivos', { token: 'morto_android_' + 'b'.repeat(30), plataforma: 'android' });
    await ok('POST', '/portal/dispositivos', { token: 'morto' + 'c'.repeat(59), plataforma: 'ios' });
    await ok('POST', '/portal/dispositivos', { token: and, plataforma: 'android' }); // repetir não duplica
    assert.equal((await banco.query('select count(*)::int as n from portal_dispositivos where pessoa_id = $1', [rep.id])).rows[0].n, 4);
    token = admin;
    // Marcado com "não avisar": também não notifica no app.
    await ok('POST', '/agenda', { tipo: 'acerto_video', inicio: new Date(Date.now() + 5 * 86400e3).toISOString(), duracaoMin: 30, online: true, link: 'https://meet.google.com/aaa-bbbb-ccc', pessoaId: rep.id, avisar: false, forcar: true });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await (await fetch('http://localhost:3199/__pushes')).json()).filter((p) => p.token === and || p.token === ios).length, 0, 'sem aviso, sem notificação');
    // Compromisso marcado para ela: chega nos dois celulares.
    await ok('POST', '/agenda', { tipo: 'acerto_video', inicio: new Date(Date.now() + 3 * 86400e3).toISOString(), duracaoMin: 30, online: true, link: 'https://meet.google.com/aaa-bbbb-ccc', pessoaId: rep.id, avisar: true, forcar: true });
    let recebidas = [];
    for (let i = 0; i < 40 && recebidas.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 100));
      recebidas = (await (await fetch('http://localhost:3199/__pushes')).json()).filter((p) => p.token === and || p.token === ios);
    }
    const viaAndroid = recebidas.find((p) => p.via === 'fcm');
    const viaIphone = recebidas.find((p) => p.via === 'apns');
    assert.equal(viaAndroid?.titulo, 'Compromisso marcado', 'Android pelo Firebase (assinatura RS256 conferida pelo simulador)');
    assert.equal(viaAndroid.projeto, 'aritana-teste');
    assert.equal(viaIphone?.titulo, 'Compromisso marcado', 'iPhone pela Apple (JWT ES256 conferido pelo simulador)');
    assert.equal(viaIphone.topic, 'br.com.aritanaonline.representante');
    assert.equal(viaIphone.link, '/portal');
    // Celulares com o app desinstalado saem da lista sozinhos.
    for (let i = 0; i < 30; i++) {
      if ((await banco.query('select count(*)::int as n from portal_dispositivos where pessoa_id = $1', [rep.id])).rows[0].n === 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal((await banco.query('select count(*)::int as n from portal_dispositivos where pessoa_id = $1', [rep.id])).rows[0].n, 2);
    // Outra representante não consegue desligar o celular dela.
    const outra = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Outra Representante App', telefone1: '27991230001', cidade: 'Vitória', uf: 'ES' });
    const linkOutra = await ok('POST', `/portal/gerar-link/${outra.id}`);
    token = (await ok('POST', `/portal/link/${linkOutra.token}`)).token;
    await ok('POST', '/portal/dispositivos/sair', { token: ios });
    assert.equal((await banco.query('select count(*)::int as n from portal_dispositivos where pessoa_id = $1', [rep.id])).rows[0].n, 2, 'o celular continua com a dona');
    token = admin;
    // Saiu do app: aquele celular para de receber.
    const link2 = await ok('POST', `/portal/gerar-link/${rep.id}`);
    token = (await ok('POST', `/portal/link/${link2.token}`)).token;
    await ok('POST', '/portal/dispositivos/sair', { token: ios });
    assert.equal((await banco.query('select count(*)::int as n from portal_dispositivos where pessoa_id = $1', [rep.id])).rows[0].n, 1);
    token = admin;
    assert.ok(!JSON.stringify(await ok('GET', '/integracoes/status')).includes('PRIVATE KEY'), 'chaves nunca voltam para a tela');
  } finally {
    token = admin;
    await banco.end();
  }
});

test('preenchimento automático: CEP traz o endereço e CNPJ traz os dados da empresa, com segunda fonte', async () => {
  const c = await ok('GET', '/consultas/cep/29101-010');
  assert.deepEqual(c, { cep: '29101010', logradouro: 'Avenida Champagnat', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES', ibge: '3205200' });
  // Primeira fonte fora do ar: a segunda responde.
  assert.equal((await ok('GET', '/consultas/cep/29000001')).cidade, 'Vitória');
  assert.equal((await chamar('GET', '/consultas/cep/00000000')).status, 404);
  assert.equal((await chamar('GET', '/consultas/cep/123')).status, 400);
  const e = await ok('GET', '/consultas/cnpj/11.222.333000181');
  assert.equal(e.razaoSocial, 'Fornecedora de Semijoias do Brasil Ltda', 'tira o TUDO MAIÚSCULO da Receita');
  assert.equal(e.logradouro, 'Rua das Flores');
  assert.equal(e.cidade, 'Limeira');
  assert.equal(e.telefone, '1933334444');
  assert.equal(e.email, 'contato@brilho.exemplo');
  const e2 = await ok('GET', '/consultas/cnpj/11444777000161');
  assert.equal(e2.inscricaoEstadual, '082123456', 'segunda fonte traz a inscrição estadual');
  assert.equal(e2.situacao, 'Baixada');
  assert.equal((await chamar('GET', '/consultas/cnpj/11222333000199')).status, 400, 'dígito verificador errado nem consulta');
  assert.equal((await chamar('GET', '/consultas/cnpj/19131243000197')).status, 404);
  // Só para a equipe logada.
  const admin = token;
  token = '';
  assert.equal((await chamar('GET', '/consultas/cep/29101010')).status, 401);
  token = admin;
});

test('cobrança: carteira, terceirizada vê só a dela, contato e promessa, 2ª via troca o boleto, acordo com quebra e abatimento, régua', async () => {
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const cpf = (base) => {
    const d = String(base).padStart(9, '0').split('').map(Number);
    for (const n of [10, 11]) d.push(((d.reduce((s, x, i) => s + x * (n - i), 0) * 10) % 11) % 10);
    return d.join('');
  };
  const emp = (await ok('GET', '/empresas'))[0];
  const cfg0 = await ok('GET', '/cobranca/config');
  assert.equal(cfg0.regua.gerarBoleto, false, 'a trilha não gera boleto sozinha, a menos que alguém ligue');
  assert.equal(cfg0.regua.aprovarAntes, true, 'a fila da trilha espera aprovação');
  assert.deepEqual(cfg0.regua.passos.map((p) => [p.dias, p.acao]), [[1, 'mensagem'], [15, 'mensagem'], [30, 'mensagem'], [60, 'tarefa'], [90, 'tarefa']], 'trilha padrão: lembrete, 2º aviso, acordo, tarefa do Financeiro e decisão da gestão');
  await ok('PUT', '/cobranca/config', { ...cfg0, multaPb: 200, jurosMesPb: 100, diasCarencia: 0, descontoMaxPb: 1000, descontoMaxGestorPb: 5000, parcelasMax: 6, regua: { ...cfg0.regua, ativa: false } });
  assert.equal((await chamar('PUT', '/cobranca/config', { ...cfg0, multaPb: 5000 })).status, 400, 'multa acima de 10% é recusada');
  const endereco = { cep: '29101010', logradouro: 'Avenida Champagnat', numero: '100', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES' };
  const a = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Ana Devedora Cobrança', documento: cpf(123456781), telefone1: '27991110001', email: 'ana.cobranca@exemplo.com', ...endereco });
  const b = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Bruna Atrasada Cobrança', documento: cpf(223456782), telefone1: '27991110002', ...endereco });
  const [ta1] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: a.id, descricao: 'Parcela antiga Ana', valor: 10000, vencimento: dia(-40) });
  const [ta2] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: a.id, descricao: 'Parcela nova Ana', valor: 6000, vencimento: dia(-10) });
  const [tb] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: b.id, descricao: 'Parcela Bruna', valor: 10000, vencimento: dia(-5) });

  // Carteira: valor atualizado com multa e juros simples por dia.
  const cart = await ok('GET', '/cobranca/carteira?busca=Cobrança');
  const la = cart.itens.find((x) => x.pessoaId === a.id);
  assert.equal(la.titulos, 2);
  assert.equal(Number(la.original), 16000);
  assert.equal(Number(la.atualizado), 16000 + 200 + 133 + 120 + 20, 'multa de 2% + juros de 1% ao mês, por dia');
  assert.equal(la.maiorAtraso, 40);
  assert.ok(cart.itens.some((x) => x.pessoaId === b.id));
  assert.equal((await ok('GET', '/cobranca/carteira?busca=Cobrança&faixa=31_60')).itens.length, 1);
  // Título grande e muito antigo: valor × juros × dias passa do limite do inteiro no banco.
  const antiga = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Dívida Antiga Grande', documento: cpf(523456785), ...endereco });
  await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: antiga.id, descricao: 'Muito antiga', valor: 500000, vencimento: dia(-600) });
  assert.equal(Number((await ok('GET', '/cobranca/carteira?busca=Dívida Antiga')).itens[0].atualizado), 500000 + 10000 + 100000);
  const painel = await ok('GET', '/cobranca/painel');
  assert.ok(painel.vencido.devedores >= 2);

  // Terceirizada: cobrador, acesso com senha provisória, carteira só com quem foi passado para ela.
  const terc = await ok('POST', '/cobranca/cobradores', { nome: 'Recupera Cobranças Ltda', tipo: 'terceirizada', comissaoPb: 1000 });
  const acesso = await ok('POST', `/cobranca/cobradores/${terc.id}/acessos`, { nome: 'Carla da Recupera', email: 'carla@recupera.exemplo' });
  assert.ok(acesso.senhaProvisoria.length >= 10);
  await ok('POST', '/cobranca/carteira/atribuir', { pessoaIds: [a.id], cobradorId: terc.id });
  const admin = token;
  token = (await ok('POST', '/auth/login', { email: 'carla@recupera.exemplo', senha: acesso.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: acesso.senhaProvisoria, nova: 'SenhaDaRecupera2026' });
  const eu = await ok('GET', '/cobranca/eu');
  assert.deepEqual([eu.restrito, eu.gestor, eu.cobrador], [true, false, 'Recupera Cobranças Ltda']);
  const minha = await ok('GET', '/cobranca/carteira');
  assert.deepEqual(minha.itens.map((x) => x.pessoaId), [a.id], 'só a carteira dela');
  assert.equal((await ok('GET', '/cobranca/painel')).vencido.devedores, 1, 'o painel dela também só conta a carteira dela');
  assert.equal((await chamar('GET', `/cobranca/devedores/${b.id}`)).status, 403);
  assert.equal((await chamar('GET', '/financeiro/titulos')).status, 403, 'não entra no Financeiro');
  assert.equal((await chamar('GET', '/pessoas')).status, 403, 'nem nos cadastros');
  assert.equal((await chamar('POST', '/cobranca/carteira/atribuir', { pessoaIds: [b.id], cobradorId: terc.id })).status, 403);
  assert.equal((await chamar('POST', '/cobranca/protestos', { tituloIds: [tb.id] })).status, 403);
  const ficha = await ok('GET', `/cobranca/devedores/${a.id}`);
  assert.equal(ficha.titulos.length, 2);
  assert.equal(ficha.regras.descontoMaxPb, 1000, 'limite de desconto de quem não é gestor');
  // Contato com promessa; a promessa nova substitui a anterior.
  assert.equal((await chamar('POST', `/cobranca/devedores/${a.id}/contatos`, { tipo: 'ligacao', texto: 'Prometeu', promessaData: dia(-1) })).status, 400);
  await ok('POST', `/cobranca/devedores/${a.id}/contatos`, { tipo: 'ligacao', texto: 'Disse que paga na sexta', promessaData: dia(3), promessaValor: 16000 });
  await ok('POST', `/cobranca/devedores/${a.id}/contatos`, { tipo: 'whatsapp', texto: 'Pediu mais uns dias', promessaData: dia(7), promessaValor: 16000 });
  const contatos = (await ok('GET', `/cobranca/devedores/${a.id}`)).contatos.filter((c) => c.promessaData);
  assert.deepEqual(contatos.map((c) => c.promessaStatus).sort(), ['aberta', 'substituida']);
  assert.equal(contatos.find((c) => c.promessaStatus === 'aberta').cobrador, 'Recupera Cobranças Ltda');
  // Desconto acima do limite dela é recusado na simulação.
  const sim = await chamar('POST', `/cobranca/devedores/${a.id}/acordos/simular`, { tituloIds: [ta1.id, ta2.id], desconto: 5000, parcelas: 2, primeiroVencimento: dia(30) });
  assert.equal(sim.status, 400);
  assert.match(sim.dados.mensagem ?? sim.dados.message, /limite de 10%/);
  token = admin;

  // 2ª via com encargos: emite boleto novo, apaga o anterior e o título passa a apontar para o novo.
  const v1 = await ok('POST', `/cobranca/titulos/${ta1.id}/segunda-via`, { vencimento: dia(3), tipo: 'BOLETO', comEncargos: true });
  assert.equal(v1.valor, 10000 + 200 + 143, 'encargos calculados até o novo vencimento');
  assert.equal((await recebidos()).filter((r) => r.caminho === '/asaas/payments').pop().corpo.value, v1.valor / 100);
  const v2 = await ok('POST', `/cobranca/titulos/${ta1.id}/segunda-via`, { vencimento: dia(5), tipo: 'BOLETO', comEncargos: false });
  assert.equal(v2.valor, 10000);
  assert.notEqual(v2.id, v1.id);
  assert.ok((await recebidos()).some((r) => r.metodo === 'DELETE' && r.caminho === `/asaas/payments/${v1.id}`), 'o boleto anterior foi apagado no Asaas');
  assert.ok((await recebidos()).some((r) => r.metodo === 'PUT' && r.caminho.startsWith('/asaas/customers/')), 'cadastro do cliente atualizado no Asaas');
  const t1 = (await ok('GET', `/cobranca/devedores/${a.id}`)).titulos.find((t) => t.id === ta1.id);
  assert.deepEqual([t1.cobranca.valor, t1.cobranca.vencimento], [10000, dia(5)]);
  assert.equal((await chamar('POST', `/cobranca/titulos/${ta1.id}/segunda-via`, { vencimento: dia(-2), tipo: 'BOLETO' })).status, 400);

  // Acordo: entrada + 2 parcelas, com desconto (gestor pode até 50%).
  const corpo = { tituloIds: [ta1.id, ta2.id], desconto: 473, entrada: 5000, vencimentoEntrada: dia(0), parcelas: 2, primeiroVencimento: dia(30) };
  const s = await ok('POST', `/cobranca/devedores/${a.id}/acordos/simular`, corpo);
  const quinz = await ok('POST', `/cobranca/devedores/${a.id}/acordos/simular`, { ...corpo, parcelas: 3, intervalo: 'quinzenal' });
  assert.deepEqual(quinz.parcelas.map((p) => p.vencimento), [corpo.primeiroVencimento, ...[15, 30].map((n) => new Date(Date.parse(corpo.primeiroVencimento + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10))], 'parcelas de 15 em 15 dias');
  assert.equal(s.total, 16000, 'atualizado de R$ 164,73 com R$ 4,73 de desconto');
  assert.deepEqual(s.parcelas.map((p) => p.valor), [5500, 5500]);
  assert.equal((await chamar('POST', `/cobranca/devedores/${a.id}/acordos/simular`, { ...corpo, parcelas: 12 })).status, 400, 'passa do máximo de parcelas');
  const ac = await ok('POST', `/cobranca/devedores/${a.id}/acordos`, { ...corpo, cobranca: 'BOLETO' });
  assert.equal(ac.parcelas.length, 3);
  assert.ok(ac.parcelas.every((p) => p.cobrancaExternaId), 'boleto de cada parcela emitido');
  assert.equal(ac.avisos.length, 0);
  const fichaAc = await ok('GET', `/cobranca/devedores/${a.id}`);
  assert.ok(!fichaAc.titulos.some((t) => t.id === ta1.id || t.id === ta2.id), 'os títulos de origem saíram da dívida (renegociados)');
  assert.equal(fichaAc.contatos.filter((c) => c.promessaStatus === 'aberta').length, 0, 'o acordo substitui a promessa');
  assert.equal((await chamar('POST', `/cobranca/devedores/${a.id}/acordos`, { ...corpo, cobranca: 'nenhuma' })).status, 400, 'título renegociado não entra em outro acordo');
  // Contas a receber: renegociado separado do "a receber".
  const reneg = await ok('GET', `/financeiro/titulos?tipo=receber&aba=renegociados&pessoaId=${a.id}`);
  assert.equal(reneg.itens.length, 3, 'as 3 parcelas do acordo na aba Renegociado');
  const aReceber = await ok('GET', `/financeiro/titulos?tipo=receber&aba=abertos&separarRenegociados=1&pessoaId=${a.id}`);
  assert.ok(!aReceber.itens.some((t) => t.origemTipo === 'acordo'), 'fora da aba A receber');
  const orig = await ok('GET', `/financeiro/titulos?tipo=receber&aba=renegociados&originais=1&pessoaId=${a.id}`);
  assert.deepEqual(orig.itens.map((t) => t.id).sort(), [ta1.id, ta2.id].sort(), 'os títulos originais renegociados');
  const resumo = await ok('GET', '/financeiro/receber/resumo');
  assert.ok(resumo.renegociado.transferido >= 16000, 'montante transferido para renegociação');
  assert.ok(resumo.renegociado.acordosAtivos >= 1);
  assert.equal(resumo.renegociado.total, resumo.renegociado.aVencer + resumo.renegociado.vencido + resumo.renegociado.protestado);
  assert.equal(resumo.consolidado.total, resumo.normal.total + resumo.renegociado.total);
  const vencidas = await ok('GET', `/financeiro/titulos?tipo=receber&aba=renegociados&situacao=vencido&pessoaId=${a.id}`);
  assert.ok(vencidas.itens.every((t) => t.status === 'aberto' && t.diasAtraso > 0));
  // Paga a entrada e cancela o acordo: o que foi pago abate o título mais antigo e o resto volta a ser cobrado.
  await ok('POST', `/financeiro/titulos/${ac.parcelas[0].id}/baixar`, { valorPago: 5000 });
  const enc = await ok('POST', `/cobranca/acordos/${ac.acordo.id}/cancelar`, { motivo: 'Cliente desistiu do acordo' });
  assert.equal(enc.abatido, 5000);
  const volta = await ok('GET', `/cobranca/devedores/${a.id}`);
  assert.deepEqual(volta.titulos.map((t) => [t.valor, t.vencimento]).sort(), [[5000, dia(-40)], [6000, dia(-10)]].sort());
  assert.equal(volta.acordos[0].status, 'cancelado');
  assert.equal((await ok('GET', `/cobranca/acordos/${ac.acordo.id}`)).parcelas.filter((p) => p.status === 'cancelado').length, 2);

  // Trilha: prévia junta por pessoa e preenche o texto; a mensagem entra na fila do número, uma vez só por etapa.
  const canal = await ok('POST', '/crm/canais', { nome: 'Cobrança', tipo: 'evolution', config: { servidor: `${SIM}/evofora`, instancia: 'loja-centro', token: 'token-da-instancia-fora' } });
  // Hoje fora dos dias de envio do número: a fila espera (o teste olha o que entrou nela).
  await ok('PATCH', `/crm/canais/${canal.id}`, { envioDias: [(new Date(Date.now() - 3 * 3600_000).getUTCDay() + 1) % 7] });
  const passos = [{ dias: 5, canal: 'whatsapp', texto: 'Oi {primeiro_nome}, a parcela de {valor} venceu há {dias} dias. Hoje fica {valor_atualizado}. {link}' }];
  assert.equal((await chamar('PUT', '/cobranca/config', { ...cfg0, regua: { ativa: true, canalId: null, passos } })).status, 400, 'trilha por WhatsApp sem número');
  assert.equal((await chamar('PUT', '/cobranca/config', { ...cfg0, regua: { ativa: true, canalId: canal.id, passos: [...passos, { dias: 60, acao: 'tarefa', texto: 'Ligar para {nome}' }] } })).status, 400, 'tarefa sem quem recebe');
  // Etapa de 38 dias: a Ana (40 dias) acabou de chegar nela; sem essa etapa, o atraso antigo dela não seria cobrado pela trilha.
  await ok('PUT', '/cobranca/config', { ...cfg0, multaPb: 200, jurosMesPb: 100, diasCarencia: 0, regua: { ativa: true, canalId: canal.id, gerarBoleto: true, passos: [...passos, { dias: 38, canal: 'whatsapp', texto: 'Oi {primeiro_nome}, {dias} dias.' }] } });
  const previa = (await ok('GET', '/cobranca/regua/previa')).previa.find((p) => p.pessoaId === b.id);
  assert.equal(previa.texto.split(' Hoje')[0], 'Oi Bruna, a parcela de R$ 100,00 venceu há 5 dias.');
  assert.match(previa.texto, /R\$ 102,17/);
  await ok('POST', `/cobranca/devedores/${a.id}/pausar`, { pausada: true, motivo: 'Em negociação' });
  const r1 = await ok('POST', '/cobranca/regua/rodar');
  assert.ok(r1.naFila >= 1);
  assert.equal(r1.foraDaTrilha['cobrança pausada'], 1, 'a Ana (pausada) ficou fora');
  const loteR = (await ok('GET', '/envios?status=andamento')).find((l) => l.origem === 'trilha' && l.canalId === canal.id);
  assert.equal(loteR.status, 'pausado', 'a fila da trilha espera aprovação antes de sair');
  assert.match(loteR.aviso, /Aguardando aprovação/);
  const itemB = (await ok('GET', `/envios/${loteR.id}`)).itens.find((i) => i.pessoaId === b.id);
  assert.match(itemB.texto, /^Oi Bruna/);
  assert.match(itemB.texto, /asaas\.com/, 'o boleto foi emitido antes e vai junto');
  const r2 = await ok('POST', '/cobranca/regua/rodar');
  assert.ok(!r2.previa.some((p) => p.pessoaId === b.id), 'não põe a mesma etapa duas vezes');
  // Cancelado o envio, a etapa não volta a sair sozinha numa próxima rodada.
  await ok('POST', `/envios/${loteR.id}/cancelar`);
  assert.ok(!(await ok('GET', '/cobranca/regua/previa')).previa.some((p) => p.pessoaId === b.id), 'etapa cancelada não sai de novo');
  await ok('PUT', '/cobranca/config', { ...cfg0, multaPb: 200, jurosMesPb: 100, diasCarencia: 0, regua: { ...cfg0.regua, ativa: false } });
  ctx.cobranca = { a, b, tb, terc };
});

test('protesto pela CRA: confere, envia a remessa, protocolo, protestado, pagamento à Aritana autoriza o cancelamento; desistência', async () => {
  const { a, b, tb } = ctx.cobranca;
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const emp = (await ok('GET', '/empresas'))[0];
  const cfg = await ok('GET', '/cobranca/config');
  await ok('PUT', '/cobranca/config', { ...cfg, protesto: { diasMinimos: 30, especie: 'dmi' } });
  // Conferência: a Bruna venceu há 5 dias (mínimo 30) → não pode.
  const c1 = await ok('POST', '/cobranca/protestos/conferir', { tituloIds: [tb.id] });
  assert.equal(c1.prontos, 0);
  assert.match(c1.itens[0].problemas.join(' '), /mínimo configurado é 30/);
  assert.equal((await chamar('POST', '/cobranca/protestos', { tituloIds: [tb.id] })).status, 400);
  const semEnd = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Sem Endereço Cobrança', documento: '32345678321' });
  const [tSem] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: semEnd.id, descricao: 'Sem endereço', valor: 5000, vencimento: dia(-60) });
  assert.match((await ok('POST', '/cobranca/protestos/conferir', { tituloIds: [tSem.id] })).itens[0].problemas.join(' '), /endereço/);
  // Dois títulos vencidos há mais de 30 dias: um da Ana e um novo da Bruna.
  const ta = (await ok('GET', `/cobranca/devedores/${a.id}`)).titulos.find((t) => t.dias >= 30);
  const [tb2] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: b.id, descricao: 'Parcela muito antiga Bruna', valor: 20000, vencimento: dia(-90) });
  const c2 = await ok('POST', '/cobranca/protestos/conferir', { tituloIds: [ta.id, tb2.id] });
  assert.equal(c2.prontos, 2);
  const env = await ok('POST', '/cobranca/protestos', { tituloIds: [ta.id, tb2.id] });
  assert.match(env.arquivo, /^B123\d{4}\.\d{3}$/, 'nome do arquivo no padrão da CRA');
  const cra = await (await fetch(`${SIM}/__cra`)).json();
  const rem = cra.chamadas.find((x) => x.metodo === 'Remessa');
  assert.equal(rem.arquivo, env.arquivo);
  assert.match(rem.dados, /<comarca CodMun="3205200">/, 'praça pelo código IBGE do CEP');
  const trA = cra.titulos.find((t) => t.t23 === 'ANA DEVEDORA COBRANCA');
  assert.deepEqual([trA.t12, trA.t17, trA.t24, trA.t28, trA.t30], ['DMI', '50.00', '002', '29101010', 'ES']);
  assert.equal((await chamar('POST', '/cobranca/protestos', { tituloIds: [ta.id] })).status, 400, 'já está em protesto');
  let lista = (await ok('GET', '/cobranca/protestos')).itens;
  const pa = lista.find((p) => p.tituloId === ta.id);
  const pb = lista.find((p) => p.tituloId === tb2.id);
  assert.equal(pa.status, 'enviado');
  // Título em cartório fica fora da régua e não entra em acordo.
  assert.equal((await chamar('POST', `/cobranca/devedores/${b.id}/acordos/simular`, { tituloIds: [tb2.id], parcelas: 1, primeiroVencimento: dia(10) })).status, 400);

  // Confirmação: os dois protocolados.
  for (const p of [pa, pb]) await fetch(`${SIM}/__cra/confirmar`, { method: 'POST', body: JSON.stringify({ numero: p.numero }) });
  const s1 = await ok('POST', '/cobranca/protestos/sincronizar');
  assert.ok(s1.atualizados >= 2);
  lista = (await ok('GET', '/cobranca/protestos')).itens;
  assert.deepEqual([lista.find((p) => p.id === pa.id).status, lista.find((p) => p.id === pa.id).protocolo], ['em_cartorio', '0000012345']);
  // Ana: protestada. Bruna: segue no cartório.
  await fetch(`${SIM}/__cra/retornar`, { method: 'POST', body: JSON.stringify({ numero: pa.numero, ocorrencia: '2' }) });
  await ok('POST', '/cobranca/protestos/sincronizar');
  lista = (await ok('GET', '/cobranca/protestos')).itens;
  assert.equal(lista.find((p) => p.id === pa.id).status, 'protestado');
  assert.equal(lista.find((p) => p.id === pa.id).tituloStatus, 'protestado');
  assert.equal((await ok('GET', '/cobranca/carteira?busca=Ana Devedora')).itens[0].emProtesto, 1);
  // A Ana paga à Aritana (2ª via do título protestado): o sistema autoriza o cancelamento sozinho.
  const via = await ok('POST', `/cobranca/titulos/${ta.id}/segunda-via`, { vencimento: dia(1), tipo: 'PIX', comEncargos: false });
  const salvo = token;
  token = '';
  const pago = await (await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'token-webhook-teste' }, body: JSON.stringify({ id: 'evt_protesto_1', event: 'PAYMENT_RECEIVED', payment: { id: via.id, value: 50, paymentDate: dia(0), externalReference: ta.id } }) })).json();
  assert.equal(pago.resultado, 'baixado');
  token = salvo;
  const s3 = await ok('POST', '/cobranca/protestos/sincronizar');
  assert.equal(s3.pedidos, 1);
  const ac = (await (await fetch(`${SIM}/__cra`)).json()).chamadas.find((x) => x.metodo === 'Autoriza_Cancelamento');
  assert.match(ac.arquivo, /^AC123/);
  assert.match(ac.dados, /<numero_protocolo>0000012345<\/numero_protocolo>/);
  assert.match(ac.dados, /<CodMun>3205200<\/CodMun>/);
  assert.equal((await ok('GET', '/cobranca/protestos')).itens.find((p) => p.id === pa.id).pedido, 'autoriza_cancelamento');
  assert.equal((await ok('POST', '/cobranca/protestos/sincronizar')).pedidos, 0, 'não pede de novo');
  // Bruna: desistência manual enquanto está no cartório; depois o cartório devolve "retirado" e o título volta a aberto.
  assert.equal((await chamar('POST', `/cobranca/protestos/${pb.id}/pedido`, { tipo: 'autoriza_cancelamento', motivo: 'Teste' })).status, 400, 'não foi protestado ainda');
  await ok('POST', `/cobranca/protestos/${pb.id}/pedido`, { tipo: 'desistencia', motivo: 'Negociando direto com a cliente' });
  assert.ok((await (await fetch(`${SIM}/__cra`)).json()).chamadas.some((x) => x.metodo === 'Desistencia' && /^DP123/.test(x.arquivo)));
  await fetch(`${SIM}/__cra/retornar`, { method: 'POST', body: JSON.stringify({ numero: pb.numero, ocorrencia: '3' }) });
  await ok('POST', '/cobranca/protestos/sincronizar');
  const fb = (await ok('GET', '/cobranca/protestos')).itens.find((p) => p.id === pb.id);
  assert.deepEqual([fb.status, fb.tituloStatus], ['retirado', 'aberto']);
  const arqs = await ok('GET', '/cobranca/protestos/arquivos');
  assert.ok(['remessa', 'confirmacao', 'retorno', 'desistencia', 'autoriza_cancelamento'].every((t) => arqs.some((x) => x.tipo === t)));
  const xml = await ok('GET', `/cobranca/protestos/arquivos/${arqs.find((x) => x.tipo === 'remessa').id}`);
  assert.match(xml.conteudo, /^<\?xml/);
  // Remessa recusada pela CRA: o protesto fica "recusado" com o motivo.
  const ruim = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'RECUSAR Cobrança', documento: '42345678410', ...{ cep: '29101010', logradouro: 'Rua A', numero: '1', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES' } });
  const [tr] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: ruim.id, descricao: 'Vai ser recusado', valor: 3000, vencimento: dia(-45) });
  const rec = await chamar('POST', '/cobranca/protestos', { tituloIds: [tr.id] });
  assert.equal(rec.status, 400);
  assert.match(rec.dados.mensagem ?? rec.dados.message, /devedor invalido/);
  assert.equal((await ok('GET', '/cobranca/protestos?status=recusado')).itens.length, 1);
});

test('Wide Cobranças: inadimplente passado do prazo entra na lista, a gestão envia (com endereço), sai da trilha e o pagamento aqui é avisado à Wide', async () => {
  const cpf = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const emp = (await ok('GET', '/empresas'))[0];
  const endereco = { cep: '29101010', logradouro: 'Avenida Champagnat', numero: '200', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES' };
  const p = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Carla Para Wide', documento: cpf(554433221), telefone1: '27991115555', email: 'carla.wide@exemplo.com', ...endereco });
  const [velho] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Parcela muito antiga Carla', valor: 30000, vencimento: dia(-100) });
  const [novo] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Parcela recente Carla', valor: 5000, vencimento: dia(-10) });
  assert.equal((await chamar('PUT', '/cobranca/wide', { diasAtraso: 0 })).status, 400, 'prazo mínimo de 1 dia');
  await ok('PUT', '/cobranca/wide', { diasAtraso: 90, origens: [] });
  const cfg = await ok('GET', '/cobranca/wide');
  assert.deepEqual([cfg.diasAtraso, cfg.configurado], [90, true]);
  assert.equal((await ok('POST', '/cobranca/wide/testar')).empresa, 'Aritana Semijoias');
  // Só o título com mais de 90 dias entra.
  let sug = await ok('GET', '/cobranca/wide/sugestoes');
  const item = sug.itens.find((i) => i.pessoaId === p.id);
  assert.ok(item, 'a Carla está na lista');
  assert.deepEqual(item.titulos.map((t) => t.id), [velho.id]);
  assert.deepEqual(item.problemas, []);
  // Sem CPF não vai.
  const semCpf = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Sem Cpf Wide', telefone1: '27991116666', ...endereco });
  await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: semCpf.id, descricao: 'Sem CPF', valor: 1000, vencimento: dia(-120) });
  sug = await ok('GET', '/cobranca/wide/sugestoes');
  assert.ok(sug.itens.find((i) => i.pessoaId === semCpf.id).problemas.includes('sem CPF/CNPJ válido'));
  assert.equal((await chamar('POST', '/cobranca/wide/enviar', { pessoaIds: [semCpf.id] })).status, 400);
  // Envia a Carla.
  const env = await ok('POST', '/cobranca/wide/enviar', { pessoaIds: [p.id] });
  assert.deepEqual([env.pessoas, env.titulos, env.total], [1, 1, 30000]);
  const sim = await (await fetch(`${SIM}/__wide`)).json();
  const dev = sim.carteiras.at(-1).devedores[0];
  assert.equal(dev.documento, cpf(554433221));
  assert.deepEqual([dev.endereco.cep, dev.endereco.cidade, dev.endereco.uf], ['29101010', 'Vila Velha', 'ES'], 'vai com o endereço (para o protesto)');
  assert.deepEqual(dev.titulos.map((t) => [t.numero, t.valorCentavos, t.vencimento]), [[`ARI-${velho.id}`, 30000, dia(-100)]]);
  assert.ok(!(await ok('GET', '/cobranca/wide/sugestoes')).itens.some((i) => i.pessoaId === p.id), 'enviada sai da lista');
  const ficha = await ok('GET', `/cobranca/devedores/${p.id}`);
  assert.ok(JSON.stringify(ficha).includes('Enviada à Wide Cobranças'), 'fica anotado na ficha');
  // Pagou aqui: a Wide é avisada.
  await ok('POST', `/financeiro/titulos/${velho.id}/baixar`, { pagoEm: dia(0) });
  const b = await ok('POST', '/cobranca/wide/baixas');
  assert.equal(b.avisados, 1);
  assert.deepEqual((await (await fetch(`${SIM}/__wide`)).json()).baixas.at(-1), { numero: `ARI-${velho.id}`, pagoEm: dia(0) });
  const lista = await ok('GET', '/cobranca/wide/enviados');
  assert.equal(lista.find((e) => e.numero === `ARI-${velho.id}`).status, 'baixado');
  assert.equal((await ok('POST', '/cobranca/wide/baixas')).avisados, 0, 'não avisa duas vezes');
  // Financeiro › contas vencidas: marcadas e enviadas à mão (sem esperar o prazo); a sem pessoa fica de fora com o motivo.
  const [semPessoa] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', descricao: 'Pedido sem pessoa Wide', valor: 2000, vencimento: dia(-30) });
  const m = await ok('POST', '/cobranca/wide/enviar-titulos', { tituloIds: [novo.id, semPessoa.id, velho.id] });
  assert.deepEqual([m.pessoas, m.titulos, m.total], [1, 1, 5000]);
  assert.deepEqual(m.fora.map((x) => x.motivo).sort(), ['está pago', 'sem pessoa ligada (use "Ligar pessoa")']);
  const ult = (await (await fetch(`${SIM}/__wide`)).json()).carteiras.at(-1);
  assert.deepEqual(ult.devedores[0].titulos.map((t) => t.numero), [`ARI-${novo.id}`]);
  assert.equal((await ok('POST', '/cobranca/wide/enviar-titulos', { tituloIds: [novo.id] })).fora[0].motivo, 'já enviado à Wide');
});

test('título: baixa com desconto, acréscimo, tarifa, juros e observação (como no Jueri); trocar a forma de pagamento depois de pago', async () => {
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const emp = (await ok('GET', '/empresas'))[0];
  const conta = (await ok('GET', '/financeiro/contas'))[0];
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', descricao: 'Pedido teste baixa Jueri', valor: 17883, vencimento: dia(-3), formaPagamento: 'promissoria' });
  // Edição: forma, observação; contato só se não veio de venda/acerto.
  await ok('PATCH', `/financeiro/titulos/${t.id}`, { formaPagamento: 'boleto', observacao: 'Combinou pagar sexta' });
  let l = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=vencidos&busca=baixa%20Jueri')).itens.find((x) => x.id === t.id);
  assert.deepEqual([l.formaPagamento, l.observacao], ['boleto', 'Combinou pagar sexta']);
  assert.equal((await chamar('PATCH', `/financeiro/titulos/${t.id}`, { pagoEm: dia(0) })).status, 400, 'data de pagamento só em título pago');
  // Baixa: 178,83 − 10,00 desconto + 5,00 acréscimo + 3,00 juros = 176,83; tarifa só registra.
  const b = await ok('POST', `/financeiro/titulos/${t.id}/baixar`, { contaId: conta.id, pagoEm: dia(0), desconto: 1000, acrescimo: 500, jurosMulta: 300, tarifa: 199, formaPagamento: 'pix', observacao: 'Pagou no Pix' });
  assert.deepEqual([b.valorPago, b.valor, b.saldo], [17683, 17883, null], 'sem valor informado, paga o devido e quita');
  l = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos&busca=baixa%20Jueri')).itens.find((x) => x.id === t.id);
  assert.deepEqual([l.desconto, l.acrescimo, l.jurosMulta, l.tarifa, l.formaPagamento, l.observacao], [1000, 500, 300, 199, 'pix', 'Pagou no Pix']);
  // Depois de pago: troca a forma (ex.: era Pix, foi cartão) e a data.
  await ok('PATCH', `/financeiro/titulos/${t.id}`, { formaPagamento: 'credito', pagoEm: dia(-1) });
  l = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos&busca=baixa%20Jueri')).itens.find((x) => x.id === t.id);
  assert.deepEqual([l.formaPagamento, l.pagoEm], ['credito', dia(-1)]);
  assert.equal((await chamar('PATCH', `/financeiro/titulos/${t.id}`, { valor: 100 })).status, 400, 'valor de título pago não muda');
  // Pagamento parcial com desconto: abre saldo só do que faltou do título.
  const [t2] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', descricao: 'Parcial teste baixa Jueri', valor: 10000, vencimento: dia(0) });
  const b2 = await ok('POST', `/financeiro/titulos/${t2.id}/baixar`, { contaId: conta.id, valorPago: 5000, desconto: 1000 });
  assert.deepEqual([b2.valor, b2.saldo.valor], [6000, 4000]);
});

test('conferência com o Asaas: boleto pago lá sem o aviso chegar é baixado pela conferência e pelo "ver situação agora"', async () => {
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const emp = (await ok('GET', '/empresas'))[0];
  const [t1] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: ctx.rep.id, descricao: 'Venda conciliar A', valor: 53422, vencimento: dia(17) });
  const [t2] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: ctx.rep.id, descricao: 'Venda conciliar B', valor: 53423, vencimento: dia(48) });
  const c1 = await ok('POST', `/financeiro/titulos/${t1.id}/cobranca`, { tipo: 'BOLETO' });
  const c2 = await ok('POST', `/financeiro/titulos/${t2.id}/cobranca`, { tipo: 'BOLETO' });
  // Ela pagou o primeiro no Asaas, mas o aviso nunca chegou.
  await fetch(`${SIM}/asaas/payments/${c1.id}`, { method: 'PUT', headers: { 'content-type': 'application/json', access_token: 'chave-teste' }, body: JSON.stringify({ status: 'RECEIVED', paymentDate: dia(-6), value: 534.22 }) });
  const r = await ok('POST', '/financeiro/asaas/conciliar');
  assert.ok(r.conferidos >= 2);
  assert.ok(r.itens.some((i) => i.tituloId === t1.id), 'o pago foi baixado');
  assert.ok(!r.itens.some((i) => i.tituloId === t2.id), 'o que não foi pago continua em aberto');
  const pagos = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos&busca=conciliar')).itens;
  const p1 = pagos.find((x) => x.id === t1.id);
  assert.deepEqual([p1.status, p1.pagoEm, p1.valorPago, p1.formaPagamento], ['pago', dia(-6), 53422, 'boleto']);
  assert.equal((await ok('POST', '/financeiro/asaas/conciliar')).itens.length, 0, 'não baixa duas vezes');
  // "Ver situação agora" também baixa, se já estiver pago lá.
  await fetch(`${SIM}/asaas/payments/${c2.id}`, { method: 'PUT', headers: { 'content-type': 'application/json', access_token: 'chave-teste' }, body: JSON.stringify({ status: 'CONFIRMED', paymentDate: dia(0), value: 534.23 }) });
  const sit = await ok('GET', `/financeiro/titulos/${t2.id}/cobranca`);
  assert.equal(sit.baixado, true);
  assert.ok((await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos&busca=conciliar')).itens.some((x) => x.id === t2.id));
});

test('Assistente: consulta inadimplentes, prepara envio em lote, confirma por voz, resume o negócio e respeita permissões', async () => {
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const estado = await ok('GET', '/assistente/estado');
  assert.equal(estado.ligado, true);
  assert.ok(estado.ferramentas.some((f) => f.nome === 'resumo_negocio'));
  assert.equal(estado.ferramentas.find((f) => f.nome === 'enviar_whatsapp_em_lote').risco, 'confirmar');
  const sim = async () => (await (await fetch('http://localhost:3199/__recebidos')).json()).filter((r) => !r.caminho.startsWith('/__'));
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const emp = (await ok('GET', '/empresas'))[0];
  const p = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Zuleica Assistente', telefone1: '27999990001' });
  await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Parcela do assistente', valor: 10000, vencimento: dia(-12) });
  // Um número por QR code ativo para enviar.
  const canais = await ok('GET', '/crm/canais');
  if (!canais.some((c) => c.tipo === 'qrcode' && c.ativo && !c.excluidoEm)) await ok('POST', '/crm/canais', { nome: 'QR do assistente', tipo: 'qrcode', config: { instancia: 'I1', token: 'T1', clientToken: 'CT1' } });
  // Envio em lote sai pela fila do número: no teste, a qualquer hora e com 1 segundo entre mensagens.
  for (const c of await ok('GET', '/crm/canais')) if (c.ativo) await ok('PATCH', `/crm/canais/${c.id}`, LIBERADO);
  const esperar = async (id, cond) => {
    for (let i = 0; i < 80; i++) {
      const s = await ok('GET', `/assistente/sessoes/${id}`);
      if (cond(s)) return s;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.fail('o assistente não terminou a tempo');
  };
  const s = await ok('POST', '/assistente/sessoes');
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'manda whatsapp pros inadimplentes Zuleica', origem: 'voz' });
  assert.equal((await chamar('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'outra coisa' })).status, 409, 'um pedido por vez');
  let v = await esperar(s.id, (x) => !x.ocupada);
  assert.equal(v.titulo, 'Cobrança dos inadimplentes', 'título pelo assunto, gerado depois da primeira resposta');
  const consulta = v.acoes.find((a) => a.ferramenta === 'consultar_inadimplentes');
  assert.equal(consulta.status, 'concluida');
  assert.equal(consulta.resultado.pessoas[0].nome, 'Zuleica Assistente');
  const lote = v.acoes.find((a) => a.ferramenta === 'enviar_whatsapp_em_lote');
  assert.equal(lote.status, 'aguardando', 'não envia sem confirmação');
  assert.equal(lote.previa.length, 1);
  assert.match(lote.previa[0].texto, /^Oi, Zuleica! Sua parcela de R\$\s?1\d\d,\d\d está 12 dias em atraso\.$/);
  assert.equal(v.mensagens.at(-1).texto, 'Preparei o envio. Confirma?');
  // No cartão, a pessoa escolhe por qual número sai (a prévia é refeita com o número novo).
  const original = lote.entrada.canalId;
  assert.ok(original, 'o número que a Ária escolheu fica gravado na ação');
  const nums = await ok('GET', '/assistente/numeros');
  assert.ok(nums.some((n) => n.id === original));
  const outroNum = nums.find((n) => n.id !== original && n.tipo !== 'oficial');
  if (outroNum) {
    const trocada = await ok('POST', `/assistente/acoes/${lote.id}/numero`, { canalId: outroNum.id });
    assert.ok(trocada.resumo.includes(`"${outroNum.nome}"`), trocada.resumo);
    assert.equal(trocada.entrada.canalId, outroNum.id);
    await ok('POST', `/assistente/acoes/${lote.id}/numero`, { canalId: original });
  }
  const oficialNum = nums.find((n) => n.tipo === 'oficial');
  if (oficialNum) assert.equal((await chamar('POST', `/assistente/acoes/${lote.id}/numero`, { canalId: oficialNum.id })).status, 400, 'oficial sem template não serve para texto livre');
  // Sai pelo número que a Ária escolheu (Z-API ou Evolution).
  const saidas = async () => (await sim()).filter((r) => r.caminho.includes('/send-text') || r.caminho.includes('/sendText/'));
  const antes = (await saidas()).length;
  // "pode mandar" por voz vale como o botão.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode mandar', origem: 'voz' });
  v = await esperar(s.id, (x) => x.acoes.find((a) => a.id === lote.id).status === 'concluida' && /^Terminei/.test(x.mensagens.at(-1).texto));
  const feito = v.acoes.find((a) => a.id === lote.id);
  assert.equal(feito.resultado.enviados, 1);
  assert.deepEqual(feito.progresso, { feitos: 1, total: 1, falhas: 0 });
  const envios = await saidas();
  assert.equal(envios.length, antes + 1);
  assert.match(envios.at(-1).corpo.message ?? envios.at(-1).corpo.text, /Oi, Zuleica!/);
  assert.equal((await chamar('POST', `/assistente/acoes/${lote.id}/confirmar`)).status, 409, 'confirmar de novo não envia duas vezes');
  // Conversa sobre resultados.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'como foi o mês?' });
  v = await esperar(s.id, (x) => !x.ocupada);
  assert.match(v.mensagens.at(-1).texto, /^No período vendemos R\$/);
  // Ferramenta que não existe (ou sem permissão) volta como erro para a IA, sem quebrar.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'use a ferramenta inexistente' });
  v = await esperar(s.id, (x) => !x.ocupada);
  assert.match(v.mensagens.at(-1).texto, /^Resultado: erro .*não está disponível/);
  // Cancelar pelo botão.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'manda whatsapp pros inadimplentes Zuleica' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const outro = v.acoes.filter((a) => a.ferramenta === 'enviar_whatsapp_em_lote').at(-1);
  assert.equal(outro.status, 'aguardando');
  await ok('POST', `/assistente/acoes/${outro.id}/cancelar`);
  v = await ok('GET', `/assistente/sessoes/${s.id}`);
  assert.equal(v.acoes.find((a) => a.id === outro.id).status, 'cancelada');
  // A conversa é só de quem abriu; quem não tem o módulo nem entra.
  // O grupo Financeiro não tem o módulo Assistente: não entra.
  const salvo = token;
  token = ctx.finToken;
  assert.equal((await chamar('GET', '/assistente/sessoes')).status, 403);
  assert.equal((await chamar('GET', `/assistente/sessoes/${s.id}`)).status, 403);
  token = salvo;
  // Configuração pela conversa: muda a multa da cobrança só depois de confirmar.
  const multaAntes = (await ok('GET', '/cobranca/config')).multaPb;
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'muda a multa da cobrança para 5' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const regra = v.acoes.filter((x) => x.ferramenta === 'alterar_regras').at(-1);
  assert.equal(regra.status, 'aguardando');
  assert.match(regra.resumo, /Multa das parcelas vencidas \(cobrança\): .*% → 5%/);
  assert.equal((await ok('GET', '/cobranca/config')).multaPb, multaAntes, 'nada muda antes de confirmar');
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode', origem: 'voz' });
  v = await esperar(s.id, (x) => !x.ocupada && x.acoes.find((y) => y.id === regra.id).status === 'concluida');
  assert.equal((await ok('GET', '/cobranca/config')).multaPb, 500);
  assert.equal(v.mensagens.at(-1).texto, 'Feito!');
  // Acima do limite da tela (10%): não cria cartão, volta o motivo.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'muda a multa da cobrança para 30' });
  v = await esperar(s.id, (x) => !x.ocupada);
  assert.match(v.acoes.at(-1).erro, /máxima aceita na cobrança é de 10%/);
  // Excluir conversa.
  const descartavel = await ok('POST', '/assistente/sessoes');
  await ok('DELETE', `/assistente/sessoes/${descartavel.id}`);
  assert.equal((await chamar('GET', `/assistente/sessoes/${descartavel.id}`)).status, 404);
  // Rotina agendada: "todo dia às 8 me manda e-mail com os inadimplentes".
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'todo dia às 8 me manda email com os inadimplentes para diretoria@aritana.local' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const ag = v.acoes.filter((x) => x.ferramenta === 'agendar_rotina').at(-1);
  assert.equal(ag.status, 'aguardando');
  assert.match(ag.resumo, /todo dia às 08:00/);
  assert.equal((await ok('GET', '/assistente/rotinas')).length, 0, 'só cria depois de confirmar');
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode' });
  v = await esperar(s.id, (x) => !x.ocupada && x.acoes.find((y) => y.id === ag.id).status === 'concluida');
  let [rot] = await ok('GET', '/assistente/rotinas');
  assert.equal(rot.horario, '08:00');
  assert.deepEqual(rot.emails, ['diretoria@aritana.local']);
  assert.ok(new Date(rot.proximaEm) > new Date());
  // "Rodar agora": abre uma conversa da rotina, consulta e manda o e-mail sem pedir confirmação (endereço autorizado).
  await ok('POST', `/assistente/rotinas/${rot.id}/executar`);
  let execucao;
  for (let i = 0; i < 60 && !execucao; i++) {
    [rot] = await ok('GET', '/assistente/rotinas');
    const x = rot.ultimaSessaoId ? await ok('GET', `/assistente/sessoes/${rot.ultimaSessaoId}`) : null;
    if (x && !x.ocupada && x.mensagens.at(-1)?.papel === 'assistant') execucao = x;
    else await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(execucao, 'a rotina rodou');
  assert.match(execucao.titulo, /^⏰ Inadimplentes por e-mail/);
  const mail = execucao.acoes.find((x) => x.ferramenta === 'enviar_email');
  assert.equal(mail.status, 'concluida');
  assert.match(mail.resumo, /autorizado na criação da rotina/);
  assert.match(mail.resultado.anexos[0], /^inadimplentes-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.equal(execucao.mensagens.at(-1).texto, 'Resumo: e-mail enviado.');
  assert.equal(rot.ultimoErro, null);
  await ok('PATCH', `/assistente/rotinas/${rot.id}`, { ativa: false });
  assert.equal((await ok('GET', '/assistente/rotinas'))[0].ativa, false);
  await ok('DELETE', `/assistente/rotinas/${rot.id}`);
  assert.equal((await ok('GET', '/assistente/rotinas')).length, 0);
  // Rotina a cada X tempo, com janela e dias úteis; duplicar.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'de hora em hora das 8 às 18 me avisa das candidatas novas' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const ag2 = v.acoes.filter((x) => x.ferramenta === 'agendar_rotina').at(-1);
  assert.match(ag2.resumo, /a cada 1 h, de segunda a sexta, das 08:00 às 18:00/);
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode' });
  await esperar(s.id, (x) => !x.ocupada && x.acoes.find((y) => y.id === ag2.id).status === 'concluida');
  const [int] = await ok('GET', '/assistente/rotinas');
  assert.equal(int.tipo, 'intervalo');
  assert.equal(int.intervaloMin, 60);
  assert.equal(int.quando, 'a cada 1 h, de segunda a sexta, das 08:00 às 18:00');
  const copia = await ok('POST', `/assistente/rotinas/${int.id}/duplicar`);
  assert.equal(copia.titulo, 'Candidatas novas (cópia)');
  assert.equal(copia.ativa, false);
  assert.equal((await ok('GET', '/assistente/rotinas')).length, 2);
  // O assistente cria um especialista do WhatsApp na conversa (com confirmação); duplicar pela tela.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'cria um especialista de pós-venda' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const novoAg = v.acoes.filter((x) => x.ferramenta === 'alterar_agentes_whatsapp').at(-1);
  assert.equal(novoAg.status, 'aguardando');
  assert.match(novoAg.resumo, /Criar o especialista "Pós-venda" \(chave posvenda\)/);
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode' });
  await esperar(s.id, (x) => !x.ocupada && x.acoes.find((y) => y.id === novoAg.id).status === 'concluida');
  const pos = (await ok('GET', '/crm/ia-agente')).especialistas.find((x) => x.funcao === 'posvenda');
  assert.equal(pos.ativo, true);
  const dup1 = await ok('POST', `/crm/ia-agentes/${pos.id}/duplicar`);
  const dup2 = await ok('POST', `/crm/ia-agentes/${pos.id}/duplicar`);
  assert.equal(dup1.funcao, 'posvenda_copia');
  assert.equal(dup2.funcao, 'posvenda_copia2');
  assert.equal(dup1.ativo, false);
  assert.equal(dup1.instrucoes, pos.instrucoes);
  // Falou por voz → resposta em formato de conversa falada (com marcação de emoção só na voz); escreveu → formato de texto.
  const ultimoSistema = async () => {
    const c = (await sim()).filter((r) => r.caminho === '/claude/v1/messages' && Array.isArray(r.corpo.system) && r.corpo.system[0].text.includes('assistente de operação')).at(-1);
    return c.corpo.system[0].text;
  };
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'como foi o mês?', origem: 'voz' });
  v = await esperar(s.id, (x) => !x.ocupada);
  assert.match(await ultimoSistema(), /FORMATO: CONVERSA FALADA/);
  {
    const ult = (await sim()).filter((r) => r.caminho === '/claude/v1/messages' && Array.isArray(r.corpo.system) && r.corpo.system[0].text.includes('assistente de operação')).at(-1).corpo;
    assert.ok(!ult.system[0].text.includes('HORA ATUAL') && ult.system[1].text.startsWith('HORA ATUAL'), 'hora fora do cache');
    assert.ok(ult.messages.at(-1).content.at(-1).cache_control, 'histórico em cache');
  }
  assert.match(v.mensagens.at(-1).texto, /^No período vendemos/, 'na tela, sem a marcação');
  assert.match(v.mensagens.at(-1).fala, /^\[excited\] No período vendemos/, 'para a voz, com a marcação');
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'como foi o mês?' });
  v = await esperar(s.id, (x) => !x.ocupada);
  assert.match(await ultimoSistema(), /FORMATO: TEXTO/);
  assert.equal(v.mensagens.at(-1).fala, null);
  // Aprovação automática: executa sem cartão (e a empresa pode proibir).
  assert.equal(s.aprovacao, 'perguntar');
  assert.equal((await ok('GET', '/assistente/estado')).podeAutomatico, true);
  await ok('PATCH', `/assistente/sessoes/${s.id}`, { aprovacao: 'automatico' });
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'muda a multa da cobrança para 4' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const auto = v.acoes.filter((x) => x.ferramenta === 'alterar_regras').at(-1);
  assert.equal(auto.status, 'concluida');
  assert.match(auto.resumo, /→ 4%.*\(aprovado automaticamente\)$/);
  assert.equal((await ok('GET', '/cobranca/config')).multaPb, 400);
  assert.match(await ultimoSistema(), /MODO DE APROVAÇÃO: AUTOMÁTICO/);
  // Envio em lote no automático: roda em segundo plano direto.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'manda whatsapp pros inadimplentes Zuleica' });
  v = await esperar(s.id, (x) => !x.ocupada && /^Terminei/.test(x.mensagens.at(-1).texto));
  assert.equal(v.acoes.filter((x) => x.ferramenta === 'enviar_whatsapp_em_lote').at(-1).status, 'concluida');
  assert.equal((await ok('POST', '/assistente/sessoes')).aprovacao, 'automatico', 'conversa nova herda o modo');
  await ok('PUT', '/assistente/config', { nome: 'Assistente', aprovacaoAutomatica: 'ninguem' });
  assert.equal((await ok('GET', '/assistente/estado')).podeAutomatico, false);
  assert.equal((await chamar('PATCH', `/assistente/sessoes/${s.id}`, { aprovacao: 'automatico' })).status, 400);
  // Com a regra "ninguém", a conversa que estava no automático volta a pedir confirmação na prática.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'muda a multa da cobrança para 3' });
  v = await esperar(s.id, (x) => !x.ocupada);
  assert.equal(v.acoes.filter((x) => x.ferramenta === 'alterar_regras').at(-1).status, 'aguardando');
  await ok('PUT', '/assistente/config', { nome: 'Assistente', aprovacaoAutomatica: 'gestao' });
  await ok('PATCH', `/assistente/sessoes/${s.id}`, { aprovacao: 'perguntar' });
  // Anexos: foto, PDF, CSV e Word (lidos pelo assistente); tipo não aceito é recusado.
  const { zipSync, strToU8 } = createRequire(import.meta.url)('fflate');
  const docx = Buffer.from(zipSync({ 'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>Contrato da Zuleica &amp; cia</w:t></w:r></w:p></w:body></w:document>') })).toString('base64');
  const anexar = (nome, mime, conteudo) => ok('POST', '/assistente/anexos', { nome, mime, conteudo });
  const png = await anexar('colado.png', 'image/png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
  const pdf = await anexar('nota.pdf', 'application/pdf', Buffer.from('%PDF-1.4 teste').toString('base64'));
  const planilha = await anexar('vendas.csv', '', Buffer.from('\uFEFFNome;Total\nAna;100').toString('base64'));
  const word = await anexar('contrato.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx);
  assert.equal(png.leitura, 'completa');
  assert.equal(planilha.mime, 'text/csv', 'tipo pelo nome quando o navegador não diz');
  assert.equal(word.leitura, 'texto extraído');
  assert.equal((await chamar('POST', '/assistente/anexos', { nome: 'virus.exe', mime: 'application/x-msdownload', conteudo: 'TVqQ' })).status, 400);
  const sAnexo = await ok('POST', '/assistente/sessoes');
  await ok('POST', `/assistente/sessoes/${sAnexo.id}/mensagens`, { texto: 'o que tem nesses anexos?', anexos: [png.id, pdf.id, planilha.id, word.id] });
  const vAnexo = await esperar(sAnexo.id, (x) => !x.ocupada);
  assert.equal(vAnexo.mensagens.find((m) => m.papel === 'user').anexos.length, 4);
  assert.equal(vAnexo.mensagens.at(-1).texto, 'Recebi: image | document | texto:Nome;Total | texto:Contrato da Zuleica & cia');
  const baixado = await fetch(API + `/assistente/anexos/${png.id}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(baixado.headers.get('content-type'), 'image/png');
  assert.equal((await chamar('POST', `/assistente/sessoes/${sAnexo.id}/mensagens`, { texto: '', anexos: [] })).status, 400);
  // Aba Agentes: agendados e do WhatsApp numa lista.
  const painelAg = await ok('GET', '/assistente/agentes');
  assert.ok(painelAg.rotinas.length >= 1);
  assert.ok(painelAg.rotinas.every((r) => typeof r.quando === 'string'));
  assert.ok(painelAg.whatsapp.especialistas.some((x) => x.funcao === 'posvenda'));
  assert.equal(painelAg.podeEditarWhatsapp, true);
  // Parcelas que vencem hoje (consulta financeira por período e situação).
  await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Vence hoje', valor: 12345, vencimento: dia(0) });
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'quanto vence hoje?' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const fin = v.acoes.filter((x) => x.ferramenta === 'consultar_financeiro').at(-1);
  assert.equal(fin.status, 'concluida');
  assert.ok(fin.resultado.parcelas.some((x) => x.descricao === 'Vence hoje' && x.valor.includes('123,45')));
  assert.match(v.mensagens.at(-1).texto, /^Vence hoje: R\$/);
  // Ler e analisar as conversas do WhatsApp do CRM.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'analisa as conversas do WhatsApp' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const amostra = v.acoes.filter((x) => x.ferramenta === 'amostra_conversas').at(-1);
  assert.equal(amostra.status, 'concluida', amostra.erro ?? '');
  assert.ok(amostra.resultado.totalDeConversas >= 1);
  assert.ok(amostra.resultado.amostra[0].cliente.length >= 1);
  assert.equal(v.acoes.filter((x) => x.ferramenta === 'ler_conversa').at(-1).status, 'concluida');
  assert.match(v.mensagens.at(-1).texto, /^Li \d+ mensagens\.$/);
  // O assistente configura o áudio do agente do WhatsApp (com confirmação).
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'liga o áudio do agente quando o cliente mandar áudio, com a voz nova' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const aud = v.acoes.filter((x) => x.ferramenta === 'alterar_agentes_whatsapp').at(-1);
  assert.equal(aud.status, 'aguardando', aud.erro ?? '');
  assert.match(aud.resumo, /Resposta em áudio: quando o cliente manda áudio, voz Nova/);
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode' });
  await esperar(s.id, (x) => !x.ocupada && x.acoes.find((y) => y.id === aud.id).status === 'concluida');
  const agCfg = await ok('GET', '/crm/ia-agente');
  assert.deepEqual([agCfg.respostaAudio, agCfg.vozProvedor, agCfg.vozOpenai], ['espelhar', 'openai', 'nova']);
  await ok('PUT', '/crm/ia-agente', { ativo: agCfg.ativo, canais: agCfg.canais, instrucoes: agCfg.instrucoes, conhecimento: agCfg.conhecimento, maxRespostas: agCfg.maxRespostas, respostaAudio: 'nunca' });
  // Consulta flexível (motor de conjuntos) e agenda.
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'quais os produtos mais vendidos?' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const dados = v.acoes.filter((x) => x.ferramenta === 'consultar_dados').at(-1);
  assert.equal(dados.status, 'concluida', dados.erro ?? '');
  assert.ok(dados.resultado.linhas.length >= 1);
  assert.match(dados.resultado.linhas[0].faturamento, /^R\$/);
  assert.equal(typeof dados.resultado.linhas[0].pecas, 'number');
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'me mostra o estoque por loja e categoria' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const est = v.acoes.filter((x) => x.ferramenta === 'consultar_dados').at(-1);
  assert.equal(est.status, 'concluida', est.erro ?? '');
  assert.ok('local' in est.resultado.linhas[0] && 'categoria' in est.resultado.linhas[0]);
  // A agenda de amanhã às 10h fica livre: outro teste marca uma retirada "daqui a 20 horas", que cai nesse horário quando os testes rodam no começo da tarde.
  const amanha = new Date(Date.now() - 3 * 3600_000 + 86400_000).toISOString().slice(0, 10);
  for (const c of await ok('GET', `/agenda?de=${amanha}T00:00:00-03:00&ate=${amanha}T23:59:59-03:00`)) {
    if (new Date(c.inicio) < new Date(`${amanha}T11:00:00-03:00`) && new Date(c.fim) > new Date(`${amanha}T10:00:00-03:00`)) await ok('POST', `/agenda/${c.id}/situacao`, { status: 'cancelado', motivo: 'Libera o horário para o teste do assistente' });
  }
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'marca uma reunião amanhã às 10h' });
  v = await esperar(s.id, (x) => !x.ocupada);
  const comp = v.acoes.filter((x) => x.ferramenta === 'criar_compromisso').at(-1);
  assert.equal(comp.status, 'aguardando');
  assert.match(comp.resumo, /Reunião de resultados.*10:00/);
  await ok('POST', `/assistente/sessoes/${s.id}/mensagens`, { texto: 'pode' });
  v = await esperar(s.id, (x) => !x.ocupada && x.acoes.find((y) => y.id === comp.id).status !== 'executando');
  const marcado = v.acoes.find((y) => y.id === comp.id);
  assert.equal(marcado.status, 'concluida', marcado.erro ?? '');
  assert.equal(marcado.resultado.marcado, true);
  // Voz: sem ElevenLabs, fala pela OpenAI; com a chave, pela ElevenLabs. Links e marcadores não são lidos.
  const falarAudio = async (corpo) => {
    const r = await fetch(API + '/assistente/falar', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(corpo) });
    return { status: r.status, tipo: r.headers.get('content-type'), corpo: r.ok ? Buffer.from(await r.arrayBuffer()).toString() : await r.json() };
  };
  await ok('PUT', '/integracoes/ia', { valores: { OPENAI_API_KEY: 'chave-openai-teste' } });
  assert.equal((await ok('GET', '/assistente/estado')).vozResposta, 'openai');
  let a = await falarAudio({ texto: 'Pronto:\n- 2ª via em https://asaas.com/b/123' });
  assert.equal(a.status, 201);
  assert.match(a.tipo, /audio\/mpeg/);
  const pedidoOpenai = (await sim()).filter((r) => r.caminho === '/openai/v1/audio/speech').at(-1);
  assert.equal(pedidoOpenai.corpo.voice, 'ash');
  assert.equal(pedidoOpenai.corpo.input, 'Pronto:, 2ª via em o link');
  await ok('PUT', '/integracoes/ia', { valores: { ELEVENLABS_API_KEY: 'chave-eleven-teste' } });
  assert.equal((await ok('GET', '/assistente/estado')).vozResposta, 'elevenlabs');
  a = await falarAudio({ texto: 'Vendas subiram 12%.' });
  assert.equal(a.status, 201);
  assert.equal(a.corpo, 'ID3fake-mp3-audio');
  assert.ok((await sim()).some((r) => r.caminho.startsWith('/elevenlabs/v1/text-to-speech/ec54d9BmuMSN4IinPrjv') && r.corpo.model_id === 'eleven_v3'));
  // Voz que não aceita o v3: cai para o multilingual, sem as marcações de emoção.
  a = await falarAudio({ texto: '[excited] Deu certo!', provedor: 'elevenlabs', voz: 'semv3voz1234' });
  assert.equal(a.status, 201);
  const tentativas = (await sim()).filter((r) => r.caminho.startsWith('/elevenlabs/v1/text-to-speech/semv3voz1234'));
  assert.deepEqual(tentativas.map((r) => [r.corpo.model_id, r.corpo.text]), [['eleven_v3', '[excited] Deu certo!'], ['eleven_multilingual_v2', 'Deu certo!']]);
  // Ouvir de novo não gera de novo.
  const antesEleven = (await sim()).filter((r) => r.caminho.startsWith('/elevenlabs')).length;
  await falarAudio({ texto: 'Vendas subiram 12%.' });
  assert.equal((await sim()).filter((r) => r.caminho.startsWith('/elevenlabs')).length, antesEleven);
  // Exemplo com voz que não existe na conta: mensagem clara.
  a = await falarAudio({ texto: 'teste', provedor: 'elevenlabs', voz: 'naoexiste12345' });
  assert.equal(a.status, 400);
  assert.match(a.corpo.mensagem ?? a.corpo.message, /não está disponível/);
  // Escolher "navegador" desliga a voz do servidor.
  await ok('PUT', '/assistente/config', { nome: 'Assistente', voz: 'navegador' });
  assert.equal((await ok('GET', '/assistente/estado')).vozResposta, 'navegador');
  assert.equal((await chamar('PUT', '/assistente/config', { nome: 'Assistente', vozElevenlabs: 'x y' })).status, 400);
  // Configuração: nome do assistente.
  await ok('PUT', '/assistente/config', { nome: 'Cláudio', instrucoes: 'Seja direto.' });
  assert.equal((await ok('GET', '/assistente/estado')).nome, 'Cláudio');
});

test('financeiro gerencial: plano de contas, lançamentos classificados, contas bancárias com transferência e extrato, DRE aberta por conta', async () => {
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const mes = dia(0).slice(0, 7);
  const mesMais = (n) => { const d = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)) - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  const emp = (await ok('GET', '/empresas'))[0];

  // Plano padrão: 9 grupos (as linhas da DRE) e as contas do sistema.
  let plano = await ok('GET', '/financeiro/plano-contas');
  assert.equal(plano.grupos.length, 9);
  const raiz = (g) => plano.contas.find((c) => !c.paiId && c.grupo === g);
  const daChave = (k) => plano.contas.find((c) => c.chave === k);
  assert.deepEqual(plano.contas.filter((c) => !c.paiId).map((c) => c.codigo), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  assert.ok(daChave('cmv').calculada && daChave('vendas_rede').calculada && !daChave('comissoes').calculada);
  // O que o sistema lançou sozinho nos outros testes já caiu na conta certa.
  const autom = await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos');
  assert.ok(autom.itens.filter((t) => ['venda', 'acerto'].includes(t.origemTipo)).every((t) => t.planoNome === 'Recebimento de vendas e acertos'), 'recebimentos de venda e acerto ficam fora do resultado');

  // Conta nova, subconta, código repetido, conta calculada não aceita subconta.
  const aluguel = await ok('POST', '/financeiro/plano-contas', { nome: 'Aluguel da loja do centro', paiId: raiz('despesas_administrativas').id });
  assert.equal(aluguel.codigo, '6.10');
  assert.equal(aluguel.grupo, 'despesas_administrativas');
  const sub = await ok('POST', '/financeiro/plano-contas', { nome: 'IPTU da loja', paiId: aluguel.id });
  assert.equal(sub.codigo, '6.10.01');
  assert.equal((await chamar('POST', '/financeiro/plano-contas', { nome: 'Repetida', paiId: raiz('despesas_administrativas').id, codigo: '6.01' })).status, 400);
  assert.equal((await chamar('POST', '/financeiro/plano-contas', { nome: 'Dentro do CMV', paiId: daChave('cmv').id })).status, 400);
  // Mover de grupo leva as subcontas junto (grupo e código).
  const movida = await ok('PATCH', `/financeiro/plano-contas/${aluguel.id}`, { paiId: raiz('despesas_vendas').id });
  assert.deepEqual([movida.grupo, movida.codigo], ['despesas_vendas', '4.09']);
  plano = await ok('GET', '/financeiro/plano-contas');
  assert.deepEqual([plano.contas.find((c) => c.id === sub.id).grupo, plano.contas.find((c) => c.id === sub.id).codigo], ['despesas_vendas', '4.09.01']);
  assert.equal((await chamar('PATCH', `/financeiro/plano-contas/${aluguel.id}`, { paiId: sub.id })).status, 400, 'não entra dentro da própria subconta');
  await ok('PATCH', `/financeiro/plano-contas/${aluguel.id}`, { paiId: raiz('despesas_administrativas').id, nome: 'Aluguel loja centro' });
  assert.equal((await chamar('DELETE', `/financeiro/plano-contas/${daChave('comissoes').id}`)).status, 400, 'conta do sistema não é excluída');
  assert.equal((await chamar('PATCH', `/financeiro/plano-contas/${daChave('cmv').id}`, { ativo: false })).status, 400);
  assert.equal((await chamar('DELETE', `/financeiro/plano-contas/${aluguel.id}`)).status, 400, 'tem subconta');

  // Contas bancárias: cadastro, nome repetido, transferência e extrato.
  const banco = await ok('POST', '/financeiro/contas', { empresaId: emp.id, nome: 'Banco do teste DRE', tipo: 'banco', saldoInicial: 1000000, banco: 'Sicoob', agencia: '3008', numero: '12345-6' });
  const caixa = await ok('POST', '/financeiro/contas', { empresaId: emp.id, nome: 'Cofre do teste DRE', tipo: 'caixa' });
  assert.equal((await chamar('POST', '/financeiro/contas', { empresaId: emp.id, nome: 'banco do teste dre' })).status, 400);
  assert.equal((await chamar('POST', '/financeiro/transferencias', { origemId: banco.id, destinoId: banco.id, valor: 100, data: dia(0) })).status, 400);
  assert.equal((await chamar('POST', '/financeiro/transferencias', { origemId: banco.id, destinoId: caixa.id, valor: 100, data: dia(2) })).status, 400, 'data no futuro');
  await ok('POST', '/financeiro/transferencias', { origemId: banco.id, destinoId: caixa.id, valor: 30000, data: dia(0), descricao: 'Troco' });

  // Lançamentos: despesa já paga com conta do plano; parcelada sem classificar; receita de serviço.
  const [pagoAluguel] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Aluguel do mês', planoContaId: aluguel.id, valor: 250000, vencimento: dia(0), pagoEm: dia(0), contaId: banco.id });
  assert.deepEqual([pagoAluguel.status, pagoAluguel.categoria, pagoAluguel.planoContaId], ['pago', 'Aluguel loja centro', aluguel.id]);
  assert.equal((await chamar('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'No CMV', planoContaId: daChave('cmv').id, valor: 100, vencimento: dia(0) })).status, 400, 'conta calculada não recebe lançamento');
  assert.equal((await chamar('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'No grupo', planoContaId: raiz('custos').id, valor: 100, vencimento: dia(0) })).status, 400, 'grupo não recebe lançamento');
  assert.equal((await chamar('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Paga sem conta', valor: 100, vencimento: dia(0), pagoEm: dia(0) })).status, 400);
  const parcelas = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Sistema de gestão', valor: 90000, vencimento: `${mes}-10`, parcelas: 3 });
  assert.deepEqual(parcelas.map((p) => p.vencimento), [`${mes}-10`, `${mesMais(1)}-10`, `${mesMais(2)}-10`]);
  const semConta = (await ok('GET', '/financeiro/titulos?tipo=pagar&aba=abertos&semPlano=1&busca=Sistema de gestão')).itens;
  assert.equal(semConta.length, 3);
  const sistemas = plano.contas.find((c) => c.nome === 'Sistemas e assinaturas');
  assert.equal((await ok('POST', '/financeiro/titulos/classificar', { ids: parcelas.map((p) => p.id), planoContaId: sistemas.id })).classificados, 3);
  assert.equal((await ok('GET', '/financeiro/titulos?tipo=pagar&aba=abertos&semPlano=1&busca=Sistema de gestão')).itens.length, 0);
  assert.equal((await ok('GET', `/financeiro/titulos?tipo=pagar&aba=abertos&planoContaId=${sistemas.id}`)).itens.length, 3);
  // Corrige o valor de uma parcela em aberto; depois paga pela conta do banco.
  const corrigida = await ok('PATCH', `/financeiro/titulos/${parcelas[0].id}`, { valor: 32000, descricao: 'Sistema de gestão (1/3) · com reajuste' });
  assert.equal(corrigida.valor, 32000);
  await ok('POST', `/financeiro/titulos/${parcelas[0].id}/baixar`, { contaId: banco.id });
  assert.equal((await chamar('PATCH', `/financeiro/titulos/${parcelas[0].id}`, { valor: 100 })).status, 400, 'pago não muda de valor');
  await ok('PATCH', `/financeiro/titulos/${parcelas[0].id}`, { descricao: 'Sistema de gestão (1/3)' });
  // Uma despesa paga fica sem classificar de propósito.
  const [solta] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'Despesa solta', valor: 7000, vencimento: dia(0), pagoEm: dia(0), contaId: caixa.id });

  // Extrato do banco: saldo inicial, menos transferência, aluguel e a parcela.
  const ext = await ok('GET', `/financeiro/contas/${banco.id}/extrato?de=${mes}-01&ate=${dia(0)}`);
  assert.deepEqual([ext.saldoAnterior, ext.entradas, ext.saidas, ext.saldoFinal], [1000000, 0, 30000 + 250000 + 32000, 1000000 - 312000]);
  assert.equal(ext.linhas.at(-1).saldo, ext.saldoFinal);
  const cad = await ok('GET', '/financeiro/contas-cadastro');
  assert.equal(cad.find((c) => c.id === caixa.id).saldo, 30000 - 7000);
  assert.equal((await chamar('PATCH', `/financeiro/contas/${banco.id}`, { ativo: false })).status, 400, 'conta com saldo não desativa');

  // DRE no regime de caixa, mês atual.
  const dre = await ok('GET', `/financeiro/dre?de=${mes}&ate=${mes}&regime=caixa`);
  assert.deepEqual(dre.meses, [mes]);
  const grupo = (d, k) => d.grupos.find((g) => g.chave === k);
  const achar = (linhas, id) => { for (const l of linhas) { if (l.id === id) return l; const f = achar(l.filhos, id); if (f) return f; } return null; };
  const adm = grupo(dre, 'despesas_administrativas');
  assert.equal(achar(adm.contas, aluguel.id).total, -250000);
  assert.equal(achar(adm.contas, sistemas.id).total, -32000);
  assert.equal(adm.total, adm.contas.reduce((a, c) => a + c.total, 0), 'o grupo é a soma das contas');
  // Sem classificar entra em "Despesas a classificar" e o aviso conta os títulos.
  assert.ok(dre.semClassificar >= 1);
  assert.ok(achar(grupo(dre, 'outras').contas, daChave('classificar_despesas').id).total <= -7000);
  // Subtotais fecham com os grupos; transferência fica fora e não muda o resultado.
  const t = (k) => grupo(dre, k).total;
  assert.equal(dre.subtotais.receitaLiquida.total, t('receita') + t('deducoes'));
  assert.equal(dre.subtotais.lucroBruto.total, dre.subtotais.receitaLiquida.total + t('custos'));
  assert.equal(dre.subtotais.resultado.total, dre.subtotais.lucroBruto.total + t('despesas_vendas') + t('despesas_pessoal') + t('despesas_administrativas') + t('financeiro') + t('outras'));
  assert.equal(achar(dre.fora.contas, daChave('transferencias').id).total, 0, 'entrada e saída da transferência se anulam');
  assert.ok(!dre.grupos.some((g) => g.chave === 'fora'));
  // Por empresa: a soma das empresas dá o consolidado, em cada grupo e no resultado.
  const porEmpresa = await Promise.all((await ok('GET', '/empresas')).map((e) => ok('GET', `/financeiro/dre?de=${mes}&ate=${mes}&regime=caixa&empresaId=${e.id}`)));
  for (const g of dre.grupos) assert.equal(porEmpresa.reduce((a, d) => a + grupo(d, g.chave).total, 0), g.total, `grupo ${g.chave} fecha por empresa`);
  assert.equal(porEmpresa.reduce((a, d) => a + d.subtotais.resultado.total, 0), dre.subtotais.resultado.total);
  assert.equal((await chamar('GET', `/financeiro/dre?empresaId=x'--`)).status, 400);
  // Receita e custo batem com os indicadores (mesmas fontes).
  const ind = (await ok('GET', '/indicadores/financeiro')).meses.find((m) => m.mes === mes);
  const calcReceita = grupo(dre, 'receita').contas.filter((c) => c.calculada).reduce((a, c) => a + c.total, 0);
  assert.equal(calcReceita, ind.bruta, 'receita das vendas e acertos igual à dos indicadores');
  assert.equal(achar(grupo(dre, 'custos').contas, daChave('cmv').id).total, -ind.cmv);
  assert.equal(achar(grupo(dre, 'deducoes').contas, daChave('devolucoes').id).total, -ind.devolucoes);
  // Transferência não virou despesa nos indicadores antigos.
  assert.ok(!(await ok('GET', '/indicadores/financeiro')).despesas.some((d) => d.categoria === 'Transferência entre contas'));

  // Abrir a linha: lançamentos da conta no mês; a conta-mãe traz os das subcontas.
  const lan = await ok('GET', `/financeiro/dre/lancamentos?contaId=${aluguel.id}&mes=${mes}&regime=caixa`);
  assert.deepEqual(lan.itens.map((x) => x.descricao), ['Aluguel do mês']);
  await ok('PATCH', `/financeiro/titulos/${solta.id}`, { planoContaId: sub.id });
  assert.equal((await ok('GET', `/financeiro/dre/lancamentos?contaId=${aluguel.id}&mes=${mes}&regime=caixa`)).itens.length, 2);
  const dre2 = await ok('GET', `/financeiro/dre?de=${mes}&ate=${mes}&regime=caixa`);
  const linhaAluguel = achar(grupo(dre2, 'despesas_administrativas').contas, aluguel.id);
  assert.deepEqual([linhaAluguel.total, linhaAluguel.filhos[0].total], [-257000, -7000], 'a conta soma as subcontas');
  assert.match((await ok('GET', `/financeiro/dre/lancamentos?contaId=${daChave('cmv').id}&mes=${mes}&regime=caixa`)).calculadas[0].nome, /Custo das peças/);

  // Competência: as parcelas em aberto aparecem nos meses do vencimento.
  const comp = await ok('GET', `/financeiro/dre?de=${mes}&ate=${mesMais(2)}&regime=competencia`);
  assert.deepEqual(achar(grupo(comp, 'despesas_administrativas').contas, sistemas.id).valores, [-32000, -30000, -30000]);
  assert.equal((await chamar('GET', `/financeiro/dre?de=${mesMais(2)}&ate=${mes}`)).status, 400);

  // Com lançamentos, a conta não é excluída; desativada, some das escolhas e continua na DRE.
  assert.equal((await chamar('DELETE', `/financeiro/plano-contas/${sub.id}`)).status, 400);
  await ok('PATCH', `/financeiro/plano-contas/${sub.id}`, { ativo: false });
  assert.equal((await chamar('PATCH', `/financeiro/titulos/${parcelas[1].id}`, { planoContaId: sub.id })).status, 400, 'conta desativada não recebe lançamento novo');
  assert.equal(achar(grupo(await ok('GET', `/financeiro/dre?de=${mes}&ate=${mes}`), 'despesas_administrativas').contas, sub.id).total, -7000);
  // Renomear a conta atualiza a categoria dos títulos.
  await ok('PATCH', `/financeiro/plano-contas/${aluguel.id}`, { nome: 'Aluguel da loja' });
  assert.equal((await ok('GET', `/financeiro/titulos?tipo=pagar&aba=pagos&planoContaId=${aluguel.id}`)).itens[0].categoria, 'Aluguel da loja');
});

test('módulo Asaas: catálogo por permissão, cobranças, estorno que desfaz a baixa do título, transferência só para a gestão, webhook do sistema', async () => {
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  const ex = (operacao, extra = {}) => chamar('POST', '/financeiro/asaas/executar', { operacao, ...extra });
  const emp = (await ok('GET', '/empresas'))[0];

  // Catálogo: o administrador vê tudo; os caminhos do Asaas não saem do servidor.
  const cat = await ok('GET', '/financeiro/asaas/catalogo');
  assert.equal(cat.ligado, true);
  assert.ok(cat.operacoes.length > 120);
  assert.ok(cat.operacoes.every((o) => o.caminho === undefined));
  for (const k of ['cobrancas.criar', 'transferencias.pix', 'contas.pagar', 'pix.pagar', 'antecipacoes.pedir', 'negativacoes.criar', 'assinaturas.criar', 'links.criar', 'webhooks.criar', 'extrato']) assert.ok(cat.operacoes.some((o) => o.chave === k), k);
  assert.equal(new Set(cat.operacoes.map((o) => o.chave)).size, cat.operacoes.length, 'chaves sem repetição');
  const resumo = await ok('GET', '/financeiro/asaas/resumo');
  assert.deepEqual([resumo.saldo, resumo.aReceber.quantity, resumo.situacao.general, resumo.numero.account], [1234.56, 3, 'APPROVED', '1234567']);

  // Cliente do cadastro vira cliente do Asaas; cobrança avulsa com valor em centavos → reais, multa e juros aninhados.
  const pessoa = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Cliente do Módulo Asaas', documento: '39053344705' });
  const cli = await ok('POST', '/financeiro/asaas/cliente', { pessoaId: pessoa.id });
  assert.match(cli.id, /^cus_\d+$/);
  const ruim = await ex('cobrancas.criar', { corpo: { customer: cli.id, billingType: 'CARTAO', value: 12.5, campoInventado: 'x' } });
  assert.equal(ruim.status, 400);
  assert.deepEqual(Object.keys(ruim.dados.campos).sort(), ['billingType', 'dueDate', 'value']);
  const nova = await ex('cobrancas.criar', { corpo: { customer: cli.id, billingType: 'BOLETO', value: 15090, dueDate: dia(5), description: 'Avulsa', 'fine.value': 2, 'interest.value': 1, campoInventado: 'x' } });
  assert.equal(nova.status, 201);
  const enviado = (await recebidos()).filter((r) => r.metodo === 'POST' && r.caminho === '/asaas/payments').pop().corpo;
  assert.deepEqual(enviado, { customer: cli.id, billingType: 'BOLETO', value: 150.9, dueDate: dia(5), description: 'Avulsa', fine: { value: 2 }, interest: { value: 1 } }, 'só os campos do catálogo, no formato do Asaas');
  // Lista com filtro e paginação; operação desconhecida e código malformado são recusados.
  const lista = await ex('cobrancas', { filtros: { status: 'PENDING', inventado: '1' }, porPagina: 5 });
  assert.equal(lista.status, 201);
  assert.ok(lista.dados.data.some((p) => p.id === nova.dados.id));
  const consulta = (await recebidos()).filter((r) => r.metodo === 'GET' && r.caminho.startsWith('/asaas/payments?')).pop();
  assert.deepEqual(Object.fromEntries(new URLSearchParams(consulta.caminho.split('?')[1])), { status: 'PENDING', offset: '0', limit: '5' }, 'filtro inventado não vai para o Asaas');
  assert.equal((await ex('apagar.tudo')).status, 400);
  assert.equal((await ex('cobrancas.ver', { id: '../transfers' })).status, 400);
  assert.equal((await ex('cobrancas.ver')).status, 400);
  // Editar e excluir a avulsa (não é de título): passa direto.
  assert.equal((await ex('cobrancas.editar', { id: nova.dados.id, corpo: { value: 20000 } })).dados.value, 200);
  assert.equal((await ex('cobrancas.excluir', { id: nova.dados.id })).dados.deleted, true);

  // Cobrança de um título do sistema: editar e "recebido em dinheiro" são barrados; estorno total desfaz a baixa.
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: pessoa.id, descricao: 'Título com boleto do módulo', valor: 8000, vencimento: dia(3) });
  const cob = await ok('POST', `/financeiro/titulos/${t.id}/cobranca`, { tipo: 'PIX' });
  const idCob = (await recebidos()).filter((r) => r.metodo === 'POST' && r.caminho === '/asaas/payments').pop();
  const lista2 = await ex('cobrancas', {});
  const linha = lista2.dados.data.find((p) => p._titulo?.id === t.id);
  assert.ok(linha, 'a lista mostra a qual título a cobrança pertence');
  const barrado = await ex('cobrancas.editar', { id: linha.id, corpo: { value: 100 } });
  assert.equal(barrado.status, 400);
  assert.match(barrado.dados.mensagem, /2ª via/);
  assert.equal((await ex('cobrancas.dinheiro', { id: linha.id, corpo: { paymentDate: dia(0), value: 8000 } })).status, 400);
  assert.equal((await ex('cobrancas.estornar', { id: linha.id })).status, 400, 'título ainda não pago');
  const salvo = token;
  token = '';
  await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'token-webhook-teste' }, body: JSON.stringify({ id: 'evt_modulo_1', event: 'PAYMENT_RECEIVED', payment: { id: linha.id, value: 80, paymentDate: dia(0), externalReference: t.id } }) });
  token = salvo;
  assert.equal((await ok('GET', `/financeiro/titulos?tipo=receber&aba=pagos&busca=boleto do módulo`)).itens.length, 1);
  assert.equal((await ex('cobrancas.estornar', { id: linha.id, corpo: { value: 3000 } })).status, 400, 'estorno parcial de título não passa por aqui');
  const est = await ex('cobrancas.estornar', { id: linha.id, corpo: { description: 'Cliente desistiu' } });
  assert.equal(est.status, 201);
  assert.match(est.dados._efeito, /voltou para "em aberto"/);
  const voltou = (await ok('GET', `/financeiro/titulos?tipo=receber&aba=abertos&busca=boleto do módulo`)).itens[0];
  assert.deepEqual([voltou.status, voltou.cobrancaUrl, voltou.pagoEm], ['aberto', null, null]);
  void cob; void idCob;

  // Dinheiro saindo: só a gestão (Financeiro com "excluir"). O grupo Financeiro comum cobra, mas não transfere.
  const transf = await ex('transferencias.pix', { corpo: { value: 3000, pixAddressKey: 'financeiro@aritana.exemplo', pixAddressKeyType: 'EMAIL', description: 'Fornecedor' } });
  assert.equal(transf.status, 201);
  assert.deepEqual([transf.dados.value, transf.dados.status], [30, 'PENDING']);
  assert.match((await ex('transferencias.pix', { corpo: { value: 999999900, pixAddressKey: 'x@y.z', pixAddressKeyType: 'EMAIL' } })).dados.mensagem, /Asaas: Saldo insuficiente/);
  const banco = await ex('transferencias.banco', { corpo: { value: 1000, 'bankAccount.ownerName': 'Fornecedor Ltda', 'bankAccount.cpfCnpj': '11222333000181', 'bankAccount.bank.code': '756', 'bankAccount.agency': '3008', 'bankAccount.account': '12345', 'bankAccount.accountDigit': '6', 'bankAccount.bankAccountType': 'CONTA_CORRENTE' } });
  assert.equal(banco.dados.bankAccount.bank.code, '756');
  assert.equal((await ex('contas.simular', { corpo: { identificationField: '83620000000 5 67890123456 7' } })).dados.bankSlipInfo.value, 150.5);
  assert.equal((await ex('extrato', { filtros: { startDate: dia(-30), finishDate: dia(0) } })).dados.data.length, 2);
  const pg = createRequire(import.meta.url)('pg');
  const banco_ = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco_.connect();
  const auditoria = (await banco_.query(`select dados from auditoria where acao = 'asaas' order by criado_em desc limit 20`)).rows.map((r) => r.dados.operacao);
  await banco_.end();
  assert.ok(['transferencias.banco', 'transferencias.pix', 'cobrancas.estornar', 'cobrancas.criar'].every((o) => auditoria.includes(o)), 'o que muda fica na auditoria');

  const grupos = await ok('GET', '/grupos');
  const fin = grupos.find((g) => g.nome === 'Financeiro');
  const operador = await ok('POST', '/usuarios', { nome: 'Operadora do Asaas', email: 'asaas.operadora@aritana.local', grupoId: fin.id });
  const admin = token;
  token = (await ok('POST', '/auth/login', { email: 'asaas.operadora@aritana.local', senha: operador.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: operador.senhaProvisoria, nova: 'SenhaDoAsaas2026' });
  const catOp = await ok('GET', '/financeiro/asaas/catalogo');
  assert.ok(catOp.operacoes.some((o) => o.chave === 'cobrancas.criar') && !catOp.operacoes.some((o) => o.nivel === 'dinheiro' || o.nivel === 'gestao'), 'sem as operações de dinheiro e de gestão');
  assert.equal((await ex('transferencias.pix', { corpo: { value: 100, pixAddressKey: 'a@b.c', pixAddressKeyType: 'EMAIL' } })).status, 403);
  assert.equal((await ex('cobrancas.estornar', { id: 'pay_1' })).status, 403);
  assert.equal((await ex('webhooks')).status, 403);
  assert.equal((await chamar('POST', '/financeiro/asaas/webhook-sistema')).status, 403);
  assert.equal((await ex('saldo')).dados.balance, 1234.56);
  token = admin;

  // Webhook do sistema: cria com token novo (o antigo era curto), guarda o mesmo token e não duplica.
  const w1 = await ok('POST', '/financeiro/asaas/webhook-sistema');
  assert.equal(w1.criado, true);
  const criado = (await recebidos()).filter((r) => r.metodo === 'POST' && r.caminho === '/asaas/webhooks').pop().corpo;
  assert.ok(criado.authToken.length >= 32 && criado.events.includes('PAYMENT_RECEIVED') && criado.url.endsWith('/api/webhooks/asaas'));
  const w2 = await ok('POST', '/financeiro/asaas/webhook-sistema');
  assert.deepEqual([w2.criado, w2.id], [false, w1.id]);
  token = '';
  const aceito = await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': criado.authToken }, body: JSON.stringify({ id: 'evt_modulo_2', event: 'PAYMENT_CREATED', payment: { id: 'pay_x' } }) });
  assert.equal(aceito.status, 200, 'o sistema passou a aceitar o token novo');
  token = admin;
  // Volta o token dos outros testes.
  await ok('PUT', '/integracoes/asaas', { valores: { ASAAS_WEBHOOK_TOKEN: '' } });
});

test('implantação: apagar dados de teste exige APAGAR e mantém o que é configuração', async () => {
  assert.equal((await chamar('POST', '/implantacao/apagar-dados-de-teste', { confirmacao: 'apagar' })).status, 400);
  const bloq = await chamar('POST', '/implantacao/apagar-dados-de-teste', { confirmacao: 'APAGAR', manterProdutos: true });
  assert.equal(bloq.status, 400, 'com dados do Jueri, só apaga marcando a opção');
  assert.match(bloq.dados.mensagem, /importados do Jueri/);
  const r = await ok('POST', '/implantacao/apagar-dados-de-teste', { confirmacao: 'APAGAR', manterProdutos: true, apagarImportados: true });
  assert.ok(r.antes.maletas > 0);
  assert.equal(r.depois.maletas, 0);
  assert.equal(r.depois.pessoas, 0);
  assert.equal(r.depois.produtos, r.antes.produtos, 'produtos mantidos');
  assert.equal((await ok('GET', '/implantacao')).itens.find((x) => x.chave === 'dados_teste').status, 'ok');
  assert.ok((await ok('GET', '/usuarios')).length > 1, 'usuários mantidos');
  assert.ok((await ok('GET', '/estoque/locais')).length >= 3, 'locais mantidos');
  // e o sistema continua funcionando depois: nova entrada de estoque e venda começam do nº 1
  const p = (await ok('GET', '/produtos')).itens[0];
  const loja = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'loja');
  await ok('POST', '/estoque/entradas', { destinoId: loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 2 }] });
  const v = await ok('POST', '/vendas', { localId: loja.id, tipo: 'avulsa', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: p.preco }] });
  assert.equal(v.numero, 1);
  // Acréscimo no fechamento (arredondar): entra no total e precisa ser pago.
  const v2 = await ok('POST', '/vendas', { localId: loja.id, tipo: 'avulsa', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], acrescimo: 37, pagamentos: [{ forma: 'pix', valor: p.preco + 37 }] });
  assert.equal(v2.acrescimo, 37);
  assert.equal(v2.total, p.preco + 37);
});

test('precificação: fórmula da planilha (peso × coeficiente + bruto, markup por faixa), aplicar em lote e regras configuráveis', async () => {
  const novo = (ref, descricao, extra = {}) => ok('POST', '/produtos', { referencia: ref, descricao, preco: 9290, ...extra });
  const prata = await novo('PRC-PRATA', 'Choker Aro com Coração Banhado a Prata');
  const ouro = await novo('PRC-OURO', 'Choker Corrente Oval', { cor: 'B. de Ouro' });
  const semMetal = await novo('PRC-NADA', 'Choker 3 esferas');
  const ver = async (ref) => (await ok('GET', `/precificacao?busca=${ref}`)).itens[0];
  // Sem peso não há conta; o metal já sai do cadastro.
  assert.deepEqual([(await ver('PRC-PRATA')).metal, (await ver('PRC-OURO')).metal, (await ver('PRC-NADA')).metal], ['prata', 'ouro', null]);
  assert.equal((await ver('PRC-PRATA')).calculo, null);
  assert.ok((await ok('GET', '/precificacao?situacao=sem_peso&busca=PRC-')).itens.length >= 3);

  const r = await ok('POST', '/precificacao/aplicar', {
    itens: [
      { id: prata.id, peso: 6, bruto: 400, preco: 11990 },
      { id: ouro.id, peso: 20, bruto: 950 },
      { id: semMetal.id, peso: 8.4, bruto: 850, metal: 'ouro', coeficiente: 400, insumos: 0 },
    ],
  });
  assert.deepEqual([r.pecas, r.precosAlterados], [3, 1]);
  const p = await ver('PRC-PRATA');
  assert.deepEqual([p.peso, p.bruto, p.insumos, p.coeficiente, p.custo, p.preco], [6, 400, 500, 150, 1800, 11990]);
  assert.deepEqual([p.calculo.banho, p.calculo.multiplicador, p.calculo.sugerido, p.calculo.arredondado], [900, 1000, 13500, 13590]);
  const o = await ver('PRC-OURO');
  assert.deepEqual([o.calculo.banho, o.calculo.sugerido, o.custo, o.preco], [11000, 84150, 12450, 9290], 'sem preço informado, o preço não muda');
  const n = await ver('PRC-NADA');
  assert.deepEqual([n.metal, n.coeficiente, n.calculo.banho, n.calculo.sugerido], ['ouro', 400, 3360, 29470]);
  const ficha = await ok('GET', `/produtos/${prata.id}`);
  assert.deepEqual([ficha.custos.banhoPrata, ficha.medidas.peso], [900, 6]);

  // Planilha: acha a peça pelo código de barras ou pela referência; o que não existe fica de fora.
  const achados = (await ok('POST', '/precificacao/buscar', { codigos: [prata.codigoBarras, 'PRC-OURO', 'nao-existe'] })).itens;
  assert.deepEqual([achados[prata.codigoBarras].id, achados['PRC-OURO'].id, achados['nao-existe']], [prata.id, ouro.id, undefined]);

  // Mudar a regra muda o sugerido de quem não tem coeficiente gravado; quem já foi precificado mantém o seu.
  const regras = await ok('GET', '/configuracoes/chave/precificacao');
  assert.equal(regras.ouro.coeficiente, 550);
  await ok('PUT', '/configuracoes/chave/precificacao', { ...regras, prata: { ...regras.prata, coeficiente: 200 }, terminacao: null });
  const p2 = await ver('PRC-PRATA');
  assert.deepEqual([p2.coeficiente, p2.calculo.arredondado], [150, 13500]);
  assert.equal((await chamar('PUT', '/configuracoes/chave/precificacao', { ...regras, ouro: { coeficiente: 550, faixas: [] } })).status, 400);
  await ok('PUT', '/configuracoes/chave/precificacao', regras);

  assert.equal((await chamar('POST', '/precificacao/aplicar', { itens: [{ id: prata.id, preco: 0 }] })).status, 400);
  assert.equal((await chamar('POST', '/precificacao/aplicar', { itens: [{ id: prata.id, peso: 1 }, { id: prata.id, peso: 2 }] })).status, 400);
  // Trocar o metal recalcula o banho com o coeficiente do novo metal.
  await ok('POST', '/precificacao/aplicar', { itens: [{ id: prata.id, metal: 'ouro' }] });
  const p3 = await ok('GET', `/produtos/${prata.id}`);
  assert.deepEqual([p3.custos.banhoOuro, p3.custos.banhoPrata, p3.custo], [3300, undefined, 4200]);
});

test('ferramentas do agente de IA: reconhece o número, parcelas, 2ª via, promessa, estoque e candidatura; limites e desligar', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Ferramentas IA', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const chegarDe = (tel) => (texto) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `FER${tel}${++n}` }, pushName: 'Contato', message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 900) => new Promise((r) => setTimeout(r, ms));
  const conversa = async (tel) => (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel);
  const msgs = async (tel) => (await ok('GET', `/crm/conversas/${(await conversa(tel)).id}/mensagens`)).mensagens;
  const dia = (d) => new Date(Date.now() - 3 * 3600_000 + d * 86400_000).toISOString().slice(0, 10);
  const emp = (await ok('GET', '/empresas'))[0];

  // Cliente cadastrada com duas parcelas em aberto; o número dela é o do cadastro.
  const dev = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Fernanda Ferramenta Teste', documento: '11144477735', telefone1: '(27) 98877-6601', email: 'fernanda.ferramenta@exemplo.com', cep: '29101010', logradouro: 'Avenida Champagnat', numero: '100', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES' });
  await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: dev.id, descricao: 'Parcela vencida Fernanda', valor: 12000, vencimento: dia(-8) });
  await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: dev.id, descricao: 'Parcela futura Fernanda', valor: 8000, vencimento: dia(20) });
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const cfg = await ok('GET', '/crm/ia-agente');
  assert.deepEqual({ ...cfg.ferramentas, agendaVagas: undefined }, { agendaVagas: undefined, segundaVia: true, promessa: true, promessaMaxDias: 10, estoque: true, candidatura: true, comprovante: true, acordo: true, fecharAcordo: false, agendar: false, agendaResponsavelId: null, agendaTipo: 'entrevista', card: true });
  const base = { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos semijoias.', maxRespostas: 30, nome: '', maxTransferencias: 2 };
  // Vagas da agenda para a IA: a cada 30 min com pausa de almoço; a prévia tira o que já está ocupado.
  {
    const eu = (await ok('GET', '/crm/atendentes?todos=1'))[0];
    const vagas = { dias: [0, 1, 2, 3, 4, 5, 6], inicio: '09:00', fim: '18:00', duracaoMin: 30, intervaloMin: 0, pausas: [{ inicio: '12:00', fim: '13:00' }], antecedenciaMin: 0, diasAFrente: 3 };
    const pv = await ok('POST', '/crm/ia-agente/vagas-previa', { responsavelId: eu.id, vagas });
    assert.ok(pv.total > 0);
    assert.ok(pv.proximas.every((x) => !/12:(00|30)$/.test(x.rotulo)), 'nada no almoço');
    const primeira = new Date(pv.proximas[0].inicio);
    await ok('POST', '/agenda', { tipo: 'entrevista', titulo: 'Ocupado', inicio: primeira.toISOString(), duracaoMin: 30, responsavelId: eu.id, online: false, avisar: false });
    const pv2 = await ok('POST', '/crm/ia-agente/vagas-previa', { responsavelId: eu.id, vagas });
    assert.equal(pv2.total, pv.total - 1, 'horário ocupado sai da lista');
    assert.equal((await chamar('PUT', '/crm/ia-agente', { ...cfg, ferramentas: { ...cfg.ferramentas, agendaVagas: { ...vagas, inicio: '18:00', fim: '09:00' } } })).status, 400, 'fim antes do início');
  }
  // Sem especialistas neste teste: o agente geral atende direto.
  const ligados = cfg.especialistas.filter((e) => e.ativo);
  for (const e of ligados) await ok('PATCH', `/crm/ia-agentes/${e.id}`, { ativo: false });
  await ok('PUT', '/crm/ia-agente', base);

  // 1) "Quanto eu devo": reconhece o número pelo cadastro e lista as parcelas dela.
  const tel = '5527988776601';
  const chegar = chegarDe(tel);
  await chegar('Oi, quanto eu devo?');
  await espera();
  let m = await msgs(tel);
  assert.match(m.at(-1).texto, /Parcelas em aberto \(2, total hoje R\$\s20\d,\d\d\)/);
  assert.match(m.at(-1).texto, /1\. Parcela vencida Fernanda · vence .* · R\$\s120,00 \(VENCIDA; com multa e juros hoje: R\$\s12\d,\d\d\)/);
  const sistema = sys((await recebidos()).filter((r) => r.caminho === '/claude/v1/messages' && sys(r.corpo.system).includes('FERRAMENTAS:')).pop().corpo.system);
  assert.match(sistema, /Este número é de Fernanda Ferramenta Teste, cliente cadastrada/);
  assert.match(sistema, /contestação de dívida, assunto de processo, advogado ou justiça/);

  // 2) 2ª via: consulta, gera a cobrança no Asaas e manda o link; a equipe vê o recado.
  await chegar('Me manda a segunda via por favor');
  await espera(1300);
  m = await msgs(tel);
  assert.match(m.at(-1).texto, /Link de pagamento da parcela 1 \(Parcela vencida Fernanda.*https:\/\/sandbox\.asaas\.com\/i\/pay_\d+/);
  assert.ok(m.some((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 A IA enviou um Pix de "Parcela vencida Fernanda"')));
  assert.match(m.at(-1).texto, /já com multa e juros/, 'vencida: cobrança nova para hoje com multa e juros');
  const cobrou = (await recebidos()).filter((r) => r.caminho === '/asaas/payments' && r.corpo?.description === 'Parcela vencida Fernanda').pop();
  assert.equal(cobrou.corpo.billingType, 'PIX');
  assert.ok(cobrou.corpo.value > 120 && cobrou.corpo.value < 130, 'a cobrança saiu no Asaas com multa e juros');

  // 3) Promessa dentro do prazo entra na Cobrança; fora do prazo é recusada e vai para a equipe.
  await chegar(`Eu pago dia ${dia(5)}`);
  await espera();
  m = await msgs(tel);
  assert.match(m.at(-1).texto, /Promessa anotada: R\$\s120,00 até/);
  assert.ok(m.some((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 A IA registrou promessa de pagamento: R$')));
  const ficha = await ok('GET', `/cobranca/devedores/${dev.id}`).catch(() => null);
  if (ficha) assert.ok(JSON.stringify(ficha).includes('Promessa registrada pela IA no WhatsApp'));
  await chegar(`Na verdade eu pago dia ${dia(40)}`);
  await espera();
  m = await msgs(tel);
  assert.match(m.filter((x) => x.direcao === 'saida').at(-1).texto, /A promessa pode ser no máximo até/);
  assert.match(m.filter((x) => x.direcao === 'interna').at(-1).texto, /A IA passou esta conversa para a equipe/);

  // 4) Número sem cadastro: estoque e candidatura funcionam; pagamento não é oferecido.
  const tel2 = '5527988776602';
  const chegar2 = chegarDe(tel2);
  const prod = await ok('POST', '/produtos', { referencia: 'FER-ARG', descricao: 'Argola ferramenta dourada', preco: 8990, cor: 'Dourado', exibeCatalogo: true });
  await chegar2('Vocês tem argola ferramenta em estoque?');
  await espera();
  m = await msgs(tel2);
  assert.match(m.at(-1).texto, /Argola ferramenta dourada \(Dourado\), ref\. FER-ARG: R\$\s89,90 · sem estoque no momento/);
  const sistema2 = sys((await recebidos()).filter((r) => r.caminho === '/claude/v1/messages' && sys(r.corpo.system).includes('FERRAMENTAS:')).pop().corpo.system);
  assert.ok(!sistema2.includes('"segunda_via"') && sistema2.includes('não está ligado a um cadastro: assuntos de pagamento'), 'sem cadastro, não há ferramenta de pagamento');
  await chegar2('Quero me candidatar: meu nome é Carla Candidata Teste, moro em Serra/ES');
  await espera(1200);
  m = await msgs(tel2);
  assert.match(m.at(-1).texto, /Candidatura nº \d+ registrada/);
  const cands = await ok('GET', '/crm/candidaturas');
  const cand = (cands.itens ?? cands).find((x) => x.nome === 'Carla Candidata Teste');
  assert.deepEqual([cand.cidade, cand.uf, cand.telefone, cand.modeloInteresse], ['Serra', 'ES', '27988776602', 'consignado']);
  // De novo: atualiza a mesma, não duplica.
  await chegar2('Quero me candidatar: meu nome é Carla Candidata Teste, moro em Vitória/ES');
  await espera(1200);
  const cands2 = await ok('GET', '/crm/candidaturas');
  assert.equal((cands2.itens ?? cands2).filter((x) => x.nome === 'Carla Candidata Teste').length, 1);

  // 5) Ferramenta em laço: no máximo 3 usos por resposta, depois vai para a equipe.
  const tel3 = '5527988776603';
  await chegarDe(tel3)('teste de ferramenta infinita');
  await espera(1300);
  m = await msgs(tel3);
  assert.match(m.filter((x) => x.direcao === 'interna').at(-1).texto, /A IA usou ferramentas demais/);

  // 5b) Funil pelo assunto, em número sem funil: a IA cria o card no Recrutamento ("Primeiro contato"), escreve o
  // resumo da triagem no histórico, e muda de funil quando o assunto muda. O pré-cadastro leva o card a "Entrevista".
  {
    const tel5 = '5527988776605';
    const chegar5 = chegarDe(tel5);
    const cardDe = async () => (await ok('GET', `/crm/leads?busca=988776605`)).filter((l) => l.status === 'aberto');
    const funis = await ok('GET', '/crm/funis');
    const rec = funis.find((f) => f.tipo === 'recrutamento');
    const cli = funis.find((f) => f.tipo === 'clientes');
    assert.equal((await cardDe()).length, 0, 'número sem funil de entrada: ainda sem card');
    await chegar5('Oi, quero ser consultora de vocês');
    await espera(1300);
    let cards = await cardDe();
    assert.equal(cards.length, 1);
    assert.deepEqual([cards[0].funilId, cards[0].etapaId], [rec.id, rec.etapas.find((e) => e.chave === 'contato').id]);
    assert.ok((await msgs(tel5)).some((x) => x.direcao === 'interna' && x.texto.startsWith('🤖 Card: card criado no funil "Recrutamento de revendedoras"')));
    await chegar5('Pode ser, triagem pronta');
    await espera(1300);
    let det = await ok('GET', `/crm/leads/${cards[0].id}`);
    assert.ok(det.eventos.some((e) => e.tipo === 'ia' && e.texto.includes('Trabalho atual: manicure')), 'resumo da triagem no histórico do card');
    // Mudou de assunto: o mesmo card vai para Clientes da loja (não duplica).
    await chegar5('Na verdade quero comprar uma pulseira');
    await espera(1300);
    cards = await cardDe();
    assert.deepEqual([cards.length, cards[0].funilId, cards[0].etapaId], [1, cli.id, cli.etapas[0].id]);
    det = await ok('GET', `/crm/leads/${cards[0].id}`);
    assert.ok(det.eventos.some((e) => e.tipo === 'etapa' && e.texto.startsWith('Mudou do funil "Recrutamento de revendedoras" para "Clientes da loja"')));
    // Pré-cadastro enviado (formulário de candidata): o card da conversa volta ao Recrutamento, ligado à candidatura, em "Entrevista", com as respostas.
    const form = await ok('POST', '/formularios', { titulo: 'Pré-cadastro funil IA', acao: 'candidata', campos: [{ id: 'n', tipo: 'texto', rotulo: 'Nome completo', obrigatorio: true, papel: 'nome' }, { id: 't', tipo: 'telefone', rotulo: 'WhatsApp', obrigatorio: true, papel: 'telefone' }, { id: 'tr', tipo: 'texto', rotulo: 'Trabalho atual', obrigatorio: false }] });
    await ok('POST', `/publico/formularios/${form.slug}`, { respostas: { n: 'Bia Funil Teste', t: '(27) 98877-6605', tr: 'Manicure' }, origem: {} });
    cards = await cardDe();
    assert.equal(cards.length, 1, 'não nasce outro card');
    assert.deepEqual([cards[0].funilId, cards[0].etapaId], [rec.id, rec.etapas.find((e) => e.chave === 'entrevista').id]);
    det = await ok('GET', `/crm/leads/${cards[0].id}`);
    assert.ok(det.eventos.some((e) => e.texto.includes('Respondeu o formulário "Pré-cadastro funil IA"') && e.texto.includes('Trabalho atual: Manicure')));
    assert.ok(det.candidaturaId, 'card ligado à candidatura');
    // "Preenchido": a IA sai do formato, é corrigida sozinha e responde (não passa para a equipe).
    await chegar5('Preenchido');
    await espera(1500);
    let m5 = await msgs(tel5);
    assert.equal(m5.filter((x) => x.direcao === 'saida').at(-1).texto, 'Recebi seu pré-cadastro, obrigada!');
    assert.ok(!m5.some((x) => x.direcao === 'interna' && /fora do formato/.test(x.texto)));
    // Várias partes: cada uma sai como um balão (mesmo com quebra de linha crua no JSON).
    await chegar5('Me manda em balões');
    await espera(1500);
    m5 = await msgs(tel5);
    assert.deepEqual(m5.filter((x) => x.direcao === 'saida').slice(-3).map((x) => x.texto), ['Primeira parte.', 'Segunda parte.', 'Terceira parte.']);
    // Link do pré-cadastro passado pela conversa de outra pessoa (ex.: o marido mandou para ela): a candidata
    // preenche com o próprio WhatsApp. Vale o card dela (pelo telefone), sem nascer um card novo no contato de quem passou o link.
    {
      const telEla = '5527988776607';
      const telEle = '5527988776608';
      await chegarDe(telEla)('Oi, quero ser consultora de vocês');
      await chegarDe(telEle)('Oi, quero ser consultora de vocês');
      await espera(1500);
      const de = async (t) => (await ok('GET', `/crm/leads?busca=${t.slice(-9)}`)).filter((l) => l.status === 'aberto');
      const [cardEla] = await de(telEla);
      const [cardEle] = await de(telEle);
      assert.ok(cardEla && cardEle);
      // Ele já preencheu o dele antes.
      await ok('POST', `/publico/formularios/${form.slug}`, { respostas: { n: 'Marido Teste', t: telEle.slice(2), tr: 'Pedreiro' }, origem: { l: cardEle.id } });
      // Ela preenche pelo link que estava na conversa dele.
      await ok('POST', `/publico/formularios/${form.slug}`, { respostas: { n: 'Esposa Teste Silva', t: telEla.slice(2), tr: 'Vendedora' }, origem: { l: cardEle.id } });
      const ela = await de(telEla);
      const ele = await de(telEle);
      assert.equal(ela.length, 1, 'ela continua com um card só');
      assert.equal(ele.length, 1, 'não nasce um card dela no contato dele');
      const detEla = await ok('GET', `/crm/leads/${ela[0].id}`);
      assert.ok(detEla.candidaturaId, 'o card dela ficou ligado à candidatura dela');
      assert.notEqual(detEla.candidaturaId, (await ok('GET', `/crm/leads/${ele[0].id}`)).candidaturaId);
      // O card dele não recebe as respostas nem os dados dela; só um aviso.
      const detEle = await ok('GET', `/crm/leads/${ele[0].id}`);
      assert.ok(!detEle.eventos.some((e) => e.texto.includes('Esposa Teste Silva') && e.texto.includes('Respondeu o formulário')), 'respostas dela não vão para o card dele');
      assert.ok(detEle.eventos.some((e) => e.texto.includes('Outra pessoa (Esposa Teste Silva')), 'card dele recebe o aviso');
      assert.ok(detEla.eventos.some((e) => e.texto.includes('Respondeu o formulário') && e.texto.includes('Esposa Teste Silva')), 'respostas no card dela');
    }
    await ok('DELETE', `/formularios/${form.id}`).catch(() => undefined);
  }

  // 6) Desligadas: a IA nem fica sabendo que existem.
  await ok('PUT', '/crm/ia-agente', { ...base, ferramentas: { segundaVia: false, promessa: false, promessaMaxDias: 10, estoque: false, candidatura: false, comprovante: false, acordo: false, fecharAcordo: false, card: false } });
  await chegarDe('5527988776604')('Oi, quanto eu devo?');
  await espera();
  const ultimo = sys((await recebidos()).filter((r) => r.caminho === '/claude/v1/messages').pop().corpo.system);
  assert.ok(!sys(ultimo).includes('FERRAMENTAS:'));
  assert.equal((await chamar('PUT', '/crm/ia-agente', { ...base, ferramentas: { segundaVia: true, promessa: true, promessaMaxDias: 400, estoque: true, candidatura: true } })).status, 400);

  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10, ferramentas: cfg.ferramentas });
  for (const e of ligados) await ok('PATCH', `/crm/ia-agentes/${e.id}`, { ativo: true });
  await ok('DELETE', `/produtos/${prod.id}`).catch(() => undefined);
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('minha mesa: conversa direta e em grupo, não lidas e aviso, tarefas com responsável, painel do setor', async () => {
  const admin = token;
  const grupos = await ok('GET', '/grupos');
  const fin = grupos.find((g) => g.nome === 'Financeiro');
  const novo = async (nome, email) => {
    token = admin;
    const u = await ok('POST', '/usuarios', { nome, email, grupoId: fin.id });
    token = (await ok('POST', '/auth/login', { email, senha: u.senhaProvisoria })).token;
    await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaDaMesa2026x' });
    return { id: u.id, token };
  };
  const ana = await novo('Ana Mesa Teste', 'ana.mesa@aritana.local');
  const bia = await novo('Bia Mesa Teste', 'bia.mesa@aritana.local');
  const eu = (await (token = admin, ok('GET', '/auth/eu'))).id;
  const como = (t) => { token = t; };
  const antes = new Date(Date.now() - 1000).toISOString();

  // Conversa direta: a mesma, de qualquer um dos dois lados.
  como(ana.token);
  assert.ok((await ok('GET', '/mesa/equipe')).some((p) => p.id === bia.id && p.setor === 'Financeiro'));
  const c = await ok('POST', '/mesa/conversas', { usuarioIds: [bia.id] });
  await ok('POST', `/mesa/conversas/${c.id}/mensagens`, { texto: 'Bia, o boleto da Maria já caiu?' });
  como(bia.token);
  assert.equal((await ok('POST', '/mesa/conversas', { usuarioIds: [ana.id] })).id, c.id, 'não abre uma segunda conversa com a mesma pessoa');
  let r = await ok('GET', `/mesa/resumo?desde=${encodeURIComponent(antes)}`);
  assert.equal(r.naoLidas, 1);
  assert.deepEqual([r.novas.mensagens[0].de, r.novas.mensagens[0].texto, r.novas.mensagens[0].conversaId], ['Ana Mesa Teste', 'Bia, o boleto da Maria já caiu?', c.id]);
  const lista = await ok('GET', '/mesa/conversas');
  assert.deepEqual([lista[0].nome, lista[0].naoLidas, lista[0].direta], ['Ana Mesa Teste', 1, true]);
  // Abrir marca como lida; a resposta chega para a Ana.
  assert.equal((await ok('GET', `/mesa/conversas/${c.id}/mensagens`)).mensagens.length, 1);
  assert.equal((await ok('GET', '/mesa/resumo')).naoLidas, 0);
  await ok('POST', `/mesa/conversas/${c.id}/mensagens`, { texto: 'Caiu hoje cedo.' });
  como(ana.token);
  assert.equal((await ok('GET', '/mesa/resumo')).naoLidas, 1);
  // Quem não participa não lê nem escreve.
  como(admin);
  assert.equal((await chamar('GET', `/mesa/conversas/${c.id}/mensagens`)).status, 404);
  assert.equal((await chamar('POST', `/mesa/conversas/${c.id}/mensagens`, { texto: 'intruso' })).status, 404);
  assert.ok(!(await ok('GET', '/mesa/conversas')).some((x) => x.id === c.id));
  // Grupo precisa de nome; todos os participantes recebem.
  assert.equal((await chamar('POST', '/mesa/conversas', { usuarioIds: [ana.id, bia.id] })).status, 400);
  const g = await ok('POST', '/mesa/conversas', { usuarioIds: [ana.id, bia.id], nome: 'Financeiro' });
  await ok('POST', `/mesa/conversas/${g.id}/mensagens`, { texto: 'Fechamento do mês é sexta.' });
  como(bia.token);
  const grupo = (await ok('GET', '/mesa/conversas')).find((x) => x.id === g.id);
  assert.deepEqual([grupo.nome, grupo.direta, grupo.naoLidas, grupo.participantes.length], ['Financeiro', false, 1, 3]);
  assert.equal((await chamar('POST', `/mesa/conversas/${g.id}/mensagens`, { texto: '   ' })).status, 400);

  // Tarefas: a gestão passa uma tarefa; a responsável é avisada, conclui, mas não muda o prazo.
  como(admin);
  const ontem = new Date(Date.now() - 3 * 3600_000 - 86400_000).toISOString().slice(0, 10);
  const t = await ok('POST', '/mesa/tarefas', { titulo: 'Conferir extrato do Asaas', responsavelId: bia.id, venceEm: ontem, prioridade: 'alta' });
  const minha = await ok('POST', '/mesa/tarefas', { titulo: 'Ligar para o contador' });
  assert.equal(minha.responsavelId, eu);
  assert.equal((await chamar('POST', '/mesa/tarefas', { titulo: 'x' })).status, 400);
  como(bia.token);
  r = await ok('GET', `/mesa/resumo?desde=${encodeURIComponent(antes)}`);
  assert.deepEqual([r.tarefasAbertas, r.tarefasAtrasadas, r.novas.tarefas[0].titulo], [1, 1, 'Conferir extrato do Asaas']);
  const dela = await ok('GET', '/mesa/tarefas');
  assert.deepEqual([dela.length, dela[0].atrasada, dela[0].prioridade, dela[0].criadoPorId], [1, true, 'alta', eu]);
  assert.equal((await chamar('PATCH', `/mesa/tarefas/${t.id}`, { venceEm: '2030-01-01' })).status, 403, 'quem recebeu a tarefa não muda o prazo');
  assert.equal((await chamar('PATCH', `/mesa/tarefas/${minha.id}`, { feita: true })).status, 403, 'tarefa de outra pessoa');
  assert.equal((await chamar('GET', '/mesa/tarefas?filtro=equipe')).status, 403);
  await ok('PATCH', `/mesa/tarefas/${t.id}`, { feita: true });
  assert.equal((await ok('GET', '/mesa/tarefas')).length, 0);
  assert.equal((await ok('GET', '/mesa/tarefas?feitas=1')).length, 1);
  como(admin);
  assert.ok((await ok('GET', '/mesa/tarefas?filtro=equipe')).some((x) => x.id === minha.id));
  assert.equal((await ok('GET', '/mesa/tarefas?filtro=criadas')).filter((x) => x.origem === 'mesa').length, 0, 'a que passei já foi feita');
  await ok('PATCH', `/mesa/tarefas/${t.id}`, { feita: false, venceEm: '2030-01-01', responsavelId: ana.id });
  assert.equal((await ok('GET', '/mesa/tarefas?filtro=criadas')).find((x) => x.origem === 'mesa').responsavel, 'Ana Mesa Teste');
  // As tarefas dos cards do CRM aparecem junto, com o card e o tema; a da equipe toda inclui as de outras pessoas.
  {
    const [funil] = await ok('GET', '/crm/funis');
    const card = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Lead Tarefa Mesa', telefone: '27999887766', titulo: 'Card da tarefa na mesa' });
    const ct = await ok('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Retornar sobre a maleta', venceEm: new Date(Date.now() - 3600_000).toISOString(), responsavelId: ana.id, tema: 'Acompanhar' });
    const equipe = await ok('GET', '/mesa/tarefas?filtro=equipe');
    const achada = equipe.find((x) => x.id === ct.id);
    assert.deepEqual([achada?.origem, achada?.card, achada?.tema, achada?.atrasada, achada?.responsavel, achada?.leadId], ['crm', 'Card da tarefa na mesa', 'Acompanhar', true, 'Ana Mesa Teste', card.id]);
    assert.ok((await ok('GET', '/mesa/tarefas?filtro=criadas')).some((x) => x.id === ct.id), 'passei a tarefa do card para a Ana');
    const ind = (await ok('GET', '/mesa/painel')).indicadores;
    const atr = ind.find((i) => i.chave === 'tarefas_equipe_atrasadas');
    if (atr) assert.ok(atr.valor >= 1, 'conta as tarefas de cards atrasadas');
    await ok('PATCH', `/crm/tarefas/${ct.id}`, { feita: true });
    assert.ok(!(await ok('GET', '/mesa/tarefas?filtro=equipe')).some((x) => x.id === ct.id));
  }

  // Painel do setor: padrão pelos módulos da pessoa; a gestão escolhe o do setor.
  como(bia.token);
  let p = await ok('GET', '/mesa/painel');
  assert.equal(p.setor, 'Financeiro');
  assert.equal(p.personalizado, null);
  assert.ok(p.indicadores.some((i) => i.chave === 'receber_vencido') && !p.indicadores.some((i) => i.chave === 'crm_fila'), 'só indicadores dos módulos que ela vê');
  assert.equal(p.catalogo, undefined);
  assert.equal((await chamar('PUT', '/mesa/painel', { grupoId: fin.id, indicadores: ['receber_vencido'] })).status, 403);
  como(admin);
  assert.equal((await chamar('PUT', '/mesa/painel', { grupoId: fin.id, indicadores: ['nao_existe'] })).status, 400);
  await ok('PUT', '/mesa/painel', { grupoId: fin.id, indicadores: ['pagar_semana', 'receber_vencido', 'crm_fila'] });
  assert.ok((await ok('GET', '/mesa/painel')).setores.find((s) => s.id === fin.id).indicadores.includes('pagar_semana'));
  como(bia.token);
  p = await ok('GET', '/mesa/painel');
  assert.deepEqual([p.personalizado, p.indicadores.map((i) => i.chave)], ['setor', ['pagar_semana', 'receber_vencido']], 'o do CRM não aparece: ela não tem o módulo');
  assert.equal(typeof p.indicadores[1].valor, 'number');
  como(admin);
  await ok('PUT', '/mesa/painel', { grupoId: fin.id, indicadores: [] });
  // Todos os indicadores do catálogo rodam sem erro para quem tem acesso total.
  const todos = (await ok('GET', '/mesa/painel')).catalogo.map((x) => x.chave);
  const nomeDoMeuGrupo = (await ok('GET', '/auth/eu')).grupo;
  const meuGrupo = (await ok('GET', '/mesa/painel')).setores.find((s) => s.nome === nomeDoMeuGrupo) ?? null;
  if (meuGrupo) {
    for (let i = 0; i < todos.length; i += 12) {
      await ok('PUT', '/mesa/painel', { grupoId: meuGrupo.id, indicadores: todos.slice(i, i + 12) });
      assert.equal((await ok('GET', '/mesa/painel')).indicadores.length, todos.slice(i, i + 12).length);
    }
    await ok('PUT', '/mesa/painel', { grupoId: meuGrupo.id, indicadores: [] });
  }
});

test('aprendizado da IA: memória do cliente, revisão semanal com aprovação, correção no chat e lições nas instruções', async () => {
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const c = await ok('POST', '/crm/canais', { nome: 'Aprendizado IA', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const tel = '5527977665501';
  const chegar = (texto) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `APR${++n}` }, pushName: 'Paula Aprendiz', message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 900) => new Promise((r) => setTimeout(r, ms));
  const conversa = async () => (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel);
  const dados = async () => ok('GET', `/crm/conversas/${(await conversa()).id}/mensagens`);
  const cfg = await ok('GET', '/crm/ia-agente');
  assert.equal(cfg.memoriaClientes, true);
  const ligados = cfg.especialistas.filter((e) => e.ativo);
  for (const e of ligados) await ok('PATCH', `/crm/ia-agentes/${e.id}`, { ativo: false });
  const base = { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos semijoias.', maxRespostas: 30, nome: '', maxTransferencias: 2 };
  await ok('PUT', '/crm/ia-agente', base);
  const antes = (await ok('GET', '/crm/ia-licoes')).length;

  // A IA atende, não sabe o prazo de troca e passa para a equipe; ao passar, guarda a memória da pessoa.
  await chegar('Oi, boa tarde');
  await espera();
  await chegar('Qual o prazo de troca? Quero falar com atendente');
  await espera(1500);
  let d = await dados();
  assert.match(d.mensagens.filter((x) => x.direcao === 'interna').at(-1).texto, /A IA passou esta conversa para a equipe/);
  assert.equal(d.contato.memoriaIa, 'Perguntou sobre prazo de troca. Prefere falar com atendente.');
  const memoria = (await recebidos()).filter((r) => r.caminho === '/claude/v1/messages' && sys(r.corpo.system).includes('ficha de memória')).pop();
  assert.equal(memoria.corpo.model, 'claude-haiku-5-5', 'a memória usa o modelo barato');
  assert.match(sys(memoria.corpo.system), /NÃO guarde: saúde/);

  // Uma pessoa responde. A revisão da semana transforma isso em sugestão, que só vale depois de aprovada.
  const cv = await conversa();
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Oi Paula! O prazo de troca é de 30 dias, com a nota.' });
  const rev = await ok('POST', '/crm/ia-licoes/revisar');
  assert.ok(rev.conversas >= 1);
  assert.equal(rev.sugestoes, 1, 'a lição curta demais é descartada');
  assert.equal((await ok('POST', '/crm/ia-licoes/revisar')).sugestoes, 0, 'não repete a mesma sugestão');
  let licoes = await ok('GET', '/crm/ia-licoes?status=pendente');
  const sugerida = licoes.find((l) => l.quando === 'O cliente pergunta qual é o prazo de troca');
  assert.deepEqual([sugerida.origem, sugerida.status], ['semanal', 'pendente']);

  // Correção no chat, por quem é da gestão: já vale. Por quem só atende, fica pendente.
  const daIa = d.mensagens.find((x) => x.direcao === 'saida' && x.ia);
  const p = await ok('GET', `/crm/mensagens/${daIa.id}/pergunta`);
  assert.equal(p.pergunta, 'Oi, boa tarde');
  const corrigida = await ok('POST', '/crm/ia-licoes', { mensagemId: daIa.id, quando: 'O cliente só cumprimenta', resposta: 'Cumprimente de volta e pergunte se procura uma peça ou quer revender.' });
  assert.deepEqual([corrigida.status, corrigida.origem], ['ativa', 'correcao']);
  assert.equal((await chamar('POST', '/crm/ia-licoes', { quando: 'curto', resposta: 'x' })).status, 400);

  // Pendente não entra nas instruções; aprovada entra, junto com a memória da pessoa.
  await ok('POST', `/crm/conversas/${cv.id}/ia`, { ativa: true });
  await chegar('Voltei, pode me ajudar?');
  await espera();
  const sistema = () => recebidos().then((r) => sys(r.filter((x) => x.caminho === '/claude/v1/messages' && sys(x.corpo.system).includes('"passar"')).pop().corpo.system));
  let s1 = await sistema();
  assert.match(s1, /O QUE A EQUIPE JÁ TE ENSINOU[\s\S]*Quando: O cliente só cumprimenta\n  Faça: Cumprimente de volta/);
  assert.ok(!s1.includes('prazo de troca é de 30 dias'), 'sugestão pendente ainda não vale');
  assert.match(s1, /O QUE VOCÊ LEMBRA DESTA PESSOA[^\n]*Perguntou sobre prazo de troca/);
  await ok('PATCH', `/crm/ia-licoes/${sugerida.id}`, { status: 'ativa', resposta: 'O prazo de troca é de 30 dias, com a nota fiscal.' });
  // A equipe apaga a memória e desliga o recurso: some das instruções.
  await ok('PATCH', `/crm/contatos/${cv.contatoId}`, { memoriaIa: null });
  await ok('PUT', '/crm/ia-agente', { ...base, memoriaClientes: false });
  await chegar('E a troca, como é?');
  await espera();
  s1 = await sistema();
  assert.match(s1, /Faça: O prazo de troca é de 30 dias, com a nota fiscal\./);
  assert.ok(!s1.includes('O QUE VOCÊ LEMBRA DESTA PESSOA'));
  d = await dados();
  assert.equal(d.contato.memoriaIa, null, 'com a memória desligada, nada é guardado');

  // Limpeza.
  licoes = await ok('GET', '/crm/ia-licoes');
  assert.equal(licoes.length, antes + 2);
  for (const l of [sugerida, corrigida]) await ok('DELETE', `/crm/ia-licoes/${l.id}`);
  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10, memoriaClientes: true });
  for (const e of ligados) await ok('PATCH', `/crm/ia-agentes/${e.id}`, { ativo: true });
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('scorecard: indicadores por todos/setor/pessoa, conta automática, acertos e erros, fechar com bônus, ninguém avalia a si mesmo', async () => {
  const admin = token;
  const grupos = await ok('GET', '/grupos');
  const fin = grupos.find((g) => g.nome === 'Financeiro');
  const ger = grupos.find((g) => g.nome.startsWith('Gerência'));
  assert.ok(ger.permissoes.scorecard?.includes('editar'), 'a gerência avalia');
  const novo = async (nome, email, grupoId) => {
    token = admin;
    const u = await ok('POST', '/usuarios', { nome, email, grupoId });
    token = (await ok('POST', '/auth/login', { email, senha: u.senhaProvisoria })).token;
    await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaDoScore2026x' });
    return { id: u.id, token };
  };
  const rita = await novo('Rita Score Teste', 'rita.score@aritana.local', fin.id);
  const gil = await novo('Gil Gerente Score', 'gil.score@aritana.local', ger.id);
  const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

  // Funcionária comum não entra no scorecard.
  token = rita.token;
  assert.equal((await chamar('GET', `/scorecard/mes?mes=${mes}`)).status, 403);
  assert.deepEqual((await ok('GET', '/scorecard/minhas')).avaliacoes, []);

  // A gestão monta as regras e os indicadores.
  token = admin;
  const r0 = await ok('GET', '/scorecard/regras');
  assert.ok(r0.fontes.some((f) => f.chave === 'tarefas_no_prazo') && r0.setores.some((s) => s.id === fin.id));
  await ok('PUT', '/scorecard/regras', { ...r0.regras, bonusPadrao: 30000, bonusPorSetor: { [fin.id]: 50000 }, faixas: [{ notaMinima: 90, percentual: 100 }, { notaMinima: 70, percentual: 50 }] });
  assert.equal((await chamar('PUT', '/scorecard/regras', { ...r0.regras, teto: 50 })).status, 400);
  const geral = await ok('POST', '/scorecard/indicadores', { nome: 'Tarefas no prazo (teste score)', perspectiva: 'processos', fonte: 'tarefas_no_prazo', unidade: 'percentual', meta: 100, sentido: 'maior', peso: 1 });
  const setor = await ok('POST', '/scorecard/indicadores', { nome: 'Baixas conferidas (teste score)', perspectiva: 'financeira', meta: 200, peso: 3, grupoId: fin.id });
  const outroSetor = await ok('POST', '/scorecard/indicadores', { nome: 'Indicador da loja (teste score)', meta: 10, peso: 1, grupoId: grupos.find((g) => g.nome === 'Loja').id });
  const dela = await ok('POST', '/scorecard/indicadores', { nome: 'Erros de lançamento (teste score)', perspectiva: 'aprendizado', meta: 2, sentido: 'menor', peso: 1, usuarioId: rita.id });
  assert.equal((await chamar('POST', '/scorecard/indicadores', { nome: 'x', meta: 1, peso: 1 })).status, 400);
  assert.equal((await chamar('POST', '/scorecard/indicadores', { nome: 'Os dois', meta: 1, peso: 1, grupoId: fin.id, usuarioId: rita.id })).status, 400);
  assert.equal((await chamar('POST', '/scorecard/indicadores', { nome: 'Fonte errada', meta: 1, peso: 1, fonte: 'nao_existe' })).status, 400);

  // Conta automática: 2 tarefas com prazo no mês, 1 feita no prazo → 50%.
  const t1 = await ok('POST', '/mesa/tarefas', { titulo: 'Tarefa score 1', responsavelId: rita.id, venceEm: hoje });
  await ok('POST', '/mesa/tarefas', { titulo: 'Tarefa score 2', responsavelId: rita.id, venceEm: hoje });
  token = rita.token;
  await ok('PATCH', `/mesa/tarefas/${t1.id}`, { feita: true });

  token = gil.token;
  let av = await ok('GET', `/scorecard/avaliacao?usuarioId=${rita.id}&mes=${mes}`);
  assert.deepEqual(av.indicadores.map((i) => i.nome).sort(), ['Baixas conferidas (teste score)', 'Erros de lançamento (teste score)', 'Tarefas no prazo (teste score)'], 'o da loja não vale para ela');
  const auto = av.indicadores.find((i) => i.indicadorId === geral.id);
  assert.deepEqual([auto.automatico, auto.resultado, auto.nota], [50, 50, 50]);
  assert.equal(av.bonusCheio, 50000, 'bônus do setor');

  // Acertos e erros (ninguém registra o próprio).
  await ok('POST', '/scorecard/ocorrencias', { usuarioId: rita.id, data: hoje, tipo: 'acerto', pontos: 6, descricao: 'Achou um boleto pago em duplicidade.' });
  const erro = await ok('POST', '/scorecard/ocorrencias', { usuarioId: rita.id, data: hoje, tipo: 'erro', pontos: 2, descricao: 'Baixou um título no cliente errado.' });
  assert.equal((await chamar('POST', '/scorecard/ocorrencias', { usuarioId: gil.id, data: hoje, tipo: 'acerto', pontos: 5, descricao: 'Eu mesmo me elogiando.' })).status, 403);
  assert.equal((await chamar('POST', '/scorecard/ocorrencias', { usuarioId: rita.id, data: '2099-01-01', tipo: 'acerto', pontos: 5, descricao: 'No futuro.' })).status, 400);

  // Lança os resultados: baixas 180 de 200 (90, peso 3); erros 1 com meta até 2 (100); tarefas 50 (automático).
  av = await ok('PUT', '/scorecard/avaliacao', { usuarioId: rita.id, mes, observacao: 'Bom mês.', resultados: [{ indicadorId: setor.id, resultado: 180, comentario: 'Conferido no extrato' }, { indicadorId: dela.id, resultado: 1 }] });
  // (90×3 + 100×1 + 50×1) / 5 = 84; +6 −2 = 88 → faixa de 70 → 50% de R$ 500
  assert.deepEqual([av.conta.notaIndicadores, av.conta.ajuste, av.conta.notaFinal, av.conta.percentualBonus, av.conta.bonus], [84, 4, 88, 50, 25000]);
  assert.equal(av.avaliacao.status, 'aberta');
  const lista = await ok('GET', `/scorecard/mes?mes=${mes}`);
  const linha = lista.itens.find((i) => i.usuarioId === rita.id);
  assert.deepEqual([linha.status, linha.nota, linha.bonus], ['aberta', 88, 25000]);
  assert.equal((await chamar('PUT', '/scorecard/avaliacao', { usuarioId: gil.id, mes, resultados: [] })).status, 403, 'ninguém avalia a si mesmo');
  assert.equal((await chamar('POST', '/scorecard/avaliacao/fechar', { usuarioId: gil.id, mes })).status, 403);

  // Fecha: a nota fica gravada; mudar o indicador ou as regras depois não altera a fechada.
  av = await ok('POST', '/scorecard/avaliacao/fechar', { usuarioId: rita.id, mes });
  assert.deepEqual([av.avaliacao.status, av.conta.notaFinal, av.conta.bonus], ['fechada', 88, 25000]);
  token = admin;
  await ok('PATCH', `/scorecard/indicadores/${setor.id}`, { meta: 1000 });
  await ok('PUT', '/scorecard/regras', { ...r0.regras, bonusPadrao: 0, bonusPorSetor: {} });
  token = gil.token;
  av = await ok('GET', `/scorecard/avaliacao?usuarioId=${rita.id}&mes=${mes}`);
  assert.deepEqual([av.conta.notaFinal, av.conta.bonus, av.indicadores.find((i) => i.indicadorId === setor.id).meta], [88, 25000, 200]);
  assert.equal((await chamar('PUT', '/scorecard/avaliacao', { usuarioId: rita.id, mes, resultados: [] })).status, 400, 'fechada não muda');
  assert.equal((await chamar('DELETE', `/scorecard/ocorrencias/${erro.id}`)).status, 400);
  assert.equal((await ok('GET', `/scorecard/mes?mes=${mes}`)).totalBonus >= 25000, true);

  // Ela vê a própria avaliação fechada na Minha mesa.
  token = rita.token;
  const minhas = await ok('GET', '/scorecard/minhas');
  assert.equal(minhas.avaliacoes[0].nota, 88);
  assert.equal(minhas.avaliacoes[0].indicadores.length, 3);
  assert.equal(minhas.avaliacoes[0].ocorrencias.length, 2);
  assert.equal(minhas.avaliacoes[0].observacao, 'Bom mês.');

  // Reabrir recalcula com as regras atuais.
  token = gil.token;
  av = await ok('POST', '/scorecard/avaliacao/reabrir', { usuarioId: rita.id, mes });
  assert.equal(av.avaliacao.status, 'aberta');
  assert.equal(av.conta.bonus, 0, 'sem bônus configurado agora');
  await ok('DELETE', `/scorecard/ocorrencias/${erro.id}`);

  // Limpeza.
  token = admin;
  for (const i of [geral, setor, outroSetor, dela]) await ok('DELETE', `/scorecard/indicadores/${i.id}`);
  await ok('PUT', '/scorecard/regras', r0.regras);
});

test('minha mesa: anexos só para quem participa, painel por pessoa; modelo do aditivo de cobrança instalado', async () => {
  const admin = token;
  const fin = (await ok('GET', '/grupos')).find((g) => g.nome === 'Financeiro');
  const u = await ok('POST', '/usuarios', { nome: 'Caio Anexo Teste', email: 'caio.anexo@aritana.local', grupoId: fin.id });
  token = (await ok('POST', '/auth/login', { email: 'caio.anexo@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaDoAnexo2026x' });
  const caio = token;
  token = admin;
  const eu = (await ok('GET', '/auth/eu')).id;
  const c = await ok('POST', '/mesa/conversas', { usuarioIds: [u.id] });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const m = await ok('POST', `/mesa/conversas/${c.id}/mensagens`, { anexo: { nome: 'comprovante.png', mime: 'image/png', base64: `data:image/png;base64,${png}` } });
  assert.deepEqual([m.texto, m.anexoNome, m.anexoMime, m.anexoTamanho], ['', 'comprovante.png', 'image/png', 70]);
  assert.equal((await chamar('POST', `/mesa/conversas/${c.id}/mensagens`, {})).status, 400);
  assert.equal((await chamar('POST', `/mesa/conversas/${c.id}/mensagens`, { anexo: { nome: 'pagina.html', mime: 'text/html', base64: Buffer.from('<script>alert(1)</script>').toString('base64') } })).status, 400, 'html não entra');
  token = caio;
  assert.equal((await ok('GET', '/mesa/conversas'))[0].ultima, '📎 comprovante.png');
  const r = await fetch(`${API}/mesa/anexos/${m.id}`, { headers: { authorization: `Bearer ${caio}` } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await r.arrayBuffer()).toString('base64'), png);
  // Quem não participa não baixa.
  const outro = await ok('POST', '/mesa/conversas', { usuarioIds: [eu] });
  assert.ok(outro.id);
  token = admin;
  const g = await ok('POST', '/mesa/conversas', { usuarioIds: [u.id], nome: 'Só eu e Caio' });
  const m2 = await ok('POST', `/mesa/conversas/${g.id}/mensagens`, { texto: 'segue', anexo: { nome: 'lista.csv', mime: 'text/csv', base64: Buffer.from('a;b\n1;2').toString('base64') } });
  const intruso = await ok('POST', '/usuarios', { nome: 'Intruso Anexo', email: 'intruso.anexo@aritana.local', grupoId: fin.id });
  const tokIntruso = (await ok('POST', '/auth/login', { email: 'intruso.anexo@aritana.local', senha: intruso.senhaProvisoria })).token;
  const r2 = await fetch(`${API}/mesa/anexos/${m2.id}`, { headers: { authorization: `Bearer ${tokIntruso}` } });
  assert.ok([403, 404].includes(r2.status), `intruso recebeu ${r2.status}`);
  const r3 = await fetch(`${API}/mesa/anexos/${m2.id}`, { headers: { authorization: `Bearer ${caio}` } });
  assert.equal(r3.headers.get('content-type'), 'application/octet-stream', 'o que não abre na tela vem como download');
  assert.match(r3.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''lista\.csv/);

  // Painel por pessoa vale mais que o do setor; vazio volta ao do setor.
  await ok('PUT', '/mesa/painel', { grupoId: fin.id, indicadores: ['receber_vencido'] });
  await ok('PUT', '/mesa/painel', { usuarioId: u.id, indicadores: ['pagar_semana', 'recebido_mes'] });
  assert.equal((await chamar('PUT', '/mesa/painel', { grupoId: fin.id, usuarioId: u.id, indicadores: [] })).status, 400);
  assert.ok((await ok('GET', '/mesa/painel')).pessoas.find((p) => p.id === u.id).indicadores.includes('pagar_semana'));
  token = caio;
  let p = await ok('GET', '/mesa/painel');
  assert.deepEqual([p.personalizado, p.indicadores.map((i) => i.chave)], ['pessoa', ['pagar_semana', 'recebido_mes']]);
  token = admin;
  await ok('PUT', '/mesa/painel', { usuarioId: u.id, indicadores: [] });
  token = caio;
  p = await ok('GET', '/mesa/painel');
  assert.deepEqual([p.personalizado, p.indicadores.map((i) => i.chave)], ['setor', ['receber_vencido']]);
  token = admin;
  await ok('PUT', '/mesa/painel', { grupoId: fin.id, indicadores: [] });

  // O modelo do aditivo de cobrança veio instalado (provisório) e abre exceção na cláusula 10ª.
  const modelos = await ok('GET', '/documentos/modelos');
  const aditivo = (modelos.itens ?? modelos).find((x) => x.tipo === 'aditivo' && x.titulo.startsWith('Aditivo: serviço de cobrança'));
  assert.ok(aditivo, 'aditivo instalado');
  assert.match(aditivo.conteudo, /^MODELO PROVISÓRIO/);
  assert.match(aditivo.conteudo, /A Cláusula 10ª do contrato passa a vigorar acrescida/);
  assert.match(aditivo.conteudo, /\{\{nome\}\}/);
});

test('indique e ganhe: link de cada um (equipe e consultora), convite, aprovação, prêmio no 1º pagamento, equipe com outro valor, cancelar e ligar à mão', async () => {
  const admin = token;
  const cpfDe = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  let ip = 0;
  const candidatar = async (corpo) => {
    const r = await fetch(`${API}/publico/candidaturas`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.77.0.${++ip}` }, body: JSON.stringify({ cidade: 'Serra', uf: 'ES', modeloInteresse: 'consignado', consentimentoLgpd: true, ...corpo }) });
    assert.equal(r.status, 201, JSON.stringify(await r.clone().json().catch(() => ({}))));
  };
  const candidataPor = async (nome) => { const c = (await ok('GET', '/crm/candidaturas')).find((x) => x.nome === nome); return ok('GET', `/crm/candidaturas/${c.id}`); };
  const regras0 = await ok('GET', '/indicacoes/regras');
  assert.deepEqual([regras0.ativo, regras0.valor, regras0.valorEquipe], [true, 5000, null]);

  // Equipe: link na Minha mesa, sempre o mesmo código.
  const meu = await ok('GET', '/indicacoes/meu');
  assert.match(meu.link, new RegExp(`/i/${meu.codigo}$`));
  assert.equal((await ok('GET', '/indicacoes/meu')).codigo, meu.codigo);
  assert.equal(meu.premio, 5000);

  // Consultora: link no portal.
  const rosa = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Rosa Indicadora Teste', documento: cpfDe(771000099), telefone1: '27997710099', email: 'rosa.indicadora@exemplo.com', cidade: 'Serra', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 100000 });
  const acesso = await ok('POST', `/portal/gerar-link/${rosa.id}`, {});
  token = '';
  const portal = (await ok('POST', `/portal/link/${acesso.token}`, {})).token;
  token = portal;
  const daRep = await ok('GET', '/portal/indicacoes');
  assert.notEqual(daRep.codigo, meu.codigo);
  assert.equal((await chamar('GET', '/indicacoes/meu')).status, 401, 'token do portal não abre a área da equipe');

  // Convite público mostra só o primeiro nome.
  token = '';
  assert.deepEqual(await ok('GET', `/publico/indicacao/${daRep.codigo.toLowerCase()}`), { nome: 'Rosa' });
  assert.equal((await chamar('GET', '/publico/indicacao/NAOEXISTE')).status, 404);

  // Candidata pelo link da consultora; a própria consultora tentando se indicar não conta.
  await candidatar({ nome: 'Ivone Indicada Teste', telefone: '(27) 99771-0001', cpf: cpfDe(771000011), origem: { ref: daRep.codigo, utm_source: 'indicacao' } });
  await candidatar({ nome: 'Ela Mesma Teste', telefone: '(27) 99771-0099', origem: { ref: daRep.codigo } });
  token = admin;
  let lista = await ok('GET', '/indicacoes');
  const iv = lista.itens.find((i) => i.indicada === 'Ivone Indicada Teste');
  assert.deepEqual([iv.status, iv.indicador, iv.indicadorTipo], ['candidata', 'Rosa Indicadora Teste', 'consultora']);
  assert.ok(!lista.itens.some((i) => i.indicada === 'Ela Mesma Teste'), 'ninguém indica a si mesmo');
  const cand = await candidataPor('Ivone Indicada Teste');
  assert.match(cand.indicadaPor, /Rosa Indicadora Teste \(link de indicação\)/);
  // Mandou o formulário de novo por outro link: continua a primeira indicação.
  token = '';
  await candidatar({ nome: 'Ivone Indicada Teste', telefone: '(27) 99771-0001', cpf: cpfDe(771000011), origem: { ref: meu.codigo } });
  token = admin;
  assert.equal((await ok('GET', '/indicacoes')).itens.filter((i) => i.indicada === 'Ivone Indicada Teste').length, 1);

  // Aprovada: espera o 1º pedido pago. Nada pago ainda, nada liberado.
  const { pessoaId: ivone } = await ok('POST', `/crm/candidaturas/${cand.id}/aprovar`, { modeloTrabalho: 'revenda' });
  assert.equal((await ok('GET', '/indicacoes?status=aprovada')).itens.find((i) => i.indicada === 'Ivone Indicada Teste').indicadaPessoaId, ivone);
  assert.equal((await ok('POST', '/indicacoes/verificar')).liberadas, 0);
  // Primeiro pagamento dela: o prêmio é liberado e vira conta a pagar para a consultora que indicou.
  const emp = (await ok('GET', '/empresas'))[0];
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: ivone, descricao: 'Primeira compra Ivone', valor: 30000, vencimento: new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10) });
  await ok('POST', `/financeiro/titulos/${t.id}/baixar`, {});
  assert.equal((await ok('POST', '/indicacoes/verificar')).liberadas, 1);
  assert.equal((await ok('POST', '/indicacoes/verificar')).liberadas, 0, 'não libera duas vezes');
  lista = await ok('GET', '/indicacoes');
  const liberada = lista.itens.find((i) => i.indicada === 'Ivone Indicada Teste');
  assert.deepEqual([liberada.status, liberada.valor], ['liberada', 5000]);
  assert.match(liberada.motivoLiberacao, /Primeira compra Ivone/);
  const premios = await ok('GET', `/financeiro/titulos?tipo=pagar&pessoaId=${rosa.id}`);
  const premio = (premios.itens ?? premios).find((x) => x.id === liberada.tituloId);
  assert.deepEqual([premio.valor, premio.status, premio.descricao], [5000, 'aberto', 'Prêmio por indicação · Rosa Indicadora Teste indicou Ivone Indicada Teste']);
  // A consultora vê no portal: só o primeiro nome e a cidade.
  token = portal;
  const vis = await ok('GET', '/portal/indicacoes');
  assert.deepEqual([vis.itens[0].nome, vis.itens[0].cidade, vis.itens[0].status, vis.totais.aReceber], ['Ivone', 'Serra/ES', 'liberada', 5000]);
  assert.ok(!JSON.stringify(vis).includes('Indicada Teste'), 'sem o nome completo da indicada');
  // Pago o prêmio, aparece como pago.
  token = admin;
  await ok('POST', `/financeiro/titulos/${premio.id}/baixar`, {});
  token = portal;
  assert.equal((await ok('GET', '/portal/indicacoes')).totais.recebido, 5000);

  // Equipe com outro valor (afiliada: vale o primeiro pedido pelo link faturado, ou um pagamento).
  token = admin;
  await ok('PUT', '/indicacoes/regras', { ...regras0, valorEquipe: 3000 });
  assert.equal((await chamar('PUT', '/indicacoes/regras', { ...regras0, validadeDias: 1 })).status, 400);
  token = '';
  await candidatar({ nome: 'Joana Da Equipe Teste', telefone: '(27) 99771-0002', cpf: cpfDe(771000022), origem: { ref: meu.codigo } });
  token = admin;
  const c2 = await candidataPor('Joana Da Equipe Teste');
  const { pessoaId: joana } = await ok('POST', `/crm/candidaturas/${c2.id}/aprovar`, { modeloTrabalho: 'consignado' });
  const [t2] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: joana, descricao: 'Acerto Joana', valor: 10000, vencimento: new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10) });
  await ok('POST', `/financeiro/titulos/${t2.id}/baixar`, {});
  await ok('POST', '/indicacoes/verificar');
  const daEquipe = (await ok('GET', '/indicacoes')).itens.find((i) => i.indicada === 'Joana Da Equipe Teste');
  assert.deepEqual([daEquipe.status, daEquipe.valor, daEquipe.indicadorTipo], ['liberada', 3000, 'equipe']);
  assert.equal((await ok('GET', '/indicacoes/meu')).totais.aReceber, 3000);

  // Cancelar: o prêmio em aberto é cancelado no Financeiro.
  await ok('POST', `/indicacoes/${daEquipe.id}/cancelar`, { motivo: 'Cadastro duplicado de teste' });
  const todos = await ok('GET', `/financeiro/titulos?tipo=pagar&aba=todos&busca=${encodeURIComponent('Prêmio por indicação')}`);
  assert.equal((todos.itens ?? todos).find((x) => x.id === daEquipe.tituloId).status, 'cancelado');
  assert.equal((await chamar('POST', `/indicacoes/${liberada.id}/cancelar`, { motivo: 'Tentando cancelar pago' })).status, 400, 'prêmio já pago não cancela');

  // Ligar à mão (indicação feita de boca) e recusa.
  const solta = await ok('POST', '/crm/candidaturas', { nome: 'Kátia Sem Link Teste', telefone: '(27) 99771-0003', cidade: 'Vitória', uf: 'ES', modeloInteresse: 'afiliado' });
  await ok('POST', '/indicacoes/ligar', { candidaturaId: solta.id, codigo: daRep.codigo });
  assert.equal((await chamar('POST', '/indicacoes/ligar', { candidaturaId: solta.id, codigo: meu.codigo })).status, 400);
  await ok('PATCH', `/crm/candidaturas/${solta.id}`, { etapa: 'recusada', motivoRecusa: 'Sem perfil' });
  assert.equal((await ok('GET', '/indicacoes')).itens.find((i) => i.indicada === 'Kátia Sem Link Teste').status, 'recusada');
  // Desligado: o link para de registrar.
  await ok('PUT', '/indicacoes/regras', { ...regras0, ativo: false });
  token = '';
  assert.equal((await chamar('GET', `/publico/indicacao/${meu.codigo}`)).status, 404);
  await candidatar({ nome: 'Luana Desligado Teste', telefone: '(27) 99771-0004', origem: { ref: meu.codigo } });
  token = admin;
  assert.ok(!(await ok('GET', '/indicacoes')).itens.some((i) => i.indicada === 'Luana Desligado Teste'));
  await ok('PUT', '/indicacoes/regras', regras0);
});

test('importar histórico do WhatsApp: com o número conectado importa direto; "pedir de novo" desconecta e pede o QR; grava só o período, sem fila', async () => {
  const seg = (dias) => Math.floor(Date.now() / 1000) - dias * 86400 - 60;
  const dia = (dias) => new Date(Date.now() - 3 * 3600_000 - dias * 86400_000).toISOString().slice(0, 10);
  const reg = (id, tel, texto, dias, fromMe = false, extra = {}) => ({ key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe, id }, pushName: fromMe ? 'Loja' : 'Cliente Antiga Hist', message: { conversation: texto }, messageTimestamp: seg(dias), ...extra });
  const c = await ok('POST', '/crm/canais', { nome: 'Número do histórico', tipo: 'evolution' });
  const inst = c.config.instancia;
  assert.equal((await recebidos()).filter((r) => r.caminho === '/evo/instance/create' && r.corpo.instanceName === inst).pop().corpo.syncFullHistory, true, 'número novo já guarda o histórico ao conectar');
  assert.match((await chamar('POST', `/crm/canais/${c.id}/historico`, { de: dia(15), ate: dia(0) })).dados.mensagem, /Conecte o número/, 'desconectado não importa');
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(inst)}`);
  // Oficial e Z-API não importam; período inválido é recusado.
  assert.equal((await chamar('POST', `/crm/canais/${c.id}/historico`, { de: dia(5), ate: dia(10) })).status, 400);
  assert.equal((await chamar('POST', `/crm/canais/${c.id}/historico`, { de: dia(5), ate: dia(-2) })).status, 400);
  // Conectado: importa direto (o servidor ainda não guardou nada desse período).
  const direto = await ok('POST', `/crm/canais/${c.id}/historico`, { de: dia(15), ate: dia(0) });
  assert.equal(direto.status, 'importando');
  let r0;
  for (let i = 0; i < 20 && (r0 = (await ok('GET', `/crm/canais/${c.id}/historico`))[0]).status === 'importando'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([r0.status, r0.mensagens], ['concluida', 0]);
  assert.match(r0.detalhe, /Pedir o histórico de novo/);
  assert.equal((await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json()).estado, 'open', 'importar direto não desconecta');
  // Faltou conversa: pede o histórico de novo ao WhatsApp, desconecta e espera o QR.
  const imp = await ok('POST', `/crm/canais/${c.id}/historico`, { de: dia(15), ate: dia(0), reconectar: true });
  assert.equal(imp.status, 'aguardando_qr');
  const ver = await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json();
  assert.deepEqual([ver.settings?.syncFullHistory, ver.estado], [true, 'close']);
  assert.equal((await chamar('POST', `/crm/canais/${c.id}/historico`, { de: dia(3), ate: dia(0) })).status, 400, 'uma importação por vez');
  await ok('POST', '/crm/importacoes/conferir');
  assert.equal((await ok('GET', `/crm/canais/${c.id}/historico`))[0].status, 'aguardando_qr', 'sem ler o QR, continua esperando');
  // Leu o QR: o celular manda o histórico (2 fora do período, 1 grupo, 4 dentro).
  await fetch(`${SIM}/__evo/historico?i=${encodeURIComponent(inst)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([
    reg('H1', '5527966610001', 'Oi, tem anel de prata?', 10),
    reg('H2', '5527966610001', 'Temos sim! Te mando fotos.', 10, true, { messageTimestamp: seg(10) + 30 }),
    reg('H3', '5527966610002', 'Quero ser revendedora', 4, false, { pushName: 'Outra Antiga Hist' }),
    reg('H4', '5527966610002', '', 4, false, { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'olha essa' } } }),
    reg('H5', '5527966610003', 'Mensagem velha demais', 40),
    reg('H6', '120363000000@g', 'grupo', 3, false, { key: { remoteJid: '120363000000@g.us', fromMe: false, id: 'H6' } }),
  ]) });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(inst)}`);
  // Uma mensagem velha chegando pelo webhook durante a sincronização não vai para a fila.
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create' && r.corpo.instanceName === inst).pop().corpo.webhook.url.replace('http://localhost:3100', '');
  await ok('POST', '/crm/importacoes/conferir'); // conectou → recebendo
  assert.equal((await ok('GET', `/crm/canais/${c.id}/historico`))[0].status, 'recebendo');
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', data: reg('H7', '5527966610004', 'mensagem antiga pelo webhook', 2) }) });
  await ok('POST', '/crm/importacoes/conferir'); // rodada 1
  await ok('POST', '/crm/importacoes/conferir'); // rodada 2 (última)
  const [fim] = await ok('GET', `/crm/canais/${c.id}/historico`);
  assert.equal(fim.status, 'concluida', JSON.stringify(fim));
  assert.equal(fim.mensagens, 4, 'só as 4 do período, sem grupo e sem repetir nas rodadas');
  const conversas = [...await ok('GET', '/crm/conversas?aba=resolvidas'), ...await ok('GET', '/crm/conversas?aba=fila')].filter((x) => x.canal === 'Número do histórico');
  const a = conversas.find((x) => x.telefone === '5527966610001');
  assert.ok(a, 'conversa importada');
  assert.ok(!(await ok('GET', '/crm/conversas?aba=fila')).some((x) => ['5527966610001', '5527966610002', '5527966610004'].includes(x.telefone)), 'nada do histórico foi para a fila');
  assert.ok(!conversas.some((x) => x.telefone === '5527966610003'), 'fora do período não entrou');
  const msgs = await ok('GET', `/crm/conversas/${a.id}/mensagens`);
  const lista = msgs.mensagens ?? msgs;
  assert.deepEqual(lista.map((m) => [m.direcao, m.texto]), [['entrada', 'Oi, tem anel de prata?'], ['saida', 'Temos sim! Te mando fotos.']]);
  const b = conversas.find((x) => x.telefone === '5527966610002');
  const fotos = (await ok('GET', `/crm/conversas/${b.id}/mensagens`));
  assert.ok((fotos.mensagens ?? fotos).some((m) => /olha essa \[foto do histórico\]/.test(m.texto ?? '')), 'mídia sem baixar vira aviso no texto');
  assert.ok(conversas.some((x) => x.telefone === '5527966610004'), 'a do webhook ficou no histórico');
  // De novo, direto: o servidor guardou o histórico; busca outro período sem QR e não repete o que já entrou.
  const d2 = await ok('POST', `/crm/canais/${c.id}/historico`, { de: dia(45), ate: dia(0) });
  assert.equal(d2.status, 'importando');
  let r2;
  for (let i = 0; i < 20 && (r2 = (await ok('GET', `/crm/canais/${c.id}/historico`))[0]).status === 'importando'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([r2.status, r2.mensagens], ['concluida', 1], 'só a de 40 dias era nova');
  assert.equal((await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json()).estado, 'open', 'não desconectou de novo');
  // Mensagens pararam de chegar com o número conectado: reaponta o webhook e reinicia a conexão, sem QR.
  await ok('POST', `/crm/canais/${c.id}/webhook`);
  const vr = await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json();
  assert.deepEqual([vr.reiniciada, vr.estado], [1, 'open']);
  // Cancelar uma que espera o QR (outro número).
  const c2 = await ok('POST', '/crm/canais', { nome: 'Número cancela hist', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c2.config.instancia)}`);
  const i2 = await ok('POST', `/crm/canais/${c2.id}/historico`, { de: dia(5), ate: dia(0), reconectar: true });
  assert.equal((await ok('POST', `/crm/importacoes/${i2.id}/cancelar`)).status, 'erro');
  await ok('DELETE', `/crm/canais/${c2.id}`);
});

test('transferir conversa: lista todos os usuários, dizendo quem não pode receber e por quê', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Número transferência', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create' && r.corpo.instanceName === c.config.instancia).pop().corpo.webhook.url.replace('http://localhost:3100', '');
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', data: { key: { remoteJid: '5527966620001@s.whatsapp.net', fromMe: false, id: 'TRF1' }, pushName: 'Cliente Transfere', message: { conversation: 'oi' }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const cv = (await ok('GET', '/crm/conversas?aba=fila')).find((x) => x.telefone === '5527966620001');
  const lista = await ok('GET', `/crm/conversas/${cv.id}/transferir-para`);
  const ativos = (await ok('GET', '/usuarios')).filter((u) => u.ativo);
  assert.equal(lista.length, ativos.length, 'todo usuário ativo aparece');
  const semCrm = lista.find((x) => !x.pode);
  assert.ok(semCrm, 'há quem não pode receber');
  assert.equal(semCrm.motivo, 'Sem acesso ao CRM');
  assert.equal((await chamar('POST', `/crm/conversas/${cv.id}/transferir`, { usuarioId: semCrm.id })).status, 400);
  const pode = lista.find((x) => x.pode);
  await ok('POST', `/crm/conversas/${cv.id}/transferir`, { usuarioId: pode.id });
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('respostas rápidas com foto, vídeo ou áudio', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
  const r = await ok('POST', '/crm/respostas', { atalho: 'catalogo-foto', texto: 'Olha o catálogo novo!', midia: { nome: 'catalogo.png', mime: 'image/png', base64: png } });
  assert.deepEqual([r.midiaMime, r.midiaNome], ['image/png', 'catalogo.png']);
  const so = await ok('POST', '/crm/respostas', { atalho: 'audio-boasvindas', midia: { nome: 'oi.ogg', mime: 'audio/ogg; codecs=opus', base64: Buffer.from('OggS-audio-de-teste').toString('base64') } });
  assert.deepEqual([so.texto, so.midiaMime], ['', 'audio/ogg']);
  const arq = await fetch(`${API}/crm/midia/${r.midia}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(arq.status, 200);
  assert.equal((await fetch(`${API}/crm/midia/${r.midia}`)).status, 401, 'a mídia só sai com login');
  assert.equal((await chamar('POST', '/crm/respostas', { atalho: 'vazia' })).status, 400, 'sem texto e sem mídia');
  assert.equal((await chamar('POST', '/crm/respostas', { atalho: 'pdf-nao', midia: { nome: 'a.pdf', mime: 'application/pdf', base64: png } })).status, 400, 'só foto, vídeo ou áudio');
  assert.equal((await chamar('POST', '/crm/respostas', { atalho: 'catalogo-foto', texto: 'de novo' })).status, 400, 'atalho repetido');
  const lista = await ok('GET', '/crm/respostas');
  assert.ok(lista.some((x) => x.atalho === 'catalogo-foto' && x.midia === r.midia));
  await ok('DELETE', `/crm/respostas/${r.id}`);
  await ok('DELETE', `/crm/respostas/${so.id}`);
});

test('tarefa com mensagem de WhatsApp: texto automático no horário, resposta rápida com foto por um clique, template', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Número das tarefas', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const funil = (await ok('GET', '/crm/funis'))[0];
  const card = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Marta Tarefa Zap', telefone: '27966630001' });
  const envios = async (tipo) => (await recebidos()).filter((r) => r.caminho === `/evo/message/${tipo}/${c.config.instancia}`);
  // Sem texto, resposta ou template: recusa.
  assert.equal((await chamar('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Sem mensagem', venceEm: new Date().toISOString(), mensagem: { tipo: 'texto', texto: '', canalId: c.id, envio: 'automatico' } })).status, 400);
  assert.equal((await chamar('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Sem resposta', venceEm: new Date().toISOString(), mensagem: { tipo: 'resposta', canalId: c.id, envio: 'lembrete' } })).status, 400);
  // 1) Texto automático: ainda não venceu → não manda; venceu → o motor manda sozinho e conclui a tarefa.
  const futura = await ok('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Lembrar do acerto', venceEm: new Date(Date.now() + 3600_000).toISOString(), mensagem: { tipo: 'texto', texto: 'Oi {{primeiro_nome}}, seu acerto é amanhã!', canalId: c.id, envio: 'automatico' } });
  const agora = await ok('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Avisar agora', venceEm: new Date(Date.now() - 60_000).toISOString(), mensagem: { tipo: 'texto', texto: 'Oi {{primeiro_nome}}, chegou peça nova!', canalId: c.id, envio: 'automatico' } });
  const antes = (await envios('sendText')).length;
  await ok('POST', '/crm/processar');
  const txt = (await envios('sendText')).slice(antes);
  assert.deepEqual(txt.map((e) => e.corpo.text), ['Oi Marta, chegou peça nova!'], 'só a que venceu, com o nome preenchido');
  let lead = await ok('GET', `/crm/leads/${card.id}`);
  const t1 = lead.tarefas.find((t) => t.id === agora.id);
  assert.deepEqual([t1.mensagemStatus, !!t1.feitaEm], ['enviada', true]);
  assert.equal(lead.tarefas.find((t) => t.id === futura.id).mensagemStatus, 'pendente');
  await ok('POST', '/crm/processar');
  assert.equal((await envios('sendText')).length, antes + 1, 'não manda duas vezes');
  // A conversa não foi para ninguém nem para a fila (envio automático).
  // 2) Resposta rápida com foto, "só lembrar": nada sai sozinho; "Enviar agora" manda a foto com a legenda.
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64');
  const r = await ok('POST', '/crm/respostas', { atalho: 'tarefa-foto', texto: 'Olha a novidade, {{primeiro_nome}}!', midia: { nome: 'novidade.png', mime: 'image/png', base64: png } });
  const lembrete = await ok('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Mandar foto', venceEm: new Date(Date.now() - 60_000).toISOString(), mensagem: { tipo: 'resposta', respostaId: r.id, envio: 'lembrete' } });
  const antesMidia = (await envios('sendMedia')).length;
  await ok('POST', '/crm/processar');
  assert.equal((await envios('sendMedia')).length, antesMidia, 'lembrete não sai sozinho');
  await ok('POST', `/crm/tarefas/${lembrete.id}/enviar`);
  const foto = (await envios('sendMedia')).pop();
  assert.deepEqual([foto.corpo.mediatype, foto.corpo.caption, foto.corpo.fileName], ['image', 'Olha a novidade, Marta!', 'novidade.png']);
  assert.equal((await chamar('POST', `/crm/tarefas/${lembrete.id}/enviar`)).status, 400, 'já enviada');
  // Sem número escolhido: sai pelo da última conversa (este).
  // 3) Template livre automático.
  const tpl = await ok('POST', '/crm/templates', { nome: 'Tarefa template', texto: 'Oi {{primeiro_nome}}, tudo certo para hoje?' });
  await ok('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Template', venceEm: new Date(Date.now() - 60_000).toISOString(), mensagem: { tipo: 'template', templateId: tpl.id, envio: 'automatico' } });
  await ok('POST', '/crm/processar');
  assert.equal((await envios('sendText')).pop().corpo.text, 'Oi Marta, tudo certo para hoje?');
  // Falha (número desconectado): fica registrada e dá para tentar de novo.
  await ok('POST', `/crm/canais/${c.id}/desconectar`);
  const falha = await ok('POST', `/crm/leads/${card.id}/tarefas`, { titulo: 'Vai falhar', venceEm: new Date(Date.now() - 60_000).toISOString(), mensagem: { tipo: 'texto', texto: 'teste', canalId: c.id, envio: 'automatico' } });
  await ok('POST', '/crm/processar');
  lead = await ok('GET', `/crm/leads/${card.id}`);
  const tf = lead.tarefas.find((t) => t.id === falha.id);
  assert.equal(tf.mensagemStatus, 'falhou');
  assert.ok(tf.mensagemErro);
  assert.equal(tf.feitaEm, null, 'tarefa continua aberta');
  await ok('DELETE', `/crm/respostas/${r.id}`);
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('cobrança pelo WhatsApp: fila com intervalo e horário do número, trilha automática e agente de cobrança no Financeiro', async () => {
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const agora = () => new Date(Date.now() - 3 * 3600_000);
  const dia = (n) => new Date(agora().getTime() + n * 86400_000).toISOString().slice(0, 10);
  const cpf = (base) => {
    const d = String(base).padStart(9, '0').split('').map(Number);
    for (const n of [10, 11]) d.push(((d.reduce((s, x, i) => s + x * (n - i), 0) * 10) % 11) % 10);
    return d.join('');
  };
  const esperar = async (cond, ms = 60_000, oque = 'a condição') => {
    for (const fim = Date.now() + ms; Date.now() < fim; await new Promise((r) => setTimeout(r, 250))) {
      const v = await cond();
      if (v) return v;
    }
    assert.fail(`não aconteceu a tempo: ${oque}`);
  };
  const eu = await ok('GET', '/auth/eu');
  const emp = (await ok('GET', '/empresas'))[0];

  // Número Financeiro: intervalo e horário próprios; hoje fica fora dos dias permitidos.
  const fin = await ok('POST', '/crm/canais', { nome: 'Financeiro', tipo: 'evolution', config: { servidor: `${SIM}/evofora`, instancia: 'loja-centro', token: 'token-da-instancia-fora' } });
  assert.deepEqual([fin.envioIntervaloMinS, fin.envioIntervaloMaxS, fin.envioInicio, fin.envioFim], [180, 360, '08:00', '18:00'], 'padrão: 3 a 6 minutos, das 8h às 18h');
  assert.equal((await chamar('PATCH', `/crm/canais/${fin.id}`, { envioIntervaloMinS: 5, envioIntervaloMaxS: 2 })).status, 400, 'máximo menor que o mínimo');
  assert.equal((await chamar('PATCH', `/crm/canais/${fin.id}`, { envioInicio: '18:00', envioFim: '08:00' })).status, 400, 'horário invertido');
  const amanha = (agora().getUTCDay() + 1) % 7;
  await ok('PATCH', `/crm/canais/${fin.id}`, { ...LIBERADO, envioIntervaloMinS: 1, envioIntervaloMaxS: 2, envioDias: [amanha] });

  // Devedores: 15 dias, 15 dias com processo ativo, 16 dias que paga antes de a mensagem sair, 61 dias (vira tarefa), 200 dias (atraso antigo: a trilha não cobra de uma vez).
  const devedor = async (nome, n, dias) => {
    const p = await ok('POST', '/pessoas', { tipo: 'cliente', nome, documento: cpf(700000000 + n), telefone1: `2799333${String(n).padStart(4, '0')}` });
    const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: `Parcela de ${nome.split(' ')[0]}`, valor: 10000, vencimento: dia(-dias), formaPagamento: 'boleto' });
    return { p, t, fone: `552799333${String(n).padStart(4, '0')}` };
  };
  const quinze = await devedor('Quinze Silva Trilha', 15, 15);
  const proc = await devedor('Processo Souza Trilha', 16, 15);
  const paga = await devedor('Paga Lima Trilha', 20, 16);
  const sessenta = await devedor('Sessenta Rocha Trilha', 65, 61);
  const antigo = await devedor('Antigo Reis Trilha', 66, 200);
  await ok('POST', `/cobranca/devedores/${proc.p.id}/processos`, { numero: '5001234-55.2026.8.08.0035', situacao: 'ativo' });
  assert.equal((await ok('GET', `/cobranca/devedores/${proc.p.id}`)).processos[0].situacao, 'ativo');

  const cfg0 = await ok('GET', '/cobranca/config');
  const passos = cfg0.regua.passos.map((p) => (p.acao === 'tarefa' ? { ...p, responsavelId: eu.id } : p));
  await ok('PUT', '/cobranca/config', { ...cfg0, regua: { ativa: true, canalId: fin.id, passos, aprovarAntes: false } });
  const r = await ok('POST', '/cobranca/regua/rodar');
  assert.ok(r.foraDaTrilha['tem processo judicial ativo'] >= 1, 'quem tem processo ativo fica fora');
  assert.ok(!r.previa.some((x) => x.pessoaId === antigo.p.id), 'atraso antigo (200 dias) não entra de uma vez na trilha');
  assert.equal((await ok('GET', '/financeiro/titulos?tipo=receber&aba=abertos&busca=Antigo Reis')).itens.find((t) => t.id === antigo.t.id).cobrancaUrl ?? null, null, 'nem gera boleto no Asaas');
  assert.ok(r.tarefas >= 1);
  const tarefas = await ok('GET', '/mesa/tarefas');
  assert.ok(tarefas.some((t) => t.titulo === 'Cobrança: Sessenta Rocha Trilha (Contato do Financeiro)'), 'etapa de 60 dias virou tarefa');
  const lote = (await ok('GET', '/envios?status=andamento')).find((l) => l.origem === 'trilha' && l.canalId === fin.id);
  assert.equal(lote.agoraNoHorario, false);
  assert.ok(new Date(lote.previsaoFim) > new Date(), 'previsão de término no próximo dia permitido');
  let det = await ok('GET', `/envios/${lote.id}`);
  const doItem = (pessoa) => det.itens.find((i) => i.pessoaId === pessoa.p.id);
  assert.match(doItem(quinze).texto, /^Olá, Quinze\. Ainda não identificamos o pagamento de R\$\s?100,00/, 'etapa de 15 dias: segundo aviso');
  assert.equal(doItem(proc), undefined, 'o do processo não entrou na fila');
  await new Promise((r2) => setTimeout(r2, 800));
  assert.equal((await ok('GET', `/envios/${lote.id}`)).enviados, 0, 'fora do dia permitido, nada sai');

  // Paga antes de a mensagem sair: sai da trilha (a mensagem é pulada).
  await ok('POST', `/financeiro/titulos/${paga.t.id}/baixar`, {});
  // Pausado, nada sai mesmo dentro do horário; retomado, as mensagens saem uma a uma.
  const pausado = await ok('POST', `/envios/${lote.id}/pausar`);
  assert.equal(pausado.status, 'pausado');
  await ok('PATCH', `/crm/canais/${fin.id}`, { envioDias: [0, 1, 2, 3, 4, 5, 6] });
  await new Promise((r2) => setTimeout(r2, 2000));
  assert.equal((await ok('GET', `/envios/${lote.id}`)).enviados, 0, 'pausado não manda');
  assert.equal((await ok('POST', `/envios/${lote.id}/retomar`)).status, 'ativo');
  det = await esperar(async () => {
    const x = await ok('GET', `/envios/${lote.id}`);
    return ['enviado', 'falhou'].includes(x.itens.find((i) => i.pessoaId === quinze.p.id)?.status) && x.itens.find((i) => i.pessoaId === paga.p.id)?.status === 'pulado' ? x : null;
  }, 120_000, 'a mensagem do devedor de 15 dias sair');
  assert.equal(doItem(quinze).status, 'enviado');
  assert.match(doItem(paga).erro, /pagou/);
  const saidas = (await recebidos()).filter((x) => x.caminho === '/evofora/message/sendText/loja-centro' && JSON.stringify(x.corpo).includes(quinze.fone));
  assert.match(JSON.stringify(saidas.at(-1).corpo), /Ainda não identificamos/);
  // Uma por vez, com o intervalo do número.
  const horas = det.itens.filter((i) => i.status === 'enviado').map((i) => Date.parse(i.enviadoEm)).sort((x, y) => x - y);
  for (let i = 1; i < horas.length; i++) assert.ok(horas[i] - horas[i - 1] >= 900, `intervalo de ${horas[i] - horas[i - 1]} ms entre mensagens`);
  const fichaQ = await ok('GET', `/cobranca/devedores/${quinze.p.id}`);
  assert.ok(fichaQ.contatos.some((c) => c.tipo === 'regua' && c.texto.startsWith('Trilha de cobrança (Segundo aviso), por WhatsApp')), 'registrado no histórico de cobrança');
  assert.equal((await ok('GET', `/cobranca/devedores/${proc.p.id}`)).trilha.fora, 'tem processo judicial ativo');
  if ((await ok('GET', `/envios/${lote.id}`)).status === 'ativo') await ok('POST', `/envios/${lote.id}/cancelar`);
  assert.equal((await chamar('POST', `/envios/${lote.id}/pausar`)).status, 400, 'envio terminado não pausa');
  await ok('PUT', '/cobranca/config', { ...cfg0, regua: { ...cfg0.regua, ativa: false } });

  // Planilha da advogada: acha pelo CPF, cria e atualiza; quem não tem cadastro volta na lista.
  const csv = `Devedor;CPF;Nº do processo;Situação\nSessenta Rocha Trilha;${cpf(700000065)};0009999-11.2026.8.08.0035;Em andamento\nProcesso Souza Trilha;${cpf(700000016)};5001234-55.2026.8.08.0035;Arquivado\nNinguém;000.000.000-00;123;ativo\n`;
  const sim1 = await ok('POST', '/cobranca/processos/importar', { nome: 'advogada.csv', base64: Buffer.from(csv).toString('base64'), simular: true });
  assert.deepEqual([sim1.linhas, sim1.ativos, sim1.arquivados, sim1.naoEncontrados.length], [3, 1, 1, 1]);
  assert.equal((await ok('GET', `/cobranca/devedores/${sessenta.p.id}`)).processos.length, 0, 'conferir não grava');
  const imp = await ok('POST', '/cobranca/processos/importar', { nome: 'advogada.csv', base64: Buffer.from(csv).toString('base64') });
  assert.deepEqual([imp.criados, imp.atualizados], [1, 1]);
  assert.equal((await ok('GET', `/cobranca/devedores/${proc.p.id}`)).trilha.fora, null, 'processo arquivado: volta para a trilha');
  assert.equal((await ok('GET', `/cobranca/devedores/${sessenta.p.id}`)).trilha.fora, 'tem processo judicial ativo');

  // Agente: atende só no Financeiro, com o especialista de Cobrança.
  const cfgA = await ok('GET', '/crm/ia-agente');
  const esp = cfgA.especialistas.find((e) => e.funcao === 'cobranca');
  assert.ok(esp, 'o especialista de Cobrança vem pronto');
  await ok('PATCH', `/crm/ia-agentes/${esp.id}`, { ativo: true, canais: [fin.id] });
  const { voz, ligada, especialistas, ...semExtras } = cfgA;
  await ok('PUT', '/crm/ia-agente', { ...semExtras, ativo: true, canais: [fin.id], maxRespostas: 20, respostaAudio: 'nunca', ferramentas: { ...cfgA.ferramentas, segundaVia: true, promessa: true, comprovante: true, acordo: true, fecharAcordo: false } });
  const hook = new URL((await ok('GET', '/crm/canais')).find((c) => c.id === fin.id).webhook).pathname;
  let n = 0;
  const escrever = async (fone, nome, texto) => {
    await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: 'loja-centro', data: { key: { remoteJid: `${fone}@s.whatsapp.net`, fromMe: false, id: `COB${Date.now()}${++n}` }, pushName: nome, message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  };
  const respostaPara = async (fone, depoisDe, re) =>
    esperar(async () => (await recebidos()).filter((x) => x.caminho === '/evofora/message/sendText/loja-centro' && JSON.stringify(x.corpo).includes(fone)).slice(depoisDe).find((x) => re.test(JSON.stringify(x.corpo))), 20_000, `resposta ${re}`);
  const enviadosPara = async (fone) => (await recebidos()).filter((x) => x.caminho === '/evofora/message/sendText/loja-centro' && JSON.stringify(x.corpo).includes(fone)).length;

  // Pede o Pix: recebe o link com o valor atualizado.
  let base = await enviadosPara(quinze.fone);
  await escrever(quinze.fone, 'Quinze', 'Oi, vi a mensagem. Quero pagar, me manda o pix');
  const pix = await respostaPara(quinze.fone, base, /Link de pagamento/);
  assert.match(JSON.stringify(pix.corpo), /já com multa e juros/);
  assert.match(JSON.stringify(pix.corpo), /asaas/);
  // Promete pagar: fica registrado na ficha.
  base = await enviadosPara(quinze.fone);
  await escrever(quinze.fone, 'Quinze', `Vou deixar pago dia ${dia(3)}`);
  await respostaPara(quinze.fone, base, /Promessa anotada/);
  const fichaP = await ok('GET', `/cobranca/devedores/${quinze.p.id}`);
  assert.ok(fichaP.contatos.some((c) => c.promessaStatus === 'aberta' && c.promessaData === dia(3)), 'promessa na ficha');
  // Manda o comprovante: a IA confere e deixa para a equipe dar baixa.
  const atual = fichaP.titulos[0].atualizado;
  base = await enviadosPara(quinze.fone);
  await escrever(quinze.fone, 'Quinze', `segue o comprovante de ${(atual / 100).toFixed(2).replace('.', ',')} pago por Quinze Silva em ${dia(0)}`);
  await respostaPara(quinze.fone, base, /Comprovante registrado e conferido/);
  const comp = (await ok('GET', '/cobranca/comprovantes')).find((c) => c.pessoaId === quinze.p.id);
  assert.deepEqual([comp.valor, comp.conferencia.valor, comp.conferencia.data, comp.conferencia.nome, comp.status], [atual, true, true, true, 'pendente']);
  assert.equal(comp.titulos[0].id, quinze.t.id);
  await ok('POST', `/cobranca/comprovantes/${comp.id}/resolver`, { status: 'baixado' });
  assert.equal((await ok('GET', '/cobranca/comprovantes?status=baixado')).find((c) => c.id === comp.id).status, 'baixado');
  // Pede para parcelar: proposta dentro das regras; aceitou: fica anotado e vai para a equipe fechar.
  base = await enviadosPara(quinze.fone);
  await escrever(quinze.fone, 'Quinze', 'na verdade queria parcelar em 2x');
  await respostaPara(quinze.fone, base, /Proposta \(dentro das regras\)/);
  base = await enviadosPara(quinze.fone);
  await escrever(quinze.fone, 'Quinze', 'aceito');
  await respostaPara(quinze.fone, base, /equipe vai confirmar/);
  assert.ok((await ok('GET', `/cobranca/devedores/${quinze.p.id}`)).contatos.some((c) => /Proposta de acordo aceita/.test(c.texto)));
  const cvQ = (await ok('GET', '/crm/conversas?aba=fila')).find((x) => x.telefone === quinze.fone);
  assert.ok(cvQ, 'depois de aceitar, a conversa fica na fila para a equipe');

  // Quem tem processo ativo: a IA não cobra e passa para a equipe.
  base = await enviadosPara(sessenta.fone);
  await escrever(sessenta.fone, 'Sessenta', 'me manda o pix por favor');
  await respostaPara(sessenta.fone, base, /equipe/);
  assert.ok(!(await recebidos()).some((x) => JSON.stringify(x.corpo).includes(sessenta.fone) && /Link de pagamento/.test(JSON.stringify(x.corpo))), 'sem link de pagamento para quem tem processo');

  // Volta como estava.
  await ok('PATCH', `/crm/ia-agentes/${esp.id}`, { ativo: false, canais: [] });
  await ok('PUT', '/crm/ia-agente', semExtras);
});

test('cancelar os boletos gerados num dia: confere, cancela no Asaas e a parcela continua em aberto sem boleto', async () => {
  const hojeBR = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const previa = await ok('POST', '/cobranca/boletos/cancelar-do-dia', { dia: hojeBR, simular: true });
  assert.ok(previa.boletos >= 1 && previa.cancelados >= 1, 'a conferência mostra os boletos de hoje');
  const r = await ok('POST', '/cobranca/boletos/cancelar-do-dia', { dia: hojeBR, simular: false });
  assert.equal(r.falhas.length, 0, JSON.stringify(r.falhas));
  assert.equal(r.cancelados, previa.cancelados);
  const abertos = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=abertos&busca=Quinze Silva')).itens;
  assert.ok(abertos.length && abertos.every((t) => t.status === 'aberto' && !t.cobrancaUrl), 'parcela segue aberta, sem o boleto');
  assert.equal((await ok('POST', '/cobranca/boletos/cancelar-do-dia', { dia: '2020-01-01', simular: true })).boletos, 0);
});

test('eventos com centro de custo: vendas do caixa do evento, despesas lançadas no evento e resultado; visão por CNPJ e dia da virada', async () => {
  const empresas = await ok('GET', '/empresas');
  const matriz = empresas.find((e) => e.tipo === 'matriz');
  const loja = empresas.find((e) => e.tipo === 'loja');
  assert.equal((await chamar('POST', '/eventos', { nome: 'Bioma Teste', inicio: '2026-12-10', fim: '2026-12-01' })).status, 400, 'fim antes do início');
  const ev = await ok('POST', '/eventos', { nome: 'Bioma Teste', inicio: '2026-12-01', fim: '2026-12-10', cidade: 'Vitória' });
  assert.equal(ev.empresaId, matriz.id, 'sem escolher, o evento fica no CNPJ da matriz');
  assert.equal((await chamar('POST', '/eventos', { nome: 'bioma teste' })).status, 400, 'nome repetido');
  assert.ok((await ok('GET', '/estoque/locais')).some((l) => l.id === ev.id && l.tipo === 'evento'), 'o evento vira ponto de venda');
  // Leva peças para o evento e vende pelo caixa dele.
  const p = (await ok('GET', '/produtos')).itens.find((x) => x.preco > 0 && x.custo > 0);
  await ok('POST', '/estoque/entradas', { destinoId: ev.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 3 }] });
  await ok('POST', '/caixas/abrir', { localId: ev.id, valorAbertura: 0 });
  const v = await ok('POST', '/vendas', { localId: ev.id, tipo: 'balcao', itens: [{ codigoBarras: p.codigoBarras, quantidade: 2 }], pagamentos: [{ forma: 'pix', valor: p.preco * 2 }] });
  assert.equal(v.empresaId ?? matriz.id, matriz.id);
  // Despesas do evento: uma já paga, uma a pagar; e uma da operação (sem evento).
  const conta = (await ok('GET', '/financeiro/contas'))[0];
  assert.equal((await chamar('POST', '/financeiro/titulos', { empresaId: matriz.id, tipo: 'pagar', descricao: 'Errado', valor: 100, vencimento: '2026-12-01', centroCustoId: ctx.loja.id })).status, 400, 'centro de custo só pode ser evento');
  const [espaco] = await ok('POST', '/financeiro/titulos', { empresaId: matriz.id, tipo: 'pagar', descricao: 'Espaço no Bioma', valor: 50000, vencimento: '2026-11-20', centroCustoId: ev.id, pagoEm: '2026-11-20', contaId: conta.id });
  await ok('POST', '/financeiro/titulos', { empresaId: matriz.id, tipo: 'pagar', descricao: 'Alimentação da equipe', valor: 8000, vencimento: '2026-12-11', centroCustoId: ev.id });
  const [outra] = await ok('POST', '/financeiro/titulos', { empresaId: matriz.id, tipo: 'pagar', descricao: 'Transporte (lançado sem evento)', valor: 3000, vencimento: '2026-12-11' });
  await ok('POST', '/financeiro/titulos/centro-custo', { ids: [outra.id], centroCustoId: ev.id });
  const lista = await ok('GET', `/financeiro/titulos?tipo=pagar&aba=abertos&centroCustoId=${ev.id}`);
  assert.equal(lista.itens.length, 2);
  assert.equal(lista.itens[0].centroCusto, 'Bioma Teste');
  const r = await ok('GET', `/financeiro/eventos/resultado?localId=${ev.id}`);
  assert.equal(r.evento.vendas, p.preco * 2);
  assert.equal(r.evento.cmv, p.custo * 2);
  assert.equal(r.evento.despesas, 61000);
  assert.equal(r.evento.despesasAbertas, 11000);
  assert.equal(r.evento.resultado, p.preco * 2 - p.custo * 2 - 61000);
  assert.equal(r.lancamentos.length, 3);
  assert.ok(r.lancamentos.some((t) => t.id === espaco.id));
  // Período: a despesa paga em novembro fica fora de dezembro.
  const dez = await ok('GET', `/financeiro/eventos/resultado?localId=${ev.id}&de=2026-12-01&ate=2026-12-31`);
  assert.equal(dez.evento.despesas, 11000);
  // Encerrar: com peça no estoque ou caixa aberto não deixa.
  assert.equal((await chamar('PATCH', `/eventos/${ev.id}`, { ativo: false })).status, 400);
  // Visão por CNPJ: a venda do evento está na matriz, não na loja.
  const soMatriz = await ok('GET', `/vendas?localId=${ev.id}&empresaId=${matriz.id}`);
  const soLoja = await ok('GET', `/vendas?localId=${ev.id}&empresaId=${loja.id}`);
  assert.equal(soMatriz.itens.length, 1);
  assert.equal(soLoja.itens.length, 0);
  const tudo = await ok('GET', '/indicadores/geral');
  const gm = await ok('GET', `/indicadores/geral?empresaId=${matriz.id}`);
  const gl = await ok('GET', `/indicadores/geral?empresaId=${loja.id}`);
  assert.equal(gm.atual.faturamento + gl.atual.faturamento, tudo.atual.faturamento, 'consolidado = soma dos CNPJs');
  assert.ok(gm.atual.eventos >= p.preco * 2);
  assert.equal(gl.atual.eventos, 0);
  const im = await ok('GET', `/painel/inicio?empresaId=${loja.id}`);
  assert.equal(im.maletas.abertas, 0, 'as maletas são da matriz');
  await ok('GET', `/indicadores/financeiro?empresaId=${matriz.id}`);
  const fl = await ok('GET', `/financeiro/titulos?tipo=pagar&aba=abertos&empresaId=${loja.id}`);
  assert.ok(!fl.itens.some((t) => t.centroCusto === 'Bioma Teste'));
  // Dia da virada.
  assert.deepEqual(await ok('GET', '/configuracoes/chave/virada'), { data: null });
  await ok('PUT', '/configuracoes/chave/virada', { data: '2026-11-27' });
  assert.equal((await ok('GET', '/configuracoes/chave/virada')).data, '2026-11-27');
  assert.equal((await chamar('PUT', '/configuracoes/chave/virada', { data: '27/11' })).status, 400);
  await ok('PUT', '/configuracoes/chave/virada', { data: null });
});

test('estornar acerto: peças voltam para a maleta, parcelas canceladas (paga de verdade vira crédito), maleta aberta; só o último', async () => {
  const cpf = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Estorno Acerto E2E', documento: cpf(481516234), telefone1: '27999994242', cidade: 'Vitória', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 500000 });
  const deposito = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  const [pa, pb] = (await ok('GET', '/produtos')).itens;
  await ok('POST', '/estoque/entradas', { destinoId: deposito.id, motivo: 'Teste do estorno', itens: [{ codigoBarras: pa.codigoBarras, quantidade: 10 }, { codigoBarras: pb.codigoBarras, quantidade: 10 }] });
  const saldoA = async () => (await ok('GET', `/estoque/rastreio/${pa.codigoBarras}`)).porLocal.find((l) => l.tipo === 'deposito')?.quantidade ?? 0;
  const antesDep = await saldoA();
  const m = await ok('POST', '/maletas', { representanteId: rep.id, origemId: deposito.id, itens: [{ codigoBarras: pa.codigoBarras, quantidade: 3 }, { codigoBarras: pb.codigoBarras, quantidade: 1 }] });
  const det0 = await ok('GET', `/maletas/${m.id}`);
  const ia = det0.itens.find((i) => i.produtoId === pa.id);
  const ib = det0.itens.find((i) => i.produtoId === pb.id);
  const dataAcerto = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  // Boleto de garantia no lugar da promissória: valor da maleta, vence no acerto; repetir não gera outro.
  const bg = await ok('POST', `/maletas/${m.id}/boleto-garantia`, {});
  assert.equal(bg.valor, det0.totais.valor);
  assert.equal((await ok('POST', `/maletas/${m.id}/boleto-garantia`, {})).jaExistia, true);
  const comBoleto = await ok('GET', `/maletas/${m.id}`);
  assert.equal(comBoleto.garantiaCobrancaId, bg.id);
  assert.ok(comBoleto.documentos.some((d) => d.tipo === 'promissoria'), 'a promissória continua disponível para imprimir');
  // "Enviar e-mail?" no fim da montagem: prévia com o pedido com fotos, a promissória e o boleto.
  const prev = await ok('GET', `/maletas/${m.id}/aviso?momento=montagem`);
  assert.match(prev.texto, /\/pedido\//);
  assert.match(prev.texto, /promissória/i);
  assert.match(prev.texto, /Boleto de garantia/);
  assert.equal(prev.email, null);
  const env = await ok('POST', `/maletas/${m.id}/avisar`, { momento: 'montagem', email: true, whatsapp: false });
  assert.equal(env.email, 'sem e-mail no cadastro');
  const ac = await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'prazo', modalidade: 'presencial', dataAcerto, parcelas: 2, formaPagamento: 'boleto', itens: [{ produtoId: ia.produtoId, vendida: 2, devolvida: 1, perdida: 0 }, { produtoId: ib.produtoId, vendida: 0, devolvida: 0, perdida: 1 }] });
  assert.equal(ac.fechou, true);
  assert.equal((await ok('GET', `/maletas/${m.id}`)).garantiaCobrancaId, null, 'o boleto de garantia é cancelado no acerto');
  const resumo = await ok('GET', `/maletas/${m.id}/aviso?momento=acerto`);
  assert.match(resumo.texto, /Vendidas: 2/);
  assert.match(resumo.texto, /Total a pagar/);
  const tit = await ok('GET', `/financeiro/titulos?pessoaId=${rep.id}`);
  assert.equal(tit.itens.length, 2);
  await ok('POST', `/financeiro/titulos/${tit.itens[0].id}/baixar`, { pagoEm: dataAcerto, valorPago: tit.itens[0].valor, formaPagamento: 'pix' }).catch(async () => ok('POST', `/financeiro/titulos/${tit.itens[0].id}/baixar`, { pagoEm: dataAcerto }));

  assert.equal((await chamar('POST', `/maletas/${m.id}/estornar-acerto`, { motivo: '' })).status, 400, 'pede motivo');
  const r = await ok('POST', `/maletas/${m.id}/estornar-acerto`, { motivo: 'Fecharam o acerto por engano' });
  assert.equal(r.parcelasCanceladas, 2);
  assert.equal(r.viraCredito, tit.itens[0].valor, 'a parcela que teve baixa vira crédito dela');
  const det = await ok('GET', `/maletas/${m.id}`);
  assert.equal(det.status, 'aberta');
  assert.equal(det.acertos.length, 0);
  assert.equal(det.totais.pecas, 4, 'as 4 peças voltaram para a maleta');
  assert.equal(await saldoA(), antesDep - 3, 'a devolvida saiu do depósito de volta para a maleta');
  assert.equal((await ok('GET', `/financeiro/titulos?pessoaId=${rep.id}`)).itens.length, 0, 'parcelas do acerto canceladas: ela volta a dever a maleta');
  assert.equal((await chamar('POST', `/maletas/${m.id}/estornar-acerto`, { motivo: 'de novo' })).status, 400, 'sem acerto para estornar');
  // Reabrir como no Jueri: a tela de acerto começa com o que estava lançado.
  const rea = await ok('GET', `/maletas/${m.id}/acerto-reaberto`);
  assert.deepEqual(rea.itens[ia.produtoId], { vendida: 2, devolvida: 1, perdida: 0 });
  assert.deepEqual(rea.itens[ib.produtoId], { vendida: 0, devolvida: 0, perdida: 1 });
  assert.deepEqual([rea.forma, rea.parcelas, rea.motivo], ['prazo', 2, 'Fecharam o acerto por engano']);
  // Dá para fazer o acerto certo depois.
  const ac2 = await ok('POST', `/maletas/${m.id}/acerto`, { forma: 'avista', modalidade: 'presencial', dataAcerto, parcelas: 1, formaPagamento: 'pix', usarCredito: false, itens: [{ produtoId: ia.produtoId, vendida: 1, devolvida: 2, perdida: 0 }, { produtoId: ib.produtoId, vendida: 0, devolvida: 1, perdida: 0 }] });
  assert.equal(ac2.fechou, true);
  assert.equal((await ok('GET', `/maletas/${m.id}/acerto-reaberto`)).itens, null, 'depois do acerto novo não está mais reaberto');
  // Pagamento na própria maleta: o acerto não nasce pago; dá baixa escolhendo como pagou.
  const det2 = await ok('GET', `/maletas/${m.id}`);
  const parc = det2.parcelasAcerto.find((p) => p.status === 'aberto');
  assert.ok(parc, 'parcela do acerto em aberto, esperando o pagamento');
  assert.equal((await chamar('POST', `/maletas/${m.id}/receber`, { tituloId: tit.itens[0].id, formaPagamento: 'pix' })).status, 400, 'parcela de outro acerto (estornado) não');
  assert.equal((await chamar('POST', `/maletas/${m.id}/receber`, { tituloId: parc.id, formaPagamento: 'dinheiro', valorRecebido: parc.valor + 1 })).status, 400, 'não recebe mais que a parcela');
  // Recebeu menos (multa e juros perdoados): quita e a diferença vira desconto.
  await ok('POST', `/maletas/${m.id}/receber`, { tituloId: parc.id, formaPagamento: 'dinheiro', valorRecebido: parc.valor - 100 });
  const pago = (await ok('GET', `/maletas/${m.id}`)).parcelasAcerto.find((p) => p.id === parc.id);
  assert.deepEqual([pago.status, pago.formaPagamento], ['pago', 'dinheiro']);
  const cp = await ok('GET', `/financeiro/titulos/${parc.id}/comprovante`);
  assert.deepEqual([cp.total, cp.desconto], [parc.valor - 100, 100]);
  assert.ok(cp.acerto && cp.acerto.qtdInicial > 0 && cp.acerto.valorVendido > 0 && cp.acerto.pedido === det2.numero, JSON.stringify(cp.acerto));
  // As peças vendidas neste acerto saem no comprovante, uma a uma.
  assert.deepEqual(cp.acerto.vendidas.map((v) => [v.quantidade, v.codigo]), [[1, ia.codigoBarras]], JSON.stringify(cp.acerto.vendidas));
  const pdfComp = await fetch(`${API}/financeiro/titulos/${parc.id}/comprovante.pdf`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(pdfComp.status, 200);
  // Corrigir a data em que o acerto foi feito (gerência): muda o registro e o comprovante; não aceita futuro nem antes da retirada.
  {
    const acId = det2.acertos.at(-1).id;
    const ontem = new Date(Date.now() - 3 * 3600_000 - 86400_000).toISOString().slice(0, 10);
    const amanha = new Date(Date.now() - 3 * 3600_000 + 86400_000).toISOString().slice(0, 10);
    assert.equal((await chamar('POST', `/maletas/${m.id}/acertos/${acId}/data`, { data: amanha, motivo: 'teste' })).status, 400, 'futuro não');
    assert.equal((await chamar('POST', `/maletas/${m.id}/acertos/${acId}/data`, { data: '2000-01-01', motivo: 'teste' })).status, 400, 'antes da retirada não');
    const dataBoa = det2.dataRetirada > ontem ? det2.dataRetirada : ontem;
    if (dataBoa !== det2.acertos.at(-1).data) {
      await ok('POST', `/maletas/${m.id}/acertos/${acId}/data`, { data: dataBoa, motivo: 'Lançado no dia seguinte' });
      assert.equal((await ok('GET', `/maletas/${m.id}`)).acertos.at(-1).data, dataBoa);
      assert.equal((await ok('GET', `/financeiro/titulos/${parc.id}/comprovante`)).acerto.dataAcerto, dataBoa);
    }
  }
  assert.equal((await chamar('POST', `/maletas/${m.id}/receber`, { tituloId: parc.id, formaPagamento: 'pix' })).status, 400, 'não recebe duas vezes');
});

test('conta fixa: repetir todo mês lança o valor inteiro em cada mês (31 cai no último dia)', async () => {
  const emp = (await ok('GET', '/empresas'))[0];
  const forn = await ok('POST', '/pessoas', { tipo: 'fornecedor', nome: 'Lara Prestadora E2E' });
  const r = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', pessoaId: forn.id, descricao: 'Serviço da Lara', valor: 60000, vencimento: '2027-01-31', repetirMeses: 3 });
  assert.equal(r.length, 3);
  assert.deepEqual(r.map((t) => [t.valor, t.vencimento]), [[60000, '2027-01-31'], [60000, '2027-02-28'], [60000, '2027-03-31']]);
  assert.match(r[1].descricao, /Serviço da Lara · fev\/2027/);
  assert.ok(r.every((t) => t.pessoaId === forn.id));
  assert.equal((await chamar('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'pagar', descricao: 'x y', valor: 100, vencimento: '2027-01-10', repetirMeses: 3, parcelas: 2 })).status, 400, 'repetir e parcelar juntos não');
});

test('tirar o estoque de exemplo da instalação: zera só as peças de exemplo fora das maletas e desativa', async () => {
  // Os dados de teste já foram apagados antes: põe uma peça "de exemplo" de novo para conferir.
  const deposito = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  const [pr] = await ok('POST', '/produtos', { descricao: 'Peça de exemplo E2E', referencia: 'EXE2E', preco: 1000, custo: 300 }).then((x) => [x]);
  await ok('POST', '/estoque/entradas', { destinoId: deposito.id, motivo: 'Estoque inicial (exemplo)', itens: [{ codigoBarras: pr.codigoBarras, quantidade: 7 }] });
  const previa = await ok('POST', '/implantacao/limpar-estoque-de-exemplo', { simular: true });
  assert.deepEqual([previa.produtos, previa.pecas], [1, 7]);
  const r = await ok('POST', '/implantacao/limpar-estoque-de-exemplo', { simular: false });
  assert.equal(r.feito, true);
  const rast = await ok('GET', `/estoque/rastreio/${pr.codigoBarras}`);
  assert.equal(rast.porLocal.length, 0, 'saldo zerado');
  assert.equal(rast.produto.ativo, false, 'produto de exemplo desativado');
  assert.equal((await ok('POST', '/implantacao/limpar-estoque-de-exemplo', { simular: true })).pecas, 0, 'não sobra nada');
  const res = await ok('GET', '/estoque/resumo');
  assert.ok(res.locais.every((l) => l.pecas >= 0));
});

test('contrato assinado: a consultora recebe no WhatsApp como instalar o app (uma vez só)', async () => {
  const cpf = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  const canais = await ok('GET', '/crm/canais');
  if (!canais.some((c) => c.ativo)) await ok('POST', '/crm/canais', { nome: 'Celular boas-vindas', tipo: 'evolution' });
  const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Consultora App E2E', documento: cpf(271828182), telefone1: '27999995151', email: 'app.e2e@exemplo.com', cep: '29100000', logradouro: 'Rua das Flores', numero: '10', bairro: 'Centro', estadoCivil: 'solteira', profissao: 'manicure', cidade: 'Vitória', uf: 'ES', modeloTrabalho: 'consignado' });
  const doc = await ok('POST', '/documentos', { pessoaId: rep.id, tipo: 'contrato' });
  const salvo = token;
  token = '';
  const c = await ok('POST', `/publico/documentos/${doc.token}/codigo`);
  await ok('POST', `/publico/documentos/${doc.token}/assinar`, { codigo: c.codigoDev, nome: 'Consultora App E2E', cpf: rep.documento, aceite: true });
  token = salvo;
  let msg = null;
  for (let i = 0; i < 20 && !msg; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const cv = (await ok('GET', '/crm/conversas?aba=todas')).find((x) => x.telefone === '5527999995151');
    if (cv) msg = (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)).mensagens.find((m) => /app da consultora/.test(m.texto ?? '')) ?? null;
  }
  assert.ok(msg, 'mensagem do app enviada');
  assert.match(msg.texto, /releases\/download\/app-representante\/aritana\.apk/);
  assert.match(msg.texto, /Consultora|Oi, Consultora!/);
});

test('itens 14–21: contrato no cadastro com código no WhatsApp, etapa da maleta, Pix recebidos com baixa pelo comprovante, período e endereço da CRA', async () => {
  const cpf = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s = 0; for (let i = 0; i < n; i++) s += d[i] * (n + 1 - i); const r = (s * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  const hojeBR = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const canais = await ok('GET', '/crm/canais');
  if (!canais.some((c) => c.ativo)) await ok('POST', '/crm/canais', { nome: 'Celular itens 14', tipo: 'evolution' });

  // 14. Contrato gerado no cadastro, link e código pelo WhatsApp.
  const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Consultora Contrato Cadastro', documento: cpf(314159265), telefone1: '27999994141', email: 'contrato.cadastro@exemplo.com', cep: '29100000', logradouro: 'Rua das Flores', numero: '10', bairro: 'Centro', estadoCivil: 'solteira', profissao: 'manicure', cidade: 'Serra', uf: 'ES', modeloTrabalho: 'consignado', status: 'ativo' });
  assert.ok(rep.contratoId, 'contrato gerado no cadastro');
  const ficha = await ok('GET', `/pessoas/${rep.id}`);
  const contrato = ficha.documentos.find((d) => d.id === rep.contratoId);
  assert.equal(contrato.status, 'pendente');
  const env = await ok('POST', `/documentos/${rep.contratoId}/enviar`, { whatsapp: true });
  assert.equal(env.whatsapp, 'enviado');
  // Pedido + contrato numa mensagem só, pelo WhatsApp do sistema.
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }] });
  const mm = await ok('POST', '/maletas', { representanteId: rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: ctx.prods[0].codigoBarras, quantidade: 1 }], liberarExcecao: true });
  const evw = await ok('POST', `/maletas/${mm.id}/enviar-whatsapp`, { pedido: true, catalogo: false, documentos: [rep.contratoId] });
  assert.equal(evw.itens, 2, 'pedido e contrato');
  assert.equal((await chamar('POST', `/maletas/${mm.id}/enviar-whatsapp`, { pedido: false, catalogo: false, documentos: [] })).status, 400, 'nada escolhido');
  const salvo = token;
  token = '';
  const pub = await ok('GET', `/publico/documentos/${contrato.token}`);
  assert.match(pub.telefoneMascarado, /4141$/);
  const c = await ok('POST', `/publico/documentos/${contrato.token}/codigo`, { via: 'whatsapp' });
  assert.match(c.enviadoPara, /^WhatsApp/);
  token = salvo;
  let codigo = null;
  for (let i = 0; i < 20 && !codigo; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const cv = (await ok('GET', '/crm/conversas?aba=todas')).find((x) => x.telefone === '5527999994141');
    if (cv) codigo = (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)).mensagens.map((m) => (m.texto ?? '').match(/\*(\d{6})\*/)?.[1]).find(Boolean) ?? null;
  }
  assert.ok(codigo, 'código chegou no WhatsApp');
  token = '';
  await ok('POST', `/publico/documentos/${contrato.token}/assinar`, { codigo, nome: 'Consultora Contrato Cadastro', cpf: rep.documento, aceite: true });
  token = salvo;
  assert.equal((await ok('GET', `/pessoas/${rep.id}`)).documentos.find((d) => d.id === rep.contratoId).status, 'assinado');

  // 16. Etapa da maleta.
  const aberta = (await ok('GET', '/maletas?aba=abertas'))[0];
  if (aberta) {
    await ok('POST', `/maletas/${aberta.id}/etapa`, { etapa: 'em_transito' });
    assert.equal((await ok('GET', `/maletas/${aberta.id}`)).etapa, 'em_transito');
    assert.equal((await ok('GET', '/maletas?aba=abertas')).find((m) => m.id === aberta.id).etapa, 'em_transito');
    assert.equal((await chamar('POST', `/maletas/${aberta.id}/etapa`, { etapa: 'sumiu' })).status, 400);
  }

  // 17/18. Pix recebidos.
  const emp = (await ok('GET', '/empresas'))[0];
  const cli = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Paula Pix Comprovante', documento: cpf(271000111), telefone1: '27988881212', cidade: 'Vitória', uf: 'ES' });
  const [t1] = [await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: cli.id, descricao: 'Parcela Paula 1', valor: 7300, vencimento: hojeBR(), formaPagamento: 'pix' })].flat();
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  // A IA registrou o comprovante (valor bate com a parcela); o Pix ainda não tinha entrado.
  const comp = await banco.query(`insert into cobranca_comprovantes (pessoa_id, valor, data, pagador, titulo_ids, conferencia) values ($1, 7300, $2, 'Paula Pix', $3::jsonb, '{"valor":true,"data":true,"nome":true}'::jsonb) returning id`, [cli.id, hojeBR(), JSON.stringify([t1.id])]);
  // Pix direto na chave do Asaas: o aviso chega, entra na lista e casa com o comprovante.
  const ev = { id: 'evt_pix_direto_1', event: 'PAYMENT_RECEIVED', payment: { id: 'pay_pix_direto_1', billingType: 'PIX', value: 73, paymentDate: hojeBR(), customer: 'cus_pix_direto' } };
  await ok('PUT', '/integracoes/asaas', { valores: { ASAAS_WEBHOOK_TOKEN: 'token-itens-14-21' } });
  const wh = await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'token-itens-14-21' }, body: JSON.stringify(ev) });
  assert.equal(wh.status, 200, 'aviso do Asaas aceito');
  await ok('PUT', '/integracoes/asaas', { valores: { ASAAS_WEBHOOK_TOKEN: '' } });
  const baixado = (await ok('GET', '/financeiro/pix?status=baixado')).find((p) => p.externoId === 'pay_pix_direto_1');
  assert.ok(baixado, 'Pix entrou e foi baixado sozinho');
  const t1d = (await ok('GET', `/financeiro/titulos?tipo=receber&aba=pagos&busca=${encodeURIComponent('Parcela Paula 1')}`)).itens.find((x) => x.id === t1.id);
  assert.equal(t1d.status, 'pago');
  const compDepois = await banco.query('select status from cobranca_comprovantes where id = $1', [comp.rows[0].id]);
  assert.equal(compDepois.rows[0].status, 'baixado');
  // Extrato do Sicoob (OFX): Pix menor que a parcela, do mesmo CPF → sugestão; a baixa amortiza.
  const [t2] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: cli.id, descricao: 'Parcela Paula 2', valor: 10000, vencimento: hojeBR() });
  const d8 = hojeBR().replace(/-/g, '');
  const ofx = `OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>\n<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>${d8}120000<TRNAMT>40.00<FITID>SIC-1<MEMO>PIX RECEBIDO ${cli.documento} PAULA PIX COMPROVANTE</STMTTRN>\n<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>${d8}<TRNAMT>-15.00<FITID>SIC-2<MEMO>TARIFA</STMTTRN>\n</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const imp = await ok('POST', '/financeiro/pix/importar-ofx', { texto: ofx });
  assert.equal(imp.lidos, 1, 'só o crédito entra');
  assert.equal((await ok('POST', '/financeiro/pix/importar-ofx', { texto: ofx })).novos, 0, 'importar de novo não duplica');
  const pend = (await ok('GET', '/financeiro/pix?status=pendente')).find((p) => p.externoId === 'SIC-1');
  assert.equal(pend.pessoaId, cli.id, 'reconheceu o CPF de quem pagou');
  assert.ok(pend.sugestoes.some((s) => s.id === t2.id && s.motivo === 'mesmo CPF'));
  const bx = await ok('POST', `/financeiro/pix/${pend.id}/baixar`, { tituloIds: [t2.id] });
  assert.equal(bx.baixados[0].parcial, true, 'amortizou');
  const saldo = (await ok('GET', `/financeiro/titulos?tipo=receber&aba=abertos&pessoaId=${cli.id}`)).itens.find((x) => x.descricao === 'Parcela Paula 2 · saldo');
  assert.equal(saldo.valor, 6000);
  await banco.end();

  // 19. Período: este mês pelo vencimento; mês que vem não traz a parcela de hoje.
  const m0 = hojeBR().slice(0, 8) + '01';
  assert.ok((await ok('GET', `/financeiro/titulos?tipo=receber&aba=abertos&pessoaId=${cli.id}&de=${m0}&ate=${hojeBR()}`)).itens.some((x) => x.id === saldo.id));
  const prox = new Date(Date.parse(m0 + 'T12:00:00Z') + 40 * 86400_000).toISOString().slice(0, 8) + '01';
  assert.equal((await ok('GET', `/financeiro/titulos?tipo=receber&aba=abertos&pessoaId=${cli.id}&de=${prox}`)).itens.length, 0);
  // 20. Aba Protestados responde.
  await ok('GET', '/financeiro/titulos?tipo=receber&aba=protestados');
  // 15. Para protestar (aprovação).
  const sug = await ok('GET', '/cobranca/protestos/sugestoes');
  assert.ok(Array.isArray(sug.itens));
});

test('itens 29–37: Instagram no CRM, Fechamento na agenda, 1º acesso sem senha atual, ponto no raio do evento e conferência do rosto', async () => {
  const gestor = token;
  // 29. Instagram (Direct): canal, mensagem chegando vira conversa com o nome/@ da Meta; resposta sai pela API.
  const ig = await ok('POST', '/crm/canais', { nome: 'Instagram Aritana', tipo: 'instagram', config: { igId: 'IG1', token: 'token-meta-ig' } });
  const canais = await ok('GET', '/crm/canais');
  const canalIg = canais.find((c) => c.id === ig.id);
  const [, , tok] = canalIg.webhook.match(/webhooks\/whatsapp\/([^/]+)\/(.+)$/) ?? [];
  const desafio = await fetch(`${API}/webhooks/whatsapp/${ig.id}/${tok}?hub.mode=subscribe&hub.verify_token=${tok}&hub.challenge=123abc`);
  assert.equal(await desafio.text(), '123abc', 'verificação do webhook pela Meta');
  const evento = { object: 'instagram', entry: [{ id: 'IG1', time: Date.now(), messaging: [{ sender: { id: '17840000000000001' }, recipient: { id: 'IG1' }, timestamp: Date.now(), message: { mid: 'mid.entrada.1', text: 'Oi, quero ser revendedora!' } }] }] };
  const wh = await fetch(`${API}/webhooks/whatsapp/${ig.id}/${tok}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(evento) });
  assert.equal(wh.status, 200);
  const cv = (await ok('GET', '/crm/conversas?aba=todas')).find((x) => x.telefone === 'ig:17840000000000001');
  assert.ok(cv, 'conversa do Instagram criada');
  assert.equal(cv.nome ?? cv.contato, 'Bruna Insta');
  const msgs = (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)).mensagens;
  assert.ok(msgs.some((m) => m.texto === 'Oi, quero ser revendedora!'));
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { tipo: 'texto', texto: 'Oi, Bruna! Que bom 😊' });
  const enviado = (await recebidos()).filter((r) => r.caminho.startsWith('/meta-ig/IG1/messages')).pop();
  assert.equal(enviado.corpo.recipient.id, '17840000000000001');
  assert.equal(enviado.corpo.message.text, 'Oi, Bruna! Que bom 😊');
  await ok('PATCH', `/crm/canais/${ig.id}`, { ativo: false });

  // 31. Tipo "Fechamento" na agenda.
  assert.ok((await ok('GET', '/agenda/tipos')).tipos.fechamento, 'tipo Fechamento existe');

  // 37. Evento com ponto no mapa: quem bate dentro do raio fica no local (cerca em "bloquear" desde o teste do RH).
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const ev = await ok('POST', '/eventos', { nome: 'Feira Ponto E2E', inicio: hoje, fim: hoje, latitude: -20.6611, longitude: -40.4977, raioM: 200 });
  assert.equal((await ok('GET', '/eventos')).find((e) => e.id === ev.id).raioM, 200);
  const empresas = await ok('GET', '/empresas');
  const emp = empresas.find((e) => e.cnpj) ?? empresas[0];
  const soPonto = (await ok('GET', '/rh/grupos')).find((g) => g.nome === 'Somente ponto');
  const f = await ok('POST', '/rh/funcionarios', { empresaId: emp.id, nome: 'Vendedora de Feira E2E', cpf: '390.533.447-05', cargo: 'Vendedora', dataAdmissao: hoje, salario: 150000, acesso: { grupoId: soPonto.id } });
  token = '';
  const login = await ok('POST', '/auth/login', { email: '390.533.447-05', senha: f.acessoCriado.senha });
  token = login.token;
  // 36. Primeiro acesso: troca sem digitar a senha provisória de novo.
  await ok('POST', '/auth/trocar-senha', { nova: 'Feira2026' });
  assert.equal((await chamar('POST', '/auth/trocar-senha', { nova: 'OutraSenha1' })).status, 400, 'depois do 1º acesso, pede a senha atual');
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex').toString('base64');
  const c = await ok('POST', '/ponto/marcar', { latitude: -20.6612, longitude: -40.4978, precisao: 10, foto: jpeg });
  assert.equal(c.foraDoLocal, false, 'dentro do raio do evento');
  token = gestor;
  let conf = null;
  for (let i = 0; i < 20 && !conf; i++) {
    await new Promise((r) => setTimeout(r, 200));
    conf = (await ok('GET', '/rh/rosto')).find((x) => x.funcionarioId === f.id) ?? null;
  }
  assert.equal(conf?.resultado, 'referencia', 'a 1ª selfie virou a foto de referência');
  await ok('POST', `/rh/rosto/${conf.id}/revisar`, { revisao: 'ok' });
  assert.ok(!(await ok('GET', '/rh/rosto')).some((x) => x.id === conf.id), 'revisada sai da lista');
});

test('nota fiscal: revenda não sai em NFC-e, NF-e exige cadastro na venda, pendências de NCM', async () => {
  const vendas = await ok('GET', '/vendas');
  const lista = Array.isArray(vendas) ? vendas : vendas.itens;
  const semCliente = lista.find((v) => !v.clienteId && v.status === 'concluida');
  if (semCliente) {
    const r = await chamar('POST', `/fiscal/nfe/venda/${semCliente.id}`);
    assert.equal(r.status, 400);
    assert.match(r.dados.mensagem, /ligue a venda a um cadastro/);
  }
  const revenda = lista.find((v) => v.tipo === 'revenda' && v.status === 'concluida');
  if (revenda) assert.equal((await chamar('POST', `/fiscal/nfce/venda/${revenda.id}`)).status, 400, 'revenda não sai em NFC-e');
  // NF-e de venda sem cliente: o formulário manda CPF/CNPJ e endereço; vira cadastro ligado à venda.
  const dep = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  const pr = (await ok('GET', '/produtos')).itens[0];
  await ok('POST', '/estoque/entradas', { destinoId: dep.id, itens: [{ codigoBarras: pr.codigoBarras, quantidade: 1 }] });
  const vn = await ok('POST', '/vendas', { localId: dep.id, tipo: 'avulsa', itens: [{ codigoBarras: pr.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: pr.preco }] });
  assert.ok(!(await ok('GET', `/fiscal/nfe/venda/${vn.id}/destinatario`))?.nome, 'venda sem cliente: formulário em branco');
  const incompleto = await chamar('POST', `/fiscal/nfe/venda/${vn.id}`, { destinatario: { nome: 'Empresa Teste', documento: '123', cep: '1', logradouro: '', bairro: '', cidade: '', uf: 'E' } });
  assert.equal(incompleto.status, 400, 'formulário incompleto não vai para a SEFAZ');
  const dest = { nome: 'Boutique Teste Ltda', documento: '11.444.777/0001-61', inscricaoEstadual: '', email: 'nota@boutique.test', cep: '29100-000', logradouro: 'Rua das Flores', numero: '10', bairro: 'Centro', cidade: 'Vila Velha', uf: 'es' };
  const nf = await ok('POST', `/fiscal/nfe/venda/${vn.id}`, { destinatario: dest });
  assert.ok(['autorizada', 'processando'].includes(nf.status), nf.mensagem);
  const d2 = await ok('GET', `/fiscal/nfe/venda/${vn.id}/destinatario`);
  assert.deepEqual([d2.nome, d2.documento, d2.tipoDocumento, d2.uf, d2.cidade], ['Boutique Teste Ltda', '11444777000161', 'cnpj', 'ES', 'Vila Velha']);
  assert.equal((await chamar('POST', `/fiscal/nfce/venda/${vn.id}`)).status, 400, 'uma nota só por venda');
  const p = await ok('GET', '/fiscal/pendencias');
  assert.equal(typeof p.produtosSemNcm, 'number');
  assert.equal((await chamar('POST', '/fiscal/ncm-em-lote', { ncm: '123' })).status, 400);
});

test('app da consultora: clientes, venda (maleta e catálogo), promissória, cobrança pela Aritana com crédito, garantia, treinamentos e perfil', async () => {
  const gestor = token;
  const hojeBR = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const mais = (n) => new Date(Date.now() - 3 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
  // Treinamento: a matriz sobe o vídeo (corpo cru) e cadastra.
  const up = await (await fetch(API + '/conteudos/arquivo', { method: 'POST', headers: { authorization: `Bearer ${gestor}`, 'content-type': 'video/mp4' }, body: Buffer.alloc(2048, 7) })).json();
  assert.match(up.arquivo, /^[0-9a-f]{32}\.mp4$/);
  assert.equal(up.tamanho, 2048);
  const ct = await ok('POST', '/conteudos', { secao: 'treinamento', categoria: 'boas_vindas', titulo: 'Bem-vinda à Aritana', arquivo: up.arquivo, mime: up.mime, tamanho: up.tamanho });
  assert.equal((await fetch(API + `/publico/conteudos/${up.arquivo}`)).status, 200, 'vídeo abre no player sem login');
  // Treinamento da equipe (aba Treinamentos do painel): qualquer pessoa logada vê.
  const upE = await (await fetch(API + '/conteudos/arquivo', { method: 'POST', headers: { authorization: `Bearer ${gestor}`, 'content-type': 'video/mp4' }, body: Buffer.alloc(1024, 3) })).json();
  const equipe = await ok('POST', '/conteudos', { secao: 'equipe', categoria: 'sistema', titulo: 'Guia completo da Plataforma Aritana', descricao: '0:00 Abertura\n0:15 Entrar', arquivo: upE.arquivo, mime: upE.mime, tamanho: upE.tamanho });
  const lista = await ok('GET', '/treinamentos');
  assert.ok(lista.some((c) => c.id === equipe.id && c.url.endsWith(upE.arquivo)));
  assert.equal((await chamar('POST', '/conteudos', { secao: 'outra', categoria: 'x1', titulo: 'Inválido', arquivo: upE.arquivo, mime: 'video/mp4', tamanho: 1 })).status, 400);
  await ok('PUT', '/configuracoes/chave/portal_consultora', { whatsappMatriz: '27999990000', taxaCobrancaPb: 1000, termoCobranca: 'Termo de teste do serviço de cobrança da Aritana.' });

  // Consultora nova (os dados de teste foram apagados antes) e uma peça no depósito para vender pelo catálogo.
  const cpfC = (base) => { const d = String(base).padStart(9, '0').slice(0, 9).split('').map(Number); for (const n of [9, 10]) { let s2 = 0; for (let i = 0; i < n; i++) s2 += d[i] * (n + 1 - i); const r = (s2 * 10) % 11; d.push(r === 10 ? 0 : r); } return d.join(''); };
  const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Consultora App Vendas', documento: cpfC(161803398), telefone1: '27999993131', cidade: 'Serra', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 500000 });
  const deposito = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'deposito');
  const prod = await ok('POST', '/produtos', { descricao: 'Anel Vendas App E2E', referencia: 'APPV1', preco: 9990, custo: 3000, exibeCatalogo: true });
  await ok('POST', '/estoque/entradas', { destinoId: deposito.id, motivo: 'Teste do app', itens: [{ codigoBarras: prod.codigoBarras, quantidade: 5 }] });
  // Consultora entra pelo link e usa o app.
  const link = await ok('POST', `/portal/gerar-link/${rep.id}`);
  token = '';
  token = (await ok('POST', `/portal/link/${link.token}`)).token;
  const treinos = await ok('GET', '/portal/conteudos?secao=treinamento');
  assert.ok(treinos.some((c) => c.id === ct.id && !c.visto));
  assert.ok(!treinos.some((c) => c.id === equipe.id), 'treinamento da equipe não aparece no app da consultora');
  await ok('POST', `/portal/conteudos/${ct.id}/visto`);
  assert.ok((await ok('GET', '/portal/conteudos?secao=treinamento')).find((c) => c.id === ct.id).visto);
  assert.equal((await chamar('PATCH', '/portal/perfil', { asaasWalletId: 'errado' })).status, 400);
  const perfil = await ok('PATCH', '/portal/perfil', { chavePix: 'rep@pix.com' });
  assert.equal(perfil.chavePix, 'rep@pix.com');
  assert.equal(perfil.whatsappMatriz, '27999990000');

  // Conta Asaas aberta pelo app (subconta, modelo padrão): precisa do aceite e do cadastro completo.
  assert.equal((await chamar('POST', '/portal/perfil/asaas/abrir', { aceite: false, renda: 2500 })).status, 400);
  const semDados = await chamar('POST', '/portal/perfil/asaas/abrir', { aceite: true, renda: 2500 });
  assert.equal(semDados.status, 400);
  assert.match(JSON.stringify(semDados.dados), /Complete o cadastro/);
  assert.ok((await ok('GET', '/portal/perfil')).faltaParaAbrirConta.length > 0);
  await ok('PATCH', '/portal/perfil', { email: 'consultora.vendas@exemplo.com', cep: '29166000', logradouro: 'Rua das Flores', numero: '77', bairro: 'Laranjeiras' });
  token = gestor;
  await ok('PATCH', `/pessoas/${rep.id}`, { nascimento: '1990-05-10' });
  const link2 = await ok('POST', `/portal/gerar-link/${rep.id}`);
  token = '';
  token = (await ok('POST', `/portal/link/${link2.token}`)).token;
  const aberta = await ok('POST', '/portal/perfil/asaas/abrir', { aceite: true, renda: 2500 });
  assert.equal(aberta.status, 'criada');
  assert.match(aberta.walletId, /^0000aaaa-/);
  assert.equal(aberta.perfil.asaasContaStatus, 'criada');
  assert.equal(aberta.perfil.recebeDireto, false, 'conta ainda sem aprovação não recebe split');
  assert.equal(JSON.stringify(aberta).includes('chave-da-subconta-descartada'), false, 'a chave da subconta não pode ser guardada nem devolvida');
  assert.equal((await chamar('POST', '/portal/perfil/asaas/abrir', { aceite: true, renda: 2500 })).status, 400, 'não abre duas vezes');
  assert.equal((await ok('POST', '/portal/perfil/asaas/enviei')).asaasContaStatus, 'documentos_enviados');

  const cli = await ok('POST', '/portal/clientes', { nome: 'Cliente da Consultora', telefone: '27988887777', documento: '529.982.247-25', cep: '29100000', logradouro: 'Rua A', numero: '10', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES', nascimento: '1990-05-10' });
  const pecas = await ok('GET', '/portal/pecas-venda?busca=Vendas App');
  const item = pecas.maleta[0] ? { produtoId: pecas.maleta[0].produtoId, quantidade: 1, origem: 'maleta', preco: pecas.maleta[0].preco } : { produtoId: pecas.matriz[0].produtoId, quantidade: 1, origem: 'matriz', preco: pecas.matriz[0].preco };
  assert.ok(item.produtoId, 'tem peça para vender');
  const total = item.preco;
  const p1 = Math.floor(total / 2);
  assert.equal((await chamar('POST', '/portal/vendas', { clienteId: cli.id, itens: [{ produtoId: item.produtoId, quantidade: 1, origem: item.origem }], forma: 'prazo', parcelas: [{ valor: 1, vencimento: mais(30) }], entrega: 'retirar' })).status, 400, 'parcelas precisam somar o total');
  // A mesma peça repetida no pedido soma: não deixa vender mais do que há na maleta.
  if (item.origem === 'maleta') {
    const repetida = Array.from({ length: pecas.maleta[0].disponivel + 1 }, () => ({ produtoId: item.produtoId, quantidade: 1, origem: 'maleta' }));
    assert.equal((await chamar('POST', '/portal/vendas', { clienteId: cli.id, itens: repetida, forma: 'avista' })).status, 400, 'peça repetida não passa do que há na maleta');
  }
  assert.equal((await chamar('POST', `/portal/vendas/${cli.id}/parcelas/1`, { pago: true })).status, 404);
  const v = await ok('POST', '/portal/vendas', { clienteId: cli.id, itens: [{ produtoId: item.produtoId, quantidade: 1, origem: item.origem }], forma: 'prazo', parcelas: [{ valor: p1, vencimento: mais(30) }, { valor: total - p1, vencimento: mais(60) }], entrega: 'retirar' });
  assert.equal(v.status, 'aberta');
  const cs = await ok('GET', '/portal/clientes');
  assert.equal(cs.find((c) => c.id === cli.id).aberto, total, 'a cliente deve a venda');
  const prom = await ok('POST', `/portal/vendas/${v.id}/promissoria`);
  const pubDoc = await (await fetch(API + `/publico/documentos/${prom.token}`)).json();
  assert.match(pubDoc.conteudo, /NOTA PROMISSÓRIA/);
  assert.match(pubDoc.conteudo, /Cliente da Consultora/);
  // Cobrança pela Aritana: precisa do aceite; depois vira título da Aritana e a consultora não marca mais pago.
  const semAceite = await chamar('POST', `/portal/vendas/${v.id}/cobranca`);
  assert.equal(semAceite.status, 400);
  await ok('POST', '/portal/cobranca/aceite');
  const cob = await ok('POST', `/portal/vendas/${v.id}/cobranca`);
  assert.equal(cob.parcelas, 2);
  assert.equal(cob.split, false, 'conta Asaas ainda não aprovada: vai como crédito');
  const venda = (await ok('GET', '/portal/vendas')).find((x) => x.id === v.id);
  assert.equal(venda.status, 'em_cobranca');
  const euApp = await ok('GET', '/portal/eu');
  assert.equal(euApp.sessaoNova, undefined, 'sessão nova não é trocada à toa');
  const garantia = await ok('POST', '/portal/garantias', { referencia: 'peça-sem-cadastro-123', defeito: 'A pedra soltou com uma semana de uso', clienteId: cli.id, fotos: [Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex').toString('base64')] });
  assert.ok(garantia.numero);
  token = gestor;
  assert.equal((await chamar('POST', `/pessoas/${rep.id}/asaas-status`, { status: 'valendo' })).status, 400);
  assert.equal((await ok('POST', `/pessoas/${rep.id}/asaas-status`, { status: 'aprovada' })).status, 'aprovada');
  assert.equal((await chamar('POST', `/pessoas/${cli.id}/asaas-status`, { status: 'aprovada' })).status, 400, 'só quem abriu a conta pelo app');

  // A cliente paga a 1ª parcela: a consultora ganha o crédito (menos 10% da taxa).
  const t1 = venda.parcelas.find((p) => p.numero === 1);
  await ok('PUT', '/integracoes/asaas', { valores: { ASAAS_WEBHOOK_TOKEN: 'token-consultora' } });
  const wh = await fetch(API + '/webhooks/asaas', { method: 'POST', headers: { 'content-type': 'application/json', 'asaas-access-token': 'token-consultora' }, body: JSON.stringify({ id: 'evt_cons_1', event: 'PAYMENT_RECEIVED', payment: { id: 'pay_x_cons', value: p1 / 100, paymentDate: hojeBR(), externalReference: t1.tituloId } }) });
  assert.equal(wh.status, 200);
  await ok('PUT', '/integracoes/asaas', { valores: { ASAAS_WEBHOOK_TOKEN: '' } });
  const emCob = (await ok('GET', '/consultoras/vendas?status=em_cobranca')).find((x) => x.id === v.id);
  assert.ok(emCob.parcelas.find((p) => p.numero === 1).pagoEm, '1ª parcela paga');
  // A consultora continua podendo cobrar: recebeu a 2ª direto da cliente e registra no app.
  token = (await (async () => { const l = await ok('POST', `/portal/gerar-link/${rep.id}`); token = ''; return (await ok('POST', `/portal/link/${l.token}`)).token; })());
  const rec = await ok('POST', `/portal/vendas/${v.id}/parcelas/2`, { pago: true });
  assert.equal(rec.taxa, Math.round((total - p1) * 0.1), 'só a taxa da cobrança sai da comissão');
  const ext = await ok('GET', '/portal/extrato');
  assert.ok(ext.creditos.some((c) => c.valor === Math.round(p1 * 0.9)), 'crédito da 1ª parcela (90%)');
  assert.ok(ext.creditos.some((c) => c.valor === -Math.round((total - p1) * 0.1)), 'taxa da 2ª recebida direto descontada');
  assert.equal((await ok('GET', '/portal/vendas')).find((x) => x.id === v.id).status, 'quitada');
  token = gestor;
  const os = (await ok('GET', '/garantia/ordens?status=abertas')).find((o) => o.numero === garantia.numero);
  assert.equal(os.origem, 'portal');
  assert.equal(os.fotos.length, 1);
  // Sem peça para trocar: crédito do que ela pagou (etiqueta − comissão), que abate no próximo acerto.
  const val = await ok('GET', `/garantia/ordens/${os.id}/valores`);
  assert.ok(val.credito.valor >= 0 && /etiqueta/.test(val.credito.explicacao), 'peça sem cadastro: sugere 0 e a equipe digita');
  val.credito.valor = 3000;
  const repOs = (await ok('GET', `/garantia/ordens/${os.id}`)).representanteId;
  const antes = (await ok('GET', `/maletas/situacao/${repOs}`)).saldoCredito;
  await ok('POST', `/garantia/ordens/${os.id}/decisao`, { decisao: 'credito', valorCredito: val.credito.valor, receberPeca: false });
  assert.equal((await ok('GET', `/maletas/situacao/${repOs}`)).saldoCredito, antes + val.credito.valor);
  const fim = await ok('GET', `/garantia/ordens/${os.id}`);
  assert.deepEqual([fim.decisao, fim.status], ['credito', 'concluida']);
  assert.match(fim.motivoDecisao, /Crédito de/);
});

test('número: horário da equipe e especialistas; pedidos por período; boleto da pré-baixa; churn, renovações e pedidos ativos', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Comercial Hemilly', tipo: 'evolution' });
  const esp = await ok('POST', '/crm/ia-agentes', { funcao: 'revenda_e2e', nome: 'Quero revender E2E', quando: 'Quer revender ou consignar.', instrucoes: '', conhecimento: '', ativo: true, ordem: 9, canais: [] });
  const ed = await ok('PATCH', `/crm/canais/${c.id}`, { atendimentoAtivo: true, atendimentoInicio: '09:00', atendimentoFim: '18:00', atendimentoDias: [5, 1, 2, 3, 4], avisoForaHorario: true, mensagemForaHorario: 'Voltamos {{retorno}}.', iaEspecialistas: [esp.id] });
  assert.equal(ed.atendimentoAtivo, true);
  assert.deepEqual(ed.atendimentoDias, [1, 2, 3, 4, 5]);
  assert.deepEqual(ed.iaEspecialistas, [esp.id]);
  assert.equal((await chamar('PATCH', `/crm/canais/${c.id}`, { atendimentoInicio: '18:00', atendimentoFim: '09:00' })).status, 400);
  await ok('DELETE', `/crm/canais/${c.id}`);

  // Pedidos por período (data de retirada, acerto ou baixa).
  assert.deepEqual(await ok('GET', '/maletas?aba=abertas&de=2000-01-01&ate=2000-01-02'), []);
  const abertas = await ok('GET', '/maletas?aba=abertas');
  const noAno = await ok('GET', `/maletas?aba=abertas&campoData=acerto&de=2000-01-01&ate=2100-12-31`);
  assert.equal(noAno.length, abertas.length);
  assert.ok(Array.isArray(await ok('GET', '/maletas?aba=acertadas&campoData=baixa&de=2000-01-01')));

  // Boleto da pré-baixa: prévia do valor; sem Asaas (ou sem vendas lançadas) não emite.
  if (abertas[0]) {
    const pv = await ok('GET', `/maletas/${abertas[0].id}/boleto-prebaixa`);
    assert.equal(typeof pv.valor, 'number');
    assert.equal((await chamar('POST', `/maletas/${abertas[0].id}/boleto-prebaixa`)).status, 400);
  }
  const cfg = await ok('GET', '/configuracoes/padrao/boleto_prebaixa');
  assert.equal(cfg.diasAntes, 5);

  // Painel: consignado do mês; metas de equipe (churn é teto) e fontes do scorecard por pessoa.
  const ini = await ok('GET', '/painel/inicio');
  assert.equal(typeof ini.consignado.ativos, 'number');
  assert.equal(typeof ini.consignado.renovacoes, 'number');
  assert.equal(typeof ini.consignado.churn, 'number');
  const comp = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  const antes = await ok('GET', `/metas?competencia=${comp}`);
  const m = await ok('PUT', '/metas', { competencia: comp, metas: [{ tipo: 'maletas_ativas', valor: 100 }, { tipo: 'renovacoes', valor: 30 }, { tipo: 'churn', valor: 5 }] });
  assert.equal(m.linhas.find((l) => l.tipo === 'churn').menor, true);
  assert.equal(m.linhas.find((l) => l.tipo === 'maletas_ativas').realizado, ini.consignado.ativos);
  await ok('PUT', '/metas', { competencia: comp, metas: antes.linhas.map((l) => ({ tipo: l.tipo, localId: l.localId, valor: l.meta })) });
  const fontes = (await ok('GET', '/scorecard/regras')).fontes.map((f) => f.chave);
  for (const f of ['pedidos_ativos', 'renovacoes', 'churn', 'churn_percentual']) assert.ok(fontes.includes(f), f);
});

test('formulários: excluir uma resposta e o formulário inteiro', async () => {
  const f = await ok('POST', '/formularios', { titulo: 'Teste excluir E2E', descricao: null, campos: [{ id: 'nota', tipo: 'nota', rotulo: 'Nota', obrigatorio: true }], acao: 'nenhuma', mensagemFinal: null, consentimento: null });
  const salvo = token;
  token = '';
  await ok('POST', `/publico/formularios/${f.slug}`, { respostas: { nota: 9 } });
  await ok('POST', `/publico/formularios/${f.slug}`, { respostas: { nota: 3 } });
  token = salvo;
  const r = await ok('GET', `/formularios/${f.id}/respostas`);
  assert.equal(r.total, 2);
  await ok('DELETE', `/formularios/${f.id}/respostas/${r.linhas[0].id}`);
  assert.equal((await ok('GET', `/formularios/${f.id}/respostas`)).total, 1);
  assert.equal((await ok('DELETE', `/formularios/${f.id}`)).respostasApagadas, 1);
  assert.equal((await chamar('GET', `/publico/formularios/${f.slug}`)).status, 404);
  assert.ok(!(await ok('GET', '/formularios')).some((x) => x.id === f.id));
});

test('ambiente de teste da IA: responde sem mandar nada no WhatsApp e sem gravar conversa', async () => {
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const antes = (await ok('GET', '/crm/conversas?status=todas')).length ?? null;
  const r = await ok('POST', '/crm/ia-agente/testar', { canalId: null, mensagens: [{ de: 'cliente', texto: 'Oi, quero saber o preço de um brinco' }], horario: 'fora', nome: 'Juliana' });
  assert.ok(Array.isArray(r.passos));
  assert.ok(typeof r.resposta === 'string' && (r.resposta.length > 0 || r.passar), 'responde ou passa para a equipe');
  if (antes !== null) assert.equal((await ok('GET', '/crm/conversas?status=todas')).length, antes, 'não cria conversa');
  assert.equal((await chamar('POST', '/crm/ia-agente/testar', { mensagens: [{ de: 'ia', texto: 'Olá' }] })).status, 400, 'precisa terminar com a mensagem da cliente');
});

test('agente: espera sorteada antes de responder (de X a Y segundos)', async () => {
  const atual = await ok('GET', '/crm/ia-agente');
  const r = await ok('PUT', '/crm/ia-agente', { ativo: atual.ativo, canais: atual.canais, esperaMinS: 20, esperaMaxS: 180 });
  assert.equal(r.esperaMinS, 20);
  assert.equal(r.esperaMaxS, 180);
  assert.equal((await ok('GET', '/crm/ia-agente')).esperaMaxS, 180);
  assert.equal((await chamar('PUT', '/crm/ia-agente', { ativo: atual.ativo, esperaMinS: 200, esperaMaxS: 10 })).status, 400);
  await ok('PUT', '/crm/ia-agente', { ativo: atual.ativo, canais: atual.canais, esperaMinS: 7, esperaMaxS: 7 });
});

test('modo reserva: a equipe responde primeiro; a IA entra depois do prazo e para quando alguém da equipe escreve', async () => {
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const c = await ok('POST', '/crm/canais', { nome: 'Reserva', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const chegar = (tel, texto) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `RS${++n}` }, pushName: 'Lead Reserva', message: { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms) => new Promise((r) => setTimeout(r, ms));
  const conversa = async (tel) => (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === tel);
  // Cada vez que a IA entra pelo modo reserva fica uma nota (a resposta em si depende dos especialistas do teste).
  const daIa = async (id) => (await ok('GET', `/crm/conversas/${id}/mensagens`)).mensagens.filter((m) => m.direcao === 'interna' && m.texto?.includes('modo reserva')).length;
  const antes = await ok('GET', '/crm/ia-agente');
  const r = await ok('PUT', '/crm/ia-agente', { ...antes, especialistas: undefined, ligada: undefined, ativo: true, canais: [c.id], reserva: true, reservaMin: 5 });
  assert.deepEqual([r.reserva, r.reservaMin], [true, 5]);

  // Número sem horário conta como equipe disponível: a IA espera o prazo antes de começar.
  await chegar('5527933331111', 'Oi, quero revender');
  await espera(300);
  const cv = await conversa('5527933331111');
  assert.equal(await daIa(cv.id), 0, 'dentro do prazo, a IA não responde');
  await espera(3300);
  assert.equal(await daIa(cv.id), 1, 'ninguém respondeu: a IA entrou');

  // A equipe escreveu: a IA para; se a pessoa responder e ninguém responder no prazo, ela volta.
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Oi! Aqui é a Hemilly.' });
  await chegar('5527933331111', 'Oi Hemilly, como funciona?');
  await espera(300);
  assert.equal(await daIa(cv.id), 1);
  await espera(3300);
  assert.equal(await daIa(cv.id), 2, 'mensagem ficou sem resposta: a IA voltou');

  // A equipe respondeu dentro do prazo: a IA não entra.
  await chegar('5527933331111', 'E a maleta?');
  await espera(300);
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Te explico já!' });
  await espera(3300);
  assert.equal(await daIa(cv.id), 2, 'a equipe respondeu a tempo');

  await ok('PUT', '/crm/ia-agente', { ...antes, especialistas: undefined, ligada: undefined });
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('revendedora já aprovada que volta a escrever não vira "Nova candidata" de novo', async () => {
  const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
  const rev = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'revendedoras');
  const c = await ok('POST', '/crm/canais', { nome: 'Recrutamento volta', tipo: 'evolution', funilEntradaId: funil.id });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  const manda = async (id) => {
    await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: '5527944447777@s.whatsapp.net', fromMe: false, id }, pushName: 'Volta Aprovada', message: { conversation: 'Oi de novo' }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
    await new Promise((r) => setTimeout(r, 500));
  };
  await manda('VA1');
  const [primeiro] = await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Volta Aprovada`);
  assert.ok(primeiro, 'primeira mensagem cria o card de candidata');
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  await banco.query(`update crm_leads set status = 'ganho' where id = $1`, [primeiro.id]);
  await banco.end();
  await manda('VA2');
  const abertos = (await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Volta Aprovada`)).filter((l) => l.status === 'aberto');
  assert.equal(abertos.length, 0, 'não nasce outro card de candidata');
  if (rev) assert.ok((await ok('GET', `/crm/leads?funilId=${rev.id}&busca=Volta Aprovada`)).some((l) => l.status === 'aberto'), 'vai para o funil das revendedoras');
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('gatilhos novos: conversa respondida pela 1ª vez e formulário respondido movem o card; reenvio de mensagem automática', async () => {
  const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
  const [e1, e2, e3] = funil.etapas;
  const c = await ok('POST', '/crm/canais', { nome: 'Gatilhos novos', tipo: 'evolution', funilEntradaId: funil.id });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  const g1 = await ok('POST', '/crm/gatilhos', { nome: 'Respondeu: em contato', funilId: funil.id, evento: 'primeira_resposta', acoes: [{ tipo: 'mover_etapa', etapaId: e2.id }] });
  const f = await ok('POST', '/formularios', { titulo: 'Pré-cadastro gatilho', descricao: null, campos: [{ id: 'nome', tipo: 'texto', rotulo: 'Nome', obrigatorio: true, papel: 'nome' }, { id: 'tel', tipo: 'telefone', rotulo: 'WhatsApp', obrigatorio: true, papel: 'telefone' }], acao: 'nenhuma', mensagemFinal: null, consentimento: null });
  const g2 = await ok('POST', '/crm/gatilhos', { nome: 'Pré-cadastro feito', funilId: funil.id, evento: 'formulario_respondido', parametro: f.slug, acoes: [{ tipo: 'mover_etapa', etapaId: e3.id }] });
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: '5527944441111@s.whatsapp.net', fromMe: false, id: 'GT1' }, pushName: 'Lead Gatilho', message: { conversation: 'Oi' }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  await new Promise((r) => setTimeout(r, 400));
  const cv = (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === '5527944441111');
  const card = async () => (await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Lead Gatilho`))[0];
  assert.equal((await card()).etapaId, e1.id, 'card novo na primeira etapa');
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Oi! Tudo bem?' });
  for (let i = 0; i < 100 && (await card()).etapaId !== e2.id; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await card()).etapaId, e2.id, 'respondeu: foi para a segunda etapa');
  // Link do formulário mandado na conversa ganha o rastreio do card (?l=).
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: `Preencha aqui: https://aritana.wideic.com/f/${f.slug}` });
  const enviada = (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)).mensagens.filter((m) => m.direcao === 'saida').pop().texto;
  const l = /[?&]l=([0-9a-f-]{36})/.exec(enviada)?.[1];
  assert.equal(l, (await card()).id, 'link rastreado com o card');
  // Preencheu com OUTRO telefone: pelo rastreio, a resposta cai no card certo, com as respostas anotadas.
  const salvo = token;
  token = '';
  await ok('POST', `/publico/formularios/${f.slug}`, { respostas: { nome: 'Lead Gatilho', tel: '(27) 95555-0000' }, origem: { l } });
  token = salvo;
  for (let i = 0; i < 80 && (await card()).etapaId !== e3.id; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await card()).etapaId, e3.id, 'respondeu o formulário: terceira etapa');
  const hist = await ok('GET', `/crm/leads/${l}`);
  assert.ok(hist.eventos.some((ev) => ev.texto.includes('Respondeu o formulário') && ev.texto.includes('pelo link da conversa') && /95555/.test(ev.texto.replace(/\D/g, ''))), 'as respostas ficam no card');
  for (const g of [g1, g2]) await ok('DELETE', `/crm/gatilhos/${g.id}`);
  await ok('DELETE', `/formularios/${f.id}`);
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('gatilho "lead agendado": marcar compromisso na Agenda move o card (só o tipo escolhido)', async () => {
  const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
  const [e1, e2] = funil.etapas;
  const lead = await ok('POST', '/crm/leads', { funilId: funil.id, etapaId: e1.id, nome: 'Lead Agendado Teste', telefone: '(27) 96666-1212' });
  const g = await ok('POST', '/crm/gatilhos', { nome: 'Agendou entrevista', funilId: funil.id, evento: 'lead_agendado', parametro: 'entrevista', acoes: [{ tipo: 'mover_etapa', etapaId: e2.id }] });
  const card = async () => (await ok('GET', `/crm/leads/${lead.id}`)).etapaId;
  const inicio = (min) => new Date(Date.now() + min * 60_000).toISOString();
  const outro = await ok('POST', '/agenda', { tipo: 'outro', inicio: inicio(30 * 24 * 60), duracaoMin: 30, online: false, leadId: lead.id, avisar: false });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await card(), e1.id, 'outro tipo de compromisso não move');
  const a = await ok('POST', '/agenda', { tipo: 'entrevista', inicio: inicio(30 * 24 * 60 + 60), duracaoMin: 30, online: true, leadId: lead.id, avisar: false });
  for (let i = 0; i < 100 && (await card()) !== e2.id; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await card(), e2.id, 'entrevista marcada: card foi para a segunda etapa');
  for (const c of [outro, a]) await ok('POST', `/agenda/${c.id}/situacao`, { status: 'cancelado', motivo: 'teste' });
  await ok('DELETE', `/crm/gatilhos/${g.id}`);
});

test('conversas: busca por nome ou telefone procura em todas as abas, com ou sem o 9', async () => {
  const canal = await ok('POST', '/crm/canais', { nome: 'Busca abas', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(canal.config.instancia)}`);
  const c = await ok('POST', '/crm/conversas/nova', { canalId: canal.id, telefone: '(27) 97777-3434', nome: 'Busca Todas Abas' });
  await ok('POST', `/crm/conversas/${c.id}/resolver`, {});
  const porNome = await ok('GET', `/crm/conversas?aba=minhas&busca=${encodeURIComponent('Busca Todas')}`);
  assert.ok(porNome.some((x) => x.id === c.id), 'acha mesmo fora da aba aberta');
  const sem9 = await ok('GET', `/crm/conversas?aba=minhas&busca=2777773434`);
  assert.ok(sem9.some((x) => x.id === c.id), 'acha pelo telefone sem o 9');
  await ok('DELETE', `/crm/canais/${canal.id}`);
});

test('assistente: fixar e renomear conversa (o nome dado não é trocado)', async () => {
  const s = await ok('POST', '/assistente/sessoes', {});
  const r = await ok('PATCH', `/assistente/sessoes/${s.id}`, { titulo: 'Minha conversa fixa', fixada: true });
  assert.deepEqual([r.titulo, r.fixada], ['Minha conversa fixa', true]);
  const lista = await ok('GET', '/assistente/sessoes');
  assert.equal(lista[0].id, s.id, 'fixada vem primeiro');
  assert.equal((await chamar('PATCH', `/assistente/sessoes/${s.id}`, { titulo: '  ' })).status, 400);
  await ok('PATCH', `/assistente/sessoes/${s.id}`, { fixada: false });
  assert.equal((await ok('GET', '/assistente/sessoes')).find((x) => x.id === s.id).fixada, false);
  await ok('DELETE', `/assistente/sessoes/${s.id}`);
});

test('tarefa do card: editar (texto, horário, responsável) e excluir', async () => {
  const funil = (await ok('GET', '/crm/funis'))[0];
  const lead = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Tarefa Editável', telefone: '27966660000' });
  const t = await ok('POST', `/crm/leads/${lead.id}/tarefas`, { titulo: 'Ligar', venceEm: '2030-01-10T10:00' });
  const e = await ok('PATCH', `/crm/tarefas/${t.id}`, { titulo: 'Ligar e marcar entrevista', venceEm: '2030-01-11T15:30:00-03:00', responsavelId: null });
  assert.equal(e.titulo, 'Ligar e marcar entrevista');
  assert.equal(e.responsavelId, null);
  assert.equal(new Date(e.venceEm).toISOString(), '2030-01-11T18:30:00.000Z');
  assert.equal((await chamar('PATCH', `/crm/tarefas/${t.id}`, { titulo: 'x' })).status, 400);
  await ok('DELETE', `/crm/tarefas/${t.id}`);
  const d = await ok('GET', `/crm/leads/${lead.id}`);
  assert.equal(d.tarefas.length, 0);
  assert.ok(d.eventos.some((ev) => ev.texto.includes('Tarefa excluída')));
});

test('formulário acompanhado no card: abriu, o que digitou sem enviar, tentativa com erro e enviado', async () => {
  const funil = (await ok('GET', '/crm/funis'))[0];
  const lead = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Rascunho Teste', telefone: '27977770000' });
  const f = await ok('POST', '/formularios', { titulo: 'Pré-cadastro rascunho', descricao: null, campos: [{ id: 'nome', tipo: 'texto', rotulo: 'Nome', obrigatorio: true, papel: 'nome' }, { id: 'tel', tipo: 'telefone', rotulo: 'WhatsApp', obrigatorio: true, papel: 'telefone' }, { id: 'cidade', tipo: 'texto', rotulo: 'Cidade', obrigatorio: true }], acao: 'nenhuma', mensagemFinal: null, consentimento: null });
  const salvo = token;
  token = '';
  await ok('POST', `/publico/formularios/${f.slug}/rascunho`, { l: lead.id, abriu: true, valores: {} });
  await ok('POST', `/publico/formularios/${f.slug}/rascunho`, { l: lead.id, valores: { nome: 'Rascunho Teste', cidade: 'Iconha' } });
  token = salvo;
  let d = await ok('GET', `/crm/leads/${lead.id}`);
  assert.equal(d.formularios.length, 1);
  assert.equal(d.formularios[0].enviadoEm, null);
  assert.deepEqual(d.formularios[0].respostas.map((r) => r.valor), ['Rascunho Teste', 'Iconha'], 'o que digitou já está no card');
  assert.ok(d.eventos.some((e) => e.texto.includes('Abriu o formulário')));
  // Sem link rastreado, mas com o telefone do card digitado: também acompanha. Tentou enviar faltando campo: fica o erro.
  token = '';
  assert.equal((await chamar('POST', `/publico/formularios/${f.slug}`, { respostas: { nome: 'Rascunho Teste', tel: '27977770000' } })).status, 400);
  token = salvo;
  d = await ok('GET', `/crm/leads/${lead.id}`);
  assert.match(d.formularios[0].tentativaErro, /Cidade/);
  assert.ok(d.eventos.some((e) => e.texto.includes('Tentou enviar')));
  token = '';
  await ok('POST', `/publico/formularios/${f.slug}`, { respostas: { nome: 'Rascunho Teste', tel: '27977770000', cidade: 'Iconha' }, origem: { l: lead.id } });
  token = salvo;
  d = await ok('GET', `/crm/leads/${lead.id}`);
  assert.ok(d.formularios[0].enviadoEm, 'marcado como enviado');
  assert.ok(d.eventos.some((e) => e.texto.includes('Respondeu o formulário')));
  await ok('DELETE', `/formularios/${f.id}`);
});

test('conversas: escolher mais antigas ou mais recentes primeiro', async () => {
  for (const aba of ['fila', 'resolvidas']) {
    const a = await ok('GET', `/crm/conversas?aba=${aba}&ordem=antigas`);
    const r = await ok('GET', `/crm/conversas?aba=${aba}&ordem=recentes`);
    assert.equal(a.length, r.length);
    const semFixadas = (l) => l.filter((x) => !x.fixada).map((x) => x.id);
    if (semFixadas(a).length > 1) assert.notDeepEqual(semFixadas(a), semFixadas(r), `${aba}: a ordem muda`);
  }
});

test('tarefas na agenda: temas (e tema novo), filtro por usuário e cada um vê só a própria agenda', async () => {
  const temas = await ok('GET', '/agenda/temas');
  assert.ok(temas.includes('Garantia') && temas.includes('Reunião'));
  assert.ok((await ok('POST', '/agenda/temas', { tema: 'Visita' })).includes('Visita'));
  const funil = (await ok('GET', '/crm/funis'))[0];
  const lead = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Agenda Tarefa', telefone: '27988880000' });
  const g = await ok('POST', '/grupos', { nome: 'Atendimento agenda teste', permissoes: { crm: ['ver', 'criar', 'editar'], agenda: ['ver', 'criar'] } });
  const u = await ok('POST', '/usuarios', { nome: 'Atendente Agenda', email: 'atend.agenda@aritana.local', grupoId: g.id });
  const amanha = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const minha = await ok('POST', `/crm/leads/${lead.id}/tarefas`, { titulo: 'Acompanhar a garantia', tema: 'Garantia', venceEm: `${amanha}T10:00:00-03:00`, responsavelId: u.id });
  await ok('POST', `/crm/leads/${lead.id}/tarefas`, { titulo: 'Reunião da gestão', tema: 'Reunião', venceEm: `${amanha}T11:00:00-03:00` });
  const de = new Date().toISOString(); const ate = new Date(Date.now() + 3 * 86400_000).toISOString();
  const todas = await ok('GET', `/agenda/tarefas?de=${de}&ate=${ate}`);
  assert.ok(todas.some((t) => t.id === minha.id && t.tema === 'Garantia' && t.card));
  assert.deepEqual((await ok('GET', `/agenda/tarefas?de=${de}&ate=${ate}&responsavelId=${u.id}`)).map((t) => t.id), [minha.id], 'filtro por usuário');
  assert.ok((await ok('GET', `/agenda/tarefas?de=${de}&ate=${ate}&tema=Reunião`)).every((t) => t.tema === 'Reunião'), 'filtro por tema');
  const admin = token;
  token = (await ok('POST', '/auth/login', { email: 'atend.agenda@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'AtendAgenda2026x' });
  assert.equal((await ok('GET', '/agenda/tipos')).equipe, false);
  assert.deepEqual((await ok('GET', `/agenda/tarefas?de=${de}&ate=${ate}`)).map((t) => t.id), [minha.id], 'sem visão da equipe: só a própria');
  assert.deepEqual((await ok('GET', `/agenda/tarefas?de=${de}&ate=${ate}&responsavelId=ninguem`)).map((t) => t.id), [minha.id], 'não consegue ver a dos outros');
  token = admin;
  assert.equal((await ok('GET', '/agenda/tipos')).equipe, true);
});

test('card: levar para outro funil (com etapa) fica no histórico', async () => {
  const funis = await ok('GET', '/crm/funis');
  const rec = funis.find((f) => f.tipo === 'recrutamento');
  const cli = funis.find((f) => f.tipo === 'clientes');
  const card = await ok('POST', '/crm/leads', { funilId: rec.id, nome: 'Troca de Funil', telefone: '27999001122', titulo: 'Troca de funil' });
  const etapa = cli.etapas[1] ?? cli.etapas[0];
  await ok('PATCH', `/crm/leads/${card.id}`, { funilId: cli.id, etapaId: etapa.id });
  const d = await ok('GET', `/crm/leads/${card.id}`);
  assert.deepEqual([d.funilId, d.etapaId], [cli.id, etapa.id]);
  assert.ok(d.eventos.some((e) => e.tipo === 'etapa' && e.texto.startsWith(`Mudou do funil "${rec.nome}" para "${cli.nome}"`)));
  await ok('DELETE', `/crm/leads/${card.id}`);
});

test('cadastro: links de documentos (Google Drive) com quem adicionou', async () => {
  const pessoa = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Cliente Links Drive' });
  ctx.rep = { ...ctx.rep, id: pessoa.id };
  const r = await ok('POST', `/pessoas/${ctx.rep.id}/links`, { links: [{ titulo: 'Pasta no Drive', url: 'https://drive.google.com/drive/folders/abc123' }] });
  assert.equal(r.links[0].titulo, 'Pasta no Drive');
  assert.ok(r.links[0].criadoEm && r.links[0].criadoPor);
  assert.equal((await chamar('POST', `/pessoas/${ctx.rep.id}/links`, { links: [{ titulo: 'x', url: 'javascript:alert(1)' }] })).status, 400);
  assert.equal((await ok('GET', `/pessoas/${ctx.rep.id}`)).links.length, 1);
  await ok('POST', `/pessoas/${ctx.rep.id}/links`, { links: [] });
});

test('WhatsApp que "conecta" mas não envia (1006 / Connection Closed): recupera sozinho, reconecta do zero e limpa sessões antigas', async () => {
  const c = await ok('POST', '/crm/canais', { nome: 'Financeiro', tipo: 'evolution' });
  const inst = c.config.instancia;
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(inst)}`);
  const conv = await ok('POST', '/crm/conversas/nova', { canalId: c.id, telefone: '5527955510001', nome: 'Cliente Sessão' });
  const idConv = conv.id;
  // Sessão caída que volta com um restart: a mensagem sai sozinha.
  await fetch(`${SIM}/__evo/derrubar?i=${encodeURIComponent(inst)}&modo=reinicia`);
  const m1 = await ok('POST', `/crm/conversas/${idConv}/mensagens`, { tipo: 'texto', texto: 'Teste depois de cair' });
  assert.equal(m1.status, 'enviada', 'recuperou com reinício');
  assert.equal((await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json()).reiniciada, 1);
  // Sessão quebrada de vez: erro claro dizendo o que fazer.
  await fetch(`${SIM}/__evo/derrubar?i=${encodeURIComponent(inst)}&modo=sempre`);
  const falha = await chamar('POST', `/crm/conversas/${idConv}/mensagens`, { tipo: 'texto', texto: 'Esta não sai' });
  assert.equal(falha.status, 400);
  assert.match(JSON.stringify(falha.dados), /Reconectar do zero/);
  // Reconectar do zero: mesmo cadastro, sessão nova (QR), e depois de ler o QR volta a enviar.
  const r = await ok('POST', `/crm/canais/${c.id}/reconectar`, {});
  assert.ok(r.qrcode, 'devolve o QR code');
  const ver = await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json();
  assert.deepEqual([ver.estado, !!ver.caida], ['connecting', false], 'sessão nova, sem a quebrada');
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(inst)}`);
  const m2 = await ok('POST', `/crm/conversas/${idConv}/mensagens`, { tipo: 'texto', texto: 'Voltou' });
  assert.equal(m2.status, 'enviada');
  assert.ok((await ok('GET', '/crm/canais')).some((x) => x.id === c.id), 'o cadastro continua o mesmo');
  // Sessão antiga de número excluído presa no servidor: a limpeza apaga; a do número ativo fica.
  const orfa = 'aritana-11111111-2222-4333-8444-555555555555';
  await fetch(`${SIM}/__evo/orfa?i=${orfa}`);
  const limpa = await ok('POST', '/crm/canais-limpar-sessoes', {});
  assert.deepEqual(limpa.removidas, [orfa]);
  assert.equal((await fetch(`${SIM}/evo/instance/connectionState/${orfa}`, { headers: { apikey: 'chave-evo-teste' } })).status, 404);
  assert.equal((await (await fetch(`${SIM}/__evo/ver?i=${encodeURIComponent(inst)}`)).json()).estado, 'open', 'a do número ativo não foi mexida');
  // Dois cadastros com o mesmo nome: a tela avisa.
  const dup = await ok('POST', '/crm/canais', { nome: 'financeiro', tipo: 'evolution' });
  const lista = await ok('GET', '/crm/canais');
  assert.ok(lista.find((x) => x.id === c.id).repetidoCom.includes(dup.id));
  await ok('DELETE', `/crm/canais/${dup.id}`);
});

test('formulário ligado ao CRM: a resposta já chega nos campos do card e do contato (existente ou criado pelo formulário)', async () => {
  const funil = (await ok('GET', '/crm/funis'))[0];
  const lead = await ok('POST', '/crm/leads', { funilId: funil.id, nome: 'Lead Campos Form', telefone: '27966660011' });
  // Um campo que já existia no card: o formulário usa o nome como está cadastrado, mesmo digitado em minúsculas.
  await ok('POST', '/crm/campos', { entidade: 'lead', nome: 'Cidade da cliente', tipo: 'texto' });
  const campos = [
    { id: 'nome', tipo: 'texto', rotulo: 'Nome', obrigatorio: true, papel: 'nome' },
    { id: 'tel', tipo: 'telefone', rotulo: 'WhatsApp', obrigatorio: true, papel: 'telefone' },
    { id: 'cidade', tipo: 'texto', rotulo: 'Cidade', obrigatorio: false, destino: { alvo: 'lead', campo: 'cidade da cliente' } },
    { id: 'renda', tipo: 'numero', rotulo: 'Renda mensal aproximada', obrigatorio: false, destino: { alvo: 'lead', campo: 'Renda mensal' } },
    { id: 'peca', tipo: 'multipla', rotulo: 'Peças que mais vende', obrigatorio: false, opcoes: ['Anéis', 'Brincos', 'Colares'], destino: { alvo: 'lead', campo: 'Peças de interesse' } },
    { id: 'tem', tipo: 'escolha', rotulo: 'Já revende?', obrigatorio: false, opcoes: ['Sim', 'Não'], destino: { alvo: 'contato', campo: 'Já revende' } },
    { id: 'loja', tipo: 'texto', rotulo: 'Nome do salão', obrigatorio: false, destino: { alvo: 'lead', campo: '@titulo' } },
    { id: 'etq', tipo: 'escolha', rotulo: 'Como conheceu', obrigatorio: false, opcoes: ['Instagram', 'Indicação'], destino: { alvo: 'lead', campo: '@etiqueta' } },
  ];
  const f = await ok('POST', '/formularios', { titulo: 'Pré-cadastro ligado ao CRM', descricao: null, campos, acao: 'nenhuma' });
  // O campo que não existia foi criado com o tipo da pergunta; o que existia manteve o nome cadastrado.
  const defs = await ok('GET', '/crm/campos');
  const def = (entidade, nome) => defs.find((x) => x.entidade === entidade && x.nome === nome);
  assert.equal(def('lead', 'Renda mensal')?.tipo, 'numero');
  assert.equal(def('lead', 'Peças de interesse')?.tipo, 'multipla');
  assert.deepEqual(def('lead', 'Peças de interesse')?.opcoes, ['Anéis', 'Brincos', 'Colares']);
  assert.equal(def('contato', 'Já revende')?.tipo, 'lista');
  assert.equal(defs.filter((x) => x.entidade === 'lead' && x.nome.toLowerCase() === 'cidade da cliente').length, 1, 'não duplica o campo existente');
  assert.equal(f.campos.find((c) => c.id === 'cidade').destino.campo, 'Cidade da cliente');
  // A página pública não mostra para onde as respostas vão.
  assert.equal(JSON.stringify(await ok('GET', `/publico/formularios/${f.slug}`)).includes('destino'), false);
  // Destino inválido é recusado.
  assert.equal((await chamar('POST', '/formularios', { titulo: 'Destino ruim', campos: [{ id: 'a', tipo: 'texto', rotulo: 'A', obrigatorio: false, destino: { alvo: 'contato', campo: '@titulo' } }], acao: 'nenhuma' })).status, 400);
  // Resposta pelo link da conversa: tudo cai no card e no contato.
  const salvo = token;
  token = '';
  await ok('POST', `/publico/formularios/${f.slug}`, { respostas: { nome: 'Lead Campos Form', tel: '27966660011', cidade: 'Iconha', renda: 3500, peca: ['Anéis', 'Colares'], tem: 'Não', loja: 'Salão da Bia', etq: 'Indicação' }, origem: { l: lead.id } });
  token = salvo;
  const d = await ok('GET', `/crm/leads/${lead.id}`);
  assert.equal(d.camposExtras['Cidade da cliente'], 'Iconha');
  assert.equal(d.camposExtras['Renda mensal'], '3500');
  assert.equal(d.camposExtras['Peças de interesse'], 'Anéis; Colares', 'lista de várias opções no formato do campo');
  assert.equal(d.titulo, 'Salão da Bia');
  assert.ok(d.etiquetas.includes('Indicação'));
  assert.equal(d.contato.camposExtras['Já revende'], 'Não');
  assert.ok(d.eventos.some((e) => e.texto.startsWith('🧩 Campos preenchidos pelo formulário:') && e.texto.includes('Renda mensal')));
  // Responder de novo atualiza sem apagar o que já estava no card.
  token = '';
  await ok('POST', `/publico/formularios/${f.slug}`, { respostas: { nome: 'Lead Campos Form', tel: '27966660011', renda: 4200 }, origem: { l: lead.id } });
  token = salvo;
  const d2 = await ok('GET', `/crm/leads/${lead.id}`);
  assert.equal(d2.camposExtras['Renda mensal'], '4200');
  assert.equal(d2.camposExtras['Cidade da cliente'], 'Iconha');
  assert.equal(d2.etiquetas.filter((e) => e === 'Indicação').length, 1, 'etiqueta não duplica');
  await ok('DELETE', `/formularios/${f.id}`);
});

function cpfTeste(semente) {
  const n = String(100000000 + (semente % 800000000)).slice(0, 9).split('').map(Number);
  const dv = (base) => { const s = base.reduce((a, d, i) => a + d * (base.length + 1 - i), 0); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  const d1 = dv(n); const d2 = dv([...n, d1]);
  return [...n, d1, d2].join('');
}

test('garantia na maleta: peça com defeito sai sem cobrança, vai para avarias, abre a OS; troca na hora e cancelamento devolvem certo', async () => {
  const rep = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Rep Garantia Maleta', documento: cpfTeste(Date.now()), telefone1: '27999991234', cep: '29100000', logradouro: 'Rua A', numero: '1', bairro: 'Centro', cidade: 'Vitória', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 500000, estadoCivil: 'solteira', profissao: 'manicure' });
  const [a, b, c] = ctx.prods;
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, motivo: 'Teste garantia', itens: [a, b, c].map((p) => ({ codigoBarras: p.codigoBarras, quantidade: 5 })) });
  const m = await ok('POST', '/maletas', { representanteId: rep.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: b.codigoBarras, quantidade: 1 }] });
  const det0 = await ok('GET', `/maletas/${m.id}`);
  const avarias = async (cod) => (await ok('GET', `/estoque/rastreio/${cod}`)).porLocal.find((l) => l.local === 'Avarias e garantia')?.quantidade ?? 0;
  const av0 = await avarias(a.codigoBarras);
  assert.equal((await chamar('POST', `/garantia/maleta/${m.id}`, { itens: [{ codigo: a.codigoBarras, quantidade: 3 }], defeito: 'Pedra caiu' })).status, 400, 'não tira mais do que há na maleta');
  const g = await ok('POST', `/garantia/maleta/${m.id}`, { itens: [{ codigo: a.codigoBarras, quantidade: 1 }], defeito: 'Pedra caiu' });
  assert.equal(g.troca, false);
  const det1 = await ok('GET', `/maletas/${m.id}`);
  const itA = det1.itens.find((i) => i.codigoBarras === a.codigoBarras);
  assert.deepEqual([itA.garantia, itA.naMaleta], [1, 1]);
  assert.equal(det1.totais.valor, det0.totais.valor - itA.preco, 'a peça da garantia não conta mais no valor da maleta (não é cobrada no acerto)');
  assert.equal(await avarias(a.codigoBarras), av0 + 1, 'peça foi para avarias');
  const os = await ok('GET', `/garantia/ordens/${g.id}`);
  assert.deepEqual([os.tipo, os.origem, os.representanteId, os.maleta, os.itens.length, os.itens[0].quantidade], ['garantia', 'maleta', rep.id, m.numero, 1, 1]);
  // Crédito: o que ela pagaria pela peça; a peça já está em avarias, não entra de novo.
  const v = await ok('GET', `/garantia/ordens/${g.id}/valores`);
  assert.ok(v.credito.valor > 0 && v.credito.valor < itA.preco);
  await ok('POST', `/garantia/ordens/${g.id}/decisao`, { decisao: 'credito', valorCredito: v.credito.valor, receberPeca: true });
  assert.equal(await avarias(a.codigoBarras), av0 + 1, 'não duplicou a entrada em avarias');
  assert.equal((await ok('GET', `/pessoas/${rep.id}/creditos`)).saldo, v.credito.valor);
  // Troca na hora: a peça nova entra na maleta e a OS já fica concluída.
  const t = await ok('POST', `/garantia/maleta/${m.id}`, { itens: [{ codigo: b.codigoBarras, quantidade: 1 }], defeito: 'Fecho quebrado', codigosTroca: [c.codigoBarras] });
  assert.equal(t.troca, true);
  const det2 = await ok('GET', `/maletas/${m.id}`);
  assert.equal(det2.itens.find((i) => i.codigoBarras === c.codigoBarras).naMaleta, 1, 'peça nova entrou na maleta');
  assert.equal(det2.itens.find((i) => i.codigoBarras === b.codigoBarras).naMaleta, 0);
  assert.equal((await ok('GET', `/garantia/ordens/${t.id}`)).status, 'concluida');
  // Cancelar a garantia: a peça volta para a maleta.
  const x = await ok('POST', `/garantia/maleta/${m.id}`, { itens: [{ codigo: a.codigoBarras, quantidade: 1 }], defeito: 'Engano' });
  assert.equal((await ok('GET', `/maletas/${m.id}`)).itens.find((i) => i.codigoBarras === a.codigoBarras).naMaleta, 0);
  await ok('POST', `/garantia/ordens/${x.id}/cancelar`, { motivo: 'Bipada por engano' });
  const det3 = await ok('GET', `/maletas/${m.id}`);
  assert.deepEqual([det3.itens.find((i) => i.codigoBarras === a.codigoBarras).naMaleta, det3.itens.find((i) => i.codigoBarras === a.codigoBarras).garantia], [1, 1]);
  await ok('POST', `/maletas/${m.id}/cancelar`, { motivo: 'teste de garantia' }).catch(() => undefined);
});

test('OS com várias peças e serviços por peça; orçamento aprovado vira conserto; OS interna move todas as peças', async () => {
  const [a, b] = ctx.pv;
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, motivo: 'Teste OS', itens: [a, b].map((p) => ({ codigoBarras: p.codigoBarras, quantidade: 5 })) });
  const s1 = await ok('POST', '/garantia/servicos', { descricao: 'Rebanho E2E', valor: 2000 });
  const s2 = await ok('POST', '/garantia/servicos', { descricao: 'Solda E2E', valor: 1500 });
  const orc = await ok('POST', '/garantia/ordens', { tipo: 'orcamento', defeito: 'Peças escurecidas', itens: [{ codigo: a.codigoBarras, quantidade: 2, servicoIds: [s1.id] }, { codigo: b.codigoBarras, quantidade: 1, servicoIds: [s1.id, s2.id] }] });
  assert.equal(orc.valor, 2 * 2000 + 3500, 'valor = soma dos serviços × quantidade');
  const d = await ok('GET', `/garantia/ordens/${orc.id}`);
  assert.equal(d.itens.length, 2);
  assert.deepEqual(d.itens.find((i) => i.codigoBarras === b.codigoBarras).servicosNomes.sort(), ['Rebanho E2E', 'Solda E2E']);
  assert.equal((await chamar('POST', `/garantia/ordens/${orc.id}/concluir`, { valorPago: 0 })).status, 400, 'orçamento não se conclui sem aprovar');
  const ap = await ok('POST', `/garantia/ordens/${orc.id}/aprovar-orcamento`, {});
  assert.equal(ap.tipo, 'conserto');
  await ok('POST', `/garantia/ordens/${orc.id}/concluir`, { valorPago: 7500, formaPagamento: 'pix' });
  assert.equal((await ok('GET', '/garantia/ordens')).find((o) => o.id === orc.id).pecas, 3);
  const qtd = async (cod) => (await ok('GET', `/estoque/rastreio/${cod}`)).porLocal.find((l) => l.tipo === 'loja')?.quantidade ?? 0;
  const [qa, qb] = [await qtd(a.codigoBarras), await qtd(b.codigoBarras)];
  const int = await ok('POST', '/garantia/ordens', { tipo: 'interna', localId: ctx.loja.id, defeito: 'Mostruário', itens: [{ codigo: a.codigoBarras, quantidade: 1 }, { codigo: b.codigoBarras, quantidade: 1 }] });
  assert.deepEqual([await qtd(a.codigoBarras), await qtd(b.codigoBarras)], [qa - 1, qb - 1]);
  await ok('POST', `/garantia/ordens/${int.id}/concluir`, { valorPago: 0 });
  assert.deepEqual([await qtd(a.codigoBarras), await qtd(b.codigoBarras)], [qa, qb], 'as duas voltaram');
});

test('crédito por peças devolvidas: peças voltam ao estoque, crédito com as peças e saldo', async () => {
  const [a] = ctx.pv;
  const cli = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Cliente Crédito Peças', telefone1: '27999995555' });
  const sug = await ok('GET', `/pessoas/${cli.id}/creditos/sugestao`);
  assert.equal(sug.comissaoPb, 0);
  const antes = (await ok('GET', `/estoque/rastreio/${a.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja')?.quantidade ?? 0;
  assert.equal((await chamar('POST', `/pessoas/${cli.id}/creditos/pecas`, { itens: [], localId: ctx.loja.id, valor: 100, motivo: 'x' })).status, 400);
  const c = await ok('POST', `/pessoas/${cli.id}/creditos/pecas`, { itens: [{ codigo: a.codigoBarras, quantidade: 2 }], localId: ctx.loja.id, valor: 5000, motivo: 'Devolveu duas peças' });
  assert.equal(c.saldo, 5000);
  assert.equal((await ok('GET', `/estoque/rastreio/${a.codigoBarras}`)).porLocal.find((l) => l.tipo === 'loja').quantidade, antes + 2);
  const det = await ok('GET', `/pessoas/credito/${c.id}`);
  assert.deepEqual([det.pessoa, det.itens[0].quantidade, det.saldo], ['Cliente Crédito Peças', 2, 5000]);
  assert.equal(typeof (await ok('GET', `/pessoas/${ctx.rep.id}/creditos/sugestao`)).comissaoPb, 'number', 'revendedora: sugestão traz a comissão');
});

test('conversa interna: apagar só para mim some da lista e volta com mensagem nova, sem as antigas', async () => {
  const eu = (await ok('GET', '/auth/eu')).id;
  const outro = (await ok('GET', '/mesa/equipe')).find((p) => p.id !== eu);
  const c = await ok('POST', '/mesa/conversas', { usuarioIds: [outro.id] });
  await ok('POST', `/mesa/conversas/${c.id}/mensagens`, { texto: 'mensagem antiga' });
  await ok('DELETE', `/mesa/conversas/${c.id}`);
  assert.ok(!(await ok('GET', '/mesa/conversas')).some((x) => x.id === c.id), 'sumiu da lista');
  await new Promise((r) => setTimeout(r, 20));
  await ok('POST', `/mesa/conversas/${c.id}/mensagens`, { texto: 'mensagem nova' });
  assert.ok((await ok('GET', '/mesa/conversas')).some((x) => x.id === c.id), 'voltou com a mensagem nova');
  const ms = (await ok('GET', `/mesa/conversas/${c.id}/mensagens`)).mensagens.map((m) => m.texto);
  assert.deepEqual(ms, ['mensagem nova']);
});

test('dúvida da IA para os donos: pergunta pelo WhatsApp do mesmo número, a resposta volta para a cliente e vira aprendizado com SIM; sem resposta, vai para a equipe', async () => {
  await ok('PUT', '/integracoes/ia', { valores: { ANTHROPIC_API_KEY: 'chave-claude-teste' } });
  const c = await ok('POST', '/crm/canais', { nome: 'Dúvidas Donos', tipo: 'evolution' });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  let n = 0;
  const chegar = (tel, texto, cita) => fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: `${tel}@s.whatsapp.net`, fromMe: false, id: `DUV${++n}` }, pushName: 'Pessoa', message: cita ? { extendedTextMessage: { text: texto, contextInfo: { stanzaId: cita } } } : { conversation: texto }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  const espera = (ms = 900) => new Promise((r) => setTimeout(r, ms));
  const cliente = '5527977660011';
  const dono1 = '5527988881111';
  const dono2 = '27 98888-2222';
  const enviados = async (para) => (await recebidos()).filter((r) => r.caminho.includes('/message/sendText') && String(r.corpo.number).endsWith(para.replace(/\D/g, '').slice(-8)));
  const cfg = await ok('GET', '/crm/ia-agente');
  const ligados = cfg.especialistas.filter((e) => e.ativo);
  for (const e of ligados) await ok('PATCH', `/crm/ia-agentes/${e.id}`, { ativo: false });
  const base = { ativo: true, canais: [c.id], instrucoes: '', conhecimento: 'Vendemos semijoias.', maxRespostas: 30, nome: '', maxTransferencias: 2 };
  await ok('PUT', '/crm/ia-agente', base);
  assert.equal((await chamar('PUT', '/crm/ia-consulta-donos', { ativo: true, donos: [], esperaMin: 30 })).status, 400, 'ligado sem número não pode');
  await ok('PUT', '/crm/ia-consulta-donos', { ativo: true, donos: [{ nome: 'Bernardo', telefone: dono1 }, { nome: 'Jeanne', telefone: dono2 }], esperaMin: 30 });

  await chegar(cliente, 'Qual o prazo de entrega para Guarapari?');
  await espera(1500);
  const cons = (await ok('GET', '/crm/ia-consulta-donos')).recentes[0];
  assert.deepEqual([cons.status, cons.pergunta], ['aguardando', 'Qual é o prazo de entrega para Guarapari?']);
  const p1 = (await enviados(dono1)).pop();
  assert.match(p1.corpo.text, new RegExp(`Dúvida do assistente\\* · #P${cons.numero}[\\s\\S]*Preciso saber: Qual é o prazo`));
  assert.equal((await enviados(dono2)).length, 1, 'os dois donos recebem');
  const cv = (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === cliente);
  const msgs = async () => (await ok('GET', `/crm/conversas/${cv.id}/mensagens`)).mensagens;
  assert.match((await msgs()).filter((m) => m.direcao === 'saida').at(-1).texto, /Vou confirmar/);
  assert.ok(!(await msgs()).some((m) => /passou esta conversa/.test(m.texto ?? '')), 'não passou para a equipe');
  // Cliente cobra: a IA não pergunta de novo.
  await chegar(cliente, 'E aí?');
  await espera(1200);
  assert.equal((await ok('GET', '/crm/ia-consulta-donos')).recentes.filter((x) => x.status === 'aguardando').length, 1, 'não abre outra dúvida');
  // O dono responde citando a mensagem: a IA volta para a cliente; o número do dono não vira conversa.
  await chegar(dono1, 'Para Guarapari são 2 dias úteis.', null);
  await espera(1500);
  const r1 = (await ok('GET', '/crm/ia-consulta-donos')).recentes.find((x) => x.id === cons.id);
  assert.deepEqual([r1.status, r1.resposta, r1.respondidoPor, r1.aprendizado], ['respondida', 'Para Guarapari são 2 dias úteis.', 'Bernardo', 'perguntado']);
  assert.match((await msgs()).filter((m) => m.direcao === 'saida').at(-1).texto, /Confirmei! Para Guarapari são 2 dias úteis/);
  assert.ok(!(await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).some((x) => x.telefone === dono1), 'dono não vira conversa no CRM');
  assert.match((await enviados(dono1)).pop().corpo.text, /Posso guardar essa resposta[\s\S]*SIM/);
  assert.match((await enviados(dono2)).pop().corpo.text, /respondida por Bernardo/);
  // Outro dono responde depois: já respondida.
  await chegar(dono2, `#P${cons.numero} são 3 dias`);
  await espera(600);
  assert.match((await enviados(dono2)).pop().corpo.text, /já foi respondida/);
  // SIM: vira lição ativa.
  await chegar(dono1, 'sim');
  await espera(600);
  const lic = (await ok('GET', '/crm/ia-licoes')).find((l) => l.origem === 'dono' && l.quando === 'Qual é o prazo de entrega para Guarapari?');
  assert.deepEqual([lic?.status, lic?.resposta], ['ativa', 'Para Guarapari são 2 dias úteis.']);
  assert.match((await enviados(dono1)).pop().corpo.text, /Guardado/);
  // Sem resposta no prazo: avisa a cliente e passa para a equipe.
  await ok('PUT', '/crm/ia-consulta-donos', { ativo: true, donos: [{ nome: 'Bernardo', telefone: dono1 }], esperaMin: 1 });
  const cliente2 = '5527977660022';
  await chegar(cliente2, 'Qual o prazo de entrega para Vitória?');
  await espera(1500);
  const c2 = (await ok('GET', '/crm/ia-consulta-donos')).recentes[0];
  assert.equal(c2.status, 'aguardando');
  await espera(2500);
  const cv2 = (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === cliente2);
  const m2 = (await ok('GET', `/crm/conversas/${cv2.id}/mensagens`)).mensagens;
  assert.equal((await ok('GET', '/crm/ia-consulta-donos')).recentes[0].status, 'expirada');
  assert.ok(m2.some((m) => /A IA passou esta conversa para a equipe. Os donos não responderam/.test(m.texto ?? '')));
  assert.match(m2.filter((m) => m.direcao === 'saida').at(-1).texto, /Já deixei com a equipe/);
  // Limpeza.
  await ok('DELETE', `/crm/ia-licoes/${lic.id}`);
  await ok('PUT', '/crm/ia-consulta-donos', { ativo: false, donos: [], esperaMin: 30 });
  await ok('PUT', '/crm/ia-agente', { ativo: false, canais: [], instrucoes: '', conhecimento: '', maxRespostas: 10, memoriaClientes: true });
  for (const e of ligados) await ok('PATCH', `/crm/ia-agentes/${e.id}`, { ativo: true });
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('permissões por setor: listas de apoio liberadas para quem precisa, grupo salva mesmo com módulo antigo, renomeia e exclui', async () => {
  const admin = token;
  const g = await ok('POST', '/grupos', { nome: 'Setor Só Pedidos', permissoes: { maletas: ['ver', 'criar'], agenda: ['ver', 'editar'] } });
  assert.equal((await chamar('POST', '/grupos', { nome: 'setor só pedidos', permissoes: {} })).status, 400, 'nome repetido');
  const u = await ok('POST', '/usuarios', { nome: 'Pessoa Só Pedidos', email: 'so.pedidos@aritana.local', grupoId: g.id });
  token = (await ok('POST', '/auth/login', { email: 'so.pedidos@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SoPedidos2026x' });
  assert.ok((await ok('GET', '/estoque/locais')).length > 0, 'quem monta maleta vê os locais de estoque');
  await ok('GET', '/crm/atendentes'); // agenda: lista de responsáveis
  await ok('GET', '/agenda/temas');
  assert.ok((await ok('GET', '/usuarios/nomes')).some((x) => x.nome === 'Pessoa Só Pedidos'));
  assert.equal((await chamar('GET', '/crm/funis')).status, 403, 'sem CRM, sem funis');
  assert.equal((await chamar('GET', '/financeiro/contas')).status, 403);
  token = admin;
  // Módulo que não existe mais e ação inválida: ignorados (antes travavam o salvamento com "Confira os campos").
  const e = await ok('PATCH', `/grupos/${g.id}`, { nome: 'Setor Pedidos', permissoes: { maletas: ['criar'], leads_antigo: ['ver'], estoque: ['ver', 'aprovar'], rede: [] } });
  assert.deepEqual(e.permissoes, { maletas: ['ver', 'criar'], estoque: ['ver'] }, 'ver entra sozinho; lixo sai');
  assert.equal(e.nome, 'Setor Pedidos');
  assert.equal((await chamar('DELETE', `/grupos/${g.id}`)).status, 400, 'grupo com usuário não sai');
  const outro = (await ok('GET', '/grupos')).find((x) => x.nome !== 'Setor Pedidos' && !x.permissoes['*']);
  await ok('PATCH', `/usuarios/${u.id}`, { grupoId: outro.id });
  await ok('DELETE', `/grupos/${g.id}`);
  assert.ok(!(await ok('GET', '/grupos')).some((x) => x.id === g.id));
  const total = (await ok('GET', '/grupos')).filter((x) => x.permissoes['*']?.includes('*'));
  if (total.length === 1) assert.equal((await chamar('DELETE', `/grupos/${total[0].id}`)).status, 400, 'único acesso total não sai');
  await ok('PATCH', `/usuarios/${u.id}`, { ativo: false });
});

test('exportar cadastro das revendedoras: pelas marcadas ou por todas do filtro', async () => {
  const a = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Exporta Ana Teste', documento: '52998224725', telefone1: '27999990001', email: 'ana.exporta@teste.local', cidade: 'Vila Velha', uf: 'ES' });
  const b = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Exporta Bia Teste', telefone1: '27999990002' });
  const so = await ok('POST', '/pessoas/exportar', { tipo: 'representante', ids: [a.id] });
  assert.equal(so.length, 1);
  assert.equal(so[0].nome, 'Exporta Ana Teste');
  assert.equal(so[0].email, 'ana.exporta@teste.local');
  assert.equal(so[0].cidade, 'Vila Velha');
  const filtro = await ok('POST', '/pessoas/exportar', { tipo: 'representante', busca: 'Exporta' });
  assert.deepEqual(filtro.map((x) => x.nome).sort(), ['Exporta Ana Teste', 'Exporta Bia Teste']);
  assert.ok((await ok('POST', '/pessoas/exportar', { tipo: 'representante' })).length >= 2, 'sem filtro: todas');
  void b;
});

test('exportação das listas: pedidos (todas as abas), produtos e vendas aceitam todos=1 sem o limite da tela', async () => {
  for (const aba of ['abertas', 'atrasadas', 'vencendo', 'acertadas', 'canceladas']) {
    const l = await ok('GET', `/maletas?aba=${aba}&todos=1`);
    assert.ok(Array.isArray(l));
    if (l.length) assert.ok('telefone' in l[0] && 'documento' in l[0] && 'uf' in l[0], 'pedido traz telefone, CPF e UF para exportar');
  }
  const p = await ok('GET', '/produtos?todos=1&pagina=3');
  assert.equal(p.pagina, 1);
  assert.ok(p.itens.length === p.total || p.total > 50000);
  assert.ok(Array.isArray((await ok('GET', '/vendas?todos=1')).itens));
  assert.ok(Array.isArray(await ok('POST', '/pessoas/exportar', { tipo: 'cliente' })));
});

test('PagBank: Pix e boleto pelo PagBank com baixa pelo aviso e pela conferência; extrato da maquininha baixa o cartão a receber e lança a taxa', async () => {
  const emp = (await ok('GET', '/empresas'))[0];
  const bancos = await ok('GET', '/financeiro/bancos-cobranca');
  assert.equal(bancos.pagbank, true);
  assert.equal(bancos.edi, true);
  const conta = await ok('POST', '/financeiro/contas', { empresaId: ctx.loja.empresaId ?? emp.id, nome: 'PagBank E2E', tipo: 'carteira' });
  const endereco = { cep: '29101010', logradouro: 'Avenida Champagnat', numero: '300', bairro: 'Centro', cidade: 'Vila Velha', uf: 'ES' };
  const p = await ok('POST', '/pessoas', { tipo: 'cliente', nome: 'Paula PagBank', documento: cpfTeste(998877), telefone1: '27991112233', email: 'paula@pagbank.teste', ...endereco });
  const venc = new Date(Date.now() + 5 * 86400_000 - 3 * 3600_000).toISOString().slice(0, 10);
  const [tPix] = [await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Pix PagBank E2E', valor: 15000, vencimento: venc })].flat();
  const pix = await ok('POST', `/financeiro/titulos/${tPix.id}/cobranca`, { tipo: 'PIX', banco: 'pagbank' });
  assert.match(pix.id, /^pagbank:ORDE_/);
  assert.match(pix.pixCopiaCola, /PIXPAGBANK/);
  // Pagou: o aviso chega e o sistema confere o pedido na API antes de baixar.
  await fetch(`http://localhost:3199/__pagbank/pagar?id=${pix.id.slice(8)}`);
  const aviso = await (await fetch(API + '/webhooks/pagbank', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: pix.id.slice(8) }) })).json();
  assert.equal(aviso.resultado, 'baixado');
  const pago = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos')).itens.find((t) => t.id === tPix.id);
  assert.equal(pago.status, 'pago');
  // Boleto: exige endereço; pago sem aviso, a situação consultada já baixa.
  const [tBol] = [await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: p.id, descricao: 'Boleto PagBank E2E', valor: 22000, vencimento: venc })].flat();
  const bol = await ok('POST', `/financeiro/titulos/${tBol.id}/cobranca`, { tipo: 'BOLETO', banco: 'pagbank' });
  assert.match(bol.url, /boleto/);
  assert.ok(bol.linhaDigitavel);
  await fetch(`http://localhost:3199/__pagbank/pagar?id=${bol.id.slice(8)}`);
  const sit = await ok('GET', `/financeiro/titulos/${tBol.id}/cobranca`);
  assert.equal(sit.baixado, true);
  assert.match(sit.texto, /PagBank/);
  // Maquininha: venda no crédito 2x pela PagBank; o extrato traz a 1ª parcela paga com taxa.
  const [a] = ctx.pv;
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, motivo: 'Teste PagBank', itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }] });
  if (!(await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).aberto) await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 0 });
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'credito', valor: a.preco, parcelas: 2, maquininha: 'PagBank' }] });
  const parcelas = (await ok('GET', '/financeiro/titulos?tipo=receber')).itens.filter((t) => t.descricao.startsWith(`Venda nº ${v.numero}`)).sort((x, y) => x.parcela - y.parcela);
  assert.equal(parcelas.length, 2);
  const diaVenda = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10);
  const bruto = parcelas[0].valor / 100;
  await fetch('http://localhost:3199/__pagbank/edi', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: ontem, linhas: [
    { codigo_transacao: 'TX-E2E-1', parcela: 1, quantidade_parcela: 2, valor_parcela: bruto, valor_liquido_transacao: +(bruto * 0.96).toFixed(2), meio_pagamento: '3', data_venda_ajuste: diaVenda, data_movimentacao: ontem },
    { codigo_transacao: 'TX-JUERI', parcela: 1, quantidade_parcela: 1, valor_parcela: 12.34, valor_liquido_transacao: 11.9, meio_pagamento: '8', data_venda_ajuste: '2026-01-02' },
  ] }) });
  const s = await ok('POST', '/financeiro/pagbank/sincronizar', { de: ontem, ate: ontem });
  assert.equal(s.movimentos, 2);
  assert.equal(s.conciliados, 1);
  const depois = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos')).itens.find((t) => t.id === parcelas[0].id);
  assert.equal(depois.status, 'pago');
  assert.equal(depois.contaId, conta.id, 'caiu na conta PagBank');
  const taxa = (await ok('GET', '/financeiro/titulos?tipo=pagar&aba=pagos')).itens.find((t) => /Taxa PagBank/.test(t.descricao));
  assert.equal(taxa.valor, parcelas[0].valor - Math.round(bruto * 0.96 * 100));
  const pend = await ok('GET', '/financeiro/pagbank/movimentos');
  assert.equal(pend.length, 1, 'o que não casou fica para conferir');
  await ok('POST', `/financeiro/pagbank/movimentos/${encodeURIComponent(pend[0].m.id)}/casar`, { tituloId: null });
  assert.equal((await ok('GET', '/financeiro/pagbank/movimentos')).length, 0);
  assert.equal((await ok('POST', '/financeiro/pagbank/sincronizar', { de: ontem, ate: ontem })).movimentos, 0, 'não duplica');
});

test('venda de outro dia: data da venda vale no financeiro e não entra no caixa de hoje', async () => {
  const [a] = ctx.pv;
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, motivo: 'Teste venda retroativa', itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }] });
  if (!(await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).aberto) await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 0 });
  const dia = new Date(Date.now() - 3 * 3600_000 - 5 * 86400_000).toISOString().slice(0, 10);
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco }], dataVenda: dia });
  const det = await ok('GET', `/vendas/${v.id}`);
  assert.equal(new Date(new Date(det.criadoEm).getTime() - 3 * 3600_000).toISOString().slice(0, 10), dia);
  assert.equal(det.caixaId, null, 'não entra no caixa de hoje');
  assert.match(det.observacao, /lançada em/);
  const t = (await ok('GET', '/financeiro/titulos?tipo=receber&aba=pagos')).itens.find((x) => x.descricao.startsWith(`Venda nº ${v.numero} `));
  assert.equal(t.pagoEm, dia);
  const futuro = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  assert.equal((await chamar('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor: a.preco }], dataVenda: futuro })).status, 400);
});

test('gatilho com "Retomar com IA": a IA escreve a retomada lendo a conversa e manda o material escolhido como legenda', async () => {
  const funil = (await ok('GET', '/crm/funis')).find((f) => f.tipo === 'recrutamento');
  const c = await ok('POST', '/crm/canais', { nome: 'Retomada IA', tipo: 'evolution', funilEntradaId: funil.id });
  await fetch(`${SIM}/__evo/conectar?i=${encodeURIComponent(c.config.instancia)}`);
  const hook = (await recebidos()).filter((r) => r.caminho === '/evo/instance/create').pop().corpo.webhook.url.replace('http://localhost:3100', '');
  await fetch(API.replace(/\/api$/, '') + hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'messages.upsert', instance: c.config.instancia, data: { key: { remoteJid: '5527944442222@s.whatsapp.net', fromMe: false, id: 'RT1' }, pushName: 'Lead Retomada', message: { conversation: 'Quero saber da maleta' }, messageTimestamp: Math.floor(Date.now() / 1000) } }) });
  await new Promise((r) => setTimeout(r, 400));
  const cv = (await ok('GET', `/crm/conversas?aba=todas&canalId=${c.id}`)).find((x) => x.telefone === '5527944442222');
  await ok('POST', `/crm/conversas/${cv.id}/mensagens`, { texto: 'Oi! A maleta é consignada, sem investimento.' });
  const pdf = await ok('POST', '/crm/gatilhos/midia', { nome: 'Como funciona a maleta.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4 teste').toString('base64') });
  assert.equal((await chamar('POST', '/crm/gatilhos', { nome: 'Ruim', evento: 'etiqueta_adicionada', parametro: 'x', acoes: [{ tipo: 'retomar_ia', materiais: [{ arquivo: '../etc/passwd', nome: 'x', mime: 'application/pdf' }] }] })).status, 400);
  const g = await ok('POST', '/crm/gatilhos', { nome: 'Retomada com IA', funilId: funil.id, evento: 'etiqueta_adicionada', parametro: 'Retomar', acoes: [{ tipo: 'retomar_ia', instrucao: 'Convidar para a entrevista', texto: 'Oi, ainda tem interesse?', materiais: [{ ...pdf, descricao: 'Explica a maleta' }] }] });
  const card = (await ok('GET', `/crm/leads?funilId=${funil.id}&busca=Lead Retomada`))[0];
  const antes = (await recebidos()).length;
  await ok('PATCH', `/crm/leads/${card.id}`, { etiquetas: [...(card.etiquetas ?? []), 'Retomar'] });
  let envio;
  for (let i = 0; i < 80 && !envio; i++) { await new Promise((r) => setTimeout(r, 150)); envio = (await recebidos()).slice(antes).find((r) => r.caminho.includes('/message/sendMedia')); }
  assert.ok(envio, 'mandou o material');
  assert.match(JSON.stringify(envio.corpo), /Ficou alguma dúvida sobre a maleta/);
  assert.match(JSON.stringify(envio.corpo), /tentativa 1/);
  const hist = await ok('GET', `/crm/leads/${card.id}`);
  assert.ok(hist.eventos.some((e) => /retomada pela IA enviada com Como funciona a maleta\.pdf/.test(e.texto)));
  await ok('DELETE', `/crm/gatilhos/${g.id}`);
  await ok('DELETE', `/crm/canais/${c.id}`);
});

test('permissões: "Minha mesa" é módulo próprio; grupo antigo segue o Início; desmarcar tira o acesso', async () => {
  const g = await ok('POST', '/grupos', { nome: 'Grupo mesa teste', permissoes: { inicio: ['ver'] } });
  const u = await ok('POST', '/usuarios', { nome: 'Mesa Teste', email: 'mesa.teste@aritana.local', grupoId: g.id });
  const salvo = token;
  token = (await ok('POST', '/auth/login', { email: 'mesa.teste@aritana.local', senha: u.senhaProvisoria })).token;
  await ok('POST', '/auth/trocar-senha', { atual: u.senhaProvisoria, nova: 'SenhaMesaTeste2026' });
  const entrar = async () => (await ok('POST', '/auth/login', { email: 'mesa.teste@aritana.local', senha: 'SenhaMesaTeste2026' })).token;
  token = await entrar();
  const r1 = await chamar('GET', '/mesa/equipe');
  token = salvo;
  assert.equal(r1.status, 200, 'sem a linha da mesa, segue o Início');
  await ok('PATCH', `/grupos/${g.id}`, { permissoes: { inicio: ['ver'], mesa: [] } });
  const grupo = (await ok('GET', '/grupos')).find((x) => x.id === g.id);
  assert.deepEqual(grupo.permissoes.mesa, [], 'mesa desmarcada fica gravada');
  token = await entrar();
  const r2 = await chamar('GET', '/mesa/equipe');
  token = salvo;
  assert.equal(r2.status, 403, 'mesa desmarcada: sem acesso');
});

test('catálogo das revendedoras: regras de montagem, peça pedida fica separada, pagamento pendente trava a maleta e correção da maquininha', async () => {
  const repT = (await ok('GET', '/pessoas?tipo=representante&status=ativo')).itens[0];
  assert.ok(repT, 'precisa de uma representante ativa');
  const p = await ok('POST', '/produtos', { referencia: 'RSV-E2E', descricao: 'Anel Reserva Carrinho E2E', preco: 5000, custo: 1000, exibeCatalogo: true });
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 2 }] });
  const salvo = token;
  const noCatalogo = async () => { const t = token; token = ''; const c = await ok('GET', '/portal/pedido-avulso/catalogo?busca=Reserva%20Carrinho'); token = t; return c.itens.some((x) => x.id === p.id); };
  assert.ok(await noCatalogo());
  // Regras: só peças com foto (esta não tem) e estoque mínimo acima do que tem → some do catálogo.
  const padrao = await ok('GET', '/configuracoes/chave/catalogo_revendedoras');
  await ok('PUT', '/configuracoes/chave/catalogo_revendedoras', { ...padrao, exigeFoto: true });
  assert.ok(!(await noCatalogo()), 'sem foto não aparece');
  await ok('PUT', '/configuracoes/chave/catalogo_revendedoras', { ...padrao, estoqueMinimo: 3 });
  assert.ok(!(await noCatalogo()), 'menos que o mínimo não aparece');
  const prev = await ok('POST', '/portal/admin/catalogo/previa', { ...padrao });
  assert.ok(prev.pecas > 0 && 'semFoto' in prev);
  await ok('PUT', '/configuracoes/chave/catalogo_revendedoras', padrao);
  assert.ok(await noCatalogo());
  // Pediu as 2: ficam separadas para ela, somem do catálogo e outro pedido da mesma peça é recusado.
  const link = await ok('POST', `/portal/gerar-link/${repT.id}`);
  token = '';
  token = (await ok('POST', `/portal/link/${link.token}`)).token;
  const ped = await ok('POST', '/portal/pedidos', { itens: [{ produtoId: p.id, quantidade: 2 }] });
  const outro = await chamar('POST', '/portal/pedidos', { itens: [{ produtoId: p.id, quantidade: 1 }] });
  assert.equal(outro.status, 400);
  assert.match(JSON.stringify(outro.dados), /não estão mais disponíveis/);
  token = salvo;
  assert.ok(!(await noCatalogo()), 'separada não aparece para outra');
  const pedido = (await ok('GET', '/portal/admin/pedidos')).find((x) => x.numero === ped.numero);
  await ok('POST', `/portal/admin/pedidos/${pedido.id}`, { status: 'recusado', resposta: 'teste de reserva' });
  assert.ok(await noCatalogo(), 'recusado devolve a peça ao catálogo');

  // Pagamento vencido e não pago: PAGAMENTO PENDENTE e a maleta não sai sem autorização.
  const emp = (await ok('GET', '/empresas'))[0];
  const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10);
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', pessoaId: repT.id, descricao: 'Acerto vencido E2E', valor: 12345, vencimento: ontem }).then((x) => (Array.isArray(x) ? x : [x]));
  const sit = await ok('GET', `/portal/admin/situacao-pagamento?ids=${repT.id}`);
  assert.equal(sit[repT.id].situacao, 'pendente');
  assert.ok(sit[repT.id].vencido >= 12345);
  const hist = await ok('GET', `/pessoas/${repT.id}/pagamentos`);
  assert.ok(hist.some((x) => x.id === t.id && x.status === 'aberto'), 'histórico de pagamentos traz a parcela vencida');
  const travada = await chamar('POST', '/maletas', { representanteId: repT.id, origemId: ctx.deposito.id, entrega: 'retirada', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }] });
  assert.equal(travada.status, 400);
  assert.equal(travada.dados.codigo, 'pagamento_pendente');
  const liberada = await chamar('POST', '/maletas', { representanteId: repT.id, origemId: ctx.deposito.id, entrega: 'retirada', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], liberarPendencia: { motivo: 'vai pagar amanhã' } });
  assert.notEqual(liberada.dados?.codigo, 'pagamento_pendente', 'com autorização passa da trava de pagamento');
  await ok('POST', `/financeiro/titulos/${t.id}/cancelar`, { motivo: 'teste' });
  if (liberada.status < 300) await chamar('POST', `/maletas/${liberada.dados.id}/cancelar`, { motivo: 'teste' });

  // Venda lançada no cartão: corrige maquininha e bandeira depois (conciliação).
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }] });
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'credito', valor: p.preco, parcelas: 1, maquininha: 'Stone' }] });
  const det = await ok('GET', `/vendas/${v.id}`);
  await ok('PATCH', `/vendas/${v.id}/pagamentos/${det.pagamentos[0].id}`, { maquininha: 'PagBank', bandeira: 'Visa' });
  const depois = await ok('GET', `/vendas/${v.id}`);
  assert.deepEqual([depois.pagamentos[0].maquininha, depois.pagamentos[0].bandeira], ['PagBank', 'Visa']);
  const tits = await ok('GET', `/financeiro/titulos?busca=${encodeURIComponent(`Venda nº ${v.numero}`)}`);
  const lista = Array.isArray(tits) ? tits : tits.itens;
  assert.ok(lista.some((x) => /PagBank · Visa/.test(x.descricao)), 'a parcela no financeiro leva a correção');
  // Maquininha que não está no cadastro não entra; com nome em outra caixa, fica o nome do cadastro.
  const inexistente = await chamar('PATCH', `/vendas/${v.id}/pagamentos/${det.pagamentos[0].id}`, { maquininha: 'Maquininha Fantasma' });
  assert.equal(inexistente.status, 400);
  assert.match(JSON.stringify(inexistente.dados), /não está cadastrada/);
  if (!(await ok('GET', '/configuracoes/maquininhas')).some((m) => m.nome === 'Facility Pay')) await ok('POST', '/configuracoes/maquininhas', { nome: 'Facility Pay', taxaDebitoPb: 150, taxasCreditoPb: [300] });
  const r = await ok('PATCH', `/vendas/${v.id}/pagamentos/${det.pagamentos[0].id}`, { maquininha: 'facility pay' });
  assert.equal(r.maquininha, 'Facility Pay');
  assert.ok(Array.isArray(r.avisos));
  await ok('PATCH', `/vendas/${v.id}/pagamentos/${det.pagamentos[0].id}`, { maquininha: 'PagBank' });

  // Pela Ária: lista os pagamentos, mostra a prévia e só troca depois da confirmação.
  const ses = await ok('POST', '/assistente/sessoes');
  await ok('POST', `/assistente/sessoes/${ses.id}/mensagens`, { texto: `troca a maquininha da venda ${v.numero} para Facility Pay` });
  let st;
  for (let i = 0; i < 80; i++) { st = await ok('GET', `/assistente/sessoes/${ses.id}`); if (!st.ocupada) break; await new Promise((x) => setTimeout(x, 250)); }
  const acao = st.acoes.find((a) => a.ferramenta === 'corrigir_maquininha_vendas');
  assert.equal(acao?.status, 'aguardando', 'não troca sem confirmação');
  assert.match(JSON.stringify(acao.previa), /PagBank → Facility Pay/);
  assert.equal((await ok('GET', `/vendas/${v.id}`)).pagamentos[0].maquininha, 'PagBank');
  await ok('POST', `/assistente/acoes/${acao.id}/confirmar`);
  for (let i = 0; i < 80; i++) { if ((await ok('GET', `/vendas/${v.id}`)).pagamentos[0].maquininha === 'Facility Pay') break; await new Promise((x) => setTimeout(x, 250)); }
  assert.equal((await ok('GET', `/vendas/${v.id}`)).pagamentos[0].maquininha, 'Facility Pay');
});

test('venda já lançada: editar e incluir peças (estoque e financeiro acompanham)', async () => {
  const a = await ok('POST', '/produtos', { referencia: 'EDV-A', descricao: 'Brinco Edição Venda A', preco: 1000, custo: 300 });
  const b = await ok('POST', '/produtos', { referencia: 'EDV-B', descricao: 'Anel Edição Venda B', preco: 2500, custo: 800 });
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 3 }, { codigoBarras: b.codigoBarras, quantidade: 2 }] });
  const saldo = async (p) => (await ok('GET', `/produtos/codigo/${p.codigoBarras}?localId=${ctx.loja.id}`)).saldo;
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'debito', valor: 1000, parcelas: 1 }] });
  assert.equal(await saldo(a), 2);
  const r = await ok('PATCH', `/vendas/${v.id}/itens`, { itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: b.codigoBarras, quantidade: 1 }], motivo: 'faltou lançar' });
  assert.equal(r.total, 4500);
  assert.equal(await saldo(a), 1);
  assert.equal(await saldo(b), 1);
  const det = await ok('GET', `/vendas/${v.id}`);
  assert.equal(det.total, 4500);
  assert.equal(det.pagamentos[0].valor, 4500);
  const tits = await ok('GET', `/financeiro/titulos?busca=${encodeURIComponent(`Venda nº ${v.numero}`)}`);
  const lista = (Array.isArray(tits) ? tits : tits.itens).filter((t) => t.status !== 'cancelado');
  assert.equal(lista.reduce((s, t) => s + t.valor, 0), 4500, 'a parcela acompanha o novo total');
  // Tira a peça B: volta ao estoque e o valor cai.
  await ok('PATCH', `/vendas/${v.id}/itens`, { itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }], motivo: 'cliente desistiu do anel' });
  assert.equal(await saldo(b), 2);
  assert.equal((await ok('GET', `/vendas/${v.id}`)).total, 2000);
  const vazio = await chamar('PATCH', `/vendas/${v.id}/itens`, { itens: [{ codigoBarras: a.codigoBarras, quantidade: 0 }], motivo: 'teste' });
  assert.equal(vazio.status, 400);
  // Peça sem estoque no local: só entra marcando "mesmo sem estoque" (o saldo fica negativo).
  const c = await ok('POST', '/produtos', { referencia: 'EDV-C', descricao: 'Colar Edição Venda C', preco: 3000, custo: 900 });
  const sem = await chamar('PATCH', `/vendas/${v.id}/itens`, { itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: c.codigoBarras, quantidade: 1 }], motivo: 'incluir colar' });
  assert.equal(sem.status, 400, 'sem estoque, recusa');
  await ok('PATCH', `/vendas/${v.id}/itens`, { itens: [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: c.codigoBarras, quantidade: 1 }], motivo: 'incluir colar', semEstoque: true });
  assert.equal(await saldo(c), -1, 'saldo negativo, acertado no inventário');
  assert.equal((await ok('GET', `/vendas/${v.id}`)).total, 5000);
  // Acréscimo (pagou 50,10) e pagamento refeito: o lançado é estornado e as formas novas entram no financeiro.
  const itensV = [{ codigoBarras: a.codigoBarras, quantidade: 2 }, { codigoBarras: c.codigoBarras, quantidade: 1 }];
  assert.equal((await chamar('PATCH', `/vendas/${v.id}/itens`, { itens: itensV, motivo: 'pagou a mais', acrescimo: 10, pagamentos: [{ forma: 'debito', valor: 2500 }] })).status, 400, 'pagamentos precisam fechar o total');
  await ok('PATCH', `/vendas/${v.id}/itens`, { itens: itensV, motivo: 'pagou a mais', acrescimo: 10, pagamentos: [{ forma: 'debito', valor: 2500 }, { forma: 'pix', valor: 2510 }] });
  const dv = await ok('GET', `/vendas/${v.id}`);
  assert.equal(dv.total, 5010);
  assert.deepEqual(dv.pagamentos.map((x) => [x.forma, x.valor]).sort(), [['debito', 2500], ['pix', 2510]]);
  const lista2 = async (aba) => { const r = await ok('GET', `/financeiro/titulos?aba=${aba}&busca=${encodeURIComponent(`Venda nº ${v.numero}`)}`); return Array.isArray(r) ? r : r.itens; };
  const ativos = [...(await lista2('abertos')), ...(await lista2('pagos'))];
  assert.equal(ativos.reduce((t, x) => t + x.valor, 0), 5010, 'só as parcelas novas valem');
  assert.ok(ativos.some((t) => t.formaPagamento === 'pix' && t.status === 'pago'));
  // Pedido (maleta) aberto: incluir peça sem estoque no local de saída.
  const cpfR = (() => { const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10)); const dv = (x) => { const r = (x.reduce((t, y, i) => t + y * (x.length + 1 - i), 0) * 10) % 11; return r === 10 ? 0 : r; }; n.push(dv(n)); n.push(dv(n)); return n.join(''); })();
  const repE = await ok('POST', '/pessoas', { tipo: 'representante', nome: 'Rep Edição Pedido', documento: cpfR, telefone1: '27999991234', email: 'rep.edicao@exemplo.com', cep: '29880000', logradouro: 'Rua B', numero: '2', bairro: 'Centro', estadoCivil: 'solteira', profissao: 'manicure', cidade: 'Mucurici', uf: 'ES', modeloTrabalho: 'consignado', limiteCredito: 100000, status: 'ativo' });
  await ok('PATCH', `/pessoas/${repE.id}`, { status: 'ativo' });
  await ok('POST', '/estoque/entradas', { destinoId: ctx.deposito.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }] });
  const m = await ok('POST', '/maletas', { representanteId: repE.id, origemId: ctx.deposito.id, itens: [{ codigoBarras: a.codigoBarras, quantidade: 1 }], liberarExcecao: true });
  const d = await ok('POST', '/produtos', { referencia: 'EDV-D', descricao: 'Pulseira Edição Maleta D', preco: 1500, custo: 400 });
  assert.equal((await chamar('POST', `/maletas/${m.id}/incluir`, { itens: [{ codigoBarras: d.codigoBarras, quantidade: 1 }], liberarExcecao: true })).status, 400, 'sem estoque, recusa');
  await ok('POST', `/maletas/${m.id}/incluir`, { itens: [{ codigoBarras: d.codigoBarras, quantidade: 1 }], liberarExcecao: true, semEstoque: true });
  assert.ok((await ok('GET', `/maletas/${m.id}`)).itens.some((i) => i.codigoBarras === d.codigoBarras && i.enviada === 1), 'a peça entrou no pedido');
  assert.equal((await ok('GET', `/produtos/codigo/${d.codigoBarras}?localId=${ctx.deposito.id}`)).saldo, -1);
});

test('caixa retroativo da loja: abre caixa de um dia que passou, as vendas entram nele com aquela data e ele fecha à parte', async () => {
  const p = await ok('POST', '/produtos', { referencia: 'RETRO-1', descricao: 'Brinco Caixa Retroativo', preco: 3990, custo: 1000 });
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 2 }] });
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);
  const ontem = dia(3);
  assert.equal((await chamar('POST', '/caixas/abrir', { localId: ctx.loja.id, data: dia(-1) })).status, 400, 'não abre no futuro');
  const c = await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 5000, data: ontem });
  assert.equal(c.dataRetroativa, ontem);
  assert.equal((await chamar('POST', '/caixas/abrir', { localId: ctx.loja.id, data: ontem })).status, 400, 'um caixa por dia');
  assert.ok((await ok('GET', `/caixas/retroativos?localId=${ctx.loja.id}`)).some((x) => x.id === c.id));
  const v = await ok('POST', '/vendas', { localId: ctx.loja.id, tipo: 'balcao', caixaId: c.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'dinheiro', valor: 3990 }] });
  const det = await ok('GET', `/vendas/${v.id}`);
  assert.equal(new Date(new Date(det.criadoEm).getTime() - 3 * 3600_000).toISOString().slice(0, 10), ontem, 'a venda fica com a data do caixa');
  const at = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}&caixaId=${c.id}`);
  assert.equal(at.id, c.id);
  assert.equal(at.vendas, 1);
  assert.equal(at.porForma.dinheiro, 5000 + 3990);
  await ok('POST', `/caixas/${c.id}/fechar`, { contado: { dinheiro: 8990 } });
  assert.ok(!(await ok('GET', `/caixas/retroativos?localId=${ctx.loja.id}`)).some((x) => x.id === c.id), 'fechado sai da lista');
  assert.equal((await chamar('POST', '/vendas', { localId: ctx.loja.id, tipo: 'balcao', caixaId: c.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'dinheiro', valor: 3990 }] })).status, 400, 'caixa fechado não recebe venda');
});

test('venda lançada no caixa de hoje mas é de ontem: trocar a data tira do caixa de hoje e põe no caixa de ontem', async () => {
  const p = await ok('POST', '/produtos', { referencia: 'TIRA-1', descricao: 'Anel Tirar do Caixa', preco: 2990, custo: 800 });
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 3 }] });
  let hojeCx = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  if (!hojeCx?.aberto) await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 0 });
  hojeCx = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  const dia = (n) => new Date(Date.now() - 3 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);
  const ontem = dia(5);
  const retro = await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, data: ontem });
  const venda = () => ok('POST', '/vendas', { localId: ctx.loja.id, tipo: 'balcao', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'debito', valor: 2990 }] });
  const v1 = await venda();
  assert.equal((await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).vendas, hojeCx.vendas + 1);
  const r = await ok('PATCH', `/vendas/${v1.id}/data`, { data: ontem, motivo: 'esqueceu de trocar a data' });
  assert.equal(r.caixa.para, retro.id, 'foi para o caixa de ontem');
  assert.equal((await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).vendas, hojeCx.vendas, 'saiu do caixa de hoje');
  assert.equal((await ok('GET', `/caixas/atual?localId=${ctx.loja.id}&caixaId=${retro.id}`)).vendas, 1);
  // Tirar do caixa à mão: fica fora de caixa (sem caixa retroativo do dia).
  const v2 = await venda();
  assert.equal((await chamar('POST', `/vendas/${v2.id}/tirar-do-caixa`, { motivo: '' })).status, 400);
  const t = await ok('POST', `/vendas/${v2.id}/tirar-do-caixa`, { motivo: 'lançada no caixa errado' });
  assert.equal(t.para, null);
  assert.equal((await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).vendas, hojeCx.vendas);
  assert.equal((await ok('GET', `/vendas/${v2.id}`)).total, 2990, 'a venda continua valendo');
  assert.equal((await chamar('POST', `/vendas/${v2.id}/tirar-do-caixa`, { motivo: 'de novo' })).status, 400, 'já está fora');
});

test('venda de balcão com a data de outro dia: entra no caixa aberto daquele dia; a que ficou fora pode ser colocada no caixa', async () => {
  const p = await ok('POST', '/produtos', { referencia: 'COLOCA-1', descricao: 'Óculos Colocar no Caixa', preco: 23980, custo: 5000 });
  await ok('POST', '/estoque/entradas', { destinoId: ctx.loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 3 }] });
  let cx = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  if (!cx?.aberto) { await ok('POST', '/caixas/abrir', { localId: ctx.loja.id, valorAbertura: 0 }); cx = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`); }
  const diaCx = new Date(new Date(cx.abertoEm).getTime() - 3 * 3600_000).toISOString().slice(0, 10);
  const v1 = await ok('POST', '/vendas', { localId: ctx.loja.id, tipo: 'balcao', dataVenda: diaCx, itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'credito', valor: 23980 }] });
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  if (diaCx < hoje) assert.equal((await ok('GET', `/vendas/${v1.id}`)).caixaId, cx.id, 'data do dia em que o caixa estava aberto: entra nele');
  // Venda fora de caixa (como as lançadas antes da correção) → colocar no caixa.
  const antes = (await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).vendas;
  const v2 = await ok('POST', '/vendas', { localId: ctx.loja.id, tipo: 'balcao', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'credito', valor: 23980 }] });
  await ok('POST', `/vendas/${v2.id}/tirar-do-caixa`, { motivo: 'simular venda fora do caixa' });
  assert.equal((await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`)).vendas, antes);
  const r = await ok('POST', `/vendas/${v2.id}/colocar-no-caixa`, { motivo: 'lançada com a data de ontem' });
  assert.equal(r.caixaId, cx.id);
  const depois = await ok('GET', `/caixas/atual?localId=${ctx.loja.id}`);
  assert.equal(depois.vendas, antes + 1, 'voltou para o caixa');
  assert.equal((await chamar('POST', `/vendas/${v2.id}/colocar-no-caixa`, { motivo: 'de novo' })).status, 400, 'já está no caixa');
});

test('baixa com tarifa: a taxa vira despesa paga pela mesma conta e sai junto no estorno', async () => {
  const emp = (await ok('GET', '/empresas'))[0];
  const conta = await ok('POST', '/financeiro/contas', { empresaId: emp.id, nome: 'Conta tarifa teste', tipo: 'banco' });
  const [t] = await ok('POST', '/financeiro/titulos', { empresaId: emp.id, tipo: 'receber', descricao: 'Acerto cartão tarifa', valor: 66373, vencimento: '2026-12-08', formaPagamento: 'credito' });
  const saldoDa = async () => (await ok('GET', '/financeiro/contas')).find((c) => c.id === conta.id);
  await ok('POST', `/financeiro/titulos/${t.id}/baixar`, { pagoEm: '2026-12-08', contaId: conta.id, tarifa: 1991 });
  const c1 = await saldoDa();
  assert.equal(Number(c1.saldo ?? c1.saldoHoje), 64382, 'caiu na conta o valor menos a taxa');
  const pagos = await ok('GET', `/financeiro/titulos?tipo=pagar&aba=pagos&busca=${encodeURIComponent('Acerto cartão tarifa')}`);
  const taxa = (pagos.itens ?? pagos).find((x) => /Taxa da maquininha/.test(x.descricao));
  assert.ok(taxa, 'a taxa virou despesa');
  assert.equal(taxa.valor, 1991);
  assert.equal(taxa.pagoEm, '2026-12-08');
  await ok('POST', `/financeiro/titulos/${t.id}/estornar`, { motivo: 'teste de estorno' });
  const c2 = await saldoDa();
  assert.equal(Number(c2.saldo ?? c2.saldoHoje), 0, 'estorno tira o recebimento e a taxa');
});

test('unificar empresas: a "Loja" com o mesmo CNPJ entra na Matriz sem perder lançamento, venda, conta nem local', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  try {
    const conta = async () => (await banco.query(`select (select count(*)::int from titulos) t, (select coalesce(sum(valor),0)::bigint from titulos) sv, (select count(*)::int from vendas) v, (select coalesce(sum(total),0)::bigint from vendas) tv, (select count(*)::int from locais_estoque) l, (select count(*)::int from contas) c`)).rows[0];
    const antes = await conta();
    const emps0 = await ok('GET', '/empresas');
    assert.ok(emps0.length >= 2, 'o teste tem a Matriz e a Loja');
    const sql = (await import('node:fs')).readFileSync(new URL('../drizzle/0084_unificar_empresas.sql', import.meta.url), 'utf8');
    await banco.query(sql);
    await banco.query(sql); // rodar de novo não muda nada
    const depois = await conta();
    assert.deepEqual(depois, antes, 'nada se perde');
    const emps = await ok('GET', '/empresas');
    assert.equal(emps.length, 1, 'só a Matriz fica ativa');
    assert.equal((await ok('GET', '/empresas?todas=1')).length, emps0.length, 'a Loja fica guardada como inativa');
    const { rows } = await banco.query(`select count(*)::int n from titulos t join empresas e on e.id = t.empresa_id where not e.ativo`);
    assert.equal(rows[0].n, 0, 'nenhum lançamento ficou na empresa inativa');
    const caixas = (await banco.query(`select count(*)::int n from contas where tipo = 'caixa' and ativo and nome = 'Caixa'`)).rows[0].n;
    assert.equal(caixas, 1, 'um Caixa só');
  } finally {
    await banco.end();
  }
});

test('maquininhas: cadastro com taxas e prazos; a venda lança a taxa prevista em Contas a pagar, com e sem antecipação, e a conciliação troca pela real', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://aritana:aritana@localhost:5432/aritana_teste' });
  await banco.connect();
  try {
    const lista0 = await ok('GET', '/configuracoes/maquininhas');
    assert.ok(['PagBank', 'Stone', 'InfinitePay'].every((n) => lista0.some((m) => m.nome === n)), 'as da lista antiga viraram cadastro');
    const conta = (await ok('GET', '/financeiro/contas'))[0];
    const m = await ok('POST', '/configuracoes/maquininhas', { nome: 'Maq Teste E2E', contaId: conta.id, taxaDebitoPb: 200, prazoDebitoDias: 2, taxaPixPb: 100, prazoCreditoDias: 30, prazoAntecipacaoDias: 1, taxasCreditoPb: [300, 400, 500], taxasAntecipadoPb: [500, 600] });
    assert.equal((await chamar('POST', '/configuracoes/maquininhas', { nome: 'maq teste e2e' })).status, 400, 'nome repetido');
    assert.ok((await ok('GET', '/configuracoes/regras-venda')).maquininhas.includes('Maq Teste E2E'), 'aparece na venda');
    // Edição parcial não apaga as taxas já cadastradas.
    await ok('PATCH', `/configuracoes/maquininhas/${m.id}`, { observacao: 'contrato 2027' });
    const m1 = (await ok('GET', '/configuracoes/maquininhas')).find((x) => x.id === m.id);
    assert.deepEqual(m1.taxasCreditoPb, [300, 400, 500]);
    assert.equal(m1.taxaDebitoPb, 200);

    const loja = (await ok('GET', '/estoque/locais')).find((l) => l.tipo === 'loja');
    const p = (await ok('GET', '/produtos')).itens.find((x) => x.preco >= 1000);
    await ok('POST', '/estoque/entradas', { destinoId: loja.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 4 }] });
    const venda = (forma, parcelas = 1) => ok('POST', '/vendas', { localId: loja.id, tipo: 'avulsa', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma, valor: p.preco, maquininha: 'Maq Teste E2E', parcelas }] });
    const hojeSP = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const dias = (d) => Math.round((Date.parse(d) - Date.parse(hojeSP)) / 86400_000);
    const recebiveis = async (vendaId) => (await banco.query(`select id, valor, vencimento::text, status from titulos where origem_tipo = 'venda' and origem_id = $1 order by parcela`, [vendaId])).rows;
    const taxas = async (ids) => (await banco.query(`select t.origem_id, t.valor, t.status, t.vencimento::text, t.tipo, pc.chave from titulos t left join plano_contas pc on pc.id = t.plano_conta_id where t.origem_tipo = 'taxa_maquininha' and t.origem_id = any($1)`, [ids])).rows;

    // Sem antecipação, 3x: uma parcela a cada 30 dias, taxa de 3x (5%) em cada uma, em Contas a pagar.
    const v3 = await venda('credito', 3);
    const r3 = await recebiveis(v3.id);
    assert.deepEqual(r3.map((r) => dias(r.vencimento)), [30, 60, 90]);
    const t3 = await taxas(r3.map((r) => r.id));
    assert.equal(t3.length, 3);
    assert.ok(t3.every((t) => t.tipo === 'pagar' && t.status === 'aberto' && t.chave === 'taxas_cartao'));
    assert.equal(t3.reduce((a, t) => a + t.valor, 0), r3.reduce((a, r) => a + Math.round((r.valor * 500) / 10000), 0));
    assert.equal(t3.find((t) => t.origem_id === r3[0].id).vencimento, r3[0].vencimento, 'a taxa vence no dia em que o dinheiro cai');

    // Na tela de conciliação aparece o líquido esperado; conciliar troca a prevista pela real.
    const c = await ok('GET', '/financeiro/cartao');
    const item = c.itens.find((i) => i.id === r3[0].id);
    assert.equal(item.taxaPrevista, t3.find((t) => t.origem_id === r3[0].id).valor);
    const real = item.taxaPrevista + 3;
    await ok('POST', '/financeiro/cartao/conciliar', { ids: [item.id], valorRecebido: item.valor - real, recebidoEm: c.hoje, contaId: conta.id });
    const depois = await taxas([item.id]);
    assert.equal(depois[0].status, 'cancelado', 'a prevista sai');
    const reais = (await banco.query(`select valor from titulos where tipo = 'pagar' and status = 'pago' and descricao like 'Taxa da maquininha%' order by criado_em desc limit 1`)).rows[0];
    assert.equal(reais.valor, real, 'entra a taxa real');
    // Estorno da baixa: a prevista volta.
    await ok('POST', `/financeiro/titulos/${item.id}/estornar`, { motivo: 'teste' });
    assert.equal((await taxas([item.id]))[0].status, 'aberto');

    // Com antecipação, 2x: tudo cai em 1 dia, com a taxa da antecipação (6%).
    await ok('PATCH', `/configuracoes/maquininhas/${m.id}`, { antecipacao: true });
    const v2 = await venda('credito', 2);
    const r2 = await recebiveis(v2.id);
    assert.deepEqual(r2.map((r) => dias(r.vencimento)), [1, 1]);
    const t2 = await taxas(r2.map((r) => r.id));
    assert.equal(t2.reduce((a, t) => a + t.valor, 0), r2.reduce((a, r) => a + Math.round((r.valor * 600) / 10000), 0));

    // Débito: prazo e taxa da maquininha. Pix por QR: taxa já paga, na conta da maquininha.
    const vd = await venda('debito');
    const rd = await recebiveis(vd.id);
    assert.equal(dias(rd[0].vencimento), 2);
    assert.equal((await taxas([rd[0].id]))[0].valor, Math.round((p.preco * 200) / 10000));
    const vp = await venda('pix');
    const rp = (await banco.query(`select id, conta_id from titulos where origem_tipo = 'venda' and origem_id = $1`, [vp.id])).rows[0];
    assert.equal(rp.conta_id, conta.id, 'Pix por QR cai na conta da maquininha');
    const tp = (await taxas([rp.id]))[0];
    assert.equal(tp.status, 'pago');
    assert.equal(tp.valor, Math.round((p.preco * 100) / 10000));

    // Venda cancelada: as taxas previstas saem junto (inclusive a do Pix).
    await ok('POST', `/vendas/${vp.id}/cancelar`, { motivo: 'teste' });
    await ok('POST', `/vendas/${vd.id}/cancelar`, { motivo: 'teste' });
    assert.ok((await taxas([rp.id, rd[0].id])).every((t) => t.status === 'cancelado'));

    // Maquininha sem taxa cadastrada: segue como antes, sem taxa prevista.
    const vs = await ok('POST', '/vendas', { localId: loja.id, tipo: 'avulsa', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma: 'debito', valor: p.preco, maquininha: 'Stone' }] });
    assert.equal((await taxas((await recebiveis(vs.id)).map((r) => r.id))).length, 0);
  } finally {
    await banco.end();
  }
});

test('Mercado Livre: conectar, publicar, estoque e preço iguais, pedido vira venda com tarifa, nota e etiqueta', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL }); await banco.connect();
  const mlSim = async (d = {}) => (await fetch(`${SIM}/__ml`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) })).json();
  const esperar = async (fn, oque) => { for (let i = 0; i < 60; i++) { const r = await fn(); if (r) return r; await new Promise((x) => setTimeout(x, 100)); } assert.fail(`não aconteceu: ${oque}`); };
  const aviso = (resource, extra = {}) => fetch(`${API}/integracoes/mercadolivre/notificacoes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: 'orders_v2', resource, user_id: 777, application_id: 123456, ...extra }) });
  try {
    // Conexão: credenciais na tela, autorização com state e PKCE.
    assert.equal((await chamar('GET', '/marketplace/ml/conectar')).status, 400, 'sem credencial não conecta');
    await ok('PUT', '/integracoes/mercado_livre', { valores: { ML_APP_ID: '123456', ML_SECRET: 'ml-segredo' } });
    const conta0 = await ok('GET', '/marketplace/ml/conta');
    assert.ok(conta0.retorno.endsWith('/api/integracoes/mercadolivre/retorno'));
    assert.ok(conta0.configurado && !conta0.conectado);
    const u = new URL((await ok('GET', '/marketplace/ml/conectar')).url);
    await mlSim({ desafio: u.searchParams.get('code_challenge') });
    const voltar = (state) => fetch(`${API}/integracoes/mercadolivre/retorno?code=codigo-ml&state=${state}`, { redirect: 'manual' });
    assert.match((await voltar('inventado')).headers.get('location'), /ml=erro/);
    assert.match((await voltar(u.searchParams.get('state'))).headers.get('location'), /ml=ok/);
    assert.match((await voltar(u.searchParams.get('state'))).headers.get('location'), /ml=erro/, 'o state só vale uma vez');
    const conta = await ok('GET', '/marketplace/ml/conta');
    assert.ok(conta.conectado && conta.conta === 'ARITANA.TESTE');
    assert.ok(!JSON.stringify(await ok('GET', '/integracoes')).includes('ml-segredo'));

    // Peça pronta, com estoque no local do Mercado Livre.
    const foto = '/api/arquivos/fotos/ml-teste.jpg';
    const p = await ok('POST', '/produtos', { descricao: 'Zz Colar do Mercado Livre', referencia: 'ZZML-1', preco: 10000, custo: 3000, ncm: '71171900', cor: 'Dourado' });
    const id = p.id;
    const cod = p.codigoBarras;
    await banco.query(`update produtos set fotos = $2::jsonb, titulo_marketplace = 'Colar Ponto De Luz Dourado', preco_marketplace = 11990, descricao_completa = $3, medidas = '{"peso":5,"pacoteAltura":4,"pacoteLargura":10,"pacoteComprimento":12}'::jsonb, ncm = '71171900' where id = $1`, [id, JSON.stringify([foto, foto + '?2', foto + '?3']), 'Colar delicado com ponto de luz, banho dourado, vem pronto para presente e combina com tudo no dia a dia.']);
    await ok('POST', '/marketplace/ml/selecionar', { ids: [id], incluir: true });
    const local = await ok('POST', '/marketplace/ml/criar-local');
    assert.equal((await ok('POST', '/marketplace/ml/criar-local')).id, local.id, 'não cria dois');
    assert.match((await chamar('POST', `/marketplace/ml/${id}/publicar`)).dados.mensagem, /Sem peça no local/);
    await ok('POST', '/estoque/entradas', { destinoId: local.id, itens: [{ codigoBarras: cod, quantidade: 3 }] });
    assert.match((await chamar('POST', `/marketplace/ml/${id}/publicar`)).dados.mensagem, /categoria/);

    // Ficha: categoria sugerida, cor e motivo do GTIN já preenchidos; o resto é a pessoa quem diz.
    const ficha = await ok('GET', `/marketplace/ml/${id}/ficha`);
    assert.equal(ficha.categoria.id, 'MLB1434');
    assert.deepEqual(ficha.campos.map((c) => c.id).sort(), ['COLOR', 'EMPTY_GTIN_REASON', 'GENDER', 'MATERIAL']);
    assert.ok(ficha.valores.some((v) => v.id === 'EMPTY_GTIN_REASON' && v.value_id === '17055160'));
    assert.ok(!ficha.valores.some((v) => v.id === 'MATERIAL'), 'material nunca é inventado');
    await ok('PUT', `/marketplace/ml/${id}/ficha`, { categoriaId: 'MLB1434', atributos: ficha.valores });
    assert.match((await chamar('POST', `/marketplace/ml/${id}/conferir`)).dados.mensagem, /Material/);
    await ok('PUT', `/marketplace/ml/${id}/ficha`, { categoriaId: 'MLB1434', atributos: [...ficha.valores, { id: 'MATERIAL', value_name: 'Latão' }, { id: 'GENDER', value_id: '1', value_name: 'Mulher' }, { id: 'BRAND', value_name: 'Outra' }] });
    await ok('POST', `/marketplace/ml/${id}/conferir`);
    assert.equal((await mlSim()).itens.length, 0, 'conferir não publica');
    // Dois cliques ao mesmo tempo: um anúncio só.
    const dois = await Promise.all([chamar('POST', `/marketplace/ml/${id}/publicar`), chamar('POST', `/marketplace/ml/${id}/publicar`)]);
    assert.equal(dois.filter((r) => r.status < 300).length, 1, JSON.stringify(dois.map((d) => d.dados)));
    let item = (await mlSim()).itens[0];
    assert.equal((await mlSim()).itens.length, 1);
    assert.equal(item.price, 119.9); assert.equal(item.available_quantity, 3);
    assert.ok(item.family_name && !item.title && item.descricao);
    assert.equal(item.attributes.find((a) => a.id === 'BRAND').value_name, 'Aritana');
    assert.equal(item.attributes.find((a) => a.id === 'SELLER_PACKAGE_WEIGHT').value_name, '55 g');
    assert.ok(item.pictures.every((f) => /^https?:/.test(f.source)));
    assert.equal((await chamar('POST', '/marketplace/ml/selecionar', { ids: [id], incluir: false })).status, 400, 'publicada não sai da seleção');

    // Estoque e preço: só vai o que mudou; token vencido renova uma vez só.
    assert.equal((await ok('POST', '/marketplace/ml/sincronizar')).atualizados, 0);
    await ok('PATCH', `/marketplace/ml/${id}`, { preco: 12990 });
    await mlSim({ expirar: true });
    assert.equal((await ok('POST', '/marketplace/ml/sincronizar')).atualizados, 1);
    item = (await mlSim()).itens[0];
    assert.equal(item.price, 129.9);
    assert.equal((await mlSim()).renovacoes, 1);
    await ok('POST', `/marketplace/ml/${id}/status`, { status: 'paused' });
    await ok('POST', `/marketplace/ml/${id}/status`, { status: 'active' });

    // Pedido pago: vira venda pelo preço de lá, com a tarifa prevista e o estoque baixado.
    const agora = new Date(Date.now() + 1000).toISOString();
    const pedido = (pid, x = {}) => ({ id: pid, status: 'paid', date_created: agora, pack_id: null, order_items: [{ item: { id: item.id, title: 'Colar', seller_sku: cod }, quantity: 1, unit_price: 129.9, sale_fee: 18.19 }], buyer: { id: 5, nickname: 'COMPRADORA', billing_info: { id: 'b1' } }, seller: { id: 777 }, shipping: { id: pid + 1 }, ...x });
    const endereco = { street_name: 'Rua das Flores', street_number: '10', city_name: 'São Paulo', neighborhood: 'Centro', state: { name: 'São Paulo' }, zip_code: '01001000' };
    await mlSim({ pedidos: [pedido(2000001000)], envios: [{ id: 2000001001, status: 'ready_to_ship', substatus: 'invoice_pending' }], billing: [{ id: 'b1', dados: { buyer: { billing_info: { name: 'Compradora', last_name: 'De Teste', identification: { type: 'CPF', number: '52998224725' }, address: endereco } } } }] });
    await aviso('/orders/2000001000', { user_id: 999 });
    await aviso('/orders/2000001000/../../users/me');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await ok('GET', '/marketplace/ml/pedidos')).itens.length, 0, 'aviso de outra conta ou endereço estranho é ignorado');
    await Promise.all([aviso('/orders/2000001000'), aviso('/orders/2000001000')]);
    const ped = await esperar(async () => (await ok('GET', '/marketplace/ml/pedidos')).itens.find((x) => x.vendaId), 'pedido virar venda');
    await aviso('/orders/2000001000'); await ok('POST', '/marketplace/ml/pedidos/buscar');
    const vs = (await banco.query(`select * from vendas where observacao like 'Mercado Livre nº 2000001000%'`)).rows;
    assert.equal(vs.length, 1, 'uma venda só');
    assert.equal(vs[0].total, 12990); assert.equal(vs[0].vendedor_id, null);
    const rec = (await banco.query(`select * from titulos where origem_tipo = 'venda' and origem_id = $1`, [vs[0].id])).rows;
    assert.deepEqual(rec.map((r) => [r.valor, r.status]), [[12990, 'aberto']]);
    const tarifa = await esperar(async () => (await banco.query(`select valor, status from titulos where origem_tipo = 'taxa_maquininha' and origem_id = $1`, [rec[0].id])).rows[0], 'tarifa');
    assert.deepEqual(tarifa, { valor: 1819, status: 'aberto' });
    await esperar(async () => (await mlSim()).itens[0].available_quantity === 2, 'estoque de lá cair para 2');

    // Nota: destinatário vem do Mercado Livre, com o intermediador; o XML vai para lá e a etiqueta sai.
    await banco.query(`update empresas set cnpj = coalesce(cnpj, '11222333000181'), uf = coalesce(uf, 'ES') where id = $1`, [vs[0].empresa_id]);
    await ok('POST', `/marketplace/ml/pedidos/${ped.id}/nota`);
    const nfe = (await recebidos()).filter((r) => r.metodo === 'POST' && r.caminho.startsWith('/focus/v2/nfe?')).pop().corpo;
    assert.equal(nfe.uf_destinatario, 'SP'); assert.equal(nfe.cpf_destinatario, '52998224725');
    assert.deepEqual([nfe.presenca_comprador, nfe.indicador_intermediario, nfe.cnpj_intermediario, nfe.id_intermediario], [2, 1, '03007331000141', 'ARITANA.TESTE']);
    assert.equal(nfe.items[0].valor_bruto, '129.90', 'o valor da nota é o do pedido');
    await ok('POST', `/marketplace/ml/pedidos/${ped.id}/enviar-nota`);
    assert.deepEqual((await mlSim()).notas, ['2000001001']);
    const comNota = (await ok('GET', '/marketplace/ml/pedidos')).itens[0];
    assert.ok(comNota.notaEnviadaEm && comNota.envioSubstatus === 'ready_to_print');
    const et = await fetch(`${API}/marketplace/ml/pedidos/${ped.id}/etiqueta`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(et.headers.get('content-type'), 'application/pdf');

    // Carrinho com dois pedidos e preços diferentes: uma venda com o total certo.
    await mlSim({ pedidos: [pedido(2000002000, { pack_id: 3000000001, shipping: { id: null } }), pedido(2000002010, { pack_id: 3000000001, shipping: { id: null }, order_items: [{ item: { id: item.id, title: 'Colar', seller_sku: cod }, quantity: 1, unit_price: 100.01, sale_fee: 10 }] })], packs: [{ id: 3000000001, orders: [{ id: 2000002000 }, { id: 2000002010 }] }] });
    await ok('POST', '/marketplace/ml/pedidos/buscar');
    const vp = (await banco.query(`select total from vendas where observacao like 'Mercado Livre nº 3000000001%'`)).rows;
    assert.deepEqual(vp, [{ total: 22991 }]);

    // Sem estoque: não vira venda, fica com o motivo, e a tentativa de novo funciona depois da entrada.
    await mlSim({ pedidos: [pedido(2000004000, { shipping: { id: null } })] });
    await ok('POST', '/marketplace/ml/pedidos/buscar');
    const semEst = (await ok('GET', '/marketplace/ml/pedidos?situacao=atencao')).itens.find((x) => x.chave === '2000004000');
    assert.match(semEst.erro, /Não virou venda/);
    await ok('POST', '/estoque/entradas', { destinoId: local.id, itens: [{ codigoBarras: cod, quantidade: 1 }] });
    await ok('POST', `/marketplace/ml/pedidos/${semEst.id}/venda`);
    assert.equal((await chamar('POST', `/marketplace/ml/pedidos/${semEst.id}/venda`)).status, 400, 'não lança duas vezes');

    // Cancelado depois: só avisa, não mexe na venda.
    await mlSim({ pedidos: [pedido(2000004000, { status: 'cancelled', shipping: { id: null } })] });
    await ok('POST', '/marketplace/ml/pedidos/buscar');
    const canc = (await ok('GET', '/marketplace/ml/pedidos?situacao=atencao')).itens.find((x) => x.chave === '2000004000');
    assert.match(canc.erro, /cancele a venda/);
    assert.equal(canc.vendaStatus, 'concluida');
    await ok('POST', `/vendas/${canc.vendaId}/cancelar`, { motivo: 'cancelada no ML' });
    assert.ok(!(await ok('GET', '/marketplace/ml/pedidos?situacao=atencao')).itens.some((x) => x.chave === '2000004000'));

    // Assumir um anúncio feito à mão; de outra conta, não.
    const p2 = await ok('POST', '/produtos', { descricao: 'Zz Brinco anunciado à mão', referencia: 'ZZML-2', preco: 5000, custo: 1000 });
    await ok('POST', '/estoque/entradas', { destinoId: local.id, itens: [{ codigoBarras: p2.codigoBarras, quantidade: 4 }] });
    await mlSim({ itens: [{ id: 'MLB70000001', seller_id: 777, status: 'active', price: 79.9, available_quantity: 9, variations: [], category_id: 'MLB1434' }, { id: 'MLB70000002', seller_id: 1, status: 'active', price: 1 }] });
    assert.match((await chamar('POST', `/marketplace/ml/${p2.id}/vincular`, { codigo: 'MLB70000002' })).dados.mensagem, /não é da conta/);
    await ok('POST', `/marketplace/ml/${p2.id}/vincular`, { codigo: 'https://produto.mercadolivre.com.br/MLB-70000001-brinco' });
    await ok('POST', '/marketplace/ml/sincronizar');
    const lig = (await mlSim()).itens.find((i) => i.id === 'MLB70000001');
    assert.deepEqual([lig.price, lig.available_quantity], [79.9, 4], 'mantém o preço de lá e acerta o estoque');

    await ok('POST', '/marketplace/ml/desconectar');
    assert.equal((await ok('GET', '/marketplace/ml/conta')).conectado, false);
    for (const x of [id, p2.id]) await ok('PATCH', `/produtos/${x}`, { ativo: false });
  } finally {
    await banco.end();
  }
});

test('caixa que passou da meia-noite: não abre outro do mesmo dia; dois abertos se juntam sem mudar as vendas', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL }); await banco.connect();
  try {
    const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10);
    const ev = await ok('POST', '/eventos', { nome: 'Feira da meia-noite' });
    const p = await ok('POST', '/produtos', { descricao: 'Zz Peça da feira', referencia: 'ZZCX-1', preco: 5000, custo: 1000 });
    await ok('POST', '/estoque/entradas', { destinoId: ev.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 5 }] });
    const venda = (extra, forma) => ok('POST', '/vendas', { localId: ev.id, tipo: 'balcao', itens: [{ codigoBarras: p.codigoBarras, quantidade: 1 }], pagamentos: [{ forma, valor: 5000 }], ...extra });
    // Já existia a divisão (retroativo aberto antes da trava): o normal foi aberto ontem e continua aberto.
    const retro = await ok('POST', '/caixas/abrir', { localId: ev.id, data: ontem });
    const normal = await ok('POST', '/caixas/abrir', { localId: ev.id, valorAbertura: 2000 });
    assert.equal((await chamar('POST', `/caixas/${retro.id}/juntar`)).status, 400, 'dias diferentes não juntam');
    await banco.query(`update caixas set aberto_em = $2 where id = $1`, [normal.id, `${ontem}T18:00:00-03:00`]);
    await venda({ caixaId: retro.id }, 'pix');
    await venda({ caixaId: retro.id }, 'dinheiro');
    const antes = (await banco.query(`select id, total, criado_em from vendas where local_id = $1 order by id`, [ev.id])).rows;
    const r = await ok('POST', `/caixas/${retro.id}/juntar`);
    assert.equal(r.vendas, 2);
    const cx = await ok('GET', `/caixas/atual?localId=${ev.id}`);
    assert.equal(cx.id, normal.id);
    assert.deepEqual([cx.vendas, cx.porForma.dinheiro, cx.porForma.pix], [2, 7000, 5000]);
    assert.deepEqual((await banco.query(`select id, total, criado_em from vendas where local_id = $1 order by id`, [ev.id])).rows, antes, 'as vendas não mudam');
    assert.equal((await chamar('POST', `/caixas/${retro.id}/juntar`)).status, 400, 'só uma vez');
    // Com o de ontem aberto, não abre outro de ontem; a venda com data de ontem entra nele.
    const n = await chamar('POST', '/caixas/abrir', { localId: ev.id, data: ontem });
    assert.equal(n.status, 400); assert.match(n.dados.mensagem, /ainda está aberto/);
    await venda({ dataVenda: ontem }, 'pix');
    assert.equal((await ok('GET', `/caixas/atual?localId=${ev.id}`)).porForma.pix, 10000);
    const pn = await ok('GET', `/vendas/painel?aba=concluidas&localId=${ev.id}`);
    assert.equal((pn.atual ?? pn.resumo ?? pn).pecas, 3, 'o painel conta as peças');
    await ok('POST', `/caixas/${normal.id}/fechar`, { contado: { dinheiro: 7000, pix: 10000 } });
    await ok('PATCH', `/produtos/${p.id}`, { ativo: false });
  } finally { await banco.end(); }
});

test('NFC-e em lote: prévia, para na primeira recusada, emite como consumidor não identificado e não repete', async () => {
  const pg = createRequire(import.meta.url)('pg');
  const banco = new pg.Client({ connectionString: process.env.DATABASE_URL }); await banco.connect();
  const focus = (semCsc) => fetch(`${SIM}/__focus`, { method: 'POST', body: JSON.stringify({ semCsc }) });
  const fim = async () => { for (let i = 0; i < 100; i++) { const s = await ok('GET', '/fiscal/lote'); if (!s.rodando) return s; await new Promise((r) => setTimeout(r, 50)); } assert.fail('lote não terminou'); };
  try {
    const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10);
    const ev = await ok('POST', '/eventos', { nome: 'Feira do lote' });
    await banco.query(`update empresas set cnpj = coalesce(cnpj, '11222333000181'), uf = coalesce(uf, 'ES')`);
    const p = await ok('POST', '/produtos', { descricao: 'Zz Peça do lote', referencia: 'ZZLT-1', preco: 5000, custo: 1000, ncm: '71171900' });
    const s = await ok('POST', '/produtos', { descricao: 'Zz Peça sem NCM', referencia: 'ZZLT-2', preco: 3000, custo: 1000 });
    await banco.query(`update produtos set ncm = case when id = $1 then '71171900' else null end where id in ($1, $2)`, [p.id, s.id]);
    await ok('POST', '/estoque/entradas', { destinoId: ev.id, itens: [{ codigoBarras: p.codigoBarras, quantidade: 5 }, { codigoBarras: s.codigoBarras, quantidade: 1 }] });
    const vender = (cb, valor) => ok('POST', '/vendas', { localId: ev.id, tipo: 'avulsa', dataVenda: ontem, itens: [{ codigoBarras: cb, quantidade: 1 }], pagamentos: [{ forma: 'pix', valor }] });
    for (let i = 0; i < 3; i++) await vender(p.codigoBarras, 5000);
    const vs = await vender(s.codigoBarras, 3000);
    const q = `de=${ontem}&ate=${hoje}&localId=${ev.id}`;
    const f = { de: ontem, ate: hoje, localId: ev.id, soTeste: false, orientacaoContador: true };
    const pr = await ok('GET', `/fiscal/lote/previa?${q}`);
    assert.deepEqual([pr.quantidade, pr.total, pr.semNcm.map((x) => x.numero)], [3, 15000, [vs.numero]]);
    assert.equal((await chamar('POST', '/fiscal/lote', { ...f, quantidade: 3, orientacaoContador: false })).status, 400, 'pede a orientação da contabilidade');
    assert.equal((await chamar('POST', '/fiscal/lote', { ...f, quantidade: 9 })).status, 400, 'só emite o que foi conferido');

    // Sem CSC: a primeira é recusada e as outras nem são enviadas.
    await focus(true);
    await ok('POST', '/fiscal/lote', { ...f, quantidade: 3 });
    let r = await fim();
    assert.deepEqual([r.autorizadas, r.falhas.length], [0, 1]);
    assert.match(r.motivoParada, /primeira nota/); assert.match(r.falhas[0].erro, /CSC/);

    // Com CSC: teste com uma, depois o resto; sem CPF nem nome.
    await focus(false);
    await ok('POST', '/fiscal/lote', { ...f, quantidade: 3, soTeste: true });
    assert.equal((await fim()).autorizadas, 1);
    const corpo = (await recebidos()).filter((x) => x.metodo === 'POST' && x.caminho.startsWith('/focus/v2/nfce')).pop().corpo;
    assert.ok(!('cpf_destinatario' in corpo) && !('nome_destinatario' in corpo), 'consumidor não identificado');
    assert.match(corpo.informacoes_adicionais_contribuinte, new RegExp(ontem.split('-').reverse().join('/')));
    await ok('POST', '/fiscal/lote', { ...f, quantidade: 2 });
    r = await fim();
    assert.deepEqual([r.autorizadas, r.falhas.length], [2, 0]);
    const ns = (await banco.query(`select n.status, count(*)::int as n from notas_fiscais n join vendas v on v.id = n.origem_id where v.local_id = $1 group by 1 order by 1`, [ev.id])).rows;
    assert.deepEqual(Object.fromEntries(ns.map((x) => [x.status, x.n])), { autorizada: 3, cancelada: 1 }, 'a recusada vira substituída');
    assert.equal((await ok('GET', `/fiscal/lote/previa?${q}`)).quantidade, 0, 'não emite de novo');
    for (const x of [p, s]) await ok('PATCH', `/produtos/${x.id}`, { ativo: false });
  } finally { await focus(false); await banco.end(); }
});
