# 13 — Application port to MariaDB: what changed, test evidence, deployment preparation

Date: 2026-11-20. Everything here is **local** (Docker `mariadb:11.8.9`, loopback only). **PRODUCTION DEPLOYMENT WAS NOT PERFORMED.** No write was made to Supabase, Hostinger or any production system.
Legend: **[DOCKER]** verified on local MariaDB 11.8.9 · **[HOSTINGER]** owner-verified · **[UNVERIFIED]**.

## 1. Architecture after the port
| Layer | Files | Notes |
|---|---|---|
| Connection / transactions | `lib/db/*` (existing) + `lib/db/rows.ts` (new) | pool now sets UTC, strict `sql_mode`, **READ COMMITTED** per connection. `rows.ts` normalises rows (booleans, JSON arrays, numbers, ISO UTC timestamps), exact cents math (`toCents/fromCents`, BigInt) |
| Business services (ported RPCs) | `lib/services/orders.ts` | `createSecureOrder`, `calculateOrderQuote`, `resolveItemOptions` |
| Admin data layer ("repositories") | `lib/admin/*.ts` (same exported names; the `supabase` first argument was removed) | purchases, manual orders, product options, roles, reports, coupons, categories, suppliers, shipping, audit |
| Storefront reads | `lib/storefront-data-server.ts` | explicit `is_active = 1` filters replace the old RLS public-read policies |
| Auth | `lib/auth/session.ts`, `lib/auth/cookie.ts`, `lib/admin/auth.ts`, `middleware.ts` | see §4 |
| Meta outbox | `lib/meta-outbox-store.ts` | `claim` = port of `claim_meta_events` |
| Schema | `db/mariadb/001_schema.sql` | 21 tables, 26 FK, 35 CHECK, 4 triggers |
| Removed | `lib/supabase/admin.ts`, `lib/supabase-paging.ts`, `@supabase/supabase-js` | `tests/no-supabase.test.ts` guards this |

## 2. RPC → TypeScript (17 active RPCs, all ported)
create_secure_order, calculate_order_quote, resolve_item_options → `lib/services/orders.ts` · admin_create_manual_order → `lib/admin/orders.ts` · admin_create_purchase → `purchases.ts` · admin_save_product_options → `products.ts` · claim_meta_events → `meta-outbox-store.ts` · admin_stock_summary, admin_revenue_summary, admin_revenue_profit_by_range, admin_order_status_counts, admin_low_stock_products, admin_top_selling_products → `data.ts` · admin_list_customers, admin_customer_detail → `customers.ts` · admin_list_users, admin_set_user_role → `users.ts`.
**Not ported (no caller anywhere):** `admin_update_purchase_status`, `admin_revenue_by_day`, `is_admin` (stub `select true`), `handle_new_user` (+ `auth.users` trigger). Kept in docs 04 as legacy; nothing deleted from the Supabase side.
**Triggers:** `products_clamp_stock_at_zero` (→ 2 MariaDB triggers), `supplier_products_touch_updated_at`, `orders_enqueue_meta_purchase` ported; `trg_prevent_role_self_change` not recreated (inert: only fired when `auth.uid()` was set).
**Error codes:** 41 live codes; 37 raised by the port, 4 documented as not reachable/not ported (ADMIN_ONLY – `is_admin()` was a stub; INVALID_STATUS & PURCHASE_NOT_FOUND – dead RPC; ROLE_CHANGE_FORBIDDEN – inert trigger). Enforced by `tests/error-codes.test.ts`. No invented codes.

