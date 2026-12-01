// Abas "Vendas" e "Orçamentos": histórico, detalhe, reimpressão, cancelamento e conclusão de orçamento.
import { h, limpar, api, carregar, estado, pode, icone, fmt, badge, qs, tratar, toast, tabela, paginacao, gaveta, vazio, confirmar, modal, debounce } from './core.js';
import { abrirPagamento, pedirDados } from './balcao-pagamento.js';
import { FORMA, SITUACAO, abrirCupom, botoesCupom, botaoLevouNaHora, imprimirDevolucao } from './balcao-cupom.js';
import { abrirDevolucao } from './balcao-devolucao.js';
import { blocoNota } from './balcao-fiscal.js';
import { estornarCobranca } from './balcao-maquininha.js';

/** Código e código de barras de cada produto da venda (até três; o restante aparece ao abrir). */
function codigosDaVenda(produtos = []) {
  const comCodigo = produtos.filter((p) => p.codigo || p.codigo_barras);
  if (!comCodigo.length) return h('span', { class: 'muted' }, produtos.length ? 'Serviço' : '—');
  return h('span', { class: 'venda-codigos' }, comCodigo.slice(0, 3).map((p) => h('span', { class: 'venda-codigo', title: p.descricao }, h('strong', { class: 'mono' }, p.codigo ?? '—'), p.codigo_barras && h('small', { class: 'mono muted' }, p.codigo_barras))),
    comCodigo.length > 3 && h('small', { class: 'muted' }, `+ ${comCodigo.length - 3}: toque para ver`));
}

const enviosDeOrcamento = new Map(); // por orçamento: resposta perdida não vira "já foi concluído" sem troco nem comprovante

