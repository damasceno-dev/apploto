#!/usr/bin/env bash
# C08: Measure encrypted backup, clean staging restore, deploy with migrations (including
# shop-stop window while api/web are down) and full rollback at full 2-year dataset size.
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo "Usage: $0 <env-file> <compose-project> <out-dir>" >&2
  exit 1
fi

ENV_FILE="$1"
PROJECT="$2"
OUT_DIR="$3"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

mkdir -p "$OUT_DIR"
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
export SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}"
set +a

COMPOSE_FILE="${REPO_ROOT}/infra/docker-compose.prod.yml"
COMPOSE_ARGS=(--env-file "$ENV_FILE" -p "$PROJECT" -f "$COMPOSE_FILE")

now_ms() {
  python3 -c 'import time; print(int(time.time() * 1000))'
}

db_stats() {
  docker compose "${COMPOSE_ARGS[@]}" exec -T postgres psql -U "$SERVER_DB_USERNAME" -d "$SERVER_DB_NAME" -Atc \
    "SELECT pg_database_size(current_database()), (SELECT COUNT(*) FROM \"Transactions\"), (SELECT COALESCE(SUM(\"Value\"),0) FROM \"Transactions\" WHERE \"Active\" AND \"Status\"=1), (SELECT COUNT(*) FROM \"DailyCloses\");"
}

before_stats="$(db_stats)"
echo "[C08] Pre-ops DB stats (size_bytes|tx_count|tx_sum|close_count): ${before_stats}"

# 1. Measure encrypted backup
t0="$(now_ms)"
backup_path="$(infra/scripts/backup-db.sh "$ENV_FILE" --compose-file "$COMPOSE_FILE" --compose-project "$PROJECT" --prefix c08-size --print-path)"
t1="$(now_ms)"
backup_ms=$((t1 - t0))
backup_bytes="$(wc -c < "$backup_path" | tr -d '[:space:]')"
echo "[C08] Encrypted backup: ${backup_ms} ms (${backup_bytes} bytes) -> ${backup_path}"

# 2. Measure clean restore into disposable verification database
verify_db="c08_restore_$$"
cleanup() {
  docker compose "${COMPOSE_ARGS[@]}" exec -T postgres dropdb --if-exists -U "$SERVER_DB_USERNAME" "$verify_db" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker compose "${COMPOSE_ARGS[@]}" exec -T postgres createdb -U "$SERVER_DB_USERNAME" "$verify_db"
t0="$(now_ms)"
infra/scripts/restore-db.sh "$ENV_FILE" "$backup_path" --target-db "$verify_db" --compose-file "$COMPOSE_FILE" --compose-project "$PROJECT"
t1="$(now_ms)"
restore_ms=$((t1 - t0))
restored_tx="$(docker compose "${COMPOSE_ARGS[@]}" exec -T postgres psql -U "$SERVER_DB_USERNAME" -d "$verify_db" -Atc 'SELECT COUNT(*) FROM "Transactions";' | tr -d '[:space:]')"
expected_tx="$(printf '%s' "$before_stats" | cut -d'|' -f2)"
if [[ "$restored_tx" != "$expected_tx" ]]; then
  echo "[C08] ERROR: restored tx count (${restored_tx}) != original (${expected_tx})" >&2
  exit 1
fi
docker compose "${COMPOSE_ARGS[@]}" exec -T postgres dropdb -U "$SERVER_DB_USERNAME" "$verify_db"
echo "[C08] Clean restore verified: ${restore_ms} ms (${restored_tx} transactions matched)."

# 3. Measure deploy with migrations AND exact shop downtime (probe Caddy /health/ready every 0.5s)
api_tag="${LOTO_API_IMAGE:-loto-api:local}"
web_tag="${LOTO_WEB_IMAGE:-loto-web:local}"
ready_url="https://localhost:${CADDY_HTTPS_PORT:-8443}/health/ready"
state_dir="${OUT_DIR}/release-state"
rm -rf "$state_dir"

if ! curl -sk --fail --max-time 3 "$ready_url" >/dev/null 2>&1; then
  echo "[C08] ERROR: Pre-deploy readiness probe failed at ${ready_url}" >&2
  exit 1
fi

probe_log="${OUT_DIR}/deploy-probe.log"
: > "$probe_log"
(
  while true; do
    ts_ms="$(python3 -c 'import time; print(int(time.time() * 1000))')"
    if curl -sk --fail --max-time 1 "$ready_url" >/dev/null 2>&1; then
      echo "${ts_ms} UP" >> "$probe_log"
    else
      echo "${ts_ms} DOWN" >> "$probe_log"
    fi
    sleep 0.5
  done
) &
probe_pid=$!

t0="$(now_ms)"
infra/scripts/deploy.sh "$ENV_FILE" --compose-file "$COMPOSE_FILE" --compose-project "$PROJECT" \
  --state-dir "$state_dir" --api-image "$api_tag" --web-image "$web_tag"
t1="$(now_ms)"
deploy_ms=$((t1 - t0))
kill "$probe_pid" 2>/dev/null || true
wait "$probe_pid" 2>/dev/null || true

deploy_downtime_ms="$(python3 - "$probe_log" <<'PY'
import sys
lines = [l.split() for l in open(sys.argv[1]) if l.strip()]
downs = [int(ts) for ts, st in lines if st == "DOWN"]
print(downs[-1] - downs[0] + 500 if downs else 0)
PY
)"
echo "[C08] Deploy completed in ${deploy_ms} ms (shop stop window ~${deploy_downtime_ms} ms)."

