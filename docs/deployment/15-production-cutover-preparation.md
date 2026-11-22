# 15 — Production Cutover Preparation

Date: 2026-11-21

Status: **PRE-MIGRATION PREPARATION ONLY — NOT EXECUTED**. This document is a preparation and approval plan for a future cutover. It does not authorize or perform a freeze, export, database write, deployment, DNS change, environment change or rollback.

> **Update 2026-11-21 (later the same day):** the export-reliability gap described in §1.3 is **fixed and tested** — see `16-export-reliability-validation.md`. The export now publishes only after every table is verified, writes a manifest, and `import-production.mjs` refuses an export whose manifest does not verify (§1.1). The step-by-step procedure that supersedes §3–§12 is `19-production-cutover-runbook.md`; the verified configuration is `17-hostinger-final-configuration.md`; the Hostinger readiness verdict is `17-hostinger-readiness-validation.md`. Where this document and 19 differ, **19 wins**. The remaining Hostinger-side items are unverified (freeze method, Node host, process count and upload folder).

Strict safety boundaries:

- The live website remains running and accepting orders until the separately approved freeze step.
- Supabase is never modified by the migration scripts; its role here is read-only export and rollback reference.
- No production credential is stored in this document or in Git.
- No Hostinger or Supabase connection is made by this preparation task.
- Existing working-tree changes and backup files must be preserved.

## 1. Existing workflow assessment

The migration workflow is already structured around an empty-target, all-or-nothing import.

### 1.1 Main production import

`scripts/deployment/import-production.mjs` is the strict future production tool.

Required safeguards:

- Requires `PROD_IMPORT_URL` plus `--export-dir`, `--expect-host`, `--expect-db` and `--expect-user`.
- Compares the URL host, database and username with the three `--expect-*` values before writes.
- Runs `SELECT DATABASE(), CURRENT_USER()` and refuses mismatch.
- Requires exactly the 21 migrated base tables and 26 foreign keys.
- Refuses unexpected extra tables and missing tables.
- Refuses any existing trigger.
- Refuses a non-empty table; it has no reset/overwrite behavior.
- Requires all 21 export files, valid JSONL, and files newer than 24 hours by default.
- **Requires a verified `manifest.json`** (status `complete`, exactly 21 tables, sizes, row counts, SHA-256, source counts) produced by `export-supabase.sh`; checked before any database connection. An export without a manifest, including every export made before 2026-11-21, is refused.
- Uses a transaction and foreign-key-check suspension only during the load.
- Rolls back on insert errors or verification failures.
- Commits only after all row counts, financial sums, foreign-key orphan checks and text checks pass.
- Sets `orders` and `purchases` next auto-increment values only after successful commit.
- Triggers are optional and must be loaded after import because the tool requires zero triggers before import.

The tool has three modes:

| Mode | Behavior |
|---|---|
| Default `PLAN` | Read-only identity, schema, emptiness and export validation; writes nothing |
| `--rehearse` | Inserts into a transaction, verifies, then rolls back; target remains unchanged |
| `--execute` | Inserts and commits only if every verification passes |

Rehearse and execute require:

- `--confirm="IMPORT INTO <db> AS <user>"`
- `--writes-frozen`
- `--hostinger-backup-confirmed`
- `--supabase-backup=<existing non-empty backup file or directory>`

The tool prints no credentials or row contents and writes a timestamped log. It records counts, sums, inserted-table totals and error codes, not PII.

### 1.2 Export workflow

`scripts/migration/export-supabase.sh` exports 21 public tables as JSONL. `scripts/migration/export-table.sql` uses a read-only PostgreSQL transaction and exports numeric values and timestamps as text for exactness.

For data consistency, the future export must only begin after writes are demonstrably frozen.

### 1.3 Export safety gap — RESOLVED (2026-11-21)

The earlier version of `export-supabase.sh` ended its export loop with `… 2>&1 | grep -vi password || true`, which could hide a Docker or `psql` failure. That is no longer the case. The script now:

