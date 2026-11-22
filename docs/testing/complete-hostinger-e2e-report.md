# PHASE 5 — Real Hostinger MariaDB run (2026-11-22) — INTERIM: BLOCKED BEFORE CLEANUP

**Status: testing about 85 % done, cleanup NOT done, test records still exist in the Hostinger DB.** Cause: the machine's public IP changed mid-run (41.33.141.180 → **196.132.65.228**), so Hostinger now answers `ER_ACCESS_DENIED_ERROR` (1045) and I can neither verify nor delete. The test server on :3211 has been stopped. Nothing was deployed, committed, pushed or DNS-changed. The sections below this one (from "FOR HER — Live-like…") are the earlier run against the local clone `forher_e2e_live`, kept for history.

## P1. Setup and baseline
- App: scratch copy of the working tree, `next dev -p 3211`, real Hostinger DB (`u893466605_for_her`) via `DATABASE_URL` in process env only. `META_CAPI_ACCESS_TOKEN` empty, `NEXT_PUBLIC_APP_ENV=staging`, empty Pixel ID, `UPLOAD_DIR=C:\forher-backup\e2e-test-uploads` (dedicated). Browser contexts blocked every request except 127.0.0.1:3211 (live-site product images were answered with local stubs).
- Pre-test baseline `C:\forher-backup\hostinger_baseline_pre-e2e_20261122.json` re-checked before the first write with `CHECKSUM TABLE`: **all 21 tables identical (rows and checksums)**. Full pre-test dump: `hostinger_for_her_pre-e2e_20261122-023043.sql` (+ .sha256).
- Specs: `docs/testing/hostinger-e2e-1122/specs` (adapted from the earlier suite; namespace `zz_e2e_1122_`, phones `0107771100x`; DB credentials are read from `.env.local` at runtime, none stored).

## P2. Test accounts and promotion
| Account | Profile id | Phone | Final role |
|---|---|---|---|
| zz_e2e_1122_ Customer A | 83746baa-610e-4893-912c-4cf7f0894fe8 | 01077711001 | customer |
| zz_e2e_1122_ Customer B | ca1b25cf-5219-486f-a795-b5892870cee9 | 01077711002 | customer |
| zz_e2e_1122_ Admin | 2a11d174-2363-4844-a191-e5a46078bba8 | 01077711003 | admin (set through the UI by the test super admin; audit row `set_role` 08:01:58) |
| zz_e2e_1122_ SuperAdmin | 84e32894-9754-4b7a-a2f7-08551f4aa687 | 01077711004 | super_admin |
- All four were registered through the browser UI; profile count went exactly 812 → 816 (4 new rows, created 07:58–07:59 UTC).
- Promotion SQL (single row, guarded): `UPDATE profiles SET role='super_admin' WHERE id='84e32894-…' AND role='customer' AND full_name='zz_e2e_1122_ SuperAdmin' AND phone_1='01077711004' LIMIT 1` → 1 row matched, 1 changed. Role counts afterwards: admin 13 (unchanged), super_admin 3 (2 originals untouched + test), customer 800 (797 + 3 test).
- A real customer ("Salma", 01099996272) shares the old `010999` phone prefix, which is why this run uses `010777…`; she was never touched.

