import { h, limpar, api, estado, pode, icone, modal, confirmar, campo, toast, tratar, esqueleto, blocoErro, avatar, $ } from './core.js';
import { telaAcesso, telaPendente } from './acesso.js';

const PAGINAS = [
  ['painel', 'Início', 'home', () => import('./pg-painel.js'), null],
  ['balcao', 'Balcão', 'cart', () => import('./pg-balcao.js'), ['vendas.registrar', 'vendas.gerenciar', 'vendas.cancelar', 'servicos.editar', 'vendas.configurar']],
  ['expedicao', 'Expedição', 'send', () => import('./pg-expedicao.js'), ['expedicao.ver']],
  ['atividade', 'Equipe em ação', 'activity', () => import('./pg-atividade.js'), ['atividade.ver']],
  ['clientes', 'Clientes', 'person', () => import('./pg-clientes.js'), ['clientes.ver']],
  ['consulta', 'Consulta', 'scan', () => import('./pg-consulta.js'), ['produtos.ver', 'estoque.ver', 'enderecos.ver', 'contagem.operar']],
  ['produtos', 'Produtos', 'box', () => import('./pg-produtos.js'), ['produtos.ver']],
  ['estoque', 'Estoque', 'layers', () => import('./pg-estoque.js'), ['estoque.ver', 'estoque.operar']],
  ['enderecos', 'Endereços', 'map', () => import('./pg-enderecos.js'), ['enderecos.ver']],
  ['integracoes', 'Integrações', 'arrows', () => import('./pg-integracoes.js'), ['integracoes.ver', 'pedidos.ver']],
  ['contagem', 'Contagem', 'clipboard', () => import('./pg-contagem.js'), ['contagem.operar']],
  ['codigos', 'Gerador de códigos', 'barcode', () => import('./pg-codigos.js'), ['etiquetas.imprimir']],
  ['etiquetas', 'Etiquetas', 'tag', () => import('./pg-etiquetas.js'), ['etiquetas.imprimir']],
  ['fornecedores', 'Fornecedores', 'truck', () => import('./pg-fornecedores.js'), ['fornecedores.ver']],
  ['empresa', 'Empresa', 'building', () => import('./pg-empresa.js'), ['empresa.ver']],
  ['equipe', 'Equipe', 'users', () => import('./pg-equipe.js'), ['usuarios.gerenciar']],
  ['config', 'Configurações', 'settings', () => import('./pg-config.js'), null],
  ['design', 'Design', 'sun', () => import('./pg-design.js'), null],
];
const GRUPOS_MENU = [
  ['Operação', ['painel', 'balcao', 'expedicao', 'consulta']],
  ['Estoque', ['produtos', 'estoque', 'enderecos', 'contagem', 'codigos', 'etiquetas']],
  ['Gestão', ['atividade', 'clientes', 'fornecedores', 'integracoes', 'empresa', 'equipe', 'config']],
];
const PAPEL = { gerente: 'Gerente', vendedor: 'Vendedor', estoquista: 'Estoquista', operador: 'Operador', financeiro: 'Financeiro', consulta: 'Consulta', personalizado: 'Personalizado' };
// O servidor confere tudo de novo; aqui só escondemos o que a pessoa não pode usar.
const permitida = (p) => !p[4] || p[4].some((x) => sessao?.usuario?.permissoes?.includes(x));
const visiveis = () => PAGINAS.filter(permitida);
const ABAS_CELULAR = ['painel', 'balcao', 'estoque', 'contagem'];
/** As 3 primeiras que a pessoa pode usar entram na barra do celular; o resto fica em "Mais". */
const abasDoCelular = () => ABAS_CELULAR.map((n) => PAGINAS.find(([x]) => x === n)).filter(permitida).slice(0, 3);
const raiz = document.getElementById('raiz');
let conteudo; let limparPagina = null; let sessao = null; let geracao = 0;
/** Desliga o que a tela atual deixou ligado (relógios, câmera, atalhos) e invalida carregamentos em andamento. */
const encerrarPagina = () => { geracao++; document.dispatchEvent(new Event('pagina-saiu')); limparPagina?.(); limparPagina = null; };

