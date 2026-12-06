#!/bin/bash
# Um lugar só para as decisões da release de produção (`next build` + `next start`).
# publicar.sh e voltar.sh leem daqui; a porta também aparece em ../remote/config.sh
# (PORTA_LOCAL) e no site do Caddy (../caddy/*.caddy) — TEM de ser a mesma nos três.

# Repositório principal: de onde sai o código (`git archive`). Pode ser trocado na
# chamada (REPO=/outro/caminho ./publicar.sh), por exemplo para publicar de um worktree.
REPO="${REPO:-/mnt/d/Chico/LatexBookBank}"

# Onde as releases moram. Fora do repositório de propósito: o dev server e o git
# nunca as enxergam, e apagar uma release não toca em código nem em dados.
# `current` é um link para a release em uso; o serviço lbr-app roda de lá.
RELEASES="${RELEASES:-$HOME/.local/share/latexbookbank/releases}"

# Porta da release em produção (loopback). O dev server segue na 28080, só para
# desenvolvimento local. A 28090 estava livre quando isto foi escrito.
PORTA_PROD=28090
# Porta do teste de fumaça: sobe, responde a dois GETs e cai ANTES de a release
# virar a `current`. Nunca é a de produção nem a do dev server.
PORTA_ENSAIO=28091

# De onde vêm os DADOS — os mesmos do dev server: o .env.local (segredos e
# endereços) e a pasta data/ com o banco SQLite e o storage. A release NÃO tem
# dados próprios; ela só aponta, por caminho absoluto, para estes.
DADOS="${DADOS:-/mnt/d/Chico/LatexBookBank/apps/web}"

# Quantas releases manter (a `current` e a anterior a ela nunca são apagadas).
MANTER=3

# Nome do serviço de usuário do systemd que roda a release (ver ../remote/4-servico-local.sh).
SERVICO=lbr-app

# O systemd de usuário precisa disto quando o script roda fora de uma sessão normal.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
