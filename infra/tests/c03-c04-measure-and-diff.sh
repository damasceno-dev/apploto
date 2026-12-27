#!/usr/bin/env bash
# C03 & C04 verification helper:
# - C03: validates benchmark-http.json against the 10-concurrent-user p95 targets
#        (ordinary reads <= 300ms, reports <= 1500ms, commands <= 500ms), failing on any
#        unexpected error or any undocumented miss.
# - C04: diffs before/after role & edge snapshots using CapacityTool diff-snapshots.
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <benchmark-http.json> [--allow-miss <endpoint-name>]... [--diff <before-dir> <after-dir>]" >&2
  exit 1
fi

BENCH_JSON="$1"
shift

ALLOW_MISSES=()
BEFORE_DIR=""
AFTER_DIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --allow-miss)
      ALLOW_MISSES+=("$2")
      shift 2
      ;;
    --diff)
      BEFORE_DIR="$2"
      AFTER_DIR="$3"
      shift 3
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

python3 - "$BENCH_JSON" ${ALLOW_MISSES[@]+"${ALLOW_MISSES[@]}"} <<'PY'
import json, sys

bench_path = sys.argv[1]
allowed = set(sys.argv[2:])
rows = json.load(open(bench_path, encoding="utf-8"))
if not rows:
    sys.exit("C03 FAILED: benchmark file has zero rows.")

unexpected_misses = []
documented_misses = []
for r in rows:
    name = r["name"]
    errs = r["errors"]
    p95 = r["p95Ms"]
    target = r["targetP95Ms"]
    meets = r["meetsTarget"]
    if errs > 0:
        unexpected_misses.append(f"{name}: {errs} errors (p95={p95}ms)")
    elif not meets:
        if name in allowed:
            documented_misses.append(f"{name}: p95={p95}ms > {target}ms (documented miss)")
        else:
            unexpected_misses.append(f"{name}: p95={p95}ms > {target}ms")

print(f"[C03] Checked {len(rows)} endpoints: {len(rows) - len(unexpected_misses) - len(documented_misses)} met target, {len(documented_misses)} documented miss(es), {len(unexpected_misses)} unexpected miss(es).")
for m in documented_misses:
    print(f"  [documented miss] {m}")
if unexpected_misses:
    for m in unexpected_misses:
        print(f"  [FAIL] {m}", file=sys.stderr)
    sys.exit(1)
print("[C03] PASS")
PY

if [[ -n "$BEFORE_DIR" && -n "$AFTER_DIR" ]]; then
  dotnet run --project server/tests/CapacityTool/CapacityTool.csproj -c Release --no-build -- \
    diff-snapshots --before "$BEFORE_DIR" --after "$AFTER_DIR"
fi
