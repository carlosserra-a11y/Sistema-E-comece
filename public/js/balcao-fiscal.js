// Nota fiscal no balcão: a aba "Nota fiscal" (credenciamento e configuração, só o dono) e o bloco de notas dentro de cada venda.
import { h, api, carregar, pode, icone, badge, tratar, toast, confirmar, ApiError } from './core.js';
import { formulario } from './form.js';
import { pedirDados } from './balcao-pagamento.js';

const MODELO = { NFCE: 'NFC-e', NFE: 'NF-e' };
const SITUACAO_NOTA = { PROCESSANDO: ['em processamento', 'aviso'], AUTORIZADA: ['autorizada', 'ok'], REJEITADA: ['rejeitada', 'erro'], CANCELADA: ['cancelada', 'erro'], ERRO: ['erro', 'erro'] };
const CSOSN = [['102', '102 — Simples Nacional, sem crédito (o mais comum)'], ['101', '101 — Simples Nacional, com crédito'], ['103', '103 — isento'], ['300', '300 — imune'], ['400', '400 — não tributada'], ['500', '500 — ICMS já cobrado por substituição tributária (ST)'], ['900', '900 — outros']];
const ORIGEM = [['0', '0 — Nacional'], ['1', '1 — Estrangeira, importação direta'], ['2', '2 — Estrangeira, comprada no mercado interno'], ['3', '3 — Nacional, mais de 40% importado'], ['5', '5 — Nacional, até 40% importado'], ['6', '6 — Estrangeira sem similar nacional'], ['7', '7 — Estrangeira sem similar, comprada no mercado interno'], ['8', '8 — Nacional, mais de 70% importado']];

const CAMPOS = (c) => [
  ['ambiente', 'Ambiente', 'select', { opcoes: [['HOMOLOGACAO', 'Homologação (teste, sem valor fiscal)'], ['PRODUCAO', 'Produção (nota de verdade)']], padrao: 'HOMOLOGACAO' }],
  ['token_homologacao', 'Chave da Focus NFe — homologação', 'texto', { max: 200, ajuda: c.tem_token_homologacao ? 'Já cadastrada. Deixe em branco para manter.' : 'Copie no painel da Focus NFe.' }],
  ['token_producao', 'Chave da Focus NFe — produção', 'texto', { max: 200, ajuda: c.tem_token_producao ? 'Já cadastrada. Deixe em branco para manter.' : 'Só é preciso para emitir de verdade.' }],
  ['cfop_padrao', 'CFOP padrão', 'texto', { max: 4, inputmode: 'numeric', ajuda: '5102 = venda de mercadoria comprada de terceiros. 5405 = ICMS já cobrado (ST). Cada produto pode ter o seu.' }],
  ['csosn_padrao', 'CSOSN padrão', 'select', { opcoes: CSOSN, padrao: '102' }],
  ['origem_padrao', 'Origem padrão da mercadoria', 'select', { opcoes: ORIGEM, padrao: '0' }],
  ['certificado_validade', 'Validade do certificado digital', 'data'],
  ['certificado_ok', 'Certificado digital A1 enviado à Focus NFe', 'check'],
  ['credenciado_ok', 'Credenciamento na SEFAZ-AP concluído', 'check'],
  ['csc_ok', 'CSC cadastrado na Focus NFe', 'check'],
  ['emitir_automatico', 'Emitir a NFC-e sozinho ao finalizar cada venda', 'check'],
  ['anotacoes', 'Anotações (contador, protocolo do credenciamento…)', 'area', { max: 500 }],
];

const PASSOS = [
  ['Certificado digital A1 (e-CNPJ) da empresa', 'Comprado numa certificadora. É um arquivo .pfx com senha e vale 1 ano. Sem ele nenhuma nota pode ser assinada.'],
  ['Credenciamento na SEFAZ-AP', 'No portal da Secretaria da Fazenda do Amapá, com o certificado, a empresa pede autorização para emitir NFC-e (nota de balcão) e NF-e. Normalmente é o contador quem faz. O sistema não consegue fazer isso por você.'],
  ['CSC e ID do CSC', 'Código de segurança que a SEFAZ-AP gera para a NFC-e. Sem ele a SEFAZ recusa a nota.'],
  ['Conta na Focus NFe', 'Cadastre a empresa, envie o certificado e o CSC e copie a chave de acesso (uma para homologação e outra para produção). Cole as chaves aqui embaixo.'],
  ['Teste e virada para produção', 'Com o ambiente em Homologação, emita uma nota numa venda de teste. Quando autorizar, troque para Produção.'],
];

