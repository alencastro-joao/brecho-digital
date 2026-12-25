# -*- coding: utf-8 -*-
"""
Pessoas: achar gente de verdade, ver a página dela e seguir — sobre SQLite.

É o espelho de `nuvem/lambda/pessoas.py` (DynamoDB): mesmas funções, mesmos
erros, mesmo formato de cartão. O desenho e o porquê de cada escolha estão
naquele arquivo; aqui só muda *onde* mora:

    usuarios.perfil   JSON com { bio, avatar, equipado, favoritos } — a parte pública do save
    segue(de, para)   uma linha por "fulano segue beltrano"

Seguir é uma linha (`INSERT OR IGNORE`, idempotente) e as contagens são
`COUNT(*)` — não há contador para dessincronizar.

As regras puras (normalizar, ranquear, validar o perfil) estão duplicadas de
propósito: a Lambda não enxerga esta pasta, e um módulo compartilhado pediria
um passo de empacotamento a mais só para 40 linhas. Mexeu numa, mexa na outra.
"""

import json
import re
import unicodedata

from contas import ErroDeConta, agora, banco, iso

ID_OK = re.compile(r'^u-[0-9a-f]{16}$')
VALOR_OK = re.compile(r'^[\w#.\-]{1,32}$')
RARIDADES_OK = re.compile(r'^[curel]{0,600}$')
BIO_MAX = 140
TERMO_MAX = 40
RESULTADOS = 20
LISTA_MAX = 60
NOME_MAX = 60
PECAS_FAV_MAX = 40
OBRAS_FAV_MAX = 3
PECAS_POR_OBRA = 40
OBRAS_MAX = 40
GUARDA_ROUPA_MAX = 600
WISHLIST_MAX = 200
NIVEL_MAX = 999
# A cor favorita (Personagem › Cor favorita): uma das cores com coleção
# (COLECOES_DE_COR em js/config.js). Fora da lista não entra.
CORES_FAVORITAS = {'Preto', 'Branco', 'Cinza', 'Bege', 'Marrom', 'Vermelho', 'Rosa',
                   'Laranja', 'Amarelo', 'Verde', 'Azul', 'Roxo'}


# A bio que o jogo punha sozinho em conta nova; quem não trocou fica sem bio.
BIO_ANTIGA = 'garimpando peça por peça.'

def preparar():
    """Acrescenta o que as pessoas precisam ao esquema. Idempotente: roda no
    boot do servidor, depois de `contas.preparar()`."""
    with banco() as con:
        colunas = [c['name'] for c in con.execute('PRAGMA table_info(usuarios)')]
        if 'perfil' not in colunas:
            con.execute('ALTER TABLE usuarios ADD COLUMN perfil TEXT')
        con.execute("""
            CREATE TABLE IF NOT EXISTS segue (
              de        TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
              para      TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
              criado_em TEXT NOT NULL,
              PRIMARY KEY (de, para)
            )""")
        con.execute('CREATE INDEX IF NOT EXISTS idx_segue_para ON segue(para)')


def normalizar(texto):
    """Sem acento, sem caixa: `jo` acha "Jô", `leo` acha "Léo"."""
    decomposto = unicodedata.normalize('NFD', str(texto or ''))
    return ''.join(c for c in decomposto if not unicodedata.combining(c)).lower().strip()


# --- O cartão -------------------------------------------------------------
def _perfil(linha):
    try:
        return json.loads(linha['perfil'] or '{}')
    except ValueError:
        return {}


def _cartao(con, linha, eu_id=None):
    """O que qualquer pessoa logada pode saber de qualquer outra."""
    perfil = _perfil(linha)
    uid = linha['id']

    def conta(sql, *args):
        return con.execute(sql, args).fetchone()[0]

    cartao = {
        'id': uid,
        'nome': linha['nome'],
        'handle': '@' + linha['handle'],
        'criadoEm': linha['criado_em'],
        'bio': '' if perfil.get('bio') == BIO_ANTIGA else perfil.get('bio') or '',
        'avatar': perfil.get('avatar') or {},
        'equipado': perfil.get('equipado') or {},
        'corFavorita': perfil.get('corFavorita') or '',
        'seguidores': conta('SELECT COUNT(*) FROM segue WHERE para=?', uid),
        'seguindo': conta('SELECT COUNT(*) FROM segue WHERE de=?', uid),
    }
    # O nível publicado (ver nuvem/lambda/pessoas.py).
    if isinstance(perfil.get('nivel'), int):
        cartao['nivel'] = perfil['nivel']
    if eu_id is not None:
        cartao['voceSegue'] = bool(conta(
            'SELECT COUNT(*) FROM segue WHERE de=? AND para=?', eu_id, uid))
        cartao['segueVoce'] = bool(conta(
            'SELECT COUNT(*) FROM segue WHERE de=? AND para=?', uid, eu_id))
    return cartao


