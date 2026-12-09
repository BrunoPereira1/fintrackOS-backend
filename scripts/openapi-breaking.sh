#!/usr/bin/env bash
# Checagem de quebra de contrato do openapi.json (regra C13 — docs/knowledge/api-contract.md §10):
# dentro de /v1 só mudanças aditivas; quebra → /v2 da rota, com decisão do usuário.
#
# Roda o oasdiff num container fixado por digest, sem rede, com o sistema de arquivos só de leitura
# e só os dois specs + os dois arquivos de configuração montados (nada é enviado para fora).
#
# Uso:
#   scripts/openapi-breaking.sh                      local: base = origin/main:openapi.json,
#                                                    revisão = export atual do código (temporário)
#   scripts/openapi-breaking.sh --base-ref REF       local com outra base (ex.: HEAD~1)
#   scripts/openapi-breaking.sh --ci --base-ref REF  CI: revisão = openapi.json commitado em HEAD
#       [--allow-missing-base-ref]                   REF = 000… ou objeto ausente → ::warning::, exit 0
#   scripts/openapi-breaking.sh --base-file A --revision-file B   compara dois arquivos (testes)
#   [--err-ignore ARQ]                               exceções (padrão: .oasdiff-err-ignore.md)
#
# Exit: 0 = sem quebra (ou base sem openapi.json → ::notice::); 1 = quebra ou erro (fail-closed).
# Compatível com bash 3.2 (macOS) e Linux.
set -euo pipefail

# Única referência da imagem (atualização manual: docs/knowledge/integrations.md, linha oasdiff).
OASDIFF_IMAGE='tufin/oasdiff:v1.42.0@sha256:e40b7fc48900e9d25da18a3dfe0d81b6df2ffa15f3e118b93ee75292ce3b7f6e'

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SPEC_PATH='openapi.json'
SEVERITY_FILE="$ROOT/.oasdiff-severity-levels.txt"
ERR_IGNORE_FILE="$ROOT/.oasdiff-err-ignore.md"

ci=false
allow_missing_base_ref=false
base_ref=''
base_file=''
revision_file=''

# Mensagens no formato de workflow command (::error::) no GitHub Actions e no modo --ci.
in_actions() { [ "${GITHUB_ACTIONS:-}" = 'true' ] || [ "$ci" = true ]; }
die() {
  if in_actions; then echo "::error::$1"; else echo "ERRO: $1" >&2; fi
  exit 1
}
usage() { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --ci) ci=true ;;
    --allow-missing-base-ref) allow_missing_base_ref=true ;;
    --base-ref)
      [ $# -ge 2 ] || die '--base-ref exige um valor'
      base_ref=$2
      shift
      ;;
    --base-file)
      [ $# -ge 2 ] || die '--base-file exige um valor'
      base_file=$2
      shift
      ;;
    --revision-file)
      [ $# -ge 2 ] || die '--revision-file exige um valor'
      revision_file=$2
      shift
      ;;
    --err-ignore)
      [ $# -ge 2 ] || die '--err-ignore exige um valor'
      ERR_IGNORE_FILE=$2
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) die "argumento desconhecido: $1 (veja --help)" ;;
  esac
  shift
done

if [ -n "$base_file" ] || [ -n "$revision_file" ]; then
  if [ -z "$base_file" ] || [ -z "$revision_file" ]; then
    die '--base-file e --revision-file vão juntos'
  fi
  if [ -n "$base_ref" ] || [ "$ci" = true ]; then
    die '--base-file/--revision-file não combinam com --ci/--base-ref'
  fi
fi
[ -f "$SEVERITY_FILE" ] || die "arquivo de severidade ausente: $SEVERITY_FILE"
[ -f "$ERR_IGNORE_FILE" ] || die "arquivo de exceções ausente: $ERR_IGNORE_FILE"
command -v docker >/dev/null 2>&1 || die 'docker não encontrado (o oasdiff roda em container)'

WORK=$(mktemp -d "${TMPDIR:-/tmp}/openapi-breaking.XXXXXX")
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

if [ -n "$base_file" ]; then
  [ -f "$base_file" ] || die "base não encontrada: $base_file"
  [ -f "$revision_file" ] || die "revisão não encontrada: $revision_file"
  cp "$base_file" "$WORK/base.json"
  cp "$revision_file" "$WORK/revision.json"
  base_label=$base_file
  revision_label=$revision_file