// Reforma tributária: o sistema ainda não envia IBS/CBS (a Focus NFe não publicou os campos do Simples Nacional).
const INICIO_IBS_CBS = '2027-03-01';

function avisoIbsCbs() {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Belem' }).format(new Date());
  const valendo = hoje >= INICIO_IBS_CBS;
  return h('section', { class: 'card stack' }, h('h3', null, 'Reforma tributária: IBS e CBS'),
    h('p', { class: valendo ? 'perigo-txt' : 'aviso-txt' }, `O sistema ainda NÃO envia IBS e CBS na nota. Pelas fontes consultadas em dezembro de 2026, o Simples Nacional ${valendo ? 'é obrigado a informá-los desde' : 'passa a ser obrigado a informá-los a partir de'} 01/03/2027.`),
    h('p', { class: 'muted' }, 'Confirme a data com o contador e pergunte à Focus NFe quando os campos do Simples Nacional estarão disponíveis na API. Depois disso o sistema precisa ser atualizado.'));
}

/** Aba "Nota fiscal": passo a passo do credenciamento, configuração e o que ainda falta cadastrar. */
export function abaFiscal(el) {
  const ler = () => carregar(el, () => Promise.all([api.get('/api/fiscal/config'), api.get('/api/fiscal/pendencias')]), ([config, pend]) => el.append(...desenhar(config, pend, ler)));
  ler();
}

function desenhar(config, pend, recarregar) {
  const f = formulario(CAMPOS(config), config, async (v) => {
    if (v.ambiente === 'PRODUCAO' && config.ambiente !== 'PRODUCAO' && !await confirmar('Passar para produção?', 'As notas emitidas passam a valer de verdade perante a SEFAZ e geram imposto. Confirme só depois de testar em homologação.', { rotulo: 'Passar para produção' })) return;
    try { await api.put('/api/fiscal/config', v); toast('Configuração da nota fiscal salva.', 'ok'); recarregar(); }
    catch (e) { if (e instanceof ApiError && e.campos) f.erros(e.campos); tratar(e); }
  });
  for (const k of ['token_homologacao', 'token_producao']) { f.refs[k].input.type = 'password'; f.refs[k].input.autocomplete = 'new-password'; }

  const faltas = [];
  if (pend.empresa_sem_cnpj) faltas.push(h('li', null, 'Falta o CNPJ da empresa. ', h('a', { href: '#/empresa' }, 'Preencher')));
  if (pend.empresa_sem_ie) faltas.push(h('li', null, 'Falta a inscrição estadual da empresa. ', h('a', { href: '#/empresa' }, 'Preencher')));
  const semNcm = pend.produtos_sem_ncm;
  return [
    h('section', { class: 'card stack' }, h('h2', null, 'Nota fiscal (NFC-e e NF-e)'),
      h('p', { class: 'muted' }, 'A nota é emitida pela Focus NFe, que fala com a SEFAZ. Só o dono vê esta aba. O sistema envia os dados da venda e guarda o resultado de cada nota.'),
      h('ol', { class: 'guia-passos' }, PASSOS.map(([t, d]) => h('li', null, h('strong', null, t), h('span', { class: 'muted' }, ` ${d}`)))),
      h('a', { class: 'btn', href: 'https://focusnfe.com.br', target: '_blank', rel: 'noopener noreferrer' }, 'Abrir o site da Focus NFe')),
    avisoIbsCbs(),
    h('section', { class: 'card stack' }, h('h3', null, 'O que ainda falta cadastrar'),
      faltas.length || semNcm.length ? [
        faltas.length ? h('ul', { class: 'stack' }, faltas) : null,
        semNcm.length ? [h('p', { class: 'aviso-txt' }, `${semNcm.length} produto(s) sem NCM. A nota recusa venda de produto sem NCM.`),
          h('ul', { class: 'stack' }, semNcm.slice(0, 15).map((p) => h('li', null, h('a', { href: `#/produtos?abrir=${p.id}` }, `${p.sku} — ${p.nome}`)))), semNcm.length > 15 ? h('p', { class: 'muted' }, `…e mais ${semNcm.length - 15}.`) : null] : null,
      ] : h('p', { class: 'ok-txt' }, '✓ Empresa e produtos com os dados fiscais básicos.')),
    h('section', { class: 'card stack' }, h('h3', null, 'Configuração'), h('p', { class: 'muted' }, 'Marque as etapas conforme forem concluídas: o sistema não consegue conferir o que foi feito na SEFAZ. Salvar pede uma confirmação sua.'), f.el),
  ];
}

