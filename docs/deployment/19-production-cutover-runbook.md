# 19 — Production cutover runbook (PREPARED — NOT EXECUTED)

Date: 2026-11-21 · Branch `migration/mariadb-final-validation`.
**This document authorises nothing.** The live site is still taking real orders on Supabase. Every step that changes production is marked **[APPROVAL]** and needs your explicit go-ahead *at that moment*, recorded in the cutover log (who, when, result). Placeholders (`<…>`) are filled in privately; **never write a password or token into chat, a ticket, a script or Git.**

Related: export reliability `16`, final configuration `17-hostinger-final-configuration.md`, Hostinger readiness `17-hostinger-readiness-validation.md`, import safeguards `15`, rollback `10`/`07`, route to deploy `09 §1`.

## 0. Decisions to make before the window (Checkpoint A)
| Decision | Proposed default | Consequence |
|---|---|---|
| **Sessions** | **Skip them: `--skip-sessions`** | After the cutover **every customer and every admin is logged out once and must log in again** (phone + the same password; passwords are imported). Carts, wishlists, orders, accounts are unaffected (they are separate tables). The 805 old sessions stay only in Supabase. Tell customers/admins in advance. If you prefer to import sessions, drop the flag; not recommended (expired/stale sessions come along). **Do not change this choice during the window.** |
| Write-freeze method | stop the Node app in hPanel (if the button exists) | Only a full stop is a complete freeze. A maintenance page/build needs separate approval. Doc 19 §2. |
| Deploy route | change the connected branch to the migration branch for the cutover, or merge to `main` at the moment | See `09 §1`. `main` deploys on push. |
| Triggers (`002_triggers.sql`) | **skip** | The app does the trigger work itself (stock floor, Meta outbox row, role guard, supplier `updated_at`); loading them is optional and untested on Hostinger. |
| Maintenance window | lowest-traffic hour, **2–4 hours** | Estimates in `15 §11`. |
| Rollback owner and a second person | named in advance | `10`. |

**Preparation that needs no freeze (do it now, any time):** read docs 16–19; complete the Hostinger checks of `17 §6` that need only reading (Node version, process count, upload folder, 20 image URLs); put a **private copy of every current production environment value** (old Supabase keys, `UPLOAD_DIR`, Meta values) in a password manager; note the live commit (`bcd40e5`); install/start Docker; confirm `.env.migration` has the five `PG*` names for a **session-mode or direct** connection (not the transaction pooler); confirm Remote MySQL allows your PC's IP; confirm 25 GB+ free disk for backups; run the local rehearsal (§ L) with the existing export so every command is familiar.

## Gate summary
| Step | Needs approval? | Touches production? |
|---|---|---|
| 1 freeze approval | **Yes** | decision only |
| 2 freeze | **Yes** | **stops customer writes** |
| 3–7 backup, export, verification | **Yes** (reads production Supabase, read-only) | no writes |
| 8–9 prepare + load schema | **Yes** | **writes to Hostinger DB (DDL)** |
| 10 PLAN | **Yes** (connects to Hostinger, read-only) | no writes |
| 11 REHEARSE | **Yes** | writes rolled back |
| 12–13 EXECUTE | **Yes, separate approval** | **commits production data** |
| 14 verification | no | read-only |
| 15 configure + deploy | **Yes** | **changes live app** |
| 16 smoke tests | no (still frozen) | writes test data |
| 17 reopen | **Yes** | **live traffic** |
| 18–19 monitor, keep Supabase | — | — |

---

## 1. Approval to freeze [APPROVAL]
Owner states in writing: window start/end, freeze method, sessions decision, deploy route, rollback owner. Customers/admins are told about the maintenance window and the one-time re-login.

## 2. Freeze customer writes [APPROVAL]
1. Stop or disable the Node application in hPanel (or put the approved maintenance page up). **Do not claim a freeze unless it is demonstrably in force.**
2. Prove it: (a) the site shows the maintenance state / is unreachable; (b) a test order attempt from a second browser or phone fails; (c) read-only, in Supabase: run `SELECT count(*), max(created_at) FROM public.orders;` and `SELECT count(*) FROM public.profiles;` twice, **at least 3 minutes apart**, and confirm both results are identical. Write them in the log.
3. Anything that can still write (cron jobs, admin tools, the Meta worker) is stopped too. Note the time: **freeze start = T0**.