## P3. Results (real browser, DB-verified after each step)
| Suite | Result |
|---|---|
| 01 accounts: register ×4, validation, duplicate, bad/valid login, session persistence, anonymous/customer restrictions | 6/6 PASS |
| 01b super admin promotes Admin via /admin/users | PASS (first run; rerun skipped because already promoted) |
| 02 storefront: home, categories, listing/sort/search (Arabic), product detail, wishlist, cart (colour required, +/−, remove, invalid qty, isolation), profile update | 8/8 PASS (after test-side fixes) |
| 04 admin: all admin pages and role denial, category + subcategory, supplier, product with 2 colours/sizes/3 real image uploads, edit/toggle active, supplier product, purchase (stock 0→5, cost, totals), stock set | 8/8 PASS |
| 05 orders: cart cap 100, phone validation, checkout via UI (totals, items, stock −1, cart cleared, outbox row), duplicate submit, oversell floors at 0, coupon via UI (+ expired/unknown/below-min/over-limit), status flow + print + audit, admin lists, customer↔admin role toggle | 10/10 PASS (O06/O09 needed reruns) |
| 03 UI: responsive 375/768/1440 no overflow, language toggle, 404, `/uploads` traversal ×10 | PASS; **U05 (invalid checkout data) did not complete: blocked by DB access** |
| 06 security/concurrency (upload API, authz boundaries, session expiry, login throttle, parallel orders/coupons) | **NOT RUN (blocked)** |
| X07 shipping-rate edit | **Deliberately skipped**: it edits a real config row |

Test-side fixes (not app bugs): clicks fired right after load were dropped before hydration (wishlist heart, add-to-cart), so waits were added; admin pages needed a 300 s timeout for cold dev compilation; O06/O09 were made rerun-safe. A first background run was lost, and its leftovers are included in the inventory below.

## P4. Findings from this run
- **F9 (new, real): DB errors are shown as "404 Not Found".** `fetchProductById` (`lib/storefront-data-server.ts`) wraps the query in `catch { return null }`, so a transient pool/DB timeout renders a 404 for an existing active product, and `memo()` may keep it for 10 min. Seen twice under load in dev (existing product → 404, then 200 on retry). Not changed (testing task).
- **F10:** the dev server hit its memory threshold and restarted itself during the long run (dev mode only).
- The remote DB is slow (admin pages 3–10 s cold); `/_next/image` of live-site images sometimes returned 500 after 10–16 s timeouts in this scratch setup.
- Earlier F4–F8 are unchanged.

