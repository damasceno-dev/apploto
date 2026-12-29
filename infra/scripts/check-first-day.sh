#!/usr/bin/env bash
# POSTGRES_USER and positional arguments expand inside the container.
# shellcheck disable=SC2016
set -euo pipefail
umask 077
file=${1:?Informe o arquivo de configuração}
project=${2:-loto-prod}
compose=infra/docker-compose.prod.yml
args=(--compose-file "$compose" --compose-project "$project")
db="conferencia_$(openssl rand -hex 10)"
postgres() {
  if grep -q '^SERVER_SECURITY_MAIL_PASSWORD=' "$file"; then
    docker compose --env-file "$file" -f "$compose" -p "$project" exec -T postgres "$@"
  else
    SERVER_SECURITY_MAIL_PASSWORD="" docker compose --env-file "$file" -f "$compose" -p "$project" exec -T postgres "$@"
  fi
}
backup=$(infra/scripts/backup-db.sh "$file" "${args[@]}" --print-path)
cleanup() {
  postgres sh -c 'dropdb -U "$POSTGRES_USER" "$1"' sh "$db" || {
    echo "Falha ao excluir a cópia. Solicite ao suporte a remoção imediata de $db." >&2
    exit 1
  }
}
trap 'exit 130' INT TERM HUP
postgres sh -c 'createdb -U "$POSTGRES_USER" "$1"' sh "$db"
trap cleanup EXIT
infra/scripts/restore-db.sh "$file" "$backup" "${args[@]}" --target-db "$db"
postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"' sh "$db" <<'SQL'
SELECT b."Name" AS "Lotérica", c."Date" AS "Dia", c."ApprovedAt" AS "Aprovação (UTC)",
       t."Value" AS "Valor do movimento"
FROM "DailyCloses" c
JOIN "Branches" b ON b."Id"=c."BranchId"
JOIN "Transactions" t ON t."SessionId"=c."Id"
WHERE c."ApprovedAt" IS NOT NULL
ORDER BY c."ApprovedAt" DESC LIMIT 10;
SQL
cleanup
trap - EXIT
echo "Cópia de conferência removida."