const permiteEmitir = () => pode('vendas.registrar,vendas.gerenciar,vendas.cancelar');

/** Notas da venda e os botões para emitir, consultar e cancelar. Devolve null se não há nada a mostrar; `.atualizar()` relê a venda. */
export function blocoNota(v) {
  if (v.status !== 'CONCLUIDA' && !v.notas?.length) return null;
  let notas = v.notas ?? []; let fiscal = null; let ocupado = false;
  const raiz = h('section', { class: 'card stack', 'aria-label': 'Nota fiscal' });

  const reler = async () => { notas = (await api.get(`/api/vendas/${v.id}`)).notas ?? []; };
  const executar = async (acao) => {
    if (ocupado) return;
    ocupado = true; desenhar();
    try { await acao(); await reler(); } catch (e) { tratar(e); } finally { ocupado = false; desenhar(); }
  };
  const emitir = (modelo) => executar(async () => {
    const n = await api.post(`/api/vendas/${v.id}/nota`, { modelo });
    if (n.status === 'AUTORIZADA') toast(`${MODELO[modelo]} autorizada ✓ Abra o DANFE para imprimir.`, 'ok', 6000);
    else if (n.status === 'PROCESSANDO') toast('Nota enviada: a SEFAZ ainda está processando. Toque em "Consultar" daqui a pouco.', 'aviso', 6000);
    else toast(`Nota não autorizada: ${n.mensagem ?? 'veja o motivo na venda.'}`, 'erro', 8000);
  });
  const consultar = (n) => executar(async () => { const r = await api.post(`/api/notas/${n.id}/consultar`); toast(`Nota ${SITUACAO_NOTA[r.status]?.[0] ?? r.status}.`, r.status === 'AUTORIZADA' ? 'ok' : 'aviso'); });
  const cancelar = (n) => pedirDados(`Cancelar a ${MODELO[n.modelo]} nº ${n.numero ?? ''}?`, 'A justificativa vai para a SEFAZ. A NFC-e só pode ser cancelada em até 30 minutos depois de autorizada (NF-e: 24 horas). Pede uma confirmação sua.',
    [['justificativa', 'Justificativa (pelo menos 15 letras)', 'texto']], 'Cancelar nota', async (d) => { await api.post(`/api/notas/${n.id}/cancelar`, { justificativa: d.justificativa }); toast('Nota cancelada.', 'aviso'); await reler(); desenhar(); });

  function desenhar() {
    raiz.replaceChildren();
    const ativa = notas.some((n) => n.status === 'AUTORIZADA' || n.status === 'PROCESSANDO');
    const homolog = notas.some((n) => n.ambiente === 'HOMOLOGACAO') || fiscal?.ambiente === 'HOMOLOGACAO';
    const podeEmitir = v.status === 'CONCLUIDA' && !ativa && !v.devolucoes?.length && fiscal?.configurado && permiteEmitir();
    if (!notas.length && !podeEmitir) {
      raiz.hidden = !(fiscal && !fiscal.configurado && pode('vendas.configurar') && v.status === 'CONCLUIDA');
      if (!raiz.hidden) raiz.append(h('p', { class: 'muted' }, 'Nota fiscal ainda não configurada. ', h('a', { href: '#/balcao?aba=fiscal' }, 'Configurar')));
      return;
    }
    raiz.hidden = false;
    raiz.append(h('div', { class: 'row' }, h('h3', { class: 'grow' }, 'Nota fiscal'), homolog ? badge('homologação: sem valor fiscal', 'aviso') : null));
    for (const n of notas) {
      const [rotulo, tom] = SITUACAO_NOTA[n.status] ?? [n.status, 'aviso'];
      raiz.append(h('div', { class: 'stack' },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${MODELO[n.modelo]}${n.numero ? ` nº ${n.numero}` : ''}${n.serie ? ` · série ${n.serie}` : ''}`), badge(rotulo, tom)),
        n.mensagem && n.status !== 'AUTORIZADA' ? h('small', { class: n.status === 'PROCESSANDO' ? 'muted' : 'perigo-txt' }, n.mensagem) : null,
        n.chave ? h('small', { class: 'muted mono quebra' }, n.chave) : null,
        h('div', { class: 'row' },
          n.status === 'AUTORIZADA' && n.danfe_url ? h('a', { class: 'btn primario', href: n.danfe_url, target: '_blank', rel: 'noopener noreferrer' }, icone('printer', 18), 'Abrir DANFE') : null,
          n.status === 'AUTORIZADA' && n.xml_url ? h('a', { class: 'btn', href: n.xml_url, target: '_blank', rel: 'noopener noreferrer' }, 'XML') : null,
          n.status === 'PROCESSANDO' && permiteEmitir() ? h('button', { class: 'btn', type: 'button', disabled: ocupado, onclick: () => consultar(n) }, icone('refresh', 18), 'Consultar') : null,
          n.status === 'AUTORIZADA' && pode('vendas.cancelar') ? h('button', { class: 'btn perigo', type: 'button', disabled: ocupado, onclick: () => cancelar(n) }, 'Cancelar nota') : null)));
    }
    if (v.devolucoes?.length && notas.some((n) => n.status === 'AUTORIZADA')) raiz.append(h('p', { class: 'aviso-txt' }, 'Esta venda teve devolução, mas a nota continua valendo pelo total. Peça ao contador a nota de devolução.'));
    if (podeEmitir) raiz.append(h('div', { class: 'row' }, h('button', { class: 'btn primario', type: 'button', disabled: ocupado, onclick: () => emitir('NFCE') }, 'Emitir NFC-e'), h('button', { class: 'btn', type: 'button', disabled: ocupado, onclick: () => emitir('NFE') }, 'Emitir NF-e (com dados do cliente)')));
  }

  raiz.atualizar = async () => { try { await reler(); } catch { /* mantém o que já está na tela */ } desenhar(); };
  desenhar();
  if (v.status === 'CONCLUIDA' && permiteEmitir()) api.get('/api/fiscal/status').then((s) => { fiscal = s; desenhar(); }).catch(() => {});
  return raiz;
}

/** Depois de finalizar a venda: se o dono ligou a emissão automática, emite a NFC-e e avisa. Falha vira aviso, nunca trava o balcão. */
export async function emitirSeAutomatico(vendaId) {
  try {
    const s = await api.get('/api/fiscal/status');
    if (!s.configurado || !s.emitir_automatico) return false;
    const n = await api.post(`/api/vendas/${vendaId}/nota`, { modelo: 'NFCE' });
    if (n.status === 'AUTORIZADA') toast('NFC-e autorizada ✓ Abra o DANFE para imprimir.', 'ok', 6000);
    else if (n.status === 'PROCESSANDO') toast('NFC-e enviada: a SEFAZ ainda está processando.', 'aviso', 6000);
    else toast(`NFC-e não autorizada: ${n.mensagem ?? 'veja o motivo na venda.'}`, 'erro', 8000);
    return true;
  } catch (e) { toast(`Nota fiscal não emitida: ${e.message ?? 'tente de novo na venda.'}`, 'aviso', 8000); return false; }
}
