// Cupom do balcão (NÃO é documento fiscal): mostrar, imprimir (bobina 80 mm ou folha) e montar o texto para mandar ao cliente.
import { h, api, icone, fmt, modal, tratar, copiar, confirmar, toast } from './core.js';
import { blocoNota, emitirSeAutomatico } from './balcao-fiscal.js';

export const FORMA = { DINHEIRO: 'Dinheiro', PIX: 'Pix', DEBITO: 'Cartão de débito', CREDITO: 'Cartão de crédito' };
export const SITUACAO = { ORCAMENTO: ['Orçamento', 'info'], CONCLUIDA: ['Concluída', 'ok'], CANCELADA: ['Cancelada', 'erro'], DESCARTADA: ['Descartado', ''] };

const cnpj = (v) => (v && v.length === 14 ? `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12)}` : v);
const titulo = (v) => (v.status === 'ORCAMENTO' || v.status === 'DESCARTADA' ? 'ORÇAMENTO' : 'VENDA');

export function montarCupom(v) {
  const loja = v.loja ?? {};
  const linha = (rotulo, valor, classe = '') => h('div', { class: `cupom-linha ${classe}` }, h('span', null, rotulo), h('span', null, valor));
  return h('div', { class: 'cupom' },
    h('div', { class: 'cupom-centro' }, h('strong', null, loja.nome ?? 'Loja'),
      loja.cnpj && h('div', null, `CNPJ ${cnpj(loja.cnpj)}`),
      loja.endereco && h('div', null, loja.endereco),
      loja.cidade && h('div', null, `${loja.cidade}${loja.uf ? ` - ${loja.uf}` : ''}`)),
    h('hr'),
    h('div', { class: 'cupom-centro' }, h('strong', null, `${titulo(v)} Nº ${v.id}`), v.status === 'CANCELADA' && h('div', null, h('strong', null, '*** CANCELADA ***')),
      h('div', null, fmt.dataHora(v.concluida_em ?? v.criado_em))),
    v.cliente_nome && linha('Cliente', v.cliente_nome),
    v.cliente_documento && linha('CPF/CNPJ', v.cliente_documento),
    linha('Atendente', v.vendedor_nome),
    h('hr'),
    v.itens.map((i, n) => h('div', { class: 'cupom-item' }, h('div', null, `${n + 1}. ${i.descricao}`),
      (i.codigo || i.codigo_barras) && h('div', { class: 'cupom-codigo' }, [i.codigo && `Cód. ${i.codigo}`, i.codigo_barras && `Barras ${i.codigo_barras}`].filter(Boolean).join(' · ')),
      linha(`${i.qtd} ${i.unidade} x ${fmt.moeda(i.preco_unit_centavos)}`, fmt.moeda(i.valor_centavos)))),
    linha('Qtd. de itens', fmt.num(v.itens.reduce((a, i) => a + i.qtd, 0))),
    h('hr'),
    v.desconto_centavos > 0 && [linha('Subtotal', fmt.moeda(v.subtotal_centavos)), linha('Desconto', `- ${fmt.moeda(v.desconto_centavos)}`)],
    linha('TOTAL', fmt.moeda(v.valor_centavos), 'cupom-total'),
    v.pagamentos.map((p) => linha(`${FORMA[p.forma]}${p.parcelas > 1 ? ` ${p.parcelas}x` : ''}`, fmt.moeda(p.valor_centavos + (p.forma === 'DINHEIRO' ? v.troco_centavos : 0)))),
    v.troco_centavos > 0 && linha('Troco', fmt.moeda(v.troco_centavos)),
    v.devolvido_centavos > 0 && [linha('Devolvido depois', `- ${fmt.moeda(v.devolvido_centavos)}`), linha('Líquido', fmt.moeda(v.valor_centavos - v.devolvido_centavos))],
    v.status === 'ORCAMENTO' && h('div', { class: 'cupom-centro' }, `Preços válidos até ${fmt.data(v.validade)}, sujeitos a estoque.`),
    v.observacao && h('div', null, `Obs.: ${v.observacao}`),
    h('hr'),
    v.cupom_rodape && h('div', { class: 'cupom-centro' }, v.cupom_rodape),
    h('div', { class: 'cupom-centro' }, 'Este comprovante NÃO é documento fiscal.'));
}