- exports every table to a hidden temporary folder and publishes nothing until all 21 tables pass;
- treats any Docker or `psql` failure, missing table, missing file, malformed or non-object JSONL line as a failure (non-zero exit);
- takes each table's row count in the same snapshot as its rows and rejects a file whose line count differs (a file cut off at a line boundary);
- re-reads all 21 counts after the export and rejects it if any changed (writes were not frozen);
- publishes `manifest.json` last (names, sizes, row counts, source counts, start/finish times, SHA-256) and re-verifies the published folder;
- refuses a non-empty output folder, and exits 129/130/143 on SIGHUP/SIGINT/SIGTERM.

Tested with a mock Docker (23 scenarios), with a real Docker + local PostgreSQL 17 fixture (9 scenarios) and in the unit suite (11 tests); details and limits in `16-export-reliability-validation.md`. **Remaining limit:** an in-place update that does not change a row count while the export runs is not detected — the write freeze is what protects against that.

### 1.4 Production import coverage

The 21-table load order is parents first:

`profiles, categories, suppliers, coupons, shipping_rates, sessions, products, product_colors, product_sizes, supplier_products, carts, cart_items, wishlists, orders, order_items, purchases, purchase_items, admin_audit_log, meta_event_outbox, sku_backup_products, sku_backup_order_items`

The tool checks:

- all 21 table counts
- exact source/target sums for nine monetary or numeric fields:
  - `orders.total_amount`
  - `orders.subtotal`
  - `orders.discount`
  - `orders.shipping_fee`
  - `order_items.total_price`
  - `order_items.unit_cost`
  - `products.selling_price`
  - `products.purchase_price`
  - `supplier_products.purchase_price`
- every exported foreign key by querying its referenced table for orphans
- Arabic and emoji product names
- known `Accessories` and `Accessories ` category names

The separate full-row comparator `scripts/migration/compare-local-full.mjs` provides all-column, stable-primary-key comparison for local JSONL/MariaDB validation. It refuses remote database hosts and must not be used to connect to Hostinger.

### 1.5 Failure behavior

Before writes:

- exit code 2 for argument, identity, export, schema, trigger or emptiness failure
- no write for missing confirmation, backup or freeze requirements
- no overwrite of any existing row

During rehearse/execute:

- foreign keys are temporarily disabled only inside the controlled load
- every insert is in a transaction
- verification failure executes `ROLLBACK`
- execute commits only after verification and sequence setup is prepared
- unexpected execution errors roll back and close the connection

After commit, the import tool sets MariaDB auto-increment values. Loading `002_triggers.sql` is a later explicit DDL action and should not happen until the data import is committed and reviewed.

## 2. Operations requiring explicit approval

Every operation below modifies or suspends production data, traffic or hosting state. None is authorized by this document.

### Database and export

- Reading credentials from the approved production Supabase shell session
- Running a fresh `pg_dump` or JSONL export
- Running the freeze mechanism
- Stopping or disabling the live Node application
- Changing Hostinger environment variables
- Loading `001_schema.sql` into the production Hostinger database
- Executing the production import tool
- Dropping or recreating production MariaDB tables
- Loading `002_triggers.sql`
- Changing MariaDB sequences or auto-increment values
- Clearing, resetting or overwriting Supabase or MariaDB data

### Application/traffic

- Deploying migration code
- Switching the Hostinger Git branch
- Creating or switching a staging app or subdomain
- Changing DNS
- Removing maintenance mode or unfreezing customer traffic
- Running test writes against real data
- Uploading or deleting real images
- Sending test Meta CAPI events to live configuration

### Rollback

- Redeploying `bcd40e5` or another rollback build
- Restoring environment variables
- Switching traffic back to Supabase
- Restoring a Supabase or Hostinger backup
- Re-entering MariaDB-written orders or customers into Supabase
- Pausing or deleting Supabase after the observation period

Each checkpoint should have named approver, timestamp, and result in the cutover log.

## 3. Pre-cutover preparation

### 3.1 Separate the preparation window from execution

Preparation may occur without a write freeze:

- review this document
- confirm export credentials in a private shell session
- confirm backup storage outside Git
- confirm the session policy
- confirm the maintenance/stop method
- confirm the rollback deployment method
- confirm the Node process count and pool size
- confirm the image directory and backup
- rehearse locally

No customer-write freeze is initiated during preparation.

### 3.2 Session policy

Choose before cutover:

