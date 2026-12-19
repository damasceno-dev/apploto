#!/usr/bin/env bash
set -euo pipefail

# Safe release rollback script:
# 1. Requires explicit --confirm-rollback (or interactive TTY confirmation).
# 2. Validates and restores the pre-migration backup into a brand-new STAGING database FIRST
#    (live database and running services remain untouched if decryption/checksum/restore fails).
# 3. Only after staging DB is verified: stops api/web and takes an encrypted pre-rollback safety
#    backup of the current live database so post-deploy writes are never silently lost.
# 4. Atomically swaps staging DB into SERVER_DB_NAME, starts the immutable previous images,
#    verifies /health/ready, and only then drops the old renamed database.
#
# Usage:
#   ./infra/scripts/rollback.sh <env-file> --confirm-rollback [--state-dir <dir>] [--api-image <tag>] [--web-image <tag>] [--backup <path>] [--compose-file <path>] [--compose-project <name>]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <env-file> --confirm-rollback [--state-dir <dir>] [--api-image <tag>] [--web-image <tag>] [--backup <path>] [--compose-file <path>] [--compose-project <name>]" >&2
  exit 1
fi

ENV_FILE="$1"
shift

CONFIRM_ROLLBACK="false"
STATE_DIR=""
API_IMAGE_OVERRIDE=""
WEB_IMAGE_OVERRIDE=""
BACKUP_OVERRIDE=""
COMPOSE_FILE="${INFRA_DIR}/docker-compose.prod.yml"
COMPOSE_PROJECT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --confirm-rollback)
      CONFIRM_ROLLBACK="true"
      shift
      ;;
    --state-dir)
      STATE_DIR="$2"
      shift 2
      ;;
    --api-image)
      API_IMAGE_OVERRIDE="$2"
      shift 2
      ;;
    --web-image)
      WEB_IMAGE_OVERRIDE="$2"
      shift 2
      ;;
    --backup)
      BACKUP_OVERRIDE="$2"
      shift 2
      ;;
    --compose-file)
      COMPOSE_FILE="$2"
      shift 2
      ;;
    --compose-project)
      COMPOSE_PROJECT="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Env file not found: $ENV_FILE" >&2
  exit 1
fi

if [[ "$CONFIRM_ROLLBACK" != "true" ]]; then
  if [[ -t 0 ]]; then
    printf "Rollback will replace the live database (after taking a safety backup). Type 'ROLLBACK' to continue: "
    read -r answer
    if [[ "$answer" != "ROLLBACK" ]]; then
      echo "Rollback cancelled." >&2
      exit 1
    fi
  else
    echo "Refusing non-interactive rollback without --confirm-rollback." >&2
    exit 1
  fi
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

STATE_DIR="${STATE_DIR:-${BACKUP_DIR:-/tmp/loto-deploy-state}/release-state}"
state_file="${STATE_DIR}/last-release.env"

