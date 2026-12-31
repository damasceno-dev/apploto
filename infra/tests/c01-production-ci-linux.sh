#!/usr/bin/env bash
# C01: Verify the hosted CI production job steps on Linux with Docker Compose v5.1.3
# for both unconfigured mail (empty or omitted SERVER_SECURITY_MAIL_PASSWORD) and
# configured mail (non-empty SERVER_SECURITY_MAIL_PASSWORD), covering deploy,
# migrations, bootstrap CLI, restart, rollback, headers and login limits.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_VERSION="${LOTO_C01_COMPOSE_VERSION:-5.1.3}"
SKIP_BUILD="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-build)
      SKIP_BUILD="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

# When invoked on macOS (or outside Linux), re-exec inside a Linux container with
# Docker Compose v5.1.3 (matching GitHub's ubuntu-26.04 hosted runner).
if [[ "$(uname -s)" != "Linux" ]]; then
  arch="$(uname -m)"
  case "$arch" in
    arm64|aarch64) compose_arch="aarch64" ;;
    x86_64|amd64) compose_arch="x86_64" ;;
    *) echo "Unsupported architecture: $arch" >&2; exit 1 ;;
  esac
  tools_dir="${LOTO_CAPACITY_TOOLS_DIR:-$HOME/.loto-lanes/capacity/tools}"
  mkdir -p "$tools_dir"
  compose_bin="${tools_dir}/docker-compose-v${COMPOSE_VERSION}-${compose_arch}"
  if [[ ! -x "$compose_bin" ]]; then
    echo "[C01] Downloading Docker Compose v${COMPOSE_VERSION} (${compose_arch})..."
    curl -fsSL "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-${compose_arch}" \
      -o "${compose_bin}.tmp"
    chmod +x "${compose_bin}.tmp"
    mv "${compose_bin}.tmp" "$compose_bin"
  fi
  args=()
  if [[ "$SKIP_BUILD" == "true" ]]; then
    args+=(--skip-build)
  fi
  exec docker run --rm --network host \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "${REPO_ROOT}:${REPO_ROOT}" \
    -w "${REPO_ROOT}" \
    -v "${compose_bin}:/usr/local/lib/docker/cli-plugins/docker-compose:ro" \
    docker:27-cli sh -c '
      set -eu
      apk add --no-cache bash curl openssl python3 >/dev/null
      exec bash infra/tests/c01-production-ci-linux.sh "$@"
    ' sh ${args[@]+"${args[@]}"}
fi

cd "$REPO_ROOT"
echo "[C01] Running on $(uname -s) $(uname -m) with $(docker compose version)"

root="$(mktemp -d)"
project="loto-c01-$$"
http_port="${LOTO_C01_HTTP_PORT:-18084}"
https_port="${LOTO_C01_HTTPS_PORT:-18444}"
net_prefix="${LOTO_C01_NET_PREFIX:-172.30.221}"
db_pass="$(openssl rand -hex 24)"
sign_key="$(openssl rand -hex 48)"
backup_key="$(openssl rand -hex 32)"
mail_secret="re_c01_secret_token_9876"
file="$root/ci.env"

write_env() {
  local mail_mode="$1"
  cat >"$file" <<ENV
ASPNETCORE_ENVIRONMENT=Production
LOTO_RELEASE_TAG=c01-linux
LOTO_API_IMAGE=loto-api:local
LOTO_WEB_IMAGE=loto-web:local
LOTO_CADDY_IMAGE=loto-caddy:local
LOTO_NETWORK_PREFIX=${net_prefix}
LOTO_WEB_ORIGIN=https://localhost:${https_port}
CADDY_HTTP_PORT=${http_port}
CADDY_HTTPS_PORT=${https_port}
SERVER_DB_NAME=loto_c01
SERVER_DB_USERNAME=loto_c01
SERVER_DB_PASSWORD=${db_pass}
SERVER_TOKEN_SIGNING_KEY=${sign_key}
SERVER_LOGIN_CLIENT_FAILURE_LIMIT=2
SERVER_LOGIN_ACCOUNT_FAILURE_LIMIT=4
BACKUP_DIR=${root}/backups
BACKUP_ENCRYPTION_KEY=${backup_key}
LOTO_COMPANY_NAME="Lotero CI Local Ltda"
LOTO_COMPANY_CNPJ="11.222.333/0001-81"
LOTO_COMPANY_ADDRESS="Rua Exemplo 100 Sao Paulo SP"
LOTO_SUPPORT_EMAIL="suporte@example.invalid"
ENV
  case "$mail_mode" in
    empty)
      cat >>"$file" <<ENV
SERVER_SECURITY_MAIL_ENABLED=false
SERVER_SECURITY_MAIL_PASSWORD=
ENV
      ;;
    omitted)
      cat >>"$file" <<ENV
