# 07 — Row Level Security: policies and behavior (NOT yet translated)

Legend: **[LIVE]** production Supabase, read-only, 2026-11-20. **[INFER]** my analysis. Query: `select * from pg_policies where schemaname='public'` and `pg_class.relrowsecurity/relforcerowsecurity` ([sql/audit-meta.sql](sql/audit-meta.sql)).

## Summary [LIVE]
- **21 of 21** tables have `relrowsecurity = true`; **0** have `relforcerowsecurity` (the table owner `postgres` and any role with BYPASSRLS skip RLS).
- **23 policies**, all `PERMISSIVE`, all granted `TO public` (i.e. every role; filtering is by expression, not role).
- Helper: `public.is_admin()` (SECURITY DEFINER; reads the caller's profile via `auth.uid()` — a Supabase-Auth concept). Referenced by 10 policies (the `*_admin_*` ones).
- `auth.uid()` is referenced by 9 policies (carts, cart_items, orders, order_items, profiles×3, wishlists).

## Critical finding [LIVE + INFER]
The application never uses the `anon`/`authenticated` Supabase roles: `lib/supabase/admin.ts` builds a single `createClient(url, SUPABASE_SERVICE_ROLE_KEY)`, and `service_role` has `rolbypassrls = true` [LIVE]. `lib/admin/actions.ts:10` states the old anon-key/RLS gating was replaced by the service-role client. **Drift:** the repo migration `20260927020000_drop_auth_uid_policies.sql` (header: "Not applied automatically") would have dropped every `auth.uid()` policy, yet the live DB still has all 9 of them — so that migration was NOT applied (or was reverted) on production. Live Supabase, not the repo, is the source of truth. Consequently **none of the 23 policies is enforced for any request the app makes today** and `auth.uid()` returns NULL in the custom-auth world (no JWT). They protect only against someone using the public anon key directly against PostgREST — a Supabase-hosting concern that disappears with MariaDB (database is not internet-exposed through an API).
Real authorization lives in: `lib/auth/session.ts`, `lib/auth/current-user.ts`, `lib/admin/auth.ts` (`requireAdmin`, `requireSuperAdmin`), `middleware.ts`, per-route `getCurrentUser()` checks, and RPC-level guards (`ADMIN_ONLY`, `SUPER_ADMIN_ONLY`, `CANNOT_*` codes).

## The 23 policies [LIVE]
| # | Table | Policy | Cmd | USING | WITH CHECK | Intent |
|---|---|---|---|---|---|---|
| 1 | cart_items | cart_items_own | ALL | EXISTS(carts c where c.id=cart_id and c.user_id=auth.uid()) | same | user touches own cart lines |
| 2 | carts | carts_own | ALL | user_id=auth.uid() | user_id=auth.uid() | own cart |
| 3 | categories | categories_admin_all | ALL | is_admin() | is_admin() | admin manage |
| 4 | categories | categories_public_read | SELECT | is_active | – | public sees active only |
| 5 | coupons | coupons_admin_all | ALL | is_admin() | is_admin() | admin only (no public read) |
| 6 | order_items | order_items_admin_read | SELECT | is_admin() | – | admin read |
| 7 | order_items | order_items_own_read | SELECT | EXISTS(orders o where o.id=order_id and o.user_id=auth.uid()) | – | own order lines |
| 8 | orders | orders_admin_all | ALL | is_admin() | is_admin() | admin manage |
| 9 | orders | orders_own_read | SELECT | user_id=auth.uid() | – | customer reads own |
| 10 | product_colors | product_colors_public_read | SELECT | EXISTS(products p where p.id=product_id and p.is_active) | – | public read for active products |
| 11 | product_sizes | product_sizes_public_read | SELECT | same pattern | – | same |
| 12 | products | products_admin_all | ALL | is_admin() | is_admin() | admin manage |
| 13 | products | products_public_read | SELECT | is_active | – | public sees active |
| 14 | profiles | profiles_admin_read_all | SELECT | is_admin() | – | admin read all |
| 15 | profiles | profiles_insert_own | INSERT | – | id=auth.uid() | self-insert |
| 16 | profiles | profiles_select_own | SELECT | id=auth.uid() | – | own profile |
| 17 | profiles | profiles_update_own | UPDATE | id=auth.uid() | id=auth.uid() | own update (role change blocked by trigger `trg_prevent_role_self_change`) |
| 18 | purchase_items | purchase_items_admin_all | ALL | is_admin() | is_admin() | admin |
| 19 | purchases | purchases_admin_all | ALL | is_admin() | is_admin() | admin |
| 20 | shipping_rates | shipping_rates_admin_all | ALL | is_admin() | is_admin() | admin |
| 21 | shipping_rates | shipping_rates_public_read | SELECT | is_active | – | public active rates |
| 22 | suppliers | suppliers_admin_all | ALL | is_admin() | is_admin() | admin |
| 23 | wishlists | wishlists_own | ALL | user_id=auth.uid() | same | own wishlist |

Verbatim expressions: `docs/migration/06-schema-metadata.md` does not repeat them; see raw output below.

## Tables with RLS enabled but NO policy [LIVE] — **6, not 5**
Your list named 5; the live check (`relrowsecurity and not exists policy`) also returns **`supplier_products`**.
Semantics: RLS enabled + zero policies = *default deny* for non-bypass roles; only `postgres` / `service_role` can access.

| Table | Rows | How the current server code accesses it [grep] | Verdict |
|---|---|---|---|
| admin_audit_log | 18,562 | `lib/admin/audit.ts` (2× `.from`) — insert + list via service role | **In use** (written on every admin action). Must migrate. |
| meta_event_outbox | 285 | `lib/meta-outbox-store.ts` (`.from` ×2 + RPC `claim_meta_events`); inserted by trigger `orders_enqueue_meta_purchase` | **In use** (Meta CAPI queue; cron `/api/cron/meta-events`). Must migrate. |
| sessions | 805 (6 expired) | `lib/auth/session.ts` (`.from("sessions")` ×5: create, lookup by `token_hash`, touch `last_used_at`, delete) | **In use** — the custom auth. Must migrate. |
| supplier_products | 2,410 | `lib/admin/products.ts`, `lib/admin/purchases.ts`, RPC `admin_save_product_options`; trigger `supplier_products_touch_updated_at` | **In use** (admin). Must migrate. |
| sku_backup_products | 928 | **no references** in app code (grep `sku_backup`: only in `supabase/migrations/20261101*`) | Backup of removed SKU data; no PK. Not used at runtime [INFER]. |
| sku_backup_order_items | 36 | same | same |

**Do not infer "unused" from missing policies** — four of the six are core runtime tables accessed exclusively server-side.

## What the app enforces instead (to preserve when RLS disappears) [INFER from code reading — verify per route in doc 10]
- Customer data isolation (`orders`, `order_items`, `carts`, `cart_items`, `wishlists`, `profiles`): every query is filtered by `user.id` from the verified session in the route/page, not by RLS. **When porting, each of these queries MUST keep an explicit `user_id = ?` predicate** — this is the single biggest security regression risk of the migration, since RLS was never the live guard but a missed `WHERE` becomes an IDOR.
- Public catalog read (active only): `lib/storefront-data-server.ts` must keep `is_active = true` filters (products, categories, product_colors/sizes via product, shipping_rates).
- Admin-only tables (coupons, suppliers, purchases, purchase_items, supplier_products, admin_audit_log, shipping writes): protected by `requireAdmin()` at page/action level and `ADMIN_ONLY` guards in RPCs.

## Functions referenced by policies [LIVE]
`is_admin()` (10 policies) and `auth.uid()` (Supabase-owned, schema `auth`). Nothing else.

## Raw policies [LIVE]
```
cart_items|cart_items_own|ALL|permissive=PERMISSIVE|roles={public}|USING=(EXISTS ( SELECT 1
   FROM carts c
  WHERE ((c.id = cart_items.cart_id) AND (c.user_id = auth.uid()))))|CHECK=(EXISTS ( SELECT 1
   FROM carts c
  WHERE ((c.id = cart_items.cart_id) AND (c.user_id = auth.uid()))))
carts|carts_own|ALL|permissive=PERMISSIVE|roles={public}|USING=(user_id = auth.uid())|CHECK=(user_id = auth.uid())
categories|categories_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
categories|categories_public_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=is_active|CHECK=-
coupons|coupons_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
order_items|order_items_admin_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=-
order_items|order_items_own_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=(EXISTS ( SELECT 1
   FROM orders o
  WHERE ((o.id = order_items.order_id) AND (o.user_id = auth.uid()))))|CHECK=-
orders|orders_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
orders|orders_own_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=(user_id = auth.uid())|CHECK=-
product_colors|product_colors_public_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=(EXISTS ( SELECT 1
   FROM products p
  WHERE ((p.id = product_colors.product_id) AND p.is_active)))|CHECK=-
product_sizes|product_sizes_public_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=(EXISTS ( SELECT 1
   FROM products p
  WHERE ((p.id = product_sizes.product_id) AND p.is_active)))|CHECK=-
products|products_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
products|products_public_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=is_active|CHECK=-
profiles|profiles_admin_read_all|SELECT|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=-
profiles|profiles_insert_own|INSERT|permissive=PERMISSIVE|roles={public}|USING=-|CHECK=(id = auth.uid())
profiles|profiles_select_own|SELECT|permissive=PERMISSIVE|roles={public}|USING=(id = auth.uid())|CHECK=-
profiles|profiles_update_own|UPDATE|permissive=PERMISSIVE|roles={public}|USING=(id = auth.uid())|CHECK=(id = auth.uid())
purchase_items|purchase_items_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
purchases|purchases_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
shipping_rates|shipping_rates_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
shipping_rates|shipping_rates_public_read|SELECT|permissive=PERMISSIVE|roles={public}|USING=is_active|CHECK=-
suppliers|suppliers_admin_all|ALL|permissive=PERMISSIVE|roles={public}|USING=is_admin()|CHECK=is_admin()
wishlists|wishlists_own|ALL|permissive=PERMISSIVE|roles={public}|USING=(user_id = auth.uid())|CHECK=(user_id = auth.uid())
```

## RLS flags per table [LIVE]
```
admin_audit_log|rls=true|force=false|owner=postgres
cart_items|rls=true|force=false|owner=postgres
carts|rls=true|force=false|owner=postgres
categories|rls=true|force=false|owner=postgres
coupons|rls=true|force=false|owner=postgres
meta_event_outbox|rls=true|force=false|owner=postgres
order_items|rls=true|force=false|owner=postgres
orders|rls=true|force=false|owner=postgres
product_colors|rls=true|force=false|owner=postgres
product_sizes|rls=true|force=false|owner=postgres
products|rls=true|force=false|owner=postgres
profiles|rls=true|force=false|owner=postgres
purchase_items|rls=true|force=false|owner=postgres
purchases|rls=true|force=false|owner=postgres
sessions|rls=true|force=false|owner=postgres
shipping_rates|rls=true|force=false|owner=postgres
sku_backup_order_items|rls=true|force=false|owner=postgres
sku_backup_products|rls=true|force=false|owner=postgres
supplier_products|rls=true|force=false|owner=postgres
suppliers|rls=true|force=false|owner=postgres
wishlists|rls=true|force=false|owner=postgres
```
