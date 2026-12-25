// Boot: entra na conta, carrega o catálogo, monta as telas e liga o roteador.
//
// A ordem importa e é esta: primeiro saber quem é (auth), depois abrir o save
// dessa pessoa (db.iniciarEstado), e só então montar tela alguma. Montar antes
// seria desenhar o guarda-roupa de ninguém — e, pior, gravar por cima do save
// de quem entrar depois.

import { tratarAssinaturaAntiga } from './assinaturas.js';
import './cssinteiro.js';  // antes de tudo: CSS velho ou cortado no celular recarrega
import './icones.js';   // troca os <i data-i>/<i data-e> do HTML antes de tudo
import { ADMIN, BAUS, aplicarPapel, liberarPraca } from './config.js';
import * as auth from './auth.js';
import { pedirConta, voltaDoGoogle } from './telaauth.js';
import { carregarCatalogo, catalogo } from './catalog.js';
import * as db from './db.js';
import { carregarEstoque, numerarAntigas } from './estoque.js';
import { darPresente } from './presente.js';
import { montarNPC, falarDe } from './npc.js';
import { iniciarRouter, onEnter, irPara, viewAtual, paramAtual } from './router.js';
import { aoPuxar } from './puxar.js';
import { montarVitrine, aoEntrarNaVitrine, atualizarBadge, precarregarVitrine } from './vitrine.js';
import { montarCloset, aoEntrarNoCloset } from './closet.js';
import { montarStylist, aoEntrarNoStylist, rascunhoDoStylist, retomarStylist } from './stylist.js';
import { montarBoard, aoEntrarNoBoard, rascunhoDaColagem, retomarColagem } from './board.js';
import * as retomada from './retomar.js';
import { aoEntrarNoSocial } from './social.js';
import { montarUsuario, aoEntrarNoUsuario } from './usuario.js';
import { montarTarefas, aoEntrarNasTarefas } from './tarefas.js';
import { montarColecoes, aoEntrarNasColecoes } from './colecoes.js';
import { montarBaus, aoEntrarNosBaus } from './baus.js';
import { montarAjudas, aoEntrarNasAjudas } from './ajudas.js';
import { montarAdmin, aoEntrarNoAdmin } from './admin.js';
import { montarPraca, aoEntrarNaPraca } from './praca.js';
import { montarPerfil, aoEntrarNoPerfil } from './perfil.js';
import { montarPaineis } from './paineis.js';
import { montarPaleta } from './paleta.js';
import { montarEditar } from './editar.js';
import { montarConexoes } from './conexoes.js';
import { montarBusca, montarBuscaNoFeed } from './busca.js';
import { sincronizarSocial, agendarPerfil } from './pessoas.js';
import { montarPersonagem, aoEntrarNoPersonagem } from './personagem.js';
import { montarVestiario, aoEntrarNoVestiario } from './vestiario.js';
import { montarNivel } from './nivel.js';
import { montarAvisos, avisarPresente } from './avisos.js';
import { montarTrocas } from './trocas.js';
import { montarNotificacoes } from './notificacoes.js';
import { temPecasDoEvento } from './eventos.js';
import { montarTutorial, comecar as comecarIntro, pediuTutorialNaUrl } from './tutorial.js';
import { lembrarDeInstalar } from './instalar.js';
import { toast } from './util.js';
import { PROPORCAO_EM_TESTE, CORPO_EM_TESTE } from './proporcao.js';
import { carregarCorpoDesenhado } from './avatar.js';

const AVISO_DE_CONFLITO = 'bd:aviso-conflito';

// A abertura do index.html (#splash): fica na frente até a vitrine estar
// montada; some com um fade e volta só se a tela de entrada passou na frente.
function splash(mostrar) {
  const tela = document.getElementById('splash');
  if (!tela) return;
  tela.classList.toggle('saindo', !mostrar);
}

