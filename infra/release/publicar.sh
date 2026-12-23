#!/bin/bash
# Publica uma release de produção do LatexBookBank: exporta o commit, instala, builda,
# faz um teste de fumaça e só então vira a `current`. Idempotente: rodar de novo com o
# mesmo commit (no mesmo minuto) reaproveita a release pronta em vez de refazer.
#
#   ./publicar.sh                     # HEAD do repositório principal
#   ./publicar.sh minha-branch        # qualquer ref que o git resolva (branch, tag, sha)
#   ./publicar.sh --sem-reiniciar     # constrói e vira a `current`, mas NÃO reinicia o lbr-app
#   REPO=/caminho/de/um/worktree ./publicar.sh HEAD
#
# O que NUNCA faz: tocar no dev server (28080), no banco ou no storage. O teste de
# fumaça usa a porta de ensaio e só faz GETs leves. O reinício do serviço só acontece
# se o lbr-app instalado for o da release (e não o do dev server de antes) e estiver ativo.
set -euo pipefail
cd "$(dirname "$0")" && source ./config.sh

REINICIAR=1
REF=""
for arg in "$@"; do
  case "$arg" in
    --sem-reiniciar) REINICIAR=0 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    -*) echo "opção desconhecida: $arg"; exit 2 ;;
    *) REF="$arg" ;;
  esac
done
REF="${REF:-HEAD}"

passo() { printf '\n\033[1m== %s\033[0m\n' "$1"; }
morrer() { printf '\033[31mERRO:\033[0m %s\n' "$1" >&2; exit 1; }
# Node e bun do mise.toml do repositório (Node 24; a suíte e o vite exigem 22+).
m() { mise exec -- "$@"; }
codigo() { curl -s -o /dev/null -w '%{http_code}' --max-time "${T:-10}" "$@" 2>/dev/null || echo erro; }
escutando() { ss -lnt "sport = :$1" 2>/dev/null | grep -q LISTEN; }

# ── Antes de tudo ──────────────────────────────────────────────────────────────
[[ -d "$REPO" ]] || morrer "repositório não encontrado: $REPO"
[[ -d "$DADOS" ]] || morrer "pasta de dados não encontrada: $DADOS"
[[ -f "$DADOS/.env.local" ]] || morrer "falta $DADOS/.env.local (de onde vêm os segredos e endereços)"
SHA_COMPLETO=$(git -C "$REPO" rev-parse --verify --quiet "$REF^{commit}") || morrer "ref não resolve a um commit em $REPO: $REF"
SHA=$(git -C "$REPO" rev-parse --short=7 "$SHA_COMPLETO")
NOME="$(date +%Y%m%d-%H%M)-$SHA"
DEST="$RELEASES/$NOME"

mkdir -p "$RELEASES"
# Duas publicações ao mesmo tempo se pisariam (a mesma `current`, o mesmo `prune`).
exec 9>"$RELEASES/.publicar.lock"
flock -n 9 || morrer "já há outra publicação em andamento ($RELEASES/.publicar.lock)"

# O mise recusa configuração não confiável; a pasta das releases e o repositório de onde
# este script roda são nossos.
export MISE_TRUSTED_CONFIG_PATHS="$RELEASES:$(cd ../.. && pwd)"

escutando "$PORTA_ENSAIO" && morrer "a porta de ensaio $PORTA_ENSAIO já está ocupada (outro teste de fumaça em andamento?)"

echo "ref $REF -> $SHA_COMPLETO"
echo "release: $DEST"

PRONTA=0
[[ -f "$DEST/RELEASE" ]] && PRONTA=1

if [[ $PRONTA -eq 1 ]]; then
  passo "release já pronta ($NOME): pulando exportação, build e teste de fumaça"
