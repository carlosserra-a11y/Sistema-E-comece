// Maquininha Mercado Pago Point, contra um Mercado Pago falso local (nenhuma chamada sai da máquina).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { criarSistema, entrarCompleto, novoProduto, criarEnderecos } from './helpers.js';

async function mpFalso() {
  const pedidos = []; const respostas = [];
  const server = http.createServer(async (req, res) => {
    let corpo = ''; for await (const p of req) corpo += p;
    pedidos.push({ metodo: req.method, url: req.url, h: req.headers, corpo: corpo ? JSON.parse(corpo) : null });
    const [status, saida] = respostas.shift() ?? [500, { message: 'sem resposta programada' }];
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(saida));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, pedidos, responder: (s, c) => respostas.push([s, c]), parar: () => new Promise((r) => server.close(r)) };
}
const ok = (r, status = 200) => { assert.equal(r.status, status, r.texto); return r.data; };
const TOKEN = 'TEST-token-secreto-123';

async function com(fn) {
  const mp = await mpFalso();
  const sis = await criarSistema({ env: { MP_API_BASE: mp.base } });
  try {
    const c = await entrarCompleto(sis);
    ok(await c.put('/api/maquininha/config', { token: TOKEN, terminal_id: 'PAX_A910__SMARTPOS123', ativo: 1 }));
    ok(await c.idem('/api/caixa/abrir', { abertura_centavos: 500 }), 201);
    await fn(sis, c, mp);
  } finally { await sis.parar(); await mp.parar(); }
}
const cobrar = (c, mp, corpo = { forma: 'CREDITO', valor_centavos: 3000, parcelas: 3 }, id = 'ORD1') => { mp.responder(201, { id, status: 'created' }); return c.post('/api/maquininha/cobrancas', corpo); };
const aprovar = async (c, mp, cobranca, id = 'ORD1') => { mp.responder(200, { id, status: 'processed' }); return ok(await c.post(`/api/maquininha/cobrancas/${cobranca.id}/atualizar`)); };

async function vendaCom(c, pagamentos) {
  const p = await novoProduto(c, { preco_centavos: 1000 });
  const [e1] = await criarEnderecos(c, 'PICKING');
  ok(await c.idem('/api/estoque/receber', { produto_id: p.id, endereco_id: e1.id, qtd: 10 }), 201);
  return await c.idem('/api/vendas', { itens: [{ tipo: 'PRODUTO', id: p.id, qtd: 3 }], valor_esperado_centavos: 3000, pagamentos });
}

test('o token fica cifrado, os terminais são listados e o modo PDV é pedido', async () => await com(async (sis, c, mp) => {
  const cfg = ok(await c.get('/api/maquininha/config'));
  assert.deepEqual([cfg.tem_token, cfg.terminal_id, cfg.ativo], [true, 'PAX_A910__SMARTPOS123', true]);
  assert.equal(JSON.stringify(cfg).includes(TOKEN), false);
  assert.equal((await sis.db.get('SELECT token_enc AS t FROM config_maquininha WHERE id = 1')).t.includes(TOKEN), false);
  mp.responder(200, { data: { terminals: [{ id: 'PAX_A910__SMARTPOS123', operating_mode: 'STANDALONE' }] } });
  assert.deepEqual(ok(await c.get('/api/maquininha/terminais')).terminais, [{ id: 'PAX_A910__SMARTPOS123', modo: 'STANDALONE' }]);
  assert.equal(mp.pedidos[0].h.authorization, `Bearer ${TOKEN}`);
  mp.responder(200, {});
  ok(await c.post('/api/maquininha/terminais/pdv'));
  assert.equal(mp.pedidos[1].metodo, 'PATCH');
  assert.deepEqual(mp.pedidos[1].corpo, { terminals: [{ id: 'PAX_A910__SMARTPOS123', operating_mode: 'PDV' }] });
}));

test('cobrança no crédito parcelado: vai para a maquininha, uma por vez, e só aprova quando o Mercado Pago aprova', async () => await com(async (sis, c, mp) => {
  const cobranca = ok(await cobrar(c, mp), 201);
  assert.equal(cobranca.status, 'CRIADA');
  const [envio] = mp.pedidos;
  assert.deepEqual([envio.metodo, envio.url], ['POST', '/v1/orders']);
  assert.match(envio.h['x-idempotency-key'], /^frio-[0-9a-f]{20}$/);
  assert.equal(envio.corpo.external_reference, envio.h['x-idempotency-key']);
  assert.deepEqual(envio.corpo.transactions.payments, [{ amount: '30.00' }]);
  assert.deepEqual(envio.corpo.config.point, { terminal_id: 'PAX_A910__SMARTPOS123', print_on_terminal: 'seller_ticket' });
  assert.deepEqual(envio.corpo.config.payment_method, { default_type: 'credit_card', default_installments: 3, installments_cost: 'seller' });
  const outra = await c.post('/api/maquininha/cobrancas', { forma: 'DEBITO', valor_centavos: 1000 });
  assert.equal(outra.erro.code, 'COBRANCA_ABERTA', outra.texto);
  mp.responder(200, { id: 'ORD1', status: 'at_terminal' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${cobranca.id}/atualizar`)).status, 'NO_TERMINAL');
  assert.equal((await aprovar(c, mp, cobranca)).status, 'APROVADA');
  const antes = mp.pedidos.length;
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${cobranca.id}/atualizar`)).status, 'APROVADA');
  assert.equal(mp.pedidos.length, antes, 'cobrança terminada não consulta de novo');
  mp.responder(201, { id: 'ORD2', status: 'created' });
  ok(await c.post('/api/maquininha/cobrancas', { forma: 'DEBITO', valor_centavos: 1000 }), 201); // maquininha livre de novo
  assert.equal(mp.pedidos.at(-1).corpo.config.payment_method.default_type, 'debit_card');
}));

