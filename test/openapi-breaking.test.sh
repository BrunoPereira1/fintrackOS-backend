#!/usr/bin/env bash
# Testes de scripts/openapi-breaking.sh (regra C13, docs/knowledge/api-contract.md §10).
#
# Cada caso roda o script de verdade (oasdiff no container fixado) e confere o exit code e, quando
# falha, o ID do check do oasdiff com severidade `error` — prova que falhou pelo motivo certo e
# que o `.oasdiff-severity-levels.txt` elevou o check. Fixtures em test/fixtures/openapi-breaking/
# (base.json + uma revisão por caso, cada uma com uma única mudança em relação à base).
#
# Uso: npm run openapi:breaking:test  (ou bash test/openapi-breaking.test.sh)
# Sem Docker: localmente PULA com aviso (exit 0, não é aprovação); no CI (CI=true) falha.
# Compatível com bash 3.2 (macOS) e Linux.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SCRIPT="$ROOT/scripts/openapi-breaking.sh"
FIX="$ROOT/test/fixtures/openapi-breaking"

if ! docker info >/dev/null 2>&1; then
  if [ "${CI:-}" = "true" ]; then
    echo "::error::Docker indisponível: os testes do openapi-breaking não podem rodar no CI"
    exit 1
  fi
  echo "AVISO: Docker indisponível — testes do openapi-breaking PULADOS (isso não é aprovação)." >&2
  exit 0
fi

TMP_REPO=$(mktemp -d "${TMPDIR:-/tmp}/openapi-breaking-test.XXXXXX")
cleanup() { rm -rf "$TMP_REPO"; }
trap cleanup EXIT

passed=0
failed=0
failures=''

# run_case <nome> <exit esperado> <regex esperada na saída ou ''> <comando...>
run_case() {
  local name=$1 expected=$2 pattern=$3
  shift 3
  local out status
  set +e
  out=$("$@" 2>&1)
  status=$?
  set -e
  if [ "$status" -ne "$expected" ]; then
    failed=$((failed + 1))
    failures="$failures\n  - $name: exit $status (esperado $expected)"
    printf 'FALHOU  %s — exit %s, esperado %s\n' "$name" "$status" "$expected" >&2
    printf '%s\n' "$out" | sed 's/^/        /' >&2
  elif [ -n "$pattern" ] && ! printf '%s\n' "$out" | grep -Eq -- "$pattern"; then
    failed=$((failed + 1))
    failures="$failures\n  - $name: saída sem /$pattern/"
    printf 'FALHOU  %s — saída sem /%s/\n' "$name" "$pattern" >&2
    printf '%s\n' "$out" | sed 's/^/        /' >&2
  else
    passed=$((passed + 1))
    printf 'ok      %s\n' "$name"
  fi
}

# Regex de um change com severidade error para o check <id> (formato text do oasdiff).
err() { printf '^error[[:space:]]+\\[%s\\]' "$1"; }

# Exit 0 só vale com esta mensagem: prova que o oasdiff rodou e não achou quebra.
OK='^openapi-breaking: nenhuma quebra de contrato'
# Spec que o oasdiff não carrega (exit ≠ 0 e ≠ 1 da ferramenta) → script falha (fail-closed).
TOOL_ERR='oasdiff terminou com código'

# Comparação direta de arquivos: <base> × <revisão>.
pair_case() {
  local name=$1 expected=$2 pattern=$3 base=$4 revision=$5
  shift 5
  run_case "$name" "$expected" "$pattern" \
    bash "$SCRIPT" --base-file "$FIX/$base" --revision-file "$FIX/$revision" "$@"
}
# Mesmo, com base.json como base.
diff_case() {
  local name=$1 expected=$2 pattern=$3 revision=$4
  shift 4
  pair_case "$name" "$expected" "$pattern" base.json "$revision" "$@"
}

echo '# Mudanças aditivas (passam; o .oasdiff-err-ignore.md versionado, só cabeçalho, é o padrão)'
diff_case 'spec idêntica' 0 "$OK" base.json
diff_case 'rota /v2 nova' 0 "$OK" v2-route-added.json
diff_case 'aditivas: campo de entrada opcional, campo de resposta, query opcional, status de erro novo' \
  0 "$OK" additive-changes.json