- Recommended: `--skip-sessions`; customers and administrators log in again.
- Alternative: import sessions. This keeps opaque 805 session rows, requires a reviewed login-policy decision, and may retain expired or invalid session state.

Do not silently change the choice at execute time.

### 3.3 Freeze method

Preferred: stop or disable the live Node application in Hostinger for the complete export/import/smoke-test window. This is the only complete write freeze.

If hPanel cannot stop the app:

- use an approved maintenance build or maintenance route
- do not use a no-freeze window as the default

The old app cannot be put into maintenance mode safely without an approved deployment or hPanel feature. Hostinger stopping/maintenance capabilities remain unverified and require manual owner confirmation.

Do not claim `--writes-frozen` unless the app or Hostinger is actually stopped or a maintenance mechanism demonstrably denies database writes.

### 3.4 Backup preparation

Before the freeze, prepare outside Git:

- fresh Supabase custom-format dump
- SHA-256 for the dump
- JSONL export directory
- Hostinger database baseline backup
- upload folder ZIP and file count
- private copy of production environment variable names and values
- record of the currently deployed Git commit
- cutover and rollback owner names

For the custom dump:

```powershell
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$stamp
```

Future commands should use an approved private shell session and a password prompt or git-ignored environment file. They must never place credentials in chat or a checked-in file.

## 4. Fresh Supabase export procedure

Run only after a separate explicit freeze approval.

### 4.1 Custom PostgreSQL backup

Use Docker PostgreSQL 17 and read-only export credentials. The exact operator-supplied host/user/password values remain private.

Conceptual command shape:

```powershell
docker run --rm --env-file C:\private\supabase.env -v C:\forher-backup:/out postgres:17 `
  pg_dump --format=custom --schema=public --no-owner --no-privileges `
  -f "/out/forher_full_<stamp>.dump"
```

Do not use a transaction-pooler connection for `pg_dump`; use the approved session-pool or direct read-only host as documented by Supabase.

Immediately record:

```powershell
Get-FileHash "C:\forher-backup\forher_full_<stamp>.dump" -Algorithm SHA256
```

Verify the archive:

```powershell
docker run --rm -v C:\forher-backup:/out postgres:17 `
  pg_restore --list /out/forher_full_<stamp>.dump
```

Confirm the output contains `TABLE DATA` entries for all 21 public tables. Do not treat a readable archive alone as a complete restore test.

### 4.2 JSONL export

Run through the existing script only after the live app is frozen:

```bash
mkdir -p "/c/forher-backup/export_<stamp>"
./scripts/migration/export-supabase.sh "/c/forher-backup/export_<stamp>"
```

The output folder must be new and empty. The export is valid **only** if the script prints `EXPORT COMPLETE: manifest=…` and `manifest.json` exists; verify it independently with:

```bash
node scripts/migration/validate-export.mjs --verify "/c/forher-backup/export_<stamp>"   # prints EXPORT VERIFIED
```

Any other outcome means the export failed and must not be used. (A zero exit from the *old* script was not proof of success; the current one is.)

Expected files:

`profiles.jsonl`, `sessions.jsonl`, `categories.jsonl`, `suppliers.jsonl`, `coupons.jsonl`, `shipping_rates.jsonl`, `products.jsonl`, `product_colors.jsonl`, `product_sizes.jsonl`, `supplier_products.jsonl`, `carts.jsonl`, `cart_items.jsonl`, `wishlists.jsonl`, `orders.jsonl`, `order_items.jsonl`, `purchases.jsonl`, `purchase_items.jsonl`, `admin_audit_log.jsonl`, `meta_event_outbox.jsonl`, `sku_backup_products.jsonl`, `sku_backup_order_items.jsonl`

### 4.3 Export completeness checks

The manifest already records each table's row count from the export's own snapshot and the recount after the export. Before proceeding, **independently** run read-only source SQL through the approved private session. The following query shape may be recorded safely because it prints counts and totals, not PII:

```sql
SELECT 'orders' AS table_name, count(*) AS row_count FROM public.orders
UNION ALL SELECT 'profiles', count(*) FROM public.profiles
UNION ALL SELECT 'categories', count(*) FROM public.categories
UNION ALL SELECT 'sessions', count(*) FROM public.sessions
UNION ALL SELECT 'carts', count(*) FROM public.carts
UNION ALL SELECT 'cart_items', count(*) FROM public.cart_items
UNION ALL SELECT 'orders', count(*) FROM public.orders
UNION ALL SELECT 'order_items', count(*) FROM public.order_items;

