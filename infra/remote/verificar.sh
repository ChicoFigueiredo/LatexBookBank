#!/bin/bash
# Diagnóstico da corrente inteira, elo por elo. É o que responder quando o site
# mostrar 502 ou pedir senha para sempre.
#
#   ./verificar.sh                 # tudo que dá para conferir sem a senha
#   SENHA='...' ./verificar.sh     # inclui as conferências autenticadas
#
# Só LÊ: as conferências autenticadas usam GET e dois PATCH numa biblioteca que não
# existe (404 esperado). Nada é criado nem apagado.
cd "$(dirname "$0")" && source ./config.sh
source ../release/config.sh   # RELEASES e PORTA_PROD
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

falhou=0
ok()    { printf '  \033[32mok\033[0m    %s\n' "$1"; }
nao()   { printf '  \033[31mfalha\033[0m %s\n' "$1"; falhou=1; }
aviso() { printf '  \033[33maviso\033[0m %s\n' "$1"; }
dica()  { printf '        ↳ %s\n' "$1"; }
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time "${T:-20}" "$@" 2>/dev/null || echo erro; }

echo
echo "1. o app (a release de produção), aqui (127.0.0.1:$PORTA_LOCAL)"
LOCAL=$(T=5 codigo "http://127.0.0.1:$PORTA_LOCAL/")
if [[ "$LOCAL" =~ ^[23] ]]; then
  ok "respondendo (HTTP $LOCAL)"
else
  nao "nada respondendo em 127.0.0.1:$PORTA_LOCAL (HTTP $LOCAL)"
  dica "systemctl --user restart lbr-app && journalctl --user -u lbr-app -n 30"
  dica "sem release construída: $RAIZ/infra/release/publicar.sh (e systemctl --user restart lbr-app)"
fi

# A release em uso: o link, e o que ela diz ser (sha e data gravados pelo publicar.sh).
if [[ -L "$RELEASES/current" ]]; then
  ok "release em uso: $(basename "$(readlink -f "$RELEASES/current")") ($(grep -m1 '^ref=' "$RELEASES/current/RELEASE" 2>/dev/null || echo 'sem RELEASE'))"
else
  nao "não há $RELEASES/current — nenhuma release publicada"
  dica "$RAIZ/infra/release/publicar.sh"
fi

echo
echo "2. os serviços, aqui"
if [[ "$(systemctl --user is-active lbr-tunel 2>/dev/null)" == "active" ]]; then
  ok "lbr-tunel.service de pé (reinícios: $(systemctl --user show lbr-tunel -p NRestarts --value))"
else
  nao "lbr-tunel.service parado"
  dica "systemctl --user restart lbr-tunel && journalctl --user -u lbr-tunel -n 30"
fi
if [[ "$(systemctl --user is-active lbr-app 2>/dev/null)" == "active" ]]; then
  ok "lbr-app.service de pé"
elif [[ "$LOCAL" =~ ^[23] ]]; then
  aviso "lbr-app.service parado, mas há algo respondendo na $PORTA_LOCAL (iniciado na mão?)"
  dica "não sobe sozinho no boot; pare-o e rode: systemctl --user start lbr-app"
else
  nao "lbr-app.service parado"
fi
# A unidade instalada tem de ser a da release; a de antes rodava o dev server na 28080.
if systemctl --user cat lbr-app 2>/dev/null | grep -q -- "-p $PORTA_PROD"; then
  ok "a unidade lbr-app é a da release (next start na $PORTA_PROD)"
else
  aviso "a unidade lbr-app instalada não roda a release na $PORTA_PROD (ainda é a do dev server?)"
  dica "$RAIZ/infra/remote/4-servico-local.sh"
