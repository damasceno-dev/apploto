#!/usr/bin/env bash
set -euo pipefail

# Decrypt and atomically restore an encrypted PostgreSQL backup created by backup-db.sh.
# Refuses to overwrite the live SERVER_DB_NAME without --confirm-overwrite.
# Requires companion .sha256 checksum unless --skip-checksum is explicitly passed.
# Runs psql inside a single transaction (--single-transaction -v ON_ERROR_STOP=1).
#
# Usage:
#   ./infra/scripts/restore-db.sh <env-file> <backup-file> [--target-db <db>] [--confirm-overwrite] [--skip-checksum] [--keep-pending-mail] [--compose-file <path>] [--compose-project <name>]

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <env-file> <backup-file> [--target-db <db>] [--confirm-overwrite] [--skip-checksum] [--keep-pending-mail] [--compose-file <path>] [--compose-project <name>]" >&2
  exit 1
fi

ENV_FILE="$1"
BACKUP_FILE="$2"
shift 2

TARGET_DB=""
CONFIRM_OVERWRITE="false"
SKIP_CHECKSUM="false"
KEEP_PENDING_MAIL="false"
COMPOSE_FILE=""
COMPOSE_PROJECT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target-db)
      TARGET_DB="$2"
      shift 2
      ;;
    --confirm-overwrite)
      CONFIRM_OVERWRITE="true"
      shift
      ;;
    --skip-checksum)
      SKIP_CHECKSUM="true"
      shift
      ;;
    --keep-pending-mail)
      KEEP_PENDING_MAIL="true"
      shift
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

if [[ ! -f "$BACKUP_FILE" ]]; then
  echo "Backup file not found: $BACKUP_FILE" >&2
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
  BACKUP_ENCRYPTION_KEY
)

for var_name in "${required_vars[@]}"; do
  if [[ -z "${!var_name:-}" ]]; then
    echo "Missing required variable: $var_name" >&2
    exit 1
  fi
done

TARGET_DB="${TARGET_DB:-$SERVER_DB_NAME}"

if [[ "$TARGET_DB" == "$SERVER_DB_NAME" && "$CONFIRM_OVERWRITE" != "true" ]]; then
  echo "Refusing to restore directly into live database '${SERVER_DB_NAME}' without --confirm-overwrite." >&2
  echo "Pass --target-db <new_db> to restore into a clean database, or --confirm-overwrite to overwrite '${SERVER_DB_NAME}'." >&2
  exit 1
fi

# Require companion SHA-256 checksum by default.
if [[ "$SKIP_CHECKSUM" != "true" ]]; then
  if [[ ! -f "${BACKUP_FILE}.sha256" ]]; then
    echo "Missing required checksum file: ${BACKUP_FILE}.sha256 (pass --skip-checksum only if intentionally bypassing)." >&2
    exit 1
  fi
  echo "Verifying backup checksum..."
  expected_hash="$(awk '{print $1}' "${BACKUP_FILE}.sha256")"
  if command -v sha256sum >/dev/null 2>&1; then
    actual_hash="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
  else
    actual_hash="$(shasum -a 256 "$BACKUP_FILE" | awk '{print $1}')"
  fi
  if [[ "$expected_hash" != "$actual_hash" ]]; then
    echo "Checksum mismatch for ${BACKUP_FILE}!" >&2
    exit 1
  fi
  echo "Checksum verified."
fi

pgpass_file=""
decrypted_sql="$(mktemp)"
chmod 600 "$decrypted_sql"

cleanup() {
  rm -f "$decrypted_sql"
  if [[ -n "$pgpass_file" ]]; then
    rm -f "$pgpass_file"
  fi
}
trap cleanup EXIT

export BACKUP_ENCRYPTION_KEY

start_ms="$(python3 -c 'import time; print(int(time.time() * 1000))' 2>/dev/null || echo $(( $(date +%s) * 1000 )))"

echo "Decrypting and verifying '${BACKUP_FILE}'..."
if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY -in "$BACKUP_FILE" \
    | gunzip > "$decrypted_sql"; then
  echo "Decryption or decompression failed (wrong BACKUP_ENCRYPTION_KEY or corrupt backup)." >&2
  exit 1
fi

if [[ ! -s "$decrypted_sql" ]]; then
  echo "Decrypted SQL output is empty." >&2
  exit 1
fi

echo "Restoring into database '${TARGET_DB}' inside a single transaction..."

