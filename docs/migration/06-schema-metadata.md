# 06 — Schema metadata: tables, columns, constraints, indexes, sequences, dependencies

Legend: **[LIVE]** = production Supabase (PostgreSQL 17.6), read-only, 2026-11-20. **[INFER]** = my analysis. **[UNVERIFIED]** = not checked.
Queries: [sql/audit-meta.sql](sql/audit-meta.sql) (columns, constraints, indexes, FKs), [sql/audit-views.sql](sql/audit-views.sql) (extensions, types, sequences, dependencies).
Cross-checked against `C:\forher-backup\schema_public.sql` (21 `CREATE TABLE`). The earlier "19 tables" figure is superseded.

## Counts [LIVE]
| Object | Count |
|---|---|
| Tables | **21** |
| Views / materialized views | **0 / 0** |
| Functions | **25** |
| User triggers | **4** |
| RLS policies | **23** |
| Indexes | **52** (19 primary keys; `sku_backup_products` and `sku_backup_order_items` have NO primary key [LIVE: constraints list]) |
| Foreign keys | **26** |
| Sequences | **2** (`orders_order_number_seq`, `purchases_purchase_number_seq`, both `GENERATED ALWAYS AS IDENTITY`, bigint) |
| Enums / domains / composite types | **0 / 0 / 0** (query: `pg_type` in `public` with `typtype in ('e','d','c')`) |
| Extensions installed | pg_stat_statements 1.11, pgcrypto 1.3, plpgsql, supabase_vault 0.3.1, uuid-ossp 1.1 — **none are used by public objects**: UUID defaults use core `gen_random_uuid()` [INFER from column defaults below] |

## Tables and exact row counts [LIVE, `select count(*)`]
admin_audit_log 18,562 · cart_items 880 · carts 745 · categories 72 · coupons 4 · meta_event_outbox 285 · order_items 446 · orders 286 · product_colors 3,456 · product_sizes 98 · products 2,148 · profiles 746 · purchase_items 0 · purchases 0 · sessions 805 · shipping_rates 27 · sku_backup_order_items 36 · sku_backup_products 928 · supplier_products 2,410 · suppliers 87 · wishlists 241. (Total ≈ 29.6k rows; database is tiny.)

## Foreign-key dependency order [LIVE]
Load order (parents first): `profiles, categories, suppliers, coupons` → `products, carts, sessions, purchases, admin_audit_log, wishlists*` → `product_colors, product_sizes, orders, supplier_products, purchase_items` → `cart_items, order_items, meta_event_outbox`. Tables with no FK: `shipping_rates, sku_backup_*`.
Self-reference: `categories.parent_id → categories` (ON DELETE SET NULL). Delete rules: CASCADE (carts→profiles, cart_items→carts, sessions→profiles, wishlists, product_colors/sizes→products, order_items→orders, meta_event_outbox→orders, supplier_products, purchase_items→purchases), RESTRICT (orders→profiles, order_items→products, products→categories, purchase_items→products, purchases→suppliers, cart_items→products), SET NULL (orders→coupons, products→suppliers, order_items→colors/sizes, admin_audit_log→profiles, categories→categories).
Raw FK list is in the appendix.