else
  # Se algo falhar daqui até o RELEASE, a pasta fica marcada como falha (e é varrida
  # na próxima publicação) em vez de parecer uma release boa.
  FUMACA_PID=""
  falhou() {
    local codigo=$?
    [[ $codigo -eq 0 ]] && return 0
    if [[ -n "$FUMACA_PID" ]]; then kill -- "-$FUMACA_PID" 2>/dev/null || true; fi
    if [[ -d "$DEST" && ! -f "$DEST/RELEASE" ]]; then
      rm -rf "$DEST.falhou"; mv "$DEST" "$DEST.falhou"
      echo "a construção falhou (código $codigo); o que sobrou está em $DEST.falhou" >&2
    fi
  }
  trap falhou EXIT

  # ── 1. Exportar o commit ─────────────────────────────────────────────────────
  passo "1/6 exportando $SHA com git archive"
  rm -rf "$DEST"
  mkdir -p "$DEST"
  git -C "$REPO" archive "$SHA_COMPLETO" | tar -x -C "$DEST"

  # ── 2. Dependências ──────────────────────────────────────────────────────────
  passo "2/6 bun install --frozen-lockfile"
  # O @chicofigueiredo/math-derive-wasm é privado (GitHub Packages): o .npmrc da raiz lê o token de
  # NODE_AUTH_TOKEN. Sem a variável, usa o do `gh`, só para este passo; o token nunca é impresso.
  (cd "$DEST" && NODE_AUTH_TOKEN="${NODE_AUTH_TOKEN:-$(gh auth token 2>/dev/null || true)}" m bun install --frozen-lockfile)

  # ── 3. O ambiente da release: os MESMOS dados do dev, por caminho absoluto ───
  passo "3/6 .env.production.local (banco e storage do dev, caminhos absolutos)"
  m node ./gerar-env.mjs "$DADOS" "$DEST/apps/web/.env.production.local"

  # ── 4. Cliente do Prisma + build ─────────────────────────────────────────────
  # O cliente gerado (apps/web/src/generated) não vai no git; é o do schema DESTE commit.
  # `prisma generate` não abre o banco, só exige a variável: aponta para um arquivo que
  # não existe e nunca é criado.
  passo "4/6 prisma generate + next build"
  (cd "$DEST/apps/web" && DATABASE_URL="file:$DEST/.sem-banco.db" m bun run db:generate)
  (cd "$DEST/apps/web" && NODE_ENV=production m bun run build) 2>&1 | tee "$DEST/build.log"
  [[ -f "$DEST/apps/web/.next/BUILD_ID" ]] || morrer "o build não deixou .next/BUILD_ID"

  # ── 5. Teste de fumaça: sobe na porta de ensaio, dois GETs leves, derruba ────
  passo "5/6 teste de fumaça na porta $PORTA_ENSAIO (só GET /, GET /api/libraries)"
  # Com o banco real ocupado (uma varredura longa tem a escrita trancada e a leitura do
  # ensaio falha), FUMACA_BANCO=/caminho/de/um/banco-migrado.db ensaia a release contra
  # um banco descartável: as variáveis do processo valem mais que o .env.production.local.
  # O que se prova é o build, não os dados; o padrão é o banco real, só com GET.
  ENSAIO_ENV=()
  if [[ -n "${FUMACA_BANCO:-}" ]]; then
    [[ -f "$FUMACA_BANCO" ]] || morrer "FUMACA_BANCO não existe: $FUMACA_BANCO"
    mkdir -p "$(dirname "$FUMACA_BANCO")/storage"
    ENSAIO_ENV=(DATABASE_URL="file:$FUMACA_BANCO" STORAGE_ROOT="$(dirname "$FUMACA_BANCO")/storage")
    echo "  (ensaio contra o banco descartável $FUMACA_BANCO, não contra os dados reais)"
  fi
  (
    cd "$DEST/apps/web"
    # setsid: o next start e quem ele gerar ficam num grupo próprio, que derrubamos inteiro.
    env NODE_ENV=production "${ENSAIO_ENV[@]}" setsid mise exec -- node node_modules/next/dist/bin/next start \
      -H 127.0.0.1 -p "$PORTA_ENSAIO" >"$DEST/fumaca.log" 2>&1 &
    echo $! >"$DEST/.fumaca.pid"
  )
  FUMACA_PID=$(cat "$DEST/.fumaca.pid")
  rm -f "$DEST/.fumaca.pid"

  RAIZ_OK=erro
  for _ in $(seq 1 60); do
    RAIZ_OK=$(T=5 codigo "http://127.0.0.1:$PORTA_ENSAIO/")
    [[ "$RAIZ_OK" == "200" ]] && break
    sleep 1
  done
  LIB_OK=$(T=30 codigo "http://127.0.0.1:$PORTA_ENSAIO/api/libraries")

  kill -- "-$FUMACA_PID" 2>/dev/null || true
  for _ in $(seq 1 20); do escutando "$PORTA_ENSAIO" || break; sleep 0.5; done
  if escutando "$PORTA_ENSAIO"; then
    kill -9 -- "-$FUMACA_PID" 2>/dev/null || true
    sleep 1
  fi
  FUMACA_PID=""
  escutando "$PORTA_ENSAIO" && morrer "a porta de ensaio $PORTA_ENSAIO continua escutando depois de derrubar o teste"

  echo "  GET /               -> HTTP $RAIZ_OK"
  echo "  GET /api/libraries  -> HTTP $LIB_OK"
  if [[ "$RAIZ_OK" != "200" || "$LIB_OK" != "200" ]]; then
    echo "--- fim do fumaca.log ---" >&2
    tail -n 25 "$DEST/fumaca.log" >&2 || true
    morrer "o teste de fumaça falhou; a \`current\` NÃO foi alterada"
  fi

  # ── 6. Marca a release como pronta ───────────────────────────────────────────
  {
    echo "sha=$SHA_COMPLETO"
    echo "ref=$REF"
    echo "data=$(date -Is)"
    echo "dados=$DADOS"
    echo "porta=$PORTA_PROD"
  } >"$DEST/RELEASE"
  trap - EXIT