export function abaLista(el, { config, orcamentos, dia }) {
  let q = ''; let de = dia ?? ''; let ate = dia ?? ''; let status = orcamentos ? 'ORCAMENTO' : ''; let pagina = 1;
  const alvo = h('div');
  const ler = () => carregar(alvo, () => api.get(`/api/vendas?${qs({ q, de, ate, status, pagina, por_pagina: 25 })}`), (d) => alvo.append(d.total ? tabela([
    { titulo: 'Nº', num: true, chave: 'id' },
    { titulo: 'Quando', render: (v) => fmt.dataHora(v.concluida_em ?? v.criado_em) },
    { titulo: 'Cliente', render: (v) => v.cliente_nome ?? '—' },
    { titulo: 'Atendente', render: (v) => v.vendedor_nome },
    { titulo: 'Código / barras', render: (v) => codigosDaVenda(v.produtos) },
    { titulo: orcamentos ? 'Válido até' : 'Itens', render: (v) => (orcamentos ? fmt.data(v.validade) : fmt.num(v.unidades)) },
    { titulo: 'Total', num: true, render: (v) => h('strong', null, fmt.moeda(v.valor_centavos)) },
    { titulo: 'Situação', render: (v) => h('span', { class: 'row' }, badge(...SITUACAO[v.status]), v.tem_devolucao && badge(`devolvido ${fmt.moeda(v.devolvido_centavos)}`, 'aviso')) },
  ], d.itens, { aoClicar: (v) => detalhe(v.id) }) : vazio(orcamentos ? 'Nenhum orçamento em aberto' : 'Nenhuma venda', orcamentos ? 'Monte o carrinho na aba Vender e toque em "Salvar como orçamento".' : 'As vendas concluídas aparecem aqui.'), paginacao(d.total, d.pagina, d.por_pagina, (n) => { pagina = n; ler(); })));

  async function detalhe(id) {
    let v;
    try { v = await api.get(`/api/vendas/${id}`); } catch (e) { return tratar(e); }
    let g;
    const atualizar = () => { g.fechar(); ler(); };
    const linha = (r, x) => h('div', null, h('span', { class: 'muted' }, r), h('strong', null, x));
    const acoes = [];
    if (v.status === 'ORCAMENTO' && pode('vendas.registrar')) {
      acoes.push(h('button', { class: 'btn primario', type: 'button', onclick: () => concluir(v, atualizar) }, 'Receber e concluir'),
        (v.vendedor_id === estado.usuario?.id || pode('vendas.gerenciar')) && h('button', { class: 'btn perigo', type: 'button', onclick: async () => { if (!await confirmar('Descartar orçamento?', 'Ele sai da lista de orçamentos em aberto.', { perigo: true, rotulo: 'Descartar' })) return; try { await api.post(`/api/vendas/${v.id}/descartar`); toast('Orçamento descartado.', 'ok'); atualizar(); } catch (e) { tratar(e); } } }, 'Descartar'));
    }
    if (v.pode_levar_na_hora) acoes.push(botaoLevouNaHora(v.id, { perguntar: true, aoMarcar: atualizar }));
    if (v.pode_devolver) acoes.push(h('button', { class: 'btn', type: 'button', onclick: () => abrirDevolucao(v, atualizar) }, icone('refresh', 18), 'Devolver itens'));
    if (v.status === 'CONCLUIDA' && !v.devolucoes.length && pode('vendas.cancelar')) acoes.push(h('button', { class: 'btn perigo', type: 'button', onclick: () => cancelar(v, atualizar) }, 'Cancelar venda'));
    g = gaveta(`${v.status === 'ORCAMENTO' || v.status === 'DESCARTADA' ? 'Orçamento' : 'Venda'} nº ${v.id}`, [
      h('div', { class: 'chips' }, badge(...SITUACAO[v.status])),
      h('div', { class: 'lista' }, linha('Quando', fmt.dataHora(v.concluida_em ?? v.criado_em)), linha('Atendente', v.vendedor_nome), linha('Cliente', v.cliente_nome ?? '—'),
        v.status === 'ORCAMENTO' && linha('Válido até', fmt.data(v.validade)),
        v.status === 'CANCELADA' && [linha('Cancelada em', fmt.dataHora(v.cancelada_em)), linha('Por', v.cancelada_por_nome ?? '—'), linha('Motivo', v.motivo_cancelamento)]),
      tabela([{ titulo: 'Item', render: (i) => h('span', { class: 'quebra' }, i.descricao) }, { titulo: 'Código / barras', render: (i) => codigosDaVenda([i]) }, { titulo: 'Qtd', num: true, chave: 'qtd' }, { titulo: 'Unitário', num: true, render: (i) => fmt.moeda(i.preco_unit_centavos) }, { titulo: 'Valor', num: true, render: (i) => fmt.moeda(i.valor_centavos) }], v.itens, { compacta: true }),
      h('div', { class: 'lista' }, v.desconto_centavos > 0 && linha('Desconto', fmt.moeda(v.desconto_centavos)), linha('Total', fmt.moeda(v.valor_centavos)),
        v.pagamentos.map((p) => linha(`${FORMA[p.forma]}${p.parcelas > 1 ? ` em ${p.parcelas}x` : ''}`, fmt.moeda(p.valor_centavos))), v.troco_centavos > 0 && linha('Troco dado', fmt.moeda(v.troco_centavos))),
      v.devolucoes.length ? h('section', { class: 'card stack' }, h('h3', null, 'Devoluções'), v.devolucoes.map((d) => h('div', { class: 'stack' },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, `Nº ${d.id} · ${fmt.moeda(d.valor_centavos)}`), h('button', { class: 'btn pequeno', type: 'button', onclick: () => imprimirDevolucao(v, d) }, icone('printer', 16), 'Imprimir')),
        h('small', { class: 'muted' }, `${fmt.dataHora(d.ts)} · ${d.por} · ${d.itens.map((i) => `${i.qtd}× ${i.descricao}`).join(', ')} · ${d.motivo}`)))) : null,
      blocoNota(v),
      botoesCupom(v), acoes.length ? h('div', { class: 'row' }, acoes) : null,
    ]);
  }

  function concluir(v, atualizar) {
    abrirPagamento({
      total: v.valor_centavos, pixAtivo: config.pix_ativo,
      envio: { get dados() { return enviosDeOrcamento.get(v.id); }, gravar: (d) => { enviosDeOrcamento.set(v.id, d); } },
      enviar: (pagamentos, chave) => api.idem(`/api/vendas/${v.id}/concluir`, { pagamentos }, chave),
      aoConcluir: (r) => { atualizar(); toast(`Venda nº ${r.id} concluída ✓`, 'ok'); abrirCupom(r.id, { finalizou: true }); },
    });
  }

  function cancelar(v, atualizar) {
    pedirDados(`Cancelar a venda nº ${v.id}?`, 'O estoque volta para os mesmos endereços e a venda sai dos totais. Pede uma confirmação sua.', [['motivo', 'Motivo do cancelamento', 'texto']], 'Cancelar venda', async (d, chave) => {
      const r = await api.idem(`/api/vendas/${v.id}/cancelar`, d, chave);
      atualizar(); toast(`Venda nº ${v.id} cancelada. O estoque voltou.`, 'aviso', 6000);
      let m;
      m = modal('Venda cancelada', h('div', { class: 'stack' },
        r.devolver_dinheiro_centavos > 0 && h('p', { class: 'troco' }, `Devolva ${fmt.moeda(r.devolver_dinheiro_centavos)} em dinheiro.`),
        r.gaveta && h('p', { class: 'aviso-txt' }, r.gaveta.minha ? `Tire o dinheiro da SUA gaveta (caixa nº ${r.gaveta.caixa_id}).` : `Tire o dinheiro da gaveta de ${r.gaveta.de} (caixa nº ${r.gaveta.caixa_id}), não da sua.`),
        r.estornar_fora.map((p) => h('p', { class: 'aviso-txt' }, `Estorne ${fmt.moeda(p.valor_centavos)} (${FORMA[p.forma]}) na maquininha ou no banco: o sistema não faz isso.`)),
        (r.maquininha ?? []).map((c) => { const b = h('button', { class: 'btn', type: 'button', onclick: () => estornarCobranca(c, () => b.replaceWith(h('p', { class: 'ok-txt' }, `✓ ${fmt.moeda(c.valor_centavos)} estornados pela maquininha.`))) }, `Estornar ${fmt.moeda(c.valor_centavos)} (${FORMA[c.forma]}) pela maquininha`); return b; }),
        r.devolver.length ? h('div', null, h('p', null, 'Guarde os itens de volta:'), h('ul', null, r.devolver.map((i) => h('li', null, `${i.qtd} × ${i.sku} em `, h('strong', { class: 'mono' }, i.endereco))))) : null,
        h('button', { class: 'btn primario', type: 'button', autofocus: true, onclick: () => m.fechar() }, 'Entendi')));
    });
  }

  const busca = h('input', { type: 'search', placeholder: 'Número ou nome do cliente', 'aria-label': 'Buscar venda' });
  busca.addEventListener('input', debounce(() => { q = busca.value.trim(); pagina = 1; ler(); }, 300));
  const data = (rotulo, aoMudar) => h('label', { class: 'campo-data' }, h('span', { class: 'muted' }, rotulo), h('input', { type: 'date', value: dia ?? '', onchange: (e) => { aoMudar(e.target.value); pagina = 1; ler(); } }));
  const canceladas = orcamentos ? null : h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { status = e.target.checked ? 'CANCELADA' : ''; pagina = 1; ler(); } }), 'Só canceladas');
  el.append(h('div', { class: 'row filtros' }, h('div', { class: 'grow' }, busca), data('De', (x) => { de = x; }), data('Até', (x) => { ate = x; }), canceladas,
    h('button', { class: 'btn icone', type: 'button', 'aria-label': 'Atualizar lista', onclick: ler }, icone('refresh', 18))), alvo);
  ler();
  return () => limpar(alvo);
}