def _linha(con, uid):
    if not ID_OK.match(str(uid or '')):
        return None
    return con.execute('SELECT * FROM usuarios WHERE id=?', (uid,)).fetchone()


# --- Busca ----------------------------------------------------------------
def _nota(linha, termo):
    """Onde o termo casou; quanto menor, melhor. Mesma escala de busca.js."""
    handle = linha['handle'].lower()
    nome = normalizar(linha['nome'])
    bio = normalizar(_perfil(linha).get('bio'))
    if handle.startswith(termo):
        return 0
    if nome.startswith(termo):
        return 1
    if any(parte.startswith(termo) for parte in nome.split()):
        return 2
    if termo in handle:
        return 3
    if termo in nome:
        return 4
    if termo in bio:
        return 5
    return -1


def buscar(eu_id, texto):
    """Até RESULTADOS pessoas, nunca a própria. Sem termo, as mais novas."""
    termo = normalizar(texto).lstrip('@')
    if len(termo) > TERMO_MAX:
        raise ErroDeConta('Termo grande demais.')
    if termo and len(termo) < 2:
        return []

    with banco() as con:
        outros = con.execute('SELECT * FROM usuarios WHERE id != ?', (eu_id,)).fetchall()
        if not termo:
            achados = sorted(outros, key=lambda l: l['criado_em'], reverse=True)
        else:
            notas = [(_nota(l, termo), l) for l in outros]
            notas = [(n, l) for n, l in notas if n >= 0]
            notas.sort(key=lambda x: (x[0], normalizar(x[1]['nome'])))
            achados = [l for _, l in notas]
        return [_cartao(con, l, eu_id) for l in achados[:RESULTADOS]]


def perfil_de(eu_id, alvo_id, completo=True):
    """O cartão e, na página da pessoa (`completo`), os favoritos e os amigos."""
    with banco() as con:
        linha = _linha(con, alvo_id)
        if not linha:
            raise ErroDeConta('Perfil não encontrado.', 404)
        cartao = _cartao(con, linha, eu_id)
        if not completo:
            return cartao
        publico = _perfil(linha)
        for chave in ('favoritos', 'obras', 'guardaRoupa', 'raridades', 'wishlist'):
            if publico.get(chave) is not None:
                cartao[chave] = publico[chave]
        amigos = con.execute(
            'SELECT u.* FROM segue a JOIN segue b ON b.de = a.para AND b.para = a.de'
            ' JOIN usuarios u ON u.id = a.para WHERE a.de=? ORDER BY u.id LIMIT ?',
            (alvo_id, LISTA_MAX)).fetchall()
        cartao['amigos'] = [_cartao(con, l, eu_id) for l in amigos]
        lado = lambda sql: [_cartao(con, l, eu_id) for l in con.execute(sql, (alvo_id, LISTA_MAX)).fetchall()]
        cartao['listaSeguindo'] = lado('SELECT u.* FROM segue s JOIN usuarios u ON u.id = s.para'
                                       ' WHERE s.de=? ORDER BY u.id LIMIT ?')
        cartao['listaSeguidores'] = lado('SELECT u.* FROM segue s JOIN usuarios u ON u.id = s.de'
                                         ' WHERE s.para=? ORDER BY u.id LIMIT ?')
        return cartao


# --- Seguir ---------------------------------------------------------------
def seguir(eu_id, alvo_id, segue):
    """Segue (ou deixa de seguir) e devolve o cartão já atualizado."""
    alvo_id = str(alvo_id or '')
    if alvo_id == eu_id:
        raise ErroDeConta('Você não pode seguir a si mesmo.')
    with banco() as con:
        if not _linha(con, alvo_id):
            raise ErroDeConta('Perfil não encontrado.', 404)
        if segue:
            con.execute('INSERT OR IGNORE INTO segue (de, para, criado_em) VALUES (?,?,?)',
                        (eu_id, alvo_id, iso(agora())))
        else:
            con.execute('DELETE FROM segue WHERE de=? AND para=?', (eu_id, alvo_id))
    return perfil_de(eu_id, alvo_id, completo=False)


def social(eu_id):
    """Quem eu sigo e quem me segue, já com os cartões."""
    with banco() as con:
        def lado(sql):
            linhas = con.execute(sql, (eu_id, LISTA_MAX)).fetchall()
            return [_cartao(con, l, eu_id) for l in linhas]
        return {
            'seguindo': lado('SELECT u.* FROM segue s JOIN usuarios u ON u.id = s.para'
                             ' WHERE s.de=? ORDER BY u.id LIMIT ?'),
            'seguidores': lado('SELECT u.* FROM segue s JOIN usuarios u ON u.id = s.de'
                               ' WHERE s.para=? ORDER BY u.id LIMIT ?'),
        }


