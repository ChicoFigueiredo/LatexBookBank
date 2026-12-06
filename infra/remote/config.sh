#!/bin/bash
# Um lugar só para as decisões. Todos os passos leem daqui — trocar de domínio,
# de servidor ou de porta é mexer neste arquivo (e no site do Caddy, abaixo).

# Endereço público. A zona chicofigueiredo.com.br (SEM hífen) está na Cloudflare e
# NÃO tem curinga: o nome precisa do próprio registro — CNAME("lbr", "@") no
# dns/dnsconfig.js do repositório da VPS, aplicado com `bun run dns:push` (feito em
# 05/DEZ/2026). O hífen aparece só no nome de administração, ssh.chico-figueiredo.com.br,
# que é outra zona e cai na mesma máquina. O passo 3 confere o DNS antes de seguir.
DOMINIO=lbr.chicofigueiredo.com.br

# Acesso administrativo à VPS (Locaweb, São Paulo) — usado só na instalação
# (passos 2 e 3) e no verificar.sh.
VPS=root@ssh.chico-figueiredo.com.br

# Para onde o túnel disca no dia a dia: mesmo servidor, usuário sem shell.
#
# ATENÇÃO: o passo 2 SOBRESCREVE o authorized_keys deste usuário. A mesma VPS
# hospeda os túneis do focus ('tunel'), do calibre ('tunel-calibre'), do
# ia-monitor ('tunel-ia') e do ensinantes ('tunel-ensinantes'). Cada projeto com
# o seu usuário e a sua porta; apontar isto para um deles derrubaria aquele
# túnel em silêncio.
TUNEL_HOST=ssh.chico-figueiredo.com.br
TUNEL_USER=tunel-lbr

# A ponta do túnel NA VPS (só escuta em 127.0.0.1 de lá) e a porta do app AQUI.
# São números diferentes de propósito: o site público serve a RELEASE DE PRODUÇÃO
# (`next build` + `next start`, ../release), na 28090; o dev server de sempre, na 28080
# (apps/web/package.json), é só para desenvolver e NÃO fica atrás do túnel. A VPS usa a
# faixa 177xx dos túneis.
# Ocupadas na VPS: 17788 (focus), 17789 (ensinantes), 17790 (calibre),
# 17791 (mídia do Hub, pelo túnel do focus), 21985 (ia-monitor).
# TEM de bater com o reverse_proxy de ../caddy/$DOMINIO.caddy: mexeu aqui, mexa lá.
# PORTA_LOCAL também TEM de bater com PORTA_PROD de ../release/config.sh e com o
# header_up Host/Origin do site do Caddy (28090 nos três).
PORTA_VPS=17792
PORTA_LOCAL=28090

# Quem digita a senha no navegador.
USUARIO_APP=chico
# (O Caddy emite o certificado sozinho por HTTP-01; não há e-mail nem certbot aqui.)

# Par de chaves exclusivo do túnel, gerado no passo 1.
CHAVE="$HOME/.ssh/lbr_tunel"

# Onde o repositório mora (dois níveis acima de infra/remote). Fica num SSD que
# monta depois do boot — o passo 4 espera por ele.
RAIZ=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)

# Onde o Caddy da VPS guarda a página "fora do ar" (mesmo desenho do calibre).
PAGINA_VPS=/var/www/latexbookbank

# As rotas destrutivas em lote (apagar biblioteca, livro, importação de scan,
# esvaziar a lixeira, importar .lbb, importar do Calibre) ficam em 403 no site do
# Caddy, em ../caddy/$DOMINIO.caddy, ANTES da senha. De fora se lê, se edita e
# se envia livro; não se apaga nem se importa em lote.
