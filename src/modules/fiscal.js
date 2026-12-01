// Nota fiscal pela Focus NFe (NFC-e e NF-e). O certificado digital e o CSC ficam no painel da Focus; aqui ficam a chave da API
// (cifrada), os padrões fiscais, os dados de cada produto e o resultado de cada nota. Documentação: https://doc.focusnfe.com.br/
import { tx } from '../db.js';
import { conflito, erro, naoEncontrado } from '../util.js';
import { B, D, E, I, T, validar } from '../validate.js';
import { auditar } from '../security/audit.js';
import { cifrar, decifrar } from '../security/crypto.js';

const URL_AMBIENTE = { HOMOLOGACAO: 'https://homologacao.focusnfe.com.br', PRODUCAO: 'https://api.focusnfe.com.br' };
const CAMINHO = { NFCE: 'nfce', NFE: 'nfe' };
// códigos de forma de pagamento da SEFAZ (17 = Pix)
const FORMA_SEFAZ = { DINHEIRO: '01', CREDITO: '03', DEBITO: '04', PIX: '17' };
const PADRAO = { ambiente: 'HOMOLOGACAO', cfop_padrao: '5102', csosn_padrao: '102', origem_padrao: 0, emitir_automatico: 0, certificado_ok: 0, certificado_validade: null, credenciado_ok: 0, csc_ok: 0, anotacoes: null };
const ESPERA_ANTES_DE_REEMITIR_MS = 10 * 60_000; // nota "perdida" só volta a poder ser emitida depois disto
const SELECT_NOTA ='SELECT id, venda_id, modelo, ambiente, status, chave, numero, serie, mensagem, danfe_url, xml_url, criada_em, atualizada_em, cancelada_em FROM notas_fiscais';

const so = (v) => String(v ?? '').replace(/\D/g, '');
const reais = (c) => Math.round(c) / 100;
/** Data e hora no fuso da loja (UTC-3), como a SEFAZ pede. */
const dataEmissao = (t) => `${new Date(t - 3 * 3_600_000).toISOString().slice(0, 19)}-03:00`;
const falta = (msg) => conflito('FISCAL_INCOMPLETO', msg);

export const notasDaVenda = async (db, vendaId) => await db.all(`${SELECT_NOTA} WHERE venda_id = ? ORDER BY id DESC`, vendaId);
export const notaAtiva = async (db, vendaId) => await db.get("SELECT id FROM notas_fiscais WHERE venda_id = ? AND status IN ('PROCESSANDO','AUTORIZADA')", vendaId);

const lerLinha = async (db) => (await db.get('SELECT * FROM config_fiscal WHERE id = 1')) ?? { ...PADRAO };
const publica = ({ token_homologacao_enc: h, token_producao_enc: p, id, ...c }) => ({ ...c, tem_token_homologacao: !!h, tem_token_producao: !!p });
const tokenDe = (cfg, c) => { const enc = c.ambiente === 'PRODUCAO' ? c.token_producao_enc : c.token_homologacao_enc; return enc ? decifrar(cfg.fieldKey, enc) : null; };

/** Reparte o desconto da venda entre os itens pelo valor de cada um, sem sobrar nem faltar centavo. */
function repartir(itens, desconto) {
  const subtotal = itens.reduce((a, i) => a + i.bruto, 0);
  let acumulado = 0; let dado = 0;
  return itens.map((i) => { acumulado += i.bruto; const ate = Math.round((desconto * acumulado) / subtotal); const d = ate - dado; dado = ate; return { ...i, desconto: d }; });
}

