# Final cutover plan: Supabase → Hostinger MariaDB

Status: **PLAN ONLY. Nothing in this document has been executed.** Written 2026-11-22 (UTC) from read-only evidence. No database was written to, nothing was frozen, deployed, committed or pushed, DNS is untouched, and no tool or historical evidence was removed. Supabase remains the source of truth until a cutover is explicitly approved.

Evidence used (all outside git because it contains customer data): fresh read-only Supabase export `C:\forher-backup\export_plan_20261122-111101` (export window 09:11:01Z–09:12:17Z, 21 tables, 33,869 rows, manifest verified), full comparison report `C:\forher-backup\cutover_comparison_20261122-1111.json` (primary keys and column names only, no cell values), the earlier partial reconciliation `reconcile_*_20261122-105143.json`, the pre-test baseline and dumps, and live read-only queries on Hostinger at ~09:10Z.

---

## 0. Approved policy and business decisions (2026-11-22, supersedes every "decision pending" mark below)

**Supabase is the single source of truth. Hostinger MariaDB must become an accurate copy of Supabase. Supabase wins every business-data conflict.** No Hostinger value is retained when Supabase differs; no business value is invented or edited by hand; rows are never duplicated and IDs/auto-increment are never reset; authentication hashes and relationships are copied verbatim; sessions stay excluded (policy D2).

| Item | Approved decision |
|---|---|
| C1 product `ea2abdd8-…` `selling_price` | **Supabase value 1000.00** |
| C2 product `8c4318fd-…` `is_active` | **Supabase value: inactive** |
| C3 coupon RORO `7488cee4-…` `used_count` | **Supabase value 95** |
| C5 supplier product `50428d61-…` | **complete Supabase row, including `updated_at`** |
| Missing rows / changes / deletions | applied from the frozen Supabase snapshot by `delta-sync.mjs --conflict-policy=source-wins --allow-delete`; the 148 earlier rows are repaired by primary key, never re-inserted |

What this approval does **not** cover (still needs separate approval each): any write to Hostinger production, a Supabase freeze, the final synchronization, environment changes, commit/push/merge, deployment/DNS, opening the site, retiring Supabase. See §9 for the updated exact procedure and `docs/migration/final-readiness-report-20261122.md` for the evidence.

## 1. Current architecture

| Question | Answer | Evidence |
|---|---|---|
| Which database does the **live site** (forher-272.com) use? | **Supabase (PostgreSQL).** | The deployed branch is `main` (HEAD `bcd40e5`, 2026-11-19): its only DB layer is `lib/supabase/admin.ts` + `@supabase/supabase-js`, no `mysql2`. Supabase keeps receiving real writes (see below). The site runs on Hostinger (`platform: hostinger`, Next.js) and serves images itself from `/uploads`. |
| Does the MariaDB port run in production? | **No.** It exists only as uncommitted working-tree changes on branch `migration/mariadb-final-validation` (same commit `bcd40e5`; ~100 modified files plus new `db/`, `lib/db/`, `lib/services/`, `scripts/`, `docs/`, `e2e/`, `tests/`). Production code has never connected to Hostinger MariaDB. | `git status`, `git ls-tree main` |
| Is Supabase still changing? | **Yes.** Since the snapshot imported at 22:45Z on 2026-11-21 it gained 10 profiles, 20 products, 4 orders, 88+ audit rows, supplier products, carts, wishlists, etc. A real admin (e.g. "Amira Mohamed", "Nada Abd ElNasser") creates and edits products and an order arrives every few hours. | export comparison |
| What is in Hostinger MariaDB? | A **2026-11-21 snapshot** (305 orders, 2,215 products, 812 profiles, imported 22:45Z with `import-production.mjs --snapshot`, which loaded all 21 tables atomically), **plus 148 extra rows inserted at ~09:00Z by a separate reconciliation session** (see §1.2), **plus 1 session** (a Hostinger-only login). No triggers, routines, events or views exist. 26 FKs exist. | live queries |
| Is anything writing to Hostinger right now? | **No ongoing writer found.** `SHOW PROCESSLIST` shows only my own connection, no client has an established connection to port 3306 from this PC, and table `update_time`s stopped at 09:04:27Z (my own cleanup). **But three actors have written to it today**: (1) the snapshot import (2026-11-21 22:45Z); (2) my Phase-5 E2E test session (fully removed again, see `docs/testing/complete-hostinger-e2e-report.md` §P7); (3) the reconciliation session (below). A fourth, latent writer exists: **two `next dev` servers on :3000 run from this repo and `.env.local` contains the Hostinger `DATABASE_URL`**, so any page visit or login writes sessions/carts to Hostinger (the one extra `super_admin` session created 2026-11-21 22:51Z came from exactly this). | processlist, netstat, process list |
| Background jobs / sync processes? | None are deployed. The live site's Meta cron (`/api/cron/meta-events`) reads the **Supabase** outbox. Hostinger's outbox holds 308 rows, **all `sent`, 0 pending**, so no Meta event can be re-sent from it. A Codex agent runtime is also present on this machine (its reconcile script is `C:\forher-backup\reconcile-hostinger.mjs`). | `meta_event_outbox` status, process list |

