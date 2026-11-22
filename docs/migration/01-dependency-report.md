# Phase 1 — Migration dependency report (FOR HER: Supabase Postgres → Hostinger MySQL)

Verified against the repository on 2026-11-19. Nothing was modified in app code, schema or data.

## 1. Corrections to the preliminary numbers
| Item | Prompt said | Verified |
|---|---|---|
| Source files importing Supabase | ~42 | **42** (+3 test files) |
| Tables used by code | 19 | **19** (`.from()`): products 28 call sites, orders 20, profiles 11, categories 11, cart_items 8, suppliers 7, order_items 6, coupons 6, sessions 5, product_colors 4, carts 4, wishlists 3, supplier_products 3, shipping_rates 3, purchases 3, purchase_items 2, product_sizes 2, meta_event_outbox 2, admin_audit_log 2 |
| `.rpc()` call sites | 18 | **18** (17 distinct functions used by code) |
| Triggers | 4 | **3 live**. `prevent_role_self_change` was DROPPED in `20260927020000_drop_auth_uid_policies.sql` (app-layer checks replace it). Live: `orders_enqueue_meta_purchase`, `products_clamp_stock_at_zero`, `supplier_products_touch_updated_at` |
| Business error ids | EMPTY_CART, OUT_OF_STOCK, INVALID_COUPON, DUPLICATE_REQUEST | `OUT_OF_STOCK` and `DUPLICATE_REQUEST` **do not exist**. Idempotency returns the existing order for the same `(user_id, request_id)`. Real ids listed in §5 |
| Auth | custom, preserve | Confirmed: `profiles`, `sessions` (SHA-256 token hash), bcrypt + legacy Argon2 (`hash-wasm`), roles customer/admin/super_admin, phone login |
| Images | on disk | README/`app/uploads/[...path]` + `api/admin/upload` confirm disk storage. Legacy rows may still hold `supabase.co` URLs → needs a data query (Phase 10) |

## 2. BLOCKING gap: base schema is not in the repo
The 54 migrations only `ALTER`/`CREATE OR REPLACE` on tables created earlier by hand. These have **no CREATE TABLE
anywhere in git**: `products, categories, orders, order_items, coupons, carts, cart_items, suppliers, purchases,
purchase_items, profiles`. Also unknown from code: `orders.order_number` generation, all FK/ON DELETE rules, indexes,
CHECKs, defaults, column types.
→ Must be extracted from the live DB (`pg_dump --schema-only`, or the `information_schema` queries below).
Phase 3 cannot start without it.

```sql
-- run in Supabase SQL editor (read-only) and export results
select table_name, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale
  from information_schema.columns where table_schema='public' order by table_name, ordinal_position;
select conrelid::regclass t, conname, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace;
select tablename, indexname, indexdef from pg_indexes where schemaname='public';
select event_object_table, trigger_name, action_timing, event_manipulation from information_schema.triggers where trigger_schema='public';
select proname, pg_get_functiondef(oid) from pg_proc where pronamespace='public'::regnamespace;
select relname, n_live_tup from pg_stat_user_tables order by 1;        -- row counts
select count(*) from products where image_url like '%supabase.co%' or images::text like '%supabase.co%';  -- legacy image URLs
```

