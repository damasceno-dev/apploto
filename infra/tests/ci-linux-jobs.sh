#!/usr/bin/env bash
# Run the non-production GitHub Actions CI job commands inside clean Linux containers
# without polluting the host macOS workspace (repo is mounted read-only and copied to /work).
# Usage: infra/tests/ci-linux-jobs.sh [--job shared|web|mobile|server|all]
set -euo pipefail

JOB="all"
SERVER_FILTER=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --job) JOB="$2"; shift 2 ;;
    --server-filter) SERVER_FILTER="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

run_shared() {
  echo "[ci-linux] === Job: shared ==="
  docker run --rm \
    -v "${REPO_ROOT}:/repo:ro" \
    -e DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    -e DOTNET_NOLOGO=true \
    -e CI=true \
    mcr.microsoft.com/dotnet/sdk:10.0 bash -euo pipefail -c '
      apt-get update >/dev/null
      apt-get install -y --no-install-recommends curl ca-certificates xz-utils >/dev/null
      arch="$(dpkg --print-architecture)"
      node_arch="$( [ "$arch" = "arm64" ] && echo arm64 || echo x64 )"
      curl -fsSL "https://nodejs.org/dist/v26.6.0/node-v26.6.0-linux-${node_arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1
      npm install -g pnpm@10.34.6 >/dev/null
      mkdir -p /work
      tar -C /repo --exclude=node_modules --exclude=.git --exclude=server/server.*/bin --exclude=server/server.*/obj --exclude=server/tests/*/bin --exclude=server/tests/*/obj --exclude=web/.next --exclude=mobile/dist -cf - . | tar -C /work -xf -
      cd /work
      pnpm install --frozen-lockfile
      bash docs/check-loto-doc-sync.sh
      pnpm --filter @loto/api export:check
      pnpm --filter @loto/api generate:check
      pnpm --filter @loto/api typecheck
      pnpm --filter @loto/core typecheck
      pnpm --filter @loto/api lint
      pnpm --filter @loto/core lint
      pnpm --filter @loto/api format:check
      pnpm --filter @loto/core format:check
      pnpm --filter @loto/api test
      pnpm --filter @loto/core test
    '
  echo "[ci-linux] PASS: shared"
}

run_web() {
  echo "[ci-linux] === Job: web ==="
  docker run --rm \
    -v "${REPO_ROOT}:/repo:ro" \
    -e NEXT_TELEMETRY_DISABLED=1 \
    -e CI=true \
    mcr.microsoft.com/dotnet/sdk:10.0 bash -euo pipefail -c '
      apt-get update >/dev/null
      apt-get install -y --no-install-recommends curl ca-certificates xz-utils >/dev/null
      arch="$(dpkg --print-architecture)"
      node_arch="$( [ "$arch" = "arm64" ] && echo arm64 || echo x64 )"
      curl -fsSL "https://nodejs.org/dist/v26.6.0/node-v26.6.0-linux-${node_arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1
      npm install -g pnpm@10.34.6 >/dev/null
      mkdir -p /work
      tar -C /repo --exclude=node_modules --exclude=.git --exclude=server/server.*/bin --exclude=server/server.*/obj --exclude=server/tests/*/bin --exclude=server/tests/*/obj --exclude=web/.next --exclude=mobile/dist -cf - . | tar -C /work -xf -
      cd /work
      pnpm install --frozen-lockfile
      pnpm --filter @loto/web typecheck
      pnpm --filter @loto/web lint
      pnpm --filter @loto/web format:check
      pnpm --filter @loto/web test
      LOTO_API_BASE_URL=http://127.0.0.1:59999 pnpm --filter @loto/web build
    '
  echo "[ci-linux] PASS: web (typecheck, lint, format, unit tests, production build)"
}

run_mobile() {
  echo "[ci-linux] === Job: mobile ==="
  docker run --rm \
    -v "${REPO_ROOT}:/repo:ro" \
    -e CI=true \
    mcr.microsoft.com/dotnet/sdk:10.0 bash -euo pipefail -c '
      apt-get update >/dev/null
      apt-get install -y --no-install-recommends curl ca-certificates xz-utils >/dev/null
      arch="$(dpkg --print-architecture)"
      node_arch="$( [ "$arch" = "arm64" ] && echo arm64 || echo x64 )"
      curl -fsSL "https://nodejs.org/dist/v26.6.0/node-v26.6.0-linux-${node_arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1
      npm install -g pnpm@10.34.6 >/dev/null
      mkdir -p /work
      tar -C /repo --exclude=node_modules --exclude=.git --exclude=server/server.*/bin --exclude=server/server.*/obj --exclude=server/tests/*/bin --exclude=server/tests/*/obj --exclude=web/.next --exclude=mobile/dist -cf - . | tar -C /work -xf -
      cd /work
      pnpm install --frozen-lockfile
      pnpm --filter @loto/mobile typecheck
      pnpm --filter @loto/mobile lint
      pnpm --filter @loto/mobile format:check
      pnpm --filter @loto/mobile test
      EXPO_PUBLIC_API_BASE_URL=https://api.example.invalid pnpm --filter @loto/mobile exec expo export --platform all --source-maps --output-dir dist/ci-proof
      pnpm --filter @loto/mobile exec node tooling/check-bundles.mjs dist/ci-proof --production
    '
  echo "[ci-linux] PASS: mobile"
}

run_server() {
  echo "[ci-linux] === Job: server ==="
  docker run --rm \
    -v "${REPO_ROOT}:/repo:ro" \
    -v /var/run/docker.sock:/var/run/docker.sock \
    --add-host=host.docker.internal:host-gateway \
    -e TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal \
    -e SERVER_TEST_FILTER="${SERVER_FILTER}" \
    -e DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    -e DOTNET_NOLOGO=true \
    -e TZ=UTC \
    mcr.microsoft.com/dotnet/sdk:10.0 bash -euo pipefail -c '
      mkdir -p /work
      tar -C /repo --exclude=node_modules --exclude=.git --exclude=./web --exclude=./mobile --exclude=./design --exclude=./shared --exclude=server/server.*/bin --exclude=server/server.*/obj --exclude=server/tests/*/bin --exclude=server/tests/*/obj -cf - . | tar -C /work -xf -
      cd /work
      dotnet build server/server.sln --configuration Release
      if [[ -n "${SERVER_TEST_FILTER:-}" ]]; then
        dotnet test server/tests/WebApi.Test/WebApi.Test.csproj --configuration Release --no-build --filter "$SERVER_TEST_FILTER"
      else
        dotnet test server/tests/Validators.Test/Validators.Test.csproj --configuration Release --no-build
        dotnet test server/tests/UseCases.Test/UseCases.Test.csproj --configuration Release --no-build
        dotnet test server/tests/WebApi.Test/WebApi.Test.csproj --configuration Release --no-build --filter "FullyQualifiedName~ArchitectureTest"
        dotnet test server/tests/WebApi.Test/WebApi.Test.csproj --configuration Release --no-build
      fi
    '
  echo "[ci-linux] PASS: server"
}

case "$JOB" in
  shared) run_shared ;;
  web) run_web ;;
  mobile) run_mobile ;;
  server) run_server ;;
  all)
    run_shared
    run_web
    run_mobile
    run_server
    ;;
  *)
    echo "Unknown --job value: $JOB (expected shared|web|mobile|server|all)" >&2
    exit 1
    ;;
esac