## 3. Fresh PostgreSQL backup [APPROVAL — read-only on Supabase]
Private shell, credentials only from the git-ignored `C:\private\supabase.env` (names `PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE`).
```powershell
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"; $stamp          # write it down, used everywhere below
docker run --rm --env-file C:\private\supabase.env -v C:\forher-backup:/out postgres:17 `
  pg_dump --format=custom --schema=public --no-owner --no-privileges -f "/out/forher_full_$stamp.dump"
Get-FileHash "C:\forher-backup\forher_full_$stamp.dump" -Algorithm SHA256 | Tee-Object "C:\forher-backup\forher_full_$stamp.dump.sha256"
docker run --rm -v C:\forher-backup:/out postgres:17 pg_restore --list "/out/forher_full_$stamp.dump" | Select-String "TABLE DATA" | Measure-Object
```
*Expected:* file exists and is non-empty; SHA-256 recorded; **21** `TABLE DATA` lines. Never overwrite an older dump (`forher_full_20261120-032419.dump` stays untouched). *Abort if:* the dump fails, or fewer than 21 table-data entries.

## 4. JSONL export, 21 files [APPROVAL]
```bash
# Git Bash, repository root (branch migration/mariadb-final-validation)
bash scripts/migration/export-supabase.sh "/c/forher-backup/export_<stamp>"
```
*Expected last line:* `EXPORT COMPLETE: manifest=…/manifest.json`. The folder must be **new and empty**. Any other output means **the export failed — do not use it** (delete the folder, find the cause, run again with a new folder). If the script reports `changed during the export`, the freeze was not complete: stop and fix the freeze first.

## 5. Verify the manifest and checksums
```powershell
node scripts/migration/validate-export.mjs --verify "C:\forher-backup\export_<stamp>"
Get-FileHash "C:\forher-backup\export_<stamp>\manifest.json" -Algorithm SHA256 | Tee-Object "C:\forher-backup\export_<stamp>.manifest.sha256"
```
*Expected:* `EXPORT VERIFIED: 21 tables match manifest.json`. Open `manifest.json` (it contains no row data): `status` is `complete`, `tableCount` 21, `exportStartedUtc` after T0, every table has `rowCount == sourceRowCount == recountAfterExport`.

## 6. Compare source counts and financial totals (read-only, Supabase)
The manifest already proves per-table counts from the export's own snapshot. Cross-check **independently** and the money:
```sql
SELECT count(*) AS orders, sum(total_amount) AS total_amount, sum(subtotal) AS subtotal, sum(discount) AS discount,
       sum(shipping_fee) AS shipping_fee, max(created_at) AS latest_order, max(order_number) AS latest_order_number FROM public.orders;
SELECT sum(total_price) AS item_total, sum(unit_cost) AS unit_cost FROM public.order_items;
SELECT count(*) AS products, sum(selling_price) AS selling_price, sum(purchase_price) AS purchase_price, sum(stock_quantity) AS stock FROM public.products;
SELECT sum(purchase_price) FROM public.supplier_products;   SELECT count(*), sum(used_count) FROM public.coupons;
```
*Expected:* the order count and `max(order_number)` equal the manifest; the sums equal what the import tool will print as "expected" in step 10 (it converts to cents). **Any difference = stop.** Record the numbers (no PII).

## 7. Prove the backup is restorable (recommended; local only)
Restore the dump into a **local throw-away** PostgreSQL (no Supabase, no Hostinger), then compare counts: see `15 §4.4` (needs the stub roles `anon`, `authenticated`, `service_role` and an `auth.uid()` function, as in the 2026-11-20 validation). *Expected:* restore finishes with no errors and all 21 counts equal the manifest. Delete the container afterwards.

## 8. Prepare the empty Hostinger database [APPROVAL]
1. hPanel → Databases: confirm `u893466605_for_her` has **0 tables**. Take a baseline backup (hPanel Backups or a phpMyAdmin export of the empty DB) and keep it.
2. Confirm Remote MySQL allows your current public IP, and **only** that.

## 9. Load the schema [APPROVAL — first DDL on Hostinger]
```powershell
$sec = Read-Host "Hostinger DB password" -AsSecureString
$env:MYSQL_PWD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
Get-Content -Raw db\mariadb\001_schema.sql | docker run --rm -i -e MYSQL_PWD mariadb:11.8.9 `
  mariadb -h <HOSTINGER_DB_HOST> -u u893466605_ahmed_hesham u893466605_for_her
Remove-Item Env:MYSQL_PWD
```
*Verify (read-only):* exactly **21 tables, 26 foreign keys, 0 triggers, 0 rows**. If anything fails: drop what was created (the database started empty) and report; do not continue.