else
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die 'fora de um repositório git'
  if [ -z "$base_ref" ]; then
    # No CI a base vem sempre explícita (HEAD^1 / before): ref vazia é bug do workflow, e cair
    # em origin/main compararia contra a base errada.
    [ "$ci" = false ] || die '--ci exige --base-ref não vazio'
    base_ref='origin/main'
  fi

  # Base: REF:openapi.json. Ref inexistente → erro (PR/local) ou aviso (push com before = 000…/
  # objeto ausente, --allow-missing-base-ref). Ref sem o arquivo → aviso e passa (primeiro export).
  if printf '%s' "$base_ref" | grep -Eq '^0+$' ||
    ! git rev-parse --verify --quiet "${base_ref}^{commit}" >/dev/null; then
    if [ "$allow_missing_base_ref" = true ]; then
      echo "::warning::openapi-breaking: base '$base_ref' indisponível (push novo/force-push?); checagem de quebra pulada"
      exit 0
    fi
    hint=''
    [ "$ci" = false ] && hint=' (rode git fetch origin main)'
    die "base '$base_ref' não encontrada no repositório$hint"
  fi
  if ! git cat-file -e "${base_ref}:${SPEC_PATH}" 2>/dev/null; then
    echo "::notice::openapi-breaking: $SPEC_PATH não existe em '$base_ref'; nada a comparar"
    exit 0
  fi
  git show "${base_ref}:${SPEC_PATH}" >"$WORK/base.json"
  base_label="$base_ref:$SPEC_PATH"

  if [ "$ci" = true ]; then
    # CI: o contrato publicado é o arquivo commitado (o job e2e garante que bate com o código).
    git cat-file -e "HEAD:${SPEC_PATH}" 2>/dev/null ||
      die "$SPEC_PATH não está commitado na revisão (HEAD) — rode npm run openapi:export e commite"
    git show "HEAD:${SPEC_PATH}" >"$WORK/revision.json"
    revision_label="HEAD:$SPEC_PATH"
  else
    # Local: compara com o código atual (inclui mudanças não commitadas), sem tocar no openapi.json.
    echo "Gerando o OpenAPI do código atual (npm run openapi:export -> arquivo temporário)..."
    (cd "$ROOT" && npm run --silent openapi:export -- "$WORK/revision.json") >/dev/null ||
      die 'npm run openapi:export falhou'
    revision_label='código atual (export temporário)'
  fi
fi

cp "$SEVERITY_FILE" "$WORK/severity-levels.txt"
cp "$ERR_IGNORE_FILE" "$WORK/err-ignore.md"
chmod a+r "$WORK"/*
chmod a+rx "$WORK"

# Pull com 2 tentativas (espera 5 s entre elas) — falha transitória do registry não vira CI vermelho
# à toa; falha persistente sim (fail-closed).
if ! docker image inspect "$OASDIFF_IMAGE" >/dev/null 2>&1; then
  pulled=false
  for attempt in 1 2; do
    if docker pull --quiet "$OASDIFF_IMAGE" >/dev/null; then
      pulled=true
      break
    fi
    [ "$attempt" -lt 2 ] && sleep $((attempt * 5))
  done
  [ "$pulled" = true ] ||
    die "não foi possível baixar $OASDIFF_IMAGE (digest fixado; não troque por tag solta)"
fi

echo "oasdiff breaking: base = $base_label | revisão = $revision_label"
set +e
docker run --rm --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges \
  --pids-limit 128 --memory 512m \
  --user "$(id -u):$(id -g)" \
  -v "$WORK:/specs:ro" -w /specs \
  "$OASDIFF_IMAGE" breaking base.json revision.json \
  --fail-on ERR \
  --severity-levels severity-levels.txt \
  --err-ignore err-ignore.md \
  --flatten-allof \
  --include-path-params \
  --allow-external-refs=false \
  --lang en --color never --format text
status=$?
set -e

case "$status" in
  0) echo "openapi-breaking: nenhuma quebra de contrato (C13)" ;;
  1)
    die 'quebra de contrato dentro de /v1 (C13): torne a mudança aditiva, ou — com decisão do usuário — crie a /v2 da rota ou registre a exceção em .oasdiff-err-ignore.md (docs/knowledge/api-contract.md §10)'
    ;;
  *) die "oasdiff terminou com código $status (erro da ferramenta ou spec inválida)" ;;
esac
