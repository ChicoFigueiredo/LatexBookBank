#!/usr/bin/env bash
# Backup do LatexBookBank na nuvem (ADR 0027), no padrão do Backup da VPS:
# restic cifrado e com deduplicação num repositório local, copiado para cada Destino em nuvem.
#
#   1. retrato consistente do banco (API de backup do SQLite, com o app no ar);
#   2. 'restic backup' do retrato + storage + caches do scan para o repositório local;
#   3. 'restic forget' com a retenção (prune só aos domingos ou com --prune);
#   4. 'restic copy' do local para cada Destino ('rclone:<remote>:LatexBookBank/restic').
#
# Uso:  backup-nuvem.sh [motivo]      motivo vira tag do snapshot (padrão: diario).
#       Antes de gravar no banco real:  backup-nuvem.sh antes-<livro>
#
# Configuração por ambiente (todas opcionais):
#   LBB_DATA            pasta data/ do app           (/mnt/d/Chico/LatexBookBank/apps/web/data)
#   LBB_RESTIC_LOCAL    repositório local            (/mnt/bak/LatexBookBank/restic)
#   LBB_STAGING         onde fica o retrato do banco ($HOME/lbb-ensaios/backups/nuvem-staging)
#   LBB_DESTINOS        remotes do rclone            ("GoogleDrive DriveSpeakMaxx")
#   LBB_SO_LOCAL=1      não envia à nuvem (ensaio)
# A senha do restic fica em ~/.config/restic/lbb-senha e nunca vai para log.
set -uo pipefail

LBB_DATA=${LBB_DATA:-/mnt/d/Chico/LatexBookBank/apps/web/data}
REPO_LOCAL=${LBB_RESTIC_LOCAL:-/mnt/bak/LatexBookBank/restic}
STAGING=${LBB_STAGING:-$HOME/lbb-ensaios/backups/nuvem-staging}
DESTINOS=${LBB_DESTINOS:-"GoogleDrive DriveSpeakMaxx"}
PASTA_NUVEM=LatexBookBank
LOG_DIR=$HOME/lbb-ensaios/backups/nuvem-log
RETENCAO=(--keep-daily 7 --keep-weekly 4 --keep-monthly 12)
motivo=${1:-diario}
prune=0; [ "$(date +%u)" = 7 ] && prune=1; [ "${2:-}" = --prune ] && prune=1

export RESTIC_PASSWORD_FILE=$HOME/.config/restic/lbb-senha
export RESTIC_CACHE_DIR=${RESTIC_CACHE_DIR:-$HOME/.cache/restic}
export RCLONE_CONFIG=${RCLONE_CONFIG:-$HOME/.config/rclone/rclone.conf}
export PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin

mkdir -p "$STAGING" "$LOG_DIR"
log_arq="$LOG_DIR/$(date +%F_%H%M)-$motivo.log"
exec > >(tee -a "$log_arq") 2>&1

log() { printf '%s  %s\n' "$(date '+%F %T')" "$*"; }
limpa() { sed -E 's#(://[^:/@ ]+:)[^@ ]*@#\1***@#g; s#([Pp]assword=)[^ &]+#\1***#g'; }
falhou=0

[ -s "$RESTIC_PASSWORD_FILE" ] || { log "ERRO: falta a senha do restic ($RESTIC_PASSWORD_FILE)"; exit 2; }

# 1. Retrato do banco. A API de backup do SQLite dá um arquivo consistente com o app no ar (WAL).
log "retrato do banco → $STAGING/latexbookbank.db"
python3 - "$LBB_DATA/latexbookbank.db" "$STAGING/latexbookbank.db.parcial" <<'PY' || { log "ERRO: retrato do banco falhou"; exit 3; }
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True, timeout=60)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst, pages=4096)
dst.close(); src.close()
PY
mv -f "$STAGING/latexbookbank.db.parcial" "$STAGING/latexbookbank.db"

# 2. Repositório local.
if ! restic -r "$REPO_LOCAL" cat config >/dev/null 2>&1; then
  log "criando o repositório local em $REPO_LOCAL"
  mkdir -p "$REPO_LOCAL" && restic -r "$REPO_LOCAL" init 2>&1 | limpa | tail -n 2
fi
log "restic backup → local (tag $motivo)"
restic -r "$REPO_LOCAL" backup --host lbb --tag lbb --tag "$motivo" \
  "$STAGING/latexbookbank.db" "$LBB_DATA/storage" "$LBB_DATA"/*.json 2>&1 | limpa | tail -n 6 \
  || { log "ERRO: restic backup local falhou"; exit 4; }

log "restic forget → local (${RETENCAO[*]}, prune=$prune)"
if [ "$prune" = 1 ]; then
  restic -r "$REPO_LOCAL" forget --host lbb "${RETENCAO[@]}" --prune 2>&1 | limpa | tail -n 3
else
  restic -r "$REPO_LOCAL" forget --host lbb "${RETENCAO[@]}" 2>&1 | limpa | tail -n 1
fi

# 3. Destinos em nuvem.
if [ "${LBB_SO_LOCAL:-0}" = 1 ]; then log "LBB_SO_LOCAL=1: não envio à nuvem"; exit 0; fi
for d in $DESTINOS; do
  repo="rclone:$d:$PASTA_NUVEM/restic"
  if ! rclone listremotes 2>/dev/null | grep -qx "$d:"; then
    log "Destino '$d': PULADO — remote do rclone não configurado"; falhou=1; continue
  fi
  if ! restic -r "$repo" cat config >/dev/null 2>&1; then
    log "Destino '$d': criando o repositório (mesmos parâmetros de fatiamento do local)"
    restic -r "$repo" init --from-repo "$REPO_LOCAL" --from-password-file "$RESTIC_PASSWORD_FILE" \
      --copy-chunker-params 2>&1 | limpa | tail -n 2 || { log "Destino '$d': ERRO no init"; falhou=1; continue; }
  fi
  log "Destino '$d': restic copy"
  # O Drive devolve erro temporário (500, 403 de cota) no meio da primeira carga, que leva horas. O
  # copy retoma do que já subiu, então insiste em vez de esperar o dia seguinte.
  copiou=0
  for tentativa in 1 2 3 4 5; do
    if restic -r "$repo" copy --from-repo "$REPO_LOCAL" --from-password-file "$RESTIC_PASSWORD_FILE" \
         --host lbb 2>&1 | limpa | tail -n 3; then copiou=1; break; fi
    log "Destino '$d': a cópia caiu (tentativa $tentativa de 5)"
    [ "$tentativa" = 5 ] || sleep $((tentativa * ${LBB_ESPERA_S:-120}))
  done
  if [ "$copiou" = 1 ]; then
    if [ "$prune" = 1 ]; then
      restic -r "$repo" forget --host lbb "${RETENCAO[@]}" --prune 2>&1 | limpa | tail -n 2 || true
    else
      restic -r "$repo" forget --host lbb "${RETENCAO[@]}" 2>&1 | limpa | tail -n 1 || true
    fi
    log "Destino '$d': ok"
  else
    log "Destino '$d': ERRO no copy"; falhou=1
  fi
  timeout 120 rclone copy "$log_arq" "$d:$PASTA_NUVEM/log/" </dev/null >/dev/null 2>&1 || true
done

find "$LOG_DIR" -name '*.log' -mtime +90 -delete 2>/dev/null || true
log "fim (falhou=$falhou)"
exit "$falhou"
