#!/usr/bin/env bash
set -euo pipefail
umask 077

# Release deployment script:
# 1. Pins the currently running api/web immutable image IDs (survives mutable tag reuse like :prod).
# 2. Preserves an existing good rollback pointer if retrying after an incomplete/failed deploy.
# 3. Stops api and web so zero writes occur between pre-migration backup and migration.
# 4. Takes a pre-migration encrypted PostgreSQL backup.
# 5. Applies EF Core migrations via /app/efbundle (reads ConnectionStrings__DefaultConnection from env, not CLI).
# 6. Starts the new release and marks DEPLOY_STATUS=succeeded only after /health/ready returns 200.
#
# Usage:
#   ./infra/scripts/deploy.sh <env-file> [--api-image <tag>] [--web-image <tag>] [--compose-file <path>] [--compose-project <name>] [--state-dir <dir>]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <env-file> [--api-image <tag>] [--web-image <tag>] [--compose-file <path>] [--compose-project <name>] [--state-dir <dir>]" >&2
  exit 1
fi

ENV_FILE="$1"
shift

API_IMAGE_OVERRIDE=""
WEB_IMAGE_OVERRIDE=""
COMPOSE_FILE="${INFRA_DIR}/docker-compose.prod.yml"
COMPOSE_PROJECT=""
STATE_DIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --api-image)
      API_IMAGE_OVERRIDE="$2"
      shift 2
      ;;
    --web-image)
      WEB_IMAGE_OVERRIDE="$2"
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
    --state-dir)
      STATE_DIR="$2"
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

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
export SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}"
set +a

STATE_DIR="${STATE_DIR:-${BACKUP_DIR:-/tmp/loto-deploy-state}/release-state}"
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

compose_args=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")
if [[ -n "$COMPOSE_PROJECT" ]]; then
  compose_args+=(-p "$COMPOSE_PROJECT")
fi

TARGET_API_IMAGE="${API_IMAGE_OVERRIDE:-${LOTO_API_IMAGE:-loto-api:local}}"
TARGET_WEB_IMAGE="${WEB_IMAGE_OVERRIDE:-${LOTO_WEB_IMAGE:-loto-web:local}}"

state_file="${STATE_DIR}/last-release.env"
if [[ -f "$STATE_DIR/rollback.pending" ]]; then
  echo "Interrupted rollback. Resume rollback.sh with the same arguments before deploying." >&2
  exit 1
fi
prior_status=""
prior_prev_api=""
prior_prev_web=""
prior_pre_backup=""
if [[ -f "$state_file" ]]; then
  prior_status="$(awk -F= '$1=="DEPLOY_STATUS"{print $2}' "$state_file" || true)"
  prior_prev_api="$(awk -F= '$1=="PREVIOUS_API_IMAGE"{print $2}' "$state_file" || true)"
  prior_prev_web="$(awk -F= '$1=="PREVIOUS_WEB_IMAGE"{print $2}' "$state_file" || true)"
  prior_pre_backup="$(awk -F= '$1=="PRE_MIGRATION_BACKUP"{print $2}' "$state_file" || true)"
fi

if [[ "$prior_status" == rolled_back && ( -z "$API_IMAGE_OVERRIDE" || -z "$WEB_IMAGE_OVERRIDE" ) ]]; then
  echo "Rollback is pinned. To upgrade specify --api-image and --web-image explicitly." >&2
  exit 1
fi
release_ts="$(date -u +"%Y%m%dT%H%M%SZ")-$$"
if [[ "$prior_status" == in_progress && ! -s "$prior_pre_backup" ]]; then
  echo "Missing original backup. Restore $prior_pre_backup and its checksum from archive before retrying." >&2
  exit 1
fi
prev_api_image=""
prev_web_image=""

if [[ "$prior_status" == "in_progress" && -n "$prior_prev_api" && -n "$prior_prev_web" && -n "$prior_pre_backup" ]]; then
  # Previous deploy failed before becoming healthy; keep its good rollback target and backup pointer.
  echo "[deploy] Detected incomplete previous deploy; preserving rollback pointer (${prior_prev_api}, ${prior_prev_web})."
  prev_api_image="$prior_prev_api"
  prev_web_image="$prior_prev_web"
else
  # Pin the currently running containers' immutable image IDs so re-using a mutable tag (e.g. :prod)
  # never causes rollback to start the new release again.
  if api_cid="$(docker compose "${compose_args[@]}" ps -q api 2>/dev/null)" && [[ -n "$api_cid" ]]; then
    api_img_id="$(docker inspect --format='{{.Image}}' "$api_cid" 2>/dev/null || true)"
    if [[ -n "$api_img_id" ]]; then
      prev_api_image="loto-api:rollback-${release_ts}"
      docker tag "$api_img_id" "$prev_api_image"
    fi
  fi
  if web_cid="$(docker compose "${compose_args[@]}" ps -q web 2>/dev/null)" && [[ -n "$web_cid" ]]; then
    web_img_id="$(docker inspect --format='{{.Image}}' "$web_cid" 2>/dev/null || true)"
    if [[ -n "$web_img_id" ]]; then
      prev_web_image="loto-web:rollback-${release_ts}"
      docker tag "$web_img_id" "$prev_web_image"
    fi
  fi
fi

echo "[deploy] Ensuring postgres is running and healthy..."
docker compose "${compose_args[@]}" up -d postgres
pg_ready="false"
for _ in $(seq 1 30); do
  if docker compose "${compose_args[@]}" exec -T postgres pg_isready -U "$SERVER_DB_USERNAME" -d "$SERVER_DB_NAME" >/dev/null 2>&1; then
    pg_ready="true"
    break
  fi
  sleep 1