fi
[[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" == "yes" ]] \
  && ok "linger ligado (sobem no boot, sem login)" \
  || { nao "linger desligado — os serviços só sobem com você logado"; dica "sudo loginctl enable-linger $USER"; }

echo
echo "3. a ponta do túnel, na VPS (127.0.0.1:$PORTA_VPS)"
PONTA=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$VPS" \
  "curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:$PORTA_VPS/" 2>/dev/null || echo erro)
if [[ "$PONTA" =~ ^[23] ]]; then
  ok "a VPS enxerga o app (HTTP $PONTA)"
else
  nao "a VPS não enxerga o app (HTTP $PONTA)"
  dica "se 1 e 2 estão ok, o túnel caiu agora — systemctl --user restart lbr-tunel"
  dica "'remote port forwarding failed' no journal = sessão antiga ainda segura a porta (some em ~90 s)"
fi

echo
echo "4. a porta pública (https://$DOMINIO)"
SEM=$(codigo "https://$DOMINIO/")
[[ "$SEM" == "401" ]] && ok "exige senha (HTTP 401)" || nao "esperava 401 sem senha, veio $SEM"

# O 403 vem ANTES da senha: confere sem credencial nenhuma, então nada disto
# alcança o app nem que o bloqueio estivesse quebrado (viria 401).
while read -r metodo caminho; do
  C=$(codigo -X "$metodo" "https://$DOMINIO$caminho")
  [[ "$C" == "403" ]] && ok "$metodo $caminho barrado antes da senha (HTTP 403)" \
                      || nao "$metodo $caminho devolveu $C, esperava 403"
done <<'ROTAS'
DELETE /api/libraries/x
DELETE /api/publications/x
DELETE /api/scans/x/import
DELETE /api/trash
POST /api/workspaces/import
POST /api/catalog/import
POST /api/catalog/import-batch
POST /api/catalog/attach
ROTAS

if [[ -n "${SENHA:-}" ]]; then
  AUTH=(-u "$USUARIO_APP:$SENHA")
  COM=$(codigo "${AUTH[@]}" "https://$DOMINIO/")
  [[ "$COM" == "200" ]] && ok "abre com a senha (HTTP 200)" || nao "com a senha veio $COM"

  LIB=$(codigo "${AUTH[@]}" "https://$DOMINIO/api/libraries")
  [[ "$LIB" == "200" ]] && ok "GET /api/libraries passa (HTTP 200): o Host chega ao app como 127.0.0.1" \
                        || nao "GET /api/libraries devolveu $LIB (403 = proxy.ts recusou o Host?)"

  # Escrita com o Origin do navegador: o Caddy o troca pelo do app. Biblioteca
  # inexistente => 404 do app; 403 'foreign_origin' seria o proxy.ts barrando.
  CORPO=$(curl -s --max-time 20 "${AUTH[@]}" -X PATCH -H 'Content-Type: application/json' \
          -H "Origin: https://$DOMINIO" -d '{"name":"x"}' "https://$DOMINIO/api/libraries/verificar-inexistente" 2>/dev/null)
  if [[ "$CORPO" == *foreign_* ]]; then
    nao "escrita com o Origin do site foi recusada pelo proxy.ts ($CORPO)"
    dica "o header_up Origin do site do Caddy não está valendo"
  else
    ok "escrita com o Origin do site chega ao app (não é recusada pelo proxy.ts)"
  fi

  EVIL=$(codigo "${AUTH[@]}" -X PATCH -H 'Content-Type: application/json' \
         -H 'Origin: https://evil.example' -d '{"name":"x"}' "https://$DOMINIO/api/libraries/verificar-inexistente")
  [[ "$EVIL" == "403" ]] && ok "Origin de outro site continua recusado (CSRF: HTTP 403)" \
                         || nao "Origin de outro site devolveu $EVIL, esperava 403 — o perímetro do proxy.ts foi furado"

  # Apagar um nó da árvore é edição normal e tem de continuar liberado (id falso: 404 do app).
  NO=$(codigo "${AUTH[@]}" -X DELETE -H "Origin: https://$DOMINIO" \
       "https://$DOMINIO/api/publications/verificar-inexistente/nodes/x")
  [[ "$NO" != "403" && "$NO" != "401" ]] && ok "DELETE de nó da árvore segue liberado (HTTP $NO)" \
                                          || nao "DELETE de nó devolveu $NO — bloqueio largo demais"
else
  aviso "sem SENHA no ambiente: pulei as conferências autenticadas"
fi

echo
echo "5. a página \"fora do ar\" não é testada aqui: para vê-la, pare o app"
echo "   (systemctl --user stop lbr-app) e abra https://$DOMINIO — deve vir a página, com HTTP 502."

echo
[[ $falhou -eq 0 ]] && echo "tudo certo." || echo "há elo quebrado acima."
exit $falhou
