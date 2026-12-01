// Maquininha Mercado Pago Point: cobrar no cartão pelo sistema (janela de espera), aba "Maquininha" (configuração e cobranças) e estorno.
import { h, api, carregar, pode, icone, fmt, badge, tratar, toast, tabela, modal, confirmar, ApiError } from './core.js';
import { formulario } from './form.js';
import { pedirDados } from './balcao-pagamento.js';
import { FORMA } from './balcao-cupom.js';

const SITUACAO_COBRANCA = { CRIADA: ['enviada', 'aviso'], NO_TERMINAL: ['na maquininha', 'aviso'], CANCELANDO: ['cancelando', 'aviso'], APROVADA: ['aprovada', 'ok'], RECUSADA: ['recusada', 'erro'], CANCELADA: ['cancelada', ''], EXPIRADA: ['expirada', ''], ESTORNANDO: ['estornando', 'aviso'], ESTORNADA: ['estornada', 'info'], ERRO: ['erro', 'erro'] };
const DICA = { CRIADA: 'Enviada. Aguardando a maquininha…', NO_TERMINAL: 'Peça ao cliente para passar ou aproximar o cartão e digitar a senha.', CANCELANDO: 'Cancelando na maquininha…' };
const INTERVALO_MS = 3000;

/**
 * Cria a cobrança, mostra a espera e acompanha até o Mercado Pago responder.
 * Devolve a cobrança APROVADA, ou null se foi recusada, cancelada, expirou ou deu erro. Fechar a janela só é possível depois do fim.
 */
export function cobrarNaMaquininha({ forma, valor_centavos: valor, parcelas }) {
  return new Promise((resolver) => {
    let m; let c = null; let fim = false; let ocupado = false; let timer = null;
    const texto = h('p', { class: 'pagamento-situacao', role: 'status' }, 'Enviando para a maquininha…');
    const erro = h('p', { class: 'erro', role: 'alert' });
    const cancelar = h('button', { class: 'btn perigo', type: 'button', disabled: true, onclick: async () => {
      if (!c) return;
      cancelar.disabled = true; erro.textContent = '';
      try { c = await api.post(`/api/maquininha/cobrancas/${c.id}/cancelar`); mostrar(); } catch (e) { erro.textContent = e.message; cancelar.disabled = false; }
    } }, 'Cancelar cobrança');
    const atualizar = h('button', { class: 'btn', type: 'button', onclick: () => { clearTimeout(timer); ler(); } }, icone('refresh', 18), 'Atualizar');
    const fechar = h('button', { class: 'btn', type: 'button', hidden: true, onclick: () => m.fechar() }, 'Fechar');

    function terminar(resultado, mensagem) {
      fim = true; clearTimeout(timer);
      if (resultado) { m.fechar(); resolver(resultado); return; }
      texto.textContent = mensagem; texto.className = 'pagamento-situacao perigo-txt';
      cancelar.hidden = true; atualizar.hidden = true; fechar.hidden = false; fechar.focus();
    }
    function mostrar() {
      if (c.status === 'APROVADA') { toast(`Cartão aprovado: ${fmt.moeda(c.valor_centavos)} ✓`, 'ok'); return terminar(c); }
      if (!c.aberta) return terminar(null, c.mensagem ?? `Cobrança ${SITUACAO_COBRANCA[c.status]?.[0] ?? c.status}.`);
      texto.textContent = c.mensagem && c.status === 'CRIADA' ? c.mensagem : DICA[c.status] ?? '…';
      cancelar.disabled = !!ocupado || c.status === 'CANCELANDO';
    }
    async function ler() {
      if (ocupado || fim) return;
      ocupado = true;
      try {
        c = c ? await api.post(`/api/maquininha/cobrancas/${c.id}/atualizar`) : await api.post('/api/maquininha/cobrancas', { forma, valor_centavos: valor, parcelas });
        erro.textContent = ''; ocupado = false; mostrar();
      } catch (e) {
        ocupado = false;
        if (!c) {
          // sem resposta do servidor não dá para saber se a cobrança foi criada: não diga que "nada ficou aberto"
          const semResposta = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
          return terminar(null, semResposta ? 'Sem resposta do servidor: não sei se a cobrança chegou à maquininha. Olhe a aba Maquininha antes de cobrar de novo.' : e.message);
        }
        erro.textContent = e instanceof ApiError && e.status === 0 ? 'Sem conexão: tentando de novo…' : e.message; // a cobrança continua; segue tentando
      }
      if (!fim) timer = setTimeout(ler, INTERVALO_MS);
    }

    m = modal('Cobrança na maquininha', h('div', { class: 'stack cupom-centro' },
      h('p', null, h('strong', { class: 'total-grande' }, fmt.moeda(valor))), h('p', { class: 'muted' }, `${FORMA[forma]}${forma === 'CREDITO' && parcelas > 1 ? ` em ${parcelas}x` : ''}`),
      texto, erro, h('div', { class: 'row' }, atualizar, cancelar, fechar)), { podeFechar: () => fim, aoFechar: () => { if (!fim) { fim = true; clearTimeout(timer); resolver(null); } } });
    ler();
  });
}

