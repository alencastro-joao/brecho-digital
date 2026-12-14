// Jogos de ajuda: os jogadores ajudam a cadastrar as peças da esteira. Não
// têm menu nem botão próprio: abrem pela missão de jogo do mural de Tarefas
// (js/mural.js), tocando no post-it, e é ela que paga as fichas.
//
//   Avaliar    a peça aparece; arrastar para a direita é "gostei", para a
//              esquerda "não gostei"; "tanto faz" vale meio. A média dos votos sugere a raridade.
//   Ajustar    encaixar a peça no corpo (arrastar e mudar o tamanho).
//   Preencher  dizer o tipo, a cor e a marca da peça.
//
// Quem conta as ajudas e segura o limite do dia é o servidor
// (nuvem/lambda/ajudas.py): ajuda aceita anda a missão; passou do limite
// (`semPremio`), não anda.

import { CONFIG, CATEGORIAS, ORDEM_CATEGORIAS, CORES, ancoraPadrao } from './config.js';
import { rotuloCategoria } from './catalog.js';
import * as db from './db.js';
import { tocar } from './sons.js';
import { abrirTrocas } from './tarefas.js';
import { svgAvatar } from './avatar.js';
import { ancoraNoMolde } from './proporcao.js';
import { el, $, clamp, toast } from './util.js';
import { ico, emo } from './icones.js';
import { alcaMover } from './alcamover.js';
import { barrasPosicao } from './barrapos.js';
import { irPara, voltar } from './router.js';
import { missaoDeJogo, contarJogo, textoDoJogo, caberNoQueTem } from './mural.js';

const JOGOS = [
  { id: 'avaliar', nome: 'Avaliar', icone: 'coracao-cheio', cor: 'var(--board)' },
  { id: 'ajustar', nome: 'Ajustar', icone: 'mover', cor: 'var(--inventario)' },
  { id: 'preencher', nome: 'Preencher', icone: 'editar', cor: 'var(--tarefas)' },
];
export const JOGO = Object.fromEntries(JOGOS.map(j => [j.id, j]));

let estado = null;        // resposta de GET /api/ajudas (a cota de cada jogo)
let itens = [];           // as fotos da esteira que o admin mandou para os jogos
let votar = new Set();    // ids que ainda precisam de votos de raridade (Avaliar)
let faltam = {};          // id → entradas que ainda não fecharam (ajudas.py, pendencias)
let jogo = null;          // o jogo da missão
let peca = null;          // peça na tela
let enviando = false;
let aCaminho = 0;          // ajudas enviadas que o servidor ainda não respondeu (a barra já as mostra)
let pendente = null;      // Avaliar: último voto, ainda não enviado ({ peca, voto }), para poder voltar

