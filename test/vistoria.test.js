// Regressões encontradas na vistoria geral: cada teste reproduz um defeito corrigido.
import test from 'node:test';
import assert from 'node:assert/strict';
import { criarSistema, entrarCompleto, novoProduto, criarEnderecos, codigoDoEmail, LOGIN, SENHA_FORTE } from './helpers.js';
import { vincularEmailDono } from '../src/email.js';

async function com(fn, opts) {
  const sis = await criarSistema(opts);
  try { const c = await entrarCompleto(sis); await fn(sis, c); } finally { await sis.parar(); }
}
const receber = (c, produto_id, endereco_id, qtd, extra = {}) => c.idem('/api/estoque/receber', { produto_id, endereco_id, qtd, ...extra });
const reauth = (c) => c.post('/api/reautenticar', { senha: SENHA_FORTE });
async function entrarDeNovo(sis) {
  const c = sis.cliente(); await c.get('/api/sessao');
  const r = await c.post('/api/login', { login: LOGIN, senha: SENHA_FORTE });
  assert.equal(r.status, 200, r.texto);
  return c;
}

test('estoque em endereço bloqueado não conta como disponível', async () => await com(async (sis, c) => {
  const p = await novoProduto(c);
  const [e1, e2] = await criarEnderecos(c, 'PICKING');
  await receber(c, p.id, e1.id, 5); await receber(c, p.id, e2.id, 3);
  assert.equal((await c.put(`/api/enderecos/${e1.id}`, { bloqueado: 1, motivo_bloqueio: 'prateleira quebrada' })).status, 200);
  const onde = (await c.get(`/api/estoque/onde/${p.id}`)).data;
  assert.equal(onde.total, 8, 'o físico continua aparecendo');
  assert.equal(onde.disponivel, 3, 'só o que dá para separar');
}));

test('ajuste não cria saldo em lote que não existe nem sem lote em produto que controla lote', async () => await com(async (sis, c) => {
  const comum = await novoProduto(c);
  const loteado = await novoProduto(c, { controla_lote: 1 });
  const [e1] = await criarEnderecos(c, 'PICKING');
  await reauth(c);
  const inexistente = await c.idem('/api/estoque/ajustar', { produto_id: comum.id, endereco_id: e1.id, lote_id: 999999, qtd_nova: 10, motivo: 'conferência' });
  assert.equal(inexistente.status, 422, inexistente.texto);
  const semLote = await c.idem('/api/estoque/ajustar', { produto_id: loteado.id, endereco_id: e1.id, qtd_nova: 10, motivo: 'conferência' });
  assert.equal(semLote.status, 422, semLote.texto);
  assert.equal((await c.get(`/api/estoque/onde/${loteado.id}`)).data.total, 0);
}));

test('avaria aceita o motivo no tamanho máximo do campo sem estourar depois do prefixo', async () => await com(async (sis, c) => {
  const p = await novoProduto(c);
  const [e1] = await criarEnderecos(c, 'PICKING');
  await receber(c, p.id, e1.id, 2);
  const r = await c.idem('/api/estoque/avaria', { produto_id: p.id, endereco_id: e1.id, qtd: 1, motivo: 'x'.repeat(192) });
  assert.equal(r.status, 201, r.texto);
  const longo = await c.idem('/api/estoque/avaria', { produto_id: p.id, endereco_id: e1.id, qtd: 1, motivo: 'x'.repeat(193) });
  assert.equal(longo.status, 422);
  assert.match(longo.erro.campos.motivo, /192/);
}));

test('a prévia da importação aponta a linha com erro e a confirmação grava as boas', async () => await com(async (sis, c) => {
  const csv = ['sku;nome;codigo_barras;estoque_min;estoque_max', 'IMP-1;Peça boa;;0;0', 'IMP-2;Código errado;7891234567890;0;0', 'IMP-3;Máximo menor;;10;2', 'IMP-4;Código repetido A;ABC-111;0;0', 'IMP-5;Código repetido B;ABC-111;0;0'].join('\n');
  const previa = (await c.req('POST', '/api/produtos/importar', csv, { texto: true })).data;
  assert.deepEqual(previa.linhas.filter((l) => !l.ok).map((l) => l.linha), [3, 4, 6], JSON.stringify(previa.linhas));
  const gravado = await c.req('POST', '/api/produtos/importar?confirmar=1', csv, { texto: true });
  assert.equal(gravado.status, 200, gravado.texto);
  assert.equal(gravado.data.validos, 2);
}));

test('endereços malformados respondem 4xx, nunca erro interno', async () => await com(async (sis, c) => {
  for (const caminho of ['/api/produtos/%', '/%', '/api/produtos?q=a%00', '/api/atividade?pessoa=3000000000']) {
    const r = await c.get(caminho);
    assert.ok(r.status < 500, `${caminho}: ${r.status}`);
  }
  const inv = await c.post('/api/inventarios', { tipo: 'ENDERECOS', enderecos: [3000000000] });
  assert.ok(inv.status >= 400 && inv.status < 500, inv.texto);
}));