async function montarNota(db, cfg, config, venda, modelo, agora) {
  const empresa = await db.get('SELECT cnpj, uf, simples_nacional FROM empresa WHERE id = 1');
  if (so(empresa?.cnpj).length !== 14) throw falta('Preencha o CNPJ em Empresa antes de emitir.');
  const linhas = await db.all(`SELECT i.*, p.ncm, p.cfop, p.csosn, p.origem, p.cest, p.sku, p.unidade AS un_produto
    FROM venda_itens i LEFT JOIN produtos p ON p.id = i.produto_id WHERE i.venda_id = ? ORDER BY i.id`, venda.id);
  const todos = repartir(linhas.map((i) => ({ ...i, bruto: i.qtd * Number(i.preco_unit_centavos) })), Number(venda.desconto_centavos));
  const itens = todos.filter((i) => i.tipo === 'PRODUTO');
  if (!itens.length) throw falta('Venda só de serviços: serviço usa nota de serviço (NFS-e), que o sistema não emite.');
  const semNcm = itens.filter((i) => !/^\d{8}$/.test(i.ncm ?? ''));
  if (semNcm.length) throw falta(`Falta o NCM (8 dígitos) em: ${semNcm.map((i) => i.sku).join(', ')}. Preencha em Produtos.`);

  const cliente = venda.cliente_id ? await db.get('SELECT * FROM clientes WHERE id = ?', venda.cliente_id) : null;
  const documento = cliente?.documento_enc ? so(decifrar(cfg.fieldKey, cliente.documento_enc)) : null;
  let interestadual = false;
  const destinatario = {};
  if (documento) destinatario[documento.length === 14 ? 'cnpj_destinatario' : 'cpf_destinatario'] = documento;
  if (modelo === 'NFE') {
    if (!cliente) throw falta('A NF-e precisa de um cliente na venda, com CPF/CNPJ e endereço.');
    const campos = { logradouro: cliente.end_logradouro, numero: cliente.end_numero, bairro: cliente.end_bairro, municipio: cliente.end_municipio, uf: cliente.end_uf, cep: so(cliente.end_cep) };
    const vazios = Object.entries({ 'CPF/CNPJ': documento, ...campos }).filter(([, v]) => !v).map(([k]) => k);
    if (vazios.length) throw falta(`Complete o cadastro do cliente para a NF-e: ${vazios.join(', ')}.`);
    interestadual = !!empresa.uf && campos.uf !== empresa.uf;
    destinatario.nome_destinatario = cliente.nome;
    destinatario.indicador_inscricao_estadual_destinatario = '9';
    for (const [k, v] of Object.entries(campos)) destinatario[`${k}_destinatario`] = v;
  } else if (documento) destinatario.nome_destinatario = cliente.nome;

  const items = itens.map((i, n) => {
    let cfop = i.cfop || config.cfop_padrao;
    if (interestadual && cfop.startsWith('5')) cfop = `6${cfop.slice(1)}`;
    const unitario = reais(Number(i.preco_unit_centavos));
    return {
      numero_item: modelo === 'NFE' ? n + 1 : String(n + 1), codigo_produto: i.codigo || i.sku, descricao: i.descricao, codigo_ncm: i.ncm, cfop,
      quantidade_comercial: i.qtd, quantidade_tributavel: i.qtd, valor_unitario_comercial: unitario, valor_unitario_tributavel: unitario, valor_bruto: reais(i.bruto),
      ...(i.desconto > 0 ? { valor_desconto: reais(i.desconto) } : {}), unidade_comercial: i.unidade || i.un_produto || 'UN', unidade_tributavel: i.unidade || i.un_produto || 'UN',
      icms_origem: modelo === 'NFE' ? i.origem ?? config.origem_padrao : String(i.origem ?? config.origem_padrao), icms_situacao_tributaria: i.csosn || config.csosn_padrao,
      ...(i.cest ? { cest: i.cest } : {}), ...(modelo === 'NFE' ? { pis_situacao_tributaria: '49', cofins_situacao_tributaria: '49' } : {}),
    };
  });
  // a nota leva só as mercadorias: o que foi pago por serviços fica de fora, na ordem dos pagamentos
  let resta = itens.reduce((a, i) => a + i.bruto - i.desconto, 0);
  const formas = [];
  for (const p of await db.all('SELECT forma, valor_centavos FROM venda_pagamentos WHERE venda_id = ? ORDER BY id', venda.id)) {
    const parte = Math.min(resta, Number(p.valor_centavos));
    if (parte <= 0) continue;
    resta -= parte;
    formas.push({ forma_pagamento: FORMA_SEFAZ[p.forma], valor_pagamento: reais(parte), ...(p.forma === 'CREDITO' || p.forma === 'DEBITO' ? { tipo_integracao: '2' } : {}) });
  }
  return {
    cnpj_emitente: so(empresa.cnpj), data_emissao: dataEmissao(agora), presenca_comprador: '1', modalidade_frete: '9', local_destino: interestadual ? '2' : '1',
    natureza_operacao: modelo === 'NFE' ? 'VENDA DE MERCADORIA' : 'VENDA AO CONSUMIDOR',
    ...(modelo === 'NFE' ? { tipo_documento: 1, finalidade_emissao: 1, consumidor_final: '1', regime_tributario_emitente: empresa.simples_nacional ? 1 : 3 } : { indicador_inscricao_estadual_destinatario: '9' }),
    ...destinatario, items, formas_pagamento: formas,
  };
}