test('a venda só aceita cobrança aprovada, do mesmo valor, uma única vez', async () => await com(async (sis, c, mp) => {
  const aberta = ok(await cobrar(c, mp, { forma: 'DEBITO', valor_centavos: 3000 }), 201);
  const naoAprovada = await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: aberta.id }]);
  assert.equal(naoAprovada.erro.code, 'COBRANCA_INVALIDA', naoAprovada.texto);
  await aprovar(c, mp, aberta);
  assert.equal((await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: 99999 }])).erro.code, 'COBRANCA_INVALIDA');
  assert.equal((await vendaCom(c, [{ forma: 'PIX', valor_centavos: 3000, cobranca_id: aberta.id }])).status, 422);
  const v = ok(await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: aberta.id }]), 201);
  assert.equal(ok(await c.get(`/api/vendas/${v.id}`)).cobrancas[0].venda_id, v.id);
  assert.equal((await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: aberta.id }])).erro.code, 'COBRANCA_INVALIDA', 'não vale duas vezes');
  const outra = ok(await cobrar(c, mp, { forma: 'DEBITO', valor_centavos: 2000 }, 'ORD3'), 201);
  await aprovar(c, mp, outra, 'ORD3');
  assert.equal((await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: outra.id }])).erro.code, 'COBRANCA_INVALIDA', 'valor diferente');
}));

test('cancelar a cobrança: antes de chegar ao cartão e com o cliente já na tela da maquininha', async () => await com(async (sis, c, mp) => {
  const a = ok(await cobrar(c, mp), 201);
  mp.responder(200, { id: 'ORD1', status: 'canceled' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${a.id}/cancelar`)).status, 'CANCELADA');
  assert.equal(mp.pedidos.at(-1).h['x-allow-cancelable-status'], 'at_terminal');
  const b = ok(await cobrar(c, mp, undefined, 'ORD2'), 201);
  mp.responder(202, {});
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${b.id}/cancelar`)).status, 'CANCELANDO');
  mp.responder(200, { id: 'ORD2', status: 'at_terminal' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${b.id}/atualizar`)).status, 'CANCELANDO', 'ainda cancelando');
  mp.responder(200, { id: 'ORD2', status: 'canceled' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${b.id}/atualizar`)).status, 'CANCELADA');
}));

test('estorno: só de cobrança aprovada e, se pagou uma venda, só depois de cancelar a venda', async () => await com(async (sis, c, mp) => {
  const a = ok(await cobrar(c, mp, { forma: 'DEBITO', valor_centavos: 3000 }), 201);
  await aprovar(c, mp, a);
  const v = ok(await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: a.id }]), 201);
  const preso = await c.post(`/api/maquininha/cobrancas/${a.id}/estornar`, { motivo: 'cliente desistiu' });
  assert.equal(preso.erro.code, 'EM_USO', preso.texto);
  const cancelada = ok(await c.idem(`/api/vendas/${v.id}/cancelar`, { motivo: 'cliente desistiu' }));
  assert.equal(cancelada.maquininha.length, 1);
  assert.deepEqual(cancelada.estornar_fora, [], 'o cartão da maquininha não vira estorno manual');
  mp.responder(200, { id: 'ORD1', status: 'refunded' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${a.id}/estornar`, { motivo: 'cliente desistiu' })).status, 'ESTORNADA');
  assert.equal(mp.pedidos.at(-1).url, '/v1/orders/ORD1/refund');
  assert.equal((await c.post(`/api/maquininha/cobrancas/${a.id}/estornar`, { motivo: 'cliente desistiu' })).erro.code, 'STATUS');
}));

test('sem resposta do Mercado Pago: a cobrança fica registrada e reenvia com a mesma chave', async () => await com(async (sis, c, mp) => {
  mp.responder(503, { message: 'indisponível' });
  const a = ok(await c.post('/api/maquininha/cobrancas', { forma: 'DEBITO', valor_centavos: 1500 }), 201);
  assert.equal(a.status, 'CRIADA');
  assert.match(a.mensagem, /Sem resposta/);
  assert.equal((await c.post(`/api/maquininha/cobrancas/${a.id}/cancelar`)).erro.code, 'SEM_ORDEM');
  mp.responder(201, { id: 'ORD9', status: 'created' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${a.id}/atualizar`)).status, 'CRIADA');
  assert.equal(mp.pedidos[1].h['x-idempotency-key'], mp.pedidos[0].h['x-idempotency-key'], 'o Mercado Pago não duplica');
}));