## P5. Test-record inventory (to be deleted; **nothing deleted yet**)
All records carry the `zz_e2e_1122_` namespace or belong to the four test profiles; no real record was knowingly modified.
- **profiles (4):** ids above (plus a `…Race` profile only if spec 06 had run; it did not).
- **orders:** placed by the test users (checkout #343 id `df5b2ffd-0b44-41ca-b32c-14e1f1071507`, double-click, duplicate-request, oversell, coupon orders), each with order_items and one unsent `meta_event_outbox` row. Identify via `orders.user_id IN (test profile ids)`; baseline AUTO_INCREMENT was 343, so test orders are ≥ #343.
- **catalog:** categories `…Cat edited` (46604b52-94f7-4abd-ba76-f62a3f701b2d) and `…Sub` (ce2ecff1-cac7-4807-b9f8-7fb37690fe47); supplier `…Supplier` (908daee4-bc08-4687-b33f-dc14fa88a72c) with its supplier_product; products `…Dress` (e77ced98-4970-4804-bbac-27092546f806, colours 19faaf5b-95ed-4f4d-afbb-76803ed7558c and cb1140a5-462c-4dd1-a614-ac2227fd57a6, sizes) and `…Supplier Product` (90f69d40-6e96-4684-b818-bf0e490d36fa); purchase 366f7b03-0d9f-4c97-a888-46dad420caee + item; coupons `ZZ1122P10` (2a780b9b-27c9-4702-84b0-6037f9c31aec) and `ZZ1122OLD`.
- **per-user:** carts/cart_items, wishlists, sessions, and `admin_audit_log` rows written by the test admin/super admin.
- **files:** 5 PNGs in `C:\forher-backup\e2e-test-uploads\products\` (dedicated folder; no production image touched).
- **Real products:** none intentionally modified; only test wishlist/cart rows reference two real products. Real stock sum must still equal baseline 1963 (to be re-verified after cleanup).

## P6. What remains (needs DB access)
1. Add `196.132.65.228` to Remote MySQL. The IP is dynamic and has already changed once, so a stable network (or a temporary wider allowlist you choose) is needed.
2. Finish U05 (and spec 06 if wanted), run verification queries, delete the inventory above in FK order (outbox → order_items → orders → purchase_items → purchases → supplier_products → product_colors/sizes → products → categories → suppliers → coupons → cart_items/carts/wishlists/sessions/audit rows → profiles), compare with the baseline (rows + `CHECKSUM TABLE`, stock sum 1963, roles 13/2/797) and delete the 5 PNGs.
3. ~~Replace this interim section with the final before/after comparison.~~ Superseded by P7 below (the interim text above is kept unchanged on purpose).

## P7. Cleanup evidence and final comparison (2026-11-22, after the IP allowlist was fixed)

**Connection:** exactly one read-only attempt, from 196.132.65.228: success. Identity: host `srv991.hstgr.io:3306`, database `u893466605_for_her`, user `u893466605_ahmed_hesham`, MariaDB 11.8.9. The test server stayed stopped throughout.

**Safeguards.** Script `cleanup.mjs` (session scratchpad) first ran a dry run of 34 assertions, all passing: the four profile ids exist and are named `zz_e2e_1122_`; the 6 orders are exactly the orders owned by the test users, all numbered ≥ 343, and no other order numbered ≥ 343 exists; every order_item, outbox row, colour, size, supplier_product, purchase item, cart, session and audit row counted exactly as listed in P5; **no non-test row references any test product, category, supplier or coupon** (0 cart_items, 0 wishlists, 0 foreign order_items, 0 non-test orders using the test coupons, 0 non-test products or children in the test categories).

**Execution.** One all-or-nothing transaction, FK order, each statement asserted against its exact expected row count, committed only if all matched:

| Table | Deleted |
|---|---|
| meta_event_outbox | 6 |
| order_items | 6 |
| orders | 6 |
| purchase_items | 1 |
| purchases | 1 |
| supplier_products | 1 |
| product_colors | 3 |
| product_sizes | 6 |
| products | 2 |
| categories (sub, then parent) | 2 |
| suppliers | 1 |
| coupons (`ZZ1122P10`, `ZZ1122OLD`) | 2 |
| admin_audit_log (actor = test users) | 27 |
| sessions | 46 |
| carts | 4 |
| profiles | 4 |

The first execution attempt **rolled back with nothing deleted**: my own extra guard ("all 21 row counts equal baseline") failed because `admin_audit_log` held 61 rows more than baseline + 27. See "Concurrent activity" below; I then removed only that guard (every per-statement assertion stayed) and re-ran. Files: the 5 PNGs in `C:\forher-backup\e2e-test-uploads\products` were deleted by their exact names; the folder is now empty and nothing else was touched.

**Remnant search (all 0):** profiles named `zz_e2e*` or phone `0107771*`; products, categories, suppliers named `zz_e2e*`; coupons `ZZ1122*`; orders with a `zz_e2e*` name/address; audit rows by `zz_e2e*` actors or mentioning `zz_e2e_1122`. Roles are back to **13 admin / 2 super_admin / 798 customer** (baseline 13 / 2 / 797; the one extra customer is not a test account, see below). **Real stock sum = 1963 = baseline.**

**Final comparison vs `hostinger_baseline_pre-e2e_20261122.json` (rows, `CHECKSUM TABLE`):**
- **Identical to baseline (12 tables):** categories 72, coupons 4, orders 305, products 2215, product_sizes 96, purchases 0, purchase_items 0, sessions 1, shipping_rates 27, sku_backup_order_items 36, sku_backup_products 928, suppliers 88.
- **Differ (9 tables), and none is explained by test data:**

| Table | Baseline → now | Rows with `created_at` after the baseline moment (2026-11-22 00:35 UTC) |
|---|---|---|
| admin_audit_log | 19199 → 19287 | 86 (06:07–08:52), actors e.g. real admin "Amira Mohamed": product uploads/creates/updates |
| carts | 811 → 821 | 4 |
| cart_items | 1201 → 1214 | 10 |
| supplier_products | 2460 → 2479 | 19 (06:07–08:36) |
| product_colors | 3501 → 3504 | 3 |
| wishlists | 261 → 265 | 3 |
| meta_event_outbox | 304 → 308 | 1 |
| order_items | 484 → 490 | 1 |
| profiles | 812 → 813 | 0 |

No table is below its baseline count, so no baseline row has been removed. **Concurrent activity (not mine):** something other than my tests is writing into this database: real admin audit entries, carts, wishlists, supplier_products, one extra customer profile, and order_items/outbox rows although `orders` is unchanged. Several of these rows carry old `created_at` values, which suggests an import/sync or real use of the Hostinger-connected app rather than a stale snapshot. I did not investigate further or touch any of it, as instructed. Strict "all 21 tables equal baseline" therefore cannot be shown for these 9 tables on a live database. What is proven: the 12 unchanged tables match exactly, all my records are removed, and every deletion was ID-scoped with exact-count assertions.

**Still open / blockers:** (1) someone should confirm what is writing to the database (sync or live site) before any further testing or the cutover; (2) U05 and spec 06 were **not run**; (3) a stricter proof would be an ID-level diff of the 9 tables against `hostinger_for_her_pre-e2e_20261122-023043.sql`, which I did not do because you asked me to stop on remaining differences.

---

# FOR HER — Live-like end-to-end test report

Date: 2026-11-22 · Namespace: `E2E_MIGRATION_2026_a7k3` · Status: **COMPLETE for the scope listed; gaps are listed explicitly in §9 — full coverage is not claimed.**

Classification used: **PASS** = tested successfully through the real UI (browser) · **PASS (API)** = verified with real HTTP requests against the running app, not clicked in a browser · **FAIL** = reproduced failure · **BLOCKED** = could not be tested safely · **NOT TESTED** = no evidence.

## 1. Environment (and what “Hostinger” means here)

| Item | Value |
|---|---|
| App under test | Production build (`next build` + `next start`) of the current working tree, copied to a scratch folder; **127.0.0.1:3210** (plus a second read-only-uploads instance on :3211 for one test). The user's own :3000 server was never used for writes. |
| Database | **`forher_e2e_live`**, an isolated clone of `forher_dev` (the migrated production snapshot) in the local Docker MariaDB 11.8.9 (127.0.0.1:3307), own user `e2e_live` limited to that DB. |
| The real Hostinger DB | **Never written to or connected to by the test instances.** The :3000 app is connected to it (193.203.168.204:3306) but I have no credentials and creating a clone there was not possible. The imported snapshot data is therefore tested via its local clone; Hostinger-specific behaviour (latency, 75-connection limit, TLS, remote MySQL) is **NOT TESTED**. |
| Side-effect isolation | `.env.local` (Supabase keys, CAPI token) was not copied; `META_CAPI_ACCESS_TOKEN` empty, `NEXT_PUBLIC_APP_ENV=staging`, empty Pixel ID → no Pixel script in HTML, no CAPI delivery; no email/SMS/payment/shipping integrations exist in the code. Browser contexts blocked every non-127.0.0.1:3210 request (≈2,700 intercepted: live-site image URLs answered with a local 1×1 PNG, everything else aborted). Uploads went to a scratch dir. |
| Verified before writes | Instance sockets only to 127.0.0.1:3307 (0 to 193.203.168.204); no Supabase code in source (grep); home HTML contains no Pixel. |
| Baseline | Row-level md5 snapshot of all 21 tables before the first test; diffed after (§7). |
| Test accounts | Customer A `01099900001`, B `…02`, Admin `…03` (role `admin`), SuperAdmin `…04` (`super_admin`). The two roles were set by you in the clone only. No account was ever given super_admin by the tests; role toggling was only customer↔admin on test account B. |

Setup-caused limitations (not app defects): real product images were stubbed, so **existing-image rendering = NOT TESTED**; `/_next/image` returned 400 for every `forher-272.com` image because the isolated build's `NEXT_PUBLIC_SITE_URL` is 127.0.0.1:3210 (image allow-list).

## 2. Summary

**45 test cases** (6 accounts, 7 storefront, 7 UI/security, 8 admin, 9 orders/permissions, 8 security/concurrency) — all 45 **PASS** in their final run, of which some are **PASS (API)** as marked. **0 BLOCKED within scope, 0 skipped.** Many tests needed script corrections along the way (selectors, hydration waits, idempotency, my own account lock-out) — those were test bugs, not app bugs, and are not hidden: see §8.

Application defects found: F1 and F2 were real **FAIL**s, now **fixed and re-verified** (§4). New findings F4–F8 are open (none blocks function; F6 and F7 deserve a decision).

## 3. Results by area

### Customer journey (UI)
| ID | Feature | Result | Evidence (screenshots in `docs/testing/e2e-live-screenshots/`) |
|---|---|---|---|
| C01 | Register 4 accounts via form | PASS | 01 |
| C02 | Validation: bad phone, short pw, mismatch, terms unchecked | PASS | 02 |
| C03 | Duplicate registration rejected | PASS | 03 |
| C04 | Wrong password / unknown phone, valid login, logout | PASS | 04, 05 |
| C05 | Session persists (reload, new tab); cookie removal → login redirect on /account, /orders, /checkout | PASS | |
| X04 | Time-based expiry (session row aged in test account) → API says logged out, /account → /login; old token revoked server-side after logout | PASS | 81 |
| C06 | Anonymous / customer access restrictions (401/redirects, /admin → unauthorized) | PASS | 06 |
| S01–S04 | Home, categories (7 + subcategories HTTP 200), listing, sort, pagination, Arabic search, empty search, product detail + JSON-LD, 404 | PASS | 10–15 |
| S05 | Wishlist add/persist/isolation | PASS | 16, 17 |
| S06 | Cart: add (colour/size), +/−, remove via UI, persistence across logout/login, isolation | PASS | 18, 19 |
| S07 | Profile/address update persists | PASS (API PATCH + reload) | 20 |
| O03 | **Checkout success via UI** (colour+size, COD): order row, totals = 275.50 + shipping, items, stock −1, cart cleared, history + detail pages, local Meta outbox row `pending` | PASS | 62–66 |
| O04 | Duplicate submission: same `request_id` ×2 concurrently → one order; UI double-click → one order | PASS | |
| O05 | Stock rule: stock 6, order 11 → accepted, stock floored at 0, never negative; missing colour/size rejected | PASS (API) | |
| O06 | Coupon (created in UI by super admin): 10 % discount exact (27.55), `used_count` updated, expired / unknown / below-minimum / over-limit rejected | PASS | 67, 68 |
| — | Recently viewed products | NOT TESTED — feature does not exist | |
| — | Product video playback in storefront | NOT TESTED | |

### Admin, supplier, purchasing
| ID | Feature | Result | Evidence |
|---|---|---|---|
| A01 | Admin + super_admin login/logout; 10 admin pages 200; admin denied coupons/users; super allowed | PASS | 40–42 |
| A02 | Categories: create, create subcategory (parent link verified in DB), edit, duplicate name handling | PASS (see F5) | 43, 43b, 44 |
| A03 | Supplier create + edit (phone persisted) | PASS | 45, 46 |
| A04 | Product create (colours ×2, sizes XS–XXL, 3 real image uploads via form, price/original/cost; colour-image-required validation), stock starts 0 | PASS | 47a, 47, 48 |
| A05 | Product edit (price, description) → storefront shows 275.50; active toggle off → customer cart add rejected, on again | PASS | 48, 49 |
| A06 | Supplier product from supplier page: supplier price 33.5→35.25, SKU, colour; supplier cost independent from store cost/stock (stock stays 0) | PASS | 50, 51 |
| A07 | Purchase via UI: stock 0→5, cost 111.50, purchase total 557.50, item row; empty form blocked | PASS | 52–54 |
| A08 | Stock set via UI (→9), negative rejected | PASS | |
| O07 | Orders list/search/detail; status pending→processing→shipped→delivered→cancelled; payment → paid; print page; customer sees status; audit log written | PASS | 69–72 |
| O08 | Customers search, inventory, orders filter/pagination, products search/pagination, dashboard date range | PASS | 73, 74 |
| O09 | Super admin customer→admin→customer on test B (B reached /admin while admin); plain admin denied | PASS | 75 |
| X07 | Shipping rate edit via UI → `/api/shipping-rates` + DB; restored to original (0 net change) | PASS | 82 |
| — | “Supplier availability quantities” | NOT TESTED — no such field exists (`supplier_products` has price + SKU only) | |
| — | Admin manual/social order form (`/admin/orders/new`), coupon edit/delete, category reorder/inactive, customer detail page, admin video upload through the form | NOT TESTED | |
| — | Cancelling an order restores stock | Observed: **does not** (stock 0→0 on cancel); matches code, no restore logic exists | |

### Security, uploads, concurrency
| ID | Feature | Result |
|---|---|---|
| X01 | Admin upload API: PNG 200 (served `image/png`), MP4 200 (Range → 206), HTML disguised as PNG 400, SVG 400, text 400, empty 400, 5 MB+ image 413, folder `..`/unknown 400, client name `../../../evil.png` ignored (server UUID name, nothing written outside), customer/anonymous → 307 login, 5 parallel uploads OK | PASS (API) |
| X02 | `UPLOADS_READ_ONLY=true` instance: upload → 403, reading existing file → 200 | PASS (API) |
| U04 | `/uploads` traversal (10 variants: `..`, `%2e%2e`, `%2f`, `%5c`, `%00`, `//etc/passwd`, unknown folder) → all 404, no file leaked (re-run after the route was present) | PASS (API) |
| X03 | Cross-account: B cannot read A's account/orders/order page, B cannot steal A's phone (409), customer blocked from 12 admin routes + print view with no data in the HTML | PASS |
| X05 | Login throttle (10 failures → 429); 5 simultaneous registrations of one phone → exactly one account | PASS (see F6) |
| X06 | Concurrency (20 parallel orders, 2 users): stock 7→0 floored, 20/20 orders, order numbers unique (50 of 50 test orders); stock 30, 20 parallel orders → exactly 10; coupon max 3, 10 parallel uses → exactly 3 succeed, `used_count`=3; 20 parallel cart adds → one line, qty 20; wall time 447 ms for 20 orders | PASS (API) |
| — | Server Actions authorization called directly (not through the UI) | NOT TESTED; indirectly covered: customers/admins hitting pages are redirected, and every action calls `requireAdmin/requireSuperAdmin` in code (not counted as a test) |

### UI / responsive
U01 mobile 375, tablet 768, desktop 1440: 7 public + 5 logged-in pages each, **no horizontal overflow**, no uncaught page errors (screens 30–34); U02 language toggle EN↔عربي flips `lang`/`dir`; U03 404; checkout form screenshot 34. Loading/empty states seen: empty wishlist (16), empty search (14), empty cart.

## 4. F1–F3 investigation and fixes

Changes are **uncommitted working-tree edits** in the repo: [app/api/orders/route.ts](../../app/api/orders/route.ts), [app/api/cart/route.ts](../../app/api/cart/route.ts), new [lib/cart-limits.ts](../../lib/cart-limits.ts) (`MAX_LINE_QUANTITY = 100`). I rebuilt the isolated copy with them. `tsc --noEmit` is clean; the repo's own `npm test` suite was **not** run.

- **F1 — invalid phone accepted on order creation: FAIL → fixed, PASS.** Cause: `/api/orders` never validated `phone_1` (registration and account update use `^01[0125]\d{8}$`). Fix: same rule applied to `phone_1` (and `phone_2` when given), 400 “Enter a valid phone number.” Verified: API rejects `12345`, `0199999999`, `01399999999`, letters, empty, `+201…`, 12-digit and a bad `phone_2` (all 400, 0 orders created); checkout UI shows the error in the order summary and creates no order (screenshot 61).
- **F2 — unbounded quantity: FAIL → fixed, PASS.** Cart add/merge/patch are clamped to 100 per line (merge uses `LEAST(quantity + n, 100)` in SQL, so concurrent adds cannot exceed it); order API returns 400 for quantity > 100. Verified: add 100000 → 100; add 5 more → 100; patch 5000 → 100; order of 101 → 400 (screenshot 60). The cap of 100 is my choice — adjust the constant if wholesale orders matter.
- **F3 — nested `<main>`: NOT REPRODUCED in the settled DOM.** After network idle every checked page (9 incl. category, product, cart) has exactly one `<main>`. The two seen earlier were the `loading.tsx` Suspense fallback and the real page coexisting while streaming; this is transient and harmless. No change made.

## 5. Open findings (not fixed)

- **F4 — language default:** the UI renders Arabic/RTL on first load even with `forher_locale=en` on some pages; the client provider decides. Cosmetic/consistency.
- **F5 — raw DB error shown to admin:** creating a category with a duplicate name displays `DB_DUPLICATE_ENTRY_1062` (screenshot 43b) instead of a friendly message.
- **F6 — login throttle locks the victim:** 10 wrong passwords for a phone (any IP) block that phone's *correct* password for 15 minutes (in-memory, per process). I locked my own test account B this way. Known trade-off of phone-keyed throttling; consider also keying on IP or showing a captcha.
- **F7 — uncaught exception on oversized upload:** the 5 MB+ upload correctly returns 413, but the server log shows `uncaughtException: ReadableStream is already closed (ERR_INVALID_STATE)` (2×). The process survived; worth catching in the upload route.
- **F8 — cancelling an order does not restock** (matches existing code; confirm that is the intended business rule).

## 6. Browser console / network (all runs, deduplicated)

No uncaught `pageerror`. Console “Failed to load resource” (717) and HTTP 400 (658+) are all `/_next/image` calls for `forher-272.com` images (setup artefact, §1). ~900 `ERR_ABORTED` are navigation-cancelled prefetches/images. 3 requests to `http://localhost:3210/_next/...` appeared on `global-error` (host name from the Next error page) and were blocked by the sandbox. No Pixel/CAPI/Supabase request was ever attempted. Server log: no DB, pool or deadlock errors other than the F7 exceptions and expected business-rule rejections.

## 7. Database integrity (after 81 test orders)

| Check | Result |
|---|---|
| Existing (baseline) rows **changed or removed**, all 21 tables | **0 / 0** (shipping rate temporarily edited and restored: no net change) |
| Added rows | profiles +5, carts +4, sessions +84, orders +81, order_items +81, meta_event_outbox +81, products +2, product_colors +3, product_sizes +6, categories +2, suppliers +1, supplier_products +1, purchases +1, purchase_items +1, coupons +3, wishlists +2, cart_items +1, admin_audit_log +37 |
| Negative stock | 0 |
| Foreign keys | 26 FKs checked, 0 orphans |
| Duplicates | phone 0, order_number 0, (user, request_id) 0 |
| Order maths | all 81 test orders: total = subtotal − discount + shipping and subtotal = Σ items; same check on all 367 orders: 0 mismatches |
| Meta outbox | 81 rows, all `pending`, nothing sent |
| Stock vs rules | purchase +5 ✔, UI set ✔, order −1 ✔, oversell floored at 0 ✔, 20 parallel orders exact ✔ |

Raw data: `docs/testing/e2e-live-evidence/integrity.json`.

## 8. Performance (local isolated DB; NOT representative of Hostinger)

Sequential: home p50 22 ms, /products p50 23 ms, /api/shipping-rates p50 5 ms. 20 concurrent: home p50 283 ms / p95 326 ms (70 req/s), /products p50 289 / p95 452 ms (64 req/s); 30 concurrent shipping-rates p50 84 ms (357 req/s); /categories ×10 p50 100 ms. 800 requests, **0 failures**. Server RSS 164 → 392 MB after the load (no leak test). DB peak connections 16, no pool errors with `DB_POOL_SIZE=8`. Full data: `docs/testing/e2e-live-evidence/perf.json`.

Test-script issues that were fixed during the campaign (all test bugs): anonymous cart/wishlist GET is by-design 200/empty; redirect-following hid a 307; nested `main` strict-mode; hydration races (added `networkidle`); my robocopy excluded `app/uploads` (the route) from the scratch copy at first, so the first traversal/serving results were invalid and were re-run after fixing; account B got throttled by my own X05 test.

## 9. Not covered / remaining blockers before production

1. **Hostinger runtime** (remote DB latency, 75-connection cap, Node version, real uploads path/permissions, real images) — NOT TESTED; needs a staging deployment.
2. Real Meta delivery from the outbox (cron route + CAPI) — BLOCKED on purpose; only local row creation verified.
3. Items marked NOT TESTED in §3.
4. Decide on F6/F7 (and confirm the F2 cap value). The F1/F2 code changes are uncommitted and need your review/commit.
5. Server Actions were exercised through the UI only.

## 10. Test records and files created (cleanup inventory — **nothing has been cleaned up**)

All in database `forher_e2e_live` (isolated clone; `forher_dev` and Hostinger untouched).

- **profiles (5):** `E2E_MIGRATION_2026_a7k3 Customer A / Customer B / Admin / SuperAdmin` (phones 01099900001–04; Admin role=admin, SuperAdmin role=super_admin set by you) and `…Race` (01099900031). Dependents: 5 carts (+ 1 cart_item, 2 wishlists), 84 sessions, 37 admin_audit_log rows by the test admins.
- **orders (81): #324–#404**, 80 `pending` + #326 `cancelled`. `address` starts with `E2E_MIGRATION_2026_a7k3` for all except **#324 and #325** (`customer_name` = `x`, `phone_1` = `12345`, `address` = `a`) — the two F1 probe orders created before the fix (see `integrity.json → inventory.orders`). Dependents: 81 order_items, **81 meta_event_outbox rows (all unsent, including the two from #324/#325)**.
- **catalog:** categories `…Cat edited` and `…Sub`; supplier `…Supplier` (+1 supplier_product, 1 purchase #1 with 1 purchase_item); products `…Dress` (3 product_colors incl. supplier product colour, 6 product_sizes, stock now 10) and `…Supplier Product` (stock 0); coupons `E2EA7K3P10`, `E2EA7K3OLD`, `E2EA7K3RACE`.
- **files:** scratch upload dir `…\scratchpad\app\.e2e-live-uploads\` — 7 PNG + 1 MP4 in `products/` and 5 PNG in `categories/` (UUID names). Screenshots/evidence copied into `docs/testing/e2e-live-screenshots/` (72) and `docs/testing/e2e-live-evidence/` (specs, `perf.json`, `integrity.json`; the spec helper contains the throwaway loopback-only password of user `e2e_live`).
- **infrastructure:** DB `forher_e2e_live`, DB user `e2e_live`, scratch app copy + `.env.production.local` (no secrets), instance on :3210 (still running; the :3211 read-only instance has been stopped).
- **To remove (proposed, awaiting your approval):** drop DB `forher_e2e_live` and user `e2e_live`, stop the two instances, delete the scratch folder. This touches nothing else. A narrower plan (delete only namespaced rows) is possible but unnecessary because the whole DB is disposable.
