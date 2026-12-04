#!/usr/bin/env bash
# Validate and deploy the static site to Cloudflare Pages (project: bu-friends-web-emu).
# Usage: deploy/deploy.sh [SITE_DIR] [--check-only] [--create-project]
#   SITE_DIR         default: build/site
#   --check-only     run limit validation only, never call wrangler
#   --create-project run `wrangler pages project create` first (first deploy only)
# Limits: https://developers.cloudflare.com/pages/platform/limits/
set -euo pipefail

PROJECT="bu-friends-web-emu"
BRANCH="main"
MAX_FILES=20000                      # Free plan, wrangler upload
MAX_BYTES=$((25 * 1024 * 1024))      # 25 MiB per file ("must be < 25 MiB" per our policy)

SITE_DIR=""; CHECK_ONLY=0; CREATE=0
for a in "$@"; do
  case "$a" in
    --check-only) CHECK_ONLY=1 ;;
    --create-project) CREATE=1 ;;
    -*) echo "unknown flag: $a" >&2; exit 2 ;;
    *) SITE_DIR="$a" ;;
  esac
done
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SITE_DIR="${SITE_DIR:-$ROOT/build/site}"
[ -d "$SITE_DIR" ] || { echo "ERROR: site dir not found: $SITE_DIR" >&2; exit 1; }

count=$(find "$SITE_DIR" -type f | wc -l | tr -d ' ')
total=$(find "$SITE_DIR" -type f -printf '%s\n' | awk '{s+=$1} END {print s+0}')
big=$(find "$SITE_DIR" -type f -size +$((MAX_BYTES - 1))c -print)
largest=$(find "$SITE_DIR" -type f -printf '%s %p\n' | sort -nr | awk 'NR==1')

echo "site dir : $SITE_DIR"
echo "files    : $count (limit $MAX_FILES)"
echo "total    : $((total / 1048576)) MiB"
echo "largest  : $largest"

fail=0
if [ "$count" -gt "$MAX_FILES" ]; then echo "FAIL: too many files" >&2; fail=1; fi
if [ -n "$big" ]; then echo "FAIL: files >= 25 MiB:" >&2; echo "$big" >&2; fail=1; fi
[ -f "$SITE_DIR/index.html" ] || echo "WARN: no index.html in site dir" >&2
[ -f "$SITE_DIR/_headers" ]   || echo "WARN: no _headers in site dir (cache headers will not apply)" >&2
[ "$fail" -eq 0 ] || exit 1
echo "validation OK"
[ "$CHECK_ONLY" -eq 0 ] || exit 0

cd "$ROOT/tools/deploy"
[ -d node_modules ] || npm install --no-audit --no-fund
if [ "$CREATE" -eq 1 ]; then
  npx wrangler pages project create "$PROJECT" --production-branch "$BRANCH"
fi
npx wrangler pages deploy "$SITE_DIR" --project-name "$PROJECT" --branch "$BRANCH"