Connection configurations (names only, no secrets):
- `.env.local` (repo): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (legacy, still present), `NEXT_PUBLIC_SITE_URL`, `META_CAPI_ACCESS_TOKEN` (**real token, must stay out of any test run**), `DATABASE_URL` (Hostinger, remote host `srv991.hstgr.io:3306`, DB `u893466605_for_her`, user `u893466605_ahmed_hesham`).
- `.env.migration`: `PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE/PGSSLMODE` for the read-only Supabase export (via a Docker `psql`).
- Process-only: `PROD_IMPORT_URL` (used by `import-production.mjs` and the reconcile script).
- Hostinger remote access is **IP-allowlisted and the operator's public IP is dynamic** (it changed from 41.33.141.180 to 196.132.65.228 during Phase 5, locking me out once).

### 1.1 Origin of the 9 tables that differed from the baseline

They are exactly the tables touched by the **148 rows inserted by the reconciliation session** (08:51Z export, ~09:03Z inserts), which ran concurrently with my cleanup:

| Table | Inserted | | Table | Inserted |
|---|---:|---|---|---:|
| admin_audit_log | 88 | | supplier_products | 19 |
| cart_items | 13 | | carts | 10 |
| order_items | 6 | | wishlists | 4 |
| meta_event_outbox | 4 | | product_colors | 3 |
| profiles | 1 | | **total** | **148** |

Their `created_at` values are the original Supabase times (hence "old" timestamps), which is why they looked like a mystery. The identical-checksum tables (12) are unaffected.

### 1.2 Review of the 148 inserts: **they are defective and must be repaired, not trusted**