// Quem está logado, segundo o servidor — ou a tela de entrada até estar.
// O cookie de sessão dura 30 dias: na maioria das aberturas isto não mostra
// tela nenhuma, só devolve a conta e o app abre direto na vitrine.
async function entrar() {
  let conta = null;
  let aviso = '';
  let nova = false;               // a conta nasceu agora, nesta abertura
  const google = voltaDoGoogle(); // voltou agora do login com Google?
  try {
    conta = await auth.carregarSessao();
  } catch (e) {
    aviso = e.message;      // servidor de pé mas reclamando: a tela mostra
  }
  if (conta && google?.nova) nova = true;
  if (!conta && google?.erro) aviso = aviso || google.erro;
  if (!conta) {
    splash(false);          // a tela de entrada aparece por cima de nada
    ({ conta, nova } = await pedirConta({ aviso }));
    splash(true);           // e a abertura volta enquanto o resto carrega
  }

  aplicarPapel(conta.papel);      // o modo administrador vem da conta, não da URL
  // A Praça ainda está em teste: o botão do meio da barra só aparece a quem pode (config.js).
  document.querySelector('.sidebar-btn.praca').hidden = !liberarPraca(conta);
  db.iniciarEstado(conta);        // daqui para baixo, db.state é o save dela
  tratarAssinaturaAntiga();
  document.getElementById('app').hidden = false;
  return { conta, nova };
}

// As telas montadas no boot (iniciar) já podem ser redesenhadas no lugar de
// uma recarga quando o save muda em outro aparelho (db.onConflito).
let telasMontadas = false;

// O save de outro aparelho entrou no lugar do daqui sem recarregar a página.
// Quem escuta db.onChange (nível, sino, tarefas, baús...) já se refez quando o
// db trocou o save. O resto: a cor do site, a loja (como num dia novo, e sem as
// posições arrastadas na tela do outro aparelho, como faz a abertura) e a tela
// aberta, que entra de novo e se refaz do db.state. As outras telas se refazem
// do mesmo jeito quando a pessoa entrar nelas (os aoEntrar... do roteador).
function redesenharComOSaveNovo() {
  db.esquecerPecas(catalogo.removidas);   // o que a abertura faz com o save que leu
  numerarAntigas(db.state.inventario).then(n => { if (n) db.salvar(); });
  montarPaleta();
  db.virarODiaSeNecessario();
  db.limparPosicoes();
  montarVitrine();
  atualizarBadge();
  const view = viewAtual();
  if (db.ferramentaLiberada(view)) irPara(view, paramAtual());
  else irPara('vitrine');
}

// O presente de boas-vindas aparece no tutorial, que a conta nova sempre
// começa: um baú para abrir, com as peças da mesma cor na frente
// (anunciarPresente em js/tutorial.js). Aqui fica só a fala do dono da loja.
function anunciarPresente(ganhas) {
  if (!ganhas.length) return;
  falarDe('presente', { tempo: 9000 });
}

