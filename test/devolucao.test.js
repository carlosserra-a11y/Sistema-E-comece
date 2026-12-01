// Devolução parcial de venda: estoque, dinheiro pela mesma forma do pagamento, relatórios e travas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { criarSistema, entrarCompleto, novoProduto, criarEnderecos, enderecoDe, SENHA_FORTE } from './helpers.js';
import { integridade } from '../src/modules/estoque.js';
import { integridadeVendas } from '../src/modules/relatorios.js';

async function com(fn) {
  const sis = await criarSistema();
  try { const c = await entrarCompleto(sis); await fn(sis, c); } finally { await sis.parar(); }
}
const ok = (r, status = 200) => { assert.equal(r.status, status, r.texto); return r.data; };

/** Produto com estoque, caixa aberto e uma venda de `qtd` unidades (já entregue, a menos que se peça o contrário). */
async function cenario(c, { qtd = 3, preco = 1000, desconto = 0, pagamentos, entregue = true } = {}) {
  const p = await novoProduto(c, { preco_centavos: preco, custo_centavos: 400 });
  const [e1] = await criarEnderecos(c, 'PICKING');
  ok(await c.idem('/api/estoque/receber', { produto_id: p.id, endereco_id: e1.id, qtd: 10 }), 201);
  ok(await c.idem('/api/caixa/abrir', { abertura_centavos: 500 }), 201);
  const total = preco * qtd - desconto;
  const venda = ok(await c.idem('/api/vendas', { itens: [{ tipo: 'PRODUTO', id: p.id, qtd }], desconto_centavos: desconto, valor_esperado_centavos: total, pagamentos: pagamentos ?? [{ forma: 'DINHEIRO', valor_centavos: total }] }), 201);
  if (entregue) ok(await c.post(`/api/expedicao/${venda.id}/levou-na-hora`));
  const detalhe = ok(await c.get(`/api/vendas/${venda.id}`));
  return { p, e1, venda, item: detalhe.itens[0], total };
}
const devolver = async (c, vendaId, itens, esperado) => c.idem(`/api/vendas/${vendaId}/devolver`, { motivo: 'cliente desistiu de uma peça', itens, valor_esperado_centavos: esperado });
const saldo = async (c, id) => ok(await c.get(`/api/estoque/onde/${id}`)).total;
const caixa = async (c) => ok(await c.get('/api/caixa')).caixa;

test('devolve parte da venda: a peça volta ao endereço de origem e o dinheiro sai da gaveta', async () => await com(async (sis, c) => {
  const { p, venda, item } = await cenario(c);
  const antes = (await caixa(c)).resumo.esperado_centavos;
  const previa = ok(await c.post(`/api/vendas/${venda.id}/devolver/previa`, { itens: [{ venda_item_id: item.id, qtd: 1 }] }));
  assert.equal(previa.valor_centavos, 1000);
  assert.deepEqual(previa.pagamentos, [{ forma: 'DINHEIRO', valor_centavos: 1000 }]);
  const r = ok(await devolver(c, venda.id, [{ venda_item_id: item.id, qtd: 1, destino: 'ESTOQUE' }], 1000), 201);
  assert.equal(r.valor_centavos, 1000);
  assert.equal(r.devolver_dinheiro_centavos, 1000);
  assert.equal(await saldo(c, p.id), 8, '10 recebidos - 3 vendidos + 1 devolvido');
  assert.equal((await caixa(c)).resumo.esperado_centavos, antes - 1000);
  const d = ok(await c.get(`/api/vendas/${venda.id}`));
  assert.equal(d.status, 'CONCLUIDA');
  assert.equal(d.itens[0].qtd_devolvida, 1);
  assert.equal(d.devolvido_centavos, 1000);
  assert.equal(d.devolucoes.length, 1);
  assert.equal(d.devolucoes[0].itens[0].qtd, 1);
  assert.equal(ok(await c.get('/api/vendas')).itens[0].devolvido_centavos, 1000);
  assert.equal((await integridade(sis.db)).ok, true);
  assert.deepEqual((await integridadeVendas(sis.db)).problemas, []);
}));