## 3. Deliberate differences / bugs found (all documented, all covered by tests)
1. **"Stock 5, 12 buyers → exactly 5 succeed" is NOT the live rule.** Live `create_secure_order` never rejects for stock (ordering when out of stock is allowed by design; stock floors at 0). Ported faithfully; test pins 12/12 succeed, stock 0, no lost updates. If you want hard stock enforcement that is a new business rule.
2. **MariaDB 11.8 snapshot isolation** aborted concurrent updates (error 1020) → pool uses READ COMMITTED (Postgres' level).
3. **`SKIP LOCKED` starvation:** one query with OR+ORDER BY+LIMIT locks every match in InnoDB → `claim` split into two index-ordered queries.
4. **FK lock-upgrade deadlock** in purchases → products locked first, in id order. Orders/manual orders/product options lock products first too.
5. **Idempotency** now also protected by `UNIQUE(user_id, request_id)`; per-user mutex = `SELECT … FROM profiles … FOR UPDATE` (replaces advisory lock).
6. **`admin_create_manual_order` custom items were broken in live Postgres** (INSERT with 9 values for 8 columns, left over from the SKU removal). The port implements the intended insert.
7. Quote with an unknown governorate returned total 0 in Postgres (NULL shipping); now quotes 0 shipping (order creation still rejects it).
8. `orders.updated_at` / `products.updated_at` are now set on admin updates (previously never changed).
9. Admin product list "low stock" filter no longer capped at 1000 rows; no PostgREST 1000-row paging needed.
10. **Security hardening:** the old middleware forwarded a trusted `x-admin-session-user` header (forgeable on routes outside its matcher, e.g. `/api/admin/upload`). Middleware is now only a cookie-presence gate (Edge runtime cannot use mysql2); `requireAdmin()` verifies session + role in the DB on every admin page/action/route. Tested with forged headers.
11. Preserved production data quirks (not altered): `Accessories`/`Accessories ` categories (hence `utf8mb4_unicode_nopad_ci`), coupon counter mismatch, 2/2,148 products with stock, `suppliers.phone` up to 78 chars (column 255), empty purchases.

## 4. Authentication & authorization (preserved)
Custom auth unchanged in behaviour: `profiles` + `sessions`, SHA-256-hashed tokens, 30-day sessions with 1-day sliding refresh, roles customer/admin/super_admin, bcrypt + legacy Argon2 (auto-upgrade), phone login/registration. RLS is gone: every customer query carries an explicit `user_id`/cart scope (static guard in `tests/no-supabase.test.ts`, runtime IDOR tests in `tests/api-http.test.ts`).

## 5. Test evidence **[DOCKER]** (all re-run at the end of this session)
| Suite | File(s) | Result |
|---|---|---|
| DB layer unit + real-MariaDB integration | `db-layer`, `db-integration` | pass (35 + 13) |
| Order services on real MariaDB (quotes, create, error codes, rollback, idempotency, 12/20-way concurrency, coupon limit race, constraints, triggers, NO PAD collation) | `services-orders` | 22/22 |
| Admin services (purchases + 12 concurrent, manual/custom orders, product options, roles, dashboard maths, coupons, categories, cache) | `services-admin` | 19/19 |
| Meta outbox on real MariaDB (SKIP LOCKED with 8 workers, leases, stale workers, trigger) | `meta-outbox-mariadb` | 11/11 |
| Meta delivery logic (in-memory store) + legacy Postgres migration tests | `meta-requirements`, `meta-outbox`, `meta-outbox-sql` | 48/48 + others |
| HTTP API / auth / IDOR / injection / XSS / upload on a real `next start` | `api-http` | 28/28 |
| Static guards: no Supabase, error codes | `no-supabase`, `error-codes` | 5/5, 3/3 |
| Performance + EXPLAIN on migrated production-size data | `performance` | 5/5 |
| Browser E2E (Playwright/Chromium, production build): customer journey + admin | `e2e/*.spec.ts` | 9/9 |
| TypeScript / ESLint / `next build` | — | clean / clean / succeeds |
Totals for `npm test`: see the final line of the run summary in the session report (214 → more after the later additions; 0 failed, 0 skipped at the last full run).

### Performance (production-size copy: 2,148 products, 3,456 colours, 286 orders, 18,562 audit rows; pool = 8)
Warm medians/p95: home 27/41 ms · products 25/51 · product page 15/27 · Arabic search 22/29 · categories 16/38 · shipping API 6/8 · admin dashboard 35/55 · admin orders 36/41 · admin products 25/36 · inventory 33/62. 60 concurrent mixed requests: 60 OK, 0 failed, 1.1 s total; open DB connections stayed ≤ pool size + 4. EXPLAIN: every hot query uses an index (no full scans). Raw catalog+colours SQL: 28 ms.
Caveat: local numbers (same machine as DB, no network latency); they say nothing about Hostinger.

### Security tests that ran
SQL-injection strings in login/search/coupon/filters (inert, tables intact) · stored XSS in names (escaped on account and admin pages) · forged admin header · anonymous/customer/admin/super-admin boundaries on pages and upload · cross-user cart/wishlist/order access · privilege escalation via `/api/account` · session revocation, expiry, sliding refresh, hashed storage, HttpOnly/SameSite · duplicate-registration races · upload folder allow-list, MIME check, path traversal on `/uploads` · cron bearer secret · no SQL/stack/hash in error bodies.
**Gaps (not implemented, were not in the original either):** no rate limiting / lockout on login or register; no CSRF tokens beyond `SameSite=Lax` + JSON content-type + Next's Server-Action origin check; upload validates the declared MIME/extension but does not sniff file contents. Recommended before launch: login throttling.

## 6. Not verified / limitations
- **Hostinger (all [UNVERIFIED]):** DB host/port, InnoDB, real `sql_mode`, `innodb_lock_wait_timeout`, Node 22 + Next 15.5 on *Unlimited Web Hosting*, process model (pool × processes ≤ 75), persistent `UPLOAD_DIR` and permissions, restart behaviour, cron. Verified by owner only: MariaDB 11.8.9, utf8mb4/unicode_ci, max_user_connections 75.
- **Isolation level:** pool forces READ COMMITTED + strict mode per connection; if Hostinger forbids `SET SESSION transaction_isolation` the pool hook fails — test first.
- Uploaded files on the Hostinger disk were never inspected (13,235 URLs reference `https://forher-272.com/uploads/...`).
- `scripts/migration/import-mariadb.mjs` only targets loopback; the production import procedure must be a separate, approved step.
- Meta CAPI network calls were only tested against fakes (no real Meta traffic).
- Table `sku_backup_*` migrated but unused by code.

## 7. Required environment (production, when approved)
`DATABASE_URL=mysql://USER:PASS@HOST:PORT/DB` (or `DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME`), `DB_POOL_SIZE` (default 4), `NEXT_PUBLIC_SITE_URL=https://forher-272.com`, `UPLOAD_DIR` (persistent, outside the deploy dir), `META_*` as before. **No Supabase variables are read any more.** `.env.example` updated.

## 8. Deployment preparation (do NOT execute without explicit approval)
1. Verify the Hostinger items above in hPanel/phpMyAdmin (`SELECT @@sql_mode, @@version, @@max_connections; SHOW ENGINES;`).
2. Staging DB first: apply `db/mariadb/001_schema.sql`, run `scripts/migration/export-supabase.sh` (read-only) and `import-mariadb.mjs` pointed at it (the script currently refuses non-loopback targets — relax deliberately for a staging host).
3. Take a fresh Supabase backup + freeze writes (maintenance window), re-export, re-import, compare counts/sums with `docs/migration/08-data-audit.md`.
4. Deploy build with new env; smoke-test with `scripts/migration/smoke-read-paths.ts` and the HTTP suite against staging.
5. Set `orders` AUTO_INCREMENT ≥ 324 (script does), keep Supabase project untouched for rollback.
**Rollback:** the Supabase project and its data stay intact and unmodified; rollback = redeploy the previous build (git: the last pre-migration commit `bcd40e5`) with its original Supabase env vars. Orders placed on MariaDB after cut-over would need to be re-entered or back-ported manually (no reverse sync exists) — hence the freeze-window approach.

## 9. How to re-run everything
`scripts/run-all-checks.sh` (tsc, eslint, build, `npm test` incl. perf) and `E2E_MYSQL_URL=…forher_e2e_test npx playwright test`. Requires the `forher-mariadb-test` container and databases `forher_app_test`, `forher_dev`, `forher_e2e_test`.