fi

# ── Virar a `current` (atômico: link temporário + mv -T) ─────────────────────────
passo "virando a current para $NOME"
ANTERIOR=""
[[ -L "$RELEASES/current" ]] && ANTERIOR=$(readlink -f "$RELEASES/current")
ln -sfn "$DEST" "$RELEASES/.current.novo"
mv -T "$RELEASES/.current.novo" "$RELEASES/current"
echo "current -> $(readlink "$RELEASES/current")"
[[ -n "$ANTERIOR" && "$ANTERIOR" != "$DEST" ]] && echo "anterior: $ANTERIOR (voltar.sh aponta para ela)"

# ── Reiniciar o serviço, se for o caso ───────────────────────────────────────────
if [[ $REINICIAR -eq 0 ]]; then
  echo "--sem-reiniciar: o serviço $SERVICO não foi tocado. O processo de produção em curso (se houver)"
  echo "segue na release antiga até o próximo restart: systemctl --user restart $SERVICO"
elif ! systemctl --user cat "$SERVICO" >/dev/null 2>&1; then
  echo "serviço $SERVICO não existe: nada a reiniciar (instale com ../remote/4-servico-local.sh)."
elif ! systemctl --user is-active --quiet "$SERVICO"; then
  echo "serviço $SERVICO não está ativo: não o iniciei. Inicie com: systemctl --user start $SERVICO"
elif ! systemctl --user cat "$SERVICO" 2>/dev/null | grep -q -- "-p $PORTA_PROD"; then
  # Proteção: o lbr-app de antes da release roda o DEV SERVER na 28080, e reiniciá-lo
  # interromperia uma varredura em curso sem trazer a release.
  echo "AVISO: o $SERVICO instalado ainda NÃO é o da release (não roda na porta $PORTA_PROD)."
  echo "       Não o reiniciei. Reinstale com ../remote/4-servico-local.sh quando puder."
else
  passo "reiniciando $SERVICO e esperando HTTP 200 na $PORTA_PROD"
  systemctl --user restart "$SERVICO"
  ok=0
  for _ in $(seq 1 90); do
    [[ "$(T=5 codigo "http://127.0.0.1:$PORTA_PROD/")" == "200" ]] && { ok=1; break; }
    sleep 1
  done
  if [[ $ok -eq 1 ]]; then
    echo "  $SERVICO respondendo 200 em 127.0.0.1:$PORTA_PROD"
  else
    echo "O $SERVICO não respondeu 200 em 90 s. Para voltar à release anterior: ./voltar.sh" >&2
    journalctl --user -u "$SERVICO" -n 15 --no-pager >&2 || true
    exit 1
  fi
fi

# ── Limpeza: fica com as $MANTER mais novas, a `current` e a anterior a ela ─────
passo "limpando releases antigas (mantém $MANTER, a current e a anterior)"
rm -rf "$RELEASES"/*.falhou
mapfile -t TODAS < <(cd "$RELEASES" && ls -1d [0-9]*-[0-9]*-* 2>/dev/null | grep -E '^[0-9]{8}-[0-9]{4}-[0-9a-f]{7}$' | sort -r)
ATUAL=$(basename "$(readlink -f "$RELEASES/current")")
PROTEGIDAS=" $ATUAL "
for i in "${!TODAS[@]}"; do
  [[ $i -lt $MANTER ]] && PROTEGIDAS+="${TODAS[$i]} "
  # A anterior à current = a próxima mais velha na lista (ordenada da mais nova à mais velha).
  [[ "${TODAS[$i]}" == "$ATUAL" && -n "${TODAS[$((i + 1))]:-}" ]] && PROTEGIDAS+="${TODAS[$((i + 1))]} "
done
for nome in "${TODAS[@]}"; do
  if [[ "$PROTEGIDAS" != *" $nome "* ]]; then
    echo "  apagando $nome"
    rm -rf "${RELEASES:?}/$nome"
  fi
done

echo
echo "pronto: $NOME (current). Onde fica: $RELEASES/current"
