#!/usr/bin/env bash
# READ-ONLY export of the 21 public tables from Supabase to JSON-lines files.
# PII: output remains outside the repository and is only published after every table succeeds.
# Usage: scripts/migration/export-supabase.sh <out_dir>
# Optional test isolation: EXPORT_ENV_FILE=<env-file> DOCKER_BIN=<docker-or-mock>
#
# Reliability contract (tested by test-export-reliability.sh and test-export-real-postgres.sh):
#   * every table is exported to a hidden temporary directory first; nothing is published until ALL 21 tables passed;
#   * each table's row count is taken in the same snapshot as its rows and must equal the JSONL line count;
#   * after the last table, all 21 counts are re-read; any change means writes were not frozen and the export is rejected;
#   * a manifest (names, sizes, row counts, SHA-256, times) is the LAST file published; no manifest = not a valid export;
#   * the target directory must be empty, so an old export can never be mixed with a new one;
#   * Docker/psql failure, missing table/file, malformed JSONL, interruption (INT/TERM/HUP) => non-zero exit, no manifest.
set -Eeuo pipefail

OUT="${1:?out dir required}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
ENVF="${EXPORT_ENV_FILE:-$ROOT/.env.migration}"
DOCKER_BIN="${DOCKER_BIN:-docker}"

TABLES=(profiles sessions categories suppliers coupons shipping_rates products product_colors product_sizes supplier_products carts cart_items wishlists orders order_items purchases purchase_items admin_audit_log meta_event_outbox sku_backup_products sku_backup_order_items)

if [[ ! -f "$ENVF" ]]; then
  echo "EXPORT FAILED: credential environment file is missing" >&2
  exit 2
fi
if [[ ! -s "$ENVF" ]]; then
  echo "EXPORT FAILED: credential environment file is empty" >&2
  exit 2
fi
for KEY in PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE; do
  if ! grep -Eq "^[[:space:]]*${KEY}=[^[:space:]#]+[[:space:]]*$" "$ENVF"; then
    echo "EXPORT FAILED: credential environment file is missing or has an empty required name ${KEY}" >&2
    exit 2
  fi
done

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
if [[ -n "$(ls -A "$OUT" 2>/dev/null)" ]]; then
  echo "EXPORT FAILED: output directory is not empty; use a new empty directory so exports can never be mixed" >&2
  exit 2
fi
EXPORT_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
MANIFEST="$OUT/manifest.json"
rm -f -- "$MANIFEST"
TMPROOT="$(mktemp -d "$OUT/.export-incomplete.XXXXXX")"

cleanup() {
  rm -rf -- "$TMPROOT"
  rm -f -- "$MANIFEST.tmp"
}
# EXIT keeps the real status; a signal handler must exit explicitly with 128+N (a bare `exit $?` inside a signal trap can be 0).
trap cleanup EXIT
trap 'echo "EXPORT FAILED: interrupted (SIGHUP)" >&2; exit 129' HUP
trap 'echo "EXPORT FAILED: interrupted (SIGINT)" >&2; exit 130' INT
trap 'echo "EXPORT FAILED: interrupted (SIGTERM)" >&2; exit 143' TERM

if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* || "$(uname -s)" == CYGWIN* ]]; then
  if command -v cygpath >/dev/null 2>&1; then
    OUTW="$(cygpath -w "$OUT")"
    TMPW="$(cygpath -w "$TMPROOT")"
    HEREW="$(cygpath -w "$HERE")"
    ENVFW="$(cygpath -w "$ENVF")"
  else
    OUTW="$OUT"; TMPW="$TMPROOT"; HEREW="$HERE"; ENVFW="$ENVF"
  fi
else
  OUTW="$OUT"; TMPW="$TMPROOT"; HEREW="$HERE"; ENVFW="$ENVF"
fi

for T in "${TABLES[@]}"; do
  ERROR_LOG="$TMPROOT/$T.docker.log"
  : > "$ERROR_LOG"

  set +e
  MSYS_NO_PATHCONV=1 "$DOCKER_BIN" run --rm --env-file "$ENVFW" \
    -v "$TMPW:/out" -v "$HEREW:/sql:ro" postgres:17 \
    psql -X -q -A -t -v "t=$T" -f /sql/export-table.sql \
    >/dev/null 2>"$ERROR_LOG"
  STATUS=$?
  set -e

  if [[ "$STATUS" -ne 0 ]]; then
    echo "EXPORT FAILED: table $T could not be exported (Docker/psql exit $STATUS)" >&2
    exit 1
  fi

  if [[ ! -f "$TMPROOT/$T.jsonl" || ! -f "$TMPROOT/$T.count" ]]; then
    echo "EXPORT FAILED: table $T has no output file" >&2
    exit 1
  fi

  echo "$T: export temporary file ready"
done

# Re-read every table's row count now that the export is finished. If anything changed, customers were still writing.
RECOUNT_SQL=""
for T in "${TABLES[@]}"; do
  [[ -n "$RECOUNT_SQL" ]] && RECOUNT_SQL+=" UNION ALL "
  RECOUNT_SQL+="SELECT '$T' AS t, count(*) AS n FROM public.\"$T\""
done
set +e
MSYS_NO_PATHCONV=1 "$DOCKER_BIN" run --rm --env-file "$ENVFW" postgres:17 \
  psql -X -q -A -t -F '|' -v ON_ERROR_STOP=1 -c "$RECOUNT_SQL" \
  >"$TMPROOT/recount.txt" 2>"$TMPROOT/recount.docker.log"
STATUS=$?
set -e
if [[ "$STATUS" -ne 0 ]]; then
  echo "EXPORT FAILED: the post-export row recount failed (Docker/psql exit $STATUS)" >&2
  exit 1
fi

node "$HERE/validate-export.mjs" --input "$TMPROOT" --manifest "$TMPROOT/manifest.json" --started "$EXPORT_STARTED" --recount "$TMPROOT/recount.txt"

for T in "${TABLES[@]}"; do
  mv -f -- "$TMPROOT/$T.jsonl" "$OUT/$T.jsonl"
done
mv -f -- "$TMPROOT/manifest.json" "$MANIFEST"
node "$HERE/validate-export.mjs" --verify "$OUT" || { rm -f -- "$MANIFEST"; echo "EXPORT FAILED: the published files did not verify against the manifest" >&2; exit 1; }

trap - EXIT HUP INT TERM
rm -rf -- "$TMPROOT"
echo "EXPORT COMPLETE: manifest=$MANIFEST"
