#!/bin/bash
# Volta o site para a release ANTERIOR à que está em uso: aponta a `current` para ela
# (troca atômica) e reinicia o lbr-app. Rodar de novo volta mais uma.
#
#   ./voltar.sh                  # anterior à current
#   ./voltar.sh --sem-reiniciar  # só troca o link; o restart fica por sua conta
#
# Só mexe no link e no serviço. Não apaga release nenhuma, e os dados (banco, storage)
# não são tocados: voltar o CÓDIGO não desfaz migração de banco já aplicada — se a
# release que saiu tinha uma, a anterior pode não entender o schema novo (ver README).
set -euo pipefail
cd "$(dirname "$0")" && source ./config.sh

REINICIAR=1
[[ "${1:-}" == "--sem-reiniciar" ]] && REINICIAR=0

morrer() { printf '\033[31mERRO:\033[0m %s\n' "$1" >&2; exit 1; }
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time "${T:-10}" "$@" 2>/dev/null || echo erro; }

[[ -L "$RELEASES/current" ]] || morrer "não há $RELEASES/current: nada de onde voltar"
ATUAL=$(basename "$(readlink -f "$RELEASES/current")")

# Só conta release completa (tem o RELEASE que o publicar.sh grava no fim).
mapfile -t TODAS < <(cd "$RELEASES" && ls -1d [0-9]*-[0-9]*-* 2>/dev/null | grep -E '^[0-9]{8}-[0-9]{4}-[0-9a-f]{7}$' | sort -r)
ANTERIOR=""
achou=0
for nome in "${TODAS[@]}"; do
  if [[ $achou -eq 1 && -f "$RELEASES/$nome/RELEASE" ]]; then ANTERIOR="$nome"; break; fi
  [[ "$nome" == "$ATUAL" ]] && achou=1
done
[[ -n "$ANTERIOR" ]] || morrer "não há release anterior a $ATUAL em $RELEASES"

echo "current: $ATUAL  ->  $ANTERIOR"
ln -sfn "$RELEASES/$ANTERIOR" "$RELEASES/.current.novo"
mv -T "$RELEASES/.current.novo" "$RELEASES/current"

if [[ $REINICIAR -eq 0 ]]; then
  echo "--sem-reiniciar: reinicie quando quiser: systemctl --user restart $SERVICO"
  exit 0
fi
if ! systemctl --user is-active --quiet "$SERVICO"; then
  echo "$SERVICO não está ativo: link trocado, serviço não iniciado (systemctl --user start $SERVICO)."
  exit 0
fi
if ! systemctl --user cat "$SERVICO" 2>/dev/null | grep -q -- "-p $PORTA_PROD"; then
  echo "AVISO: o $SERVICO instalado não é o da release (não roda na porta $PORTA_PROD); não o reiniciei."
  exit 0
fi
systemctl --user restart "$SERVICO"
for _ in $(seq 1 90); do
  if [[ "$(T=5 codigo "http://127.0.0.1:$PORTA_PROD/")" == "200" ]]; then
    echo "$SERVICO respondendo 200 em 127.0.0.1:$PORTA_PROD, agora em $ANTERIOR"
    exit 0
  fi
  sleep 1
done
morrer "o $SERVICO não respondeu 200 em 90 s depois de voltar para $ANTERIOR (journalctl --user -u $SERVICO -n 30)"
