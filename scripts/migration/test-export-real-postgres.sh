#!/usr/bin/env bash
# Runs the REAL export-supabase.sh + export-table.sql through real Docker against a LOCAL throwaway PostgreSQL 17 container
# filled with fixture data (all 21 table names; numeric, timestamptz, Arabic/emoji, trailing space, jsonb, arrays; two empty tables).
# Never connects to Supabase: the credentials are generated here and the host is the local container. Needs Docker with the
# postgres:17 image. Usage: scripts/migration/test-export-real-postgres.sh
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/scripts/migration/export-supabase.sh"
NAME="forher-export-fixture"
PORT=55432
TMP="$(mktemp -d)"
PASS=0; FAIL=0
TABLES=(profiles sessions categories suppliers coupons shipping_rates products product_colors product_sizes supplier_products carts cart_items wishlists orders order_items purchases purchase_items admin_audit_log meta_event_outbox sku_backup_products sku_backup_order_items)
PW="$(node -e 'console.log(require("crypto").randomBytes(12).toString("hex"))')"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf -- "$TMP"; }
trap cleanup EXIT
ok()  { echo "PASS $1"; PASS=$((PASS+1)); }
bad() { echo "FAIL $1"; FAIL=$((FAIL+1)); }
psqlf() { docker exec -i -e PGPASSWORD="$PW" "$NAME" psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -e POSTGRES_PASSWORD="$PW" -p 127.0.0.1:$PORT:5432 postgres:17 >/dev/null
for i in $(seq 1 40); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2

SQL=""
for T in "${TABLES[@]}"; do
  SQL+="CREATE TABLE public.$T (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, amount numeric(12,2), created_at timestamptz, tags text[], meta jsonb);"
  if [[ "$T" != purchases && "$T" != purchase_items ]]; then
    SQL+="INSERT INTO public.$T (name, amount, created_at, tags, meta) VALUES
      ('عربية 😀 فستان', 123.40, '2026-11-21 10:20:30.123+02', ARRAY['a','ب'], '{\"k\":[1,2]}'),
      ('Accessories ', 0.05, '2026-01-01 00:00:00+00', NULL, NULL),
      ('plain', 99999999.99, '2026-06-30 23:59:59.999+00', ARRAY[]::text[], '{}');"
  fi
done
echo "$SQL" | psqlf >/dev/null

write_env() { # <password>
  cat > "$TMP/env" <<ENV
PGHOST=host.docker.internal
PGPORT=$PORT
PGUSER=postgres
PGDATABASE=postgres
PGPASSWORD=$1
ENV
}
run_export() { # <name> -> sets S; output dir $TMP/<name>
  local d="$TMP/$1"; mkdir -p "$d"
  set +e; EXPORT_ENV_FILE="$TMP/env" bash "$SCRIPT" "$d" >"$TMP/$1.out" 2>"$TMP/$1.err"; S=$?; set -e
}
unpublished() { [[ ! -e "$1/manifest.json" ]] && ! compgen -G "$1/*.jsonl" >/dev/null && ! compgen -G "$1/.export-incomplete.*" >/dev/null; }

# 1. success through real Docker + psql + the real SQL
write_env "$PW"
run_export success
D="$TMP/success"
if [[ "$S" -eq 0 && -f "$D/manifest.json" ]]; then ok "real PostgreSQL export succeeded (exit 0, manifest present)"; else bad "success export exit=$S: $(tail -2 "$TMP/success.err")"; fi
node --input-type=module -e '
import fs from "node:fs";
const d = process.argv[1];
const m = JSON.parse(fs.readFileSync(d + "/manifest.json", "utf8"));
const fail = (msg) => { console.log("FAILDETAIL " + msg); process.exit(1); };
if (m.status !== "complete" || m.tableCount !== 21 || m.tables.length !== 21) fail("manifest shape");
const t = Object.fromEntries(m.tables.map((x) => [x.table, x]));
if (t.orders.rowCount !== 3 || t.orders.sourceRowCount !== 3 || t.orders.recountAfterExport !== 3) fail("orders counts");
if (t.purchases.rowCount !== 0 || t.purchase_items.rowCount !== 0) fail("empty tables must export as 0 rows");
if (m.totalRows !== 19 * 3) fail("total rows " + m.totalRows);
const rows = fs.readFileSync(d + "/orders.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
const by = Object.fromEntries(rows.map((r) => [r.amount, r]));
if (!by["123.40"] || by["123.40"].name !== "عربية 😀 فستان") fail("numeric as text / Arabic + emoji");
if (by["123.40"].created_at !== "2026-11-21 08:20:30.123") fail("timestamptz must be exported as UTC text, got " + by["123.40"].created_at);
if (!by["0.05"] || by["0.05"].name !== "Accessories ") fail("trailing space must be preserved");
if (by["99999999.99"] === undefined) fail("large numeric kept exactly");
if (JSON.stringify(by["123.40"].meta) !== "{\"k\":[1,2]}" || JSON.stringify(by["123.40"].tags) !== "[\"a\",\"ب\"]") fail("jsonb / array");
if (by["0.05"].tags !== null || by["0.05"].meta !== null) fail("NULLs preserved");
if (fs.readFileSync(d + "/purchases.jsonl", "utf8") !== "") fail("empty table file must be empty");
console.log("CONTENT OK");
' "$D" >"$TMP/content.txt" 2>&1 || true
if grep -q "CONTENT OK" "$TMP/content.txt"; then ok "content exact: numeric as text, UTC timestamps, Arabic/emoji, trailing space, NULLs, jsonb/arrays, empty tables"; else bad "content check: $(cat "$TMP/content.txt")"; fi
if [[ "$(ls -A "$D" | grep -v -E '\.jsonl$|^manifest\.json$' | wc -l)" -eq 0 ]]; then ok "only the 21 .jsonl files and manifest.json were published (no count/temp/log files)"; else bad "stray files published: $(ls -A "$D")"; fi
if node "$ROOT/scripts/migration/validate-export.mjs" --verify "$D" >/dev/null 2>&1; then ok "published export re-verifies against its manifest"; else bad "verify of published export failed"; fi

# 2. wrong password => real psql authentication failure
write_env "wrong-password"
run_export wrong-password
if [[ "$S" -eq 1 ]] && unpublished "$TMP/wrong-password"; then ok "psql authentication failure => exit 1, nothing published"; else bad "wrong password: exit=$S"; fi
write_env "$PW"

# 3. a missing table (real SQL guard) => exit 1
psqlf -c "ALTER TABLE public.wishlists RENAME TO wishlists_gone" >/dev/null
run_export missing-table
if [[ "$S" -eq 1 ]] && unpublished "$TMP/missing-table" && grep -q "wishlists" "$TMP/missing-table.err"; then ok "missing table detected by the real SQL (exit 1, names the table, nothing published)"; else bad "missing table: exit=$S"; fi
psqlf -c "ALTER TABLE public.wishlists_gone RENAME TO wishlists" >/dev/null

# 4. a customer writes WHILE the export runs (not frozen) => detected by the post-export recount
mkdir -p "$TMP/live-writes"
EXPORT_ENV_FILE="$TMP/env" bash "$SCRIPT" "$TMP/live-writes" >"$TMP/live-writes.out" 2>"$TMP/live-writes.err" &
PID=$!
sleep 6
psqlf -c "INSERT INTO public.profiles (name, amount) VALUES ('written during export', 1)" >/dev/null
set +e; wait "$PID"; S=$?; set -e
if [[ "$S" -eq 1 ]] && unpublished "$TMP/live-writes" && grep -q "changed during the export" "$TMP/live-writes.err"; then ok "write during the export detected (profiles 3 -> 4): exit 1, nothing published"; else bad "live writes: exit=$S: $(tail -2 "$TMP/live-writes.err")"; fi
psqlf -c "DELETE FROM public.profiles WHERE name = 'written during export'" >/dev/null

# 5. the same fixtures again after the data is stable => success again (proves test 4 was a real detection, not a broken fixture)
run_export success-again
if [[ "$S" -eq 0 ]]; then ok "export succeeds again once the data is stable"; else bad "re-export exit=$S"; fi

# 6. database server goes away => exit 1
docker stop "$NAME" >/dev/null
run_export server-down
if [[ "$S" -eq 1 ]] && unpublished "$TMP/server-down"; then ok "database unreachable => exit 1, nothing published"; else bad "server down: exit=$S"; fi

if [[ "$FAIL" -ne 0 ]]; then echo "RESULT fail=$FAIL pass=$PASS"; exit 1; fi
echo "RESULT pass=$PASS fail=$FAIL"