export const rotaAtual = () => {
  const [, caminho = 'painel', consulta = ''] = /^#\/([a-z]+)(?:\?(.*))?$/.exec(location.hash) ?? [];
  return { nome: caminho, params: new URLSearchParams(consulta) };
};
export const ir = (destino) => {
  const h = `#/${destino}`;
  if (location.hash === h) desenharRota(); // repetir a mesma busca também redesenha
  else location.hash = h;
};

async function iniciar() {
  try { sessao = await api.get('/api/sessao'); } catch (e) { return limpar(raiz).append(blocoErro(e, iniciar)); }
  estado.csrf = sessao.csrf;
  estado.permissoes = new Set(sessao.usuario?.permissoes ?? []);
  estado.usuario = sessao.usuario ?? null;
  document.title = sessao.appName;
  if (!sessao.autenticado) return telaAcesso(raiz, sessao, async () => {
    estado.csrf = null; await iniciar();
    if (sessao?.autenticado && !sessao.usuario?.pendente) toast(`Olá, ${sessao.usuario.nome.split(' ')[0]}! Você entrou no sistema.`, 'ok', 3500);
  });
  if (sessao.usuario?.pendente) return telaPendente(raiz, sessao, { atualizar: iniciar, sair }); // criou a conta sozinha e o dono ainda não liberou
  montarShell();
  desenharRota();
}

function montarShell() {
  const liberadas = new Map(visiveis().map((p) => [p[0], p]));
  const navItens = GRUPOS_MENU.map(([titulo, nomes]) => {
    const itens = nomes.filter((n) => liberadas.has(n)).map((n) => { const [nome, rotulo, ic] = liberadas.get(n); return h('a', { class: 'item', href: `#/${nome}`, 'data-rota': nome }, icone(ic), rotulo); });
    return itens.length ? [h('p', { class: 'nav-grupo' }, titulo), itens] : null;
  });
  const u = sessao.usuario;
  const eu = h('a', { class: 'eu', href: '#/config', 'aria-label': `Minha conta: ${u.nome}` }, avatar(u.nome), h('span', { class: 'eu-txt' }, h('strong', null, u.nome), h('small', null, u.desenvolvedor ? 'Desenvolvedor' : u.dono ? 'Dono' : PAPEL[u.papel] ?? u.papel)));
  const busca = h('input', { type: 'search', class: 'busca', placeholder: 'Ler código, SKU ou endereço   ( / )', 'aria-label': 'Busca global', id: 'busca-global', autocomplete: 'off',
    onkeydown: (e) => { if (e.key === 'Enter' && e.target.value.trim()) { ir(`consulta?c=${encodeURIComponent(e.target.value.trim())}`); e.target.value = ''; e.target.blur(); } } });
  const maisAba = h('button', { 'data-rota': 'mais', onclick: abrirMais }, icone('dots'), 'Mais');
  const abasCel = abasDoCelular().map(([n, rotulo, ic]) => h('a', { href: `#/${n}`, 'data-rota': n }, icone(ic, 22), rotulo));
  const bipar = visiveis().some(([n]) => n === 'consulta') ? h('button', { class: 'tab-bipar', 'aria-label': 'Bipar com a câmera', onclick: biparAgora }, h('span', null, icone('scan', 26)), 'Bipar') : null;
  abasCel.splice(Math.ceil(abasCel.length / 2), 0, bipar);
  conteudo = h('main', { class: 'content', id: 'conteudo', tabindex: '-1' });
  limpar(raiz).append(
    h('a', { class: 'skip', href: '#conteudo', onclick: (e) => { e.preventDefault(); conteudo.focus(); } }, 'Ir para o conteúdo'),
    h('div', { class: 'app' },
      h('nav', { class: 'nav', 'aria-label': 'Principal' }, h('div', { class: 'brand' }, h('img', { class: 'logo', src: '/icone.svg', alt: '', width: 34, height: 34 }), h('div', { class: 'brand-txt' }, h('strong', null, sessao.appName.split(' ')[0]), h('small', null, sessao.appName.split(' ').slice(1).join(' ')))), navItens, h('span', { class: 'grow' }),
        h('a', { class: 'item', href: '#/design' }, icone('sun'), 'Design'), h('button', { class: 'btn fantasma', onclick: sair }, icone('logout'), 'Sair')),
      h('div', { class: 'main' }, h('div', { id: 'faixa-offline', class: 'offline', role: 'status', hidden: true }, 'Sem conexão. As alterações não serão salvas até a internet voltar.'),
        h('header', { class: 'topbar' }, h('div', { class: 'busca' }, busca), h('button', { class: 'btn icone fantasma', 'aria-label': 'Paleta de comandos (Ctrl+K)', onclick: paleta }, icone('search')),
          h('button', { class: 'btn icone fantasma', 'aria-label': 'Alternar tema', onclick: alternarTema }, icone('moon')), h('span', { class: 'grow' }), eu), conteudo)),
    h('nav', { class: 'tabbar', 'aria-label': 'Principal (celular)' }, abasCel.filter(Boolean), maisAba));
}

