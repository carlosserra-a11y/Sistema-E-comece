// Devolução parcial: volta item a item de uma venda concluída. O dinheiro sai pela mesma forma do pagamento
// (dinheiro: da gaveta; Pix e cartão: o sistema registra e a pessoa estorna no banco ou na maquininha) e a peça volta ao estoque ou vai para avaria.
import { tx } from '../db.js';
import { conflito, invalido, naoEncontrado } from '../util.js';
import { E, I, ID, T, validar } from '../validate.js';
import { auditar } from '../security/audit.js';
import { mover } from './estoque.js';
import { caixaAberto, exigirCaixaAberto, resumoCaixa, travarCaixa } from './vendas-base.js';

const ORDEM_DEVOLUCAO = ['DINHEIRO', 'PIX', 'DEBITO', 'CREDITO'];
const grupoDe = (vendaId) => `venda-${vendaId}`;
const emReais = (c) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
const n = (x) => Number(x ?? 0);

/** Quanto já voltou de cada item da venda. */
export async function devolvidoPorItem(db, vendaId) {
  const linhas = await db.all('SELECT i.venda_item_id AS id, SUM(i.qtd) AS qtd FROM devolucao_itens i JOIN devolucoes d ON d.id = i.devolucao_id WHERE d.venda_id = ? GROUP BY i.venda_item_id', vendaId);
  return new Map(linhas.map((l) => [l.id, n(l.qtd)]));
}

/** Devoluções de uma venda, para o detalhe e o comprovante. */
export async function devolucoesDaVenda(db, vendaId) {
  const lista = await db.all('SELECT d.id, d.ts, d.motivo, d.valor_centavos, u.nome AS por FROM devolucoes d JOIN users u ON u.id = d.user_id WHERE d.venda_id = ? ORDER BY d.id', vendaId);
  for (const d of lista) {
    d.itens = await db.all('SELECT vi.descricao, vi.codigo, i.qtd, i.destino FROM devolucao_itens i JOIN venda_itens vi ON vi.id = i.venda_item_id WHERE i.devolucao_id = ? ORDER BY i.id', d.id);
    d.pagamentos = await db.all('SELECT forma, valor_centavos FROM devolucao_pagamentos WHERE devolucao_id = ? ORDER BY id', d.id);
  }
  return lista;
}

/** Só se devolve o que o cliente já levou: produto na fila de expedição ainda está na loja (cancele a venda). */
export async function foiEntregue(db, vendaId) {
  if (await db.get("SELECT 1 AS ok FROM etapas WHERE venda_id = ? AND etapa = 'EXPEDICAO'", vendaId)) return true;
  return !await db.get("SELECT 1 AS ok FROM venda_itens WHERE venda_id = ? AND tipo = 'PRODUTO'", vendaId);
}

function lerItens(bruto) {
  if (!Array.isArray(bruto) || !bruto.length || bruto.length > 200) throw invalido({ itens: 'Escolha o que vai ser devolvido.' });
  const itens = bruto.map((x) => validar(x, { venda_item_id: ID({ obrig: true }), qtd: I({ obrig: true, min: 1, max: 100_000 }), destino: E(['ESTOQUE', 'AVARIA'], { padrao: 'ESTOQUE' }) }));
  if (new Set(itens.map((i) => i.venda_item_id)).size !== itens.length) throw invalido({ itens: 'O mesmo item apareceu duas vezes.' });
  return itens;
}

/** Confere o pedido e calcula valor e formas de devolução. Não grava nada. */
async function calcular(db, v, pedidos) {
  if (v.status !== 'CONCLUIDA') throw conflito('STATUS', 'Só dá para devolver itens de uma venda concluída.');
  if (!await foiEntregue(db, v.id)) throw conflito('NAO_ENTREGUE', 'Esta venda ainda está na loja (fila de expedição). Cancele a venda, ou marque a entrega antes de devolver.');
  const vendaItens = new Map((await db.all('SELECT * FROM venda_itens WHERE venda_id = ?', v.id)).map((i) => [i.id, i]));
  const ja = await devolvidoPorItem(db, v.id);
  let brutoAntes = 0;
  for (const [id, qtd] of ja) brutoAntes += qtd * n(vendaItens.get(id).preco_unit_centavos);
  let brutoAgora = brutoAntes;
  const itens = pedidos.map((p) => {
    const item = vendaItens.get(p.venda_item_id);
    if (!item) throw invalido({ itens: 'Item que não é desta venda.' }, 'Item que não é desta venda.');
    const resta = item.qtd - (ja.get(item.id) ?? 0);
    if (p.qtd > resta) { const msg = resta ? `"${item.descricao}": só dá para devolver ${resta}.` : `"${item.descricao}" já foi todo devolvido.`; throw invalido({ itens: msg }, msg); }
    brutoAgora += p.qtd * n(item.preco_unit_centavos);
    return { ...p, item, destino: item.tipo === 'SERVICO' ? 'SERVICO' : p.destino };
  });
  // o desconto da venda é repartido; calculando sobre o acumulado, as devoluções somam exatamente o que foi pago
  const pago = (bruto) => Math.round((bruto * n(v.valor_centavos)) / n(v.subtotal_centavos));
  const valor = pago(brutoAgora) - pago(brutoAntes);
  const pagos = new Map();
  for (const p of await db.all('SELECT forma, SUM(valor_centavos) AS v FROM venda_pagamentos WHERE venda_id = ? GROUP BY forma', v.id)) pagos.set(p.forma, n(p.v));
  for (const p of await db.all('SELECT p.forma, SUM(p.valor_centavos) AS v FROM devolucao_pagamentos p JOIN devolucoes d ON d.id = p.devolucao_id WHERE d.venda_id = ? GROUP BY p.forma', v.id)) pagos.set(p.forma, pagos.get(p.forma) - n(p.v));
  let falta = valor; const pagamentos = [];
  for (const forma of ORDEM_DEVOLUCAO) {
    const parte = Math.min(falta, pagos.get(forma) ?? 0);
    if (parte > 0) { pagamentos.push({ forma, valor_centavos: parte }); falta -= parte; }
  }
  return { itens, valor, pagamentos };
}

