// Mural de Tarefas: missões em post-its que chegam de tempos em tempos (regras
// em MURAL, config.js). Cada missão tem um nível (o prêmio), um prazo e, às
// vezes, um alvo sorteado do acervo — uma cor, um tipo ou os dois. A tela
// avisa o que aconteceu com contar() e contarJogo(); quem desenha é tarefas.js.
//
// state.mural = {
//   missoes: [{ uid, id, nivel, meta, feito, alvo: { cor?, cat? }, dourada, chegou, vence, pega? }],
//   proxima: ms da próxima chegada,
//   jogo: { jogo, meta, feito, fichas, pega? } | null,   // a missão de jogo
//   jogoVolta: ms em que a próxima missão de jogo chega,
// }

import { MURAL, BAUS, TROCAS, migrarCategoria } from './config.js';
import { catalogo, itensDaLoja, item as pecaDoCatalogo } from './catalog.js';
import * as db from './db.js';
import { temAmigoParaTrocar } from './pessoas.js';
import { postitDoEvento, postitGarantido, contarNoPostit, premiarPostit, textoDoPostit, modeloDoEvento } from './eventos.js';

const HORA = 3600e3;
export const VAGAS_MAX = MURAL.vagas - 1;     // uma vaga do mural é sempre a da missão de jogo
// Quantos post-its de missão o nível atual já libera (MURAL.liberacao).
export const vagasDoNivel = (n = db.nivel()) =>
  Math.min(VAGAS_MAX, MURAL.liberacao.reduce((v, [nv, q]) => n >= nv ? q : v, 1));
// Nível que libera o próximo post-it (null se já liberou todos).
export const proximoNivelDeVaga = (n = db.nivel()) => (MURAL.liberacao.find(([nv]) => nv > n) || [null])[0];
const MODELO = new Map(MURAL.missoes.map(m => [m.id, m]));
export const modeloDe = (m) => MODELO.get(m.id);

// --- Português: o nome do tipo e a cor concordando com ele -----------------
const TIPOS = {
  shoes: ['sapato', 'sapatos', 'm'], pants: ['calça', 'calças', 'f'], shorts: ['bermuda', 'bermudas', 'f'],
  skirts: ['saia', 'saias', 'f'], dresses: ['vestido', 'vestidos', 'm'], shirts: ['camisa', 'camisas', 'f'],
  coats: ['casaco', 'casacos', 'm'], cropped: ['top', 'tops', 'm'], watches: ['relógio', 'relógios', 'm'],
  bracelets: ['pulseira', 'pulseiras', 'f'], necklaces: ['colar', 'colares', 'm'], glasses: ['óculos', 'óculos', 'm'],
  hats: ['chapéu', 'chapéus', 'm'], bags: ['bolsa', 'bolsas', 'f'], belts: ['cinto', 'cintos', 'm'],
};
const SEM_PLURAL = new Set(['cinza', 'bege', 'rosa', 'laranja']);
function cor(nome, genero = 'f', plural = false) {
  let c = nome.toLowerCase();
  if (c.endsWith('o')) c = c.slice(0, -1) + (genero === 'f' ? 'a' : 'o');
  if (!plural || SEM_PLURAL.has(c)) return c;
  if (c.endsWith('l')) return c.slice(0, -1) + 'is';       // azul → azuis
  if (c.endsWith('m')) return c.slice(0, -1) + 'ns';       // marrom → marrons
  return c + 's';
}
// "1 peça azul", "2 calças", "um casaco preto"
function coisa(alvo, n, { artigo = false } = {}) {
  const [um, varios, g] = alvo.cat ? TIPOS[alvo.cat] ?? ['peça', 'peças', 'f'] : ['peça', 'peças', 'f'];
  const nome = n > 1 ? varios : um;
  const qtd = artigo ? (g === 'f' ? 'uma' : 'um') : String(n);
  return [qtd, nome, alvo.cor ? cor(alvo.cor, g, n > 1) : null].filter(Boolean).join(' ');
}

export function textoDa(m) {
  if (m.evento) return textoDoPostit(m);
  const md = modeloDe(m);
  if (!md) return '';
  const a = m.alvo || {};
  switch (md.evento) {
    case 'congelar': return 'Congelar uma peça na vitrine';
    case 'repor': return 'Repor a loja';
    case 'favoritar': return 'Favoritar uma peça';
    case 'curtir': return `Curtir ${m.meta} posts`;
    case 'trocar': return md.filtro ? `Trocar ${coisa(a, 1, { artigo: true })} com um amigo` : 'Fazer uma troca com um amigo';
    case 'garimpar': return md.raridade ? 'Garimpar 1 peça épica' : `Garimpar ${coisa(a, m.meta)}`;
    case 'publicar': return `Publicar ${m.onde === 'colagem' ? 'uma colagem' : 'um look'} com ${coisa(a, 1, { artigo: true })}`;
    case 'look': return md.mesma ? `Publicar um look com ${m.meta} peças da mesma cor` : `Publicar um look com ${coisa(a, 1, { artigo: true })}`;
    case 'colagem': return md.mesma ? `Publicar uma colagem com ${m.meta} peças da mesma cor` : `Publicar uma colagem com ${coisa(a, 1, { artigo: true })}`;
    default: return '';
  }
}

