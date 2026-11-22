# 10 — Application ↔ database dependency map

Legend: **[CODE]** read from the repo (grep of `app lib components middleware.ts`, nothing modified). **[LIVE]** production Supabase facts from docs 04–09. **[INFER]** my reading. No application file was changed in this audit.

## Inventory [CODE]
- Files that mention `supabase` (import of `supabaseAdmin`, or the client module): **54** (a case-insensitive grep superset; it differs from the earlier "42" figure because the earlier list is not available to me — it is not reconciled. The real data-access code is concentrated in the ~25 files under `lib/` and `app/api/`).
- **One** Supabase client exists: `lib/supabase/admin.ts` → `createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)`; `supabaseAdmin` is `null` when env is missing. **No** `@supabase/ssr`, no anon-key client, no `supabase.auth.*`, no `.storage.*` anywhere [CODE: grep]. → Supabase Auth and Supabase Storage are already fully replaced.
- `.rpc()` calls: **18 call sites / 17 distinct RPCs** (list below). `.from()` tables used by code: **19 of 21** (not used: `sku_backup_products`, `sku_backup_order_items`).
- Server Actions: 1 file (`lib/admin/actions.ts`, 22 exported actions). API routes: 13 (`app/api/**/route.ts`). Remaining DB access is in Server Components (pages) via `lib/admin/*` and `lib/storefront-data-server.ts`.
- PostgREST-specific query features used (all must be re-implemented in SQL/TS): embedded selects (`products(name,is_active)`, `suppliers(name)`, `product_colors(image_url,images)`, an `!inner` join on categories), `count: "exact"` ×18, `.range()` ×13 (+ `fetchAllRows` paging helper because of the 1000-row PostgREST cap — **unneeded on MariaDB**), `.in()` ×11, `.ilike()` ×4, `.or()` ×4.

## RPC → caller → tables [CODE + LIVE]
| RPC | Caller | Feature |
|---|---|---|
| create_secure_order | app/api/orders/route.ts:69 | checkout (idempotent on request_id, stock locks, coupon, cart clear) |
| calculate_order_quote | app/api/orders/quote/route.ts:43 | checkout price preview |
| resolve_item_options | app/api/cart/route.ts:110 | cart color/size validation |
| admin_create_manual_order | lib/admin/orders.ts:289 | admin manual/social orders |
| admin_create_purchase | lib/admin/purchases.ts:261 | purchases |
| admin_save_product_options | lib/admin/products.ts:294 | product colors/sizes/suppliers save |
| claim_meta_events | lib/meta-outbox-store.ts:29 | Meta CAPI outbox (cron) |
| admin_revenue_summary / admin_revenue_profit_by_range / admin_stock_summary / admin_order_status_counts / admin_low_stock_products / admin_top_selling_products | lib/admin/data.ts (84–159), lib/admin/products.ts:112 | dashboard |
| admin_list_customers / admin_customer_detail | lib/admin/customers.ts | customers pages |
| admin_list_users / admin_set_user_role | lib/admin/users.ts | user/role management |
| **No caller:** admin_update_purchase_status, admin_revenue_by_day, is_admin, handle_new_user | — | dead or legacy; confirm before dropping |