/** Escolhe a gaveta do dinheiro: a do caixa da venda se ainda aberto; senão, a de quem está devolvendo. */
async function gavetaPara(db, ctx, v, dinheiro) {
  const original = await travarCaixa(db, v.caixa_id);
  const caixa = original.status === 'ABERTO' ? original : await exigirCaixaAberto(db, ctx.user.id);
  const { esperado_centavos: tem } = await resumoCaixa(db, caixa);
  if (tem < dinheiro) throw conflito('CAIXA_SEM_DINHEIRO', `Não há ${emReais(dinheiro)} na gaveta para devolver: faça um suprimento no caixa nº ${caixa.id}.`);
  const dono = await db.get('SELECT nome FROM users WHERE id = ?', caixa.aberto_por);
  return { caixa_id: caixa.id, de: dono?.nome ?? null, minha: caixa.aberto_por === ctx.user.id };
}

/** De onde a venda tirou cada produto, descontado o que já voltou (por lote e por endereço). */
async function origensPendentes(db, vendaId, produtoId) {
  const movs = await db.all('SELECT endereco_id, lote_id, tipo, delta FROM movimentacoes_estoque WHERE grupo = ? AND produto_id = ? ORDER BY id', grupoDe(vendaId), produtoId);
  const saidas = new Map(); const restaNoLote = new Map(); const voltou = new Map();
  for (const m of movs) {
    const chave = `${m.endereco_id}|${m.lote_id}`;
    restaNoLote.set(m.lote_id, (restaNoLote.get(m.lote_id) ?? 0) - n(m.delta));
    if (m.tipo === 'SAIDA') saidas.set(chave, { endereco_id: m.endereco_id, lote_id: m.lote_id, qtd: (saidas.get(chave)?.qtd ?? 0) - n(m.delta) });
    else voltou.set(chave, (voltou.get(chave) ?? 0) + n(m.delta));
  }
  const origens = [];
  for (const [chave, s] of saidas) {
    const qtd = Math.max(0, Math.min(s.qtd - (voltou.get(chave) ?? 0), restaNoLote.get(s.lote_id) ?? 0));
    if (!qtd) continue;
    restaNoLote.set(s.lote_id, restaNoLote.get(s.lote_id) - qtd);
    origens.push({ ...s, qtd });
  }
  return origens;
}

async function voltarEstoque(db, ctx, vendaId, motivo, linhas) {
  const produtos = [...new Set(linhas.filter((l) => l.destino !== 'SERVICO').map((l) => l.item.produto_id))].sort((a, b) => a - b);
  for (const id of produtos) await db.travar(`venda|produto|${id}`);
  const volta = [];
  for (const l of linhas) {
    if (l.destino === 'SERVICO') continue;
    let avaria = null;
    if (l.destino === 'AVARIA') {
      avaria = await db.get("SELECT e.id FROM enderecos e JOIN zonas z ON z.id = e.zona_id WHERE z.tipo = 'AVARIA' AND e.ativo = 1 AND e.bloqueado = 0 ORDER BY e.id LIMIT 1");
      if (!avaria) throw conflito('SEM_AVARIA', 'Não há endereço de avaria liberado. Crie um em Endereços ou devolva ao estoque.');
    }
    let falta = l.qtd;
    for (const o of await origensPendentes(db, vendaId, l.item.produto_id)) {
      if (!falta) break;
      const qtd = Math.min(falta, o.qtd);
      const destino = avaria?.id ?? o.endereco_id;
      await mover(db, ctx, { tipo: 'DEVOLUCAO', produto_id: l.item.produto_id, endereco_id: destino, lote_id: o.lote_id, delta: qtd, grupo: grupoDe(vendaId), documento: `Venda ${vendaId}`, motivo: `${avaria ? 'AVARIA: devolução' : 'Devolução'}: ${motivo}`.slice(0, 200) });
      // produto ou endereço inativado depois da venda volta a ficar ativo: não pode existir estoque em coisa inativa
      await db.run('UPDATE produtos SET ativo = 1, versao = versao + 1, atualizado_em = ? WHERE id = ? AND ativo = 0', ctx.agora(), l.item.produto_id);
      await db.run('UPDATE enderecos SET ativo = 1 WHERE id = ? AND ativo = 0', destino);
      const e = await db.get('SELECT codigo FROM enderecos WHERE id = ?', destino);
      volta.push({ sku: l.item.codigo, endereco: e.codigo, qtd });
      falta -= qtd;
    }
    if (falta) throw conflito('SEM_ORIGEM', `Não achei de onde saiu "${l.item.descricao}". Confira o estoque antes de devolver.`);
  }
  return volta;
}

