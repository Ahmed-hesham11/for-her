# 01 — Runtime test report (2026-11-21)

**Scope:** local only. Nothing here touched Hostinger, Supabase or any production data, and nothing was committed, pushed or deployed. **Nothing here proves Hostinger behaviour or performance.**

## 1. Environment and isolation
| Item | Value |
|---|---|
| Node / npm | v24.14.1 / 11.11.0 (project target runtime is 22.x) |
| Next.js | 15.5.27 (dev server for the first passes, **production build + `next start` for the final passes**) |
| Database | Docker `forher-mariadb-test`, MariaDB 11.8.9, `127.0.0.1:3307` |
| Data | `forher_runtime_test` = a full copy of `forher_dev` (the 2026-11-20 export, 2148 products / 286 orders / 746 profiles) plus 4 test accounts and the coupon `TESTRUN10`. `forher_dev` itself was never written to. |
| Uploads | a temp folder in the session scratchpad, never the real `/home/u893466605/for-her-uploads` |
| Meta | `NEXT_PUBLIC_APP_ENV=staging` (Pixel ID forced empty ⇒ Pixel and CAPI off), empty token. **No Meta event can be sent.** |
| Network | the browser audit intercepted every non-local request; the only external host it tried to contact was `forher-272.com` (image URLs stored in the data) and none reached the network |
| Production safety finding | the repo's `.env.local` still contains **old Supabase keys, a real `META_CAPI_ACCESS_TOKEN` and the production `NEXT_PUBLIC_SITE_URL`**. It is git-ignored, and the app reads none of the Supabase variables, but a plain `next dev` would load the Meta token. All test servers therefore ran from an **isolated copy of the source with no `.env.local`**, with explicit env overrides. Recommend deleting the Supabase keys from `.env.local` and moving the token out when convenient (needs your decision; not changed). |

The app started and answered HTTP at **http://127.0.0.1:3200 (dev)** and **http://127.0.0.1:3201 (production build)**; both servers are now stopped.

Operational note: another process using the same repo directory (a `next build` and a Playwright `next start -p 3110`, not started by me) overwrote `.next` while my dev server was running, causing spurious 500s. I did not touch those processes; I moved my servers to an isolated source copy.

## 2. Final full run (after all fixes) — exact counts
| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| ESLint | clean — 0 errors, 0 warnings |
| `next build` | success |
| `npm test` (with local MariaDB: unit, integration, HTTP/IDOR/injection, security, perf) | **235 tests / 44 suites: 235 pass, 0 fail, 0 skipped** (was 229; +2 staging-guard tests, +2 regression tests for bugs found here) |
| Playwright E2E (`e2e/`, existing) | **9 / 9 pass** (run before the last edits, which touched only tests/scripts) |
| API audit (`scripts/testing/runtime-audit.mjs`), production build | **200 / 200 pass** (also 200/200 on the dev server) |
| Browser audit (`scripts/testing/ui-audit.mjs`), production build | **128 / 128 pass** (115 page loads × desktop/mobile × role + 13 flow checks); dev server run: 125/128, the 3 differences were dev-server artifacts |
| Imported-data integrity after all tests (`scripts/testing/imported-data-unchanged.sql`) | 0 imported orders/order_items/profiles/coupons/categories/suppliers changed; 2 products differ only because the UI test created *received purchases* for them (stock +5 each, purchase price taken from the latest received purchase = documented behaviour); 0 negative stock; 0 orphaned rows |
| `UPLOADS_READ_ONLY=true` guard (second server instance) | admin upload → **403**, no directory created |

