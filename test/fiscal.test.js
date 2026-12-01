// Nota fiscal pela Focus NFe, contra um emissor falso local (nenhuma chamada sai da máquina).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { criarSistema, entrarCompleto, novoProduto, criarEnderecos } from './helpers.js';

async function emissorFalso() {
  const pedidos = []; const respostas = []; // fila de [status, corpo]
  const server = http.createServer(async (req, res) => {
    let corpo = ''; for await (const p of req) corpo += p;
    pedidos.push({ metodo: req.method, url: req.url, auth: req.headers.authorization, corpo: corpo ? JSON.parse(corpo) : null });
    const [status, saida] = respostas.shift() ?? [500, { mensagem: 'sem resposta programada' }];
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(saida));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, pedidos, responder: (s, c) => respostas.push([s, c]), parar: () => new Promise((r) => server.close(r)) };
}
const AUTORIZADA = { status: 'autorizado', status_sefaz: '100', mensagem_sefaz: 'Autorizado o uso', chave_nfe: 'NFe16' + '0'.repeat(42), numero: '7', serie: '1', caminho_danfe: '/notas_fiscais_consumidor/exemplo.html', caminho_xml_nota_fiscal: '/arquivos/exemplo.xml' };
const ok = (r, status = 200) => { assert.equal(r.status, status, r.texto); return r.data; };

async function com(fn) {
  const emissor = await emissorFalso();
  const sis = await criarSistema({ env: { FOCUS_API_BASE: emissor.base } });
  try { const c = await entrarCompleto(sis); await fn(sis, c, emissor); } finally { await sis.parar(); await emissor.parar(); }
}
const empresa = (c) => c.put('/api/empresa', { razao_social: 'Loja Exemplo LTDA', nome_fantasia: 'Loja Exemplo', cnpj: '11.222.333/0001-81', inscricao_estadual: '123456', endereco: 'Rua A, 1', cidade: 'Macapá', uf: 'AP', cep: '68900-000', simples_nacional: true, contribuinte_icms: 'CONTRIBUINTE', aplicacao: 'REVENDA' });
const configurar = (c, extra = {}) => c.put('/api/fiscal/config', { ambiente: 'HOMOLOGACAO', token_homologacao: 'token-de-teste-123', cfop_padrao: '5102', csosn_padrao: '102', origem_padrao: 0, certificado_ok: 1, credenciado_ok: 1, csc_ok: 1, ...extra });

async function venda(c, { produto = { ncm: '84143011' }, cliente, desconto = 0, qtd = 3 } = {}) {
  const p = await novoProduto(c, { preco_centavos: 1000, ...produto });
  const [e1] = await criarEnderecos(c, 'PICKING');
  ok(await c.idem('/api/estoque/receber', { produto_id: p.id, endereco_id: e1.id, qtd: 10 }), 201);
  ok(await c.idem('/api/caixa/abrir', { abertura_centavos: 500 }), 201);
  const total = 1000 * qtd - desconto;
  const v = ok(await c.idem('/api/vendas', { itens: [{ tipo: 'PRODUTO', id: p.id, qtd }], desconto_centavos: desconto, cliente_id: cliente, valor_esperado_centavos: total, pagamentos: [{ forma: 'PIX', valor_centavos: total }] }), 201);
  return { p, v, total };
}

test('dados fiscais ficam no produto e a chave do emissor nunca volta para a tela', async () => await com(async (sis, c) => {
  ok(await empresa(c)); ok(await configurar(c));
  const p = await novoProduto(c, { ncm: '84143011', cfop: '5405', csosn: '500', origem: 0, cest: '2106300' });
  assert.deepEqual([p.cfop, p.csosn, p.origem, p.cest], ['5405', '500', 0, '2106300']);
  assert.equal((await c.post('/api/produtos', { sku: 'X-1', nome: 'Ruim', cfop: '51' })).status, 422);
  const cfg = ok(await c.get('/api/fiscal/config'));
  assert.equal(cfg.tem_token_homologacao, true);
  assert.equal(JSON.stringify(cfg).includes('token-de-teste-123'), false);
  const gravado = await sis.db.get('SELECT token_homologacao_enc AS t FROM config_fiscal WHERE id = 1');
  assert.equal(gravado.t.includes('token-de-teste-123'), false);
}));