// Onde se cumpre cada missão: tocar no post-it leva para lá.
export function telaDa(m) {
  const md = m.evento ? modeloDoEvento(m) : modeloDe(m);
  const ev = md?.evento === 'publicar' ? m.onde || 'look' : md?.evento;
  return { curtir: 'social', trocar: 'trocar', garimpar: 'vitrine', congelar: 'vitrine', repor: 'vitrine', favoritar: 'closet', look: 'stylist', colagem: 'board' }[ev] || null;
}

export const NOMES_JOGO = { avaliar: 'Avaliar', ajustar: 'Ajustar', preencher: 'Preencher' };
// Os post-its de jogo só sorteiam Ajustar e Preencher (João, 23/11/2026); o Avaliar saiu.
const JOGOS_ATIVOS = ['ajustar', 'preencher'];
export const textoDoJogo = (j) => j.jogo === 'preencher'
  ? `Preencher ${j.meta} campos` : `${NOMES_JOGO[j.jogo]} ${j.meta} peças`;

// --- Sorteio ---------------------------------------------------------------
const umDe = (lista) => lista[Math.floor(Math.random() * lista.length)];
function porChance(pesos) {
  const total = Object.values(pesos).reduce((t, p) => t + p, 0);
  let r = Math.random() * total;
  for (const [k, p] of Object.entries(pesos)) if ((r -= p) < 0) return k;
  return Object.keys(pesos)[0];
}

// Peças do acervo com cor e tipo: o alvo sai delas, então sempre existe.
const pecasComAlvo = () => itensDaLoja().filter(i => i.cor && TIPOS[migrarCategoria(i.cat)]);

function alvoPara(md) {
  if (!md.filtro) return {};
  const p = umDe(pecasComAlvo());
  if (!p) return null;
  const alvo = {};
  if (md.filtro.includes('cor')) alvo.cor = p.cor;
  if (md.filtro.includes('cat')) alvo.cat = migrarCategoria(p.cat);
  return alvo;
}

// A missão de troca só sai para quem já pode trocar e tem um amigo que também
// pode (chegou no nível da troca); senão seria um post-it impossível.
const podeTerMissaoDeTroca = () => db.nivel() >= TROCAS.nivel && temAmigoParaTrocar() === true;
// Já se sabe que não dá (leu os amigos e nenhum pode, ou desfez a amizade):
// o post-it de troca que já estava no mural e não foi feito sai.
const semComQuemTrocar = () => db.nivel() < TROCAS.nivel || temAmigoParaTrocar() === false;
const ehDeTroca = (m) => !m.evento && MURAL.missoes.find(md => md.id === m.id)?.evento === 'trocar';

function novaMissao(chegou, ocupadas) {
  // Data comemorativa: às vezes o post-it é do evento (eventos.js).
  const doEvento = postitDoEvento(ocupadas);
  if (doEvento) {
    return { uid: chegou.toString(36) + Math.random().toString(36).slice(2, 5), ...doEvento,
             chegou, vence: chegou + MURAL.duraHoras * HORA };
  }
  const nivel = porChance(Object.fromEntries(Object.entries(MURAL.niveis).map(([k, n]) => [k, n.chance])));
  // Sem repetir o que já está no mural (mesmo modelo e mesmo alvo).
  for (let tentativa = 0; tentativa < 12; tentativa++) {
    const md = umDe(MURAL.missoes.filter(m => m.nivel === nivel && (m.evento !== 'trocar' || podeTerMissaoDeTroca())));
    const alvo = alvoPara(md);
    if (!alvo) continue;
    const chave = md.id + JSON.stringify(alvo);
    if (ocupadas.has(chave)) continue;
    return {
      uid: chegou.toString(36) + Math.random().toString(36).slice(2, 5),
      id: md.id, nivel, meta: md.meta, feito: 0, alvo,
      // 'publicar' sorteia onde: look ou colagem.
      ...(md.evento === 'publicar' ? { onde: umDe(['look', 'colagem']) } : {}),
      dourada: Math.random() * 100 < MURAL.dourada,
      chegou, vence: chegou + MURAL.duraHoras * HORA,
    };
  }
  return null;
}

