#!/bin/bash
# Passo 2 (roda daqui, age na VPS) — o usuário que recebe o túnel.
#
# Sem shell e com a chave trancada em UM encaminhamento: mesmo de posse da chave
# privada não se abre sessão, não se encaminha outra porta, não se usa agente
# nem X11. A porta só escuta no loopback da VPS, e quem a alcança de fora passa
# pelo Caddy (TLS + senha).
#
# Idempotente: pode rodar de novo à vontade. Só mexe no usuário $TUNEL_USER.
set -euo pipefail
cd "$(dirname "$0")" && source ./config.sh

[[ -f "$CHAVE.pub" ]] || { echo "rode ./1-chave-local.sh antes"; exit 1; }
PUB=$(cat "$CHAVE.pub")

ssh "$VPS" "TUNEL_USER='$TUNEL_USER' PORTA_VPS='$PORTA_VPS' DOMINIO='$DOMINIO' PUB='$PUB' bash -s" <<'REMOTO'
set -euo pipefail

# A porta não pode ser de outro site. Se algum site que não o nosso já faz proxy
# para ela, aborta antes de mexer em qualquer coisa.
OUTRO=$(grep -lE "127\.0\.0\.1:${PORTA_VPS}([^0-9]|$)" /etc/caddy/sites/*.caddy 2>/dev/null \
        | grep -v "/${DOMINIO}.caddy$" || true)
[[ -z "$OUTRO" ]] || { echo "a porta $PORTA_VPS já é usada por: $OUTRO"; exit 1; }

id "$TUNEL_USER" >/dev/null 2>&1 || useradd -m -s /usr/sbin/nologin "$TUNEL_USER"
install -d -m 700 -o "$TUNEL_USER" -g "$TUNEL_USER" "/home/$TUNEL_USER/.ssh"

# 'restrict' desliga tudo e devolve só o encaminhamento; 'permitlisten' limita o
# -R a esta porta no loopback (o cliente pede exatamente 127.0.0.1:PORTA).
# Exige OpenSSH 7.9+ no servidor. O cliente usa ExitOnForwardFailure, então pedir
# uma porta que a chave não libera derruba o túnel inteiro — por isso a porta do
# config.sh é a única, dos dois lados.
cat > "/home/$TUNEL_USER/.ssh/authorized_keys" <<AUTH
restrict,port-forwarding,permitlisten="127.0.0.1:${PORTA_VPS}" ${PUB}
AUTH
chown "$TUNEL_USER:$TUNEL_USER" "/home/$TUNEL_USER/.ssh/authorized_keys"
chmod 600 "/home/$TUNEL_USER/.ssh/authorized_keys"

# O sshd tem de perceber quando o cliente do túnel morre sem avisar: o PC de casa
# some sem fechar o TCP a cada suspensão ou queda de luz, e sem isto a sessão
# morta segura a porta por até 2h — todo túnel novo leva "remote port forwarding
# failed" e o site devolve 502. É um arquivo GLOBAL do sshd, já criado pelos
# outros túneis; só o crio se faltar, e nunca o sobrescrevo.
ARQ=/etc/ssh/sshd_config.d/60-tunel-keepalive.conf
if [[ ! -f "$ARQ" ]]; then
  install -d -m 755 /etc/ssh/sshd_config.d
  printf 'ClientAliveInterval 30\nClientAliveCountMax 3\n' > "$ARQ"
  chmod 644 "$ARQ"
  # Valida ANTES de recarregar: um sshd_config quebrado aqui custa o acesso à
  # máquina. O reload não derruba sessão aberta — inclusive a que roda isto.
  sshd -t
  systemctl reload ssh 2>/dev/null || systemctl reload sshd
fi

echo "usuário $TUNEL_USER pronto, preso à porta 127.0.0.1:$PORTA_VPS"
REMOTO