## Notable schema items that need explicit MariaDB design [INFER from LIVE data below]
1. **UUID primary keys everywhere** (`uuid`, default `gen_random_uuid()`). MariaDB 11.8 has native `UUID` type (stores 16 bytes, displays dashed text) — recommended, preserves existing ids. Must verify the `mysql2` driver returns it as string (it does) [UNVERIFIED on Hostinger].
2. **`timestamptz`** columns (all `created_at/updated_at/expires_at/...`). Store as UTC `DATETIME(3)` (or `TIMESTAMP` with session `time_zone='+00:00'`); the app displays in Africa/Cairo (`lib/format-date.ts`). Source orders all carry sub-second precision (286/286 have non-zero fractional seconds [LIVE]) → use `DATETIME(3)` or higher, not `DATETIME`.
3. **`text[]` columns** `products.images`, `products.videos`, `product_colors.images`, `product_colors.videos` (NOT NULL, default `'{}'`) → `JSON` (MariaDB `LONGTEXT` + `JSON_VALID` check). Max lengths seen: images 21 / videos 1 (products), 18 / 1 (colors).
4. **`jsonb`** `meta_event_outbox.context` → `JSON`.
5. **Expression unique index** on cart_items: `cart_items_cart_product_options_key (cart_id, product_id, COALESCE(color_id,'0000…'), COALESCE(size_id,'0000…'))` → MariaDB needs generated/virtual columns (or NOT NULL sentinel columns) to emulate it.
6. **numeric**: money columns `numeric(10,2)` (orders, order_items, purchases, shipping, coupons), `numeric(12,2)` (original_price, supplier_products.purchase_price), and **unconstrained `numeric`** for `order_items.unit_cost` (→ choose `DECIMAL(12,2)`; verify no value has >2 decimals before narrowing).
7. **CHECK constraints** (30) are portable: MariaDB enforces CHECK since 10.2 [LIVE list below]. `char_length(btrim(name))` checks need `CHAR_LENGTH(TRIM(...))`.
8. **Case sensitivity / collation**: Postgres unique indexes (`profiles.email`, `profiles.phone_1`, `categories.name`, `coupons.code`, `shipping_rates.governorate`) are case-SENSITIVE; Hostinger default collation `utf8mb4_unicode_ci` (owner-reported) is case-INSENSITIVE. No case-insensitive duplicates exist today (0 for each [LIVE, see 08]), so the migration is safe, but behaviour changes (e.g. coupon "SAVE10" vs "save10") — [INFER] arguably desirable, needs product decision.
9. **Emoji**: 2 product names contain 4-byte characters [LIVE] → table charset must be `utf8mb4` (owner-reported DB default is `utf8mb4`).
10. **Idempotency**: `orders.request_id` has **no unique index**; there is no `(user_id, request_id)` constraint in Postgres [LIVE: constraint + index lists below]. `create_secure_order` relies on `pg_advisory_xact_lock(user)` + SELECT. In MariaDB add `UNIQUE (user_id, request_id)` (NULLs allowed multiple) and handle duplicate-key → return the existing order. Currently 0 duplicates and 1 order with NULL request_id/user_id [LIVE, 08].
11. **Leftover columns**: `products.sku` (928 rows non-null) and `order_items.sku` remain although the app stopped writing SKU; `sku_backup_*` hold backups (928 / 36 rows) [LIVE]. Decide: migrate as-is (safe) vs drop. Not used by app code (grep `sku_backup`: 0 hits) [INFER].
12. **No `updated_at` triggers** except `supplier_products`; `products.updated_at`, `orders.updated_at` have DEFAULT now() only — app must set them on update (check the port) [INFER].
13. `profiles.email` is NULL for all 746 profiles (phone-login) — MariaDB UNIQUE allows multiple NULLs like Postgres [LIVE, 08].
14. `purchases`/`purchase_items` are empty (0 rows) — purchase workflows have never been used in production [LIVE], so those paths are untested by real data.

## PostgreSQL-specific features requiring conversion — summary
| Feature | Where | MariaDB approach |
|---|---|---|
| `uuid` + `gen_random_uuid()` | all PKs | `UUID` type, `DEFAULT UUID()` (or app-generated) |
| `timestamptz`, `now()` | all timestamps | `DATETIME(3)` UTC, app-side or `DEFAULT CURRENT_TIMESTAMP(3)` |
| `text[]` | 4 cols | `JSON` |
| `jsonb` | 1 col + all RPC params | `JSON` |
| `GENERATED ALWAYS AS IDENTITY` | order_number, purchase_number | `AUTO_INCREMENT` (or MariaDB `SEQUENCE`); preserve current value (orders last=323, purchases last=2) |
| expression unique index (COALESCE) | cart_items | generated columns |
| `pg_advisory_xact_lock` | create_secure_order, admin_save_product_options | row lock on the user/product row (`SELECT … FOR UPDATE`) inside the transaction |
| `FOR UPDATE SKIP LOCKED` | claim_meta_events | supported in MariaDB ≥10.6 (target is 11.8) |
| `RETURNING` | RPCs | INSERT…RETURNING ok; UPDATE…RETURNING not — re-select |
| `ILIKE` | search RPCs | collation is already CI → `LIKE` |
| `generate_series` | revenue RPCs | recursive CTE / `seq_1_to_N` (needs Sequence engine [UNVERIFIED on Hostinger]) / app-side zero-fill |
| RLS + `auth.uid()` + roles | 23 policies | not applicable (see 07) |
| triggers (4) | see 04 | MariaDB triggers or app logic |
| `RAISE EXCEPTION ... P0001` codes | RPCs | `SIGNAL SQLSTATE '45000'` or TS-thrown errors with same codes |

