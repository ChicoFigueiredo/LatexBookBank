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
# O app é o dev server de sempre (`mise exec -- bun run dev`, porta 28080). Se já
# houver um dev server escutando na 28080 (um terminal seu, uma fila de varreduras
# em andamento…), o script NÃO derruba nem tenta subir outro por cima: instala e
# habilita o lbr-app, mas só o inicia quando a porta estiver livre. Dois `next dev`
# na mesma pasta brigam pelo lock do .next e pelo banco, e matar o seu interromperia
# o trabalho em curso.
set -euo pipefail
cd "$(dirname "$0")" && source ./config.sh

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
# 127.0.0.1:$PORTA_VPS na VPS -> 127.0.0.1:$PORTA_LOCAL aqui (o dev server). Os
#     dois lados só escutam no loopback; quem chega de fora passa pelo Caddy.
# ExitOnForwardFailure: se a $PORTA_VPS de lá já estiver ocupada, morre em vez de
#     ficar de pé fingindo que funciona; o Restart tenta de novo em seguida.
# ServerAlive*: derruba em ~90s de silêncio. É o que refaz o túnel sozinho
#     depois de queda de internet, troca de IP ou o PC voltar de suspensão.
# Compression: o Next em dev não comprime as respostas de /api (JSON de vários MB),
#     e o trecho que pesa é o upload de casa. O JS e as páginas já vêm em gzip e
#     passam quase do mesmo tamanho; o custo é um pouco de CPU nas duas pontas.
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
Description=LatexBookBank — dev server em 127.0.0.1:$PORTA_LOCAL
After=network-online.target

[Service]
# O traço em WorkingDirectory e a espera no ExecStart existem porque $RAIZ mora
# num SSD separado (/mnt/d): o systemd sobe antes de o disco ser montado. Sem
# isto o serviço falharia algumas vezes até o disco aparecer, na base do Restart.
# Espera até 3 min pelo package.json do app (o ponto de montagem existe vazio).
Environment=PATH=$HOME/.local/bin:$HOME/.bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WorkingDirectory=-$RAIZ
ExecStart=/bin/sh -c 'for i in \$(seq 1 90); do [ -f "$RAIZ/apps/web/package.json" ] && break; sleep 2; done; \\
  cd "$RAIZ" || { echo "$RAIZ nao apareceu em 3 min"; exit 1; }; \\
  exec $MISE exec -- bun run dev'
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
  if systemctl --user is-active --quiet lbr-app; then
    echo "lbr-app já está de pé — mantido como está"
  elif ss -lnt "sport = :$PORTA_LOCAL" 2>/dev/null | grep -q LISTEN; then
    echo
    echo "AVISO: já há algo escutando na 127.0.0.1:$PORTA_LOCAL (o seu dev server de"
    echo "sempre, provavelmente). O lbr-app ficou habilitado, mas NÃO foi iniciado, para"
    echo "não derrubar o que está rodando. Quando as varreduras terminarem:"
    echo "    pare o dev server atual   # ss -lntp 'sport = :$PORTA_LOCAL' mostra o PID"
    echo "    systemctl --user start lbr-app"
    echo "O túnel já está de pé: enquanto o app daqui responder na $PORTA_LOCAL, o site"
    echo "público já funciona, mesmo sendo o seu dev server avulso."
  else
    systemctl --user start lbr-app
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
