#!/usr/bin/env bash
# Failure-mode tests for export-supabase.sh using a MOCK docker (no PostgreSQL, no network, no credentials, no Supabase).
# The real SQL is exercised separately by test-export-real-postgres.sh against a local throwaway PostgreSQL.
# Every failure case must: exit non-zero, publish NO manifest and NO .jsonl file, and (except SIGKILL) leave no temp directory.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/scripts/migration/export-supabase.sh"
TMP="$(mktemp -d)"
PASS=0
FAIL=0

cleanup() { rm -rf -- "$TMP"; }
trap cleanup EXIT

cat > "$TMP/env" <<'ENV'
PGHOST=fixture.invalid
PGPORT=5432
PGUSER=fixture_user
PGDATABASE=postgres
PGPASSWORD=fixture_password
ENV

# The mock understands the two docker invocations the script makes: the per-table export (-f export-table.sql -v t=<table>)
# and the final recount (-c "<sql>"). EXPORT_TEST_MODE selects the behaviour.
cat > "$TMP/docker-mock" <<'SH'
#!/usr/bin/env bash
set -eu
MODE="${EXPORT_TEST_MODE:-success}"
OUTDIR=""; TABLE=""; RECOUNT=""
ALL="profiles sessions categories suppliers coupons shipping_rates products product_colors product_sizes supplier_products carts cart_items wishlists orders order_items purchases purchase_items admin_audit_log meta_event_outbox sku_backup_products sku_backup_order_items"
while [[ $# -gt 0 ]]; do
  case "$1" in
    -v) if [[ "$2" == *:/out ]]; then OUTDIR="${2%:/out}"; fi; if [[ "$2" == t=* ]]; then TABLE="${2#t=}"; fi; shift 2 ;;
    -c) RECOUNT="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [[ "$MODE" == "docker-fail" ]]; then exit 125; fi
if [[ -n "$RECOUNT" ]]; then
  if [[ "$MODE" == "recount-fail" ]]; then exit 5; fi
  for t in $ALL; do n=2; [[ "$t" == "orders" && "$MODE" == "writes-during-export" ]] && n=3; echo "$t|$n"; done
  exit 0
fi
if [[ "$MODE" == "psql-fail" ]]; then exit 3; fi
if [[ "$MODE" == "missing-output" ]]; then exit 0; fi
if [[ -z "$TABLE" || -z "$OUTDIR" ]]; then exit 4; fi
if [[ "$MODE" == "slow" && "$TABLE" == "products" ]]; then sleep 30; fi
row='{"id":"1","name":"عربية 😀 ","nullable":null,"amount":"123.450","time":"2026-11-21 10:20:30.123","trailing":"Accessories "}'
case "$MODE" in
  malformed)   printf '{not-json}\n' > "$OUTDIR/$TABLE.jsonl"; echo 2 > "$OUTDIR/$TABLE.count" ;;
  not-object)  printf '123\n"text"\n' > "$OUTDIR/$TABLE.jsonl"; echo 2 > "$OUTDIR/$TABLE.count" ;;
  interrupted) printf '%s\n' "$row" > "$OUTDIR/$TABLE.jsonl"; exit 9 ;;
  truncated)   printf '%s\n' "$row" > "$OUTDIR/$TABLE.jsonl"; echo 2 > "$OUTDIR/$TABLE.count" ;;   # 1 row written, snapshot says 2
  no-count)    printf '%s\n%s\n' "$row" "$row" > "$OUTDIR/$TABLE.jsonl" ;;
  *)           printf '%s\n%s\n' "$row" "$row" > "$OUTDIR/$TABLE.jsonl"; echo 2 > "$OUTDIR/$TABLE.count" ;;
esac
SH
chmod +x "$TMP/docker-mock"

ok()   { echo "PASS $1"; PASS=$((PASS+1)); }
bad()  { echo "FAIL $1"; FAIL=$((FAIL+1)); }