---
# Appendix A — Columns [LIVE]
Format: `table|ordinal|column|type|nullability|default|identity`
```
admin_audit_log|1|id|uuid|NOT NULL|gen_random_uuid()|
admin_audit_log|2|actor_id|uuid|NULL||
admin_audit_log|3|actor_name|text|NOT NULL||
admin_audit_log|4|actor_role|text|NOT NULL||
admin_audit_log|5|action|text|NOT NULL||
admin_audit_log|6|entity_type|text|NOT NULL||
admin_audit_log|7|entity_id|text|NULL||
admin_audit_log|8|summary|text|NOT NULL||
admin_audit_log|9|created_at|timestamp with time zone|NOT NULL|now()|
cart_items|1|id|uuid|NOT NULL|gen_random_uuid()|
cart_items|2|cart_id|uuid|NOT NULL||
cart_items|3|product_id|uuid|NOT NULL||
cart_items|4|quantity|integer|NOT NULL||
cart_items|5|created_at|timestamp with time zone|NOT NULL|now()|
cart_items|6|color_id|uuid|NULL||
cart_items|7|size_id|uuid|NULL||
carts|1|id|uuid|NOT NULL|gen_random_uuid()|
carts|2|user_id|uuid|NOT NULL||
carts|3|created_at|timestamp with time zone|NOT NULL|now()|
carts|4|updated_at|timestamp with time zone|NOT NULL|now()|
categories|1|id|uuid|NOT NULL|gen_random_uuid()|
categories|2|name|text|NOT NULL||
categories|3|image_url|text|NULL||
categories|4|is_active|boolean|NOT NULL|true|
categories|5|created_at|timestamp with time zone|NOT NULL|now()|
categories|6|parent_id|uuid|NULL||
categories|7|sort_order|integer|NOT NULL|0|
categories|8|show_on_home|boolean|NOT NULL|true|
coupons|1|id|uuid|NOT NULL|gen_random_uuid()|
coupons|2|code|text|NOT NULL||
coupons|3|discount_type|text|NOT NULL||
coupons|4|discount_value|numeric(10,2)|NOT NULL||
coupons|5|min_order_amount|numeric(10,2)|NULL|0|
coupons|6|max_uses|integer|NULL||
coupons|7|used_count|integer|NOT NULL|0|
coupons|8|expires_at|timestamp with time zone|NULL||
coupons|9|is_active|boolean|NOT NULL|true|
coupons|10|created_at|timestamp with time zone|NOT NULL|now()|
meta_event_outbox|1|id|uuid|NOT NULL|gen_random_uuid()|
meta_event_outbox|2|order_id|uuid|NOT NULL||
meta_event_outbox|3|event_name|text|NOT NULL|'Purchase'::text|
meta_event_outbox|4|event_id|text|NOT NULL||
meta_event_outbox|5|event_time|timestamp with time zone|NOT NULL||
meta_event_outbox|6|status|text|NOT NULL|'pending'::text|
meta_event_outbox|7|attempts|integer|NOT NULL|0|
meta_event_outbox|8|next_attempt_at|timestamp with time zone|NOT NULL|now()|
meta_event_outbox|9|lease_token|uuid|NULL||
meta_event_outbox|10|locked_until|timestamp with time zone|NULL||
meta_event_outbox|11|last_attempt_at|timestamp with time zone|NULL||
meta_event_outbox|12|sent_at|timestamp with time zone|NULL||
meta_event_outbox|13|last_error|text|NULL||
meta_event_outbox|14|context|jsonb|NULL||
meta_event_outbox|15|created_at|timestamp with time zone|NOT NULL|now()|
order_items|1|id|uuid|NOT NULL|gen_random_uuid()|
order_items|2|order_id|uuid|NOT NULL||
order_items|3|product_id|uuid|NULL||
order_items|4|product_name|text|NOT NULL||
order_items|6|quantity|integer|NOT NULL||
order_items|7|unit_price|numeric(10,2)|NOT NULL||
order_items|8|total_price|numeric(10,2)|NOT NULL||
order_items|9|created_at|timestamp with time zone|NOT NULL|now()|
order_items|10|unit_cost|numeric|NULL||
order_items|11|image_url|text|NULL||
order_items|12|color_id|uuid|NULL||
order_items|13|color_name|text|NULL||
order_items|14|size_id|uuid|NULL||
order_items|15|size_name|text|NULL||
order_items|16|sku|text|NULL||
orders|1|id|uuid|NOT NULL|gen_random_uuid()|
orders|2|user_id|uuid|NULL||
orders|3|order_number|bigint|NOT NULL||ALWAYS
orders|4|status|text|NOT NULL|'pending'::text|
orders|5|subtotal|numeric(10,2)|NOT NULL|0|
orders|6|discount|numeric(10,2)|NOT NULL|0|
orders|7|shipping_fee|numeric(10,2)|NOT NULL|0|
orders|8|total_amount|numeric(10,2)|NOT NULL|0|
orders|9|customer_name|text|NOT NULL||
orders|10|phone_1|text|NOT NULL||
orders|11|phone_2|text|NULL||
orders|12|governorate|text|NOT NULL||
orders|13|address|text|NOT NULL||
orders|14|payment_method|text|NOT NULL|'cod'::text|
orders|15|payment_status|text|NOT NULL|'pending'::text|
orders|16|transaction_id|text|NULL||
orders|17|coupon_id|uuid|NULL||
orders|18|notes|text|NULL||
orders|19|created_at|timestamp with time zone|NOT NULL|now()|
orders|20|updated_at|timestamp with time zone|NOT NULL|now()|
orders|21|confirmed|boolean|NOT NULL|false|
orders|22|request_id|text|NULL||
orders|23|printed|boolean|NOT NULL|false|
orders|24|source|text|NOT NULL|'website'::text|
orders|25|meta_purchase_sent_at|timestamp with time zone|NULL||
product_colors|1|id|uuid|NOT NULL|gen_random_uuid()|
product_colors|2|product_id|uuid|NOT NULL||
product_colors|3|name|text|NOT NULL||
product_colors|4|image_url|text|NULL||
product_colors|5|images|text[]|NOT NULL|'{}'::text[]|
product_colors|6|sort_order|integer|NOT NULL|0|
product_colors|7|created_at|timestamp with time zone|NOT NULL|now()|
product_colors|8|videos|text[]|NOT NULL|'{}'::text[]|
product_sizes|1|id|uuid|NOT NULL|gen_random_uuid()|
product_sizes|2|product_id|uuid|NOT NULL||
product_sizes|3|label|text|NOT NULL||
product_sizes|4|sort_order|integer|NOT NULL|0|
product_sizes|5|created_at|timestamp with time zone|NOT NULL|now()|
products|1|id|uuid|NOT NULL|gen_random_uuid()|
products|2|category_id|uuid|NOT NULL||
products|3|supplier_id|uuid|NULL||
products|4|name|text|NOT NULL||
products|6|description|text|NULL||
products|7|purchase_price|numeric(10,2)|NOT NULL|0|
products|8|selling_price|numeric(10,2)|NOT NULL||
products|9|stock_quantity|integer|NOT NULL|0|
products|10|minimum_stock|integer|NOT NULL|5|
products|11|image_url|text|NULL||
products|12|is_active|boolean|NOT NULL|true|
products|13|created_at|timestamp with time zone|NOT NULL|now()|
products|14|updated_at|timestamp with time zone|NOT NULL|now()|
products|15|is_best_seller|boolean|NOT NULL|false|
products|16|best_seller_order|integer|NULL||
products|17|original_price|numeric(12,2)|NULL||
products|18|images|text[]|NOT NULL|'{}'::text[]|
products|19|videos|text[]|NOT NULL|'{}'::text[]|
products|20|has_sizes|boolean|NOT NULL|false|
products|21|sku|text|NULL||
profiles|1|id|uuid|NOT NULL|gen_random_uuid()|
profiles|2|full_name|text|NOT NULL||
profiles|3|phone_1|text|NULL||
profiles|4|phone_2|text|NULL||
profiles|5|governorate|text|NOT NULL||
profiles|6|address|text|NOT NULL||
profiles|7|role|text|NOT NULL|'customer'::text|
profiles|8|created_at|timestamp with time zone|NOT NULL|now()|
profiles|9|updated_at|timestamp with time zone|NOT NULL|now()|
profiles|10|email|text|NULL||
profiles|11|password_hash|text|NOT NULL||
profiles|12|city|text|NULL||
profiles|13|avatar_url|text|NULL||
purchase_items|1|id|uuid|NOT NULL|gen_random_uuid()|
purchase_items|2|purchase_id|uuid|NOT NULL||
purchase_items|3|product_id|uuid|NOT NULL||
purchase_items|4|quantity|integer|NOT NULL||
purchase_items|5|unit_cost|numeric(10,2)|NOT NULL||
purchase_items|6|total_cost|numeric(10,2)|NOT NULL||
purchase_items|7|created_at|timestamp with time zone|NOT NULL|now()|
purchases|1|id|uuid|NOT NULL|gen_random_uuid()|
purchases|2|supplier_id|uuid|NOT NULL||
purchases|3|purchase_number|bigint|NOT NULL||ALWAYS
purchases|4|purchase_date|date|NOT NULL|CURRENT_DATE|
purchases|5|total_amount|numeric(10,2)|NOT NULL|0|
purchases|6|status|text|NOT NULL|'pending'::text|
purchases|7|notes|text|NULL||
purchases|8|created_at|timestamp with time zone|NOT NULL|now()|
sessions|1|id|uuid|NOT NULL|gen_random_uuid()|
sessions|2|user_id|uuid|NOT NULL||
sessions|3|token_hash|text|NOT NULL||
sessions|4|created_at|timestamp with time zone|NOT NULL|now()|
sessions|5|last_used_at|timestamp with time zone|NOT NULL|now()|
sessions|6|expires_at|timestamp with time zone|NOT NULL||
shipping_rates|1|id|uuid|NOT NULL|gen_random_uuid()|
shipping_rates|2|governorate|text|NOT NULL||
shipping_rates|3|shipping_fee|numeric(10,2)|NOT NULL|0|
shipping_rates|4|is_active|boolean|NOT NULL|true|
shipping_rates|5|created_at|timestamp with time zone|NOT NULL|now()|
sku_backup_order_items|1|order_item_id|uuid|NULL||
sku_backup_order_items|2|sku|text|NULL||
sku_backup_products|1|product_id|uuid|NULL||
sku_backup_products|2|sku|text|NULL||
supplier_products|1|id|uuid|NOT NULL|gen_random_uuid()|
supplier_products|2|supplier_id|uuid|NOT NULL||
supplier_products|3|product_id|uuid|NOT NULL||
supplier_products|4|purchase_price|numeric(12,2)|NOT NULL|0|
supplier_products|5|supplier_sku|text|NULL||
supplier_products|6|created_at|timestamp with time zone|NOT NULL|now()|
supplier_products|7|updated_at|timestamp with time zone|NOT NULL|now()|
suppliers|1|id|uuid|NOT NULL|gen_random_uuid()|
suppliers|2|name|text|NOT NULL||
suppliers|3|phone|text|NULL||
suppliers|4|email|text|NULL||
suppliers|5|address|text|NULL||
suppliers|6|notes|text|NULL||
suppliers|7|is_active|boolean|NOT NULL|true|
suppliers|8|created_at|timestamp with time zone|NOT NULL|now()|
wishlists|1|id|uuid|NOT NULL|gen_random_uuid()|
wishlists|2|user_id|uuid|NOT NULL||
wishlists|3|product_id|uuid|NOT NULL||
wishlists|4|created_at|timestamp with time zone|NOT NULL|now()|
```

