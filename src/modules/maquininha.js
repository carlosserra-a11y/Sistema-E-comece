// Maquininha Mercado Pago Point: o caixa cobra no cartão pelo sistema, a maquininha pede o cartão e o sistema só aceita o pagamento
// com a cobrança aprovada. Documentação: https://www.mercadopago.com.br/developers/pt/docs/mp-point/payment-processing
// O token de acesso é digitado pelo dono e guardado cifrado; nunca volta para a tela.
import crypto from 'node:crypto';
import { tx } from '../db.js';
import { conflito, erro, naoEncontrado } from '../util.js';
import { B, E, I, T, validar } from '../validate.js';
import { auditar } from '../security/audit.js';
import { cifrar, decifrar } from '../security/crypto.js';
import { VALOR_MAXIMO, caixaAberto, exigirCaixaAberto } from './vendas-base.js';

const DO_MP = { created: 'CRIADA', at_terminal: 'NO_TERMINAL', action_required: 'NO_TERMINAL', processed: 'APROVADA', failed: 'RECUSADA', canceled: 'CANCELADA', expired: 'EXPIRADA', refunded: 'ESTORNADA' };
const ABERTAS = ['CRIADA', 'NO_TERMINAL', 'CANCELANDO'];
const SQL_ABERTAS = ABERTAS.map((s) => `'${s}'`).join(',');
const VALIDADE_MS = 20 * 60_000; // o Mercado Pago expira a cobrança em 16 min; passou disso, o sistema solta a maquininha
const IDADE_MAXIMA_MS = 60 * 60_000; // cobrança aprovada e sem venda há mais de 1 h não paga mais nenhuma venda: estorne
const COLUNAS = 'id, forma, parcelas, valor_centavos, status, mensagem, venda_id, user_id, criada_em, atualizada_em';
const emReais = (c) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
const decimal = (c) => (c / 100).toFixed(2);
const publica = ({ user_id, ...c }) => ({ ...c, aberta: ABERTAS.includes(c.status) });

const lerCfg = async (db) => (await db.get('SELECT * FROM config_maquininha WHERE id = 1')) ?? { token_enc: null, terminal_id: null, ativo: 0 };
const configPublica = (c) => ({ tem_token: !!c.token_enc, terminal_id: c.terminal_id ?? null, ativo: !!c.ativo });
const mensagemMp = (corpo) => String(corpo?.errors?.[0]?.message ?? corpo?.message ?? corpo?.error ?? '').slice(0, 300);

/** Cobranças da maquininha que pagaram esta venda. */
export const cobrancasDaVenda = async (db, vendaId) => (await db.all(`SELECT ${COLUNAS} FROM cobrancas_maquininha WHERE venda_id = ? ORDER BY id`, vendaId)).map(publica);

/**
 * Liga as cobranças aprovadas aos pagamentos da venda. Cada cobrança vale uma única vez, só para quem cobrou, com o mesmo valor, forma e parcelas.
 * Roda dentro da transação da venda: se algo não confere, a venda inteira não é gravada.
 */
export async function vincularCobrancas(db, ctx, vendaId, pagamentos) {
  for (const p of pagamentos) {
    if (!p.cobranca_id) continue;
    await db.travar(`maquininha|cobranca|${p.cobranca_id}`);
    const c = await db.get('SELECT * FROM cobrancas_maquininha WHERE id = ?', p.cobranca_id);
    const caixa = await caixaAberto(db, ctx.user.id);
    const confere = c && c.status === 'APROVADA' && c.venda_id == null && c.user_id === ctx.user.id && caixa && c.caixa_id === caixa.id && ctx.agora() - Number(c.criada_em) <= IDADE_MAXIMA_MS && Number(c.valor_centavos) === p.valor_centavos && c.forma === p.forma && Number(c.parcelas) === p.parcelas;
    if (!confere) throw conflito('COBRANCA_INVALIDA', 'A cobrança da maquininha não confere (não foi aprovada, já foi usada, é de outro valor ou de outra pessoa). Refaça o pagamento.');
    await db.run('UPDATE cobrancas_maquininha SET venda_id = ?, atualizada_em = ? WHERE id = ?', vendaId, ctx.agora(), c.id);
  }
}

