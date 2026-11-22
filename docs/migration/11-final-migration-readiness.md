# 11 — Audit conclusion & migration readiness

Date: 2026-11-20. Legend: **[LIVE]** Supabase (read-only) · **[BACKUP]** restore check on local Postgres 17 · **[DOCKER]** local MariaDB 11.8.9 · **[HOSTINGER]** owner-verified · **[INFER]** · **[UNVERIFIED]**.
**No production system was modified.** All Supabase access ran inside `BEGIN READ ONLY … ROLLBACK`. No secret or customer row was printed.

## Final counts [LIVE]
| Item | Count |
|---|---|
| Tables | **21** |
| Views / materialized views | **0 / 0** |
| Functions | **25** (22 SECURITY DEFINER, 3 INVOKER) |
| User triggers | **4** (orders_enqueue_meta_purchase, products_clamp_stock_at_zero, trg_prevent_role_self_change, supplier_products_touch_updated_at) — the earlier list of 3 missed `trg_prevent_role_self_change` |
| RLS policies | **23** (10 use `is_admin()`, 9 use `auth.uid()`, 4 public-read) |
| Tables with RLS but no policy | **6** (your 5 + `supplier_products`) |
| Foreign keys / CHECK / UNIQUE / PK | 26 / 30 / see 06 / 19 (the two `sku_backup_*` tables have no PK) |
| Indexes | 52 |
| Sequences | 2 (identity) |
| Enums / domains / custom types | 0 |
| Business error codes | **41** distinct (not ~45) |
| App: `.rpc()` call sites / distinct RPCs | 18 / 17 (+4 RPC/functions never called) |
| App: files mentioning supabase | 54 (grep superset; earlier "42" not reconcilable) |

## Backup verification [LIVE → BACKUP]
- File: `C:\forher-backup\forher_full_20261120-032419.dump` (2,530,127 bytes, custom format, `public` schema, schema+data, `--no-owner --no-privileges`). Existing `schema_public.sql` untouched.
- SHA256: `caf0208be09395f3ea35a3c8b5900509a2b046c31b981f94d5a0331cb89ef397` (stored in `forher_full_20261120-032419.dump.sha256`).
- `pg_restore --list`: exit 0, 21 `TABLE DATA` entries, 206 TOC entries.
- Restore into throw-away `postgres:17` container (with stub `auth.uid()` + roles): exit 0, no errors; all 21 row counts identical to live; `sum(orders.total_amount)` 347,798.90 identical; 23 policies / 25 functions / 4 triggers present. Container removed.
- Not included: `auth` and `storage` schemas (app doesn't use them; `auth.users`=5 rows, `storage.objects`=3 orphans). Per-table md5 not compared.

## Key findings
1. **RLS is not the live guard.** The app uses only the service-role key (BYPASSRLS). All 23 policies are inert for the app → authorization must be preserved in code, with explicit `user_id` filters on every customer query (07).
2. **Repo/live drift:** migration `20260927020000_drop_auth_uid_policies.sql` was not applied live (9 `auth.uid()` policies still exist); live FKs were repointed to `profiles`. Source of truth = live.
3. **Idempotency has no DB constraint** (advisory lock + select) → needs `UNIQUE(user_id, request_id)` in MariaDB.
4. **Stock ≥ 0 only enforced by trigger** `products_clamp_stock_at_zero`.
5. Production data is internally consistent: all arithmetic checks 0 violations; one coupon `used_count` mismatch (pre-existing).
6. **Images:** 0 Supabase references; all 13,235 URLs are absolute `https://forher-272.com/uploads/...` (09).
7. Passwords: 746 bcrypt, 0 Argon2. Emails all NULL (phone login). 2 products with emoji → utf8mb4.
8. Purchases never used in production (0 rows) → purchase RPC ports have no real data to compare.
9. Dead/legacy: `admin_update_purchase_status`, `admin_revenue_by_day`, `is_admin`, `handle_new_user` (+ trigger `on_auth_user_created` on `auth.users`).

## Hostinger gaps [HOSTINGER: verified = version 11.8.9, db/user, utf8mb4/unicode_ci, max_user_connections 75]
Still **UNVERIFIED**: DB hostname/port and whether remote/local socket access works from the Node process · InnoDB · real `sql_mode` · `max_connections`, `innodb_lock_wait_timeout` · Sequence engine (for `seq_1_to_N`) · Node.js 22 / Next 15.5 support on *Unlimited Web Hosting* (may require Business/Cloud plan) · process model (single/Passenger/multiple) · persistent `UPLOAD_DIR`, permissions, restart behaviour · middleware Node runtime vs mysql2 · cron. None can be verified from this machine; they are blockers only for deployment, not for local development.

## Remaining risks
Stock/coupon/idempotency concurrency port (highest) · unique-index case-sensitivity change · timestamp precision/time-zone handling · IDOR regressions without RLS · PostgREST embedded-select re-implementation (≈40 query sites) · untested purchase flow · Hostinger runtime unknowns.

## Recommended MariaDB design (for approval — now authorized to proceed locally)
- `UUID` PKs, `DECIMAL(10,2/12,2)` money (`order_items.unit_cost` → `DECIMAL(12,2)`), `DATETIME(3)` UTC, arrays/jsonb → `JSON`, `AUTO_INCREMENT` for `order_number`/`purchase_number` (start after 323 / 2), generated columns for the cart_items option unique key, `UNIQUE(user_id, request_id)`, all 30 CHECKs, all 26 FKs with the same delete rules, utf8mb4/unicode_ci.
- RPCs → TypeScript repository functions inside `lib/db` transactions (`SELECT … FOR UPDATE`; `claim_meta_events` with `SKIP LOCKED`), throwing the same 41 error strings; 4 triggers: keep `clamp stock` and `updated_at` as MariaDB triggers, meta enqueue + role-change guard as MariaDB triggers or TS (decide in implementation).
- Keep `sku_backup_*` and legacy `sku` columns as-is (migrate verbatim).

## Go / No-go
**GO for local schema + data migration and incremental code port** (all inputs verified; backup verified). **NO-GO for production cut-over** until the Hostinger items above are verified and the full test matrix passes.

## Status of the rest of the project (honest)
Not started at time of writing: MariaDB schema SQL, data migration script, application code port, auth port, test suites (API/E2E/security/perf), production build check, rollback doc. See the final report for progress as phases complete.
