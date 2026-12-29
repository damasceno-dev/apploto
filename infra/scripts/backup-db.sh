#!/usr/bin/env bash
set -euo pipefail
umask 077

# Encrypted PostgreSQL backup with local retention, optional S3/R2 upload, and optional heartbeat alert.
# Usage:
#   ./infra/scripts/backup-db.sh <env-file> [--compose-file <path>] [--compose-project <name>] [--prefix <name>] [--print-path]

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <env-file> [--compose-file <path>] [--compose-project <name>] [--prefix <name>] [--print-path]" >&2
  exit 1
fi

ENV_FILE="$1"
shift

COMPOSE_FILE=""
COMPOSE_PROJECT=""
PREFIX="loto"
PRINT_PATH="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --compose-file)
      COMPOSE_FILE="$2"
      shift 2
      ;;
    --compose-project)
      COMPOSE_PROJECT="$2"
      shift 2
      ;;
    --prefix)
      PREFIX="$2"
      shift 2
      ;;
    --print-path)
      PRINT_PATH="true"
      shift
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

required_vars=(
  SERVER_DB_NAME
  SERVER_DB_USERNAME
  SERVER_DB_PASSWORD
  BACKUP_DIR
  BACKUP_ENCRYPTION_KEY
)

for var_name in "${required_vars[@]}"; do
  if [[ -z "${!var_name:-}" ]]; then
    echo "Missing required variable: $var_name" >&2
    exit 1
  fi
done

RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [[ "$RETENTION_DAYS" -lt 1 ]]; then
  echo "BACKUP_RETENTION_DAYS must be a positive integer." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

timestamp="$(date -u +"%Y%m%dT%H%M%SZ")"
# Multiple safety copies can be requested within the same second.
backup_filename="${PREFIX}_${SERVER_DB_NAME}_${timestamp}_$$.sql.gz.enc"
backup_path="${BACKUP_DIR}/${backup_filename}"
tmp_path="${backup_path}.tmp.$$"
pgpass_file=""

cleanup() {
  rm -f "$tmp_path"
  if [[ -n "$pgpass_file" ]]; then
    rm -f "$pgpass_file"
  fi
}
trap cleanup EXIT

log() {
  if [[ "$PRINT_PATH" == "true" ]]; then
    echo "$*" >&2
  else
    echo "$*"
  fi
}

log "Starting encrypted PostgreSQL backup for database '${SERVER_DB_NAME}'..."

export BACKUP_ENCRYPTION_KEY

if [[ -n "$COMPOSE_FILE" ]]; then
  compose_args=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")
  if [[ -n "$COMPOSE_PROJECT" ]]; then
    compose_args+=(-p "$COMPOSE_PROJECT")
  fi
  # Connects over local Unix socket inside the postgres container (no password in process arguments).
  docker compose "${compose_args[@]}" exec -T postgres \
    pg_dump -U "$SERVER_DB_USERNAME" -d "$SERVER_DB_NAME" --no-owner --no-acl --clean --if-exists \
    | gzip -9 \
    | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_ENCRYPTION_KEY -out "$tmp_path"
else
  db_host="${SERVER_DB_HOST:-127.0.0.1}"
  db_port="${SERVER_DB_PORT:-5432}"
  pgpass_file="$(mktemp)"
  chmod 600 "$pgpass_file"
  printf '%s:%s:%s:%s:%s\n' "$db_host" "$db_port" "$SERVER_DB_NAME" "$SERVER_DB_USERNAME" "$SERVER_DB_PASSWORD" > "$pgpass_file"
  PGPASSFILE="$pgpass_file" \
    pg_dump -h "$db_host" -p "$db_port" -U "$SERVER_DB_USERNAME" -d "$SERVER_DB_NAME" \
      --no-owner --no-acl --clean --if-exists \
    | gzip -9 \
    | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_ENCRYPTION_KEY -out "$tmp_path"
fi

if [[ ! -s "$tmp_path" ]]; then
  echo "Backup failed: encrypted output is empty." >&2
  exit 1
fi

chmod 600 "$tmp_path"
# Never replace a recovery point on a name collision.
ln "$tmp_path" "$backup_path"
rm "$tmp_path"

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$backup_path" > "${backup_path}.sha256"
else
  shasum -a 256 "$backup_path" > "${backup_path}.sha256"
fi
chmod 600 "${backup_path}.sha256"

log "Encrypted backup written: ${backup_path}"

# Prune backups older than retention period, never deleting the newly created backup.
while IFS= read -r old_file; do
  if [[ "$old_file" != "$backup_path" ]]; then
    rm -f "$old_file" "${old_file}.sha256"
    log "Pruned expired backup: ${old_file}"
  fi
done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name "${PREFIX}_${SERVER_DB_NAME}_*.sql.gz.enc" -mtime "+${RETENTION_DAYS}")

# Optional S3-compatible upload (Cloudflare R2). Skipped cleanly when not configured.
if [[ -n "${BACKUP_S3_BUCKET:-}" && -n "${BACKUP_S3_ENDPOINT:-}" && -n "${BACKUP_S3_ACCESS_KEY_ID:-}" && -n "${BACKUP_S3_SECRET_ACCESS_KEY:-}" ]]; then
  if ! command -v aws >/dev/null 2>&1; then
    echo "BACKUP_S3_BUCKET is configured, but 'aws' CLI is not installed." >&2
    exit 1
  fi
  s3_prefix="${BACKUP_S3_PREFIX:-backups}"
  s3_uri="s3://${BACKUP_S3_BUCKET}/${s3_prefix}/${backup_filename}"
  log "Uploading encrypted backup to ${s3_uri} via ${BACKUP_S3_ENDPOINT}..."
  AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-auto}" \
    aws s3 cp "$backup_path" "$s3_uri" --endpoint-url "$BACKUP_S3_ENDPOINT" --only-show-errors
  AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-auto}" \
    aws s3 cp "${backup_path}.sha256" "${s3_uri}.sha256" --endpoint-url "$BACKUP_S3_ENDPOINT" --only-show-errors
  log "Remote upload complete."
else
  log "Remote S3/R2 upload skipped (BACKUP_S3_BUCKET/endpoint/credentials not configured)."
fi

# Optional dead-man-switch heartbeat ping (e.g. UptimeRobot / Healthchecks) so missed/failed backups alert.
if [[ -n "${BACKUP_HEALTHCHECK_URL:-}" ]]; then
  curl -fsS --max-time 10 "$BACKUP_HEALTHCHECK_URL" >/dev/null 2>&1 \
    || log "Warning: backup succeeded, but heartbeat ping to BACKUP_HEALTHCHECK_URL failed."
fi

if [[ "$PRINT_PATH" == "true" ]]; then
  printf '%s\n' "$backup_path"
fi