/** Estorno total pelo Mercado Pago (só de cobrança aprovada). Se pagou uma venda, a venda precisa estar cancelada. */
export function estornarCobranca(cobranca, aoEstornar) {
  pedirDados('Estornar o cartão?', `${fmt.moeda(cobranca.valor_centavos)} voltam para o cartão do cliente pelo Mercado Pago. Pede uma confirmação sua.`, [['motivo', 'Motivo do estorno', 'texto']], 'Estornar',
    async (d) => { await api.post(`/api/maquininha/cobrancas/${cobranca.id}/estornar`, { motivo: d.motivo }); toast('Cartão estornado ✓', 'ok', 6000); aoEstornar?.(); });
}

/** Aba "Maquininha": configuração (só o dono) e as últimas cobranças. */
export function abaMaquininha(el) {
  const ler = () => carregar(el, () => Promise.all([pode('vendas.configurar') ? api.get('/api/maquininha/config') : null, api.get('/api/maquininha/cobrancas')]), ([config, lista]) => el.append(...desenhar(config, lista.itens, ler)));
  ler();
}

function configuracao(config, recarregar) {
  const f = formulario([
    ['token', 'Token de acesso do Mercado Pago (Access Token)', 'texto', { max: 300, ajuda: config.tem_token ? 'Já cadastrado. Deixe em branco para manter.' : 'Fica guardado criptografado e nunca volta para a tela.' }],
    ['terminal_id', 'Código da maquininha', 'texto', { max: 80, ajuda: 'Use "Listar maquininhas" para achar o código.' }],
    ['ativo', 'Usar a maquininha nas vendas', 'check'],
  ], config, async (v) => {
    try { await api.put('/api/maquininha/config', v); toast('Maquininha salva.', 'ok'); recarregar(); }
    catch (e) { if (e instanceof ApiError && e.campos) f.erros(e.campos); tratar(e); }
  });
  f.refs.token.input.type = 'password'; f.refs.token.input.autocomplete = 'new-password';
  const achadas = h('div', { class: 'stack' });
  const listar = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!config.tem_token) { toast('Salve o token primeiro (botão "Salvar"). Depois toque em "Listar maquininhas da conta".', 'aviso', 7000); return; }
    listar.disabled = true;
    try {
      const { terminais } = await api.get('/api/maquininha/terminais');
      achadas.replaceChildren(terminais.length ? h('div', { class: 'stack' }, h('p', { class: 'muted' }, 'Toque na sua para preencher o código:'), terminais.map((t) => h('button', { class: 'btn', type: 'button', onclick: () => { f.refs.terminal_id.input.value = t.id; } }, `${t.id}${t.modo ? ` · modo ${t.modo}` : ''}`))) : h('p', { class: 'aviso-txt' }, 'Nenhuma maquininha nesta conta do Mercado Pago.'));
    } catch (e) { tratar(e); } finally { listar.disabled = false; }
  } }, 'Listar maquininhas da conta');
  const pdv = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!await confirmar('Colocar a maquininha em modo PDV?', 'A maquininha passa a receber as cobranças do sistema e deixa de cobrar sozinha. Confira no Mercado Pago se o seu modelo aceita esse modo.', { rotulo: 'Colocar em modo PDV' })) return;
    try { await api.post('/api/maquininha/terminais/pdv'); toast('Pedido enviado: reinicie a maquininha se ela não mudar sozinha.', 'ok', 7000); } catch (e) { tratar(e); }
  } }, 'Colocar em modo PDV');
  return h('section', { class: 'card stack' }, h('h2', null, 'Maquininha Mercado Pago Point'),
    h('p', { class: 'muted' }, 'O caixa cobra pelo sistema e a maquininha pede o cartão. A venda só fecha com a cobrança aprovada. Só o dono vê esta parte.'),
    h('ol', { class: 'guia-passos' }, ['No site do Mercado Pago para desenvolvedores, crie uma aplicação e copie o Access Token de produção.', 'Cole o token aqui e salve.', 'Toque em "Listar maquininhas da conta" e escolha a sua.', 'Toque em "Colocar em modo PDV" para ela aceitar cobranças do sistema.', 'Marque "Usar a maquininha nas vendas" e salve.'].map((t) => h('li', null, t))),
    f.el, h('div', { class: 'row' }, listar, pdv), achadas);
}