export async function previaDevolucao(db, vendaId, corpo) {
  const v = await db.get('SELECT * FROM vendas WHERE id = ?', vendaId);
  if (!v) throw naoEncontrado('Venda');
  const r = await calcular(db, v, lerItens(corpo?.itens));
  return { valor_centavos: r.valor, pagamentos: r.pagamentos };
}

export async function devolver(db, ctx, vendaId, corpo) {
  const d = validar(corpo, { motivo: T({ obrig: true, min: 5, max: 180 }), valor_esperado_centavos: I({ obrig: true, min: 0, max: 2_000_000_000 }) });
  const pedidos = lerItens(corpo.itens);
  return await tx(db, async (db) => {
    const previa = await db.get('SELECT caixa_id FROM vendas WHERE id = ?', vendaId);
    if (!previa) throw naoEncontrado('Venda');
    // mesma ordem das travas do cancelamento: caixas (menor id primeiro), depois a venda, depois os produtos
    const meu = await caixaAberto(db, ctx.user.id);
    for (const c of [...new Set([previa.caixa_id, meu?.id].filter(Boolean))].sort((a, b) => a - b)) await db.travar(`caixa|${c}`);
    await db.travar(`venda|doc|${vendaId}`);
    const v = await db.get('SELECT * FROM vendas WHERE id = ?', vendaId);
    const r = await calcular(db, v, pedidos);
    if (r.valor !== d.valor_esperado_centavos) throw conflito('VALOR_MUDOU', `O valor a devolver agora é ${emReais(r.valor)}. Confira e confirme de novo.`);
    const dinheiro = r.pagamentos.find((p) => p.forma === 'DINHEIRO')?.valor_centavos ?? 0;
    const gaveta = dinheiro > 0 ? await gavetaPara(db, ctx, v, dinheiro) : null;
    const id = await db.insert('INSERT INTO devolucoes (venda_id, caixa_id, ts, user_id, motivo, valor_centavos) VALUES (?,?,?,?,?,?)', v.id, gaveta?.caixa_id ?? null, ctx.agora(), ctx.user.id, d.motivo, r.valor);
    for (const l of r.itens) await db.run('INSERT INTO devolucao_itens (devolucao_id, venda_item_id, qtd, destino) VALUES (?,?,?,?)', id, l.item.id, l.qtd, l.destino);
    for (const p of r.pagamentos) await db.run('INSERT INTO devolucao_pagamentos (devolucao_id, forma, valor_centavos) VALUES (?,?,?)', id, p.forma, p.valor_centavos);
    // a venda continua concluída: o dinheiro que sai da gaveta é registrado como estorno
    if (gaveta) await db.run("INSERT INTO caixa_movimentos (caixa_id, ts, tipo, valor_centavos, motivo, venda_id, user_id) VALUES (?,?,'ESTORNO',?,?,?,?)", gaveta.caixa_id, ctx.agora(), dinheiro, `Devolução ${id} da venda ${v.id}: ${d.motivo}`, v.id, ctx.user.id);
    const estoque = await voltarEstoque(db, ctx, v.id, d.motivo, r.itens);
    await auditar(db, ctx, 'VENDA_DEVOLUCAO', 'venda', v.id, { devolucao: id, valor_centavos: r.valor, motivo: d.motivo });
    return { id, venda_id: v.id, valor_centavos: r.valor, devolver_dinheiro_centavos: dinheiro, gaveta, estornar_fora: r.pagamentos.filter((p) => p.forma !== 'DINHEIRO'), estoque };
  });
}

export function registrarDevolucoes(app, { db }) {
  const { rota } = app;
  rota('POST', '/api/vendas/:id/devolver/previa', async (ctx) => await previaDevolucao(db, Number(ctx.params.id), ctx.corpo));
  rota('POST', '/api/vendas/:id/devolver', { idempotente: true, reauth: true }, async (ctx) => { const r = await devolver(ctx.db, ctx, Number(ctx.params.id), ctx.corpo); ctx.status = 201; app.eventos.emit('estoque'); return r; });
}