1. **FK orphans.** They were inserted with foreign-key checks off, but their parents were never inserted. Hostinger now violates its own constraints: `carts.user_id→profiles` 9 orphans, `supplier_products.product_id→products` 19, `product_colors.product_id→products` 3, `order_items.order_id→orders` 6 (4 orders), `meta_event_outbox.order_id→orders` 4. **Every orphan's parent is a source-only row** (9 profiles, 20 products, 4 orders), so inserting those parents resolves all of them.
2. **Literal text `null` instead of SQL NULL** in 69 rows: `profiles` 1 row (`phone_2`, `email`, `city`, `avatar_url`), `order_items` 6 rows (`sku`, `size_name`, and `image_url`/`color_name` in one), `supplier_products` 19 rows (`supplier_sku`), `admin_audit_log` 38 rows (`entity_id`), `meta_event_outbox` 4 rows (`last_error`). Untouched rows contain 0 empty strings in those columns, so this is purely an artefact of that script.
3. **Zero-date** (`0000-00-00 00:00:00.000`) in `meta_event_outbox.locked_until` for the same 4 rows (written with a non-strict session; the server's default `sql_mode` is non-strict, see §3.6).
4. The reconcile report's "conflicts" on `is_active`, `show_on_home`, `has_sizes`, `is_best_seller`, `printed`, `confirmed` (3,000+ rows) are **false positives** of that script (boolean `true` vs `1` comparison), not real differences. My comparator normalises types correctly.

---

## 2. Full comparison summary (fresh Supabase export vs Hostinger, all 21 tables)

Primary keys are `id` (uuid) except `sessions`; `sku_backup_*` have no PK and were compared by full-row content. All 21 tables compared on every common column; no source-only columns exist (schema parity). Target-only columns are by design: `cart_items.color_key/size_key` (generated), and the unfilled `purchases`/`purchase_items` structure (empty on both sides).

| Table | Source | Hostinger | Match | **Missing in Hostinger** | **Extra in Hostinger** | **Changed** (columns) |
|---|---:|---:|---:|---:|---:|---|
| profiles | 822 | 813 | 812 | **9** | 0 | 1 (`phone_2,email,city,avatar_url`, `'null'` text) |
| sessions | 883 | 1 | 0 | 883 (**rule: exclude**) | 1 | 0 |
| categories | 72 | 72 | 72 | 0 | 0 | 0 |
| suppliers | 88 | 88 | 88 | 0 | 0 | 0 |
| coupons | 4 | 4 | 3 | 0 | 0 | **1** (`used_count`: source 95, Hostinger 93) |
| shipping_rates | 27 | 27 | 27 | 0 | 0 | 0 |
| products | 2,235 | 2,215 | 2,213 | **20** | 0 | **2** (`selling_price` 1000 vs 650; `is_active` false vs 1) |
| product_colors | 3,504 | 3,504 | 3,504 | 0 | 0 | 0 (3 orphans, §1.2) |
| product_sizes | 96 | 96 | 96 | 0 | 0 | 0 |
| supplier_products | 2,479 | 2,479 | 2,459 | 0 | 0 | 20 (19 × `supplier_sku` `'null'`; 1 × `updated_at`) |
| carts | 821 | 821 | 821 | 0 | 0 | 0 (9 orphans) |
| cart_items | 1,213 | 1,214 | 1,213 | 0 | **1** | 0 |
| wishlists | 265 | 265 | 265 | 0 | 0 | 0 |
| orders | 309 | 305 | 305 | **4** (#343–346) | 0 | 0 |
| order_items | 490 | 490 | 484 | 0 | 0 | 6 (`sku,size_name,image_url,color_name`, `'null'` text; 6 orphans) |
| purchases / purchase_items | 0 / 0 | 0 / 0 | – | 0 | 0 | 0 |
| admin_audit_log | 19,289 | 19,287 | 19,249 | **2** | 0 | 38 (`entity_id` `'null'` text) |
| meta_event_outbox | 308 | 308 | 304 | 0 | 0 | 4 (`last_error` `'null'`, `locked_until` zero-date; 4 orphans) |
| sku_backup_products / _order_items | 928 / 36 | 928 / 36 | all | 0 | 0 | 0 |

**Business invariants checked on the Supabase export itself:** `orders.subtotal = Σ order_items.total_price` for **all 309 orders**, stock sum **1,963 = Hostinger 1,963**, **0 negative stock**, 0 missing-product stock, roles `customer 807 / admin 13 / super_admin 2`, **822 of 822 password hashes are bcrypt** (so passwords migrate unchanged), and all new products' media (25 URLs) return HTTP 200 on the live site.

### 2.1 Classification

**A. Present in Supabase, missing in Hostinger (33 rows → INSERT, parents first):**
- 9 `profiles` (all `customer`, created 2026-11-21 23:07Z → 2026-11-22 06:58Z); the exact primary-key lists for every category in this section are in `cutover_comparison_20261122-1111.json` → `tables.<table>.missing / extra / changed`.
- 20 `products` (created 06:07Z → 08:36Z today by the real admins; their colours/supplier rows are already present as orphans).
- 4 `orders` #343, #344, #345, #346 (all `pending`, created 23:25Z → 00:37Z; all have a user). Their 6 `order_items` and 4 sent `meta_event_outbox` rows are already in Hostinger (as orphans), so the only inserts are the orders. Hostinger `AUTO_INCREMENT` is 349 (> 346), so no number collision exists (verified: 0 collisions).
- 2 `admin_audit_log` rows (`3b977088-748a-44ce-a028-62cfefeaa208`, `15f17f57-344d-4e4a-bd17-dcb9c94f0d0a`).
- 883 `sessions`: excluded by the existing rule, see D2.

**B. Present in both, different (the 148-row defects plus true source changes):**
- *Repair defects (68 rows, source is authoritative, no business ambiguity):* the `'null'`/zero-date rows listed above → `UPDATE … SET col = <source value, NULL>`.
- *True post-snapshot source changes (4 rows):* coupon `RORO` `used_count` 93 → 95; product `8c4318fd-4f15-4da4-a0d6-177460f74b59` active → **inactive** (Supabase audit log: admin update at 2026-11-22 00:01Z); product `ea2abdd8-c210-43b8-8958-717315dd7ed8` selling price 650 → **1,000** (**no audit entry, `updated_at` unchanged**, see C1); supplier product `50428d61-da55-4ae2-9232-aafb64d71829` `updated_at` 2026-11-01 → 2026-11-21 22:57Z.

**C. Present in Hostinger, absent in Supabase (2 rows):**
- `cart_items` `bc0e8020-1d0d-4dcd-8a14-6cdefe2812a9` (created 2026-11-21 21:07Z, qty 1, belongs to a real customer's cart that exists in Supabase): the customer removed it after the snapshot → **DELETE** (D4).
- `sessions` `fce4243e-…` (super_admin, created by a local `:3000` login against Hostinger) → delete or ignore (D2/D4).

**D. Conflicts requiring a business decision (none can be settled by timestamps):**

| # | Row | Source (Supabase) | Hostinger | Why it needs a decision |
|---|---|---|---|---|
| C1 | `products ea2abdd8-…` `selling_price` | 1000.00 | 650.00 | Both rows carry the same `updated_at` and Supabase has no audit entry for it: changed outside the audited admin path. Default rule (Supabase is truth) applies 1,000, but a **1,000 vs 650** gap is large; confirm it is intentional. |
| C2 | `products 8c4318fd-…` `is_active` | false | true | Audited admin change at 00:01Z. Default: apply (hide product). Confirm if the product should be visible. |
| C3 | `coupons 7488cee4-…` (RORO) `used_count` | 95 | 93 | Default: take 95; **do not also re-count** from the 4 newly inserted orders (the app increments at order time, so inserting order rows must not touch coupon counters). |
| C4 | `profiles cdd06d02-…` | NULLs | `'null'` text | Defect, not a conflict; listed for completeness. |

There are **no** rows where Hostinger holds a *newer legitimate* business change (no customer, order, stock or admin edit was ever made on Hostinger by anyone other than test sessions that were already removed). **No Hostinger-only business data exists**, so the source-of-truth rule can be applied without loss.

---

## 3. Migration readiness

### 3.1 Schema, FKs, dependency order
`db/mariadb/001_schema.sql` is loaded on Hostinger: 21 tables, 26 FKs, utf8mb4 `unicode_nopad_ci` (needed for the `Accessories`/`Accessories ` categories). Insert order (parents first): `profiles, categories, suppliers, coupons, shipping_rates, [sessions], products, product_colors, product_sizes, supplier_products, carts, cart_items, wishlists, orders, order_items, purchases, purchase_items, admin_audit_log, meta_event_outbox, sku_backup_*`. Delete order is the reverse. FK delete rules: `orders.user_id`, `order_items.product_id`, `cart_items.product_id`, `purchase_items.product_id`, `purchases.supplier_id`, `products.category_id` are **RESTRICT**; `orders.coupon_id`, `products.supplier_id`, `categories.parent_id` are SET NULL; cart/colour/size/session/wishlist children CASCADE.
**Today the live Hostinger data already violates 5 of these FKs (§1.2); the sync must leave 0 orphans across all 26.**

### 3.2 Triggers, functions, indexes, constraints
Supabase has 25 functions and 4 triggers (outbox enqueue, stock floor, supplier `updated_at`, role self-change). Hostinger has **0 triggers/routines/events/views** and the application does not need them: the app performs the stock floor (`GREATEST`), the Meta outbox enqueue (`INSERT IGNORE`) and `updated_at` (`ON UPDATE`) itself (`TEST_NO_TRIGGERS=1` passes the full suite). **Keep Hostinger trigger-free** (creating triggers there was never verified and the sync must not enqueue outbox events for historical orders).

### 3.3 Auto-increment and ID mappings
No ID mapping is needed: every key is a UUID except `orders.order_number` (AUTO_INCREMENT, preserved verbatim, source max 346, Hostinger next 349) and `purchases.purchase_number` (next 4; source has no purchases). After any sync the next order number must be `> max(source)`. Hostinger's sequence is already at 349 (my Phase-5 test orders consumed #343–#348 and were deleted), so **#347–#348 will simply never exist** (a harmless gap), and the 4 real orders #343–#346 are inserted with their own explicit numbers (verified: no collision). Never reset the sequence lower.

### 3.4 Authentication
Custom auth: `sessions(token_hash SHA-256)` + bcrypt passwords. 822/822 hashes are bcrypt and are copied verbatim. Sessions are excluded by rule (D2): everyone logs in again once.

### 3.5 Business data
Order maths, stock, coupons, carts, wishlists, profiles, audit log and the outbox are representable 1:1 (the earlier full comparison proved 32,262 rows × 301,148 values identical; today's delta is only the rows above). Booleans become `TINYINT(1)`, `jsonb`/`text[]` become JSON text with `JSON_VALID` checks, `timestamptz` becomes UTC `DATETIME(3)`.
Meta outbox: all 308 Hostinger rows are `sent`; the live Supabase outbox may hold `pending` rows for orders #346+ at the final freeze. **Migrate their statuses verbatim** and let exactly one system (Hostinger, after cutover) run the cron, so no event is sent twice or dropped; disable `/api/cron/meta-events` on the Supabase-side app during the freeze.

### 3.6 Findings that change how writes must be done
1. **The server default `sql_mode` is non-strict** (`IGNORE_SPACE,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION`) and `foreign_key_checks` can be disabled per session. Every write tool must set `SET SESSION sql_mode='STRICT_ALL_TABLES,…'`, `foreign_key_checks=1`, `time_zone='+00:00'` and **abort** on any warning (the earlier script did none of this).
2. `wait_timeout` is **20 s**: idle pool connections are killed; the app pool must tolerate `ECONNRESET`/`PROTOCOL_CONNECTION_LOST` (verify before go-live, risk R5).
3. Shared host: `Max_used_connections` was 408, so `max_user_connections` (75) is the real limit; keep `processes × DB_POOL_SIZE ≤ 60`.

### 3.7 Images and uploads
All 4,971 distinct product media URLs (and the 25 of the 20 new products, all HTTP 200) are `https://forher-272.com/uploads/...`: images live on the Hostinger filesystem under `/home/u893466605/for-her-uploads`, are served by `app/uploads/[...path]/route.ts`, and are **not stored in either database**. The domain does not change, so no URL rewrite is needed and no image moves. The MariaDB build must be deployed with `UPLOAD_DIR=/home/u893466605/for-her-uploads` (exact path to be confirmed in hPanel), **never** the staging folder used in testing. Orphan files are not deleted. A full reference-vs-disk audit of the new URLs against the live folder remains owner-run (`scripts/deployment/image-audit.mjs`).

### 3.8 Application readiness
- Code is **uncommitted** on branch `migration/mariadb-final-validation`; production deploys by push to the connected GitHub branch (`main`). Rollback commit: `bcd40e5`.
- Tests recorded on this branch: 133 unit/integration (both trigger modes), tsc clean, build clean, 9/9 Playwright (local isolated DB); the Phase-5 browser E2E on the real Hostinger DB passed 39 test cases (accounts, storefront, admin, orders incl. coupons and stock, responsive layout, upload path traversal) and its data was cleaned up afterwards; **not run**: invalid-checkout UI test U05 and the security/concurrency suite (upload API, session expiry, parallel orders).
- **Open application defect F9:** `fetchProductById` swallows every DB error (`catch { return null }`) and then renders a 404, cached 10 minutes. Under the 20-second `wait_timeout` or pool pressure an existing product would show "not found". Fix before go-live (return a 5xx / do not cache failures).

---

## 4. Final synchronization procedure (repeatable, nothing here has been run)

### 4.0 Principles
1. **One writer at a time.** Before anything else, stop the two `next dev` servers on :3000, the scratch app on :3210, and any other agent/script holding the Hostinger URL. After this, only the migration tool writes.
2. **Supabase is read-only to us at all times** (export uses `BEGIN READ ONLY`).
3. **Source wins**, except where a decision in §6 says otherwise. Conflicts are *reported and stop the run*, never silently overwritten.
4. Everything is driven by the primary-key comparison (`scripts/migration/compare-supabase-hostinger.mjs`, added in this task, read-only) so the plan is recomputed from the frozen snapshot, never from today's numbers.
5. Strict session on every connection: `STRICT_ALL_TABLES`, `foreign_key_checks=1`, `time_zone='+00:00'`, `READ-COMMITTED`; any warning aborts.

### 4.1 Two strategies (decision D1)
- **Strategy S: in-place delta sync (as requested; the 148 rows are accounted for).** Delta computed from the frozen export; applied in one transaction. Expected size today: 33 inserts + 69 repairs + 4 source updates + 1–2 deletes, plus whatever Supabase gains until the freeze.
- **Strategy R: reload** (reference only; alternative if S's rehearsal shows doubts): back up, empty all 21 tables in reverse FK order under approval, run the tested `import-production.mjs --execute` from the frozen export. Deterministic equality by construction, but it deletes every row and the tool deliberately refuses non-empty targets.
**Recommendation: S, rehearsed first on a scratch database; fall back to R only if S fails rehearsal.** Both end with the same verification (§4.4).

### 4.2 Sequence

**Before the window (no approval needed, read-only):** re-run §1 observation (processlist, writers); re-run the export + comparison weekly to watch the delta; the owner confirms hPanel items in §5.

**T-24h to T-1h [approval to rehearse]**
1. Create a scratch DB on Hostinger (hPanel) or use local Docker `forher_dev`-style MariaDB 11.8.9; restore the latest Hostinger dump there (`mysql < dump`); run S end-to-end including verification and a deliberate failure injection (abort mid-transaction → confirm 0 changes). Record timings (planning value: < 2 min for ~100 rows).

**T-0 freeze window (target 15–25 min) [explicit approval for each gate]**
2. **Freeze the live site's writes** (maintenance page / read-only mode per `19-production-cutover-runbook.md` §2; also stop the Supabase app's Meta cron). Verify freeze by two successive row-count reads of all 21 Supabase tables that must be identical.
3. **Backups (both verified):** (a) Supabase: `pg_dump -Fc` as in runbook §3 + JSONL export (§4) with SHA-256; (b) Hostinger: `mariadb-dump --single-transaction` of `u893466605_for_her` (password via environment) + `.sha256`, and check the dump can be restored into a scratch DB (restore test). The Hostinger dump is the rollback artifact for the sync.
4. **Export** the frozen Supabase snapshot to a new empty folder with `export-supabase.sh` (manifest = valid; the script already rejects the export if any table count changed during it).
5. **Compare:** `node scripts/migration/compare-supabase-hostinger.mjs <export> <report>`. **Gate:** the report may contain only differences of the kinds in §2.1 (missing, repair, listed source changes, listed extras). Any *unlisted* kind (e.g. Hostinger-only business row, changed order/stock on Hostinger) → STOP and ask.
6. **Apply in one transaction** (SERIALIZABLE not needed; the DB is frozen and single-writer):
   1. deletes, children first: Hostinger-only `cart_items`; Hostinger-only session(s) (D4);
   2. inserts, parents first, taking values straight from the JSONL with `NULL` as NULL: `profiles` → `products` → (colours/sizes/supplier rows if missing) → `orders` → `order_items` → `meta_event_outbox` → `admin_audit_log`;
   3. updates by primary key with an **optimistic guard**: `UPDATE … SET <cols from source> WHERE id=? AND <the target values the comparison saw>` and assert `affectedRows = 1`; this repairs the 69 defective rows and applies the 4 true source changes; no update without the guard;
   4. **never** touch rows the comparison did not list; never run `TRUNCATE`/`DROP`.
7. **Verify inside the transaction before COMMIT; otherwise ROLLBACK:** re-run the comparison logic in memory: 0 missing / 0 extra / 0 changed for every table except the allowed exclusions (sessions); `0` orphans across all 26 FKs; row counts equal source; exact decimal sums equal source (`orders.total_amount/subtotal/discount/shipping_fee`, `order_items.total_price/unit_cost`, `products.selling_price/purchase_price`, `supplier_products.purchase_price`); `Σ stock_quantity` equal; `0` negative stock; `orders.subtotal = Σ items` for all orders; coupon counters equal source; `0` rows with text `'null'` or zero-dates in any text/datetime column; Arabic/emoji text round-trip sample (the existing tool already does 1,872); outbox status counts equal source.
8. **COMMIT**, then re-run the comparison against Hostinger once more (post-commit, read-only) and archive the report as evidence.
9. **Set sequences:** `ALTER TABLE orders AUTO_INCREMENT = <max(order_number)+1>` (≥ 349 is already satisfied; keep the higher value), same for `purchases`.
10. **Deploy the MariaDB build** (§5), environment variables set, **still closed to customers**; smoke tests (§5.6); then reopen customer traffic; enable the cron on Hostinger only.
11. **Keep Supabase untouched for ≥ 14 days** (read-only fallback, not deleted).

### 4.3 Recovery strategy
- **During the sync:** the transaction rolls back automatically on any assertion; the database is left exactly as the Hostinger pre-sync dump.
- **After COMMIT but before reopening:** restore the pre-sync dump into the same DB (or re-run S from the same export, which is idempotent: a second run's delta is 0).
- **After reopening:** Supabase is stale; rolling back means orders/customers created on Hostinger since reopening would be lost unless reverse-reconciled (`docs/migration/19-rollback-validation.md`). Therefore the decision to roll back should be made quickly, or Hostinger→Supabase changes exported from the same comparator (inverse direction) and applied by hand.
- **Code rollback:** redeploy commit `bcd40e5` (Supabase build); no DNS involved.

### 4.4 Idempotence and the 148 rows
The delta algorithm is key-based, so it **neither re-inserts nor duplicates** the 148 rows: those that are correct stay, the 69 defective ones are repaired by PK, and the orphaned ones become valid when their parents (9 profiles, 20 products, 4 orders) are inserted. Final check after the sync: the comparison reports `missing 0 / extra 0 / changed 0` on all tables except the excluded `sessions`.

---

## 5. Deployment preparation (checklists)

**5.1 Production environment variables** (set in hPanel → the Node app; classification and defaults in `docs/deployment/13` and `17`): `DATABASE_URL` (or `DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME`; confirm whether the app should use `localhost` or `srv991.hstgr.io` from inside Hostinger), `DB_POOL_SIZE` (processes × size ≤ 60; start 8 for one process), `NEXT_PUBLIC_SITE_URL=https://forher-272.com` (**must be exact**: it feeds the image allow-list and canonical URLs), `UPLOAD_DIR=/home/u893466605/for-her-uploads`, `NEXT_PUBLIC_META_PIXEL_ID`, `META_CAPI_ACCESS_TOKEN` (server only), `META_CRON_SECRET` (16+ chars; the cron endpoint rejects everything without it), `META_GRAPH_VERSION`, `NODE_ENV=production`. **Do not set** `NEXT_PUBLIC_APP_ENV=staging`, `UPLOADS_READ_ONLY`, `META_CAPI_TEST_EVENT_CODE`. Remove all `SUPABASE_*` variables from the MariaDB deployment (after the 14-day window).
**5.2 Hostinger database:** user keeps `ALL` on `u893466605_for_her`; Remote MySQL allowlist only for the operator IP **during the window** (dynamic IP, re-check immediately before use); the app itself must reach the DB from the Hostinger host; take the dump (§4.2-3) before any write.
**5.3 Uploads:** folder exists, is outside `public_html`/`hbuilds` (deploy overwrites those), is writable by the Node user (folders 755, files 644), contains `products`, `categories`, `orders`; zip backup taken first; admin test upload/delete only on a **test product created for the purpose**.
**5.4 Node and build:** Node.js **22.x** selected in hPanel (tests ran on 24.14: smoke-test on 22), `npm ci && npm run build` ok, start command `next start`, `PORT` provided by the panel (unverified), one process (confirm), `.env.local` not deployed.
**5.5 Domain/deployment:** DNS **unchanged**; deploy by merging the MariaDB branch to `main` (push to the connected branch = redeploy; **commit and push need explicit approval and never happen before the sync is verified**); keep the previous deployment's commit hash `bcd40e5` handy for instant redeploy.
**5.6 Smoke tests while still closed to customers:** `/api/shipping-rates` (needs DB), home/products/categories/product pages with images, admin login (existing admin, bcrypt hash), customer login (re-login after session skip), place one order on a **test product with a test account created for the purpose**, then cancel/clean it through approved means; coupons; `/uploads/...` of 5 existing images; Meta pixel loads, no CAPI send except the one expected test; cron endpoint rejects without the secret.
**5.7 Rollback plan:** see §4.3; abort rules: any gate in §4.2 failing, freeze not holding (counts changed), backup not restorable, comparison showing an unlisted difference kind, any orphan or non-zero warning in verification, smoke test failure.

---

## 6. Decisions and approvals required

| # | Decision / approval | Recommendation |
|---|---|---|
| D1 | Sync strategy: S (in-place delta) or R (reload) | **S**, rehearsed on a scratch DB first |
| D2 | Sessions: skip all 883 (users log in again once) or import the 877 unexpired | **Skip** (as in the existing runbook); delete the single Hostinger-only session |
| D3 | Business conflicts C1 (product `ea2abdd8-…` 650→1,000, no audit trail), C2 (product `8c4318fd-…` deactivated), C3 (coupon RORO 93→95) | Confirm the owner intends C1 (ask who changed it) and C2; accept C3 |
| D4 | Allow deleting the Hostinger-only cart item and session | Yes |
| D5 | Approve repairing the 69 defective rows (the 148-row inserts) and inserting the 33 missing rows | Yes, inside the controlled transaction only |
| D6 | Freeze method and window length (15–25 min), and stopping the Supabase-side cron | Owner to choose; avoid peak hours (orders arrive continuously) |
| D7 | Deploy route: merge to `main` at cutover vs deploy the migration branch | Merge to `main` only after the sync is verified; a separate approval |
| D8 | `DB_POOL_SIZE` and process count (needs a hPanel check) | 8 for one process |
| D9 | **Single-writer rule:** stop the `:3000`/`:3210` dev servers and any other agent (Codex) that can write to Hostinger; stop using the shared `.env.local` for dev | Required before any rehearsal or sync |
| D10 | Approve fixing F9 (`fetchProductById` error handling) and adding pool resilience for the 20 s `wait_timeout` before go-live | Yes |
| A1 | Approvals that **do not exist yet** and are needed one by one: rehearsal on a scratch DB, freeze, Hostinger dump, apply (COMMIT), env var changes, commit/push/merge, deployment, reopening, Supabase decommission (≥ 14 days later) | – |

## 7. Risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | Supabase keeps changing until the freeze | Stale plan | The plan is recomputed from the frozen export; today's numbers are informational |
| R2 | Another writer touches Hostinger (dev servers, agents) | Unlisted differences, aborted run | D9, processlist check immediately before step 3 |
| R3 | Non-strict server `sql_mode` / disabled FK checks in a tool | Corrupt data again (the 148-row incident) | §3.6 strict session, abort on warnings, orphan check as a commit gate |
| R4 | Operator IP changes during the window | Lock-out mid-run | Run the sync from a stable connection; the transaction rolls back if the connection drops; re-allowlist before starting |
| R5 | `wait_timeout=20 s` and 75-connection cap | Intermittent 500s/404s (F9) | Fix F9, pool keep-alive/retry, size the pool (§5.1) |
| R6 | Meta events duplicated or lost | Ad data quality | Verbatim outbox statuses, cron enabled in exactly one system |
| R7 | Rollback after reopening loses new orders | Business impact | Short decision window; inverse comparison export |
| R8 | Wrong `UPLOAD_DIR` or `NEXT_PUBLIC_SITE_URL` | Broken images / admin deletes unreferenced files | §5.1/5.3, never reuse the staging folder |
| R9 | Uncommitted code | Nothing deployable until committed | Commit to the migration branch under approval, review diff first |

| R11 | Fresh export cannot complete on the current network (rehearsal: ~12 KB/s, the `products` stream dropped after ~140 s three times) | No frozen export possible | Run the export from a stable/faster connection or a cloud runner; test it before the window |
| R12 | `ON UPDATE CURRENT_TIMESTAMP` columns change on any UPDATE (found by the rehearsal: 19 rows) | Silent data change | Every sync/repair UPDATE sets `updated_at` explicitly; never skip post-write verification |

> **Update after the rehearsal (see `docs/migration/rehearsal-report-20261122.md`):** the delta-sync tool and comparator now exist (`scripts/migration/delta-sync.mjs`, rehearsal build that refuses production) and passed on an isolated scratch DB: 104 writes, 20/20 verification checks, 0 orphans, idempotent (second run 0 writes), failure injection rolled back. Repairs are 68 (not 69); a 4th held item exists: the timestamp-only supplier product `50428d61-…`. Open business decisions: product `ea2abdd8-…` price 1000 vs 650, product `8c4318fd-…` active vs inactive, coupon RORO 95 vs 93, plus that timestamp.

## 8. Verdict

**Not ready for the final migration yet, but the remaining gap is small, fully understood and safe to close.**
- Data gap versus Supabase: 9 profiles, 20 products, 4 orders, 2 audit rows to insert; 69 defective rows to repair; 4 real source changes; 2 stale rows to delete. 12 of 21 tables already equal the source.
- Blocked by: owner decisions D1–D10, the single-writer rule, a scratch-DB rehearsal (never done on Hostinger), the F9/pool fixes, hPanel checks (Node 22, process count, upload path/permissions, env vars, maintenance mode), the unrun security/concurrency and U05 suites, and committing the work.
- No migration, freeze, deployment, DNS change or commit may happen until you approve each gate listed in A1.

---

## 9. Updated exact procedure (supersedes §4.2 where they differ; nothing here has been run on production)

All paths are relative to the repository root; `E` is the new empty export folder; `P` is the production URL given only through the environment, never printed.

### 9.0 Why the export changed (root cause, measured)
The original `export-supabase.sh` streams a whole table in one statement. The Supabase role has **`statement_timeout = 2 min`**, and this link delivers ~12–25 KB/s, so a table stream that takes > 2 min is cancelled (this, not the data, caused the three failed exports). The replacement `scripts/migration/export-supabase-snapshot.mjs` reads in small chunks (each < 2 min, each retried and split on failure) and has two consistency modes:
- `--consistency=snapshot` (default): one exported REPEATABLE READ snapshot held open by a keepalive session. It is the strongest guarantee but needs a connection that survives the whole export; on this link the holder was torn down after 1–4 minutes in three tries, so it is **not dependable here**.
- `--consistency=verified` **(use under the write freeze)**: no long-lived connection; a server-side fingerprint (row count + MD5 over every row) of all tables is taken before and after the chunked fetch and the export **fails and publishes nothing if anything except the excluded `sessions` changed**. Under the freeze this proves the 21 files are one static state. Rehearsal: attempt 1 correctly refused (a customer registered mid-export), attempt 2 succeeded in ~7 min (13.6 MB, 85 chunks, 1 retry), 33,939 rows.

### 9.1 Sequence (each gate needs your explicit approval)
1. **Pre-flight (read-only):** stop every other writer (`:3000`/`:3210` dev servers, other agents; remove `DATABASE_URL` from the shared `.env.local`); check `SHOW PROCESSLIST` on Hostinger shows only the operator; re-allowlist the operator IP; run `docker start` for the tooling and `node --check` the scripts; restore the two rehearsal results once more on a scratch DB with a brand-new export.
2. **Freeze Supabase writes** (maintenance mode on the live site; stop the Supabase-side Meta cron). Prove it: two fingerprints of all tables 60 s apart are equal.
3. **Backups, both verified:** (a) Supabase `pg_dump -Fc` + the export below (SHA-256 manifest); (b) Hostinger `mariadb-dump --single-transaction` of `u893466605_for_her` (password via environment) + SHA-256, then **restore-test it into a scratch DB** and run `seedcheck`-style count + `CHECKSUM TABLE` equality. These are the recovery artifacts.
4. **Export (frozen):** `node scripts/migration/export-supabase-snapshot.mjs E --consistency=verified --concurrency=3` (loop up to 4 times if it reports "data changed"; under a true freeze it passes the first time). Then `node scripts/migration/validate-export.mjs --verify E`.
5. **Plan (read-only on Hostinger):** `TARGET_URL=P node scripts/migration/delta-sync.mjs --export-dir=E --expect-db=u893466605_for_her --allow-delete --conflict-policy=source-wins --report=plan.json` (**requires the reviewed production-enabled build, see §10 item 1**). Gate: the resolved conflicts are exactly the four approved rows (PK list above) and nothing else, inserts/repairs/deletes are of the kinds listed in §2.1, `--max-conflicts=10`/`--max-deletes=25` are not hit. Any unlisted kind of difference = STOP and ask.
6. **Apply** the same command with `--apply --commit`. One transaction; strict session; every UPDATE guarded by the compared target value, sets `updated_at` explicitly, `affectedRows = 1`; deletes children-first; inserts parents-first; the 20 in-transaction verifications (row-level equality except sessions, 0 triggers, **0 orphans across 26 FKs**, counts, exact money sums, stock 1,963+, no negative stock, order arithmetic, **no text `'null'`/zero-dates in any column**, outbox statuses, AUTO_INCREMENT above the max order number) must all pass or the transaction rolls back and Hostinger is unchanged.
7. **Post-commit proof (read-only):** `node scripts/migration/compare-supabase-hostinger.mjs E post.json` must show 0 missing / 0 extra / 0 changed in all 20 synced tables; a second `delta-sync --apply --commit` must report **0 write statements**. Archive plan/apply/post reports.
8. Deploy the MariaDB build, smoke-test while closed to customers, reopen, monitor (§5); keep Supabase read-only/intact ≥ 14 days.

### 9.2 Rollback and recovery
| When | Action |
|---|---|
| Any gate fails before step 6 | Nothing was written; unfreeze Supabase. |
| Step 6 fails or any verification fails | Automatic ROLLBACK; Hostinger is exactly as after step 3. Investigate, re-run from step 4. |
| After COMMIT, before reopening | Re-run step 6 from the same export (idempotent) or restore the step-3 Hostinger dump into the same database; unfreeze Supabase. |
| After reopening to customers | Supabase is stale from that moment; decide quickly. Orders/customers created on Hostinger since reopening need the inverse comparison (same comparator, direction swapped) before returning to Supabase. Code rollback = redeploy `bcd40e5`; DNS is never changed. |

## 10. Remaining items before the final migration can be approved
1. **A production-enabled `delta-sync` build.** The current tool deliberately refuses the production DB name. It needs a reviewed change adding the gates of `import-production.mjs` (`--confirm="SYNC INTO <db> AS <user>"`, `--writes-frozen`, `--hostinger-backup-confirmed`, `--supabase-backup=<path>`, export age ≤ 2 h, SSL if required) and a code review.
2. F9 fix (`fetchProductById` turns DB errors into a cached 404) and pool resilience for Hostinger's 20 s `wait_timeout`.
3. A brand-new export + full rehearsal on the day (the delta grows every hour: 17 profiles, 22 products, 4 orders, 21 audit rows, 8 carts, 18 cart items, 5 wishlists were missing at 12:06Z; 3 wishlists and 1 cart item were removed by customers).
4. Rehearsal on a Hostinger scratch database (hPanel) if one can be created; hPanel checks (Node 22, process count, upload path, env vars, maintenance mode); the unrun U05 / security-concurrency suites; commit of the work to the migration branch under approval.