if [[ -n "$COMPOSE_FILE" ]]; then
  compose_args=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")
  if [[ -n "$COMPOSE_PROJECT" ]]; then
    compose_args+=(-p "$COMPOSE_PROJECT")
  fi
  docker compose "${compose_args[@]}" exec -T postgres \
    psql --single-transaction -v ON_ERROR_STOP=1 -U "$SERVER_DB_USERNAME" -d "$TARGET_DB" < "$decrypted_sql" >/dev/null

  migrations_count="$(docker compose "${compose_args[@]}" exec -T postgres \
    psql -tAc 'SELECT COUNT(*) FROM "__EFMigrationsHistory";' -U "$SERVER_DB_USERNAME" -d "$TARGET_DB" | tr -d '[:space:]')"

  if [[ "$KEEP_PENDING_MAIL" != "true" ]]; then
    suppressed_mail="$(docker compose "${compose_args[@]}" exec -T postgres \
      psql -v ON_ERROR_STOP=1 -tAc "DO \$\$ BEGIN IF to_regclass('public.\"SecurityMailJobs\"') IS NOT NULL THEN UPDATE \"SecurityMailJobs\" SET \"Status\" = 5, \"RecipientEmail\" = NULL, \"LockedBy\" = NULL, \"LockedUntil\" = NULL, \"CompletedAt\" = COALESCE(\"CompletedAt\", NOW()), \"PurgeAt\" = NOW() + INTERVAL '24 hours', \"LastErrorCode\" = 'RESTORE_SUPPRESSED' WHERE \"Status\" IN (1, 2); UPDATE \"Invitations\" SET \"DeliveryStatus\" = 2 WHERE \"DeliveryStatus\" = 0 AND \"Status\" = 0 AND \"CancelledAt\" IS NULL AND \"Id\" IN (SELECT \"InvitationId\" FROM \"SecurityMailJobs\" WHERE \"LastErrorCode\" = 'RESTORE_SUPPRESSED' AND \"InvitationId\" IS NOT NULL); END IF; END \$\$; SELECT CASE WHEN to_regclass('public.\"SecurityMailJobs\"') IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM \"SecurityMailJobs\" WHERE \"LastErrorCode\" = 'RESTORE_SUPPRESSED') END;" \
      -U "$SERVER_DB_USERNAME" -d "$TARGET_DB" | tr -d '[:space:]')"
    echo "Pending security mail suppressed in restored database (RESTORE_SUPPRESSED=${suppressed_mail}; pass --keep-pending-mail to preserve)."
  else
    echo "Pending security mail preserved in restored database (--keep-pending-mail)."
  fi
else
  db_host="${SERVER_DB_HOST:-127.0.0.1}"
  db_port="${SERVER_DB_PORT:-5432}"
  pgpass_file="$(mktemp)"
  chmod 600 "$pgpass_file"
  printf '%s:%s:%s:%s:%s\n' "$db_host" "$db_port" "$TARGET_DB" "$SERVER_DB_USERNAME" "$SERVER_DB_PASSWORD" > "$pgpass_file"

  PGPASSFILE="$pgpass_file" \
    psql --single-transaction -v ON_ERROR_STOP=1 -h "$db_host" -p "$db_port" -U "$SERVER_DB_USERNAME" -d "$TARGET_DB" < "$decrypted_sql" >/dev/null

  migrations_count="$(PGPASSFILE="$pgpass_file" \
    psql -tAc 'SELECT COUNT(*) FROM "__EFMigrationsHistory";' -h "$db_host" -p "$db_port" -U "$SERVER_DB_USERNAME" -d "$TARGET_DB" | tr -d '[:space:]')"

  if [[ "$KEEP_PENDING_MAIL" != "true" ]]; then
    suppressed_mail="$(PGPASSFILE="$pgpass_file" \
      psql -v ON_ERROR_STOP=1 -tAc "DO \$\$ BEGIN IF to_regclass('public.\"SecurityMailJobs\"') IS NOT NULL THEN UPDATE \"SecurityMailJobs\" SET \"Status\" = 5, \"RecipientEmail\" = NULL, \"LockedBy\" = NULL, \"LockedUntil\" = NULL, \"CompletedAt\" = COALESCE(\"CompletedAt\", NOW()), \"PurgeAt\" = NOW() + INTERVAL '24 hours', \"LastErrorCode\" = 'RESTORE_SUPPRESSED' WHERE \"Status\" IN (1, 2); UPDATE \"Invitations\" SET \"DeliveryStatus\" = 2 WHERE \"DeliveryStatus\" = 0 AND \"Status\" = 0 AND \"CancelledAt\" IS NULL AND \"Id\" IN (SELECT \"InvitationId\" FROM \"SecurityMailJobs\" WHERE \"LastErrorCode\" = 'RESTORE_SUPPRESSED' AND \"InvitationId\" IS NOT NULL); END IF; END \$\$; SELECT CASE WHEN to_regclass('public.\"SecurityMailJobs\"') IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM \"SecurityMailJobs\" WHERE \"LastErrorCode\" = 'RESTORE_SUPPRESSED') END;" \
      -h "$db_host" -p "$db_port" -U "$SERVER_DB_USERNAME" -d "$TARGET_DB" | tr -d '[:space:]')"
    echo "Pending security mail suppressed in restored database (RESTORE_SUPPRESSED=${suppressed_mail}; pass --keep-pending-mail to preserve)."
  else
    echo "Pending security mail preserved in restored database (--keep-pending-mail)."
  fi
fi

end_ms="$(python3 -c 'import time; print(int(time.time() * 1000))' 2>/dev/null || echo $(( $(date +%s) * 1000 )))"
elapsed_ms=$((end_ms - start_ms))

echo "Restore completed in ${elapsed_ms} ms. Applied migrations present: ${migrations_count}."
