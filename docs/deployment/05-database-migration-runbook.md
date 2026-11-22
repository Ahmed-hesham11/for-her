# 05 — Database migration runbook (Supabase PostgreSQL → Hostinger MariaDB)

Legend as in 01. Nothing here has been run against Hostinger or Supabase production. Steps marked 🔒 are **[APPROVAL]**.

## 1. Inventory — [LOCAL, from the 2026-11-20 export and local import]
21 tables: profiles 746, categories 72, suppliers 87, coupons 4, shipping_rates 27, sessions 805, products 2,148, product_colors 3,456, product_sizes 98, supplier_products 2,410, carts 745, cart_items 880, wishlists 241, orders 286, order_items 446, purchases 0, purchase_items 0, admin_audit_log 18,562, meta_event_outbox 285, sku_backup_products 928, sku_backup_order_items 36. **These numbers are history; the cutover export will differ.**
Schema: `db/mariadb/001_schema.sql` — 21 tables, 26 FKs, CHECK constraints, indexes, collation `utf8mb4_unicode_nopad_ci` (kept so that categories `Accessories` and `Accessories ` stay distinct). Triggers are optional (`002_triggers.sql`, see 01 §5.1).

## 2. Data that must be preserved unchanged (nothing is normalised)
Exact `DECIMAL` money (sums compared in cents), Arabic/emoji text (1,805 names round-trip-checked on the last run), absolute image URLs, both `Accessories` categories, `suppliers.phone` VARCHAR(255), coupon `used_count` as exported (known mismatch kept), empty purchases tables, product stock values, `orders.order_number` sequence (next ≥ 324), `purchases` sequence (next ≥ 3), custom authentication data (bcrypt/legacy Argon2 hashes, hashed session tokens).
**Business rules are unchanged:** stock clamps at 0 (no rejection), Cash on Delivery only, idempotent checkout, 41 error codes (guarded by `tests/error-codes.test.ts`).

## 3. Decision needed from you — sessions 🔒
`sessions` (805 rows) can be imported (customers/admins stay logged in after cutover; tokens are SHA-256-hashed so the format is identical) or skipped (`--skip-sessions`: everyone logs in again; expired rows are useless anyway). Default in the tool: **import**. Say if you prefer to skip.

## 4. The production import tool — `scripts/deployment/import-production.mjs`
`scripts/migration/import-mariadb.mjs` is **unchanged**: it still refuses non-loopback hosts and keeps `--reset`. The new tool is separate and stricter. **No test, script or npm command runs it.**
| Safeguard | Behaviour |
|---|---|
| Target identity | `PROD_IMPORT_URL` host/db/user must equal `--expect-host/--expect-db/--expect-user`; then `SELECT DATABASE(), CURRENT_USER()` must agree |
| Typed confirmation | execute/rehearse need `--confirm="IMPORT INTO <db> AS <user>"`, `--writes-frozen`, `--hostinger-backup-confirmed`, `--supabase-backup=<non-empty path>` |
| Modes | default **plan** (read-only); `--rehearse` (full insert + verification, then ROLLBACK); `--execute` (COMMIT only if all verification passed) |
| Preconditions (abort before writing) | exactly the 21 tables and 26 FKs exist; **every table empty** (no overwrite/reset option exists); **no triggers** present; export has all 21 files, parseable, newer than 24 h (`--max-export-age-hours`) |
| All-or-nothing | one transaction, FK checks off during load; any insert error or failed verification → `ROLLBACK`, target unchanged |
| Verification (before commit) | per-table row counts vs. export; exact money sums (9 columns, in cents); orphan check for **every** foreign key (26); Arabic/emoji name round-trip; Accessories pair present |
| After commit | `AUTO_INCREMENT` of `orders` (≥ 324) and `purchases` (≥ 3) |
| Logging | `forher-import-<timestamp>.log` (git-ignored): counts, sums, error codes only — no credentials, no row values |

**Local evidence [LOCAL]** (throw-away databases on Docker, since dropped): plan OK; wrong db / wrong host / missing confirmation / missing backup flag / stale export / pre-existing trigger / non-empty target → each aborted with a clear message and exit code 2; rehearsal OK and the database was empty afterwards (0 rows); execute committed with all 21 counts identical to the earlier verified copy, order total 347,798.90 identical, `orders` AUTO_INCREMENT 324; a deliberately broken export (an order removed while its items remained) was caught by the orphan check, rolled back, target stayed at 0 orders; a second execute was refused (non-empty). The password never appeared in the log.

## 5. Procedure
Use staging first (04 §4), then repeat for production at cutover (06).
1. 🔒 Backups (06 §1) confirmed.
2. 🔒 Fresh consistent export from Supabase (read-only; `scripts/migration/export-supabase.sh`), written **outside git**. Record `SELECT count(*), max(created_at)` for `orders`, `profiles`, `carts`, `wishlists`, `admin_audit_log` on Supabase **before and after** the export; they must be identical (proof that no write slipped in).
3. Empty target with the schema loaded (04 §4.3). The tool verifies this itself.
4. Plan → rehearse → 🔒 execute (flags in 04 §4.5–7). Execute only with a green rehearsal on the **same** export.
5. Independent cross-check (not by the tool): compare the tool's source counts/sums with `docs/migration/08-data-audit.md` for the unchanged tables (e.g. products 2,148, product_colors 3,456, categories 72) and explain any difference in orders/profiles/sessions by real activity since the earlier export.
6. Optional: load `002_triggers.sql` if allowed (error 1419 → skip). Both states are supported.
7. `pool-check.ts` and `smoke-read-paths.ts` against the loaded DB.

## 6. Reset (if a load must be repeated)
phpMyAdmin → drop all tables of `u893466605_for_her` → re-import `001_schema.sql` → run the tool again. Deliberately manual.

## 7. Known limits
- JSON columns are MariaDB `LONGTEXT` with a JSON check; the app parses tolerantly [LOCAL-tested].
- The tool cannot detect Supabase rows changed *during* the export; the before/after counts in step 2 and the freeze in 06 cover that.
- Remote MySQL latency: ~25k rows in batches of 500 — expect minutes, not hours **[UNVERIFIED on Hostinger]**.