/** Traduz a resposta do emissor para o estado guardado. Sem certeza do que aconteceu, fica "processando" até consultar. */
function lerResposta(base, status, corpo) {
  const texto = [corpo?.mensagem_sefaz, corpo?.mensagem, ...(Array.isArray(corpo?.erros) ? corpo.erros.map((e) => e.mensagem) : [])].filter(Boolean).join(' ').replace(/\b\d{11,14}\b/g, '***').slice(0, 500); // a SEFAZ às vezes repete CPF/CNPJ na mensagem: não guardamos
  if (status === 401 || status === 403) return { status: 'ERRO', mensagem: `O emissor recusou a chave de acesso. Confira em Balcão → Nota fiscal. ${texto}`.trim() };
  const mapa = { autorizado: 'AUTORIZADA', processando_autorizacao: 'PROCESSANDO', erro_autorizacao: 'REJEITADA', denegado: 'REJEITADA', cancelado: 'CANCELADA' };
  const s = mapa[corpo?.status];
  if (s) {
    const url = (c) => (typeof c === 'string' && c.startsWith('/') ? `${base}${c}` : null);
    return { status: s, mensagem: texto || null, chave: corpo.chave_nfe ?? null, numero: corpo.numero == null ? null : String(corpo.numero), serie: corpo.serie == null ? null : String(corpo.serie), danfe_url: url(corpo.caminho_danfe), xml_url: url(corpo.caminho_xml_nota_fiscal) };
  }
  if (status >= 400 && status < 500) return { status: 'REJEITADA', mensagem: texto || `Emissor respondeu ${status}.` };
  return { status: 'PROCESSANDO', mensagem: 'Sem resposta definitiva do emissor: toque em "Consultar" daqui a pouco.' };
}