if [[ -f "$state_file" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$state_file"
  set +a
fi

ROLLBACK_API_IMAGE="${API_IMAGE_OVERRIDE:-${PREVIOUS_API_IMAGE:-}}"
ROLLBACK_WEB_IMAGE="${WEB_IMAGE_OVERRIDE:-${PREVIOUS_WEB_IMAGE:-}}"
ROLLBACK_BACKUP="${BACKUP_OVERRIDE:-${PRE_MIGRATION_BACKUP:-}}"

if [[ -z "$ROLLBACK_API_IMAGE" || -z "$ROLLBACK_WEB_IMAGE" ]]; then
  echo "Missing previous image tags (pass --api-image and --web-image or ensure ${state_file} has PREVIOUS_*_IMAGE)." >&2
  exit 1
fi

if ! docker image inspect "$ROLLBACK_API_IMAGE" >/dev/null 2>&1; then
  echo "Rollback API image not found locally: ${ROLLBACK_API_IMAGE}" >&2
  exit 1
fi
if ! docker image inspect "$ROLLBACK_WEB_IMAGE" >/dev/null 2>&1; then
  echo "Rollback Web image not found locally: ${ROLLBACK_WEB_IMAGE}" >&2
  exit 1
fi

if [[ -z "$ROLLBACK_BACKUP" || ! -f "$ROLLBACK_BACKUP" ]]; then
  echo "Missing pre-migration backup file: ${ROLLBACK_BACKUP:-<unset>}" >&2
  exit 1
fi

compose_args=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")
if [[ -n "$COMPOSE_PROJECT" ]]; then
  compose_args+=(-p "$COMPOSE_PROJECT")
fi

ts="$(date -u +"%Y%m%dT%H%M%SZ")"
staging_db="${SERVER_DB_NAME}_rollback_${ts}"
old_db="${SERVER_DB_NAME}_pre_rollback_${ts}"
staging_created="false"

cleanup_staging() {
  if [[ "$staging_created" == "true" ]]; then
    docker compose "${compose_args[@]}" exec -T postgres \
      psql -U "$SERVER_DB_USERNAME" -d postgres \
      -c "DROP DATABASE IF EXISTS \"${staging_db}\";" >/dev/null 2>&1 || true
  fi
}
trap cleanup_staging EXIT

echo "[rollback] Creating clean staging database '${staging_db}' (live database '${SERVER_DB_NAME}' is untouched)..."
docker compose "${compose_args[@]}" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U "$SERVER_DB_USERNAME" -d postgres \
  -c "CREATE DATABASE \"${staging_db}\" OWNER \"${SERVER_DB_USERNAME}\";"
staging_created="true"

echo "[rollback] Restoring and verifying backup '${ROLLBACK_BACKUP}' into staging database '${staging_db}'..."
restore_args=("$ENV_FILE" "$ROLLBACK_BACKUP" --target-db "$staging_db" --compose-file "$COMPOSE_FILE")
if [[ -n "$COMPOSE_PROJECT" ]]; then
  restore_args+=(--compose-project "$COMPOSE_PROJECT")
fi
if ! "$SCRIPT_DIR/restore-db.sh" "${restore_args[@]}"; then
  echo "[rollback] ERROR: Backup verification/restore into staging DB failed. Live database '${SERVER_DB_NAME}' and services were NOT touched." >&2
  exit 1
fi

echo "[rollback] Staging database verified. Stopping api and web..."
docker compose "${compose_args[@]}" stop api web

echo "[rollback] Taking pre-rollback safety backup of current live database '${SERVER_DB_NAME}'..."
safety_backup_args=("$ENV_FILE" --compose-file "$COMPOSE_FILE" --prefix pre-rollback --print-path)
if [[ -n "$COMPOSE_PROJECT" ]]; then
  safety_backup_args+=(--compose-project "$COMPOSE_PROJECT")
fi
safety_backup="$("$SCRIPT_DIR/backup-db.sh" "${safety_backup_args[@]}")"
echo "[rollback] Pre-rollback safety backup saved at: ${safety_backup}"

echo "[rollback] Swapping staging database '${staging_db}' into '${SERVER_DB_NAME}'..."
docker compose "${compose_args[@]}" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U "$SERVER_DB_USERNAME" -d postgres <<SQL
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname IN ('${SERVER_DB_NAME}', '${staging_db}') AND pid <> pg_backend_pid();
BEGIN;
ALTER DATABASE "${SERVER_DB_NAME}" RENAME TO "${old_db}";
ALTER DATABASE "${staging_db}" RENAME TO "${SERVER_DB_NAME}";
COMMIT;
SQL
staging_created="false"

echo "[rollback] Starting previous release (api=${ROLLBACK_API_IMAGE}, web=${ROLLBACK_WEB_IMAGE})..."
LOTO_API_IMAGE="$ROLLBACK_API_IMAGE" \
LOTO_WEB_IMAGE="$ROLLBACK_WEB_IMAGE" \
  docker compose "${compose_args[@]}" up -d --no-build api web caddy

echo "[rollback] Verifying API readiness..."
ready="false"
for _ in $(seq 1 30); do
  if docker compose "${compose_args[@]}" exec -T api curl --fail --silent http://127.0.0.1:8080/health/ready >/dev/null 2>&1; then
    ready="true"
    break
  fi
  sleep 2
done

if [[ "$ready" != "true" ]]; then
  echo "[rollback] ERROR: API did not become ready after rollback. Previous live DB preserved as '${old_db}' and safety backup at '${safety_backup}'." >&2
  exit 1
fi

echo "[rollback] Dropping replaced database '${old_db}' (encrypted safety backup retained at '${safety_backup}')..."
docker compose "${compose_args[@]}" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U "$SERVER_DB_USERNAME" -d postgres \
  -c "DROP DATABASE IF EXISTS \"${old_db}\";"

cat > "$state_file" <<EOF
DEPLOY_STATUS=rolled_back
PREVIOUS_API_IMAGE=${ROLLBACK_API_IMAGE}
PREVIOUS_WEB_IMAGE=${ROLLBACK_WEB_IMAGE}
CURRENT_API_IMAGE=${ROLLBACK_API_IMAGE}
CURRENT_WEB_IMAGE=${ROLLBACK_WEB_IMAGE}
PRE_MIGRATION_BACKUP=${ROLLBACK_BACKUP}
PRE_ROLLBACK_SAFETY_BACKUP=${safety_backup}
ROLLED_BACK_AT_UTC=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
EOF
chmod 600 "$state_file"

echo "[rollback] Rollback completed successfully. Safety backup of post-deploy writes: ${safety_backup}"