test('senhas erradas em paralelo somam para o bloqueio', async () => {
  const sis = await criarSistema();
  try {
    const clientes = await Promise.all(Array.from({ length: 13 }, async () => { const c = sis.cliente(); await c.get('/api/sessao'); return c; }));
    await Promise.all(clientes.map((c) => c.post('/api/login', { login: LOGIN, senha: 'errada-errada' })));
    const linha = await sis.db.get('SELECT falhas, bloqueado_ate FROM login_tentativas');
    assert.equal(Number(linha.falhas), 13);
    assert.ok(Number(linha.bloqueado_ate) > sis.relogio.t, 'ficou bloqueado');
  } finally { await sis.parar(); }
});

test('trocar o e-mail da conta pede confirmação de quem está usando e avisa o endereço antigo', async () => await com(async (sis, c) => {
  sis.relogio.t += sis.cfg.reauthMs + 1000; // a confirmação feita na troca de senha já venceu
  const sem = await c.post('/api/conta/email', { email: 'antigo@gmail.com' });
  assert.equal(sem.erro?.code, 'REAUTENTICACAO', sem.texto);
  const vincular = async (email) => {
    assert.equal((await reauth(c)).status, 200);
    assert.equal((await c.post('/api/conta/email', { email })).status, 200);
    assert.equal((await c.post('/api/conta/email/confirmar', { codigo: codigoDoEmail(sis, email) })).status, 200);
  };
  await vincular('antigo@gmail.com');
  sis.relogio.t += 61_000;
  await vincular('novo@gmail.com');
  assert.ok(sis.email.caixa.some((m) => m.para === 'antigo@gmail.com' && /alterado/i.test(m.assunto)), 'aviso ao endereço antigo');
}));

test('o nome automático da contagem usa o dia da loja, não o de Londres', async () => await com(async (sis, c) => {
  const p = await novoProduto(c);
  const [e1] = await criarEnderecos(c, 'PICKING');
  await receber(c, p.id, e1.id, 1);
  sis.relogio.t = Date.parse('2030-03-11T01:30:00Z'); // 22h30 do dia 10 no Brasil
  const d = await entrarDeNovo(sis);
  const r = await d.post('/api/inventarios', { tipo: 'CICLICO' });
  assert.equal(r.status, 201, r.texto);
  assert.match(r.data.nome, /2030-03-10/);
}));

test('cota de códigos esgotada: o código de entrada ainda válido continua utilizável', async () => await com(async (sis) => {
  const meu = 'dono.sistema@gmail.com';
  sis.cfg.donoEmail = meu;
  await vincularEmailDono(sis.cfg, sis.db);
  const pedir = async () => { sis.relogio.t += 61_000; const c = sis.cliente(); await c.get('/api/sessao'); return { c, r: await c.post('/api/login/email', { email: meu }) }; };
  for (let i = 0; i < 5; i++) assert.equal((await pedir()).r.status, 200);
  const { c, r } = await pedir(); // sexta vez na mesma hora: não envia outro, mas deixa digitar o último
  assert.equal(r.status, 200, r.texto);
  assert.equal((await c.post('/api/login/codigo', { codigo: codigoDoEmail(sis, meu) })).data.estagio, 'COMPLETA');
}));

test('as vendas mostram o código e o código de barras de cada produto, na lista e no detalhe', async () => await com(async (sis, c) => {
  const p = await novoProduto(c, { preco_centavos: 1000, gerar_codigo: 1 });
  const [e1] = await criarEnderecos(c, 'PICKING');
  await receber(c, p.id, e1.id, 3);
  assert.equal((await c.idem('/api/caixa/abrir', { abertura_centavos: 0 })).status, 201);
  const venda = await c.idem('/api/vendas', { itens: [{ tipo: 'PRODUTO', id: p.id, qtd: 1 }], pagamentos: [{ forma: 'PIX', valor_centavos: 1000 }], valor_esperado_centavos: 1000 });
  assert.equal(venda.status, 201, venda.texto);
  const barras = p.codigos[0].codigo;
  const [naLista] = (await c.get('/api/vendas')).data.itens;
  assert.deepEqual(naLista.produtos.map((x) => [x.codigo, x.codigo_barras]), [[p.sku, barras]]);
  const [item] = (await c.get(`/api/vendas/${venda.data.id}`)).data.itens;
  assert.deepEqual([item.codigo, item.codigo_barras], [p.sku, barras]);
}));

test('cliente é achado pelo telefone digitado com traço ou parênteses', async () => await com(async (sis, c) => {
  assert.equal((await c.post('/api/clientes', { nome: 'Cliente Exemplo', telefone: '(96) 98888-1234' })).status, 201);
  for (const q of ['98888-1234', '(96) 98888-1234', '988881234']) assert.equal((await c.get(`/api/clientes?q=${encodeURIComponent(q)}`)).data.total, 1, q);
}));

test('código que não seria lido é recusado: dígito verificador errado ou longo demais para a etiqueta', async () => await com(async (sis, c) => {
  assert.equal((await c.get('/api/barcode.svg?sim=ean13&dados=4006381333931')).status, 200);
  assert.equal((await c.get('/api/barcode.svg?sim=ean13&dados=4006381333932')).status, 422);
  const longo = await novoProduto(c, { codigo_barras: 'ABCDEFGHIJ-ABCDEFGHIJ-ABCDEFGHIJ' });
  const pequena = await c.get(`/api/etiquetas/svg?tipo=produto&id=${longo.id}&formato=40x25`);
  assert.equal(pequena.status, 422, pequena.texto.slice(0, 200));
  assert.equal((await c.get(`/api/etiquetas/svg?tipo=produto&id=${longo.id}&formato=100x150`)).status, 200);
}));