function marcarNav(nome) {
  const naBarra = abasDoCelular().map(([n]) => n);
  document.querySelectorAll('[data-rota]').forEach((a) => (a.dataset.rota === nome || (a.dataset.rota === 'mais' && !naBarra.includes(nome)) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
}

function desenharRota() {
  if (!conteudo) return;
  const { nome, params } = rotaAtual();
  encerrarPagina(); const esta = geracao;
  const pagina = PAGINAS.find(([n]) => n === nome) ?? PAGINAS[0];
  if (!permitida(pagina)) { marcarNav(''); limpar(conteudo).append(h('div', { class: 'vazio' }, icone('shield', 36), h('strong', null, 'Sem acesso a esta área'), h('p', null, 'Peça ao dono do sistema para liberar esta função para você.'), h('a', { class: 'btn', href: '#/painel' }, 'Voltar ao início'))); return; }
  marcarNav(pagina[0]);
  document.title = `${pagina[1]} · ${sessao.appName}`;
  document.querySelectorAll('.overlay').forEach((o) => o.remove()); // gaveta/modal da tela anterior não deve ficar por cima
  const render = async () => {
    limpar(conteudo).append(esqueleto(5));
    try {
      const mod = await pagina[3]();
      if (esta !== geracao) return;
      limpar(conteudo);
      const desligar = (await mod.renderizar(conteudo, { params, ir, sessao })) ?? null;
      if (esta !== geracao) desligar?.(); else limparPagina = desligar; // a pessoa já está em outra tela
    } catch (e) { if (esta === geracao) limpar(conteudo).append(blocoErro(e, render)); console.error(e); }
  };
  // sem transição do navegador: ela congelava a tela até os dados chegarem. A entrada animada é do CSS (.content > *).
  render();
  conteudo.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

async function sair() {
  encerrarPagina();
  try { await api.post('/api/logout'); } catch { /* sessão já encerrada */ }
  estado.csrf = null; await iniciar();
  toast('Você saiu do sistema.', 'info', 3000);
}

const TEMAS = ['escuro', 'claro', 'auto', 'contraste'];
const MAPA_TEMA = { escuro: 'dark', claro: 'light', auto: 'auto', contraste: 'contraste' };
export function definirTema(t) {
  document.documentElement.dataset.theme = MAPA_TEMA[t];
  try { localStorage.setItem('tema', t); } catch { /* sem armazenamento */ }
}
function alternarTema() {
  let atual = 'escuro'; try { atual = localStorage.getItem('tema') || 'escuro'; } catch { /* ignora */ }
  const prox = TEMAS[(TEMAS.indexOf(atual) + 1) % TEMAS.length];
  definirTema(prox); toast(`Tema: ${prox}`, 'info', 1500);
}

async function biparAgora() {
  const { abrirScanner } = await import('./scanner.js');
  abrirScanner({ titulo: 'Bipar produto, endereço ou lote', aoLer: (codigo) => { ir(`consulta?c=${encodeURIComponent(codigo)}`); } });
}

function abrirMais() {
  let m;
  const naBarra = abasDoCelular().map(([n]) => n);
  m = modal('Mais', h('div', { class: 'stack' }, visiveis().filter(([n]) => !naBarra.includes(n)).map(([n, r, ic]) => h('a', { class: 'btn', href: `#/${n}`, onclick: () => m.fechar() }, icone(ic), r)),
    h('button', { class: 'btn', onclick: () => { m.fechar(); alternarTema(); } }, icone('moon'), 'Alternar tema'), h('button', { class: 'btn', onclick: () => { m.fechar(); sair(); } }, icone('logout'), 'Sair')));
}

function paleta() {
  const comandos = [
    ...visiveis().map(([n, r, ic]) => ({ rotulo: `Ir para ${r}`, ic, acao: () => ir(n), atalho: '' })),
    ...(pode('vendas.registrar') ? [{ rotulo: 'Nova venda (balcão)', ic: 'cart', acao: () => ir('balcao') }] : []),
    { rotulo: 'Novo produto', ic: 'plus', acao: () => ir('produtos?novo=1'), atalho: 'N', perm: 'produtos.editar' },
    { perm: 'estoque.operar', rotulo: 'Receber mercadoria', ic: 'download', acao: () => ir('estoque?op=receber') },
    { perm: 'estoque.ver', rotulo: 'Ver estoque por produto', ic: 'layers', acao: () => ir('estoque?op=produtos') },
    { perm: 'estoque.operar', rotulo: 'Transferir / guardar', ic: 'arrows', acao: () => ir('estoque?op=transferir') },
    { perm: 'contagem.operar', rotulo: 'Nova contagem de estoque', ic: 'clipboard', acao: () => ir('contagem?novo=1') },
    { perm: 'enderecos.gerenciar', rotulo: 'Criar endereços em massa', ic: 'map', acao: () => ir('enderecos?massa=1') },
    { perm: 'etiquetas.imprimir', rotulo: 'Imprimir etiquetas', ic: 'printer', acao: () => ir('etiquetas') },
    { rotulo: 'Alternar tema', ic: 'moon', acao: alternarTema },
    { rotulo: 'Atalhos de teclado', ic: 'list', acao: atalhos, atalho: '?' },
    { rotulo: 'Sair', ic: 'logout', acao: sair },
  ].filter((c) => pode(c.perm)); // só o que a pessoa consegue fazer
  const entradaP = h('input', { type: 'text', placeholder: 'Digite um comando ou leia um código…', 'aria-label': 'Comando', autocomplete: 'off', autofocus: true });
  const lista = h('div', { class: 'paleta', role: 'listbox' });
  let sel = 0; let vis = [];
  let m;
  const pintar = () => {
    const t = entradaP.value.trim().toLowerCase();
    vis = comandos.filter((c) => c.rotulo.toLowerCase().includes(t));
    if (t) vis.unshift({ rotulo: `Buscar “${entradaP.value.trim()}”`, ic: 'search', acao: () => ir(`consulta?c=${encodeURIComponent(entradaP.value.trim())}`) });
    sel = Math.min(sel, Math.max(0, vis.length - 1));
    limpar(lista).append(...vis.slice(0, 9).map((c, i) => h('button', { class: 'item', role: 'option', 'aria-selected': i === sel, onclick: () => { m.fechar(); c.acao(); } }, h('span', { class: 'row' }, icone(c.ic, 18), c.rotulo), c.atalho && h('span', { class: 'atalho' }, c.atalho))));
  };
  entradaP.addEventListener('input', () => { sel = 0; pintar(); });
  entradaP.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, Math.min(vis.length, 9) - 1); pintar(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); pintar(); }
    if (e.key === 'Enter' && vis[sel]) { e.preventDefault(); m.fechar(); vis[sel].acao(); }
  });
  m = modal('Paleta de comandos', h('div', { class: 'stack' }, entradaP, lista));
  pintar();
}