## 3. Source inventory (what must change)
- **Client/DB access:** `lib/supabase/admin.ts` (service-role client, used by 42 files), `lib/storefront-data-server.ts` (anon client), types `SupabaseClient` in `lib/admin/*.ts` (11 files).
- **Auth/session:** `lib/auth/session.ts` (Edge-safe, imported by `middleware.ts`), `lib/auth/current-user.ts`, `lib/admin/auth.ts`, `app/api/auth/{login,logout,me,register}`, `app/api/account`.
- **API routes (13):** account, admin/upload, auth/login, auth/logout, auth/me, auth/register, cart, cron/meta-events, meta/event, orders/quote, orders, shipping-rates, wishlist.
- **Server actions:** `lib/admin/actions.ts` (single "use server" file, 488 lines; calls `clearMemoCache()` at line 46).
- **Admin data layer:** `lib/admin/{audit,categories,coupons,customers,data,orders,products,purchases,shipping,suppliers,users}.ts`.
- **Server pages with direct queries:** `app/account`, `app/orders`, `app/orders/[id]`, `app/admin/(dashboard)/**` (≈25 pages), `app/admin/orders/**/print`.
- **Outbox:** `lib/meta-outbox-store.ts` (SupabaseOutboxStore; interface `OutboxStore` in `lib/meta-outbox.ts` is DB-agnostic — only the store is rewritten).
- **Paging helper:** `lib/supabase-paging.ts` — `fetchAllRows`, 11 uses; becomes unnecessary (no 1000-row cap) — delete in Phase 6 after callers move.
- **Config:** `next.config.ts` (Supabase image hostname), `.env.example`, README, `package.json`.
- **Tests:** `tests/meta-outbox-sql.test.ts` (PGlite, runs real Postgres migration), `tests/helpers/fake-backend.ts` (mimics supabase-js), `tests/meta-requirements.test.ts` (references supabase). `tests/availability.test.ts`, `tests/meta-outbox.test.ts` are DB-independent.

## 4. RPC inventory (18 call sites)
| Function | Called from | Complexity / Postgres features | MySQL plan |
|---|---|---|---|
| `create_secure_order` | api/orders | **Critical.** advisory lock per user, idempotency by request_id, `FOR UPDATE` products + coupon, jsonb items, color/size resolution, coupon counters, inserts order+items, deletes cart, returns jsonb | TS transaction (`withTransaction`), same lock order, same error ids |
| `calculate_order_quote` | api/orders/quote | read-only pricing, shipping rate, coupon validation | TS function sharing pricing code with create order (single source of truth) |
| `resolve_item_options` | api/cart + inside orders | color/size validation → raises COLOR_REQUIRED etc. | TS helper |
| `admin_create_manual_order` | lib/admin/orders | **Critical.** 7 historical versions; custom items, price override, unit_cost | TS transaction |
| `admin_create_purchase` / status update | lib/admin/purchases | **Critical.** stock increments, purchase cost, auto-received | TS transaction |
| `admin_save_product_options` | lib/admin/products | colors/sizes replace-in-place, duplicate validation | TS transaction |
| `claim_meta_events` | lib/meta-outbox-store | `FOR UPDATE SKIP LOCKED`, lease token | `SELECT … FOR UPDATE SKIP LOCKED` in transaction then `UPDATE` lease (needs MySQL 8/MariaDB 10.6) |
| `admin_revenue_profit_by_range`, `admin_revenue_summary`, `admin_order_status_counts`, `admin_stock_summary`, `admin_low_stock_products`, `admin_top_selling_products` | lib/admin/data (+products) | read-only aggregates; `generate_series`, `date_trunc`, `distinct on`, windows, `::date` with Cairo-time semantics | SQL queries; day series built in JS or recursive CTE |
| `admin_list_customers`, `admin_customer_detail`, `admin_list_users`, `admin_set_user_role` | lib/admin/customers, users | search `ilike`, pagination with `total_count` window, role rules (CANNOT_CHANGE_OWN_ROLE, SUPER_ADMIN_ONLY, …) | TS + SQL |
| `admin_revenue_by_day` | defined in SQL, not called from TS (verify before porting) | — | port only if used |
| `is_admin()` | RLS only | — | drop (auth is app-layer via `requireAdmin`) |