# Nothing may be published after a failure: no manifest, no jsonl, and (unless SIGKILLed) no temp directory.
assert_unpublished() { # <dir> <name> [allow-temp]
  local dir="$1" name="$2" allow_temp="${3:-}"
  if [[ -e "$dir/manifest.json" ]] || compgen -G "$dir/*.jsonl" >/dev/null; then bad "$name: a manifest or .jsonl file was published"; return 1; fi
  if [[ -z "$allow_temp" ]] && compgen -G "$dir/.export-incomplete.*" >/dev/null; then bad "$name: temp directory left behind"; return 1; fi
  return 0
}

run_case() { # <name> <mode> <expected-status>
  local name="$1" mode="$2" expect="$3" out="$TMP/$1-output"
  mkdir -p "$out"
  set +e
  EXPORT_TEST_MODE="$mode" EXPORT_ENV_FILE="$TMP/env" DOCKER_BIN="$TMP/docker-mock" bash "$SCRIPT" "$out" >"$TMP/$name.out" 2>"$TMP/$name.err"
  local status=$?
  set -e
  if [[ "$status" -ne "$expect" ]]; then bad "$name status=$status expected=$expect"; return; fi
  if assert_unpublished "$out" "$name"; then ok "$name status=$status, nothing published"; fi
}

# ---- success: 21 files + manifest, verifiable, non-zero tamper detection
OUT="$TMP/success-output"; mkdir -p "$OUT"
set +e; EXPORT_TEST_MODE=success EXPORT_ENV_FILE="$TMP/env" DOCKER_BIN="$TMP/docker-mock" bash "$SCRIPT" "$OUT" >/dev/null 2>&1; S=$?; set -e
if [[ "$S" -eq 0 && -f "$OUT/manifest.json" ]] && [[ "$(ls "$OUT"/*.jsonl | wc -l)" -eq 21 ]] && [[ -z "$(ls -A "$OUT" | grep -v -E '\.jsonl$|^manifest\.json$' || true)" ]]; then
  node -e 'const m=require(process.argv[1]); const t=m.tables[0]; if(m.status!=="complete"||m.tableCount!==21||m.tables.length!==21||m.totalRows!==42||!m.exportStartedUtc||!m.exportFinishedUtc||!t.sha256||!t.modifiedUtc||t.sizeBytes<=0||t.rowCount!==2||t.sourceRowCount!==2||t.recountAfterExport!==2) process.exit(1)' "$OUT/manifest.json" \
    && ok "success: 21 files + complete manifest (sizes, counts, SHA-256, times), no stray files" || bad "success: manifest content wrong"
else bad "success: status=$S"; fi
if node "$ROOT/scripts/migration/validate-export.mjs" --verify "$OUT" >/dev/null 2>&1; then ok "verify: a good export verifies"; else bad "verify: good export rejected"; fi

# ---- tamper detection on the published export (what import-production relies on)
tamper() { # <name> <command>
  local d="$TMP/tamper-$1"; cp -r "$OUT" "$d"; (cd "$d" && eval "$2");
  if node "$ROOT/scripts/migration/validate-export.mjs" --verify "$d" >/dev/null 2>&1; then bad "tamper/$1 was NOT detected"; else ok "tamper/$1 detected"; fi
}
tamper "edited-byte"        "sed -i 's/Accessories /Accessories/' orders.jsonl"
tamper "truncated-at-line"  "head -n 1 orders.jsonl > o.tmp && mv o.tmp orders.jsonl"
tamper "file-deleted"       "rm products.jsonl"
tamper "manifest-deleted"   "rm manifest.json"
tamper "manifest-incomplete" "node -e 'const fs=require(\"fs\");const m=JSON.parse(fs.readFileSync(\"manifest.json\"));m.status=\"partial\";fs.writeFileSync(\"manifest.json\",JSON.stringify(m))'"
tamper "extra-row-appended" "echo '{\"id\":\"9\"}' >> orders.jsonl"