SERVER_SECURITY_MAIL_ENABLED=false
ENV
      ;;
    configured)
      cat >>"$file" <<ENV
SERVER_SECURITY_MAIL_ENABLED=true
SERVER_SECURITY_MAIL_HOST=127.0.0.1
SERVER_SECURITY_MAIL_PORT=587
SERVER_SECURITY_MAIL_FROM=noreply@example.invalid
SERVER_SECURITY_MAIL_USERNAME=resend
SERVER_SECURITY_MAIL_PASSWORD=${mail_secret}
ENV
      ;;
    *)
      echo "Unknown mail_mode: $mail_mode" >&2
      exit 1
      ;;
  esac
}

stack_cmd() {
  docker compose --env-file "$file" -p "$project" -f infra/docker-compose.prod.yml "$@"
}

cleanup() {
  local rc=$?
  if [[ -f "$file" ]]; then
    SERVER_SECURITY_MAIL_PASSWORD="${SERVER_SECURITY_MAIL_PASSWORD:-}" \
      stack_cmd down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$root"
  exit "$rc"
}
trap cleanup EXIT

wait_ready() {
  local ok="false"
  for _ in $(seq 1 30); do
    if stack_cmd exec -T api curl --fail --silent http://127.0.0.1:8080/health/ready >/dev/null 2>&1; then
      ok="true"
      break
    fi
    sleep 1
  done
  if [[ "$ok" != "true" ]]; then
    echo "[C01] ERROR: API did not become ready." >&2
    stack_cmd logs api >&2 || true
    exit 1
  fi
}

assert_no_secrets_in_inspect() {
  local api_cid env_dump
  api_cid="$(stack_cmd ps -q api)"
  [[ -n "$api_cid" ]] || { echo "[C01] ERROR: api container not found." >&2; exit 1; }
  env_dump="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$api_cid")"
  for needle in "$db_pass" "$sign_key" "$mail_secret" "ConnectionStrings__DefaultConnection=" "Token__SigningKey=" "SecurityMail__Password="; do
    if printf '%s\n' "$env_dump" | grep -Fq "$needle"; then
      echo "[C01] ERROR: secret leaked into container Config.Env ($needle)" >&2
      exit 1
    fi
  done
}

write_env empty
if [[ "$SKIP_BUILD" != "true" ]]; then
  echo "[C01] Building api, web, caddy..."
  stack_cmd build api web caddy
fi

echo "[C01] Scenario A: mail unconfigured (SERVER_SECURITY_MAIL_PASSWORD= empty)..."
infra/scripts/deploy.sh "$file" --compose-project "$project"
wait_ready
assert_no_secrets_in_inspect
infra/tests/production-headers.sh "$https_port"
infra/tests/login-limits.sh "$project" "$https_port"
stack_cmd exec -T api /app/bootstrap-platform --help >/dev/null
stack_cmd restart api
wait_ready

echo "[C01] Scenario A2: second deploy + rollback with mail unconfigured..."
infra/scripts/deploy.sh "$file" --compose-project "$project" --api-image loto-api:local --web-image loto-web:local
wait_ready
infra/scripts/rollback.sh "$file" --compose-project "$project" --confirm-rollback
wait_ready

echo "[C01] Scenario B: mail omitted from env file..."
write_env omitted
infra/scripts/deploy.sh "$file" --compose-project "$project" --api-image loto-api:local --web-image loto-web:local
wait_ready
assert_no_secrets_in_inspect

echo "[C01] Scenario C: mail configured (non-empty SERVER_SECURITY_MAIL_PASSWORD)..."
write_env configured
infra/scripts/deploy.sh "$file" --compose-project "$project" --api-image loto-api:local --web-image loto-web:local
wait_ready
assert_no_secrets_in_inspect
stack_cmd run --rm --no-deps api /bin/sh -c "test -f /run/secrets/mail_password && test \"\$SecurityMail__Password\" = '${mail_secret}'"
infra/tests/production-headers.sh "$https_port"
infra/tests/login-limits.sh "$project" "$https_port"
stack_cmd exec -T api /app/bootstrap-platform --help >/dev/null
stack_cmd restart api
wait_ready

echo "[C01] Scenario D: negative check (empty db_password must fail)..."
bad_env="$root/bad.env"
sed 's/^SERVER_DB_PASSWORD=.*/SERVER_DB_PASSWORD=/' "$file" > "$bad_env"
if docker compose --env-file "$bad_env" -p "$project" -f infra/docker-compose.prod.yml \
  run --rm --no-deps api /bin/true >/dev/null 2>&1; then
  echo "[C01] ERROR: empty db_password unexpectedly succeeded." >&2
  exit 1
fi

echo "[C01] PASS: All Linux Compose v${COMPOSE_VERSION} production CI scenarios passed."