## 5. Business error identifiers to preserve (extracted from RPCs; handled in `app/api/orders*`, `lib/admin/products.ts`)
Orders/quote: AUTHENTICATION_REQUIRED, EMPTY_CART, INVALID_PAYMENT_METHOD, INVALID_GOVERNORATE, INVALID_QUANTITY, INVALID_PRODUCT, INACTIVE_PRODUCT, COLOR_REQUIRED, INVALID_COLOR, SIZE_REQUIRED, INVALID_SIZE, INVALID_COUPON, EXPIRED_COUPON, MINIMUM_ORDER_NOT_MET, COUPON_USAGE_LIMIT_REACHED.
Manual order: EMPTY_ITEMS, PHONE_REQUIRED, CUSTOMER_NAME_REQUIRED, CUSTOM_ITEM_NAME_REQUIRED, INVALID_CUSTOM_PRICE, ADMIN_ONLY.
Product options: SIZES_REQUIRED, INVALID_SIZES, INVALID_SIZE_LABEL, DUPLICATE_SIZE_LABEL, INVALID_COLORS, INVALID_COLOR_NAME, DUPLICATE_COLOR_NAME, INVALID_SUPPLIER(S), DUPLICATE_SUPPLIER, INVALID_PURCHASE_PRICE, INVALID_UNIT_COST.
Users/purchases: USER_NOT_FOUND, SUPER_ADMIN_ONLY, ROLE_CHANGE_FORBIDDEN, CANNOT_MODIFY_SUPER_ADMIN, CANNOT_CHANGE_OWN_ROLE, INVALID_ROLE, INVALID_STATUS, PURCHASE_NOT_FOUND.
Mechanism today: `raise exception … message = 'ID'` → PostgREST error.message. Replacement: a `BusinessError(id)` class thrown inside TS transactions; routes keep mapping `error.message` identically, so API response shapes do not change.
Driver errors: Postgres `23505` (unique) used in `api/account`, `api/cart`, `api/wishlist` (×2) → MySQL `ER_DUP_ENTRY` / errno 1062.

## 6. Trigger inventory (live)
| Trigger | Behaviour | Plan |
|---|---|---|
| `orders_enqueue_meta_purchase` (AFTER INSERT orders) | inserts `meta_event_outbox` Purchase row, event_id = order id, event_time = created_at | MySQL trigger **or** TS inside order transaction. Prefer DB trigger so all order creators (checkout, manual order, any future path) stay covered — decide in Phase 5 |
| `products_clamp_stock_at_zero` (BEFORE INSERT/UPDATE stock_quantity) | `GREATEST(stock,0)` | MySQL BEFORE trigger (cannot be bypassed by any writer) |
| `supplier_products_touch_updated_at` | sets updated_at | MySQL `ON UPDATE CURRENT_TIMESTAMP` column |
| ~~prevent_role_self_change~~ | dropped already; app-layer checks in `lib/admin/users.ts` + `requireSuperAdmin` | keep app-layer checks; no trigger |

## 7. Postgres → MySQL type & query-pattern risks
- **Arrays/JSON:** `products.images|videos`, `product_colors.images|videos` (`text[]` default `'{}'`) → JSON; `meta_event_outbox.context` (jsonb) → JSON. `filter("images","cs", …)` in `lib/admin/actions.ts:144,146` → `JSON_CONTAINS`.
- **Embedded selects (6 sites):** `orders.ts:88,177`, `purchases.ts:111,156,199`, `storefront-data-server.ts:284` → JOINs (aggregate colors/sizes via separate queries, preserving output shape).
- **Operators in use:** `.maybeSingle` 35, `.update` 21, `.range` 13, `.in` 11, `.delete` 11, `.insert` 10, `.single` 6, `.limit` 6, `.is` 5, `.or` 4, `.ilike` 4, `.neq` 3, `.like` 3, bounds 4; `count: "exact"` ×8. No `.upsert`, `.textSearch`.
- **`mysql2` pitfalls:** DECIMAL→string (use `decimalNumbers` only for display; do money math in integer cents/`DECIMAL` SQL, never JS floats), Date objects vs ISO strings (use `dateStrings: true` + store UTC; Cairo conversion stays in `lib/format-date.ts`), TINYINT→0/1, JSON auto-parse (MySQL yes, MariaDB no), UUID as CHAR(36).
- **Transactions:** require a dedicated pooled connection (`pool.getConnection()`); supabase-js had none (each RPC was atomic server-side). Every multi-statement write must move into `withTransaction`. Deadlock retry (errno 1213) with consistent lock ordering (products by id ASC, then coupon).
- **Pool:** singleton on `globalThis` (same pattern as `memo-cache`), `connectionLimit` from Phase 0 result.