## Feature → tables map [CODE]
| Feature | Entry points | Tables read/written | RPC / trigger |
|---|---|---|---|
| Register / login / logout / me | app/api/auth/{register,login,logout,me}, `lib/auth/session.ts`, `current-user.ts`, `password.ts` | profiles, **sessions** (insert, lookup by token_hash, touch last_used_at, delete) | — (bcrypt; Argon2 legacy verify in code) |
| Admin guard | middleware.ts, `lib/admin/auth.ts` (`requireAdmin`/`requireSuperAdmin`), forwarded session header | sessions, profiles | — |
| Account/profile | app/api/account, app/account/page.tsx | profiles | trigger trg_prevent_role_self_change |
| Storefront catalog | `lib/storefront-data-server.ts` (8× products, categories), memo-cache | products, categories, product_colors, product_sizes | — (active-only filters replace RLS) |
| Cart | app/api/cart/route.ts | carts (4), cart_items (8), products, product_colors, product_sizes | resolve_item_options |
| Shipping | app/api/shipping-rates, `lib/admin/shipping.ts` | shipping_rates | — |
| Wishlist | app/api/wishlist/route.ts | wishlists, products, categories | — |
| Checkout / quote | app/api/orders(/quote) | orders, order_items, products (stock lock), coupons, carts, cart_items, shipping_rates | create_secure_order, calculate_order_quote, triggers orders_enqueue_meta_purchase + products_clamp_stock_at_zero |
| Customer orders | app/orders, app/orders/[id] | orders, order_items | — (must keep `user_id` filter) |
| Admin products/categories | `lib/admin/products.ts`, `categories.ts`, actions | products, categories, product_colors, product_sizes, supplier_products, suppliers | admin_save_product_options, admin_low_stock_products |
| Admin orders | `lib/admin/orders.ts`, actions (status, payment, confirmed, printed) | orders, order_items | admin_create_manual_order |
| Coupons | `lib/admin/coupons.ts`, actions | coupons | (used_count incremented inside create_secure_order) |
| Suppliers & purchases | `lib/admin/suppliers.ts`, `purchases.ts` | suppliers, supplier_products, purchases, purchase_items | admin_create_purchase |
| Dashboard / reports | `lib/admin/data.ts` | orders, profiles + RPCs | 6 report RPCs |
| Customers & users | `lib/admin/customers.ts`, `users.ts` | profiles, orders | admin_list_*, admin_customer_detail, admin_set_user_role |
| Audit log | `lib/admin/audit.ts` (called by every admin action) | admin_audit_log | — |
| Meta CAPI outbox | `lib/meta-outbox-store.ts`, app/api/cron/meta-events, app/api/meta/event | meta_event_outbox, orders, order_items | claim_meta_events, trigger |
| Uploads | app/api/admin/upload, app/uploads/[...path], `lib/uploads.ts`, `discardUploadsAction` | **filesystem only** (`UPLOAD_DIR`), no DB tables | — |
| Sitemap / SEO | storefront data | products (ids), categories | — |

## Authorization checks [CODE + INFER]
- Admin surfaces: `requireAdmin()` / `requireSuperAdmin()` in `lib/admin/auth.ts` (23 files reference `requireAdmin|requireSuperAdmin|getCurrentUser|requireUser`), plus `middleware.ts` cookie check and forwarded header. RPCs repeat role guards (`ADMIN_ONLY`, `SUPER_ADMIN_ONLY`).
- Customer-scoped data: authorization = `user.id` from `getCurrentUser()` applied as a query filter in route handlers. **Each customer-scoped query in app/api/{cart,wishlist,account,orders} and app/orders/** must be re-verified when ported — RLS never protected these in production (service role bypass).
- Cron: `lib/cron-auth.ts` bearer secret (`META_CRON_SECRET`).

## Behaviors that must survive (from your list) and where they live today
| Requirement | Location today | Migration risk |
|---|---|---|
| Custom auth, 30-day hashed sessions | `lib/auth/session.ts` + `sessions` | low — plain CRUD |
| bcrypt + legacy Argon2 | `lib/auth/password.ts` | none (DB-independent); data has 746 bcrypt, 0 argon2 |
| Stock locking / validation | inside `create_secure_order`, `admin_create_manual_order` (`FOR UPDATE`) | **high** — rewrite with `SELECT … FOR UPDATE` in one InnoDB transaction (`lib/db/transaction.ts` exists, tested 13/13 on local MariaDB) |
| Coupon validation / usage counter | `calculate_order_quote`, `create_secure_order` | high |
| Idempotency `(user_id, request_id)` | advisory lock + SELECT in RPC; **no unique index** | **high** — add UNIQUE + duplicate-key handling |
| Business error codes | RAISE EXCEPTION messages (41) | medium — must be thrown identically; API routes map `error.message` |
| Product options/variants | `product_colors/sizes`, `admin_save_product_options`, `resolve_item_options`, `cart_items` COALESCE unique index | high |
| Purchases / suppliers | `admin_create_purchase`, tables empty | medium; no prod data to compare |
| Financial precision | `numeric(10,2)` | low if `DECIMAL`; **never** use JS floats — mysql2 must return DECIMAL as string (`decimalNumbers:false`) [check lib/db/config.ts] |
| UTC storage / Cairo display | `lib/format-date.ts` | medium — pool session `time_zone='+00:00'`, `dateStrings`/UTC parsing must be tested |
| memo-cache | `lib/memo-cache.ts` | process-local; depends on Hostinger process model [UNVERIFIED] |
| Images on disk | `lib/uploads.ts`, `/uploads/*` | none for DB (see 09) |

## Not done / not verified
- A line-by-line trace of each `.from()` call's filter columns was not produced; counts/tables are by grep. Needed before porting each module.
- Files like `tests/*` and `meta-catalog-output/` were not analysed.
