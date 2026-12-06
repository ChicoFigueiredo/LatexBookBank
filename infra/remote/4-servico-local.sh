#!/bin/bash
# Passo 4 (na máquina de casa) — o túnel e o app como serviços do systemd.
#
# Serviços de USUÁRIO, não de sistema: não precisam de sudo. Para subirem no boot
# sem ninguém abrir terminal, o linger tem de estar ligado — o script confere e
# avisa.
#
#   ./4-servico-local.sh          # instala lbr-tunel + lbr-app
#   ./4-servico-local.sh tunel    # só o túnel (se preferir rodar o app na mão)
#
# O lbr-app roda a RELEASE DE PRODUÇÃO (`next start`, porta $PORTA_LOCAL = 28090), a que
# ../release/publicar.sh constrói em $RELEASES/current — não mais o dev server. O dev
# server da 28080 continua existindo só para desenvolver e não passa pelo túnel; os dois
# usam o MESMO banco e o MESMO storage (ver ../release/README.md sobre conviver).
#
# Ordem: publicar a release ANTES (../release/publicar.sh). Sem `current`, este script
# instala as unidades mas não inicia o lbr-app. Se o lbr-app já estiver de pé rodando o
# dev server de antes, ele é REINICIADO para passar a servir a release: isso derruba o dev
# server DO SERVIÇO (e uma varredura nele). Não rode com varredura em andamento.
set -euo pipefail
cd "$(dirname "$0")" && source ./config.sh
# RELEASES, PORTA_PROD e DADOS: uma fonte só. A porta do túnel e a da release são a mesma.
source ../release/config.sh
[[ "$PORTA_LOCAL" == "$PORTA_PROD" ]] || { echo "PORTA_LOCAL ($PORTA_LOCAL) de remote/config.sh difere de PORTA_PROD ($PORTA_PROD) de release/config.sh"; exit 1; }

