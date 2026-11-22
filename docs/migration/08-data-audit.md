# 08 — Data audit (live Supabase, read-only)

Legend: **[LIVE]** = result of [sql/audit-data.sql](sql/audit-data.sql) run on production Supabase (PG 17.6) on 2026-11-20 inside `BEGIN READ ONLY … ROLLBACK`. Only aggregates are recorded; **no customer rows, names, phones, addresses or emails were printed or saved.**
**[BACKUP-RESTORE]** = verified on a throw-away local `postgres:17` container restored from the full dump (see backup section).

## Exact row counts [LIVE] (`select count(*) from <table>`)
| Table | Rows | Table | Rows |
|---|---|---|---|
| admin_audit_log | 18,562 | purchase_items | 0 |
| cart_items | 880 | purchases | 0 |
| carts | 745 | sessions | 805 (6 expired) |
| categories | 72 (all active; 7 top-level) | shipping_rates | 27 |
| coupons | 4 | sku_backup_order_items | 36 |
| meta_event_outbox | 285 (all `sent`) | sku_backup_products | 928 |
| order_items | 446 | supplier_products | 2,410 |
| orders | 286 | suppliers | 87 |
| product_colors | 3,456 | wishlists | 241 |
| product_sizes | 98 | **products** | **2,148** (2,037 active / 111 inactive) |
| **profiles** | **746** (731 customer / 13 admin / 2 super_admin) | | |

Note: `purchases` and `purchase_items` are empty — the purchase workflow has never been used in production, so its RPCs have no real-data test coverage.
`pg_class.reltuples` estimates differed slightly from exact counts (e.g. products est. 2,085 vs 2,148 exact) — always use exact counts for migration validation.
Orders: status pending 30 · processing 131 · shipped 37 · delivered 40 · cancelled 48; source website 285 · social 1.

## Financial totals — the "before" numbers for post-migration comparison [LIVE]
| Metric | Value |
|---|---|
| orders: count / subtotal / discount / shipping / total | 286 / **325,425.00** / **3,476.10** / **25,850.00** / **347,798.90** |
| orders total excluding `cancelled` | 297,981.25 |
| order_items: count / quantity / sum(total_price) | 446 / 457 / 325,425.00 (equals orders.subtotal) |
| order_items with NULL unit_cost | 0 |
| purchases / purchase_items totals | 0.00 / 0.00 |
| products: sum(stock_quantity) | 1,963 |
| products with negative stock | 0 |
| products with stock = 0 | 2,146 of 2,148 ⚠ see below |
| stock value at purchase cost (sum(stock×purchase_price)) | 1,042,040.00 |
| coupons: count / sum(used_count) | 4 / 91 |
| order_number max / count | 323 / 286 (gaps from deleted/test orders; sequence last_value = 323) |

⚠ Only 2 products have stock>0 but their stock sums to 1,963, while the stock value is 1,042,040.00 → [INFER] stock is concentrated in 2 rows (likely "unlimited/large" placeholders, consistent with migrations `allow_ordering_when_out_of_stock` / `allow_negative_stock`). Needs owner confirmation; migration must copy values verbatim.

## Integrity checks [LIVE] (expected 0)
| Check | Result |
|---|---|
| orders where subtotal − discount + shipping_fee ≠ total_amount | **0** |
| orders where subtotal ≠ sum(order_items.total_price) | **0** |
| order_items where quantity × unit_price ≠ total_price | **0** |
| purchase_items / purchases arithmetic | **0 / 0** |
| orders with no items | **0** |
| duplicate (user_id, request_id) in orders | **0** |
| coupons where used_count ≠ number of orders referencing the coupon | **1** ⚠ (1 coupon: counter and real usage disagree — pre-existing data drift, not a migration artefact; migrate as-is, report to owner) |
| order_items with NULL product_id | 0 |
| orders with NULL user_id | 1 (a manual/social order; `source='social'` count = 1 [INFER same row]) |
| orders with NULL request_id | 1 |
| meta_event_outbox pending/processing/failed | 0 (all 285 `sent`) |

## Null/blank and uniqueness checks [LIVE]
| Check | Result |
|---|---|
| products with blank name | 0 |
| products with no `image_url` | 1 |
| products with non-null `sku` | 928 (legacy column; = sku_backup_products rows) |
| profiles with NULL email | **746 of 746** (login is by phone) |
| profiles with NULL phone_1 | 0 |
| profiles with blank password_hash | 0 |
| password hash formats | **bcrypt (`$2…`) 746 · argon2 0 · other 0** → no legacy Argon2 hashes exist in production today; keep Argon2 verification code anyway (requirement), but it is not exercised by current data |
| duplicate emails (case-insensitive) | 0 |
| duplicate phone_1 (after trim) | 0 |
| duplicate category names (case-insensitive) | 0 |
| duplicate coupon codes (case-insensitive) | 0 |
| duplicate shipping_rates.governorate (case-insensitive) | 0 |

→ Moving from case-sensitive Postgres unique indexes to a case-insensitive MariaDB collation (`utf8mb4_unicode_ci`, owner-reported) cannot create new unique violations on today's data.

## Sizing facts for MariaDB column design [LIVE]
products.name max 133 chars · products.description max 1,814 · products.image_url max 81 · orders.address max 177 · orders.notes max 161 · products.images max 21 elements (videos 1) · product_colors.images max 18 (videos 1) · **2 products contain 4-byte (emoji) characters** → `utf8mb4` mandatory · all 286 orders carry sub-second timestamps → use `DATETIME(3)`.
Audit log spans 2026-10-08 → 2026-11-19 (18,562 rows; growing ~430/day [INFER]).

## Backup / restore verification [BACKUP-RESTORE] (details in 11)
Restored dump into temp Postgres 17: the 21 table row counts are **identical** to the live counts above (diff = empty); `sum(orders.total_amount)` = 347,798.90 = live; policies 23, functions 25, user triggers 4 = live.

## Not yet done / not verified
- Per-table md5 checksums of live vs restored (only counts + one financial sum compared).
- Cross-table checks on `order_items.unit_cost` vs `products.purchase_price` (profit reports) — recommended before cut-over; stays read-only.
- Order-level timestamp round-trip test through MariaDB `DATETIME(3)` (done only for DB layer on local Docker, not with real data).