SELECT count(*) AS orders,
       sum(total_amount) AS total_amount,
       sum(subtotal) AS subtotal,
       sum(discount) AS discount,
       sum(shipping_fee) AS shipping_fee,
       max(created_at) AS latest_order,
       max(order_number) AS latest_order_number
FROM public.orders;

SELECT count(*) AS products,
       sum(stock_quantity) AS stock,
       sum(selling_price) AS selling_price,
       max(updated_at) AS latest_product_update
FROM public.products;
```

Repeat key source checks after export. The values must match the count and totals represented by the JSONL files.

Minimum acceptance criteria:

- all 21 JSONL files exist and contain parseable JSONL
- no zero-line discrepancy can be explained except for genuinely empty source tables
- `purchases` and `purchase_items` are expected to match their source counts
- export file timestamps are newer than the planned import age threshold
- source financial totals match the import tool's cents conversion
- dump SHA-256 is recorded
- `pg_restore --list` lists all expected tables
- no write occurred during the export window

If writes could not be frozen, a second export is required if `count(*)` or `max(created_at)` changes between before and after snapshots. Do not continue with an inconsistent export.

### 4.4 Optional local restore verification

Before production import, restore the custom dump into an isolated local PostgreSQL container using only the existing private local password. Supabase and Hostinger must not be connected:

```powershell
docker run -d --name pg-cutover-check -e POSTGRES_PASSWORD=<local-only-password> `
  -p 127.0.0.1:5433:5432 postgres:17

docker run --rm -v C:\forher-backup:/out postgres:17 `
  pg_restore --no-owner --no-privileges --exit-on-error `
  -h host.docker.internal -p 5433 -U postgres -d postgres `
  /out/forher_full_<stamp>.dump
```

Then compare row counts and checksums against the source export. Any restore error involving Supabase-owned roles or RLS objects must be reviewed explicitly. Do not use `--force` or silent-ignore options for the production archive.

## 5. Local rehearsal with the fresh export

This may be done without Hostinger or production traffic.

Requirements:

- a local throwaway Docker MariaDB database
- fresh export outside Git
- a private non-production backup reference
- no trigger SQL loaded in the rehearsal target
- no connection to Hostinger

### 5.1 Rehearse against local MariaDB

The target URL must be a loopback MariaDB URL. `scripts/deployment/import-production.mjs` itself does not silently restrict remote hosts, so operators must control the environment and use only a throwaway local database.

```powershell
$env:PROD_IMPORT_URL = "mysql://root:<local-only-password>@127.0.0.1:3307/forher_cutover_rehearse"

node scripts/deployment/import-production.mjs `
  --export-dir="C:\forher-backup\export_<stamp>" `
  --expect-host="127.0.0.1" `
  --expect-db="forher_cutover_rehearse" `
  --expect-user="root" `
  --rehearse `
  --confirm="IMPORT INTO forher_cutover_rehearse AS root" `
  --writes-frozen `
  --hostinger-backup-confirmed `
  --supabase-backup="C:\forher-backup\forher_full_<stamp>.dump" `
  --log="C:\forher-backup\cutover-rehearse.log"