done
if [[ "$pg_ready" != "true" ]]; then
  echo "[deploy] ERROR: PostgreSQL did not become ready in time." >&2
  exit 1
fi

# Preserve project, image and state overrides in recovery instructions.
phase=stopping
deploy_exit() {
  local rc=$?
  if (( rc != 0 )); then
    if [[ "$phase" == stopping && "$prior_status" != in_progress ]]; then
      docker compose "${compose_args[@]}" start api web >&2 || true
    fi
    printf 'Deploy failed during %s. Correct the error, then resume: ' "$phase" >&2
    printf '%q ' "$0" "$ENV_FILE" --state-dir "$STATE_DIR" --compose-file "$COMPOSE_FILE" --compose-project "$COMPOSE_PROJECT" --api-image "$TARGET_API_IMAGE" --web-image "$TARGET_WEB_IMAGE" >&2
    printf '\n' >&2
    if [[ "$phase" != stopping && -n "$prev_api_image" && -n "$prev_web_image" ]]; then
      echo "To return to the pre-migration data after preserving later writes:" >&2
      printf '%q ' "$SCRIPT_DIR/rollback.sh" "$ENV_FILE" --state-dir "$STATE_DIR" --compose-file "$COMPOSE_FILE" --compose-project "$COMPOSE_PROJECT" --confirm-rollback >&2
      printf '\n' >&2
    fi
  fi
}
trap deploy_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# Stop api and web before backup and migration so no writes occur between backup and migration.
echo "[deploy] Stopping api and web before backup and migration..."
docker compose "${compose_args[@]}" stop api web

if [[ "$prior_status" == "in_progress" && -n "$prior_pre_backup" && -f "$prior_pre_backup" ]]; then
  pre_migration_backup="$prior_pre_backup"
  echo "[deploy] Preserving pre-migration backup from initial deploy attempt: ${pre_migration_backup}"
else
  echo "[deploy] Taking pre-migration encrypted backup..."
  backup_args=("$ENV_FILE" --compose-file "$COMPOSE_FILE" --prefix pre-migration --print-path)
  if [[ -n "$COMPOSE_PROJECT" ]]; then
    backup_args+=(--compose-project "$COMPOSE_PROJECT")
  fi
  if ! pre_migration_backup="$("$SCRIPT_DIR/backup-db.sh" "${backup_args[@]}")"; then
    echo "[deploy] ERROR: Pre-migration backup failed before any migration ran." >&2
    exit 1
  fi
  echo "[deploy] Pre-migration backup saved at: ${pre_migration_backup}"
fi

# Persist rollback state with DEPLOY_STATUS=in_progress before mutating database or services.
state_tmp="$(mktemp "${state_file}.XXXXXX")"
cat > "$state_tmp" <<EOF
DEPLOY_STATUS=in_progress
PREVIOUS_API_IMAGE=${prev_api_image}
PREVIOUS_WEB_IMAGE=${prev_web_image}
CURRENT_API_IMAGE=${TARGET_API_IMAGE}
CURRENT_WEB_IMAGE=${TARGET_WEB_IMAGE}
PRE_MIGRATION_BACKUP=${pre_migration_backup}
DEPLOYED_AT_UTC=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
EOF
mv "$state_tmp" "$state_file"

phase=migration
echo "[deploy] Applying EF Core migrations via ${TARGET_API_IMAGE} (/app/efbundle)..."
# efbundle reads ConnectionStrings__DefaultConnection from container environment (no password in CLI args).
LOTO_API_IMAGE="$TARGET_API_IMAGE" \
LOTO_WEB_IMAGE="$TARGET_WEB_IMAGE" \
  docker compose "${compose_args[@]}" run --rm --no-deps api /app/efbundle

phase=startup
"$SCRIPT_DIR/pin-images.sh" "$ENV_FILE" "$TARGET_API_IMAGE" "$TARGET_WEB_IMAGE"
echo "[deploy] Starting release (api=${TARGET_API_IMAGE}, web=${TARGET_WEB_IMAGE})..."
LOTO_API_IMAGE="$TARGET_API_IMAGE" \
LOTO_WEB_IMAGE="$TARGET_WEB_IMAGE" \
  docker compose "${compose_args[@]}" up -d --wait --wait-timeout 150 --no-build api web caddy

echo "[deploy] Verifying API readiness inside container..."
ready="false"
for _ in $(seq 1 30); do
  if docker compose "${compose_args[@]}" exec -T api curl --fail --silent http://127.0.0.1:8080/health/ready >/dev/null 2>&1; then
    ready="true"
    break
  fi
  sleep 2
done

if [[ "$ready" != "true" ]]; then
  echo "[deploy] ERROR: API did not become ready in time." >&2
  exit 1
fi

state_tmp="$(mktemp "${state_file}.XXXXXX")"
cat > "$state_tmp" <<EOF
DEPLOY_STATUS=succeeded
PREVIOUS_API_IMAGE=${prev_api_image}
PREVIOUS_WEB_IMAGE=${prev_web_image}
CURRENT_API_IMAGE=${TARGET_API_IMAGE}
CURRENT_WEB_IMAGE=${TARGET_WEB_IMAGE}
PRE_MIGRATION_BACKUP=${pre_migration_backup}
DEPLOYED_AT_UTC=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
EOF
mv "$state_tmp" "$state_file"

echo "[deploy] Release is live and healthy."