# --- O que os outros leem de mim ------------------------------------------
def _mapa(bruto, maximo):
    """Um dicionário de texto curto para texto curto — e nada além disso."""
    if not isinstance(bruto, dict):
        return {}
    saida = {}
    for chave, valor in list(bruto.items())[:maximo]:
        if isinstance(chave, str) and isinstance(valor, str) \
                and VALOR_OK.match(chave) and VALOR_OK.match(valor):
            saida[chave] = valor
    return saida


def _ids(bruto, maximo):
    if not isinstance(bruto, list):
        return []
    vistos = []
    for p in bruto:
        if isinstance(p, str) and VALOR_OK.match(p) and p not in vistos:
            vistos.append(p)
        if len(vistos) >= maximo:
            break
    return vistos


def miniatura_ok(eu_id):
    """Só uma miniatura que o próprio dono subiu (feed.subir_miniatura)."""
    return re.compile(r'^assets/posts/perfil-%s-[0-9a-f]{10}\.(webp|jpg|png)$'
                      % re.escape(str(eu_id or '')))


def _obras(bruto, eu_id, maximo=OBRAS_FAV_MAX, com_favorito=False):
    if not isinstance(bruto, list):
        return []
    thumb_ok = miniatura_ok(eu_id)
    saida = []
    for obra in bruto[:maximo]:
        if not isinstance(obra, dict):
            continue
        thumb = str(obra.get('thumb') or '')
        limpa = {
            'nome': ' '.join(str(obra.get('nome') or '').split())[:NOME_MAX],
            'thumb': thumb if thumb_ok.match(thumb) else '',
            'pecas': _ids(obra.get('pecas'), PECAS_POR_OBRA),
        }
        if com_favorito:
            limpa['favorito'] = bool(obra.get('favorito'))
            # Quando foi feito: o perfil dos outros mistura looks e colagens por data.
            criado = str(obra.get('criadoEm') or '')[:32]
            if re.match(r'^\d{4}-\d\d-\d\dT[\d:.]+Z?$', criado):
                limpa['criadoEm'] = criado
            # O id do look ou da colagem: é ele que acha o post no feed.
            if isinstance(obra.get('id'), str) and VALOR_OK.match(obra['id']):
                limpa['id'] = obra['id']
        saida.append(limpa)
    return saida


def limpar_favoritos(bruto, eu_id):
    bruto = bruto if isinstance(bruto, dict) else {}
    return {
        'pecas': _ids(bruto.get('pecas'), PECAS_FAV_MAX),
        'looks': _obras(bruto.get('looks'), eu_id),
        'colagens': _obras(bruto.get('colagens'), eu_id),
    }


def limpar_perfil(corpo, eu_id=None):
    corpo = corpo if isinstance(corpo, dict) else {}
    perfil = {
        'bio': str(corpo.get('bio') or '').strip()[:BIO_MAX],
        'avatar': _mapa(corpo.get('avatar'), 8),
        'equipado': _mapa(corpo.get('equipado'), 12),
    }
    cor = corpo.get('corFavorita')
    if cor in CORES_FAVORITAS:
        perfil['corFavorita'] = cor
    if 'favoritos' in corpo:
        perfil['favoritos'] = limpar_favoritos(corpo.get('favoritos'), eu_id)
    # Todos os looks e colagens, o guarda-roupa inteiro e a wishlist: o que a
    # página mostra além dos favoritos. Versão antiga do app não manda.
    if 'obras' in corpo:
        obras = corpo.get('obras') if isinstance(corpo.get('obras'), dict) else {}
        perfil['obras'] = {
            'looks': _obras(obras.get('looks'), eu_id, OBRAS_MAX, True),
            'colagens': _obras(obras.get('colagens'), eu_id, OBRAS_MAX, True),
        }
    if 'guardaRoupa' in corpo:
        perfil['guardaRoupa'] = _ids(corpo.get('guardaRoupa'), GUARDA_ROUPA_MAX)
        # A raridade de cada peça, uma letra por peça na mesma ordem (c u r e l):
        # é ela que diz à amiga quais peças suas servem para trocar (trocas.py).
        # Se algum id caiu na limpeza, as letras desalinham: melhor nenhuma.
        letras = str(corpo.get('raridades') or '')
        if RARIDADES_OK.match(letras) and len(letras) == len(perfil['guardaRoupa']):
            perfil['raridades'] = letras
    if 'wishlist' in corpo:
        perfil['wishlist'] = _ids(corpo.get('wishlist'), WISHLIST_MAX)
    nivel = corpo.get('nivel')
    if isinstance(nivel, int) and not isinstance(nivel, bool):
        perfil['nivel'] = max(1, min(nivel, NIVEL_MAX))
    return perfil


def atualizar_perfil(eu_id, corpo):
    perfil = limpar_perfil(corpo, eu_id)
    with banco() as con:
        feito = con.execute('UPDATE usuarios SET perfil=? WHERE id=?',
                            (json.dumps(perfil, ensure_ascii=False), eu_id)).rowcount
    if not feito:
        raise ErroDeConta('Conta não encontrada.', 404)
    return perfil
