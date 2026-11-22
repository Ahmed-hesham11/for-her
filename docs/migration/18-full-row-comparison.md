# 18 — Full Row-Level Local Comparison

Date: 2026-11-21. Source: existing local PostgreSQL JSONL export `C:\forher-backup\export_20261120`. Target: loopback Docker MariaDB `127.0.0.1:3307/forher_dev`. No remote database was connected.

## Result
- Tables checked: **21**
- Source/target rows compared: **32,262**
- All-column comparisons: **301,148**
- Matching rows: **32,262**
- Missing rows: **0**
- Extra rows: **0**
- Changed rows: **0**
- Changed column values: **0**

## Method
A new read-only comparator, `scripts/migration/compare-local-full.mjs`, maps rows by stable primary keys, reads every exported source column, preserves NULL, compares exact decimal representations without floating point, normalizes timezone timestamp strings to ISO UTC for equivalence, parses JSON consistently, and preserves text byte/character content. UUID values are compared as text. MariaDB-only generated `color_key` and `size_key` columns are excluded because they have no PostgreSQL source column. The script rejects remote hosts and never prints row contents.

For empty tables (`purchases`, `purchase_items`) no source columns were available through their empty JSONL files, so the target structural columns are not reported as value differences. Row-count comparison remains complete.

## Per-table summary
| Table | Source | Target | Columns compared | Missing | Extra | Changed |
|---|---:|---:|---:|---:|---:|---:|
| profiles | 746 | 746 | 13 | 0 | 0 | 0 |
| categories | 72 | 72 | 8 | 0 | 0 | 0 |
| suppliers | 87 | 87 | 8 | 0 | 0 | 0 |
| coupons | 4 | 4 | 10 | 0 | 0 | 0 |
| shipping_rates | 27 | 27 | 5 | 0 | 0 | 0 |
| sessions | 805 | 805 | 6 | 0 | 0 | 0 |
| products | 2148 | 2148 | 20 | 0 | 0 | 0 |
| product_colors | 3456 | 3456 | 8 | 0 | 0 | 0 |
| product_sizes | 98 | 98 | 5 | 0 | 0 | 0 |
| supplier_products | 2410 | 2410 | 7 | 0 | 0 | 0 |
| carts | 745 | 745 | 4 | 0 | 0 | 0 |
| cart_items | 880 | 880 | 7 | 0 | 0 | 0 |
| wishlists | 241 | 241 | 4 | 0 | 0 | 0 |
| orders | 286 | 286 | 25 | 0 | 0 | 0 |
| order_items | 446 | 446 | 15 | 0 | 0 | 0 |
| purchases | 0 | 0 | 0 | 0 | 0 | 0 |
| purchase_items | 0 | 0 | 0 | 0 | 0 | 0 |
| admin_audit_log | 18562 | 18562 | 9 | 0 | 0 | 0 |
| meta_event_outbox | 285 | 285 | 15 | 0 | 0 | 0 |
| sku_backup_products | 928 | 928 | 2 | 0 | 0 | 0 |
| sku_backup_order_items | 36 | 36 | 2 | 0 | 0 | 0 |

## Limitations
The JSONL export and custom-format PostgreSQL dump are available locally. The isolated PostgreSQL restore was attempted with only local containers; restore encountered dump/schema policy complications and is not claimed successful. The JSONL comparison is complete for all 21 exported tables and is not based on guesses.