# Appendix B — Constraints (PK / FK / UNIQUE / CHECK) [LIVE]
Format: `table|name|type(p,f,u,c)|definition`
```
admin_audit_log|admin_audit_log_actor_id_fkey|f|FOREIGN KEY (actor_id) REFERENCES profiles(id) ON DELETE SET NULL
admin_audit_log|admin_audit_log_pkey|p|PRIMARY KEY (id)
cart_items|cart_items_quantity_check|c|CHECK ((quantity > 0))
cart_items|cart_items_cart_id_fkey|f|FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE CASCADE
cart_items|cart_items_color_id_fkey|f|FOREIGN KEY (color_id) REFERENCES product_colors(id) ON DELETE CASCADE
cart_items|cart_items_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
cart_items|cart_items_size_id_fkey|f|FOREIGN KEY (size_id) REFERENCES product_sizes(id) ON DELETE CASCADE
cart_items|cart_items_pkey|p|PRIMARY KEY (id)
carts|carts_user_id_fkey|f|FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
carts|carts_pkey|p|PRIMARY KEY (id)
carts|carts_user_id_key|u|UNIQUE (user_id)
categories|categories_parent_id_fkey|f|FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE SET NULL
categories|categories_pkey|p|PRIMARY KEY (id)
categories|categories_name_key|u|UNIQUE (name)
coupons|coupons_discount_type_check|c|CHECK ((discount_type = ANY (ARRAY['percentage'::text, 'fixed'::text])))
coupons|coupons_discount_value_check|c|CHECK ((discount_value > (0)::numeric))
coupons|coupons_max_uses_check|c|CHECK (((max_uses IS NULL) OR (max_uses > 0)))
coupons|coupons_min_order_amount_check|c|CHECK ((min_order_amount >= (0)::numeric))
coupons|coupons_used_count_check|c|CHECK ((used_count >= 0))
coupons|coupons_pkey|p|PRIMARY KEY (id)
coupons|coupons_code_key|u|UNIQUE (code)
meta_event_outbox|meta_event_outbox_status_check|c|CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'sent'::text, 'failed'::text])))
meta_event_outbox|meta_event_outbox_order_id_fkey|f|FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
meta_event_outbox|meta_event_outbox_pkey|p|PRIMARY KEY (id)
meta_event_outbox|meta_event_outbox_order_event_key|u|UNIQUE (order_id, event_name)
order_items|order_items_quantity_check|c|CHECK ((quantity > 0))
order_items|order_items_total_price_check|c|CHECK ((total_price >= (0)::numeric))
order_items|order_items_unit_price_check|c|CHECK ((unit_price >= (0)::numeric))
order_items|order_items_color_id_fkey|f|FOREIGN KEY (color_id) REFERENCES product_colors(id) ON DELETE SET NULL
order_items|order_items_order_id_fkey|f|FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
order_items|order_items_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
order_items|order_items_size_id_fkey|f|FOREIGN KEY (size_id) REFERENCES product_sizes(id) ON DELETE SET NULL
order_items|order_items_pkey|p|PRIMARY KEY (id)
orders|orders_discount_check|c|CHECK ((discount >= (0)::numeric))
orders|orders_payment_method_check|c|CHECK ((payment_method = ANY (ARRAY['cod'::text, 'card'::text])))
orders|orders_payment_status_check|c|CHECK ((payment_status = ANY (ARRAY['pending'::text, 'paid'::text, 'failed'::text, 'refunded'::text])))
orders|orders_shipping_fee_check|c|CHECK ((shipping_fee >= (0)::numeric))
orders|orders_status_check|c|CHECK ((status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'processing'::text, 'shipped'::text, 'delivered'::text, 'cancelled'::text])))
orders|orders_subtotal_check|c|CHECK ((subtotal >= (0)::numeric))
orders|orders_total_amount_check|c|CHECK ((total_amount >= (0)::numeric))
orders|orders_coupon_id_fkey|f|FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE SET NULL
orders|orders_user_id_fkey|f|FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE RESTRICT
orders|orders_pkey|p|PRIMARY KEY (id)
orders|orders_order_number_key|u|UNIQUE (order_number)
product_colors|product_colors_name_check|c|CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 60)))
product_colors|product_colors_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
product_colors|product_colors_pkey|p|PRIMARY KEY (id)
product_sizes|product_sizes_label_check|c|CHECK (((char_length(btrim(label)) >= 1) AND (char_length(btrim(label)) <= 30)))
product_sizes|product_sizes_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
product_sizes|product_sizes_pkey|p|PRIMARY KEY (id)
products|products_minimum_stock_check|c|CHECK ((minimum_stock >= 0))
products|products_original_price_greater_than_selling_price|c|CHECK (((original_price IS NULL) OR (original_price > selling_price)))
products|products_purchase_price_check|c|CHECK ((purchase_price >= (0)::numeric))
products|products_selling_price_check|c|CHECK ((selling_price >= (0)::numeric))
products|products_category_id_fkey|f|FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
products|products_supplier_id_fkey|f|FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL
products|products_pkey|p|PRIMARY KEY (id)
profiles|profiles_role_check|c|CHECK ((role = ANY (ARRAY['customer'::text, 'admin'::text, 'super_admin'::text])))
profiles|profiles_pkey|p|PRIMARY KEY (id)
profiles|profiles_email_key|u|UNIQUE (email)
profiles|profiles_phone_1_key|u|UNIQUE (phone_1)
purchase_items|purchase_items_quantity_check|c|CHECK ((quantity > 0))
purchase_items|purchase_items_total_cost_check|c|CHECK ((total_cost >= (0)::numeric))
purchase_items|purchase_items_unit_cost_check|c|CHECK ((unit_cost >= (0)::numeric))
purchase_items|purchase_items_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
purchase_items|purchase_items_purchase_id_fkey|f|FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
purchase_items|purchase_items_pkey|p|PRIMARY KEY (id)
purchases|purchases_status_check|c|CHECK ((status = ANY (ARRAY['pending'::text, 'received'::text, 'cancelled'::text])))
purchases|purchases_total_amount_check|c|CHECK ((total_amount >= (0)::numeric))
purchases|purchases_supplier_id_fkey|f|FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT
purchases|purchases_pkey|p|PRIMARY KEY (id)
purchases|purchases_purchase_number_key|u|UNIQUE (purchase_number)
sessions|sessions_user_id_fkey|f|FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
sessions|sessions_pkey|p|PRIMARY KEY (id)
sessions|sessions_token_hash_key|u|UNIQUE (token_hash)
shipping_rates|shipping_rates_pkey|p|PRIMARY KEY (id)
shipping_rates|shipping_rates_governorate_key|u|UNIQUE (governorate)
supplier_products|supplier_products_purchase_price_check|c|CHECK ((purchase_price >= (0)::numeric))
supplier_products|supplier_products_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
supplier_products|supplier_products_supplier_id_fkey|f|FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE
supplier_products|supplier_products_pkey|p|PRIMARY KEY (id)
supplier_products|supplier_products_supplier_product_key|u|UNIQUE (supplier_id, product_id)
suppliers|suppliers_pkey|p|PRIMARY KEY (id)
wishlists|wishlists_product_id_fkey|f|FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
wishlists|wishlists_user_id_fkey|f|FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
wishlists|wishlists_pkey|p|PRIMARY KEY (id)
wishlists|wishlists_user_id_product_id_key|u|UNIQUE (user_id, product_id)
```

