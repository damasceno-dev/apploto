#!/usr/bin/env bash
# Exercise production responses through local Caddy, including HTML returned with a 404.
set -euo pipefail
port=${1:-18443}
[[ "$port" =~ ^[0-9]+$ ]] || exit 2
app="$(cd "$(dirname "$0")/../../web/src/app" && pwd)"
tmp=$(mktemp -d)
trap 'rm -f "$tmp/headers" "$tmp/body" "$tmp/pages"; rmdir "$tmp"' EXIT
seen=' '

check_page() {
  local route=$1 expected=$2 status nonce
  status=$(curl -ksS --max-time 20 -H "Content-Security-Policy: script-src 'nonce-forged'" \
    -D "$tmp/headers" "https://localhost:$port$route" -o "$tmp/body" -w '%{http_code}')
  if [[ "$status" != "$expected" ]]; then
    echo "$route: expected HTTP $expected, got $status" >&2
    exit 1
  fi
  if grep -Eiq "^alt-svc:|script-src [^;]*('unsafe-inline'|forged)" "$tmp/headers"; then
    echo "$route: unexpected protocol or unsafe script policy" >&2
    exit 1
  fi
  nonce=$(grep -i '^content-security-policy:' "$tmp/headers" |
    sed -nE "s/.*script-src [^;]*'nonce-([a-f0-9-]+)'.*/\\1/p" || true)
  if [[ ! "$nonce" =~ ^[a-f0-9-]+$ || "$seen" == *" $nonce "* ]]; then
    echo "$route: missing, malformed or reused script nonce" >&2
    exit 1
  fi
  seen+="$nonce "
  python3 - "$tmp/body" "$nonce" "$route" <<'PY'
from html.parser import HTMLParser
from pathlib import Path
import sys

body, nonce, route = sys.argv[1:]

class Scripts(HTMLParser):
    count = 0

    def handle_starttag(self, tag, attrs):
        if tag != "script" or "src" in dict(attrs):
            return
        self.count += 1
        if [value for key, value in attrs if key == "nonce"] != [nonce]:
            sys.exit(f"{route}: inline script {self.count} lacks the response nonce")

scripts = Scripts()
scripts.feed(Path(body).read_text(encoding="utf-8"))
scripts.close()
# The branch proxy returns a standalone HTML error without Next hydration.
if not scripts.count and route != "/f/missing":
    sys.exit(f"{route}: expected inline Next scripts")
print(f"{route}: checked {scripts.count} inline scripts and a fresh policy")
PY
}

# Discover new literal public pages too. Identity and branch pages require a session.
find "$app" -name page.tsx -type f | sort > "$tmp/pages"
while IFS= read -r page; do
  route=${page#"$app"}
  route=$(printf '%s\n' "${route%/page.tsx}" | sed -E 's@/\([^/]+\)@@g')
  case "$route" in
    /filiais|/plataforma|/conta/*|/f/*|*'['*) continue ;;
  esac
  check_page "${route:-/}" 200
done < "$tmp/pages"
check_page /entrar 200 # Repeat on the same URL to detect per-page nonce caching.
check_page /404 404
check_page /rota-inexistente 404
check_page /entrar/rota-inexistente 404
check_page /f/missing 404