SO_TUNEL="${1:-}"
MISE=$(command -v mise 2>/dev/null || true)
[[ -x "$MISE" ]] || MISE="$HOME/.local/bin/mise"
[[ -x "$MISE" ]] || { echo "mise não encontrado (esperava $HOME/.local/bin/mise)"; exit 1; }
# `command -v` pode devolver o nome de uma função do shell; só serve caminho absoluto.
case "$MISE" in /*) ;; *) MISE="$HOME/.local/bin/mise" ;; esac

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
mkdir -p "$HOME/.config/systemd/user"

cat > "$HOME/.config/systemd/user/lbr-tunel.service" <<EOF
[Unit]
Description=Túnel SSH reverso do LatexBookBank para a VPS ($DOMINIO)
After=network-online.target
Wants=network-online.target

[Service]
# -N: nenhum shell do outro lado, só a porta. A chave é restrita na VPS a
#     exatamente este encaminhamento — não serve para mais nada.
# 127.0.0.1:$PORTA_VPS na VPS -> 127.0.0.1:$PORTA_LOCAL aqui (a release de produção). Os
#     dois lados só escutam no loopback; quem chega de fora passa pelo Caddy.
# ExitOnForwardFailure: se a $PORTA_VPS de lá já estiver ocupada, morre em vez de
#     ficar de pé fingindo que funciona; o Restart tenta de novo em seguida.
# ServerAlive*: derruba em ~90s de silêncio. É o que refaz o túnel sozinho
#     depois de queda de internet, troca de IP ou o PC voltar de suspensão.
# Compression: o trecho que pesa é o upload de casa. O `next start` já comprime páginas,
#     JS e /api; o que vier sem compressão (PDF, imagem) ganha pouco, e o custo é um pouco
#     de CPU nas duas pontas.
ExecStart=/usr/bin/ssh -NT \\
  -i $CHAVE \\
  -o BatchMode=yes \\
  -o ExitOnForwardFailure=yes \\
  -o Compression=yes \\
  -o ServerAliveInterval=30 \\
  -o ServerAliveCountMax=3 \\
  -o StrictHostKeyChecking=accept-new \\
  -R 127.0.0.1:$PORTA_VPS:127.0.0.1:$PORTA_LOCAL \\
  $TUNEL_USER@$TUNEL_HOST
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF

if [[ "$SO_TUNEL" != "tunel" ]]; then
  # PATH explícito: o systemd de usuário não herda o do seu terminal. O mise põe
  # o node e o bun certos (mise.toml do repositório); o resto — pdflatex, gs,
  # ocrmypdf, tesseract, qpdf — mora em /usr/bin e /usr/local/bin.
  cat > "$HOME/.config/systemd/user/lbr-app.service" <<EOF
[Unit]
Description=LatexBookBank — release de produção (next start) em 127.0.0.1:$PORTA_LOCAL
After=network-online.target

[Service]
# Duas esperas, por causa do disco: o banco e o storage moram em /mnt/d, um SSD separado
# que o systemd ainda não montou quando o serviço sobe no boot. O ExecStart espera até 3
# min pelo banco E pela release (o `current`), em vez de falhar na base do Restart. O
# traço em WorkingDirectory deixa o systemd subir mesmo antes de a pasta existir.
#
# O Node vem do mise.toml do repositório ($RAIZ, que é confiável para o mise). `current` é
# um link e a pasta da release não é confiável: por isso o caminho do node é resolvido com
# `mise exec -C $RAIZ` (que troca o cwd só dessa consulta) e o app roda de dentro da
# release, com o node absoluto. Cada (re)início resolve de novo: trocar o Node no mise
# não exige reinstalar o serviço.
#
# NODE_ENV=production: o .env.production.local da release (banco e storage em caminho
# ABSOLUTO, os mesmos do dev) é gerado pelo publicar.sh.
Environment=PATH=$HOME/.local/bin:$HOME/.bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=NODE_ENV=production
WorkingDirectory=-$RELEASES/current/apps/web
ExecStart=/bin/sh -c 'for i in \$(seq 1 90); do [ -f "$DADOS/data/latexbookbank.db" ] && [ -f "$RELEASES/current/apps/web/package.json" ] && break; sleep 2; done; \\
  cd "$RELEASES/current/apps/web" || { echo "release $RELEASES/current nao apareceu em 3 min (rode infra/release/publicar.sh)"; exit 1; }; \\
  NODE=\$($MISE exec -C "$RAIZ" -- which node) || exit 1; \\
  PATH="\$(dirname "\$\$NODE"):\$\$PATH"; export PATH; \\
  exec "\$\$NODE" node_modules/next/dist/bin/next start -H 127.0.0.1 -p $PORTA_LOCAL'
Restart=always
RestartSec=10
TimeoutStopSec=30

[Install]
WantedBy=default.target
EOF
fi

systemctl --user daemon-reload
systemctl --user enable lbr-tunel
systemctl --user restart lbr-tunel

if [[ "$SO_TUNEL" != "tunel" ]]; then
  systemctl --user enable lbr-app
  if [[ ! -L "$RELEASES/current" ]]; then
    echo
    echo "AVISO: não há release em $RELEASES/current; o lbr-app ficou habilitado mas NÃO foi iniciado."
    echo "    $RAIZ/infra/release/publicar.sh && systemctl --user restart lbr-app"
  elif ss -lnt "sport = :$PORTA_LOCAL" 2>/dev/null | grep -q LISTEN \
       && systemctl --user is-active --quiet lbr-app; then
    echo "lbr-app já serve a release na $PORTA_LOCAL — mantido como está"
  elif ss -lnt "sport = :$PORTA_LOCAL" 2>/dev/null | grep -q LISTEN; then
    echo
    echo "AVISO: algo que NÃO é o lbr-app já escuta na 127.0.0.1:$PORTA_LOCAL; não iniciei o serviço."
    echo "    ss -lntp 'sport = :$PORTA_LOCAL' mostra o PID."
  else
    # Parado, ou ainda de pé com o dev server da unidade antiga: (re)inicia na release.
    # Se era o dev server do serviço, isto o derruba (aviso no cabeçalho do script).
    systemctl --user restart lbr-app
    echo "lbr-app (re)iniciado: release de produção na $PORTA_LOCAL"
  fi
fi
sleep 3

systemctl --user --no-pager status lbr-tunel | head -4 || true
[[ "$SO_TUNEL" != "tunel" ]] && { systemctl --user --no-pager status lbr-app | head -4 || true; }

if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]]; then
  echo
  echo "AVISO: linger desligado — os serviços só sobem quando você abrir uma"
  echo "sessão. Para subirem no boot, sem login nenhum:"
  echo "    sudo loginctl enable-linger $USER"
else
  echo
  echo "linger ligado: túnel e app sobem no boot, sem login."
fi
exit 0
