#!/usr/bin/env bash
set -euo pipefail
umask 077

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
#   ./infra/scripts/rollback.sh <env-file> --confirm-rollback [--cancel-pending-mail] [--state-dir <dir>] [--api-image <tag>] [--web-image <tag>] [--backup <path>] [--compose-file <path>] [--compose-project <name>]
#
# Pending security mail policy on rollback:
#   By default rollback passes --keep-pending-mail to restore-db.sh so messages that were waiting
#   before a failed deploy are not lost. If SMTP was reachable and delivered messages between the
#   deploy and this rollback, pass --cancel-pending-mail to suppress re-sending them.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <env-file> --confirm-rollback [--cancel-pending-mail] [--state-dir <dir>] [--api-image <tag>] [--web-image <tag>] [--backup <path>] [--compose-file <path>] [--compose-project <name>]" >&2
  exit 1
fi

ENV_FILE="$1"
shift

CONFIRM_ROLLBACK="false"
CANCEL_PENDING_MAIL="false"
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
    --cancel-pending-mail)
      CANCEL_PENDING_MAIL="true"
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
export SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}"
set +a

STATE_DIR="${STATE_DIR:-${BACKUP_DIR:-/tmp/loto-deploy-state}/release-state}"
state_file="${STATE_DIR}/last-release.env"

mkdir -p "$STATE_DIR"
if [[ -f "$state_file" ]]; then
  # Treat release metadata as data, including backup paths containing spaces.
  while IFS='=' read -r key value; do
    case "$key" in
      DEPLOY_STATUS|PREVIOUS_API_IMAGE|PREVIOUS_WEB_IMAGE|PRE_MIGRATION_BACKUP) printf -v "$key" '%s' "$value" ;;
    esac
  done < "$state_file"
fi
if [[ "${DEPLOY_STATUS:-}" == rolled_back && -z "$BACKUP_OVERRIDE" ]]; then
  echo "Already rolled back. Refusing to overwrite subsequent writes."
  exit 0