# ---- failure modes
run_case docker-fail         docker-fail          1   # Docker itself fails
run_case psql-fail           psql-fail            1   # psql exits non-zero
run_case missing-output      missing-output       1   # tool "succeeds" but wrote nothing
run_case malformed-jsonl     malformed            1
run_case not-json-object     not-object           1
run_case interrupted-writer  interrupted          1   # process died after writing a partial file
run_case truncated-file      truncated            1   # complete JSON lines but fewer rows than the source snapshot
run_case no-count-file       no-count             1
run_case recount-failed      recount-fail         1   # final recount could not run
run_case writes-during-export writes-during-export 1  # a table changed while exporting (writes not frozen)

# ---- missing/incomplete credentials
printf 'PGHOST=fixture.invalid\n' > "$TMP/missing-env"
mkdir -p "$TMP/missing-env-output"
set +e; EXPORT_ENV_FILE="$TMP/missing-env" DOCKER_BIN="$TMP/docker-mock" bash "$SCRIPT" "$TMP/missing-env-output" >/dev/null 2>&1; S=$?; set -e
if [[ "$S" -ne 0 ]] && assert_unpublished "$TMP/missing-env-output" missing-credentials; then ok "missing-credentials status=$S"; else bad "missing-credentials status=$S"; fi

# ---- never reuse a directory that already holds files (old export can't be mixed with a new one)
mkdir -p "$TMP/dirty-output"; echo old > "$TMP/dirty-output/profiles.jsonl"
set +e; EXPORT_TEST_MODE=success EXPORT_ENV_FILE="$TMP/env" DOCKER_BIN="$TMP/docker-mock" bash "$SCRIPT" "$TMP/dirty-output" >/dev/null 2>&1; S=$?; set -e
if [[ "$S" -eq 2 && "$(cat "$TMP/dirty-output/profiles.jsonl")" == "old" && ! -e "$TMP/dirty-output/manifest.json" ]]; then ok "non-empty output directory refused (status 2, old file untouched)"; else bad "non-empty directory status=$S"; fi

# ---- interruption: SIGTERM / SIGINT in the middle of an export must exit non-zero, publish nothing, remove temp files
for SIG in TERM INT; do
  out="$TMP/sig-$SIG-output"; mkdir -p "$out"
  # job control (set -m) so the background job does not inherit "ignore SIGINT", exactly like a real Ctrl-C in a terminal
  set -m
  EXPORT_TEST_MODE=slow EXPORT_ENV_FILE="$TMP/env" DOCKER_BIN="$TMP/docker-mock" bash "$SCRIPT" "$out" >/dev/null 2>"$TMP/sig-$SIG.err" &
  PID=$!
  set +m
  sleep 4
  kill -"$SIG" "$PID" 2>/dev/null || true
  # the mock's `sleep 30` child may keep running; stop it so the script's trap can run promptly
  pkill -P "$PID" sleep 2>/dev/null || true
  set +e; wait "$PID"; S=$?; set -e
  if [[ "$S" -ne 0 ]] && assert_unpublished "$out" "SIG$SIG"; then ok "SIG$SIG mid-export: exit $S, nothing published, temp removed"; else bad "SIG$SIG mid-export: exit $S"; fi
done

# ---- SIGKILL cannot be trapped: a hidden temp directory may remain, but there must still be no manifest and no published file
out="$TMP/sig-KILL-output"; mkdir -p "$out"
EXPORT_TEST_MODE=slow EXPORT_ENV_FILE="$TMP/env" DOCKER_BIN="$TMP/docker-mock" bash "$SCRIPT" "$out" >/dev/null 2>&1 &
PID=$!; sleep 4; pkill -P "$PID" sleep 2>/dev/null || true; kill -KILL "$PID" 2>/dev/null || true
set +e; wait "$PID" 2>/dev/null; S=$?; set -e
if [[ "$S" -ne 0 ]] && assert_unpublished "$out" "SIGKILL" allow-temp; then ok "SIGKILL mid-export: exit $S, no manifest, no published file (hidden temp dir may remain and is ignored)"; else bad "SIGKILL mid-export: exit $S"; fi

if [[ "$FAIL" -ne 0 ]]; then echo "RESULT fail=$FAIL pass=$PASS"; exit 1; fi
echo "RESULT pass=$PASS fail=$FAIL"
