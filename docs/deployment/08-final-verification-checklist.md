# 08 — Final verification checklist and GO / NO-GO

Date: 2026-11-20. Status words: **LOCALLY VERIFIED** (executed on this PC, Docker MariaDB 11.8.9) · **HOSTINGER VERIFIED** · **PENDING MANUAL ACTION** · **BLOCKED** · **REQUIRES APPROVAL**. Nothing is HOSTINGER VERIFIED yet.

## A. Executed results (final tree, 2026-11-20)
| Check | Result |
|---|---|
| TypeScript `tsc --noEmit` | clean — LOCALLY VERIFIED |
| ESLint | 0 errors, 0 warnings — LOCALLY VERIFIED |
| `next build` | succeeds — LOCALLY VERIFIED |
| `npm test` with all triggers (db layer, services, concurrency, API/auth/IDOR/security over real HTTP, Meta outbox, perf, static guards) | **229 run, 229 pass, 0 fail, 0 skipped** |
| `npm test` with `TEST_NO_TRIGGERS=1` (schema 001 only, as on a host without trigger rights) | **229 run, 228 pass, 0 fail, 1 skipped** (trigger-only assertion) |
| Playwright E2E, with triggers | **9 / 9 pass** |
| Playwright E2E, without triggers | **9 / 9 pass** |
| Schema 001 loaded by an unprivileged user on a binary-logging MariaDB 11.8.9 | 21 tables, 26 FKs, 0 triggers — LOCALLY VERIFIED |
| `CREATE TRIGGER` on that server | rejected, error 1419 (reason for making triggers optional) |
| App pool on that server (`pool-check.ts`) | READ-COMMITTED, strict mode, UTC applied |
| `hostinger-probe.mjs` against that server (incl. `--ddl-probe`) | works; refuses `--ddl-probe` without `--expect-scratch-db` |
| `import-production.mjs` (throw-away DBs) | plan / rehearse / execute / 7 guard aborts / forced-failure rollback — see 05 §4 |
| `image-audit.mjs` | 13,235 references, 12,903 distinct, 0 outside the production origin; file comparison tested on synthetic files only |
Not run: anything against Hostinger, Supabase production, the live site, or the real uploads folder.
Local performance numbers (60 concurrent requests all OK, ~1.4 s) are not predictive for Hostinger.

## B. Staging checklist — to be ticked when run against the Hostinger DB (Stage 1) or app (Stage 2)
Mark each: ✅ pass / ❌ fail + note. Status of every row today: **PENDING MANUAL ACTION**.
| # | Check | Stage |
|---|---|---|
| 1 | App starts (`npm start` / Hostinger build log shows no errors) | 1, 2 |
| 2 | `pool-check.ts` → `POOL OK` (DB connect, READ COMMITTED, strict, UTC) | 1 |
| 3 | `hostinger-probe.mjs` → no FAIL | 1 |
| 4 | Import rehearsal OK, then execute OK, counts/sums/orphans match | 1 |
| 5 | Registration + login + logout; session persists across pages; expiry (clear cookie → login page) | 1, 2 |
| 6 | Home, categories, product list/detail, Arabic + emoji product names render | 1, 2 |
| 7 | Search, filters, sorting, pagination | 1, 2 |
| 8 | Product images display (existing `https://forher-272.com/uploads/...` URLs) | 1, 2 |
| 9 | New upload in staging works and lands in the **staging** folder only | 1, 2 |
| 10 | Cart add/update/remove, wishlist | 1, 2 |
| 11 | Checkout (Cash on Delivery), order created, totals exact, stock decremented, never below 0 | 1, 2 |
| 12 | Duplicate checkout click creates one order | 1, 2 |
| 13 | Coupon valid/invalid/limit | 1, 2 |
| 14 | Order history/details only for the owner; another customer's order URL denied | 1, 2 |
| 15 | Admin login, dashboard numbers equal the Supabase admin's for the same data | 1, 2 |
| 16 | Admin: products, categories, suppliers, customers, orders, status change, inventory, purchases | 1, 2 |
| 17 | Admin vs super_admin permissions (users page / role changes / coupons) | 1, 2 |
| 18 | Customer cannot open `/admin`; forged headers ignored | 1, 2 |
| 19 | No network call to `supabase.co` (browser devtools network tab shows none) | 1, 2 |
| 20 | No unexpected 500s; app/hPanel logs contain no password/secret/connection string | 1, 2 |
| 21 | Meta: pixel absent (empty ID), no CAPI call, outbox row created for the test order and stays pending | 1, 2 |
| 22 | Restart/redeploy: app comes back, sessions still valid, data intact | 2 |
| 23 | Cache: an admin edit (product name/price) shows on the storefront within the cache TTL (`lib/memo-cache.ts` unchanged) | 1, 2 |
| 24 | Connection count in phpMyAdmin stays well below 75 under a few parallel page loads | 1, 2 |
Automated equivalents of rows 5–14, 17–18, 21, 23 passed **locally** (section A); that does not replace running them on Hostinger.