test('NFC-e: envia os itens com o desconto repartido e guarda a nota autorizada', async () => await com(async (sis, c, emissor) => {
  ok(await empresa(c)); ok(await configurar(c));
  const { v, total, p } = await venda(c, { desconto: 100 });
  emissor.responder(201, AUTORIZADA);
  const nota = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201);
  assert.equal(nota.status, 'AUTORIZADA');
  assert.equal(nota.numero, '7');
  assert.equal(nota.danfe_url, `${emissor.base}/notas_fiscais_consumidor/exemplo.html`);
  const [envio] = emissor.pedidos;
  assert.equal(envio.metodo, 'POST');
  assert.match(envio.url, /^\/v2\/nfce\?ref=/);
  assert.equal(envio.auth, `Basic ${Buffer.from('token-de-teste-123:').toString('base64')}`);
  const b = envio.corpo;
  assert.equal(b.cnpj_emitente, '11222333000181');
  assert.match(b.data_emissao, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-03:00$/);
  assert.deepEqual([b.items[0].codigo_ncm, b.items[0].cfop, b.items[0].icms_situacao_tributaria, b.items[0].icms_origem, b.items[0].codigo_produto], ['84143011', '5102', '102', '0', p.sku]);
  assert.deepEqual([b.items[0].valor_bruto, b.items[0].valor_desconto], [30, 1]);
  assert.deepEqual(b.formas_pagamento, [{ forma_pagamento: '17', valor_pagamento: total / 100 }]);
  assert.equal(ok(await c.get(`/api/vendas/${v.id}`)).notas[0].status, 'AUTORIZADA');
  const outra = await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' });
  assert.equal(outra.erro.code, 'NOTA_ATIVA', outra.texto);
  const cancelarVenda = await c.idem(`/api/vendas/${v.id}/cancelar`, { motivo: 'cliente desistiu' });
  assert.equal(cancelarVenda.erro.code, 'NOTA_ATIVA', cancelarVenda.texto);
  emissor.responder(200, { status: 'cancelado', status_sefaz: '135', mensagem_sefaz: 'Evento registrado' });
  const cancelada = ok(await c.post(`/api/notas/${nota.id}/cancelar`, { justificativa: 'Cliente desistiu da compra no balcão' }));
  assert.equal(cancelada.status, 'CANCELADA');
  assert.equal(emissor.pedidos.at(-1).metodo, 'DELETE');
  ok(await c.idem(`/api/vendas/${v.id}/cancelar`, { motivo: 'cliente desistiu' }));
}));

test('rejeição guarda o motivo e deixa emitir de novo; sem resposta fica em processamento até consultar', async () => await com(async (sis, c, emissor) => {
  ok(await empresa(c)); ok(await configurar(c));
  const { v } = await venda(c);
  emissor.responder(422, { codigo: 'erro_validacao', mensagem: 'Código CSC não configurado' });
  const ruim = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201);
  assert.equal(ruim.status, 'REJEITADA');
  assert.match(ruim.mensagem, /CSC/);
  emissor.responder(503, { mensagem: 'indisponível' });
  const pendente = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201);
  assert.equal(pendente.status, 'PROCESSANDO');
  assert.equal((await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' })).erro.code, 'NOTA_ATIVA');
  emissor.responder(200, AUTORIZADA);
  assert.equal(ok(await c.post(`/api/notas/${pendente.id}/consultar`)).status, 'AUTORIZADA');
}));

