# 12 — MariaDB schema & data migration (local/test only)

Status 2026-11-20. **[DOCKER]** = verified on local `mariadb:11.8.9` (container `forher-mariadb-test`, database `forher_dev`). Nothing here touches Hostinger or Supabase writes.

## Artifacts
- `db/mariadb/001_schema.sql` — 21 tables, 26 FKs, 35 CHECKs (30 + 5 `JSON_VALID`), 3 UNIQUE-business keys + new `orders(user_id, request_id)` UNIQUE, 4 triggers. Applied cleanly **[DOCKER]**.
- `scripts/migration/export-supabase.sh` (+ `export-table.sql`) — read-only JSON-lines export from Supabase (`BEGIN READ ONLY`), run with `.env.migration`. Output (PII) goes to `C:\forher-backup\export_20261120\` — outside git.
- `scripts/migration/import-mariadb.mjs` — repeatable import; **refuses non-loopback targets**; logs counts/error codes only; verifies row counts, exact DECIMAL sums, Arabic/emoji round-trip, AUTO_INCREMENT.

## Result of the last run [DOCKER] — "IMPORT VERIFIED"
All 21 tables: imported = source, 0 failed rows. Exact sums (source = target): orders.total_amount 347,798.90 · subtotal 325,425.00 · discount 3,476.10 · shipping 25,850.00 · order_items.total_price 325,425.00 · unit_cost 188,860.00 · products.selling_price 1,379,875.06 · purchase_price 920,321.00 · supplier_products.purchase_price 14,329.00 · stock sum 1,963. 400 Arabic/emoji product names round-trip byte-exactly. `orders.AUTO_INCREMENT = 324` (Postgres sequence last_value 323).
Re-run: `MIGRATE_TARGET_URL=mysql://root:…@127.0.0.1:3307/forher_dev node scripts/migration/import-mariadb.mjs C:/forher-backup/export_20261120 --reset`

## Problems found by the dry-run (and fixes)
1. **PAD SPACE collation collision** — live data has categories `Accessories` and `Accessories ` (trailing space). `utf8mb4_unicode_ci` (Hostinger default) rejected one as duplicate (`ER_DUP_ENTRY`). Fix: schema uses `utf8mb4_unicode_nopad_ci` for every table (case/accent-insensitive but trailing-space-sensitive). **Owner decision recommended:** these two categories look like an accidental duplicate; merge later in the admin UI, not during migration.
2. **`suppliers.phone` up to 78 chars** (free text) — widened to `VARCHAR(255)` (first draft 64 → `ER_DATA_TOO_LONG`, 2 rows).
3. The meta-outbox trigger is dropped during import (rows are imported verbatim) and recreated afterwards.

## Deliberate differences from Postgres
| Postgres | MariaDB | Why |
|---|---|---|
| `trg_prevent_role_self_change` | **not recreated** | it only fires when `auth.uid() IS NOT NULL`, which is never true for the service-role/custom-auth app → no-op today. Role-change rules stay in `admin_set_user_role` logic (to port: `CANNOT_CHANGE_OWN_ROLE`, `SUPER_ADMIN_ONLY`, …). |
| clamp-stock trigger (`BEFORE INSERT OR UPDATE OF stock_quantity`) | two triggers (insert, update) | MariaDB has no column-scoped BEFORE UPDATE |
| partial indexes on meta_event_outbox | `(status, next_attempt_at)`, `(status, locked_until)` | no partial indexes |
| non-unique `(user_id, request_id)` index + advisory lock | **UNIQUE** `(user_id, request_id)` | hard idempotency |
| COALESCE expression unique index on cart_items | STORED generated `color_key`, `size_key` + UNIQUE | emulation |
| `text[]`, `jsonb` | `LONGTEXT` + `JSON_VALID` CHECK (MariaDB `JSON` is an alias) | driver returns strings; app must `JSON.parse` |
| `timestamptz` | `DATETIME(3)` UTC | session `time_zone='+00:00'` set by `lib/db/pool.ts` |
| sequences | `AUTO_INCREMENT` | |
| RLS / roles / grants | none (single DB user) | authorization in app code (see 07) |

## NOT done yet (honest status)
- Application code still uses Supabase everywhere; **no query/RPC has been ported** (54 files, 18 RPC call sites). Next: repository layer in `lib/db/repos/*`, ports of `create_secure_order`/`calculate_order_quote`/… as TS transactions with the 41 original error codes, auth (`lib/auth/session.ts`), cache invalidation review.
- Test suites beyond the existing 48 (API, E2E, security, performance), production build, rollback doc, `.env.example`.
- Hostinger runtime verification (see 11).
