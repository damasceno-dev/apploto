#!/usr/bin/env bash
# POSTGRES_USER and positional arguments expand inside the container.
# shellcheck disable=SC2016
set -euo pipefail
umask 077
file=${1:?Informe o arquivo de configuração}
project=${2:-loto-prod}
compose=${3:-infra/docker-compose.prod.yml}
args=(--compose-file "$compose" --compose-project "$project")
db="conferencia_$(openssl rand -hex 10)"
compose_exec() {
  if grep -q '^SERVER_SECURITY_MAIL_PASSWORD=' "$file"; then
    docker compose --env-file "$file" -f "$compose" -p "$project" exec -T "$@"
  else
    SERVER_SECURITY_MAIL_PASSWORD="" docker compose --env-file "$file" -f "$compose" -p "$project" exec -T "$@"
  fi
}
postgres() {
  compose_exec postgres "$@"
}
echo "Conferindo saúde da API e da fila de e-mails de segurança..."
ready_json="$(compose_exec api curl --fail --silent http://127.0.0.1:8080/health/ready)"
echo "Saúde (/health/ready): ${ready_json}"
compose_exec api /app/mail-status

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

SELECT
  COUNT(*) FILTER (WHERE "Status" IN (1, 2)) AS "Pendentes na cópia",
  COUNT(*) FILTER (WHERE "RecipientEmail" IS NOT NULL) AS "Endereços temporários na cópia",
  COUNT(*) FILTER (WHERE "LastErrorCode" = 'RESTORE_SUPPRESSED') AS "Suprimidos na restauração",
  COUNT(*) FILTER (WHERE "Status" = 4) AS "Falhas definitivas"
FROM "SecurityMailJobs";
SQL
leaked="$(postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -tAc "SELECT COUNT(*) FROM \"SecurityMailJobs\" WHERE \"Status\" IN (1, 2) OR \"RecipientEmail\" IS NOT NULL;" -U "$POSTGRES_USER" -d "$1"' sh "$db" | tr -d '[:space:]')"
if [[ "$leaked" != "0" ]]; then
  echo "ERRO: a cópia restaurada ainda contém ${leaked} envio(s) pendente(s) ou endereço(s) temporário(s)." >&2
  exit 1
fi
cleanup
trap - EXIT
echo "Cópia de conferência removida."