## C. Production smoke test (after the switch — see 06 §4.4)
Home · Arabic/emoji product · old image URL · customer login · cart · one test order (then cancelled/removed) · admin login + dashboard · test-product image upload and delete (03 §2) · cron endpoint with bearer secret · no 5xx in logs · connections < 75.

## D. Manual actions required from you (nothing is done for you)
| Where | Action | Status |
|---|---|---|
| hPanel → Websites → site | confirm it shows a Node.js app, its Node version, branch, plan name; confirm Node **22** can be selected | PENDING |
| hPanel → Databases | note the DB **host and port** for the app (`localhost`?) and for Remote MySQL; add **your IP** to Remote MySQL | PENDING, REQUIRES APPROVAL |
| PC | provide the DB password to the tools via your own shell (never in chat); Docker + `.env.migration` for the Supabase export | PENDING |
| hPanel → File Manager | check the uploads folder path/location (03 §2 #1–2) and download a zip for the audit (03 §3) | PENDING |
| Git | approve creating branch `mariadb-migration` and committing the working-tree changes there (nothing is committed yet) | REQUIRES APPROVAL |
| hPanel | optional: second Node app / subdomain for Stage 2 (adds a DNS record — you decide) | REQUIRES APPROVAL |
| Decisions | import or skip `sessions` (05 §3); freeze method (06 §2); window | REQUIRES APPROVAL |

## E. Configuration fields you must supply (as values in your own shell/hPanel, not in chat)
`DATABASE_URL` host · port · (user `u893466605_ahmed_hesham`, database `u893466605_for_her` already known) · password; `NEXT_PUBLIC_SITE_URL` and `UPLOAD_DIR` exactly as production uses today; Supabase read-only credentials already in `.env.migration` for the export.

## F. Remaining blockers / risks
1. Hostinger Node runtime, session-setting acceptance, DB host/port, privileges, uploads write permission: all **UNVERIFIED** (BLOCKED until Stage 1/2).
2. Triggers likely unavailable on the host: handled in code, tested locally both ways.
3. No reverse sync; rollback after real orders is manual (07 §B).
4. Old app cannot be put in maintenance mode without redeploying it (06 §2).
5. Login throttle is per-process (01 §6). No CSRF tokens beyond SameSite + origin checks and JSON content-type; upload content is validated by MIME/extension, not content sniffing.
6. Image files on the Hostinger disk never inspected.
7. Meta CAPI only tested against fakes.

## G. Decisions
| Decision | Result | Reason |
|---|---|---|
| **GO for staging Stage 0 (local)** | already done | — |
| **GO for Stage 1** (Hostinger DB probe, schema load, rehearsal and staging load from your PC) | **GO, once you approve and supply access** (D) | tools tested locally; live site cannot be affected (it does not use this DB); nothing destructive; every write step is gated |
| **GO for Stage 2** (Hostinger-hosted staging app) | **NO-GO / undetermined** | unknown whether the plan allows a second app; needs a subdomain (DNS record) decision |
| **GO for production cutover** | **NO-GO** | Hostinger compatibility unverified, no staging run on Hostinger, uploads audit not done, fresh export/freeze not agreed, nothing committed to a branch, no approval given |