async function chamar(rota, corpo) {
  const r = await fetch(rota, {
    method: corpo ? 'POST' : 'GET',
    credentials: 'include',
    headers: corpo ? { 'Content-Type': 'application/json' } : undefined,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 409) throw new Error(dados.erro || 'HTTP ' + r.status);
  return dados;
}

export function montarAjudas() {
  // Saiu do jogo por qualquer caminho (barra, voltar do aparelho): o último
  // voto do Avaliar ainda guardado vai, para a missão contar.
  window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/ajudas')) soltarPendente(); });
  // Voltar leva de novo ao mural; a missão guarda o que já foi feito.
  $('#mg-voltar').addEventListener('click', () => { soltarPendente(); jogo = null; voltar('tarefas'); });
  // Tocar nas fichas abre as mesmas Trocas de Tarefas.
  $('#mg-fichas').addEventListener('click', () => abrirTrocas(renderFichas));
}

export async function aoEntrarNasAjudas() {
  const m = missaoDeJogo();
  if (!m) { irPara('tarefas'); return; }
  jogo = m.jogo;
  const j = JOGO[jogo];
  $('#mg-titulo').textContent = j.nome;
  $('#mg-titulo-ico').replaceChildren(ico(j.icone));
  $('#mg-titulo-ico').style.setProperty('--cor', j.cor);
  renderFichas();
  renderCota();
  $('#mg-palco').replaceChildren(el('p', { class: 'mg-vazio' }, 'Carregando…'));
  try {
    const r = await chamar('/api/ajudas');
    estado = r.jogos;
    itens = r.itens || [];
    faltam = r.faltam || {};
    votar = new Set(r.votar || []);
  } catch {
    estado = null;
    $('#mg-palco').replaceChildren(el('p', { class: 'mg-vazio' },
      'Os jogos precisam de internet e da sua conta. Tente de novo daqui a pouco.'));
    return;
  }
  // A meta da missão desce até o que dá para fazer hoje (ou troca de jogo).
  livresCache = null;
  if (caberNoQueTem(ajudasLivres()) && missaoDeJogo()?.jogo !== jogo) return aoEntrarNasAjudas();
  if (jogo) proxima();
}

const renderFichas = () => $('#mg-fichas').replaceChildren(
  el('span', { class: 'ficha-moeda', 'aria-hidden': 'true' }), el('b', {}, String(db.fichas())));

// A barra da missão, no molde dos pedidos de Tarefas: enche até a meta. O
// voto do Avaliar ainda guardado (pendente) já aparece.
function renderCota() {
  const m = missaoDeJogo();
  if (!m || m.jogo !== jogo) return $('#mg-cota').replaceChildren();
  const feito = Math.min(m.meta, m.feito + (pendente ? 1 : 0) + aCaminho);
  const pronta = feito >= m.meta;
  $('#mg-cota').replaceChildren(el('div', { class: 'mg-progresso' + (pronta ? ' ganhou' : '') },
    el('span', { class: 'mg-progresso-ico' }, el('span', { class: 'ficha-moeda', 'aria-hidden': 'true' })),
    el('div', { class: 'mg-progresso-info' },
      el('strong', {}, pronta ? `Missão feita! Resgate +${m.fichas} no mural` : `${textoDoJogo(m)} · +${m.fichas}`),
      el('div', { class: 'mg-progresso-barra' }, el('span', { style: { width: (feito / m.meta * 100) + '%' } }))),
    el('small', {}, `${feito}/${m.meta}`)));
}

// O que cada jogo responde. Peça sem nada em `faltam` ainda não recebeu ajuda.
const ENTRADAS_DO_JOGO = { avaliar: ['raridade'], ajustar: ['ajuste'], preencher: ['cat', 'cor', 'marca'] };
const TUDO = ['ajuste', 'cat', 'cor', 'marca'];
const falta = (it, entrada) => (faltam[it.id] ?? TUDO).includes(entrada);
// Ordem (foco do João): Preencher → Ajustar → Avaliar. A peça só passa para o
// próximo quando o anterior fechou, e o que fechou não volta.
const faltaNoJogo = (it, j = jogo) => {
  const preenchendo = ENTRADAS_DO_JOGO.preencher.some(e => falta(it, e));
  if (j === 'preencher') return preenchendo;
  // Fila do Ajustar (João, 23/11/2026): a peça entra assim que tem tipo e cor
  // fechados; a marca não trava. Fechou o ajuste, ela sai da fila.
  if (j === 'ajustar') return !falta(it, 'cat') && !falta(it, 'cor') && falta(it, 'ajuste');
  return !preenchendo && !falta(it, 'ajuste') && votar.has(it.id);
};

// Peças que ainda dá para ajudar em cada jogo (as que a pessoa não fez e que
// não fecharam o que o jogo pergunta).
const candidatas = (j) => {
  const feitas = new Set(estado[j].pecas);
  return itens.filter(i => !feitas.has(i.id) && faltaNoJogo(i, j) && (j !== 'ajustar' || CATEGORIAS[i.cat]));
};

// Quantas ajudas ainda cabem em cada jogo hoje: as peças que faltam (no
// Preencher, os campos) e o limite do dia do servidor.
function ajudasLivres() {
  const livres = {};
  for (const j of Object.keys(estado)) {
    const cands = candidatas(j);
    const n = j === 'preencher' ? cands.reduce((t, i) => t + ENTRADAS_DO_JOGO.preencher.filter(e => falta(i, e)).length, 0) : cands.length;
    const cota = Math.max(0, (estado[j].limite ?? Infinity) - (estado[j].feitas ?? 0));
    livres[j] = Math.min(n, j === 'preencher' ? cota * 3 : cota);
  }
  return livres;
}

// Para o mural (João, 14/12/2026): quantas ajudas a pessoa tem livres agora em
// cada jogo, lendo o servidor. Guarda 1 min para não chamar a cada render.
let livresCache = null;
export async function ajudasLivresAgora() {
  if (livresCache && Date.now() - livresCache.em < 60000) return livresCache.livres;
  const r = await chamar('/api/ajudas');
  // Conta com os dados novos sem bagunçar o jogo que estiver aberto.
  const salvo = { estado, itens, faltam, votar };
  estado = r.jogos; itens = r.itens || []; faltam = r.faltam || {}; votar = new Set(r.votar || []);
  const livres = ajudasLivres();
  ({ estado, itens, faltam, votar } = salvo);
  livresCache = { em: Date.now(), livres };
  return livres;
}

// A próxima peça: as mais novas primeiro, pulando as que a pessoa já ajudou
// e as que já fecharam o que este jogo pergunta.
// Pré-carregamento: a próxima peça já é sorteada e a imagem baixa enquanto a
// pessoa responde a atual (guardamos o Image para o navegador não descartar).
let seguinte = null;
let precarga = null;
function escolherPeca() {
  // Só o Ajustar precisa da categoria (é dela o lugar padrão no corpo).
  const cands = candidatas(jogo);
  if (seguinte && cands.includes(seguinte)) { const s = seguinte; seguinte = null; return s; }
  seguinte = null;
  cands.sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')));
  // Entre as 10 mais novas, uma qualquer: duas pessoas ao mesmo tempo não
  // ficam votando sempre na mesma.
  return cands[Math.floor(Math.random() * Math.min(10, cands.length))] || null;
}

function proxima() {
  // Peça nova começa do topo (o Preencher é comprido e a pessoa desceu para enviar).
  for (let n = $('#mg-palco'); n; n = n.parentElement) if (n.scrollTop) n.scrollTop = 0;
  window.scrollTo(0, 0);
  // O Avaliar leva a barra para baixo do cartão; os outros a querem no topo.
  $('#mg-palco').before($('#mg-cota'));
  renderCota();
  peca = escolherPeca();
  if (!peca) {
    return $('#mg-palco').replaceChildren(el('p', { class: 'mg-vazio' },
      'Não tem peça nova para este jogo agora. Volte mais tarde!'));
  }
  ({ avaliar: jogoAvaliar, ajustar: jogoAjustar, preencher: jogoPreencher })[jogo]();
  precarregarProxima();
}

function precarregarProxima() {
  const outras = candidatas(jogo).filter(i => i.id !== peca.id);
  seguinte = outras.length ? outras[Math.floor(Math.random() * Math.min(10, outras.length))] : null;
  if (seguinte?.src) { precarga = new Image(); precarga.src = seguinte.src; }
}

async function enviar(corpo) {
  if (enviando) return;
  enviando = true;
  await gravar(jogo, peca, corpo);
  enviando = false;
  proxima();
}

// O voto do Avaliar fica guardado até o próximo (ou até sair do jogo): assim
// "Voltar" desfaz sem precisar apagar nada no servidor.
function soltarPendente() {
  if (!pendente) return;
  const { peca: p, voto } = pendente;
  pendente = null;
  gravar('avaliar', p, { voto }).then(() => { if (jogo === 'avaliar') renderCota(); });
}

async function gravar(jogo, peca, corpo) {
  aCaminho += 1;
  try {
    const r = await chamar('/api/ajudas/' + jogo, { peca: peca.id, ...corpo });
    const s = estado[jogo];
    Object.assign(s, { feitas: r.feitas, limite: r.limite, vira: r.vira });
    if ((r.ok || r.motivo === 'repetida') && !s.pecas.includes(peca.id)) s.pecas.push(peca.id);
    if (r.ok && !r.semPremio) {
      // No Preencher, cada campo respondido conta.
      const n = jogo === 'preencher' ? ['cat', 'cor', 'marca'].filter(k => corpo[k]).length : 1;
      const antes = missaoDeJogo();
      const faltava = antes && antes.jogo === jogo && antes.feito < antes.meta;
      contarJogo(jogo, n);
      const m = missaoDeJogo();
      if (faltava && m.feito >= m.meta) { tocar('missao'); toast('Missão feita! Resgate no mural.', 'rare'); }
      else tocar('xp');
    }
  } catch (e) {
    toast(`Não deu para enviar: ${e.message}`, 'aviso');
  } finally {
    aCaminho -= 1;
  }
}

const nomeDaPeca = (it) => (it.nome || (CATEGORIAS[it.cat] ? rotuloCategoria(it.cat) : 'peça')).toLowerCase();
const imagem = (it, classe) => el('img', { class: classe, src: it.src, alt: nomeDaPeca(it), draggable: 'false' });

// ------------------------------- Avaliar ----------------------------------
function jogoAvaliar() {
  const carta = el('div', { class: 'mg-carta' }, imagem(peca, 'mg-carta-img'),
    el('span', { class: 'mg-selo mg-selo-nao' }, 'Não'),
    el('span', { class: 'mg-selo mg-selo-sim' }, 'Gostei'));
  // voto: 'sim' (direita), 'nao' (esquerda) ou 'meh' (tanto faz: cai para baixo).
  const votar = (voto) => {
    carta.classList.add({ sim: 'sai-dir', nao: 'sai-esq', meh: 'sai-baixo' }[voto]);
    tocar({ sim: 'coracao', nao: 'naocurti', meh: 'escolha' }[voto]);
    soltarPendente();
    pendente = { peca, voto };
    estado.avaliar.pecas.push(peca.id);     // some da fila enquanto espera
    // O voto que fecha a missão vai na hora: senão a missão ficaria um voto
    // atrás até o próximo (ou até sair do jogo).
    const m = missaoDeJogo();
    if (m?.jogo === 'avaliar' && m.feito + aCaminho + 1 >= m.meta) soltarPendente();
    setTimeout(proxima, 220);
  };
  const desfazer = () => {
    if (!pendente) return;
    tocar('desfazer');
    const s = estado.avaliar;
    s.pecas = s.pecas.filter(id => id !== pendente.peca.id);
    peca = pendente.peca;
    pendente = null;
    jogoAvaliar();
  };

  let ini = null;
  carta.addEventListener('pointerdown', (e) => { ini = e.clientX; carta.setPointerCapture(e.pointerId); carta.classList.add('arrastando'); });
  carta.addEventListener('pointermove', (e) => {
    if (ini === null) return;
    const dx = e.clientX - ini;
    carta.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
    carta.style.setProperty('--sim', clamp(dx / 120, 0, 1));
    carta.style.setProperty('--nao', clamp(-dx / 120, 0, 1));
  });
  const soltar = (e) => {
    if (ini === null) return;
    const dx = e.clientX - ini;
    ini = null;
    carta.classList.remove('arrastando');
    if (Math.abs(dx) > 100) return votar(dx > 0 ? 'sim' : 'nao');
    carta.style.transform = '';
    carta.style.setProperty('--sim', 0);
    carta.style.setProperty('--nao', 0);
  };
  carta.addEventListener('pointerup', soltar);
  carta.addEventListener('pointercancel', soltar);

  $('#mg-palco').replaceChildren(
    // Avaliar é só votar: sem texto, sem nota escrita.
    el('p', { class: 'mg-dica mg-dica-forte' }, 'Você gostou da peça? É só votar, ',
      el('b', {}, 'não precisa escrever nada'), ': arraste para o lado ou toque num botão.'),
    el('div', { class: 'mg-mesa' }, carta),
    $('#mg-cota'),
    el('div', { class: 'mg-botoes mg-botoes-voto' },
      el('button', { type: 'button', class: 'mg-voto mg-voto-nao', onclick: () => votar('nao'), title: 'Não curti', 'aria-label': 'Não curti' }, ico('x')),
      el('button', { type: 'button', class: 'mg-voto mg-voto-meh', onclick: () => votar('meh'), title: 'Tanto faz', 'aria-label': 'Tanto faz' }, ico('menos')),
      el('button', { type: 'button', class: 'mg-voto mg-voto-sim', onclick: () => votar('sim'), title: 'Gostei', 'aria-label': 'Gostei' }, ico('coracao-cheio'))),
    el('button', { type: 'button', class: 'mg-desfazer', disabled: !pendente, onclick: desfazer },
      ico('desfazer'), 'Voltar o último voto'));
}

// ------------------------------- Ajustar ----------------------------------
// A peça começa no lugar padrão da categoria, um pouco torta de propósito,
// para ninguém só apertar "pronto". A medida vai no molde, como no editor.
function jogoAjustar() {
  const p = ancoraPadrao(peca.cat);
  const { nos, posicionar } = montarAjuste(peca, {
    medida: {
      x: p.x + (Math.random() - 0.5) * 80,
      y: p.y + (Math.random() - 0.5) * 120,
      w: p.w * (0.75 + Math.random() * 0.5),
      rot: 0,
    },
    dica: `Arraste a peça (${nomeDaPeca(peca)}) pela alça até o lugar certo.`,
    aoPronto: (ancora) => enviar({ ancora }),
  });
  $('#mg-palco').replaceChildren(...nos);
  posicionar();
}

// O palco do ajuste: o corpo, a peça com a alça, a barra do tamanho, as de
// posição e o girar. Exportado: o envio de roupa do jogador (enviar.js) usa
// o mesmo. `peca` precisa de cat, src, w e h; `aoPronto` recebe a medida já
// no molde ({x, y, w, rot}). Chame `posicionar` depois de pôr os nós na tela.
// `corte` (caixa em 0–1 sobre a foto, como na esteira): mostra só o recorte.
export function montarAjuste(peca, { medida, dica, botao = 'Pronto, ficou certo', aoPronto, corte = null }) {
  const c = corte && corte.w > 0 && corte.h > 0 ? corte : { x: 0, y: 0, w: 1, h: 1 };
  const prop = peca.w && peca.h ? (peca.w * c.w) / (peca.h * c.h) : 1;
  const img = imagem(peca, '');
  if (corte) {
    Object.assign(img.style, { position: 'absolute', maxWidth: 'none', objectFit: 'fill',
      width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${-c.x / c.w * 100}%`, top: `${-c.y / c.h * 100}%` });
  }
  const no = el('div', { class: 'mg-peca' + (corte ? ' cortada' : '') }, img);
  const palco = el('div', { class: 'mg-corpo' });
  const boneco = el('div', { class: 'mg-boneco' });
  boneco.innerHTML = svgAvatar();
  palco.append(boneco, no);

  // Como no Stylist: a barra em pé do tamanho ao lado do corpo e a alça de
  // quatro setas perto da peça, para o dedo não tapar o que se encaixa.
  const faixa = el('input', { type: 'range', min: '20', max: '600', 'aria-label': 'Tamanho da peça' });
  const tamanho = (w) => { medida.w = clamp(w, 20, 600); posicionar(); };
  // Girar de 5 em 5 graus, até 45 para cada lado.
  const girar = (g) => { medida.rot = clamp(medida.rot + g, -45, 45); posicionar(); };
  const alca = alcaMover(palco, (e) => pegar(e));
  // E as barras de posição do Stylist: em pé sobe e desce, deitada vai para os lados.
  const colunaY = el('div', { class: 'mg-pos-y' });
  const linhaX = el('div', { class: 'mg-pos-x' });
  const barras = barrasPosicao({
    paiX: linhaX, paiY: colunaY,
    faixaX: [0, CONFIG.STAGE_W], faixaY: [0, CONFIG.STAGE_H],
    ler: () => medida,
    mudar: ({ x, y }) => { medida.x = x; medida.y = y; posicionar(); },
  });
  function posicionar() {
    no.style.left = (medida.x / CONFIG.STAGE_W * 100) + '%';
    no.style.top = (medida.y / CONFIG.STAGE_H * 100) + '%';
    no.style.width = (medida.w / CONFIG.STAGE_W * 100) + '%';
    no.style.height = (medida.w / prop / CONFIG.STAGE_H * 100) + '%';
    no.style.transform = `translate(-50%, -50%) rotate(${medida.rot}deg)`;
    faixa.value = Math.round(medida.w);
    alca.colocar([no]);
    barras?.atualizar();
  }

  let ini = null;
  function pegar(e) {
    ini = { x: e.clientX, y: e.clientY, mx: medida.x, my: medida.y };
    const mover = (ev) => {
      const r = palco.getBoundingClientRect();
      medida.x = clamp(ini.mx + (ev.clientX - ini.x) / r.width * CONFIG.STAGE_W, 0, CONFIG.STAGE_W);
      medida.y = clamp(ini.my + (ev.clientY - ini.y) / r.height * CONFIG.STAGE_H, 0, CONFIG.STAGE_H);
      posicionar();
    };
    const soltar = () => {
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
      window.removeEventListener('pointercancel', soltar);
    };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
    window.addEventListener('pointercancel', soltar);
  }
  no.addEventListener('pointerdown', (e) => { e.preventDefault(); pegar(e); });
  palco.addEventListener('wheel', (e) => {
    e.preventDefault();
    tamanho(medida.w * (e.deltaY < 0 ? 1.05 : 0.95));
  }, { passive: false });
  faixa.addEventListener('input', () => tamanho(Number(faixa.value)));

  const nos = [
    el('div', { class: 'mg-ajuste' },
      el('div', { class: 'mg-palco-corpo' }, palco),
      colunaY,
      el('div', { class: 'mg-tam' },
        el('button', { type: 'button', title: 'Aumentar', onclick: () => tamanho(medida.w * 1.06) }, '+'),
        faixa,
        el('button', { type: 'button', title: 'Diminuir', onclick: () => tamanho(medida.w * 0.94) }, '−')),
      linhaX,
      el('div', { class: 'mg-girar' },
        el('button', { type: 'button', title: 'Girar para a esquerda', onclick: () => girar(-5) }, ico('girar-esq')),
        el('button', { type: 'button', title: 'Girar para a direita', class: 'mg-girar-dir', onclick: () => girar(5) }, ico('girar-esq')))),
    el('p', { class: 'mg-dica' }, dica),
    el('div', { class: 'mg-botoes-voto' },
      el('button', { type: 'button', class: 'mg-voto mg-voto-sim', onclick: () => {
        const m = ancoraNoMolde(CATEGORIAS[peca.cat].regiao, medida);
        aoPronto({ x: m.x, y: m.y, w: m.w, rot: medida.rot });
      } }, ico('ok'), botao)),
  ];
  return { nos, posicionar };
}

// ------------------------------ Preencher ---------------------------------
function jogoPreencher() {
  let cor = '';
  let cat = '';
  // O tipo da peça: um bloco pérola por categoria, com o ícone e o nome.
  const tipos = el('div', { class: 'mg-tipos' });
  const renderTipos = () => tipos.replaceChildren(...ORDEM_CATEGORIAS.map(c => el('button', {
    type: 'button', class: 'mg-tipo' + (c === cat ? ' ativa' : ''),
    onclick: () => { cat = cat === c ? '' : c; renderTipos(); },
  }, emo(CATEGORIAS[c].icone), el('span', {}, CATEGORIAS[c].nome))));
  renderTipos();
  const nomeCor = el('small', {}, 'escolha uma');
  const campoMarca = el('input', { class: 'mg-marca', type: 'text', maxlength: '40',
    placeholder: 'Escreva a marca', autocomplete: 'off' });
  const cores = el('div', { class: 'mg-cores' });
  const renderCores = () => {
    cores.replaceChildren(...CORES.map(c => el('button', {
      type: 'button', class: 'mg-cor' + (c.nome === cor ? ' ativa' : '') + (c.hex === 'estampa' ? ' estampa' : ''),
      title: c.nome, 'aria-label': c.nome,
      style: c.hex === 'estampa' ? {} : { '--cor': c.hex },
      onclick: () => { cor = cor === c.nome ? '' : c.nome; renderCores(); },
    })));
    nomeCor.textContent = cor || 'escolha uma';
  };
  renderCores();
  // As marcas mais usadas no jogo viram atalhos: um toque preenche o campo.
  const atalhos = el('div', { class: 'mg-marcas' }, ...db.marcasOrdenadas().slice(0, 8).map(m =>
    el('button', { type: 'button', class: 'mg-marca-chip', onclick: () => { campoMarca.value = m.nome; } }, m.nome)));

  // Só pergunta o que ainda não fechou: o tipo, a cor ou a marca já decididos somem.
  $('#mg-palco').replaceChildren(...[
    el('div', { class: 'mg-mesa' }, el('div', { class: 'mg-carta mg-carta-baixa' }, imagem(peca, 'mg-carta-img'))),
    falta(peca, 'cat') ? el('div', { class: 'mg-bloco' },
      el('div', { class: 'mg-bloco-topo' }, el('strong', {}, 'Tipo de peça'), el('small', {}, 'o que é?')),
      tipos) : null,
    falta(peca, 'cor') ? el('div', { class: 'mg-bloco' },
      el('div', { class: 'mg-bloco-topo' }, el('strong', {}, 'Cor principal'), nomeCor),
      cores) : null,
    falta(peca, 'marca') ? el('div', { class: 'mg-bloco' },
      el('div', { class: 'mg-bloco-topo' }, el('strong', {}, 'Marca'), el('small', {}, 'se souber')),
      campoMarca, atalhos) : null,
    el('div', { class: 'mg-botoes-voto' },
      el('button', { type: 'button', class: 'mg-voto', onclick: () => {
        tocar('janela'); estado[jogo].pecas.push(peca.id); proxima();
      } }, ico('seta-dir'), 'Pular'),
      el('button', { type: 'button', class: 'mg-voto mg-voto-sim', onclick: () => {
        if (!cat && !cor && !campoMarca.value.trim()) return toast('Escolha o tipo, a cor ou a marca.', 'aviso');
        enviar({ cat, cor, marca: campoMarca.value.trim() });
      } }, ico('ok'), 'Enviar'))].filter(Boolean));
}