# Appendix C — Indexes [LIVE]
```
admin_audit_log|admin_audit_log_actor_id_idx|CREATE INDEX admin_audit_log_actor_id_idx ON public.admin_audit_log USING btree (actor_id, created_at DESC)
admin_audit_log|admin_audit_log_pkey|CREATE UNIQUE INDEX admin_audit_log_pkey ON public.admin_audit_log USING btree (id)
cart_items|cart_items_cart_product_options_key|CREATE UNIQUE INDEX cart_items_cart_product_options_key ON public.cart_items USING btree (cart_id, product_id, COALESCE(color_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(size_id, '00000000-0000-0000-0000-000000000000'::uuid))
cart_items|cart_items_pkey|CREATE UNIQUE INDEX cart_items_pkey ON public.cart_items USING btree (id)
cart_items|idx_cart_items_cart|CREATE INDEX idx_cart_items_cart ON public.cart_items USING btree (cart_id)
carts|carts_pkey|CREATE UNIQUE INDEX carts_pkey ON public.carts USING btree (id)
carts|carts_user_id_key|CREATE UNIQUE INDEX carts_user_id_key ON public.carts USING btree (user_id)
categories|categories_name_key|CREATE UNIQUE INDEX categories_name_key ON public.categories USING btree (name)
categories|categories_parent_id_idx|CREATE INDEX categories_parent_id_idx ON public.categories USING btree (parent_id)
categories|categories_pkey|CREATE UNIQUE INDEX categories_pkey ON public.categories USING btree (id)
coupons|coupons_code_key|CREATE UNIQUE INDEX coupons_code_key ON public.coupons USING btree (code)
coupons|coupons_pkey|CREATE UNIQUE INDEX coupons_pkey ON public.coupons USING btree (id)
meta_event_outbox|meta_event_outbox_due_idx|CREATE INDEX meta_event_outbox_due_idx ON public.meta_event_outbox USING btree (next_attempt_at) WHERE (status = 'pending'::text)
meta_event_outbox|meta_event_outbox_leased_idx|CREATE INDEX meta_event_outbox_leased_idx ON public.meta_event_outbox USING btree (locked_until) WHERE (status = 'processing'::text)
meta_event_outbox|meta_event_outbox_order_event_key|CREATE UNIQUE INDEX meta_event_outbox_order_event_key ON public.meta_event_outbox USING btree (order_id, event_name)
meta_event_outbox|meta_event_outbox_pkey|CREATE UNIQUE INDEX meta_event_outbox_pkey ON public.meta_event_outbox USING btree (id)
order_items|idx_order_items_order|CREATE INDEX idx_order_items_order ON public.order_items USING btree (order_id)
order_items|order_items_pkey|CREATE UNIQUE INDEX order_items_pkey ON public.order_items USING btree (id)
orders|idx_orders_status|CREATE INDEX idx_orders_status ON public.orders USING btree (status)
orders|idx_orders_user|CREATE INDEX idx_orders_user ON public.orders USING btree (user_id)
orders|orders_order_number_key|CREATE UNIQUE INDEX orders_order_number_key ON public.orders USING btree (order_number)
orders|orders_pkey|CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)
orders|orders_user_request_id_idx|CREATE INDEX orders_user_request_id_idx ON public.orders USING btree (user_id, request_id) WHERE (request_id IS NOT NULL)
product_colors|product_colors_pkey|CREATE UNIQUE INDEX product_colors_pkey ON public.product_colors USING btree (id)
product_colors|product_colors_product_id_idx|CREATE INDEX product_colors_product_id_idx ON public.product_colors USING btree (product_id, sort_order)
product_sizes|product_sizes_pkey|CREATE UNIQUE INDEX product_sizes_pkey ON public.product_sizes USING btree (id)
product_sizes|product_sizes_product_id_idx|CREATE INDEX product_sizes_product_id_idx ON public.product_sizes USING btree (product_id, sort_order)
products|idx_products_category|CREATE INDEX idx_products_category ON public.products USING btree (category_id)
products|idx_products_supplier|CREATE INDEX idx_products_supplier ON public.products USING btree (supplier_id)
products|products_pkey|CREATE UNIQUE INDEX products_pkey ON public.products USING btree (id)
products|products_supplier_id_idx|CREATE INDEX products_supplier_id_idx ON public.products USING btree (supplier_id)
profiles|profiles_email_key|CREATE UNIQUE INDEX profiles_email_key ON public.profiles USING btree (email)
profiles|profiles_phone_1_key|CREATE UNIQUE INDEX profiles_phone_1_key ON public.profiles USING btree (phone_1)
profiles|profiles_pkey|CREATE UNIQUE INDEX profiles_pkey ON public.profiles USING btree (id)
purchase_items|idx_purchase_items_purchase|CREATE INDEX idx_purchase_items_purchase ON public.purchase_items USING btree (purchase_id)
purchase_items|purchase_items_pkey|CREATE UNIQUE INDEX purchase_items_pkey ON public.purchase_items USING btree (id)
purchases|idx_purchases_supplier|CREATE INDEX idx_purchases_supplier ON public.purchases USING btree (supplier_id)
purchases|purchases_pkey|CREATE UNIQUE INDEX purchases_pkey ON public.purchases USING btree (id)
purchases|purchases_purchase_number_key|CREATE UNIQUE INDEX purchases_purchase_number_key ON public.purchases USING btree (purchase_number)
sessions|sessions_expires_at_idx|CREATE INDEX sessions_expires_at_idx ON public.sessions USING btree (expires_at)
sessions|sessions_pkey|CREATE UNIQUE INDEX sessions_pkey ON public.sessions USING btree (id)
sessions|sessions_token_hash_key|CREATE UNIQUE INDEX sessions_token_hash_key ON public.sessions USING btree (token_hash)
sessions|sessions_user_id_idx|CREATE INDEX sessions_user_id_idx ON public.sessions USING btree (user_id)
shipping_rates|shipping_rates_governorate_key|CREATE UNIQUE INDEX shipping_rates_governorate_key ON public.shipping_rates USING btree (governorate)
shipping_rates|shipping_rates_pkey|CREATE UNIQUE INDEX shipping_rates_pkey ON public.shipping_rates USING btree (id)
supplier_products|supplier_products_pkey|CREATE UNIQUE INDEX supplier_products_pkey ON public.supplier_products USING btree (id)
supplier_products|supplier_products_product_id_idx|CREATE INDEX supplier_products_product_id_idx ON public.supplier_products USING btree (product_id)
supplier_products|supplier_products_supplier_product_key|CREATE UNIQUE INDEX supplier_products_supplier_product_key ON public.supplier_products USING btree (supplier_id, product_id)
suppliers|suppliers_pkey|CREATE UNIQUE INDEX suppliers_pkey ON public.suppliers USING btree (id)
wishlists|wishlists_pkey|CREATE UNIQUE INDEX wishlists_pkey ON public.wishlists USING btree (id)
wishlists|wishlists_user_id_idx|CREATE INDEX wishlists_user_id_idx ON public.wishlists USING btree (user_id)
wishlists|wishlists_user_id_product_id_key|CREATE UNIQUE INDEX wishlists_user_id_product_id_key ON public.wishlists USING btree (user_id, product_id)
```