export function registrarFiscal(app, { cfg, db, log }) {
  const { rota } = app;
  const baseDe = (ambiente) => cfg.fiscal.base ?? URL_AMBIENTE[ambiente];

  async function chamar(config, metodo, caminho, corpo) {
    const token = tokenDe(cfg, config);
    if (!token) throw falta(`Informe a chave da Focus NFe de ${config.ambiente === 'PRODUCAO' ? 'produção' : 'homologação'} em Balcão → Nota fiscal.`);
    try {
      const r = await (app.fetchImpl ?? globalThis.fetch)(`${baseDe(config.ambiente)}${caminho}`, {
        method: metodo, signal: AbortSignal.timeout(25_000), redirect: 'error',
        headers: { Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) }, body: corpo ? JSON.stringify(corpo) : undefined,
      });
      return { status: r.status, corpo: await r.json().catch(() => ({})) };
    } catch (e) { log?.warn?.('emissor de nota sem resposta', { erro: String(e?.message ?? e).slice(0, 120) }); return { status: 0, corpo: {} }; }
  }
  /** Guarda o resultado do emissor e registra na auditoria quando a situação da nota muda. */
  async function gravar(ctx, id, r) {
    return await tx(db, async (d) => {
      const antes = await d.get('SELECT venda_id, status FROM notas_fiscais WHERE id = ?', id);
      try {
        await d.run('UPDATE notas_fiscais SET status = ?, mensagem = ?, chave = COALESCE(?, chave), numero = COALESCE(?, numero), serie = COALESCE(?, serie), danfe_url = COALESCE(?, danfe_url), xml_url = COALESCE(?, xml_url), atualizada_em = ? WHERE id = ?',
          r.status, r.mensagem ?? null, r.chave ?? null, r.numero ?? null, r.serie ?? null, r.danfe_url ?? null, r.xml_url ?? null, ctx.agora(), id);
      } catch (e) {
        // outra nota da mesma venda já está valendo (índice único): esta foi aceita pela SEFAZ e precisa de atenção humana
        if (/uq_nota_ativa|UNIQUE|23505|duplicate/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`)) throw conflito('NOTA_DUPLICADA', 'Esta venda já tem outra nota valendo, e esta também foi aceita pelo emissor. Fale com o contador para cancelar uma delas.');
        throw e;
      }
      if (antes.status !== r.status) await auditar(d, ctx, `NOTA_${r.status}`, 'venda', antes.venda_id, { nota: id });
      return await d.get(`${SELECT_NOTA} WHERE id = ?`, id);
    });
  }
  /** A pessoa só mexe em nota de venda que ela pode ver. */
  async function vendaVisivel(ctx, vendaId) {
    const v = await db.get('SELECT * FROM vendas WHERE id = ?', vendaId);
    if (!v || !(ctx.pode('vendas.gerenciar') || ctx.pode('vendas.cancelar') || v.vendedor_id === ctx.user.id)) throw naoEncontrado('Venda');
    return v;
  }
  async function notaVisivel(ctx, id) {
    const n = await db.get('SELECT * FROM notas_fiscais WHERE id = ?', id);
    if (!n) throw naoEncontrado('Nota');
    await vendaVisivel(ctx, n.venda_id);
    return n;
  }

  rota('GET', '/api/fiscal/status', async () => { const c = await lerLinha(db); return { configurado: !!tokenDe(cfg, c), ambiente: c.ambiente, emitir_automatico: !!c.emitir_automatico }; });
  rota('GET', '/api/fiscal/config', async () => publica(await lerLinha(db)));
  rota('PUT', '/api/fiscal/config', { reauth: true }, async (ctx) => {
    const d = validar(ctx.corpo, {
      ambiente: E(['HOMOLOGACAO', 'PRODUCAO'], { obrig: true }), token_homologacao: T({ max: 200 }), token_producao: T({ max: 200 }),
      cfop_padrao: T({ obrig: true, regex: /^[567]\d{3}$/, msg: 'CFOP de saída tem 4 dígitos (começa com 5, 6 ou 7).' }), csosn_padrao: T({ obrig: true, regex: /^\d{2,3}$/, msg: 'CSOSN/CST tem 2 ou 3 dígitos.' }),
      origem_padrao: I({ min: 0, max: 8, padrao: 0 }), emitir_automatico: B({ padrao: 0 }), certificado_ok: B({ padrao: 0 }), certificado_validade: D(), credenciado_ok: B({ padrao: 0 }), csc_ok: B({ padrao: 0 }), anotacoes: T({ max: 500 }),
    });
    return await tx(db, async (db) => {
      await db.travar('fiscal|config');
      const antes = await lerLinha(db);
      const token = (novo, atual) => (novo ? cifrar(cfg.fieldKey, novo) : atual ?? null); // em branco mantém o que estava
      const campos = [d.ambiente, token(d.token_homologacao, antes.token_homologacao_enc), token(d.token_producao, antes.token_producao_enc), d.cfop_padrao, d.csosn_padrao, d.origem_padrao, d.emitir_automatico, d.certificado_ok, d.certificado_validade ?? null, d.credenciado_ok, d.csc_ok, d.anotacoes ?? null, ctx.agora()];
      const colunas = ['ambiente', 'token_homologacao_enc', 'token_producao_enc', 'cfop_padrao', 'csosn_padrao', 'origem_padrao', 'emitir_automatico', 'certificado_ok', 'certificado_validade', 'credenciado_ok', 'csc_ok', 'anotacoes', 'atualizado_em'];
      await db.run(`INSERT INTO config_fiscal (id, ${colunas.join(', ')}) VALUES (1, ${colunas.map(() => '?').join(',')}) ON CONFLICT (id) DO UPDATE SET ${colunas.map((c) => `${c} = excluded.${c}`).join(', ')}`, ...campos);
      await auditar(db, ctx, 'CONFIG_FISCAL_ALTERADA', 'config_fiscal', 1, { ambiente: d.ambiente, chave_trocada: !!(d.token_homologacao || d.token_producao) });
      return publica(await lerLinha(db));
    });
  });
  rota('GET', '/api/fiscal/pendencias', async () => {
    const empresa = await db.get('SELECT cnpj, inscricao_estadual, uf FROM empresa WHERE id = 1');
    const produtos = await db.all("SELECT id, sku, nome, ncm FROM produtos WHERE ativo = 1 AND (ncm IS NULL OR LENGTH(ncm) <> 8) ORDER BY sku LIMIT 200");
    return { empresa_sem_cnpj: so(empresa?.cnpj).length !== 14, empresa_sem_ie: !empresa?.inscricao_estadual, uf: empresa?.uf ?? null, produtos_sem_ncm: produtos };
  });

  rota('POST', '/api/vendas/:id/nota', async (ctx) => {
    const { modelo } = validar(ctx.corpo, { modelo: E(['NFCE', 'NFE'], { obrig: true }) });
    const vendaId = Number(ctx.params.id);
    await vendaVisivel(ctx, vendaId);
    const { id, ref, config, corpo } = await tx(db, async (db) => {
      await db.travar(`venda|doc|${vendaId}`); // a mesma trava do cancelamento e da devolução
      const v = await db.get('SELECT * FROM vendas WHERE id = ?', vendaId);
      if (v.status !== 'CONCLUIDA') throw conflito('STATUS', 'Só dá para emitir nota de venda concluída.');
      if (await db.get('SELECT 1 AS ok FROM devolucoes WHERE venda_id = ?', v.id)) throw conflito('TEM_DEVOLUCAO', 'Venda com devolução: a nota precisa ser tratada com a contabilidade.');
      if (await notaAtiva(db, v.id)) throw conflito('NOTA_ATIVA', 'Esta venda já tem uma nota autorizada ou em processamento.');
      const config = await lerLinha(db);
      if (!tokenDe(cfg, config)) throw falta('A nota fiscal ainda não foi configurada (Balcão → Nota fiscal).');
      const corpo = await montarNota(db, cfg, config, v, modelo, ctx.agora());
      const tentativa = Number((await db.get('SELECT COUNT(*) AS c FROM notas_fiscais WHERE venda_id = ?', v.id)).c) + 1;
      const ref = `frio-${config.ambiente === 'PRODUCAO' ? 'p' : 'h'}-v${v.id}-${tentativa}-${ctx.agora().toString(36)}`;
      const id = await db.insert("INSERT INTO notas_fiscais (venda_id, modelo, ambiente, ref, status, user_id, criada_em, atualizada_em) VALUES (?,?,?,?,'PROCESSANDO',?,?,?)", v.id, modelo, config.ambiente, ref, ctx.user.id, ctx.agora(), ctx.agora());
      await auditar(db, ctx, 'NOTA_ENVIADA', 'venda', v.id, { nota: id, modelo, ambiente: config.ambiente });
      return { id, ref, config, corpo };
    });
    // fora da transação: a chamada à internet não segura o banco, e a nota já está registrada
    const r = await chamar(config, 'POST', `/v2/${CAMINHO[modelo]}?ref=${encodeURIComponent(ref)}`, corpo);
    ctx.status = 201;
    return await gravar(ctx, id, lerResposta(baseDe(config.ambiente), r.status, r.corpo));
  });

  rota('POST', '/api/notas/:id/consultar', async (ctx) => {
    const n = await notaVisivel(ctx, Number(ctx.params.id));
    const config = { ...(await lerLinha(db)), ambiente: n.ambiente };
    const r = await chamar(config, 'GET', `/v2/${CAMINHO[n.modelo]}/${encodeURIComponent(n.ref)}`);
    if (r.status === 404 && n.status === 'PROCESSANDO') {
      // o emissor pode ainda estar registrando uma nota enviada há pouco: só libera nova emissão depois de um tempo, para não duplicar
      if (ctx.agora() - Number(n.criada_em) < ESPERA_ANTES_DE_REEMITIR_MS) throw conflito('AINDA_NAO', 'O emissor ainda não confirmou esta nota. Consulte de novo em alguns minutos.');
      return await gravar(ctx, n.id, { status: 'ERRO', mensagem: 'A nota não chegou ao emissor: pode emitir de novo.' });
    }
    if (r.status !== 200) throw erro(502, 'EMISSOR', 'Não consegui consultar o emissor agora. Tente de novo.');
    return await gravar(ctx, n.id, lerResposta(baseDe(n.ambiente), r.status, r.corpo));
  });

  rota('POST', '/api/notas/:id/cancelar', { reauth: true }, async (ctx) => {
    const { justificativa } = validar(ctx.corpo, { justificativa: T({ obrig: true, min: 15, max: 200 }) });
    const n = await notaVisivel(ctx, Number(ctx.params.id));
    if (n.status !== 'AUTORIZADA') throw conflito('STATUS', 'Só dá para cancelar nota autorizada.');
    const config = { ...(await lerLinha(db)), ambiente: n.ambiente };
    const caminho = `/v2/${CAMINHO[n.modelo]}/${encodeURIComponent(n.ref)}`;
    let r = await chamar(config, 'DELETE', caminho, { justificativa });
    if (r.corpo?.status !== 'cancelado') {
      // a resposta de uma tentativa anterior pode ter se perdido: se o emissor já cancelou, só falta registrar aqui
      const q = await chamar(config, 'GET', caminho);
      if (q.status === 200 && q.corpo?.status === 'cancelado') r = q;
      else throw erro(422, 'CANCELAMENTO_RECUSADO', `O cancelamento não foi aceito: ${String(r.corpo?.mensagem_sefaz ?? r.corpo?.mensagem ?? 'sem resposta do emissor').replace(/\b\d{11,14}\b/g, '***').slice(0, 200)} (a NFC-e só pode ser cancelada em até 30 minutos).`);
    }
    return await tx(db, async (db) => {
      await db.travar(`nota|${n.id}`);
      const u = await db.run("UPDATE notas_fiscais SET status = 'CANCELADA', mensagem = ?, justificativa = ?, cancelada_em = ?, atualizada_em = ? WHERE id = ? AND status = 'AUTORIZADA'", String(r.corpo.mensagem_sefaz ?? '').replace(/\b\d{11,14}\b/g, '***').slice(0, 300) || null, justificativa, ctx.agora(), ctx.agora(), n.id);
      if (u.changes) await auditar(db, ctx, 'NOTA_CANCELADA', 'venda', n.venda_id, { nota: n.id });
      return await db.get(`${SELECT_NOTA} WHERE id = ?`, n.id);
    });
  });
}
