#!/usr/bin/env bash
# C07: Under active idempotent write load, restart PostgreSQL, restart the API, and stop
# the local Mailpit container; verify zero lost/duplicated/half-written financial records,
# identical replay answers for every Idempotency-Key, graceful mail degradation, and exact DB totals.
set -euo pipefail

if [[ $# -lt 4 ]]; then
  echo "Usage: $0 <env-file> <compose-project> <summary-file> <out-dir>" >&2
  exit 1
fi

ENV_FILE="$1"
PROJECT="$2"
SUMMARY_FILE="$3"
OUT_DIR="$4"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

mkdir -p "$OUT_DIR"
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
export SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}"
set +a

PG_PORT="${LOTO_CAPACITY_PG_PORT:-15432}"
API_PORT="${LOTO_CAPACITY_API_PORT:-18080}"
API_URL="http://127.0.0.1:${API_PORT}"
DB_CONN="Host=127.0.0.1;Port=${PG_PORT};Database=${SERVER_DB_NAME};Username=${SERVER_DB_USERNAME};Password=${SERVER_DB_PASSWORD}"
MAIL_PROJECT="${PROJECT}-mail"

# Start disposable Mailpit container on loopback and point API at it so stopping Mailpit
# during load exercises a real live SMTP outage.
SMTP_PORT="${LOTO_C07_SMTP_PORT:-11027}"
MAIL_UI_PORT="${LOTO_C07_MAIL_UI_PORT:-18027}"
LOTO_M8_SMTP_PORT="$SMTP_PORT" \
LOTO_M8_MAIL_UI_PORT="$MAIL_UI_PORT" \
  docker compose -f infra/docker-compose.m8-mail.yml -p "$MAIL_PROJECT" up -d >/dev/null

MAIL_ENV="${OUT_DIR}/c07-mail.env"
umask 077
grep -vE '^SERVER_SECURITY_MAIL_(ENABLED|HOST|PORT|FROM|USERNAME|PASSWORD)=' "$ENV_FILE" > "$MAIL_ENV"
cat >> "$MAIL_ENV" <<EOF
SERVER_SECURITY_MAIL_ENABLED=true
SERVER_SECURITY_MAIL_HOST=host.docker.internal
SERVER_SECURITY_MAIL_PORT=${SMTP_PORT}
SERVER_SECURITY_MAIL_FROM=no-reply@loto.invalid
SERVER_SECURITY_MAIL_USERNAME=
SERVER_SECURITY_MAIL_PASSWORD=
EOF

cleanup() {
  # Restore original API env and remove temporary Mailpit stack + env file.
  SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}" \
    docker compose --env-file "$ENV_FILE" -p "$PROJECT" \
    -f infra/docker-compose.prod.yml -f infra/docker-compose.capacity.yml up -d --no-deps api >/dev/null 2>&1 || true
  docker compose -f infra/docker-compose.m8-mail.yml -p "$MAIL_PROJECT" down -v >/dev/null 2>&1 || true
  rm -f "$MAIL_ENV"
}
trap cleanup EXIT

SERVER_SECURITY_MAIL_PASSWORD="" \
  docker compose --env-file "$MAIL_ENV" -p "$PROJECT" \
  -f infra/docker-compose.prod.yml -f infra/docker-compose.capacity.yml up -d --no-deps api >/dev/null
for _ in $(seq 1 30); do
  if curl --fail --silent --max-time 2 "${API_URL}/health/ready" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

FAULT_SCRIPT="${OUT_DIR}/inject-faults.sh"
cat >"$FAULT_SCRIPT" <<EOF
#!/usr/bin/env bash
set -euo pipefail
echo "[C07-fault] 1/3 Stopping Mailpit (${MAIL_PROJECT})..."
docker compose -f "${REPO_ROOT}/infra/docker-compose.m8-mail.yml" -p "${MAIL_PROJECT}" stop mailpit
sleep 2
echo "[C07-fault] 2/3 Restarting PostgreSQL (${PROJECT})..."
docker compose --env-file "${MAIL_ENV}" -p "${PROJECT}" -f "${REPO_ROOT}/infra/docker-compose.prod.yml" -f "${REPO_ROOT}/infra/docker-compose.capacity.yml" restart postgres
sleep 4
echo "[C07-fault] 3/3 Restarting API (${PROJECT})..."
docker compose --env-file "${MAIL_ENV}" -p "${PROJECT}" -f "${REPO_ROOT}/infra/docker-compose.prod.yml" -f "${REPO_ROOT}/infra/docker-compose.capacity.yml" restart api
echo "[C07-fault] All 3 faults injected."
EOF
chmod +x "$FAULT_SCRIPT"

echo "[C07] Running fault-injection + idempotency replay verification..."
ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release --no-build -- \
  load-fault --base-url "$API_URL" --connection "$DB_CONN" \
  --summary-file "$SUMMARY_FILE" --out-dir "$OUT_DIR" --fault-cmd "$FAULT_SCRIPT"

echo "[C07] PASS: DB restart, API restart, and mail stop lost and duplicated zero financial records."