## 8. Authentication & middleware
- `middleware.ts` runs on Edge and calls `getSessionUser` (2 DB queries) for every `/admin/*` request, forwarding the verified user in header `x-admin-session-user` (URI-encoded JSON) so `requireAdmin()` skips a second lookup. `mysql2` cannot run on Edge.
- Plan: test `runtime: "nodejs"` middleware on Hostinger; if unsupported, middleware keeps only a cookie-presence redirect and authorization is enforced by `requireAdmin()` (already verifies session against DB when the forwarded header is absent) — never middleware alone.
- Security note to review in Phase 7: the forwarded header is trusted by `requireAdmin()`; it must be overwritten/stripped by middleware (currently overwritten via `requestHeaders.set`). If middleware stops forwarding, `requireAdmin()` must not trust an inbound client-supplied copy of that header. Add a regression test.
- `sessions` stores only SHA-256 token hash (good); passwords bcrypt(12) with Argon2 legacy verify → hashes migrate as opaque strings.

## 9. Cache (`lib/memo-cache.ts`) — keep unchanged
DB-agnostic (TTL, SWR, in-flight dedupe via stored promise, `globalThis`, MAX_ENTRIES 500, `clearMemoCache()`). Keys in use: categories 5m, catalog 60m, page:* 10m, best-sellers 5m, product:* 10m, related:* 30m, search-index 2h, product-ids 6h, admin dashboard 60s. Only comments mention Supabase. Caveat: `clearMemoCache()` is per-process — confirm single process (Phase 0).

## 10. Dependencies / env
- Remove (Phase 11, after code is migrated): `@supabase/supabase-js`, `@electric-sql/pglite`.
- Add: `mysql2`. Keep: `bcryptjs`, `hash-wasm` (legacy Argon2).
- Env remove: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. Add: `DATABASE_URL` (server-only). Keep `UPLOAD_DIR`, `NEXT_PUBLIC_SITE_URL`, Meta vars, `META_CRON_SECRET`.
- Obsolete tables not to migrate: `sku_backup_products`, `sku_backup_order_items` (confirm with owner; migration `20261101020000_remove_sku_rollback.sql` is the only consumer).

## 11. Missing inputs required to continue (what/how)
1. **Supabase DB connection string** (Dashboard → Project Settings → Database → Connection string, use the session/direct URI; read-only role preferred) — needed for `pg_dump` and the Phase 9 script. Put it in a local, git-ignored `.env.migration`; never paste it in chat.
2. **PostgreSQL client tools** on the dev machine (pg_dump ≥ server major version).
3. **Hostinger answers** from `00-hostinger-compatibility.md` (MySQL/MariaDB version, `max_user_connections`, Node app support/process model, Remote MySQL access for a dev IP).
4. **MySQL credentials** for two databases: staging and production (hPanel → Databases → create two).
5. Docker Desktop running (for local MySQL 8 + MariaDB 10.6 integration tests).

## 12. Proposed next steps (non-destructive, no approval needed)
- Phase 3a: extract live schema with the queries in §2 → write `mysql_schema.sql`.
- Phase 4: scaffold `lib/db/` (pool, `query`, `withTransaction`, `BusinessError`, error mapping, type config) + unit tests against local MySQL — touches no existing file except `package.json` (add `mysql2`).
Everything else (Phases 5–6) follows; production/Supabase actions stay gated on explicit approval.