/** Comprovante de uma devolução parcial (também não é documento fiscal). */
export function montarDevolucao(v, d) {
  const linha = (rotulo, valor, classe = '') => h('div', { class: `cupom-linha ${classe}` }, h('span', null, rotulo), h('span', null, valor));
  return h('div', { class: 'cupom' },
    h('div', { class: 'cupom-centro' }, h('strong', null, v.loja?.nome ?? 'Loja')),
    h('hr'),
    h('div', { class: 'cupom-centro' }, h('strong', null, `DEVOLUÇÃO Nº ${d.id}`), h('div', null, `da venda nº ${v.id}`), h('div', null, fmt.dataHora(d.ts))),
    v.cliente_nome && linha('Cliente', v.cliente_nome),
    linha('Atendente', d.por),
    h('hr'),
    d.itens.map((i) => h('div', { class: 'cupom-item' }, h('div', null, i.descricao), i.codigo && h('div', { class: 'cupom-codigo' }, `Cód. ${i.codigo}`), linha(`${i.qtd} un`, i.destino === 'AVARIA' ? 'com defeito' : 'devolvido'))),
    h('hr'),
    linha('VALOR DEVOLVIDO', fmt.moeda(d.valor_centavos), 'cupom-total'),
    d.pagamentos.map((p) => linha(FORMA[p.forma], fmt.moeda(p.valor_centavos))),
    h('div', null, `Motivo: ${d.motivo}`),
    h('hr'),
    h('div', null, 'Assinatura do cliente: ______________'),
    h('div', { class: 'cupom-centro' }, 'Este comprovante NÃO é documento fiscal.'));
}

export const imprimirCupom = (v) => imprimirElemento(montarCupom(v));
export const imprimirDevolucao = (v, d) => imprimirElemento(montarDevolucao(v, d));

/** Imprime só o comprovante (o resto da tela fica escondido na impressão). */
function imprimirElemento(conteudo) {
  document.getElementById('area-impressao')?.remove();
  const area = h('div', { id: 'area-impressao' }, conteudo);
  document.body.append(area);
  document.body.classList.add('imprimindo-cupom');
  const limparImpressao = () => { document.body.classList.remove('imprimindo-cupom'); area.remove(); window.removeEventListener('afterprint', limparImpressao); };
  window.addEventListener('afterprint', limparImpressao);
  window.print();
}

export function textoDoCupom(v) {
  const linhas = [`*${v.loja?.nome ?? 'Loja'}* — ${titulo(v).toLowerCase()} nº ${v.id}`, ...v.itens.map((i) => `• ${i.qtd} ${i.unidade} ${i.descricao}: ${fmt.moeda(i.valor_centavos)}`)];
  if (v.desconto_centavos > 0) linhas.push(`Desconto: ${fmt.moeda(v.desconto_centavos)}`);
  linhas.push(`*Total: ${fmt.moeda(v.valor_centavos)}*`);
  if (v.status === 'ORCAMENTO') linhas.push(`Válido até ${fmt.data(v.validade)}.`);
  return linhas.join('\n');
}