diff_case 'marcar rota /v1 como deprecated' 0 "$OK" v1-route-deprecated.json

echo '# Spec inválida (fail-closed)'
diff_case 'revisão com JSON inválido' 1 "$TOOL_ERR" invalid-json.json
diff_case "revisão com \$ref quebrado" 1 "$TOOL_ERR" broken-ref.json
pair_case 'base com JSON inválido' 1 "$TOOL_ERR" invalid-json.json base.json

echo '# Quebras que o oasdiff já classifica como ERR'
diff_case 'campo removido da resposta' 1 "$(err response-required-property-removed)" \
  response-required-property-removed.json
diff_case 'rota /v1 removida sem deprecated' 1 "$(err api-path-removed-without-deprecation)" \
  v1-route-removed.json
diff_case 'valor de enum novo em resposta' 1 "$(err response-property-enum-value-added)" \
  response-enum-value-added.json
diff_case 'valor de enum novo em resposta anulável (allOf, --flatten-allof)' 1 \
  "$(err response-property-enum-value-added)" nullable-enum-value-added.json
diff_case 'campo removido de objeto anulável (allOf, --flatten-allof)' 1 \
  "$(err response-required-property-removed)" nullable-nested-property-removed.json
pair_case 'campo removido do item de página paginada (envelope allOf, --flatten-allof)' 1 \
  "$(err response-required-property-removed)" paginated-base.json \
  paginated-item-property-removed.json
diff_case 'format de resposta date-time → date' 1 "$(err response-property-type-changed)" \
  response-format-changed.json
diff_case 'rota pública passa a exigir autenticação (security novo)' 1 \
  "$(err api-security-anonymous-access-removed)" public-route-now-authenticated.json
diff_case 'parâmetro de path renomeado (--include-path-params)' 1 \
  "$(err api-path-removed-without-deprecation)" path-param-renamed.json

echo '# Remoção de algo já deprecated (sancionada pelo oasdiff, elevada a ERR)'
diff_case 'rota /v1 deprecated removida' 1 "$(err api-path-removed-with-deprecation)" \
  v1-deprecated-route-removed.json
diff_case 'rota /v1 deprecated removida + linha no arquivo de exceção' 0 "$OK" \
  v1-deprecated-route-removed.json --err-ignore "$FIX/err-ignore-v1-legacy.md"
diff_case 'linha de exceção de outra rota não mascara remoção' 1 \
  "$(err api-path-removed-without-deprecation)" v1-route-removed.json \
  --err-ignore "$FIX/err-ignore-v1-legacy.md"
diff_case 'cabeçalho do .oasdiff-err-ignore.md versionado não mascara remoção' 1 \
  "$(err api-path-removed-with-deprecation)" v1-deprecated-route-removed.json \
  --err-ignore "$ROOT/.oasdiff-err-ignore.md"
diff_case 'operação /v1 deprecated removida (path continua)' 1 \
  "$(err api-removed-with-deprecation)" v1-deprecated-operation-removed.json
diff_case 'parâmetro de query deprecated removido' 1 \
  "$(err request-parameter-removed-with-deprecation)" deprecated-query-param-removed.json
diff_case 'campo de entrada deprecated removido' 1 \
  "$(err request-property-removed-with-deprecation)" deprecated-request-property-removed.json
diff_case 'campo de resposta deprecated removido' 1 \
  "$(err response-required-property-removed-with-deprecation)" \
  deprecated-response-property-removed.json

echo '# Casos do C13 abaixo de ERR no oasdiff (elevados em .oasdiff-severity-levels.txt)'
diff_case 'parâmetro de query removido' 1 "$(err request-parameter-removed)" \
  query-param-removed.json
diff_case 'campo de entrada removido (forbidNonWhitelisted → 400)' 1 \
  "$(err request-property-removed)" request-property-removed.json
