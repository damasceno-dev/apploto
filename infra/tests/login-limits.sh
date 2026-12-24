#!/bin/bash
# Local disposable production Compose proof only. Use -p loto-production-proof,
# localhost:18443 with internal TLS, and client/account failure limits 2/4.
set -eu
project=${1:-loto-production-proof}
port=${2:-18443}
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ && $port =~ ^[0-9]+$ ]] || exit 2
ids=()
cleanup() { for id in "${ids[@]}"; do docker rm -f "$id" >/dev/null; done; }
trap cleanup EXIT
while (( ${#ids[@]} < 3 )); do
  ids+=("$(docker run --network "${project}_internal" -d --entrypoint sleep curlimages/curl:latest 300)")
done
email="login-$(date +%s)@example.invalid"
check() {
  local host=localhost route=bff/session/login actual
  if [[ $2 == direct ]]; then host=api.localhost; route=user/login; fi
  actual=$(docker exec "${ids[$1]}" curl -ksS --max-time 15 -o /dev/null -w '%{http_code}' --connect-to "$host:$port:caddy:8443" "https://$host:$port/$route" -H 'x-loto-bff: 1' -H "Origin: https://localhost:$port" -H "X-Loto-Visitor: 2001:db8:$RANDOM::1" -H "X-Forwarded-For: 203.0.113.1, 10.2.3.$(( RANDOM % 254 + 1 ))" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"password\":\"BadPass999\"}")
  echo "client $1 $2 $actual expected $3"
  [[ $actual == "$3" ]]
}
check 0 web 401
check 0 web 401
check 0 direct 429
check 0 web 429
check 1 web 401
check 1 direct 401
check 2 web 429
