#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────────────────────────────────────
# FinTrack OS Backend — Validação de variáveis de ambiente
# Uso: bash scripts/validate-env.sh
# ─────────────────────────────────────────────────────────────────────────────

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

ok()   { echo -e "  ${GREEN}✔${NC}  $1"; }
warn() { echo -e "  ${YELLOW}⚠${NC}   $1"; }
fail() { echo -e "  ${RED}✗${NC}  $1"; }

# Carrega o .env do diretório atual, se existir. Atenção: `source` SOBRESCREVE as variáveis já
# definidas no ambiente com os valores do arquivo (o .env vence o ambiente nesta validação).
if [ -f .env ]; then
  set -o allexport
  # shellcheck source=/dev/null
  source .env
  set +o allexport
fi

NODE_ENV="${NODE_ENV:-development}"

ERRORS=0

# Remove espaços nas pontas (mesmo critério do `.trim()` em resolveAppEnv/parseCorsOrigins).
trim() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  printf '%s' "$v"
}

# APP_ENV: development | staging | homologation | production (padrão development).
# Implantado = staging | homologation | production. NODE_ENV=production exige APP_ENV e não pode
# usar APP_ENV=development (o boot só avisa; aqui, antes do deploy, reprova).
APP_ENV="$(trim "${APP_ENV:-}")"
APP_ENV_VALID=1
APP_ENV_DEV_ON_PRODUCTION=0
if [ -z "$APP_ENV" ]; then
  if [ "$NODE_ENV" = "production" ]; then
    APP_ENV_VALID=0
  fi
  APP_ENV="development"
  APP_ENV_MISSING=1
else
  APP_ENV_MISSING=0
  case "$APP_ENV" in
    development|staging|homologation|production) ;;
    *) APP_ENV_VALID=0 ;;
  esac
  if [ "$APP_ENV" = "development" ] && [ "$NODE_ENV" = "production" ]; then
    APP_ENV_VALID=0
    APP_ENV_DEV_ON_PRODUCTION=1
  fi
fi

# CORS: fonte escolhida como em parseCorsOrigins — CORS_ORIGINS se não estiver em branco (trim),
# senão o alias CORS_ORIGIN; "tem itens" = sobra algo além de espaços e vírgulas.
CORS_SOURCE=""
CORS_VALUE=""
if [ -n "$(trim "${CORS_ORIGINS:-}")" ]; then
  CORS_SOURCE="CORS_ORIGINS"
  CORS_VALUE="${CORS_ORIGINS}"
elif [ -n "$(trim "${CORS_ORIGIN:-}")" ]; then
  CORS_SOURCE="CORS_ORIGIN"
  CORS_VALUE="${CORS_ORIGIN}"
fi
CORS_ITEMS="${CORS_VALUE//[[:space:],]/}"
CORS_HAS_ITEMS=0
if [ -n "$CORS_ITEMS" ]; then
  CORS_HAS_ITEMS=1
fi

IS_DEPLOYED=0
case "$APP_ENV" in
  staging|homologation|production) IS_DEPLOYED=1 ;;
esac

echo -e "\nValidando variáveis de ambiente (NODE_ENV=${NODE_ENV}, APP_ENV=${APP_ENV})...\n"

check_required() {
  local var="$1"
  local value="${!var:-}"
  if [ -z "$value" ]; then
    fail "${var} não está definida ou está vazia"
    ERRORS=$((ERRORS + 1))
  else
    ok "${var}"
  fi
}

check_optional() {
  local var="$1"
  local value="${!var:-}"
  if [ -z "$value" ]; then
    warn "${var} não definida (opcional)"
  else
    ok "${var}"
  fi
}

# ── Aplicação ─────────────────────────────────────────────────────────────────
echo "  [Aplicação]"
check_required "NODE_ENV"
if [ "$APP_ENV_VALID" -eq 1 ]; then
  ok "APP_ENV (${APP_ENV})"
elif [ "$APP_ENV_MISSING" -eq 1 ]; then
  fail "APP_ENV é obrigatória quando NODE_ENV=production (development | staging | homologation | production)"
  ERRORS=$((ERRORS + 1))
elif [ "$APP_ENV_DEV_ON_PRODUCTION" -eq 1 ]; then
  fail "APP_ENV=development com NODE_ENV=production: a instância subiria sem o endurecimento de ambiente implantado (use staging | homologation | production)"
  ERRORS=$((ERRORS + 1))
else
  fail "APP_ENV=\"${APP_ENV}\" inválida (use development | staging | homologation | production)"
  ERRORS=$((ERRORS + 1))
fi
check_required "PORT"
if [ -z "${APP_TIMEZONE:-}" ]; then
  warn "APP_TIMEZONE não definida (opcional) — usará o padrão America/Sao_Paulo"
elif ! command -v node >/dev/null 2>&1; then
  warn "APP_TIMEZONE (${APP_TIMEZONE}) — node indisponível, fuso validado só no boot"