```

For local rehearsal, the session decision must match future production:

- add `--skip-sessions` if the old sessions will be excluded
- omit it only if they will be imported

The target database must be schema-loaded with `db/mariadb/001_schema.sql` and contain zero rows and zero triggers before rehearsal.

Expected output:

- mode `REHEARSE`
- connected database and username match
- 21 tables and 26 foreign keys recognized
- all 21 source counts printed
- all financial sums printed in cents
- `text round-trip checked=<n> mismatches=0`
- `RESULT: REHEARSAL OK ... ROLLED BACK`
- target row counts remain zero after rehearsal

A local rehearsal is not complete until an independent local full-row comparison is green if the export contains at least one row.

### 5.2 Independent local comparison

Run the read-only comparator against only loopback MariaDB:

```powershell
$env:MIGRATE_TARGET_URL = "mysql://root:<local-only-password>@127.0.0.1:3307/forher_cutover_rehearse"
node scripts/migration/compare-local-full.mjs "C:\forher-backup\export_<stamp>"
```

Acceptance:

- 21 tables checked
- 0 missing rows
- 0 extra rows
- 0 changed rows
- 0 differing exported column values

This comparator is also loopback-guarded and must never be pointed at Hostinger or Supabase.

## 6. Future Hostinger staging/rehearsal preparation

This is an approved manual phase and is distinct from local rehearsal.

Before the production window:

1. Confirm Hostinger has an isolated scratch database or staging application.
2. Confirm Remote MySQL is not open more broadly than necessary.
3. Load `001_schema.sql` into the approved target.
4. Run the strict tool in PLAN mode.
5. Run REHEARSE against the staging target.
6. Verify the target is unchanged after rehearsal.
7. Only with separate approval, run an isolated staging EXECUTE.
8. Run `pool-check.ts`, application smoke tests and Playwright against staging.
9. Record all results.

PLAN command shape:

```powershell
$env:PROD_IMPORT_URL = "mysql://<user>:<password>@<approved-target-host>:3306/<approved-db>"

node scripts/deployment/import-production.mjs `
  --export-dir="C:\forher-backup\export_<stamp>" `
  --expect-host="<approved-target-host>" `
  --expect-db="<approved-db>" `
  --expect-user="<approved-user>" `
  --log="C:\forher-backup\hostinger-plan.log"
```

PLAN must report 21 tables, 26 foreign keys, zero triggers and all tables empty. It makes no import writes.

Rehearse and execute remain unavailable until the owner approves the target and supplies the confirmation flags.

## 7. Future production import procedure

This procedure is not executable by this preparation task.

### 7.1 Preconditions

No GO is valid unless:

- live writes are demonstrably frozen
- the fresh export is complete and fresh
- Supabase custom and JSONL backups are verified
- Hostinger database backup is confirmed restorable
- upload directory backup and file count are complete
- session policy is recorded
- target database is empty and loaded only with `001_schema.sql`
- target has exactly 21 tables and 26 foreign keys
- target has zero triggers
- plan and rehearsal are green
- rollback owner and communication window are assigned

### 7.2 PLAN on production target

PLAN is read-only but connects to MariaDB. It requires separate approval before execution:

```powershell
$env:PROD_IMPORT_URL = "mysql://<user>:<password>@<approved-host>:3306/u893466605_for_her"

node scripts/deployment/import-production.mjs `
  --export-dir="C:\forher-backup\export_<stamp>" `
  --expect-host="<approved-host>" `
  --expect-db="u893466605_for_her" `
  --expect-user="u893466605_ahmed_hesham" `
  --max-export-age-hours=24 `
  --log="C:\forher-backup\forher-import-plan.log"
```

Expected: `PLAN ONLY — nothing was written` and target checks passed.

### 7.3 REHEARSE on production target

Rehearse on the production target should occur only on the empty target and immediately before execute:

```powershell
node scripts/deployment/import-production.mjs `
  --export-dir="C:\forher-backup\export_<stamp>" `
  --expect-host="<approved-host>" `
  --expect-db="u893466605_for_her" `
  --expect-user="u893466605_ahmed_hesham" `
  --rehearse `
  --confirm="IMPORT INTO u893466605_for_her AS u893466605_ahmed_hesham" `
  --writes-frozen `
  --hostinger-backup-confirmed `
  --supabase-backup="C:\forher-backup\forher_full_<stamp>.dump" `
  --max-export-age-hours=24 `
  --log="C:\forher-backup\forher-import-rehearse.log"
```

Add `--skip-sessions` only if the approved decision excludes old sessions.

Expected: every verification passed and transaction rolled back.

### 7.4 EXECUTE

Execute requires a final explicit approval checkpoint:

```powershell
node scripts/deployment/import-production.mjs `
  --export-dir="C:\forher-backup\export_<stamp>" `
  --expect-host="<approved-host>" `
  --expect-db="u893466605_for_her" `
  --expect-user="u893466605_ahmed_hesham" `
  --execute `
  --confirm="IMPORT INTO u893466605_for_her AS u893466605_ahmed_hesham" `
  --writes-frozen `
  --hostinger-backup-confirmed `
  --supabase-backup="C:\forher-backup\forher_full_<stamp>.dump" `
  --max-export-age-hours=24 `
  --log="C:\forher-backup\forher-import-execute.log"
```