function atalhos() {
  const linha = (t, d) => h('div', null, h('span', null, d), h('span', { class: 'atalho' }, t));
  modal('Atalhos de teclado', h('div', { class: 'lista' }, linha('Ctrl/⌘ + K', 'Paleta de comandos'), linha('/', 'Ir para a busca global'), linha('G depois I', 'Início'), linha('G depois V', 'Balcão (vender)'), linha('F2', 'Receber pagamento (no balcão)'), linha('G depois L', 'Clientes'), linha('G depois X', 'Expedição'), linha('G depois U', 'Equipe em ação'), linha('G depois P', 'Produtos'),
    linha('G depois E', 'Estoque'), linha('G depois A', 'Endereços'), linha('G depois C', 'Contagem'), linha('G depois T', 'Etiquetas'), linha('G depois Q', 'Consulta'), linha('N', 'Novo (na tela atual)'), linha('?', 'Esta lista'), linha('Esc', 'Fechar gaveta/janela')));
}

const IR_PARA = { x: 'expedicao', u: 'atividade', v: 'balcao', l: 'clientes', b: 'codigos', m: 'integracoes', i: 'painel', p: 'produtos', e: 'estoque', a: 'enderecos', c: 'contagem', t: 'etiquetas', q: 'consulta', f: 'fornecedores' };
let esperandoG = 0;
document.addEventListener('keydown', (e) => {
  if (!sessao?.autenticado) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); paleta(); return; }
  const alvo = e.target;
  if (alvo.closest?.('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.overlay:not(.saindo)')) return;
  if (e.key === '/') { e.preventDefault(); document.getElementById('busca-global')?.focus(); }
  else if (e.key === '?') atalhos();
  else if (e.key.toLowerCase() === 'g') esperandoG = Date.now();
  else if (esperandoG && Date.now() - esperandoG < 1200 && IR_PARA[e.key.toLowerCase()]) { ir(IR_PARA[e.key.toLowerCase()]); esperandoG = 0; }
  else if (e.key.toLowerCase() === 'n') document.querySelector('[data-novo]')?.click();
});