diff_case 'campo opcional removido da resposta' 1 "$(err response-optional-property-removed)" \
  response-optional-property-removed.json
diff_case 'valor de enum removido de resposta' 1 "$(err response-property-enum-value-removed)" \
  response-enum-value-removed.json
diff_case 'status de erro trocado (404 → 422)' 1 "$(err response-non-success-status-removed)" \
  error-status-changed.json
diff_case 'operationId renomeado' 1 "$(err api-operation-id-removed)" operation-id-renamed.json
diff_case 'schema de componente/enumName renomeado (C19)' 1 "$(err api-schema-removed)" \
  schema-renamed.json
diff_case 'schema renomeado + linha components/schemas no arquivo de exceção' 0 "$OK" \
  schema-renamed.json --err-ignore "$FIX/err-ignore-schema-renamed.md"
diff_case 'default de query mudou' 1 "$(err request-parameter-default-value-changed)" \
  query-default-changed.json
diff_case 'default de query removido' 1 "$(err request-parameter-default-value-removed)" \
  query-default-removed.json
diff_case 'pattern de query mudou' 1 "$(err request-parameter-pattern-changed)" \
  query-pattern-changed.json
diff_case 'pattern de campo de entrada mudou' 1 "$(err request-property-pattern-changed)" \
  request-pattern-changed.json

echo '# Modo CI (git): base por ref, revisão = openapi.json de HEAD'
git -C "$TMP_REPO" init -q
git -C "$TMP_REPO" config user.email 'test@example.invalid'
git -C "$TMP_REPO" config user.name 'openapi-breaking test'
git -C "$TMP_REPO" config commit.gpgsign false
git -C "$TMP_REPO" commit -q --allow-empty -m 'sem openapi.json'
c_empty=$(git -C "$TMP_REPO" rev-parse HEAD)
cp "$FIX/base.json" "$TMP_REPO/openapi.json"
git -C "$TMP_REPO" add openapi.json
git -C "$TMP_REPO" commit -q -m 'base'
c_base=$(git -C "$TMP_REPO" rev-parse HEAD)

ci_case() {
  local name=$1 expected=$2 pattern=$3
  shift 3
  # shellcheck disable=SC2016 # $1/$@ expandem no bash filho, de propósito
  run_case "$name" "$expected" "$pattern" \
    bash -c 'cd "$1" && shift && exec bash "$@"' _ "$TMP_REPO" "$SCRIPT" --ci "$@"
}

ci_case 'base sem openapi.json → notice e passa' 0 '^::notice::' --base-ref "$c_empty"
ci_case 'base = HEAD (sem mudança)' 0 "$OK" --base-ref "$c_base"
ci_case 'CI sem --base-ref → erro (não cai em origin/main)' 1 '^::error::.*base-ref'
ci_case 'CI com --base-ref vazio → erro' 1 '^::error::.*base-ref' --base-ref ''
ci_case 'push: before = 000… → warning e passa' 0 '^::warning::' \
  --base-ref 0000000000000000000000000000000000000000 --allow-missing-base-ref
ci_case 'push: before indisponível → warning e passa' 0 '^::warning::' \
  --base-ref 1111111111111111111111111111111111111111 --allow-missing-base-ref
ci_case 'PR: base indisponível → erro' 1 '^::error::' \
  --base-ref 1111111111111111111111111111111111111111

cp "$FIX/v1-deprecated-route-removed.json" "$TMP_REPO/openapi.json"
git -C "$TMP_REPO" commit -q -am 'remove /v1/legacy'
ci_case 'revisão commitada com quebra → falha' 1 "$(err api-path-removed-with-deprecation)" \
  --base-ref "$c_base"

git -C "$TMP_REPO" rm -q openapi.json
git -C "$TMP_REPO" commit -q -m 'remove openapi.json'
ci_case 'revisão sem openapi.json → erro' 1 '^::error::' --base-ref "$c_base"

echo
echo "openapi-breaking: $passed ok, $failed falha(s)"
if [ "$failed" -ne 0 ]; then
  printf 'Falhas:%b\n' "$failures" >&2
  exit 1
fi
