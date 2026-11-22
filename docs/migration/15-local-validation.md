# 15 — Local validation (2026-11-21)

Legend: **[LOCAL]** executed today on local Docker MariaDB 11.8.9 (`forher-mariadb-test`, 127.0.0.1:3307). Nothing here proves Hostinger behaviour.
No production system was touched: no Hostinger connection, no Supabase connection, no commit, push or deploy.

## Repository state [LOCAL]
- Branch `main` at `bcd40e5`. **About 103 files are modified or untracked and nothing is committed.** The whole MariaDB migration exists only in the working tree. Hostinger deploys `main`, so it must NOT be committed there (see deployment/09 §1).
- Added today:
  - `scripts/migration/compare-local.mjs` (read-only, loopback-only comparison).
  - `tests/staging-guards.test.ts`.
  - Two opt-in guards: `NEXT_PUBLIC_APP_ENV=staging` forces an empty Meta Pixel ID, which turns Pixel and CAPI off; `UPLOADS_READ_ONLY=true` refuses uploads and file deletion. Both are inert unless set, so production behaviour is unchanged. They are useful for local runs that point `UPLOAD_DIR` at a real image copy.

## Build, code quality, tests [LOCAL] (`scripts/run-all-checks.sh`, run before and after today's edits)
| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| ESLint | clean |
| `next build` | success (exit 0) |
| `npm test` (unit, integration, API, security, perf, local MariaDB) | **231 tests, 43 suites: 231 pass, 0 fail, 0 skipped** (229 before the 2 new guard tests) |
| Same suite without a DB (`TEST_MYSQL_URL` unset) | 131 pass, 0 fail; 3 DB suites skipped by design |
| Playwright E2E (`forher_e2e_test`) | **9 / 9 passed** (admin 4, customer 5) |
| Perf smoke | 60 concurrent requests: 60 ok, 0 failed, p95 about 0.9–1.1 s (local only, not a Hostinger prediction) |
| `no-supabase.test.ts` | passes: no runtime import or mention, no Supabase env var read, static IDOR guard on customer-owned queries |

Not re-run today: the "without triggers" variant (`002_triggers.sql` skipped). Last reported 228 pass / 1 skipped on 2026-11-20.

## Data validation: export `C:\forher-backup\export_20261120` vs local `forher_dev` [LOCAL]
Script: `scripts/migration/compare-local.mjs`. Full output: `15-local-validation-output.txt`. **Result: all comparisons passed.**
- **Row counts:** all 21 tables identical (profiles 746, categories 72, suppliers 87, coupons 4, shipping_rates 27, sessions 805, products 2148, product_colors 3456, product_sizes 98, supplier_products 2410, carts 745, cart_items 880, wishlists 241, orders 286, order_items 446, purchases 0, purchase_items 0, admin_audit_log 18562, meta_event_outbox 285, sku_backup_products 928, sku_backup_order_items 36).
- **Exact sums:** orders.total_amount 347,798.90; subtotal 325,425; shipping_fee 25,850; discount 3,476.10; order_items.unit_price 317,565; unit_cost 188,860; quantity 457; products.selling_price 1,379,875.06; original_price 68,905; purchase_price 920,321; stock_quantity 1,963; minimum_stock 10,740; coupons.used_count 91. All equal.
- **Row-by-row (every row, by id):** products name/image_url/description/category_id/all prices/stock; categories name; coupons code and used_count; orders money and status; order_items image_url; profiles password_hash. 0 differing, 0 missing.
- **Categories:** 27 names with leading or trailing spaces in the export and 27 in MariaDB. The sorted name lists are identical, so "Accessories" and "Accessories " stay distinct.
- **Emoji:** 603 products with astral-plane characters in both. Arabic text is covered by the row-by-row name and description check.
- **Image URLs:** 12,903 distinct URLs in both; 0 only-in-export, 0 only-in-db; all start with `https://forher-272.com/uploads/`.
- **Integrity:** 26 FKs present; 0 orphaned order_items or orders.user_id; 0 negative stock. The 35 CHECK constraints vs 30 in the source is informational. I did not itemise the extra 5; the likely cause is JSON_VALID checks on JSON columns, which is unverified.
- **Source irregularities preserved, not corrected:** coupon `used_count` mismatch, stock clamp at zero, empty purchases, `suppliers.phone` VARCHAR(255).

**Limits of this evidence**
- The source side is the JSON-lines export, which was verified against the Postgres dump on 2026-11-20 (doc 11).
- That export is stale for the live site and must be re-exported after a write freeze for the real cutover.
- Timestamps, address text and JSON arrays other than image URLs are covered by counts, FKs and samples only, not row-by-row.

## Image storage [LOCAL / NOT HOSTINGER]
- URL structure is preserved. The `/uploads/[...path]` route resolves under `UPLOAD_DIR` with traversal protection (`resolveUploadPath`, covered by tests).
- Physical files in `/home/u893466605/for-her-uploads` are **not verified**. I have no file access there. Manual steps: deployment/09 §6.

## Status
- **Completed and verified:** local schema, import, comparison, build, 231 tests, E2E 9/9.
- **Completed but not verified on Hostinger:** running the app there (Node 22 startup, pool, env vars, `/uploads` serving, `after()` Meta behaviour, DDL).
- **Not completed / manual / approval:** see `16-production-readiness.md`.
