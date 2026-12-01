// Devolução parcial: escolher itens e quantidades, ver quanto devolver (e por onde) antes de confirmar.
import { h, limpar, api, novaChave, icone, fmt, modal, tratar, toast, campo, selecao, debounce } from './core.js';
import { FORMA, imprimirDevolucao } from './balcao-cupom.js';

const formas = (pagamentos) => pagamentos.map((p) => `${FORMA[p.forma]} ${fmt.moeda(p.valor_centavos)}`).join(' + ');

export function abrirDevolucao(v, aoDevolver) {
  const linhas = v.itens.map((item) => ({ item, resta: item.qtd - item.qtd_devolvida })).filter((l) => l.resta > 0).map((l) => ({
    ...l,
    qtd: h('input', { type: 'number', min: 0, max: l.resta, step: 1, value: 0, inputmode: 'numeric', class: 'copias', 'aria-label': `Quantidade de ${l.item.descricao} a devolver`, oninput: () => mudou() }),
    destino: l.item.tipo === 'PRODUTO' ? selecao([['ESTOQUE', 'Volta ao estoque'], ['AVARIA', 'Com defeito (avaria)']], 'ESTOQUE', { 'aria-label': `Destino de ${l.item.descricao}` }) : null,
  }));
  const motivo = h('input', { type: 'text', maxlength: 180, autocomplete: 'off', placeholder: 'Ex.: peça errada, desistência, defeito' });
  const resumo = h('p', { class: 'pagamento-situacao', role: 'status' }, 'Informe quantas unidades voltaram.');
  const erro = h('p', { class: 'erro', role: 'alert' });
  const confirmar = h('button', { class: 'btn primario enorme', type: 'submit', disabled: true }, 'Devolver');
  let previa = null; let vez = 0; let ultimo = null; let m;
  const escolhidos = () => linhas.map((l) => ({ venda_item_id: l.item.id, qtd: Math.trunc(Number(l.qtd.value)) || 0, destino: l.destino?.value })).filter((x) => x.qtd > 0);

  const calcular = debounce(async () => {
    const minha = ++vez; const itens = escolhidos();
    if (!itens.length) { resumo.textContent = 'Informe quantas unidades voltaram.'; return; }
    try {
      const r = await api.post(`/api/vendas/${v.id}/devolver/previa`, { itens });
      if (minha !== vez) return;
      previa = r; erro.textContent = ''; confirmar.disabled = false;
      resumo.textContent = r.valor_centavos ? `Devolver ${fmt.moeda(r.valor_centavos)}: ${formas(r.pagamentos)}.` : 'Nada a devolver em dinheiro por estes itens.';
      limpar(confirmar).append(`Devolver ${fmt.moeda(r.valor_centavos)}`);
    } catch (e) { if (minha === vez) { resumo.textContent = ''; erro.textContent = e.message; } }
  }, 250);
  function mudou() { previa = null; vez++; confirmar.disabled = true; limpar(confirmar).append('Devolver'); calcular(); }

  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    if (!previa) return;
    erro.textContent = ''; confirmar.disabled = true;
    const corpo = { motivo: motivo.value.trim(), itens: escolhidos(), valor_esperado_centavos: previa.valor_centavos };
    const json = JSON.stringify(corpo);
    if (ultimo?.json !== json) ultimo = { json, chave: novaChave() }; // repetir o mesmo envio não devolve duas vezes
    try {
      const r = await api.idem(`/api/vendas/${v.id}/devolver`, corpo, ultimo.chave);
      m.fechar(); toast(`Devolução registrada: ${fmt.moeda(r.valor_centavos)}.`, 'ok', 6000);
      aoDevolver(); mostrarResultado(v.id, r);
    } catch (x) {
      erro.textContent = [x.message, ...Object.values(x.campos ?? {}).filter((c) => c !== x.message)].join(' ');
      if (x.code === 'VALOR_MUDOU') mudou(); else confirmar.disabled = false;
    }
  } },
  h('p', { class: 'muted' }, 'O dinheiro volta pela mesma forma do pagamento. Pede uma confirmação sua.'),
  v.notas?.some((n) => n.status === 'AUTORIZADA' || n.status === 'PROCESSANDO') && h('p', { class: 'aviso-txt' }, 'Esta venda tem nota fiscal. A devolução não cancela a nota: peça ao contador a nota de devolução.'),
  h('ul', { class: 'itens-devolucao' }, linhas.map((l) => h('li', null, h('div', { class: 'grow' }, h('strong', null, l.item.descricao), h('small', { class: 'muted' }, `${l.item.codigo ? `${l.item.codigo} · ` : ''}pode devolver até ${l.resta} de ${l.item.qtd}`)), l.qtd, l.destino))),
  campo('Motivo', motivo), resumo, erro, h('div', { class: 'row' }, confirmar, h('button', { class: 'btn', type: 'button', onclick: () => m.fechar() }, 'Cancelar')));
  m = modal(`Devolver itens da venda nº ${v.id}`, form, { largo: true });
}

/** Diz à pessoa o que fazer com o dinheiro e com a peça, e oferece o comprovante. */
async function mostrarResultado(vendaId, r) {
  let v = null;
  try { v = await api.get(`/api/vendas/${vendaId}`); } catch (e) { tratar(e); }
  const d = v?.devolucoes.find((x) => x.id === r.id);
  let m;
  m = modal('Devolução registrada', h('div', { class: 'stack' },
    r.devolver_dinheiro_centavos > 0 && h('p', { class: 'troco' }, `Entregue ${fmt.moeda(r.devolver_dinheiro_centavos)} em dinheiro.`),
    r.gaveta && h('p', { class: 'aviso-txt' }, r.gaveta.minha ? `Tire da SUA gaveta (caixa nº ${r.gaveta.caixa_id}).` : `Tire da gaveta de ${r.gaveta.de} (caixa nº ${r.gaveta.caixa_id}), não da sua.`),
    r.estornar_fora.map((p) => h('p', { class: 'aviso-txt' }, `Estorne ${fmt.moeda(p.valor_centavos)} (${FORMA[p.forma]}) na maquininha ou no banco: o sistema não faz isso.`)),
    r.estoque.length ? h('div', { class: 'lista' }, r.estoque.map((x) => h('div', null, h('span', null, x.sku), h('span', null, h('strong', { class: 'mono' }, x.endereco), ` · ${x.qtd} un`)))) : null,
    h('div', { class: 'row' }, d ? h('button', { class: 'btn primario', type: 'button', onclick: () => imprimirDevolucao(v, d) }, icone('printer', 18), 'Imprimir comprovante') : null,
      h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => m.fechar() }, 'Concluir'))), { largo: true });
}