test('com desconto, as devoluções somam exatamente o que foi pago e não passam da quantidade', async () => await com(async (sis, c) => {
  const { p, venda, item, total } = await cenario(c, { qtd: 3, preco: 1000, desconto: 100 });
  const um = (n) => [{ venda_item_id: item.id, qtd: n }];
  const a = ok(await devolver(c, venda.id, um(1), 967), 201);
  const b = ok(await devolver(c, venda.id, um(1), 966), 201);
  const demais = await devolver(c, venda.id, um(2), 1934);
  assert.equal(demais.status, 422, demais.texto);
  const cc = ok(await devolver(c, venda.id, um(1), 967), 201);
  assert.equal(a.valor_centavos + b.valor_centavos + cc.valor_centavos, total);
  assert.equal(await saldo(c, p.id), 10);
  const nada = await devolver(c, venda.id, um(1), 0);
  assert.equal(nada.status, 422);
  assert.deepEqual((await integridadeVendas(sis.db)).problemas, []);
}));

test('pagamento misto: devolve primeiro o dinheiro e manda estornar o resto na forma usada', async () => await com(async (sis, c) => {
  const { venda, item } = await cenario(c, { qtd: 3, pagamentos: [{ forma: 'DINHEIRO', valor_centavos: 1200 }, { forma: 'PIX', valor_centavos: 1800 }] });
  const r = ok(await devolver(c, venda.id, [{ venda_item_id: item.id, qtd: 2 }], 2000), 201);
  assert.equal(r.devolver_dinheiro_centavos, 1200);
  assert.deepEqual(r.estornar_fora, [{ forma: 'PIX', valor_centavos: 800 }]);
  const resto = ok(await devolver(c, venda.id, [{ venda_item_id: item.id, qtd: 1 }], 1000), 201);
  assert.equal(resto.devolver_dinheiro_centavos, 0);
  assert.deepEqual(resto.estornar_fora, [{ forma: 'PIX', valor_centavos: 1000 }]);
}));

test('peça com defeito vai para o endereço de avaria e não volta a ser vendável', async () => await com(async (sis, c) => {
  const { p, venda, item } = await cenario(c);
  const avaria = await enderecoDe(c, 'AVARIA');
  ok(await devolver(c, venda.id, [{ venda_item_id: item.id, qtd: 1, destino: 'AVARIA' }], 1000), 201);
  const onde = ok(await c.get(`/api/estoque/onde/${p.id}`));
  assert.equal(onde.total, 8);
  assert.equal(onde.disponivel, 7);
  assert.equal(onde.locais.find((l) => l.endereco_id === avaria.id).qtd, 1);
  assert.deepEqual((await integridadeVendas(sis.db)).problemas, []);
}));

test('só devolve o que o cliente já levou, pede confirmação e depois não deixa cancelar a venda', async () => await com(async (sis, c) => {
  const { venda, item } = await cenario(c, { entregue: false });
  const itens = [{ venda_item_id: item.id, qtd: 1 }];
  const cedo = await devolver(c, venda.id, itens, 1000);
  assert.equal(cedo.erro.code, 'NAO_ENTREGUE', cedo.texto);
  ok(await c.post(`/api/expedicao/${venda.id}/levou-na-hora`));
  sis.relogio.t += sis.cfg.reauthMs + 1000;
  const semConfirmar = await devolver(c, venda.id, itens, 1000);
  assert.equal(semConfirmar.erro.code, 'REAUTENTICACAO', semConfirmar.texto);
  ok(await c.post('/api/reautenticar', { senha: SENHA_FORTE }));
  const errado = await devolver(c, venda.id, itens, 999);
  assert.equal(errado.erro.code, 'VALOR_MUDOU', errado.texto);
  ok(await devolver(c, venda.id, itens, 1000), 201);
  const cancelar = await c.idem(`/api/vendas/${venda.id}/cancelar`, { motivo: 'tentativa depois' });
  assert.equal(cancelar.erro.code, 'TEM_DEVOLUCAO', cancelar.texto);
}));

test('relatório mostra o devolvido e o líquido do período', async () => await com(async (sis, c) => {
  const { venda, item } = await cenario(c);
  ok(await devolver(c, venda.id, [{ venda_item_id: item.id, qtd: 1 }], 1000), 201);
  const r = ok(await c.get('/api/relatorios/vendas'));
  assert.equal(r.valor_centavos, 3000);
  assert.deepEqual(r.devolucoes, { qtd: 1, valor_centavos: 1000 });
  assert.equal(r.valor_liquido_centavos, 2000);
  assert.equal(r.margem_centavos, 2000 - 800);
  assert.equal(ok(await c.get('/api/painel')).vendas_hoje.valor_centavos, 2000);
}));