Expected: `RESULT: COMMITTED — every check passed`, followed by sequence-position confirmation.

Do not run execute with stale, newly modified or mismatched export files. A second execute is refused because the target is no longer empty.

## 8. Destination validation

After execute and before trigger loading or traffic switching:

- confirm all 21 table counts equal source counts
- confirm money sums match in cents
- confirm 26 foreign keys and zero orphan rows
- confirm the two category names survive exactly
- confirm Arabic/emoji product names round-trip
- confirm UUID primary keys are unchanged
- confirm source and destination image URL sets match
- confirm purchases and purchase items remain empty if the source export is empty
- confirm sequence next values are at least source expectations

If an independent read-only destination comparison is technically available, compare 21 tables and all exported columns. No remote full-row comparison script may silently normalize meaningful differences.

Record no PII or row contents in reports.

## 9. Trigger and application validation

Optional trigger loading occurs only after successful execute:

```sql
-- Load db/mariadb/002_triggers.sql only if CREATE TRIGGER is approved and permitted.
```

If trigger creation fails or binary logging prevents it, skip it. The application is designed to operate without triggers.

Before switching traffic:

- set approved runtime variables
- set `DB_POOL_SIZE` according to verified process count
- confirm `NODE_ENV=production`
- confirm `NEXT_PUBLIC_SITE_URL=https://forher-272.com`
- confirm `UPLOAD_DIR=/home/u893466605/for-her-uploads`
- confirm `META_*` values are preserved, while no `NEXT_PUBLIC_APP_ENV=staging` value is set
- confirm CAPI test event code is absent
- run `pool-check.ts` against the target
- run approved application smoke tests
- run Playwright only against an isolated test database before production traffic

`pool-check.ts` expected output:

- target database and MariaDB version
- isolation `READ-COMMITTED`
- UTC time zone `+00:00`
- strict SQL mode
- `POOL OK`

Smoke tests before unfreezing:

- home and category pages
- Arabic/emoji product name
- existing image URL
- customer login
- registration in an isolated/test account
- cart and checkout with a clearly marked test order
- order history
- admin dashboard
- plain-admin denial for super-admin-only areas
- one test upload/delete only on a test product
- cron endpoint if enabled
- no credentials in logs

Do not accept live customer traffic during smoke testing. A maintenance state or Hostinger app stop must remain in effect until every critical smoke test passes.

## 10. Traffic switch and rollback reference

The traffic switch requires a final explicit production deployment approval.

Before switch:

- Supabase stays running and untouched
- the old `bcd40e5` deployment remains identifiable
- Supabase environment values remain privately available
- the fresh Supabase backup and JSONL export remain outside Git
- the Hostinger database backup remains available
- the Hostinger upload folder remains intact
- all runtime variables have passed review

After switch:

- keep the write freeze for smoke testing
- switch only after all smoke tests pass
- unfreeze customer writes or restart the app
- monitor first orders and login failures immediately
- retain Supabase for at least 14 days unless separately approved otherwise

Rollback while no real MariaDB writes exist:

- keep the site frozen or stopped
- redeploy the previous build
- restore the old environment values
- verify old Supabase login and storefront
- no MariaDB data is lost because it was never accepted

Rollback after real MariaDB writes exist:

- freeze writes again
- do not switch back automatically
- export the MariaDB-written records and supporting relationships
- prefer fix-forward while real data exists
- if rollback is unavoidable, re-enter or reconcile new orders, registrations, stock, coupon counters and relationships manually or through a separately approved reconciliation tool
- treat the result as data-loss-risk until reconciliation is validated

## 11. Estimated downtime and dependencies

Estimates are planning values, not guarantees:

| Phase | Estimate |
|---|---:|
| Pre-cutover preparation and image audit | 1–3 days |
| Backup and write freeze | 15–30 minutes |
| PostgreSQL dump and JSONL export | 10–30 minutes, size dependent |
| Export verification | 15–30 minutes |
| Hostinger schema load | 5–15 minutes |
| Plan and rehearsal | 10–30 minutes |
| Production execute | 15–60 minutes, size/latency dependent |
| Post-import validation | 30–60 minutes |
| Smoke test | 30–60 minutes |
| Complete controlled window | 2–4 hours target |