function desenhar(config, itens, recarregar) {
  // cartão cobrado que não paga nenhuma venda válida: sem venda, ou a venda foi cancelada e o estorno não foi feito
  const semVenda = itens.filter((c) => c.status === 'APROVADA' && (!c.venda_id || c.venda_status === 'CANCELADA'));
  const acao = (rotulo, aoClicar, classe = 'btn pequeno') => h('button', { class: classe, type: 'button', onclick: aoClicar }, rotulo);
  const atualizar = async (c) => { try { await api.post(`/api/maquininha/cobrancas/${c.id}/atualizar`); recarregar(); } catch (e) { tratar(e); } };
  const cancelar = async (c) => { try { await api.post(`/api/maquininha/cobrancas/${c.id}/cancelar`); recarregar(); } catch (e) { tratar(e); } };
  return [
    config ? configuracao(config, recarregar) : null,
    h('section', { class: 'card stack' }, h('h3', null, 'Últimas cobranças'),
      semVenda.length ? h('p', { class: 'aviso-txt' }, `${semVenda.length} cobrança(s) aprovada(s) sem venda válida: o cartão do cliente foi cobrado. Reaproveite no pagamento de uma venda do mesmo valor ou estorne aqui.`) : null,
      itens.length ? tabela([
        { titulo: 'Nº', num: true, chave: 'id' }, { titulo: 'Quando', render: (c) => fmt.dataHora(c.criada_em) },
        { titulo: 'Cartão', render: (c) => `${FORMA[c.forma]}${c.parcelas > 1 ? ` ${c.parcelas}x` : ''}` }, { titulo: 'Valor', num: true, render: (c) => fmt.moeda(c.valor_centavos) },
        { titulo: 'Situação', render: (c) => h('span', { class: 'row' }, badge(...SITUACAO_COBRANCA[c.status]), c.venda_id ? h('small', { class: 'muted' }, `venda ${c.venda_id}`) : null) },
        { titulo: '', render: (c) => h('span', { class: 'row' },
          c.aberta ? [acao('Atualizar', () => atualizar(c)), acao('Cancelar', () => cancelar(c))] : null,
          c.status === 'EXPIRADA' ? acao('Atualizar', () => atualizar(c)) : null, // o cliente pode ter pago depois de expirar
          (c.status === 'APROVADA' || c.status === 'ESTORNANDO') && pode('vendas.cancelar') ? acao('Estornar', () => estornarCobranca(c, recarregar)) : null) },
      ], itens, { compacta: true }) : h('p', { class: 'muted' }, 'Nenhuma cobrança ainda.')),
  ];
}
