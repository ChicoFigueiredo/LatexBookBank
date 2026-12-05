#!/bin/bash
# Passo 3 (roda daqui, age na VPS) — senha, página "fora do ar" e site no Caddy,
# com proxy para a ponta do túnel.
#
#   ./3-vps-caddy.sh                 # sorteia a senha e mostra no fim (UMA vez)
#   ./3-vps-caddy.sh 'minha-senha'   # usa a que você passar
#   MANTER_SENHA=1 ./3-vps-caddy.sh  # só atualiza o site; não mexe no lbr.auth
#
# Esta VPS hospeda outros sites, então o script é aditivo por princípio: copia
# infra/caddy/$DOMINIO.caddy para /etc/caddy/sites/, passa por `caddy validate`
# com o Caddyfile base (e todos os outros sites) e só ENTÃO recarrega. Se a
# validação falhar, devolve o site e a senha que havia antes e NÃO recarrega:
# o Caddy segue com a configuração anterior. Não lê nem edita outro site. O
# certificado o Caddy emite sozinho (HTTP-01) e o redirect 80→443 também é dele:
# não há passo de certbot.
#
# Pré-requisitos na VPS: Caddy no host (vps/caddy/instalar.sh, no repo da VPS) e
# apache2-utils (htpasswd, só para gerar o hash bcrypt). No DNS: $DOMINIO já
# resolvendo para o IP da VPS (o curinga da zona resolve).
set -euo pipefail
cd "$(dirname "$0")" && source ./config.sh

SITE_CADDY="../caddy/$DOMINIO.caddy"
PAGINA="../caddy/_fora-do-ar.html"
[[ -s "$SITE_CADDY" ]] || { echo "falta $SITE_CADDY"; exit 1; }
[[ -s "$PAGINA" ]] || { echo "falta $PAGINA"; exit 1; }
MANTER_SENHA="${MANTER_SENHA:-}"
SENHA="${1:-$(printf 'lbr-%s-%s-%s' "$(openssl rand -hex 3)" "$(openssl rand -hex 3)" "$(openssl rand -hex 3)")}"

echo "conferindo o DNS de $DOMINIO…"
IP_DOM=$(getent hosts "$DOMINIO" | awk '{print $1}' | head -1 || true)
[[ -n "$IP_DOM" ]] || IP_DOM=$(dig +short "$DOMINIO" A 2>/dev/null | tail -1 || true)
IP_VPS=$(ssh "$VPS" 'curl -s -4 ifconfig.me')
[[ "$IP_DOM" == "$IP_VPS" ]] || {
  echo "  $DOMINIO → ${IP_DOM:-nada} mas a VPS é $IP_VPS"
  echo "  Acerte o DNS antes: o Let's Encrypt valida batendo na porta 80 deste nome."
  exit 1
}
echo "  ok: $IP_DOM"

# Tudo o que vai para a VPS primeiro vai para arquivos provisórios, que o
# 'import /etc/caddy/sites/*.caddy' não enxerga (começam com '.'). O remoto só os
# promove depois de validar. A senha viaja por stdin, nunca por argumento.
ssh "$VPS" 'install -d -m 755 /etc/caddy/sites && cat > /etc/caddy/sites/.lbr.novo' < "$SITE_CADDY"
ssh "$VPS" 'cat > /root/.lbr-pagina.novo' < "$PAGINA"
if [[ -z "$MANTER_SENHA" ]]; then
  printf '%s\n' "$SENHA" | ssh "$VPS" 'umask 077; cat > /root/.lbr-senha.novo'
fi

ssh "$VPS" "DOMINIO='$DOMINIO' USUARIO='$USUARIO_APP' MANTER='$MANTER_SENHA' PAGINA_VPS='$PAGINA_VPS' bash -s" <<'REMOTO'
set -euo pipefail
SEG=/etc/caddy/segredos
AUTH="$SEG/lbr.auth"
SITE="/etc/caddy/sites/$DOMINIO.caddy"
install -d -m 755 "$SEG"

desfazer() {
  # Devolve site e senha ao que havia antes. Sem 'anterior', não havia nada: remove.
  if [[ -e "$SITE.anterior" ]]; then mv -f "$SITE.anterior" "$SITE"; else rm -f "$SITE"; fi
  if [[ -e "$AUTH.anterior" ]]; then mv -f "$AUTH.anterior" "$AUTH"; elif [[ -z "$MANTER" ]]; then rm -f "$AUTH"; fi
}

# A página de "fora do ar": o site novo já aponta para ela.
install -d -m 755 "$PAGINA_VPS"
install -m 644 /root/.lbr-pagina.novo "$PAGINA_VPS/_fora-do-ar.html"
rm -f /root/.lbr-pagina.novo

# A senha: uma linha 'usuario hash-bcrypt'. O hash sai do htpasswd lendo a senha
# por stdin (nunca por argumento) e o ':' dele vira espaço.
rm -f "$AUTH.anterior" "$SITE.anterior"
if [[ -n "$MANTER" ]]; then
  [[ -s "$AUTH" ]] || { echo "MANTER_SENHA=1, mas $AUTH não existe"; exit 1; }
  echo "mantendo a senha que já está em $AUTH"
else
  htpasswd -niB "$USUARIO" < /root/.lbr-senha.novo | sed 's/:/ /' > "$AUTH.novo"
  rm -f /root/.lbr-senha.novo
  [[ -s "$AUTH.novo" ]] || { rm -f "$AUTH.novo"; echo "htpasswd não gerou o hash"; exit 1; }
  [[ -e "$AUTH" ]] && cp -p "$AUTH" "$AUTH.anterior"
  mv "$AUTH.novo" "$AUTH"
fi
chown caddy:caddy "$AUTH"
chmod 600 "$AUTH"

# Promove o site e valida a configuração INTEIRA (Caddyfile base + todos os
# sites). Se o Caddy recusar, devolve o que havia antes e NÃO recarrega.
[[ -e "$SITE" ]] && cp -p "$SITE" "$SITE.anterior"
mv /etc/caddy/sites/.lbr.novo "$SITE"
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  desfazer
  echo "caddy validate recusou o site; mantive a configuração anterior (nada foi recarregado)"
  exit 1
fi
rm -f "$SITE.anterior" "$AUTH.anterior"

# Validar como root pode deixar log e estado do Caddy com dono root, e então o
# caddy.service morre com 'permission denied' (armadilha registrada no repo da
# VPS). Devolve a dona antes de recarregar.
chown -R caddy:caddy /var/log/caddy /var/lib/caddy 2>/dev/null || true

# A senha é lida ao carregar a configuração, então reload basta.
systemctl reload caddy
REMOTO

echo
if [[ -n "$MANTER_SENHA" ]]; then
  echo "Site atualizado, senha mantida. https://$DOMINIO (usuário: $USUARIO_APP)"
else
  echo "───────────────────────────────────────────────"
  echo " https://$DOMINIO"
  echo " usuário: $USUARIO_APP"
  echo " senha:   $SENHA"
  echo "───────────────────────────────────────────────"
  echo "Anote a senha: ela só existe em bcrypt na VPS daqui para a frente."
fi
