// Balcão (venda presencial): casca com as abas. Cada aba mora no seu arquivo (balcao-*.js).
import { h, limpar, api, abas, pode, carregar } from './core.js';
import { abaVender } from './balcao-venda.js';
import { abaLista } from './balcao-vendas.js';
import { abaCaixa } from './balcao-caixa.js';
import { abaRelatorios, abaServicos, abaAjustes } from './balcao-gestao.js';
import { abaFiscal } from './balcao-fiscal.js';
import { abaMaquininha } from './balcao-maquininha.js';

const ABAS = [
  ['vender', 'Vender', 'vendas.registrar'],
  ['vendas', 'Vendas', 'vendas.registrar,vendas.gerenciar,vendas.cancelar'],
  ['orcamentos', 'Orçamentos', 'vendas.registrar'],
  ['caixa', 'Caixa', 'vendas.registrar,vendas.gerenciar,vendas.cancelar'],
  ['maquininha', 'Maquininha', 'vendas.registrar,vendas.gerenciar,vendas.cancelar'],
  ['relatorios', 'Relatórios', 'vendas.gerenciar'],
  ['servicos', 'Serviços', 'servicos.editar'],
  ['fiscal', 'Nota fiscal', 'vendas.configurar'],
  ['ajustes', 'Ajustes', 'vendas.configurar'],
];

export async function renderizar(el, { params, sessao }) {
  const painel = h('div', { class: 'stack' });
  const raiz = h('div', { class: 'stack' });
  el.append(h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Balcão'), h('p', null, 'Venda presencial: bipe, receba e entregue.'))), raiz);
  let sair = null; let geracao = 0;

  await carregar(raiz, () => (pode('vendas.registrar,vendas.gerenciar,vendas.configurar') ? api.get('/api/balcao/config') : Promise.resolve({ desconto_max_pct: 0 })), (config) => {
    const liberadas = ABAS.filter(([, , perm]) => pode(perm)).map(([id]) => id);
    const inicial = liberadas.includes(params.get('aba')) ? params.get('aba') : liberadas[0];
    let dia = /^\d{4}-\d{2}-\d{2}$/.test(params.get('dia') ?? '') ? params.get('dia') : null; // veio do gráfico do Início: filtra na primeira abertura
    const montar = { vender: abaVender, vendas: (e, o) => { const filtro = dia; dia = null; return abaLista(e, { ...o, orcamentos: false, dia: filtro }); }, orcamentos: (e, o) => abaLista(e, { ...o, orcamentos: true }), caixa: abaCaixa, maquininha: abaMaquininha, relatorios: abaRelatorios, servicos: abaServicos, fiscal: abaFiscal, ajustes: abaAjustes };
    const trocar = async (id) => {
      const g = ++geracao;
      sair?.(); sair = null;
      const area = h('div', { class: 'stack' });
      limpar(painel).append(area);
      const desfazer = await montar[id](area, { config, sessao });
      if (g === geracao) sair = desfazer ?? null; else desfazer?.(); // trocou de aba enquanto esta ainda carregava
    };
    raiz.append(abas(ABAS, inicial, trocar), painel);
    trocar(inicial);
  });
  return () => { geracao++; sair?.(); };
}