async function iniciar() {
  // Boneco de teste (?proporcao=...): uma etiqueta fixa para ninguém achar que
  // é o boneco de todo mundo.
  if (PROPORCAO_EM_TESTE) {
    const tag = document.createElement('div');
    tag.textContent = `Proporção em teste: ${PROPORCAO_EM_TESTE} (sair: ?proporcao=artista)`;
    tag.style.cssText = 'position:fixed;left:50%;bottom:calc(10px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:9999;padding:4px 12px;border-radius:999px;background:#1c2530;color:#fff;font:600 12px system-ui;pointer-events:none;opacity:.85';
    document.body.append(tag);
  }
  // O corpo desenhado (js/corpo-artista.js + assets/corpo/) baixa junto com o
  // login, e não antes dele: só as telas precisam dele, lá embaixo.
  const corpo = CORPO_EM_TESTE
    ? import(`./corpo-${CORPO_EM_TESTE}.js`)
      .then(m => carregarCorpoDesenhado(m.default))
      .catch(err => console.warn('corpo de teste não carregou', err))
    : null;
  const { conta, nova } = await entrar();
  montarPaleta();                 // a cor do site é a do save de quem entrou

  // Os dois em paralelo porque nenhum depende do outro, e os dois precisam
  // estar prontos antes de montar tela alguma: o catálogo para desenhar as
  // peças, o save da nuvem para saber *quais* peças. Sincronizar depois de
  // montar seria desenhar o guarda-roupa errado e corrigir na frente da pessoa.
  // O save mudou em outro aparelho enquanto esta aba estava aberta: o db já
  // trouxe o de lá (db.state agora é ele). Com as telas montadas, redesenha sem
  // recarregar a página (recarregar é a abertura inteira de novo, segundos de
  // cabide): ver redesenharComOSaveNovo. Antes disso, no tutorial, com janela
  // aberta ou se o redesenho falhar, recarrega como sempre foi, que é o jeito
  // garantido de nenhuma tela ficar com o guarda-roupa velho. O aviso atravessa
  // a recarga pelo sessionStorage.
  db.onConflito(({ perdeu }) => {
    if (telasMontadas && !db.introAtiva() && !document.querySelector('.intro')
        && !document.body.classList.contains('com-modal')) {
      try {
        redesenharComOSaveNovo();
        if (perdeu) toast('Save trazido de outro aparelho. O que mudou aqui se perdeu.', 'aviso');
        return;
      } catch (err) {
        console.warn('não consegui redesenhar com o save novo; recarregando.', err);
      }
    }
    try { sessionStorage.setItem(AVISO_DE_CONFLITO, perdeu ? 'perdeu' : 'trouxe'); } catch {}
    location.reload();
  });
  const [, sync] = await Promise.all([
    carregarCatalogo(), db.sincronizarDaNuvem(), carregarEstoque(), corpo]);
  db.esquecerPecas(catalogo.removidas);
  // Com o catálogo e o save na mão, as roupas da loja já podem baixar enquanto
  // o resto do boot acontece.
  try { precarregarVitrine(); } catch (err) { console.warn('pré-carregar a loja falhou', err); }
  let conflito = null;
  try {
    conflito = sessionStorage.getItem(AVISO_DE_CONFLITO);
    sessionStorage.removeItem(AVISO_DE_CONFLITO);
  } catch {}
  if (conflito === 'perdeu' || sync.perdeu) {
    toast('Save trazido de outro aparelho. O que mudou aqui se perdeu.', 'aviso');
  } else if (sync.estado === 'offline') {
    toast('Sem conexão. Salvando só neste navegador.', 'aviso');
  }

  // Quem você segue, segundo o servidor: seguir de um aparelho tem que valer no
  // outro, e as contas reais precisam estar carregadas antes de o perfil
  // desenhar a lista de amigos. Falhar aqui não é motivo para não abrir o app.
  await sincronizarSocial();

  // O que os outros leem de você (bio, rosto, roupa) sobe sozinho quando muda.
  db.onChange(agendarPerfil);
  agendarPerfil();

  // O presente de boas-vindas. Aqui e não antes: ele escolhe peças, e o catálogo
  // é o que diz quais existem e de que raridade são hoje. Aqui e não depois: as
  // telas ainda não foram montadas, então a vitrine já nasce sem as peças que
  // acabaram de virar suas — o sorteio do dia exclui o que você tem.
  const presente = nova ? darPresente({ semTrio: true }) : [];

  // Modo administrador: sem o servidor local não há onde gravar a peça, e o
  // "+ Adicionar peça" só falharia na hora de salvar. Avisa logo na entrada.
  if (ADMIN) {
    document.body.classList.add('admin');
    if (location.protocol === 'file:') {
      toast('Modo admin aberto em file:// — abra por http://localhost:5173 (iniciar.bat) para conseguir gravar peças.', 'aviso');
    }
  }

  db.virarODiaSeNecessario();

  montarNivel();   // antes das telas: o selo da sidebar já nasce com o nível certo
  montarAvisos();  // depois do social: os seguidores lidos no boot já valem de foto
  montarTrocas();  // depois do sino: oferta nova e resposta viram aviso
  montarNotificacoes();  // o botão "Avisar no celular" mora no rodapé do sino
  montarNPC();
  montarVitrine();
  montarCloset();
  montarStylist();
  montarBoard();
  montarTarefas();
  montarColecoes();
  montarBaus();
  montarAjudas();
  montarAdmin();
  montarPraca();
  montarPerfil();
  montarEditar();
  montarConexoes();
  montarPersonagem();
  montarVestiario();
  montarUsuario();
  montarBusca();
  montarBuscaNoFeed();
  montarTutorial();

  onEnter('vitrine', aoEntrarNaVitrine);
  onEnter('closet', aoEntrarNoCloset);
  onEnter('stylist', aoEntrarNoStylist);
  onEnter('board', aoEntrarNoBoard);
  onEnter('social', aoEntrarNoSocial);
  onEnter('tarefas', aoEntrarNasTarefas);
  onEnter('colecoes', aoEntrarNasColecoes);
  onEnter('baus', aoEntrarNosBaus);
  onEnter('ajudas', aoEntrarNasAjudas);
  onEnter('admin', aoEntrarNoAdmin);
  onEnter('praca', aoEntrarNaPraca);
  onEnter('perfil', aoEntrarNoPerfil);
  onEnter('usuario', aoEntrarNoUsuario);
  onEnter('personagem', aoEntrarNoPersonagem);
  onEnter('vestiario', aoEntrarNoVestiario);

  // O que estava em andamento quando o celular matou a aba (o palco, a mesa, a
  // tela) volta antes do roteador, que já abre na tela certa. Na conta nova e
  // no tutorial a tela não volta: o tutorial decide por onde começar.
  retomada.registrar('stylist', rascunhoDoStylist, retomarStylist);
  retomada.registrar('colagem', rascunhoDaColagem, retomarColagem);
  retomada.retomar({ tela: !nova && !pediuTutorialNaUrl() && !db.introAtiva() });

  iniciarRouter();
  montarPaineis();   // depois do router: as colunas já têm largura real
  splash(false);
  telasMontadas = true;

  // Puxar para atualizar (js/puxar.js): relê o que pode ter mudado lá fora e
  // entra de novo na tela aberta, sem recarregar a página. O save de outro
  // aparelho, se houver, vem pelo onConflito acima.
  aoPuxar(async () => {
    await db.conferirNuvem();
    await Promise.all([carregarEstoque(), sincronizarSocial()]);
    irPara(viewAtual(), paramAtual());
  });

  // Depois do router: entrar na vitrine faz o dono da loja falar, e a fala do
  // presente é a que tem de ficar na tela na primeira abertura.
  anunciarPresente(presente);

  // As peças de antes da numeração ganham o nº da cópia (uma vez, em segundo
  // plano); o closet repinta a ficha aberta na próxima vez que mudar.
  numerarAntigas(db.state.inventario).then(n => { if (n) db.salvar(); });

  // Data comemorativa: o baú do evento vai para a tela de Baús, assim que o
  // acervo tiver as peças exclusivas dele. Nunca no meio do tutorial: espera
  // ele acabar (ou ser pulado) e então chega.
  const entregarBausDeEvento = () => {
    if (db.introAtiva()) return;
    for (const e of db.ganharBausDeEvento(undefined, temPecasDoEvento)) avisarPresente(`Presente de ${e.nome}: um ${BAUS[e.bau].nome} para você.`);
  };
  const vaiTerTutorial = nova || pediuTutorialNaUrl();
  if (!vaiTerTutorial) entregarBausDeEvento();
  db.onIntro(entregarBausDeEvento);

  // As missões de introdução: sozinhas na conta nova, ou com ?tutorial no endereço.
  if (vaiTerTutorial) comecarIntro();
  // Fora do tutorial (que já sugere no fim), o celular no navegador é lembrado
  // de instalar o app.
  else if (!db.introAtiva()) lembrarDeInstalar();

  // O dia pode virar com a aba aberta.
  setInterval(() => {
    if (db.virarODiaSeNecessario()) {
      montarVitrine({ entrada: true });   // o sino já avisa do dia novo
    } else {
      atualizarBadge();
    }
  }, 60000);

  console.info(
    `%cBrechó Digital%c ${conta.handle} · ${catalogo.itens.length} peças · ` +
    `contorno vetorial: ${catalogo.temContorno ? 'sim' : 'não (hit-test por alpha)'}`,
    'font-weight:700', 'font-weight:400'
  );
}

iniciar().catch(err => {
  console.error(err);
  splash(false);
  document.body.insertAdjacentHTML('beforeend',
    `<pre style="position:fixed;inset:auto 16px 16px 16px;background:#fff;border:1px solid #f3c;
      padding:14px;border-radius:12px;font:12px/1.5 monospace;z-index:9999;white-space:pre-wrap">
Falha ao iniciar: ${err.message}</pre>`);
});