elif node -e "new Intl.DateTimeFormat('en-CA', { timeZone: process.argv[1] })" "$APP_TIMEZONE" 2>/dev/null; then
  ok "APP_TIMEZONE (${APP_TIMEZONE})"
else
  fail "APP_TIMEZONE=\"${APP_TIMEZONE}\" não é um fuso IANA válido (ex.: America/Sao_Paulo)"
  ERRORS=$((ERRORS + 1))
fi

# ── Banco de dados ────────────────────────────────────────────────────────────
echo ""
echo "  [Banco de dados]"
check_required "DB_HOST"
check_required "DB_PORT"
check_required "DB_USERNAME"
if [ "$IS_DEPLOYED" -eq 1 ] && [ -n "${DATABASE_URL:-}" ] && [ -z "${DB_PASSWORD:-}" ]; then
  ok "DATABASE_URL (credenciais na URL)"
else
  check_required "DB_PASSWORD"
fi
check_required "DB_NAME"

# ── Redis ─────────────────────────────────────────────────────────────────────
echo ""
echo "  [Redis]"
check_required "REDIS_HOST"
check_required "REDIS_PORT"
if [ "$IS_DEPLOYED" -eq 1 ]; then
  check_required "REDIS_PASSWORD"
else
  check_optional "REDIS_PASSWORD"
fi
check_optional "REDIS_TLS"

# ── Endurecimento de ambiente implantado ──────────────────────────────────────
if [ "$IS_DEPLOYED" -eq 1 ]; then
  echo ""
  echo "  [Ambiente implantado: ${APP_ENV}]"
  # Mesma regra de parseCorsOrigins (src/config/cors.config.ts): CORS_ORIGINS, ou o alias legado
  # CORS_ORIGIN quando CORS_ORIGINS está vazia (com trim); a lista escolhida precisa ter ao menos
  # um item não vazio. Formato (https://, sem "*") é validado no boot.
  if [ "$CORS_SOURCE" = "CORS_ORIGINS" ] && [ "$CORS_HAS_ITEMS" -eq 1 ]; then
    ok "CORS_ORIGINS"
  elif [ "$CORS_SOURCE" = "CORS_ORIGIN" ] && [ "$CORS_HAS_ITEMS" -eq 1 ]; then
    warn "CORS_ORIGIN (alias legado) em uso — renomeie para CORS_ORIGINS"
  else
    fail "CORS_ORIGINS não está definida ou está vazia (obrigatória em ambiente implantado)"
    ERRORS=$((ERRORS + 1))
  fi
  if [ "${DB_SSL:-true}" = "false" ]; then
    warn "DB_SSL=false — conexão com o Postgres sem TLS"
  fi
  if [ "${DB_SSL_REJECT_UNAUTHORIZED:-true}" = "false" ]; then
    warn "DB_SSL_REJECT_UNAUTHORIZED=false — certificado do Postgres não é validado"
  fi
  check_optional "DB_SSL_CA"
  check_optional "TRUST_PROXY"
  if [ "$APP_ENV" = "production" ] && [ "${SWAGGER_ENABLED:-false}" = "true" ]; then
    warn "SWAGGER_ENABLED=true — documentação da API exposta em produção"
  fi
fi

# ── Firebase ──────────────────────────────────────────────────────────────────
echo ""
echo "  [Firebase Admin SDK]"
check_required "FIREBASE_PROJECT_ID"
check_required "FIREBASE_PRIVATE_KEY"
check_required "FIREBASE_CLIENT_EMAIL"

# ── WhatsApp (opcionais) ──────────────────────────────────────────────────────
echo ""
echo "  [WhatsApp — opcionais]"
check_optional "WHATSAPP_API_TOKEN"
check_optional "WHATSAPP_PHONE_NUMBER_ID"

# ── CORS (opcional) ───────────────────────────────────────────────────────────
# (Em ambiente implantado a checagem obrigatória já foi feita acima.)
if [ "$IS_DEPLOYED" -eq 0 ]; then
  echo ""
  echo "  [CORS — opcional em development]"
  if [ "$CORS_SOURCE" = "CORS_ORIGIN" ]; then
    warn "CORS_ORIGIN (alias legado) em uso — renomeie para CORS_ORIGINS"
  elif [ "$CORS_SOURCE" = "CORS_ORIGINS" ]; then
    ok "CORS_ORIGINS"
  else
    warn "CORS_ORIGINS não definida (opcional) — usará http://localhost:5173 e :3000"
  fi
fi

# ── Resultado ─────────────────────────────────────────────────────────────────
echo ""
if [ "$ERRORS" -gt 0 ]; then
  echo -e "${RED}  ✗  $ERRORS variável(is) obrigatória(s) ausente(s). Corrija o .env antes de continuar.${NC}\n"
  exit 1
fi

echo -e "${GREEN}  ✔  Todas as variáveis obrigatórias estão definidas.${NC}\n"