# Appendix D — Foreign keys (child -> parent, delete/update action: c=cascade r=restrict n=set null a=no action) [LIVE]
```
admin_audit_log -> profiles ON DELETE n ON UPDATE a
cart_items -> carts ON DELETE c ON UPDATE a
cart_items -> product_colors ON DELETE c ON UPDATE a
cart_items -> product_sizes ON DELETE c ON UPDATE a
cart_items -> products ON DELETE r ON UPDATE a
carts -> profiles ON DELETE c ON UPDATE a
categories -> categories ON DELETE n ON UPDATE a
meta_event_outbox -> orders ON DELETE c ON UPDATE a
order_items -> orders ON DELETE c ON UPDATE a
order_items -> product_colors ON DELETE n ON UPDATE a
order_items -> product_sizes ON DELETE n ON UPDATE a
order_items -> products ON DELETE r ON UPDATE a
orders -> coupons ON DELETE n ON UPDATE a
orders -> profiles ON DELETE r ON UPDATE a
product_colors -> products ON DELETE c ON UPDATE a
product_sizes -> products ON DELETE c ON UPDATE a
products -> categories ON DELETE r ON UPDATE a
products -> suppliers ON DELETE n ON UPDATE a
purchase_items -> products ON DELETE r ON UPDATE a
purchase_items -> purchases ON DELETE c ON UPDATE a
purchases -> suppliers ON DELETE r ON UPDATE a
sessions -> profiles ON DELETE c ON UPDATE a
supplier_products -> products ON DELETE c ON UPDATE a
supplier_products -> suppliers ON DELETE c ON UPDATE a
wishlists -> products ON DELETE c ON UPDATE a
wishlists -> profiles ON DELETE c ON UPDATE a
```

# Appendix E — Sequences / identity [LIVE]
```
orders_order_number_seq bigint start=1 inc=1 last_value=323 (orders.order_number GENERATED ALWAYS AS IDENTITY)
purchases_purchase_number_seq bigint start=1 inc=1 last_value=2 (purchases.purchase_number GENERATED ALWAYS AS IDENTITY)
```