## 3. Database operations verified (real MariaDB, through the running app)
- **SELECT/INSERT/UPDATE/DELETE:** registration, cart, wishlist, orders, purchases, coupon create+delete, category/supplier/product create+edit.
- **Transactions + row locking:** 20 parallel checkouts → 20/20 succeeded, stock decreased by exactly 20, no negative stock; 6 parallel identical submissions (same `request_id`) → exactly 1 order; 5 parallel registrations with the same phone → exactly 1 account, 4 × 409.
- **Rollback / no partial writes:** every rejected order variant (empty cart, bad quantity, bad payment method, bad governorate, missing colour, invalid coupon) created zero order rows and changed no stock or coupon counter.
- **Constraints:** unique phone (409), FK on wishlist product (now 400), 26 FKs present.
- **Connection release:** pool size 8; during 200 requests at 25 in flight the database saw at most 9 connections (8 + my probe), and still 9 twelve seconds after the load — no leak.
- **Arabic + emoji:** product/category/supplier/customer names and addresses written and read back through the UI and API.
- **Idempotency, coupon counting, stock decrement** all verified (doc 04).

## 4. Performance (local, production build, one warm process)
Raw numbers: `_perf-results.json`. **Local only — not a Hostinger prediction.**
| Request | median | p95 | SQL queries / request |
|---|---|---|---|
| Home | 23 ms | 40 ms | 0 (served from the app's cache) |
| Product listing / page 2 | 24 / 26 ms | 32 / 33 ms | 0 (cached) |
| Product detail | 15 ms | 23 ms | 0 (cached) |
| Arabic search | 22 ms | 24 ms | 0 (cached) |
| Categories | 16 ms | 17 ms | 0 |
| Shipping-rates API | 6 ms | 7 ms | 0 |
| Login API | 16 ms | 18 ms | 1 (test accounts use bcrypt cost 6; real hashes were made at a higher cost, so real logins will be slower) |
| Cart API / quote API | 9 / 9 ms | 10 / 11 ms | 2 / 2 |
| Admin dashboard | 36 ms | 46 ms | 1 (cached) |
| Admin products / orders / inventory | 24 / 33 / 33 ms | 27 / 33 / 38 ms | 4 / 5 / 3 |
| Checkout (create order) | 41 ms | 46 ms | transaction |

- **Concurrency:** 200 requests, 25 in flight, mixed catalog pages → 200 OK, 0 failed, 78 req/s, median 333 ms, p95 534 ms, max 616 ms.
- **Server memory:** 182 MB resident after the whole run. No unhandled rejections or errors in the server log.
- **No N+1 pattern:** per-request query counts are small and constant (≤ 5), independent of list length. The `slow_queries` counter stayed 0 (MariaDB's default threshold is 10 s, so this only rules out very slow queries; the app has its own per-query timeout).
- Not measured: cold start, cache-miss latency on Hostinger, remote-DB round-trip time (the real database is on `srv991.hstgr.io`; a remote round-trip per query will dominate cold requests).

## 5. What was not tested (and why)
- Real product images displayed in a browser: **BLOCKED** (would contact production).
- Customer pages in Arabic/RTL locale in a browser: **NOT TESTED** (admin RTL and Arabic data were exercised).
- Real Meta Pixel/CAPI delivery: **NOT TESTED by design**; only the authorization and the disabled path.
- Card payments: the API accepts `payment_method: "card"` as a value but no payment provider is integrated (Cash on Delivery is the implemented path). **NOT IMPLEMENTED** as an online payment.
- Email/SMS: no such feature exists in the code (NOT IMPLEMENTED).
- Hostinger runtime behaviour of any kind: **NOT TESTED** (see deployment docs).

## 6. Files added by this testing phase
`scripts/testing/{prepare-runtime-db.mjs, runtime-audit.mjs, ui-audit.mjs, perf-audit.mjs, imported-data-unchanged.sql}`, `scripts/migration/compare-local.mjs`, `tests/staging-guards.test.ts`, regression tests appended to `tests/api-http.test.ts`, `docs/testing/*`. Application code changes: `app/api/account/route.ts`, `app/api/wishlist/route.ts` (bugs, see 05) and the opt-in `UPLOADS_READ_ONLY` / `NEXT_PUBLIC_APP_ENV` guards.