fi
if [[ ! "$SERVER_DB_NAME" =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,30}$ || ! "$SERVER_DB_USERNAME" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
  echo "Unsafe identifier or database name too long for staging and safety suffixes." >&2
  exit 1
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

phase=verify
cleanup_staging() {
  local rc=$?
  if (( rc != 0 )) && [[ "$phase" != verify ]]; then
    # A lost connection at COMMIT is ambiguous. Only restart the original
    # containers if the original database is positively identified.
    local live_oid
    live_oid="$(docker compose "${compose_args[@]}" exec -T postgres psql -U "$SERVER_DB_USERNAME" -d postgres -Atc "SELECT oid FROM pg_database WHERE datname='$SERVER_DB_NAME'" || true)"
    if [[ -n "$original_oid" && "$live_oid" == "$original_oid" && "${DEPLOY_STATUS:-}" != in_progress ]]; then
      rm -f "$pending"
      echo "Original database still live. Restarting existing containers." >&2
      docker compose "${compose_args[@]}" start api web >&2 || {
        printf 'Retry: docker compose ' >&2
        printf '%q ' "${compose_args[@]}" start api web >&2
        printf '\n' >&2
      }
    elif [[ "$live_oid" == "$restored_oid" && -n "$restored_oid" ]]; then
      echo "Swap committed. Preserve $old_db and $safety_backup. Fix readiness and start the restored release:" >&2
      printf 'LOTO_API_IMAGE=%q LOTO_WEB_IMAGE=%q docker compose ' "$ROLLBACK_API_IMAGE" "$ROLLBACK_WEB_IMAGE" >&2
      printf '%q ' "${compose_args[@]}" up -d --no-build --wait api web caddy >&2
      printf '\n' >&2
    else
      echo "Check pg_database for $SERVER_DB_NAME. Original OID $original_oid, restored OID $restored_oid. Fix PostgreSQL and retry rollback only if the original OID is live." >&2
    fi
  fi
  if [[ "${verify_created:-false}" == true ]]; then
    docker compose "${compose_args[@]}" exec -T postgres dropdb -U "$SERVER_DB_USERNAME" "$verify_db" || echo "Remove verification database $verify_db manually." >&2
  fi
  if [[ "$staging_created" == "true" ]]; then
    docker compose "${compose_args[@]}" exec -T postgres \
      psql -U "$SERVER_DB_USERNAME" -d postgres \
      -c "DROP DATABASE IF EXISTS \"${staging_db}\";" >/dev/null 2>&1 || true
  fi
}
trap cleanup_staging EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

db_oid() {
  docker compose "${compose_args[@]}" exec -T postgres psql -U "$SERVER_DB_USERNAME" -d postgres -Atc "SELECT oid FROM pg_database WHERE datname='$1'"
}

pending="$STATE_DIR/rollback.pending"
resume=false
if [[ -f "$pending" ]]; then
  {
    read -r original_oid
    read -r restored_oid
    read -r saved_db
    IFS= read -r safety_backup
    read -r saved_api
    read -r saved_web
    IFS= read -r saved_backup
  } < "$pending"
  live_oid="$(db_oid "$SERVER_DB_NAME")"
  if [[ -n "$live_oid" && "$live_oid" == "$restored_oid" ]]; then
    if [[ "$saved_api" != "$ROLLBACK_API_IMAGE" || "$saved_web" != "$ROLLBACK_WEB_IMAGE" || "$saved_backup" != "$ROLLBACK_BACKUP" ]]; then
      echo "Committed swap. Retry with --api-image $saved_api --web-image $saved_web --backup $saved_backup" >&2
      exit 1
    fi
    [[ "$saved_db" =~ ^[a-zA-Z0-9_]+$ && "$(db_oid "$saved_db")" == "$original_oid" ]] || exit 1
    old_db="$saved_db"
    resume=true
    phase=start
    echo "Resuming after committed swap. Safety backup: $safety_backup"
  elif [[ -z "$live_oid" || "$live_oid" != "$original_oid" ]]; then
    echo "Unexpected live database OID. Preserve both databases and compare pg_database against $pending before recovery." >&2
    exit 1
  else
    rm "$pending"
  fi
fi

restore_and_swap() {
echo "[rollback] Creating clean staging database '${staging_db}' (live database '${SERVER_DB_NAME}' is untouched)..."
docker compose "${compose_args[@]}" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U "$SERVER_DB_USERNAME" -d postgres \
  -c "CREATE DATABASE \"${staging_db}\" OWNER \"${SERVER_DB_USERNAME}\";"
staging_created="true"

echo "[rollback] Restoring and verifying backup '${ROLLBACK_BACKUP}' into staging database '${staging_db}'..."
restore_args=("$ENV_FILE" "$ROLLBACK_BACKUP" --target-db "$staging_db" --compose-file "$COMPOSE_FILE")
if [[ "$CANCEL_PENDING_MAIL" != "true" ]]; then
  restore_args+=(--keep-pending-mail)
fi
if [[ -n "$COMPOSE_PROJECT" ]]; then
  restore_args+=(--compose-project "$COMPOSE_PROJECT")
fi
if ! "$SCRIPT_DIR/restore-db.sh" "${restore_args[@]}"; then
  echo "[rollback] ERROR: Backup verification/restore into staging DB failed. Live database '${SERVER_DB_NAME}' and services were NOT touched." >&2
  exit 1
fi

original_oid="$(db_oid "$SERVER_DB_NAME")"
restored_oid="$(db_oid "$staging_db")"
[[ -n "$original_oid" && -n "$restored_oid" ]] || exit 1
safety_backup=""
phase=stop
echo "[rollback] Staging database verified. Stopping api and web..."
docker compose "${compose_args[@]}" stop api web

# Prevent sending waiting password resets or invitations to anyone who deleted their account
# between the pre-deploy backup and this rollback.
if [[ "$CANCEL_PENDING_MAIL" != "true" ]]; then
  deleted_ids_csv="$(docker compose "${compose_args[@]}" exec -T postgres \
    psql -v ON_ERROR_STOP=1 -tAc \
    "SELECT COALESCE(string_agg(\"Id\"::text, ','), '') FROM \"Users\" WHERE \"Active\" = false AND \"DeletionReceiptHash\" IS NOT NULL;" \
    -U "$SERVER_DB_USERNAME" -d "$SERVER_DB_NAME" | tr -d '[:space:]')"
  if [[ -n "$deleted_ids_csv" && "$deleted_ids_csv" =~ ^[0-9a-fA-F,-]+$ ]]; then
    cancelled_deleted="$(docker compose "${compose_args[@]}" exec -T postgres \
      psql -v ON_ERROR_STOP=1 -tAc "DO \$\$ DECLARE deleted_ids uuid[] := string_to_array('${deleted_ids_csv}', ',')::uuid[]; BEGIN IF to_regclass('public.\"SecurityMailJobs\"') IS NOT NULL THEN UPDATE \"SecurityMailJobs\" SET \"Status\" = 5, \"RecipientEmail\" = NULL, \"LockedBy\" = NULL, \"LockedUntil\" = NULL, \"CompletedAt\" = COALESCE(\"CompletedAt\", NOW()), \"PurgeAt\" = NOW() + INTERVAL '24 hours', \"LastErrorCode\" = 'ROLLBACK_USER_DELETED' WHERE \"Status\" IN (1, 2) AND \"Kind\" IN (1, 2) AND (\"UserId\" = ANY(deleted_ids) OR (\"InvitationId\" IS NOT NULL AND \"InvitationId\" IN (SELECT i.\"Id\" FROM \"Invitations\" i WHERE i.\"IssuedByUserId\" = ANY(deleted_ids) OR i.\"Email\" IN (SELECT u.\"Email\" FROM \"Users\" u WHERE u.\"Id\" = ANY(deleted_ids))))); UPDATE \"Invitations\" SET \"DeliveryStatus\" = 2 WHERE \"DeliveryStatus\" = 0 AND \"Status\" = 0 AND \"CancelledAt\" IS NULL AND \"Id\" IN (SELECT \"InvitationId\" FROM \"SecurityMailJobs\" WHERE \"LastErrorCode\" = 'ROLLBACK_USER_DELETED' AND \"InvitationId\" IS NOT NULL); END IF; END \$\$; SELECT CASE WHEN to_regclass('public.\"SecurityMailJobs\"') IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM \"SecurityMailJobs\" WHERE \"LastErrorCode\" = 'ROLLBACK_USER_DELETED') END;" \
      -U "$SERVER_DB_USERNAME" -d "$staging_db" | tr -d '[:space:]')"
    echo "[rollback] Cancelled pending mail for accounts deleted since backup (ROLLBACK_USER_DELETED=${cancelled_deleted})."
  fi
fi

echo "[rollback] Taking pre-rollback safety backup of current live database '${SERVER_DB_NAME}'..."
safety_backup_args=("$ENV_FILE" --compose-file "$COMPOSE_FILE" --prefix pre-rollback --print-path)
if [[ -n "$COMPOSE_PROJECT" ]]; then
  safety_backup_args+=(--compose-project "$COMPOSE_PROJECT")
fi
safety_backup="$("$SCRIPT_DIR/backup-db.sh" "${safety_backup_args[@]}")"
echo "[rollback] Pre-rollback safety backup saved at: ${safety_backup}"

# Prove the safety copy can be restored before touching the live database.
verify_db="${SERVER_DB_NAME}_verify_${ts}"
docker compose "${compose_args[@]}" exec -T postgres createdb -U "$SERVER_DB_USERNAME" "$verify_db"
verify_created=true
verify_args=("$ENV_FILE" "$safety_backup" --target-db "$verify_db" --compose-file "$COMPOSE_FILE")
if [[ -n "$COMPOSE_PROJECT" ]]; then verify_args+=(--compose-project "$COMPOSE_PROJECT"); fi
"$SCRIPT_DIR/restore-db.sh" "${verify_args[@]}"
docker compose "${compose_args[@]}" exec -T postgres dropdb -U "$SERVER_DB_USERNAME" "$verify_db"
verify_created=false

# Persist the two OIDs before COMMIT so retrying can never replace later writes.
pending_tmp="$(mktemp "${pending}.XXXXXX")"
printf '%s\n' "$original_oid" "$restored_oid" "$old_db" "$safety_backup" "$ROLLBACK_API_IMAGE" "$ROLLBACK_WEB_IMAGE" "$ROLLBACK_BACKUP" > "$pending_tmp"
mv "$pending_tmp" "$pending"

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

}
if [[ "$resume" != true ]]; then
  restore_and_swap
fi

"$SCRIPT_DIR/pin-images.sh" "$ENV_FILE" "$ROLLBACK_API_IMAGE" "$ROLLBACK_WEB_IMAGE"
echo "[rollback] Pinned previous images in $ENV_FILE. Use explicit image tags for the next upgrade."
echo "[rollback] Starting previous release (api=${ROLLBACK_API_IMAGE}, web=${ROLLBACK_WEB_IMAGE})..."
LOTO_API_IMAGE="$ROLLBACK_API_IMAGE" \
LOTO_WEB_IMAGE="$ROLLBACK_WEB_IMAGE" \
  docker compose "${compose_args[@]}" up -d --wait --wait-timeout 150 --no-build api web caddy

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

state_tmp="$(mktemp "${state_file}.XXXXXX")"
cat > "$state_tmp" <<EOF
DEPLOY_STATUS=rolled_back
PREVIOUS_API_IMAGE=${ROLLBACK_API_IMAGE}
PREVIOUS_WEB_IMAGE=${ROLLBACK_WEB_IMAGE}
CURRENT_API_IMAGE=${ROLLBACK_API_IMAGE}
CURRENT_WEB_IMAGE=${ROLLBACK_WEB_IMAGE}
PRE_MIGRATION_BACKUP=${ROLLBACK_BACKUP}
PRE_ROLLBACK_SAFETY_BACKUP=${safety_backup}
ROLLED_BACK_AT_UTC=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
EOF
mv "$state_tmp" "$state_file"

rm -f "$pending"
phase=verify
echo "[rollback] Dropping replaced database after saving recovery state..."
docker compose "${compose_args[@]}" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U "$SERVER_DB_USERNAME" -d postgres \
  -c "DROP DATABASE IF EXISTS \"${old_db}\";"

echo "[rollback] Rollback completed successfully. Safety backup of post-deploy writes: ${safety_backup}"