const fichasDoJogo = (jogo, meta) =>
  Math.max(1, Math.round(meta / MURAL.jogos[jogo].cada * MURAL.jogos[jogo].fichas)) + (MURAL.jogos.extra || 0);

function novoJogo(jogos = JOGOS_ATIVOS) {
  // Sorteio com peso: preencher e ajustar saem bem mais que o avaliar.
  const total = jogos.reduce((t, j) => t + (MURAL.jogos[j].peso ?? 1), 0);
  let ponto = Math.random() * total;
  const jogo = jogos.find(j => (ponto -= (MURAL.jogos[j].peso ?? 1)) < 0) || jogos[jogos.length - 1];
  const meta = umDe(MURAL.jogos[jogo].metas);
  return { jogo, meta, feito: 0, fichas: fichasDoJogo(jogo, meta) };
}

// Os jogos só têm as peças que o admin mandou da esteira. A meta mostrada no
// mural nunca desce ao abrir a tarefa (fica a maior, a do post-it). Só se o
// jogo não tem nada para fazer e ainda não começou é que troca por outro que
// tenha, já com a meta do novo sorteio. Devolve se mudou.
export function caberNoQueTem(livres) {
  const j = mural().jogo;
  if (!j || j.feito > 0 || j.feito >= j.meta) return false;
  if ((livres[j.jogo] ?? 0) > 0) return false;
  const outros = JOGOS_ATIVOS.filter(k => (livres[k] ?? 0) > 0);
  if (!outros.length) return false;
  mural().jogo = novoJogo(outros);
  db.salvar();
  return true;
}

// O post-it de jogo no mural (João, 14/12/2026): a meta é no máximo o que a
// pessoa tem livre agora; com menos de MURAL.jogos.minimo livres, o jogo não
// aparece (troca por outro que tenha, ou some até a próxima volta).
export function ajustarAoQueTem(livres, agora = Date.now()) {
  const mu = mural();
  const j = mu.jogo;
  if (!j || j.feito > 0) return false;
  const min = MURAL.jogos.minimo ?? 5;
  const da = (k) => (livres[k] ?? 0) >= min;
  let novo = j;
  if (!da(j.jogo)) {
    const outros = JOGOS_ATIVOS.filter(da);
    if (!outros.length) {
      mu.jogo = null;
      mu.jogoVolta = agora + MURAL.jogos.esperaHoras * HORA;
      db.salvar();
      return true;
    }
    novo = novoJogo(outros);
  }
  const meta = Math.min(novo.meta, livres[novo.jogo]);
  if (novo === j && meta === j.meta) return false;
  mu.jogo = { ...novo, meta, fichas: fichasDoJogo(novo.jogo, meta) };
  db.salvar();
  return true;
}

// --- Estado ----------------------------------------------------------------
function mural() {
  if (!db.state.mural) {
    // Conta nova (ou save de antes do mural): o mural já nasce com as missões
    // das últimas horas, como se estivesse aberto.
    db.state.mural = { missoes: [], proxima: Date.now() - 2 * MURAL.cadaHoras * HORA, jogo: null, jogoVolta: 0 };
  }
  return db.state.mural;
}

const chaveDe = (m) => m.evento ? `${m.evento}:${m.id}` : m.id + JSON.stringify(m.alvo || {});
export const completa = (m) => m.feito >= m.meta;

// Põe o mural em dia: tira as vencidas (as feitas esperam o resgate), faz
// chegar as missões das horas que passaram e a de jogo, se for a hora.
// Devolve se mudou algo (quem chamou grava).
export function atualizar(agora = Date.now()) {
  const mu = mural();
  let mudou = false;
  const antes = mu.missoes.length;
  mu.missoes = mu.missoes.filter(m => m.vence > agora || (completa(m) && !m.pega));
  mu.missoes = mu.missoes.filter(m => !m.pega);
  if (semComQuemTrocar()) mu.missoes = mu.missoes.filter(m => completa(m) || !ehDeTroca(m));
  if (mu.missoes.length !== antes) mudou = true;
  if (!catalogo.itens.length) return mudou;          // sem acervo ainda não dá para sortear alvo
  // Quem ficou dias fora não vê a fila inteira: só chega o que ainda não venceu.
  mu.proxima = Math.max(mu.proxima, agora - MURAL.duraHoras * HORA);
  while (mu.proxima <= agora) {
    if (mu.missoes.length < vagasDoNivel()) {
      const m = novaMissao(mu.proxima, new Set(mu.missoes.map(chaveDe)));
      if (m && m.vence > agora) mu.missoes.push(m);
    }
    mu.proxima += MURAL.cadaHoras * HORA;
    mudou = true;
  }
  // O post-it garantido do evento: entra na primeira vaga livre.
  if (mu.missoes.length < vagasDoNivel()) {
    const ev = postitGarantido(new Set(mu.missoes.map(chaveDe)), mu.missoes.some(m => m.evento));
    if (ev) {
      mu.missoes.push({ uid: agora.toString(36) + Math.random().toString(36).slice(2, 5), ...ev,
                        chegou: agora, vence: agora + MURAL.duraHoras * HORA });
      mudou = true;
    }
  }
  // Missão de Avaliar que ficou no save e ainda não foi feita vira outra; a feita espera o resgate.
  if (mu.jogo?.jogo === 'avaliar' && mu.jogo.feito < mu.jogo.meta) { mu.jogo = novoJogo(); mudou = true; }
  if (!mu.jogo && agora >= mu.jogoVolta) { mu.jogo = novoJogo(); mudou = true; }
  return mudou;
}