export function registrarMaquininha(app, { cfg, db, log }) {
  const { rota } = app;

  async function chamar(config, metodo, caminho, { corpo, chave, cabecalhos } = {}) {
    const token = config.token_enc ? decifrar(cfg.fieldKey, config.token_enc) : null;
    if (!token) throw conflito('MAQUININHA_INCOMPLETA', 'Informe o token do Mercado Pago em Balcão → Maquininha.');
    try {
      const r = await (app.fetchImpl ?? globalThis.fetch)(`${cfg.maquininha.base}${caminho}`, {
        method: metodo, signal: AbortSignal.timeout(20_000), redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(chave ? { 'X-Idempotency-Key': chave } : {}), ...cabecalhos },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
      });
      return { status: r.status, corpo: await r.json().catch(() => ({})) };
    } catch (e) { log?.warn?.('maquininha sem resposta', { erro: String(e?.message ?? e).slice(0, 120) }); return { status: 0, corpo: {} }; }
  }
  const recusouToken = (r) => r.status === 401 || r.status === 403;
  const erroToken = () => erro(422, 'TOKEN_RECUSADO', 'O Mercado Pago recusou o token. Confira em Balcão → Maquininha.');

  /** Visível para quem cobrou e para quem gerencia ou cancela vendas. */
  async function visivel(ctx, id) {
    const c = await db.get('SELECT * FROM cobrancas_maquininha WHERE id = ?', id);
    if (!c || !(c.user_id === ctx.user.id || ctx.pode('vendas.gerenciar') || ctx.pode('vendas.cancelar'))) throw naoEncontrado('Cobrança');
    return c;
  }
  /** Grava só se a cobrança ainda estiver num dos estados `soSeEm` (ninguém mexeu nela no meio do caminho). */
  const gravar = async (id, campos, agora, soSeEm = null) => {
    const nomes = Object.keys(campos);
    if (!nomes.length) return await db.get(`SELECT ${COLUNAS} FROM cobrancas_maquininha WHERE id = ?`, id); // nada a mudar: só devolve como está
    await db.run(`UPDATE cobrancas_maquininha SET ${nomes.map((n) => `${n} = ?`).join(', ')}, atualizada_em = ? WHERE id = ?${soSeEm ? ` AND status IN (${soSeEm.map((s) => `'${s}'`).join(',')})` : ''}`, ...Object.values(campos), agora, id);
    return await db.get(`SELECT ${COLUNAS} FROM cobrancas_maquininha WHERE id = ?`, id);
  };
  const registrar = async (ctx, acao, id, detalhes) => await tx(db, async (d) => await auditar(d, ctx, acao, 'cobranca', id, detalhes));
  /** A resposta do Mercado Pago precisa ser da nossa ordem: mesmo id, mesma referência e, se informado, o mesmo valor. */
  const daNossaOrdem = (corpo, c) => {
    if (String(corpo?.id ?? '') !== String(c.order_id)) return false;
    if (corpo.external_reference != null && corpo.external_reference !== c.ref) return false;
    const valor = corpo.transactions?.payments?.[0]?.amount;
    return valor == null || Math.round(Number(valor) * 100) === Number(c.valor_centavos);
  };
  /** Pergunta ao Mercado Pago como está a cobrança e grava. Cobrança já terminada só muda se o Mercado Pago disser que foi paga (aprovação tardia). */
  async function reconciliar(ctx, c, config) {
    const r = await chamar(config, 'GET', `/v1/orders/${encodeURIComponent(c.order_id)}`);
    if (recusouToken(r)) throw erroToken();
    if (r.status !== 200) throw erro(502, 'MERCADO_PAGO', 'Não consegui consultar a maquininha agora. Tente de novo.');
    let novo = DO_MP[r.corpo?.status];
    const aberta = ABERTAS.includes(c.status);
    if (!novo || (!aberta && novo !== 'APROVADA')) return await gravar(c.id, {}, ctx.agora());
    if (!daNossaOrdem(r.corpo, c)) return await gravar(c.id, { mensagem: 'A resposta do Mercado Pago não confere com esta cobrança: confira no aplicativo do Mercado Pago.' }, ctx.agora());
    if (c.status === 'CANCELANDO' && novo === 'NO_TERMINAL') novo = 'CANCELANDO';
    const detalhe = r.corpo?.status_detail ?? r.corpo?.transactions?.payments?.[0]?.status_detail;
    const texto = { RECUSADA: `Pagamento recusado${detalhe ? ` (${String(detalhe).slice(0, 80)})` : ''}.`, EXPIRADA: 'A cobrança expirou na maquininha.', CANCELADA: 'Cobrança cancelada.' }[novo] ?? null;
    const nova = await gravar(c.id, { status: novo, mensagem: texto }, ctx.agora(), aberta ? ABERTAS : ['EXPIRADA', 'CANCELADA', 'ERRO']);
    if (nova.status !== c.status && (nova.status === 'APROVADA' || nova.status === 'RECUSADA')) await registrar(ctx, `COBRANCA_MAQUININHA_${nova.status}`, c.id, { valor_centavos: Number(c.valor_centavos), order_id: c.order_id, tardia: !aberta });
    return nova;
  }

  /** Manda (ou manda de novo, com a mesma chave: o Mercado Pago não duplica) a cobrança para a maquininha. */
  async function enviar(id, config, agora) {
    const c = await db.get('SELECT * FROM cobrancas_maquininha WHERE id = ?', id);
    const corpo = {
      type: 'point', external_reference: c.ref, expiration_time: 'PT16M',
      transactions: { payments: [{ amount: decimal(Number(c.valor_centavos)) }] },
      config: {
        point: { terminal_id: c.terminal_id, print_on_terminal: 'seller_ticket' },
        payment_method: { default_type: c.forma === 'DEBITO' ? 'debit_card' : 'credit_card', ...(c.forma === 'CREDITO' ? { default_installments: Number(c.parcelas), ...(c.parcelas > 1 ? { installments_cost: 'seller' } : {}) } : {}) },
      },
    };
    const r = await chamar(config, 'POST', '/v1/orders', { corpo, chave: c.ref });
    if ((r.status === 200 || r.status === 201) && r.corpo?.id) return await gravar(id, { order_id: String(r.corpo.id), status: DO_MP[r.corpo.status] ?? 'CRIADA', mensagem: null }, agora);
    if (recusouToken(r)) return await gravar(id, { status: 'ERRO', mensagem: 'O Mercado Pago recusou o token.' }, agora);
    if (r.status >= 400 && r.status < 500) return await gravar(id, { status: 'ERRO', mensagem: mensagemMp(r.corpo) || `O Mercado Pago recusou a cobrança (${r.status}).` }, agora);
    return await gravar(id, { mensagem: 'Sem resposta do Mercado Pago: toque em "Atualizar". Não cobre de novo antes de olhar a maquininha.' }, agora);
  }

  rota('GET', '/api/maquininha/status', async () => { const c = await lerCfg(db); return { configurado: !!(c.ativo && c.token_enc && c.terminal_id) }; });
  rota('GET', '/api/maquininha/config', async () => configPublica(await lerCfg(db)));
  rota('PUT', '/api/maquininha/config', { reauth: true }, async (ctx) => {
    const d = validar(ctx.corpo, { token: T({ max: 300 }), terminal_id: T({ max: 80, regex: /^[A-Za-z0-9_.-]+$/, msg: 'Código do terminal inválido.' }), ativo: B({ padrao: 0 }) });
    return await tx(db, async (db) => {
      await db.travar('maquininha|config');
      const antes = await lerCfg(db);
      const token = d.token ? cifrar(cfg.fieldKey, d.token) : antes.token_enc ?? null; // em branco mantém o que estava
      await db.run('INSERT INTO config_maquininha (id, token_enc, terminal_id, ativo, atualizado_em) VALUES (1,?,?,?,?) ON CONFLICT (id) DO UPDATE SET token_enc = excluded.token_enc, terminal_id = excluded.terminal_id, ativo = excluded.ativo, atualizado_em = excluded.atualizado_em', token, d.terminal_id ?? null, d.ativo, ctx.agora());
      await auditar(db, ctx, 'CONFIG_MAQUININHA_ALTERADA', 'config_maquininha', 1, { ativo: !!d.ativo, token_trocado: !!d.token, terminal: d.terminal_id ?? null });
      return configPublica(await lerCfg(db));
    });
  });
  rota('GET', '/api/maquininha/terminais', async () => {
    const r = await chamar(await lerCfg(db), 'GET', '/terminals/v1/list');
    if (recusouToken(r)) throw erroToken();
    if (r.status !== 200) throw erro(502, 'MERCADO_PAGO', 'Não consegui listar as maquininhas agora. Tente de novo.');
    return { terminais: (r.corpo?.data?.terminals ?? []).map((t) => ({ id: t.id, modo: t.operating_mode ?? null })) };
  });
  rota('POST', '/api/maquininha/terminais/pdv', { reauth: true }, async (ctx) => {
    const config = await lerCfg(db);
    if (!config.terminal_id) throw conflito('MAQUININHA_INCOMPLETA', 'Informe o código da maquininha primeiro.');
    const r = await chamar(config, 'PATCH', '/terminals/v1/setup', { corpo: { terminals: [{ id: config.terminal_id, operating_mode: 'PDV' }] } });
    if (recusouToken(r)) throw erroToken();
    if (r.status < 200 || r.status >= 300) throw erro(422, 'MODO_PDV', mensagemMp(r.corpo) || 'O Mercado Pago não aceitou a troca para o modo PDV.');
    await tx(db, async (d) => await auditar(d, ctx, 'MAQUININHA_MODO_PDV', 'config_maquininha', 1, { terminal: config.terminal_id }));
    return { ok: true };
  });

  rota('GET', '/api/maquininha/cobrancas', async (ctx) => {
    // "soltas": cartões que EU cobrei, já aprovados, e que ainda não pagaram nenhuma venda (para reaproveitar no pagamento)
    if (ctx.query.soltas) return { itens: (await db.all(`SELECT ${COLUNAS} FROM cobrancas_maquininha WHERE user_id = ? AND status = 'APROVADA' AND venda_id IS NULL AND criada_em >= ? ORDER BY id`, ctx.user.id, ctx.agora() - IDADE_MAXIMA_MS)).map(publica) };
    const todas = ctx.pode('vendas.gerenciar') || ctx.pode('vendas.cancelar');
    const colunas = COLUNAS.split(', ').map((x) => `c.${x}`).join(', ');
    return { itens: (await db.all(`SELECT ${colunas}, v.status AS venda_status FROM cobrancas_maquininha c LEFT JOIN vendas v ON v.id = c.venda_id${todas ? '' : ' WHERE c.user_id = ?'} ORDER BY c.id DESC LIMIT 30`, ...(todas ? [] : [ctx.user.id]))).map(publica) };
  });

  rota('POST', '/api/maquininha/cobrancas', async (ctx) => {
    const d = validar(ctx.corpo, { forma: E(['DEBITO', 'CREDITO'], { obrig: true }), valor_centavos: I({ obrig: true, min: 1, max: VALOR_MAXIMO }), parcelas: I({ min: 1, max: 12, padrao: 1 }) });
    const parcelas = d.forma === 'CREDITO' ? d.parcelas : 1;
    // antes de criar outra: as cobranças velhas desta maquininha são conferidas no Mercado Pago (o cliente pode ter pago depois de a tela fechar)
    const atual = await lerCfg(db);
    if (atual.ativo && atual.token_enc && atual.terminal_id) {
      const velhas = await db.all(`SELECT * FROM cobrancas_maquininha WHERE terminal_id = ? AND status IN (${SQL_ABERTAS}) AND criada_em < ?`, atual.terminal_id, ctx.agora() - VALIDADE_MS);
      for (const velha of velhas) {
        try {
          if (velha.order_id) await reconciliar(ctx, velha, atual);
          else await gravar(velha.id, { status: 'ERRO', mensagem: 'Sem confirmação do Mercado Pago. Confira no aplicativo do Mercado Pago se o cartão foi cobrado.' }, ctx.agora(), ABERTAS);
        } catch { /* sem resposta do Mercado Pago: continua aberta e a maquininha segue ocupada */ }
      }
    }
    const { id, config } = await tx(db, async (db) => {
      const config = await lerCfg(db);
      if (!config.ativo || !config.token_enc || !config.terminal_id) throw conflito('MAQUININHA_INCOMPLETA', 'A maquininha ainda não foi configurada (Balcão → Maquininha).');
      const caixa = await exigirCaixaAberto(db, ctx.user.id);
      await db.travar(`maquininha|terminal|${config.terminal_id}`); // uma cobrança por vez em cada maquininha
      const t = ctx.agora();
      const aberta = await db.get(`SELECT id, valor_centavos FROM cobrancas_maquininha WHERE terminal_id = ? AND status IN (${SQL_ABERTAS})`, config.terminal_id);
      if (aberta) throw conflito('COBRANCA_ABERTA', `Já há uma cobrança aberta na maquininha (nº ${aberta.id}, ${emReais(Number(aberta.valor_centavos))}). Conclua ou cancele essa antes.`);
      const ref = `frio-${crypto.randomBytes(10).toString('hex')}`;
      const novo = await db.insert("INSERT INTO cobrancas_maquininha (ref, forma, parcelas, valor_centavos, status, terminal_id, user_id, caixa_id, criada_em, atualizada_em) VALUES (?,?,?,?,'CRIADA',?,?,?,?,?)", ref, d.forma, parcelas, d.valor_centavos, config.terminal_id, ctx.user.id, caixa.id, t, t);
      await auditar(db, ctx, 'COBRANCA_MAQUININHA_CRIADA', 'cobranca', novo, { forma: d.forma, valor_centavos: d.valor_centavos });
      return { id: novo, config };
    });
    // fora da transação: a chamada à internet não segura o banco, e a cobrança já está registrada
    ctx.status = 201;
    return publica(await enviar(id, config, ctx.agora()));
  });

  rota('POST', '/api/maquininha/cobrancas/:id/atualizar', async (ctx) => {
    const c = await visivel(ctx, Number(ctx.params.id));
    const config = await lerCfg(db);
    if (!c.order_id) return publica(ABERTAS.includes(c.status) ? await enviar(c.id, config, ctx.agora()) : c); // não chegou ao Mercado Pago: manda de novo com a mesma chave
    // aberta ou "expirada/cancelada/erro" (o cliente pode ter pago depois): pergunta ao Mercado Pago; as demais já terminaram
    if (!ABERTAS.includes(c.status) && !['EXPIRADA', 'CANCELADA', 'ERRO'].includes(c.status)) return publica(c);
    return publica(await reconciliar(ctx, c, config));
  });

  rota('POST', '/api/maquininha/cobrancas/:id/cancelar', async (ctx) => {
    const c = await visivel(ctx, Number(ctx.params.id));
    if (!ABERTAS.includes(c.status)) throw conflito('STATUS', 'Esta cobrança já terminou.');
    if (!c.order_id) throw conflito('SEM_ORDEM', 'Ainda não sei se a cobrança chegou à maquininha: toque em "Atualizar" primeiro.');
    const r = await chamar(await lerCfg(db), 'POST', `/v1/orders/${encodeURIComponent(c.order_id)}/cancel`, { chave: `${c.id}-${c.order_id}-cancel`, cabecalhos: { 'x-allow-cancelable-status': 'at_terminal' } });
    if (recusouToken(r)) throw erroToken();
    if (r.status === 200 || r.status === 202) {
      const nova = await gravar(c.id, r.status === 200 ? { status: 'CANCELADA', mensagem: 'Cobrança cancelada.' } : { status: 'CANCELANDO', mensagem: 'Cancelamento pedido: aguarde a maquininha.' }, ctx.agora(), ABERTAS);
      await registrar(ctx, 'COBRANCA_MAQUININHA_CANCELADA', c.id, { valor_centavos: Number(c.valor_centavos), de_outra_pessoa: c.user_id !== ctx.user.id });
      return publica(nova);
    }
    throw erro(422, 'CANCELAMENTO_RECUSADO', mensagemMp(r.corpo) || 'A maquininha não aceitou o cancelamento. Toque em "Atualizar" e veja como ficou.');
  });

  rota('POST', '/api/maquininha/cobrancas/:id/estornar', { reauth: true }, async (ctx) => {
    const { motivo } = validar(ctx.corpo, { motivo: T({ obrig: true, min: 5, max: 200 }) });
    const visto = await visivel(ctx, Number(ctx.params.id));
    if (!ctx.pode('vendas.cancelar')) throw erro(403, 'SEM_PERMISSAO', 'Você não tem permissão para estornar.');
    // reserva a cobrança (e confere tudo) ANTES de falar com o Mercado Pago: enquanto o estorno corre, nenhuma venda pode usá-la
    const c = await tx(db, async (db) => {
      await db.travar(`maquininha|cobranca|${visto.id}`);
      const x = await db.get('SELECT * FROM cobrancas_maquininha WHERE id = ?', visto.id);
      if (x.status !== 'APROVADA' && x.status !== 'ESTORNANDO') throw conflito('STATUS', 'Só dá para estornar uma cobrança aprovada.');
      if (x.venda_id && (await db.get('SELECT status FROM vendas WHERE id = ?', x.venda_id)).status !== 'CANCELADA') throw conflito('EM_USO', 'Esta cobrança pagou uma venda que continua valendo: cancele a venda primeiro.');
      await db.run("UPDATE cobrancas_maquininha SET status = 'ESTORNANDO', atualizada_em = ? WHERE id = ?", ctx.agora(), x.id);
      return x;
    });
    const voltar = async () => await db.run("UPDATE cobrancas_maquininha SET status = 'APROVADA', atualizada_em = ? WHERE id = ? AND status = 'ESTORNANDO'", ctx.agora(), c.id);
    let r;
    try { r = await chamar(await lerCfg(db), 'POST', `/v1/orders/${encodeURIComponent(c.order_id)}/refund`, { chave: `${c.id}-${c.order_id}-refund` }); } catch (e) { await voltar(); throw e; }
    if (r.status === 0 || r.status >= 500) throw erro(502, 'ESTORNO_INCERTO', 'Sem resposta do Mercado Pago: toque em "Estornar" de novo (não duplica) ou confira no aplicativo do Mercado Pago.');
    if (r.status < 200 || r.status >= 300) { await voltar(); throw recusouToken(r) ? erroToken() : erro(422, 'ESTORNO_RECUSADO', mensagemMp(r.corpo) || 'O Mercado Pago não aceitou o estorno. Faça o estorno no aplicativo do Mercado Pago.'); }
    return await tx(db, async (db) => {
      await db.travar(`maquininha|cobranca|${c.id}`);
      const u = await db.run("UPDATE cobrancas_maquininha SET status = 'ESTORNADA', mensagem = ?, atualizada_em = ? WHERE id = ? AND status = 'ESTORNANDO'", `Estornada: ${motivo}`, ctx.agora(), c.id);
      await auditar(db, ctx, 'COBRANCA_MAQUININHA_ESTORNADA', 'cobranca', c.id, { valor_centavos: Number(c.valor_centavos), motivo, confirmado: !!u.changes });
      return publica(await db.get(`SELECT ${COLUNAS} FROM cobrancas_maquininha WHERE id = ?`, c.id));
    });
  });
}