test('cobrança paga depois de a tela fechar: antes de cobrar de novo o sistema pergunta ao Mercado Pago e registra a aprovação', async () => await com(async (sis, c, mp) => {
  const velha = ok(await cobrar(c, mp), 201);
  sis.relogio.t += 21 * 60_000; // passou do tempo de espera, mas o cliente pagou
  mp.responder(200, { id: 'ORD1', status: 'processed' });
  mp.responder(201, { id: 'ORD2', status: 'created' });
  ok(await c.post('/api/maquininha/cobrancas', { forma: 'DEBITO', valor_centavos: 1000 }), 201);
  const lista = ok(await c.get('/api/maquininha/cobrancas')).itens;
  assert.equal(lista.find((x) => x.id === velha.id).status, 'APROVADA', 'a aprovação tardia não se perde');
  assert.equal(lista.find((x) => x.id !== velha.id).status, 'CRIADA');
}));

test('cobrança já expirada que o Mercado Pago diz ter sido paga volta a aprovada ao atualizar', async () => await com(async (sis, c, mp) => {
  const a = ok(await cobrar(c, mp), 201);
  await sis.db.run("UPDATE cobrancas_maquininha SET status = 'EXPIRADA' WHERE id = ?", a.id);
  mp.responder(200, { id: 'ORD1', status: 'processed' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${a.id}/atualizar`)).status, 'APROVADA');
}));

test('resposta do Mercado Pago de outra ordem não aprova a cobrança', async () => await com(async (sis, c, mp) => {
  const a = ok(await cobrar(c, mp), 201);
  mp.responder(200, { id: 'ORDEM-DE-OUTRO', status: 'processed' });
  const r = ok(await c.post(`/api/maquininha/cobrancas/${a.id}/atualizar`));
  assert.equal(r.status, 'CRIADA');
  assert.match(r.mensagem, /não confere/);
  mp.responder(200, { id: 'ORD1', status: 'processed', transactions: { payments: [{ amount: '999.00' }] } });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${a.id}/atualizar`)).status, 'CRIADA', 'valor diferente também não aprova');
}));

test('estorno sem resposta fica reservado: a venda não usa a cobrança e repetir o estorno não duplica', async () => await com(async (sis, c, mp) => {
  const a = ok(await cobrar(c, mp, { forma: 'DEBITO', valor_centavos: 3000 }), 201);
  await aprovar(c, mp, a);
  mp.responder(503, { message: 'indisponível' });
  const incerto = await c.post(`/api/maquininha/cobrancas/${a.id}/estornar`, { motivo: 'cliente desistiu' });
  assert.equal(incerto.erro.code, 'ESTORNO_INCERTO', incerto.texto);
  const venda = await vendaCom(c, [{ forma: 'DEBITO', valor_centavos: 3000, cobranca_id: a.id }]);
  assert.equal(venda.erro.code, 'COBRANCA_INVALIDA', 'enquanto o estorno corre a cobrança não paga venda');
  mp.responder(200, { id: 'ORD1', status: 'refunded' });
  assert.equal(ok(await c.post(`/api/maquininha/cobrancas/${a.id}/estornar`, { motivo: 'cliente desistiu' })).status, 'ESTORNADA');
  assert.equal(mp.pedidos.at(-1).h['x-idempotency-key'], mp.pedidos.at(-2).h['x-idempotency-key'], 'mesma chave: o Mercado Pago não estorna duas vezes');
  // recusa definitiva volta para aprovada
  const b = ok(await cobrar(c, mp, { forma: 'DEBITO', valor_centavos: 2000 }, 'ORD7'), 201);
  await aprovar(c, mp, b, 'ORD7');
  mp.responder(422, { message: 'não pode estornar' });
  assert.equal((await c.post(`/api/maquininha/cobrancas/${b.id}/estornar`, { motivo: 'cliente desistiu' })).erro.code, 'ESTORNO_RECUSADO');
  assert.equal(ok(await c.get('/api/maquininha/cobrancas')).itens.find((x) => x.id === b.id).status, 'APROVADA');
}));

test('cartões aprovados e ainda sem venda aparecem para reaproveitar no pagamento', async () => await com(async (sis, c, mp) => {
  const a = ok(await cobrar(c, mp, { forma: 'DEBITO', valor_centavos: 3000 }), 201);
  await aprovar(c, mp, a);
  assert.deepEqual(ok(await c.get('/api/maquininha/cobrancas?soltas=1')).itens.map((x) => x.id), [a.id]);
}));