# 4. Measure rollback at full size (including staging restore, safety backup, atomic swap & startup)
rb_probe_log="${OUT_DIR}/rollback-probe.log"
: > "$rb_probe_log"
(
  while true; do
    ts_ms="$(python3 -c 'import time; print(int(time.time() * 1000))')"
    if curl -sk --fail --max-time 1 "$ready_url" >/dev/null 2>&1; then
      echo "${ts_ms} UP" >> "$rb_probe_log"
    else
      echo "${ts_ms} DOWN" >> "$rb_probe_log"
    fi
    sleep 0.5
  done
) &
rb_probe_pid=$!

t0="$(now_ms)"
infra/scripts/rollback.sh "$ENV_FILE" --compose-file "$COMPOSE_FILE" --compose-project "$PROJECT" \
  --state-dir "$state_dir" --confirm-rollback
t1="$(now_ms)"
rollback_ms=$((t1 - t0))
kill "$rb_probe_pid" 2>/dev/null || true
wait "$rb_probe_pid" 2>/dev/null || true

rollback_downtime_ms="$(python3 - "$rb_probe_log" <<'PY'
import sys
lines = [l.split() for l in open(sys.argv[1]) if l.strip()]
downs = [int(ts) for ts, st in lines if st == "DOWN"]
print(downs[-1] - downs[0] + 500 if downs else 0)
PY
)"

after_stats="$(db_stats)"
echo "[C08] Rollback completed in ${rollback_ms} ms (shop stop window ~${rollback_downtime_ms} ms)."
echo "[C08] Post-rollback DB stats: ${after_stats}"

if [[ "$after_stats" != "$before_stats" ]]; then
  # DB size in bytes can vary slightly after restore/VACUUM; check exact row counts and sum!
  before_data="$(printf '%s' "$before_stats" | cut -d'|' -f2-4)"
  after_data="$(printf '%s' "$after_stats" | cut -d'|' -f2-4)"
  if [[ "$before_data" != "$after_data" ]]; then
    echo "[C08] ERROR: post-rollback data (${after_data}) != pre-ops data (${before_data})" >&2
    exit 1
  fi
fi

cat > "${OUT_DIR}/c08-results.json" <<JSON
{
  "beforeStats": "${before_stats}",
  "afterStats": "${after_stats}",
  "backupMs": ${backup_ms},
  "backupBytes": ${backup_bytes},
  "restoreMs": ${restore_ms},
  "deployTotalMs": ${deploy_ms},
  "deployShopStopMs": ${deploy_downtime_ms},
  "rollbackTotalMs": ${rollback_ms},
  "rollbackShopStopMs": ${rollback_downtime_ms}
}
JSON

echo "[C08] PASS: Backup, restore, deploy and rollback at full size verified."