test('antes de enviar, o sistema diz o que falta', async () => await com(async (sis, c, emissor) => {
  const { v } = await venda(c, { produto: {} });
  const semConfig = await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' });
  assert.equal(semConfig.erro.code, 'FISCAL_INCOMPLETO', semConfig.texto);
  ok(await empresa(c)); ok(await configurar(c));
  const semNcm = await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' });
  assert.equal(semNcm.erro.code, 'FISCAL_INCOMPLETO');
  assert.match(semNcm.erro.message, /NCM/);
  const semCliente = await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFE' });
  assert.equal(semCliente.status, 409);
  assert.equal(emissor.pedidos.length, 0, 'nada foi enviado');
  assert.deepEqual(ok(await c.get('/api/fiscal/pendencias')).produtos_sem_ncm.length, 1);
}));

test('NF-e leva o destinatário com endereço e fica em processamento', async () => await com(async (sis, c, emissor) => {
  ok(await empresa(c)); ok(await configurar(c));
  const cli = ok(await c.post('/api/clientes', { nome: 'Cliente Exemplo', documento: '529.982.247-25', end_logradouro: 'Rua B', end_numero: '10', end_bairro: 'Centro', end_municipio: 'Macapá', end_uf: 'AP', end_cep: '68900-000' }), 201);
  const { v } = await venda(c, { cliente: cli.id });
  emissor.responder(202, { status: 'processando_autorizacao' });
  const nota = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFE' }), 201);
  assert.equal(nota.status, 'PROCESSANDO');
  const b = emissor.pedidos[0].corpo;
  assert.match(emissor.pedidos[0].url, /^\/v2\/nfe\?ref=/);
  assert.deepEqual([b.cpf_destinatario, b.municipio_destinatario, b.uf_destinatario, b.regime_tributario_emitente, b.tipo_documento, b.finalidade_emissao], ['52998224725', 'Macapá', 'AP', 1, 1, 1]);
}));

test('nota "perdida" não libera nova emissão logo: espera o emissor e só depois permite emitir de novo', async () => await com(async (sis, c, emissor) => {
  ok(await empresa(c)); ok(await configurar(c));
  const { v } = await venda(c);
  emissor.responder(503, { mensagem: 'indisponível' });
  const pendente = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201);
  emissor.responder(404, { codigo: 'nfce_nao_encontrada' });
  const cedo = await c.post(`/api/notas/${pendente.id}/consultar`);
  assert.equal(cedo.erro.code, 'AINDA_NAO', cedo.texto);
  assert.equal((await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' })).erro.code, 'NOTA_ATIVA', 'continua valendo como em processamento');
  sis.relogio.t += 11 * 60_000;
  emissor.responder(404, { codigo: 'nfce_nao_encontrada' });
  assert.equal(ok(await c.post(`/api/notas/${pendente.id}/consultar`)).status, 'ERRO');
  emissor.responder(201, AUTORIZADA);
  assert.equal(ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201).status, 'AUTORIZADA');
}));

test('mensagem do emissor não guarda CPF/CNPJ e a resposta perdida do cancelamento é reconciliada', async () => await com(async (sis, c, emissor) => {
  ok(await empresa(c)); ok(await configurar(c));
  const { v } = await venda(c);
  emissor.responder(422, { mensagem: 'CPF 52998224725 do destinatário inválido; CNPJ 11222333000181' });
  const ruim = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201);
  assert.equal(/\d{11}/.test(ruim.mensagem), false, ruim.mensagem);
  emissor.responder(201, AUTORIZADA);
  const nota = ok(await c.post(`/api/vendas/${v.id}/nota`, { modelo: 'NFCE' }), 201);
  // o emissor já cancelou numa tentativa anterior cuja resposta se perdeu: o DELETE agora é recusado, mas a consulta diz "cancelado"
  emissor.responder(422, { mensagem_sefaz: 'Evento já registrado' });
  emissor.responder(200, { status: 'cancelado', mensagem_sefaz: 'Cancelamento homologado' });
  assert.equal(ok(await c.post(`/api/notas/${nota.id}/cancelar`, { justificativa: 'Cliente desistiu da compra' })).status, 'CANCELADA');
}));