## 10. PLAN (read-only) [APPROVAL — connects to Hostinger]
Create the URL privately (`PROD_IMPORT_URL` only in this shell, password URL-encoded):
```powershell
$env:PROD_IMPORT_URL = "mysql://u893466605_ahmed_hesham:<URL_ENCODED_PASSWORD>@<HOSTINGER_DB_HOST>:3306/u893466605_for_her"
node scripts/deployment/import-production.mjs `
  --export-dir="C:\forher-backup\export_<stamp>" --expect-host="<HOSTINGER_DB_HOST>" `
  --expect-db="u893466605_for_her" --expect-user="u893466605_ahmed_hesham" --skip-sessions `
  --log="C:\forher-backup\forher-import-plan-<stamp>.log"
```
(Add `--ssl` only if step 2 of `17 §6` showed TLS is required.) *Expected:* `export manifest verified`, `target checks passed: 21 tables, 26 FKs, 0 triggers, all tables empty`, the printed expected counts and cent sums **equal step 6**, `PLAN ONLY — nothing was written`. The tool **refuses** if the manifest is missing/invalid, the identity differs, the schema differs, any table is not empty, any trigger exists, or an export file is older than 24 h.

## 11. REHEARSE — insert everything, verify, ROLL BACK [APPROVAL]
Same command plus: `--rehearse --confirm="IMPORT INTO u893466605_for_her AS u893466605_ahmed_hesham" --writes-frozen --hostinger-backup-confirmed --supabase-backup="C:\forher-backup\forher_full_<stamp>.dump"` (and a new `--log`). *Expected:* `RESULT: REHEARSAL OK … ROLLED BACK`. **Verify the rollback:** every table still has 0 rows (`SELECT table_name, table_rows …` is not exact; count each table, or re-run PLAN which re-checks emptiness). If rows remain or any check failed: **stop**.

## 12. Approval for EXECUTE [APPROVAL — separate, explicit]
Checklist (all must be true): freeze proven; export verified; dump + SHA-256 recorded; backup restore checked; Hostinger baseline backup exists; schema loaded and validated; PLAN and REHEARSE green; rollback owner present; `--skip-sessions` confirmed.

## 13. EXECUTE — the production import [APPROVAL]
Same command as the rehearsal with `--execute` instead of `--rehearse`. *Expected:* `RESULT: COMMITTED — every check passed`, then the auto-increment positions for `orders` and `purchases` set. All-or-nothing: on any failure nothing is committed. A second run is refused (tables are no longer empty). **Do not load `002_triggers.sql`.**

## 14. Verify the result (read-only)
1. The tool already checked, inside the transaction: all counts, 9 monetary sums, every foreign key for orphans, Arabic/emoji names and the `Accessories` / `Accessories ` pair.
2. Independently, in phpMyAdmin or the Docker client: the 20 table counts (21 minus `sessions`, which is intentionally 0) equal the manifest; `SELECT COUNT(*), SUM(total_amount) FROM orders` equals step 6; `SELECT MAX(order_number) FROM orders` equals step 6 and `SHOW TABLE STATUS LIKE 'orders'` shows `Auto_increment` > it; 26 FKs; 0 triggers.
3. Image URLs: `SELECT COUNT(DISTINCT image_url) FROM products` plus the audit in `docs/migration/09-image-audit.md`: all URLs begin `https://forher-272.com/uploads/`.
4. **Honest limit:** the full-row comparison script refuses remote databases on purpose, so a complete column-by-column check on Hostinger is not available; the in-transaction checks plus the local full-row result (32,262 rows, 0 differences on the 2026-11-20 export) are the evidence. Optional extra: run the same local full-row comparison on the **fresh** export against a throw-away local MariaDB first (`§L`).
*Any unexplained difference = abort the cutover (do not deploy); the old site is still intact and can be restarted — doc 10 §A.*

## 15. Configure and deploy the application [APPROVAL]
1. Set the variables exactly as in `17 §2` (placeholders from the private store). Keep every Supabase and Meta value as it is; `META_CAPI_TEST_EVENT_CODE` **set to a Test-Events code for the smoke test** (see step 16), `NEXT_PUBLIC_APP_ENV` and `UPLOADS_READ_ONLY` absent.
2. Deploy the approved commit by the chosen route (`09 §1`); wait for the build to finish with `NEXT_PUBLIC_SITE_URL` present. Start the app but **keep customers out** (maintenance state still on).
3. `pool-check.ts` from your PC against the same URL: `POOL OK`, `READ-COMMITTED`, `+00:00`, strict mode.