// Sessão: enquanto a aba estiver aberta ela NÃO expira (dá para ficar horas bipando). A aba avisa o servidor que está viva a cada minuto,
// ao voltar do segundo plano e quando a internet volta. Fechou a aba ou o navegador: sem esses avisos o servidor encerra a sessão por
// inatividade (e o cookie de sessão some ao fechar o navegador), e é preciso entrar de novo.
/** Se em outra aba alguém saiu ou entrou com outra conta, esta tela recarrega: senão a próxima venda sairia no nome errado. */
const baterBatimento = () => {
  const antes = sessao;
  if (!antes?.autenticado) return;
  api.get('/api/sessao').then((s) => {
    if (sessao !== antes || (s.autenticado && s.usuario?.id === antes.usuario?.id)) return;
    sessao = null; encerrarPagina(); document.querySelectorAll('.overlay').forEach((o) => o.remove());
    toast(s.autenticado ? `Agora quem está usando é ${s.usuario.nome}.` : 'Sua sessão foi encerrada em outra janela.', 'aviso', 8000);
    iniciar();
  }).catch(() => {});
};
setInterval(baterBatimento, 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') baterBatimento(); });
window.addEventListener('online', baterBatimento);
window.addEventListener('pageshow', baterBatimento);

estado.aoExpirar = () => { if (sessao?.autenticado) { sessao = null; encerrarPagina(); document.querySelectorAll('.overlay').forEach((o) => o.remove()); toast('Sua sessão expirou. Entre novamente.', 'aviso', 8000); iniciar(); } };
// Confirmar uma ação sensível: com a senha OU, para quem entra só pelo e-mail, com um código enviado à caixa de entrada.
estado.aoReautenticar = () => new Promise((resolve) => {
  const s = h('input', { type: 'password', autocomplete: 'current-password', autofocus: true });
  const c = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', placeholder: '000000', class: 'codigo-6' });
  const erro = h('p', { class: 'erro', role: 'alert' });
  const aviso = h('p', { class: 'muted', role: 'status' });
  const campoSenha = campo('Senha', s); const campoCodigo = campo('Código enviado ao seu e-mail', c);
  campoCodigo.hidden = true;
  let m; let ok = false; let porCodigo = false;
  const podeCodigo = !!(sessao?.usuario?.email_verificado && sessao?.cadastro_disponivel);
  const mostrar = (codigo) => {
    porCodigo = codigo; campoSenha.hidden = codigo; campoCodigo.hidden = !codigo;
    trocarModo.textContent = codigo ? 'Prefiro usar a senha' : 'Receber um código por e-mail';
    (codigo ? c : s).focus();
  };
  const pedirCodigo = async () => {
    erro.textContent = ''; aviso.textContent = 'Enviando o código…'; mostrar(true);
    try { const r = await api.post('/api/reautenticar/codigo'); aviso.textContent = `Enviamos um código para ${r.email}.`; }
    catch (x) { aviso.textContent = ''; erro.textContent = x.message; if (x.code !== 'AGUARDE_REENVIO') mostrar(false); }
  };
  const trocarModo = h('button', { class: 'btn fantasma', type: 'button', hidden: !podeCodigo, onclick: () => {
    if (!porCodigo) return pedirCodigo();
    erro.textContent = ''; aviso.textContent = ''; mostrar(false);
  } }, 'Receber um código por e-mail');
  m = modal('Confirme que é você', h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    try { await api.post('/api/reautenticar', porCodigo ? { codigo: c.value.trim() } : { senha: s.value }); ok = true; m.fechar(); resolve(true); } catch (x) { erro.textContent = x.message; (porCodigo ? c : s).select(); }
  } }, h('p', { class: 'muted' }, 'Esta ação é sensível (ajuste de estoque, aprovação, equipe, dados da empresa). Confirme que é você.'), campoSenha, campoCodigo, aviso, erro,
  h('div', { class: 'row' }, h('button', { class: 'btn primario', type: 'submit' }, 'Confirmar'), h('button', { class: 'btn', type: 'button', onclick: () => { m.fechar(); resolve(false); } }, 'Cancelar')), trocarModo));
  const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!ok) resolve(false); } });
  obs.observe(document.body, { childList: true });
  if (podeCodigo && sessao.usuario.dono) pedirCodigo(); // donos e desenvolvedor entram só com e-mail: o código já vai, sem pedir senha
});

// Botões/abas marcados com data-requer somem para quem não tem a permissão (inclui gavetas e janelas abertas depois).
const aplicarRequer = (no) => { if (no.nodeType !== 1) return; if (no.dataset?.requer && !pode(no.dataset.requer)) return no.remove(); no.querySelectorAll?.('[data-requer]').forEach((e) => { if (!pode(e.dataset.requer)) e.remove(); }); };
new MutationObserver((ms) => ms.forEach((x) => x.addedNodes.forEach(aplicarRequer))).observe(document.body, { childList: true, subtree: true });

window.addEventListener('hashchange', desenharRota);
const faixaOffline = (semRede) => {
  const faixa = document.getElementById('faixa-offline'); if (faixa) faixa.hidden = !semRede;
  toast(semRede ? 'Sem conexão com a internet.' : 'Conexão restabelecida.', semRede ? 'aviso' : 'ok', 4000);
};
window.addEventListener('online', () => faixaOffline(false));
window.addEventListener('offline', () => faixaOffline(true));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
iniciar();