Dependencies:

- separate approval of freeze and deployment
- available maintenance/stop method
- private Supabase read-only credentials
- Docker with PostgreSQL 17
- empty Hostinger MariaDB target
- Hostinger database and upload backups
- session migration decision
- Node process count
- migration branch or deployment route
- rollback artefacts
- no DNS or live environment changes outside approval

Remote MariaDB latency and Hostinger Node runtime remain unverified.

## 12. Approval checkpoints

### Checkpoint A — preparation complete

Owner records:

- backups and export destinations
- freeze method
- session policy
- deployment/rollback route
- Pool/Node process count
- upload directory/file audit
- Metas and environment variable review

No production modification is allowed here.

### Checkpoint B — export frozen

Explicit approval to stop or disable writes and run the Supabase export.

If not stopped, explicit written rejection of the freeze assumption.

### Checkpoint C — source export verified

Explicit approval to proceed only after:

- custom dump SHA-256
- all 21 JSONL files
- source counts/totals
- no unexplained changed snapshot

### Checkpoint D — target prepared

Explicit approval to load `001_schema.sql` and run PLAN/REHEARSE.

### Checkpoint E — execute

Explicit approval for `--execute` after green rehearsal and green backup checks.

### Checkpoint F — traffic switch

Explicit approval for environment and application deployment, followed by smoke test.

### Checkpoint G — unfreeze

Explicit approval to reopen live customer traffic and monitor first orders.

### Checkpoint H — rollback decision

Explicit approval required before a rollback after the first real MariaDB write.

## 13. GO / NO-GO checklist

### GO

- [ ] Existing live website remains intentionally running until approved freeze
- [ ] Hostinger write-freeze/maintenance method is confirmed
- [ ] Supabase freeze/export credentials are available only to the approved operator
- [ ] Fresh full dump and JSONL export are complete outside Git
- [ ] Dump SHA-256 is recorded
- [ ] All 21 JSONL files parse successfully
- [ ] Source counts and financial totals match the export
- [ ] Hostinger target database is empty
- [ ] `001_schema.sql` load has green 21-table/26-FK validation
- [ ] Target has zero triggers before import
- [ ] Session policy is recorded
- [ ] PLAN is green
- [ ] REHEARSE is green and rolled back
- [ ] Independent row comparison is green in local rehearsal
- [ ] Hostinger backup is confirmed restorable
- [ ] Supabase backup is confirmed non-empty and recorded
- [ ] Upload directory and file count are backed up
- [ ] Environment values are privately approved
- [ ] Pool process count is understood
- [ ] Node runtime and deployment route are confirmed
- [ ] Rollback owner and deployment route are ready
- [ ] No real Meta test event or live image deletion is planned inside smoke tests

### NO-GO

- [ ] The live write-freeze method is unverified
- [ ] The export script had an unreviewed Docker or `psql` failure
- [ ] Any JSONL file is missing, stale or malformed
- [ ] Source count or financial snapshot changed unexpectedly
- [ ] Hostinger target is non-empty or has extra/missing schema objects
- [ ] Any target trigger is present before import
- [ ] PLAN or REHEARSE fails
- [ ] Any foreign-key orphan or text mismatch appears
- [ ] Sequence or session policy is unresolved
- [ ] Hostinger backup or environment values are unavailable
- [ ] Upload directory cannot be protected or restored
- [ ] Node process count/pool limit is unknown
- [ ] Rollback build or Supabase environment values are unavailable
- [ ] The owner has not explicitly approved execute and traffic switch

Any NO-GO result requires stop and fix-forward preparation, not execute or production deployment.

## 14. Final conclusion

The current production import is adequately gated for an empty-target, all-or-nothing migration, but cutover remains unsafe until the live write-freeze and fresh-export completeness are independently proven.

The most important preconditions are:

1. freeze live writes completely
2. verify a fresh Supabase dump and all 21 JSONL files
3. rehearse locally and, if approved, rehearse on an isolated Hostinger target
4. keep Supabase unchanged and restorable
5. execute only with explicit approval and a complete rollback package

This document intentionally authorizes no production action.