## 16. Smoke tests before reopening (still frozen to customers)
Use only an internal route or the admin accounts. Prefer a product with **stock 0** and no coupon, so the real counters stay exact. Name the order `TEST – DO NOT SHIP`.
- Home, a category, a product with an Arabic/emoji name, and 5 existing image URLs load.
- Log in as an existing customer (everyone must re-enter their password: sessions were skipped) and as an admin; a plain admin is refused on coupons/users.
- Cart → checkout → **one** test order; it appears in "My orders" and in admin; then set it to **Cancelled**.
- Meta: because the test order queues a Purchase, `META_CAPI_TEST_EVENT_CODE` must be set so Meta files it under *Test Events* and not in live data. **Afterwards remove the variable and restart.** (Browser Pixel `PageView`s from your browsing are unavoidable and negligible; admin pages send none.)
- Upload: only on a **test product**; never delete or replace a real image.
- Logs contain no credentials; no 5xx; `SHOW STATUS LIKE 'Threads_connected'` is well under 75.
- Record the test order number: it stays in the database as history.

## 17. Reopen customer traffic [APPROVAL]
Remove `META_CAPI_TEST_EVENT_CODE`; restart; one final home-page load; then lift the maintenance state. **Freeze end = T1.** Announce nothing until the first real order has succeeded.

## 18. Monitor the first real orders
Watch the first orders personally (the checkpoints in `06 §5` / `08`): each order appears in MariaDB with the right total; login failures; 5xx; image 404s; `Threads_connected`; `meta_event_outbox` pending rows draining. Keep a list of order numbers and times after T1. First 24 h hourly, then daily for 7 days.
**Decision point before the first real order:** keep going or roll back (`10 §A` is lossless only until a real order exists; afterwards it is not — `10 §B`).

## 19. Keep Supabase intact for at least 14 days
Do not pause, change, delete or rotate Supabase, and keep the old environment values and the commit `bcd40e5` until you approve retirement in writing. Keep the dump, its SHA-256, the export folder, the manifest and the Hostinger baseline backup.

---

## L. Local rehearsal (no approval needed; no Supabase, no Hostinger)
```powershell
docker exec forher-mariadb-test mariadb … -e "CREATE DATABASE forher_cutover_rehearse …"      # throw-away database
# load db/mariadb/001_schema.sql into it, then:
node scripts/migration/validate-export.mjs --verify "<an export that has a manifest>"
$env:PROD_IMPORT_URL="mysql://root:<local-password>@127.0.0.1:3307/forher_cutover_rehearse"
node scripts/deployment/import-production.mjs --export-dir=… --expect-host=127.0.0.1 --expect-db=forher_cutover_rehearse --expect-user=root --skip-sessions --rehearse --confirm="IMPORT INTO forher_cutover_rehearse AS root" --writes-frozen --hostinger-backup-confirmed --supabase-backup=<any non-empty file> --log=…
$env:MIGRATE_TARGET_URL=…; node scripts/migration/compare-local-full.mjs "<export dir>"        # full-row check, loopback only
```
The tool does not itself restrict the host; point it **only** at the throw-away local database. The 2026-11-20 export has no manifest and is refused; use a fresh export (or a fixture export from `test-export-real-postgres.sh`) for a rehearsal.

## Abort rules (any one stops the cutover)
Freeze not proven · export script did not print `EXPORT COMPLETE` · `--verify` fails · source totals ≠ PLAN totals · schema load not exactly 21/26/0 · PLAN or REHEARSE fails · rows remain after REHEARSE · EXECUTE did not print `COMMITTED` · verification differs · app cannot reach the database · smoke test fails. After any abort **before step 15 the old site is untouched and simply restarts**; after step 15 follow `10`.

## Time plan (planning values, not guarantees)
Freeze 15–30 min · dump + export 20–60 min · verification 30–60 min · schema + PLAN + REHEARSE 30–60 min · EXECUTE 15–60 min · verification + deploy + smoke 60–120 min → **2–4 hours** of customer-facing downtime. Remote-database latency from Hostinger's Node host is untested.
