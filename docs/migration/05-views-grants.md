# 05 — Views, grants, privileges (live Supabase)

Legend: **[LIVE]** read from production Supabase 2026-11-20 (read-only txn). Queries: [sql/audit-views.sql](sql/audit-views.sql), [sql/audit-meta.sql](sql/audit-meta.sql).

## Views [LIVE]
| Item | Result | Query |
|---|---|---|
| Normal views in `public` | **0** | `select count(*) from pg_views where schemaname='public'` |
| Materialized views in `public` | **0** | `select count(*) from pg_matviews where schemaname='public'` |
| View→table dependencies | none | `pg_depend/pg_rewrite` join |
| `pg_class` relkinds in `public` | 21 tables (`r`), 52 indexes (`i`), 2 sequences (`S`) | `select relkind,count(*) from pg_class where relnamespace='public'::regnamespace group by 1` |

→ Nothing to convert for views. (Supabase's own schemas — auth, storage, realtime, graphql — contain views, but they are not part of this application and are not migrated.)

## Ownership [LIVE]
All 21 tables are owned by `postgres`. Schema `public` is owned by `pg_database_owner`.
Connected role during the audit: `postgres` (not superuser, `BYPASSRLS = true`).

## Schema privileges [LIVE]
`public` ACL: `pg_database_owner=UC`, `PUBLIC=U`, `postgres=U`, `anon=U`, `authenticated=U`, `service_role=U`.

## Table privileges [LIVE]
Per-table grants are in the raw output below. Pattern:
- `postgres`, `service_role`: full (`SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER`) on all 21 tables.
- `anon`, `authenticated`: Supabase default privileges give broad grants (anon has `REFERENCES, TRIGGER, TRUNCATE` on tables where it has no SELECT; `SELECT` on public-read catalog tables such as `categories`). Effective access for these roles is further limited by RLS (see [07-rls-policies.md](07-rls-policies.md)).
- Sequences `orders_order_number_seq`, `purchases_purchase_number_seq`: `postgres`, `service_role` = `rwU`.
- Default privileges in `public` (owner `postgres`): tables `postgres=arwdDxtm, anon/authenticated=Dxtm, service_role=arwdDxtm`; sequences `postgres, service_role`; functions `postgres, service_role` execute. (Supabase-admin default ACLs for `public` additionally grant anon/authenticated broad access — Supabase platform default.)

## Function EXECUTE privileges [LIVE]
See [04-functions-triggers.md](04-functions-triggers.md). RPCs: `postgres` + `service_role` only; exceptions `admin_low_stock_products`, `admin_top_selling_products`, `calculate_order_quote` (+`authenticated`), `is_admin` (+`anon`,`authenticated`); trigger functions + `handle_new_user` have `PUBLIC` execute.

## Role memberships [LIVE]
`authenticator` ∈ {anon, authenticated, service_role}; `postgres` ∈ {anon, authenticated, service_role, authenticator, pg_monitor, supabase_privileged_role, pg_read_all_data, …}.

## What this means for MariaDB [INFER]
- The application connects with the **service-role key** (`lib/supabase/admin.ts`: `createClient(url, SUPABASE_SERVICE_ROLE_KEY)`), and `service_role` has `BYPASSRLS=true`. Therefore **no RLS policy or anon/authenticated grant is exercised by the current app**; authorization is enforced entirely in application code (`requireAdmin`, `getCurrentUser`, per-route checks) and inside RPCs (`ADMIN_ONLY`, etc.).
- MariaDB has no RLS and no anon/authenticated roles. The migration needs ONE app DB user (Hostinger gives one per database: `u893466605_ahmed_hesham`, owner-reported) with table privileges only; no GRANT/role scripts are required beyond that. Hostinger shared hosting normally does not permit `CREATE ROLE`/extra users via SQL [UNVERIFIED].

## Raw output [LIVE] (`audit-meta.sql`, sections TABLE GRANTS → FUNCTION GRANTS)
```
## TABLE GRANTS (grantee|priv list)
admin_audit_log|anon|REFERENCES,TRIGGER,TRUNCATE
admin_audit_log|authenticated|REFERENCES,TRIGGER,TRUNCATE
admin_audit_log|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
admin_audit_log|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
cart_items|anon|REFERENCES,TRIGGER,TRUNCATE
cart_items|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
cart_items|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
cart_items|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
carts|anon|REFERENCES,TRIGGER,TRUNCATE
carts|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
carts|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
carts|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
categories|anon|REFERENCES,SELECT,TRIGGER,TRUNCATE
categories|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
categories|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
categories|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
coupons|anon|REFERENCES,TRIGGER,TRUNCATE
coupons|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
coupons|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
coupons|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
meta_event_outbox|anon|REFERENCES,TRIGGER,TRUNCATE
meta_event_outbox|authenticated|REFERENCES,TRIGGER,TRUNCATE
meta_event_outbox|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
meta_event_outbox|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
order_items|anon|REFERENCES,TRIGGER,TRUNCATE
order_items|authenticated|REFERENCES,SELECT,TRIGGER,TRUNCATE
order_items|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
order_items|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
orders|anon|REFERENCES,TRIGGER,TRUNCATE
orders|authenticated|REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
orders|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
orders|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
product_colors|anon|REFERENCES,SELECT,TRIGGER,TRUNCATE
product_colors|authenticated|REFERENCES,SELECT,TRIGGER,TRUNCATE
product_colors|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
product_colors|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
product_sizes|anon|REFERENCES,SELECT,TRIGGER,TRUNCATE
product_sizes|authenticated|REFERENCES,SELECT,TRIGGER,TRUNCATE
product_sizes|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
product_sizes|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
products|anon|REFERENCES,SELECT,TRIGGER,TRUNCATE
products|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
products|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
products|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
profiles|anon|REFERENCES,TRIGGER,TRUNCATE
profiles|authenticated|INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
profiles|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
profiles|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
purchase_items|anon|REFERENCES,TRIGGER,TRUNCATE
purchase_items|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
purchase_items|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
purchase_items|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
purchases|anon|REFERENCES,TRIGGER,TRUNCATE
purchases|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
purchases|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
purchases|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
sessions|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
sessions|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
shipping_rates|anon|REFERENCES,SELECT,TRIGGER,TRUNCATE
shipping_rates|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
shipping_rates|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
shipping_rates|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
sku_backup_order_items|anon|REFERENCES,TRIGGER,TRUNCATE
sku_backup_order_items|authenticated|REFERENCES,TRIGGER,TRUNCATE
sku_backup_order_items|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
sku_backup_order_items|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
sku_backup_products|anon|REFERENCES,TRIGGER,TRUNCATE
sku_backup_products|authenticated|REFERENCES,TRIGGER,TRUNCATE
sku_backup_products|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
sku_backup_products|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
supplier_products|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
supplier_products|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
suppliers|anon|REFERENCES,TRIGGER,TRUNCATE
suppliers|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
suppliers|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
suppliers|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
wishlists|anon|REFERENCES,TRIGGER,TRUNCATE
wishlists|authenticated|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE
wishlists|postgres|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
wishlists|service_role|DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE
## SCHEMA PRIVS
public|owner=pg_database_owner|acl={pg_database_owner=UC/pg_database_owner,=U/pg_database_owner,postgres=U/pg_database_owner,anon=U/pg_database_owner,authenticated=U/pg_database_owner,service_role=U/pg_database_owner}
## SEQ GRANTS
orders_order_number_seq|{postgres=rwU/postgres,service_role=rwU/postgres}
purchases_purchase_number_seq|{postgres=rwU/postgres,service_role=rwU/postgres}
## DEFAULT PRIVS
supabase_admin|schema=public|type=S|{postgres=rwU/supabase_admin,anon=rwU/supabase_admin,authenticated=rwU/supabase_admin,service_role=rwU/supabase_admin}
supabase_admin|schema=public|type=r|{postgres=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,authenticated=arwdDxtm/supabase_admin,service_role=arwdDxtm/supabase_admin}
supabase_admin|schema=public|type=f|{postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}
postgres|schema=storage|type=r|{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}
postgres|schema=storage|type=f|{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
postgres|schema=storage|type=S|{postgres=rwU/postgres,anon=rwU/postgres,authenticated=rwU/postgres,service_role=rwU/postgres}
supabase_auth_admin|schema=auth|type=r|{postgres=arwdDxtm/supabase_auth_admin,dashboard_user=arwdDxtm/supabase_auth_admin}
supabase_auth_admin|schema=auth|type=S|{postgres=rwU/supabase_auth_admin,dashboard_user=rwU/supabase_auth_admin}
supabase_auth_admin|schema=auth|type=f|{postgres=X/supabase_auth_admin,dashboard_user=X/supabase_auth_admin}
supabase_admin|schema=graphql_public|type=S|{postgres=rwU/supabase_admin,anon=rwU/supabase_admin,authenticated=rwU/supabase_admin,service_role=rwU/supabase_admin}
supabase_admin|schema=graphql_public|type=r|{postgres=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,authenticated=arwdDxtm/supabase_admin,service_role=arwdDxtm/supabase_admin}
supabase_admin|schema=graphql_public|type=f|{postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}
supabase_admin|schema=extensions|type=r|{postgres=a*r*w*d*D*x*t*m*/supabase_admin}
supabase_admin|schema=extensions|type=f|{postgres=X*/supabase_admin}
supabase_admin|schema=extensions|type=S|{postgres=r*w*U*/supabase_admin}
supabase_admin|schema=graphql|type=r|{postgres=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,authenticated=arwdDxtm/supabase_admin,service_role=arwdDxtm/supabase_admin}
supabase_admin|schema=graphql|type=f|{postgres=X/supabase_admin,anon=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}
supabase_admin|schema=graphql|type=S|{postgres=rwU/supabase_admin,anon=rwU/supabase_admin,authenticated=rwU/supabase_admin,service_role=rwU/supabase_admin}
supabase_admin|schema=realtime|type=S|{postgres=rwU/supabase_admin,dashboard_user=rwU/supabase_admin}
supabase_admin|schema=realtime|type=f|{postgres=X/supabase_admin,dashboard_user=X/supabase_admin}
supabase_admin|schema=realtime|type=r|{postgres=a*r*wdDxtm/supabase_admin,dashboard_user=arwdDxtm/supabase_admin}
postgres|schema=public|type=r|{postgres=arwdDxtm/postgres,anon=Dxtm/postgres,authenticated=Dxtm/postgres,service_role=arwdDxtm/postgres}
postgres|schema=public|type=S|{postgres=rwU/postgres,service_role=rwU/postgres}
postgres|schema=public|type=f|{postgres=X/postgres,service_role=X/postgres}
## ROLE MEMBERSHIPS (non-system)
authenticator member-of anon,authenticated,service_role
postgres member-of pg_create_subscription,anon,authenticated,service_role,authenticator,pg_monitor,supabase_privileged_role,pg_signal_backend,pg_read_all_data
## CURRENT ROLE
postgres super=false bypassrls=true
## FUNCTION GRANTS (relevant)
admin_create_manual_order|{postgres=X/postgres,service_role=X/postgres}
admin_create_purchase|{postgres=X/postgres,service_role=X/postgres}
admin_customer_detail|{postgres=X/postgres,service_role=X/postgres}
admin_list_customers|{postgres=X/postgres,service_role=X/postgres}
admin_list_users|{postgres=X/postgres,service_role=X/postgres}
admin_low_stock_products|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
admin_order_status_counts|{postgres=X/postgres,service_role=X/postgres}
admin_revenue_by_day|{postgres=X/postgres,service_role=X/postgres}
admin_revenue_profit_by_range|{postgres=X/postgres,service_role=X/postgres}
admin_revenue_summary|{postgres=X/postgres,service_role=X/postgres}
admin_save_product_options|{postgres=X/postgres,service_role=X/postgres}
admin_set_user_role|{postgres=X/postgres,service_role=X/postgres}
admin_stock_summary|{postgres=X/postgres,service_role=X/postgres}
admin_top_selling_products|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
admin_update_purchase_status|{postgres=X/postgres,service_role=X/postgres}
calculate_order_quote|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
claim_meta_events|{postgres=X/postgres,service_role=X/postgres}
clamp_product_stock_at_zero|{=X/postgres,postgres=X/postgres,service_role=X/postgres}
create_secure_order|{postgres=X/postgres,service_role=X/postgres}
enqueue_meta_purchase|{=X/postgres,postgres=X/postgres,service_role=X/postgres}
handle_new_user|{=X/postgres,postgres=X/postgres,service_role=X/postgres}
is_admin|{postgres=X/postgres,authenticated=X/postgres,anon=X/postgres,service_role=X/postgres}
prevent_role_self_change|{=X/postgres,postgres=X/postgres,service_role=X/postgres}
resolve_item_options|{postgres=X/postgres,service_role=X/postgres}
supplier_products_touch_updated_at|{=X/postgres,postgres=X/postgres,service_role=X/postgres}
## TABLE SIZES (est rows, bytes)
```