/** Endereço do WhatsApp já com o texto pronto. Quem envia é a pessoa, no próprio WhatsApp. */
export function linkWhatsApp(telefone, texto) {
  const d = String(telefone ?? '').replace(/\D/g, '');
  const numero = d.length === 10 || d.length === 11 ? `55${d}` : d.length >= 12 ? d : '';
  return `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
}

export function botoesCupom(v) {
  const texto = textoDoCupom(v);
  return h('div', { class: 'row' },
    h('button', { class: 'btn primario', type: 'button', onclick: () => imprimirCupom(v) }, icone('printer', 18), 'Imprimir'),
    h('a', { class: 'btn', href: linkWhatsApp(v.cliente_telefone, texto), target: '_blank', rel: 'noopener noreferrer' }, 'Abrir no WhatsApp'),
    h('button', { class: 'btn', type: 'button', onclick: () => copiar(texto) }, 'Copiar texto'));
}

/** "Cliente levou na hora": a venda não vai para a fila de expedição; fica gravado quem marcou. */
export function botaoLevouNaHora(vendaId, { perguntar = false, classe = 'btn', aoMarcar } = {}) {
  const botao = h('button', { class: classe, type: 'button', 'aria-label': `Cliente levou na hora a venda ${vendaId}`, onclick: async () => {
    if (perguntar && !await confirmar('O cliente levou na hora?', `A venda nº ${vendaId} sai da fila de expedição, sem separação nem conferência. O seu nome fica gravado e não dá para desfazer.`, { rotulo: 'Sim, levou na hora' })) return;
    botao.disabled = true;
    try {
      await api.post(`/api/expedicao/${vendaId}/levou-na-hora`, {});
      botao.replaceWith(h('p', { class: 'ok-txt', role: 'status' }, '✓ Levou na hora: não vai para a expedição.'));
      toast(`Venda ${vendaId}: levou na hora ✓`, 'ok'); aoMarcar?.();
    } catch (e) {
      tratar(e); botao.disabled = false;
      if (['JA_FEITA', 'EM_SEPARACAO', 'STATUS'].includes(e.code)) aoMarcar?.(); // alguém mexeu antes: mostra o estado atual
    }
  } }, icone('check', 18), 'Cliente levou na hora');
  return botao;
}

// "Imprimir sozinho ao finalizar" vale por aparelho: o computador do caixa imprime; o celular de quem só consulta pode desligar.
const CHAVE_IMPRESSAO = 'imprimir-ao-finalizar';
// sem escolha feita: ligado no computador, desligado em aparelho de toque (no celular a janela de impressão só atrapalha)
const padraoImpressao = () => !matchMedia('(pointer: coarse)').matches;
export const imprimeSozinho = () => { try { const v = localStorage.getItem(CHAVE_IMPRESSAO); return v ? v === 'sim' : padraoImpressao(); } catch { return padraoImpressao(); } };
const gravarImpressao = (sim) => { try { localStorage.setItem(CHAVE_IMPRESSAO, sim ? 'sim' : 'nao'); } catch { /* sem armazenamento: continua ligado */ } };
const opcaoImpressao = () => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: imprimeSozinho(), onchange: (e) => gravarImpressao(e.target.checked) }), 'Imprimir sozinho ao finalizar (neste aparelho)');

export async function abrirCupom(vendaId, { destaque = null, rotuloFechar = 'Fechar', fecharAoLer = false, aoFechar, finalizou = false } = {}) {
  try {
    const v = await api.get(`/api/vendas/${vendaId}`);
    let m;
    const seguir = h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => { m.fechar(); aoFechar?.(); } }, rotuloFechar);
    // depois de marcar, o foco volta para "Próxima venda": a leitura do próximo cliente continua fechando o cupom
    const retirada = v.pode_levar_na_hora ? botaoLevouNaHora(v.id, { classe: 'btn enorme', aoMarcar: () => seguir.focus() }) : null;
    const nota = blocoNota(v);
    m = modal(`${titulo(v) === 'VENDA' ? 'Venda' : 'Orçamento'} nº ${v.id}`, h('div', { class: 'stack' }, destaque, retirada, botoesCupom(v), nota, finalizou ? opcaoImpressao() : null, h('div', { class: 'cupom-previa' }, montarCupom(v)), seguir));
    // acabou de receber: o comprovante sai na impressora sem precisar tocar em nada (mesmo que já tenham passado para o próximo)
    if (finalizou && v.status === 'CONCLUIDA' && imprimeSozinho()) setTimeout(() => imprimirCupom(v), 350);
    // emissão automática da NFC-e (se o dono ligou): roda em paralelo, sem segurar o balcão
    if (finalizou && v.status === 'CONCLUIDA' && !v.notas?.length && v.itens.some((i) => i.tipo === 'PRODUTO')) emitirSeAutomatico(v.id).then((emitiu) => { if (emitiu) nota?.atualizar?.(); });
    // o próximo cliente começa bipando: a leitura fecha o cupom e já cai na busca, sem perder o item
    if (fecharAoLer) m.el.addEventListener('keydown', (e) => { if (/^[\p{L}\p{N}]$/u.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.stopPropagation(); m.fechar(); aoFechar?.(); } });
  } catch (e) { tratar(e); }
}