export const missoes = () => { atualizar(); return mural().missoes; };
export const proximaChegada = () => mural().proxima;
export const missaoDeJogo = () => { atualizar(); return mural().jogo; };
export const voltaDoJogo = () => mural().jogoVolta;
export const prontas = () => missoes().filter(m => completa(m) && !m.pega).length
  + (missaoDeJogo() && mural().jogo.feito >= mural().jogo.meta ? 1 : 0);

// --- Progresso -------------------------------------------------------------
const pecaCombina = (p, alvo) => !!p
  && (!alvo.cor || p.cor === alvo.cor)
  && (!alvo.cat || migrarCategoria(p.cat) === alvo.cat);

// O maior grupo de peças com a mesma cor.
function maiorGrupoDeCor(pecas) {
  const n = {};
  for (const p of pecas) if (p.cor) n[p.cor] = (n[p.cor] || 0) + 1;
  return Math.max(0, ...Object.values(n));
}

// evento: 'curtir'; 'garimpar' com { peca, raridade }; 'look' ou 'colagem'
// com { ids } (as peças do post). Não grava: quem chamou já grava.
export function contar(evento, { peca = null, raridade = null, ids = [] } = {}) {
  atualizar();
  const pecas = ids.map(id => pecaDoCatalogo(id)).filter(Boolean);
  for (const m of mural().missoes) {
    if (completa(m) || m.vence <= Date.now()) continue;
    if (m.evento) {
      contarNoPostit(m, evento, { peca, raridade, pecas });
      m.feito = Math.min(m.feito, m.meta);
      continue;
    }
    const md = modeloDe(m);
    if (!md) continue;
    if (['curtir', 'congelar', 'repor', 'favoritar'].includes(md.evento) && evento === md.evento) m.feito += 1;
    else if (md.evento === 'garimpar' && evento === 'garimpar') {
      const ok = md.raridade ? ['epic', 'legendary'].includes(raridade) : pecaCombina(peca, m.alvo);
      if (ok) m.feito += 1;
    } else if (md.evento === evento || (md.evento === 'publicar' && evento === (m.onde || evento))) {
      if (md.mesma) m.feito = Math.max(m.feito, Math.min(m.meta, maiorGrupoDeCor(pecas)));
      else if (pecas.some(p => pecaCombina(p, m.alvo))) m.feito = m.meta;
    }
    m.feito = Math.min(m.feito, m.meta);
  }
}

// Ajudas aceitas num jogo (no Preencher, os campos respondidos).
export function contarJogo(jogo, n = 1) {
  const j = mural().jogo;
  if (!j || j.jogo !== jogo || j.feito >= j.meta) return;
  j.feito = Math.min(j.meta, j.feito + n);
  db.salvar();
}

// --- Resgate ---------------------------------------------------------------
// Devolve { fichas, bau } do que pagou, ou null.
export function resgatar(uid) {
  const m = mural().missoes.find(x => x.uid === uid);
  if (!m || !completa(m) || m.pega) return null;
  if (m.evento) {
    // Post-it de evento: sem fichas; o baú do evento e, às vezes, a roupinha.
    m.pega = true;
    const r = premiarPostit(m);
    mural().missoes = mural().missoes.filter(x => x !== m);
    db.salvar();
    return { fichas: 0, ...r };
  }
  const n = MURAL.niveis[m.nivel];
  m.pega = true;
  db.ganharFicha(n.fichas);
  if (m.dourada) db.guardarBau(n.bau, 'mural', 'Missão dourada');
  mural().missoes = mural().missoes.filter(x => x !== m);
  db.salvar();
  return { fichas: n.fichas, bau: m.dourada ? BAUS[n.bau].nome : null };
}

export function resgatarJogo() {
  const mu = mural();
  const j = mu.jogo;
  if (!j || j.feito < j.meta) return null;
  db.ganharFicha(j.fichas);
  mu.jogo = null;
  mu.jogoVolta = Date.now() + MURAL.jogos.esperaHoras * HORA;
  db.salvar();
  return { fichas: j.fichas };
}
