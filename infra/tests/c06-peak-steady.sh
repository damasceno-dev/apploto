#!/usr/bin/env bash
# C06: Run peak (3 shops opening, selling, counting, closing + manager reports) and steady
# sustained load against the production Compose stack inside the planned 2-CPU / 8-GB limits,
# sampling container memory, PostgreSQL connections and disk usage, and asserting zero errors
# and exact financial totals.
set -euo pipefail

if [[ $# -lt 4 ]]; then
  echo "Usage: $0 <env-file> <compose-project> <summary-file> <out-dir> [--steady-seconds N]" >&2
  exit 1
fi

ENV_FILE="$1"
PROJECT="$2"
SUMMARY_FILE="$3"
OUT_DIR="$4"
shift 4

STEADY_SECONDS=300
while [[ $# -gt 0 ]]; do
  case "$1" in
    --steady-seconds) STEADY_SECONDS="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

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
HTTPS_PORT="${CADDY_HTTPS_PORT:-18445}"
API_URL="http://127.0.0.1:${API_PORT}"
WEB_URL="https://localhost:${HTTPS_PORT}"
DB_CONN="Host=127.0.0.1;Port=${PG_PORT};Database=${SERVER_DB_NAME};Username=${SERVER_DB_USERNAME};Password=${SERVER_DB_PASSWORD}"
COMPOSE_ARGS=(--env-file "$ENV_FILE" -p "$PROJECT" -f infra/docker-compose.prod.yml -f infra/docker-compose.capacity.yml)

sample_telemetry() {
  local label="$1"
  local ts
  ts="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  {
    echo "=== ${label} @ ${ts} ==="
    docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}" \
      "${PROJECT}-postgres-1" "${PROJECT}-api-1" "${PROJECT}-web-1" "${PROJECT}-caddy-1" 2>/dev/null || true
    docker compose "${COMPOSE_ARGS[@]}" exec -T postgres psql -U "$SERVER_DB_USERNAME" -d "$SERVER_DB_NAME" -Atc \
      "SELECT 'pg_connections=' || count(*) || ',active=' || count(*) FILTER (WHERE state='active') || ',db_size_bytes=' || pg_database_size(current_database()) || ',db_size=' || pg_size_pretty(pg_database_size(current_database())) FROM pg_stat_activity WHERE datname = current_database();"
  } >> "${OUT_DIR}/telemetry.log"
}

echo "[C06] Sampling pre-load telemetry..."
sample_telemetry "pre-peak"

echo "[C06] Running peak workload (3 shops x 4 cashboxes + manager reports)..."
ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release --no-build -- \
  load-peak --base-url "$API_URL" --connection "$DB_CONN" --summary-file "$SUMMARY_FILE" --out-dir "$OUT_DIR"

sample_telemetry "post-peak"

echo "[C06] Running steady mixed workload (${STEADY_SECONDS}s, 10 concurrent users across all 3 shops + Caddy/Web HTTPS)..."
sampler_pid=""
(
  while true; do
    sleep 15
    sample_telemetry "steady-sample"
  done
) &
sampler_pid=$!
trap 'if [[ -n "$sampler_pid" ]]; then kill "$sampler_pid" 2>/dev/null || true; fi' EXIT

ASPNETCORE_ENVIRONMENT=Development DOTNET_ENVIRONMENT=Development \
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release --no-build -- \
  load-steady --base-url "$API_URL" --connection "$DB_CONN" --web-url "$WEB_URL" \
  --summary-file "$SUMMARY_FILE" --out-dir "$OUT_DIR" \
  --duration "$STEADY_SECONDS" --concurrency 10

kill "$sampler_pid" 2>/dev/null || true
sampler_pid=""
sample_telemetry "post-steady"

echo "[C06] PASS: Peak and steady runs finished with zero unexpected errors and verified totals."
