#!/usr/bin/env bash
# Persist the same image pair for future Compose restarts. Never print the environment.
set -euo pipefail
umask 077
file=$1
[[ -f "$file" && ! -L "$file" ]] || { echo "Use a regular installation env file." >&2; exit 1; }
for image in "$2" "$3"; do
  [[ "$image" =~ ^[[:alnum:]_.:/@-]+$ ]] || exit 1
done
tmp=$(mktemp "$file.XXXXXX")
trap 'rm -f "$tmp"' EXIT
awk '!/^[[:space:]]*(export[[:space:]]+)?LOTO_(API|WEB)_IMAGE[[:space:]]*=/' "$file" > "$tmp"
printf 'LOTO_API_IMAGE=%s\nLOTO_WEB_IMAGE=%s\n' "$2" "$3" >> "$tmp"
mv "$tmp" "$file"
