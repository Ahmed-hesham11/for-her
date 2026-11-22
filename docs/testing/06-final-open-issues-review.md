# 06 — Final open-issues review (2026-11-21)

Scope: the open items in `05-bugs-and-fixes.md`, plus one new critical finding. Local and isolated only: no Hostinger or Supabase connection, no production data, no deploy, commit, push or merge. No branch switch, reset or stash. No credential was printed, deleted or rotated. No business logic was changed.

## Summary
| # | Issue | Severity | Action taken | Owner approval needed |
|---|---|---|---|---|
| **0** | **NEW: test runs sent a real Meta `Purchase` event** (token from `.env.local` reached test servers) | **High** (side effect on live ad data) | **Fixed in the test harness** + guard test; owner must check Meta Events Manager | Yes — decide what to do about already-sent events |
| 1 | Soft-404 (HTTP 200 for unknown URLs) | Low (SEO) | Root cause proven; fix **proposed, not applied** | Yes (routing change) |
| 2 | Upload accepts non-media bytes | Low | **Implemented** byte-signature check + tests | No (safe technical fix) |
| 3 | `/accessories`, `/bags` empty; `/jewelry` shows everything | Low–Medium (SEO/UX) | Cause found (category data vs exact-name code); **no change** | Yes (business decision) |
| 4 | `/admin/shipping` open to plain admins | Info | Confirmed intended by the nav config; **no change** | Only if you want it restricted |
| 5 | Overselling / zero-stock ordering | Business rule | Explained; **no change** | Yes, for any change |
| 6 | Unexpected Git branch | Info | Evidence collected; **nothing touched** | No |
| 7 | `.env.local` and old Supabase / Meta secrets | Medium (hygiene) | Audited; **nothing changed** | Yes (delete/rotate decisions) |

## Final test results after the changes in this review
- `tsc --noEmit` clean · ESLint 0 errors, 0 warnings · `next build` OK
- `npm test` (with local MariaDB): **241 tests / 44 suites, 241 pass, 0 fail, 0 skipped** (was 235; +3 upload-signature unit tests, +1 upload HTTP regression, +2 test-isolation guards)
- Playwright E2E: **9 / 9 pass**
- After this run the E2E database's Meta outbox row shows **0 sent, 0 attempted** (it was "sent" before the fix).
- A final `tsc` after the last test-file edit: clean; the three affected test files re-ran green (36 / 36).

---

## 0. NEW — Test runs could send real Meta events (High; fixed in tests)
**Findings**
- `next start` / `next dev` load `.env.local` from the project folder. That file holds the **real `META_CAPI_ACCESS_TOKEN`**, and `NEXT_PUBLIC_META_PIXEL_ID` falls back to the real Pixel ID in code (`lib/meta-pixel.ts:10`). The servers started by the test harnesses did not override the token, so `isMetaConfigured()` (`lib/meta-capi.ts:45`) was true and orders created by tests were delivered by `sendMetaEvent` (`lib/meta-capi.ts:115`) to `graph.facebook.com`.
- **Proof:** `forher_e2e_test.meta_event_outbox` held one `Purchase` row for the E2E order "E2E Shopper", 110.00 EGP, `status = sent`, `attempts = 1`, `last_error = NULL`, sent 2026-11-21 13:08:32 UTC. A row can only be `sent` after Meta answered HTTP 2xx. So **at least one fake Purchase went to the production Pixel from my E2E run.** The test databases are reset at the start of every run, so earlier runs (today's other runs, previous sessions, and the `api-http` suite, which also places orders) cannot be counted; they probably sent events too.
- Not affected: all my API/UI/performance audits (isolated copy of the source, no `.env.local`, explicit empty token). Their 67 new outbox rows were never sent (285 sent = only the imported history).
- Verified mechanism (lengths only, no values): with the variable absent the loader gives the 206-character real token; with the variable set to the empty string it stays empty.

**Evidence:** `tests/api-http.test.ts:72`, `tests/performance.test.ts:52`, `playwright.config.ts:21` (spawn env had no token override); `scripts/run-all-checks.sh` (did not blank it).
**Fix applied (tests/scripts only):** `META_CAPI_ACCESS_TOKEN: ""` and `META_CAPI_TEST_EVENT_CODE: ""` in all three spawn environments, `export META_CAPI_ACCESS_TOKEN=""` in `run-all-checks.sh`, and `tests/test-isolation.test.ts` fails if any harness stops doing so. Verified: a full run afterwards sent nothing.
**Recommended owner actions (approval needed):**
1. In Meta Events Manager → Pixel `1584150296802427` → Overview/Diagnostics, look for **server** `Purchase` events with value 110 EGP (and other small test values) on 2026-11-20/21 and on earlier migration-testing days. Meta cannot delete events; they can be excluded from reports and the ad-optimization impact is negligible for a handful of events, but you should know.
2. Decide whether to rotate the CAPI token. The token was only sent to Meta's own API, never exposed elsewhere, so rotation is optional.
3. Optional hardening (changes app behaviour, so not applied): make CAPI sending opt-in with an explicit `META_CAPI_ENABLED=true` in hPanel, so a stray token can never send from a dev or test machine.

## 1. Soft-404 behaviour (Low, SEO)
**Findings:** `/no-such-page`, an unknown product/category id and a non-owned order id all return HTTP **200** showing the 404 page (with a `noindex` robots meta). Same for Googlebot and bingbot user agents, in production mode.
**Root cause (reproduced in an isolated copy):** any route with a `loading.tsx` creates a Suspense boundary, so Next flushes the HTTP status line before the page runs; a `notFound()` thrown inside is then too late to change the status. Controlled experiment: a page that calls `notFound()` → **404**; same page with `loading.tsx` → **200**; the same check done in a *segment layout above* the `loading.tsx` → **404** for a bad id and **200** for a good id.
**Evidence:** 11 `loading.tsx` files — `app/[slug]/`, `app/product/[id]/`, `app/categories/`, `app/categories/[slug]/`, `app/categories/[slug]/[subSlug]/`, `app/orders/`, `app/orders/[id]/`, `app/account/`, `app/cart/`, `app/products/`, `app/admin/(dashboard)/`; `notFound()` calls at `app/[slug]/page.tsx:48`, `app/product/[id]/page.tsx:35`, `app/categories/[slug]/page.tsx:33`, `app/categories/[slug]/[subSlug]/page.tsx:20,25`, `app/orders/[id]/page.tsx:51`. All of these files are unchanged since the pre-migration commit `bcd40e5`, so **not a migration regression** and the live site behaves the same.
**Proposed safe fix (not applied):** add a small `layout.tsx` next to each public dynamic page that does only the existence check and calls `notFound()` (layouts sit outside the segment's `loading.tsx` boundary):
```tsx
// app/product/[id]/layout.tsx
export default async function Layout({ children, params }) {
  const { id } = await params;
  if (!(await productExists(id))) notFound();   // uses the same cached lookup the page already uses
  return children;
}
```
Do it for `[slug]` (static route table, no DB), `product/[id]`, `categories/[slug]`, `categories/[slug]/[subSlug]`. Skip `orders/[id]` and admin (already `noindex`/behind login). Cost: one extra cached lookup per page view; no UI change.
**Severity:** Low. Google normally recognises soft-404 pages from their content, and the 404 page carries `noindex`. **Owner approval: yes** (routing structure change; needs a staging-like check of cache behaviour).

## 2. Upload content validation (Low; IMPLEMENTED)
**Findings:** `POST /api/admin/upload` trusted the client's `Content-Type` and file name; a text/HTML/PHP/SVG file labelled `image/png` was stored as `.png`. Mitigations already present: admin-only, random UUID file names, extension allow-list, `X-Content-Type-Options: nosniff`, SVG never served as SVG.
**Change:** `lib/uploads.ts:30-56` — `sniffMedia()` recognises JPEG, PNG, GIF, WebP, AVIF/HEIC (ftyp brands), MP4/M4V/MOV (ftyp or legacy QuickTime atoms), WebM; `app/api/admin/upload/route.ts:56-98` — a pass-through stream stage checks the first 16 bytes against the declared kind (image vs video) before the data is kept; a mismatch returns **400** and the half-written file is deleted (existing cleanup path).
**No change for valid uploads:** a valid file passes byte-identical; a name/type mismatch of the *same kind* (e.g. a JPEG named `.png`) is still accepted as before; HEIC photos (accepted before) still pass; slow 1-byte-chunk streams are judged on the same bytes. Newly rejected: text, HTML, SVG, scripts, executables, archives, PDFs, empty bodies, and an image sent as video (or the reverse).
**Tests:** `tests/upload-sniff.test.ts` (3), HTTP regression in `tests/api-http.test.ts` ("checks the file's real bytes…": 6 fake types rejected + empty body, no file left behind, 9 real file families accepted, 1-byte-chunk stream accepted). Previous browser test (real PNG through the admin form) unchanged and passing.
**Limits:** it checks the file header, not the whole file; a valid header with malicious trailing data is not detected (not a risk for files served as images with `nosniff`). Re-encoding images server-side would be a larger feature. **Owner approval: not needed** (hardening only).

## 3. `/accessories` and `/bags` show no products (Low–Medium)
**Findings: category-data mismatch interacting with unchanged code — not a migration or code regression.**
- `app/[slug]/page.tsx:123-124`: for `jewelry`, `accessories`, `bags` the page shows only products whose category **name equals** the category found by slug; if no category has that slug it falls through to `return products;` (`:143`) = the whole catalogue.
- Slug rule: `lib/storefront-data-server.ts:52` = lower-case name with spaces → `-`; product match: `lib/storefront-data.ts:78`.
- Data (read-only query on the local import): top-level `Accessories` has **0** products of its own (they sit in its 9 sub-categories: Necklace 61, Jewellery sets 92, Earrings 18, Bracelet 17, Ring 33, Hand Chain 12, Ankle Bracelet 3, Bangles 1; `Bags` is one of those children with 0). `Accessories ` (trailing space) is a child of `Shein fawry ` and holds 1 product; the 8 bags are in `Bag` under `Shein fawry `. No category named `jewelry` exists.
- Result: `/accessories` and `/bags` → empty; `/jewelry` → **all 2,148 products** (4,919 product links in the HTML). `app/sitemap.ts:7` lists all three, so they are submitted to search engines. `page.tsx`, `storefront-data.ts` and `sitemap.ts` are unchanged vs HEAD, and the data is the live data, so the live site shows the same. The header menu does not link to them (only Home, Categories, Offers, Contact Us), so customers rarely reach them.
**Recommended action (business decision; nothing changed, no imported data touched):** (a) remove `/jewelry`, `/accessories`, `/bags` from the sitemap and let them 404, or (b) make "category" routes include child categories, using the existing `resolveCategoryProductNames` helper that the rest of the storefront already uses, or (c) rename/merge categories in the admin (your data). Option (b) is a small code change but alters what these pages show, so it needs your approval. **Owner approval: yes.**

## 4. `/admin/shipping` permissions (Info; no change)
**Findings:** intended by the code. The sidebar config marks only the dashboard, users and coupons as `superAdminOnly` (`components/admin/admin-nav-items.tsx:24,29,33`); **shipping (`:34`) is not**, so plain admins see it. The page has no extra check and the action uses `requireAdmin()` (`lib/admin/actions.ts:349`). Identical at HEAD. Related facts: a plain admin opening `/admin` is redirected to Orders and sees no revenue KPIs (`app/admin/(dashboard)/page.tsx:22-28`); coupons and users are enforced with `requireSuperAdmin` on the pages and actions.
**Impact of the current rule:** a plain admin can change the shipping fee and active state per governorate, which directly changes what customers are charged at checkout (the server re-prices every order from `shipping_rates`). It cannot see revenue or manage users/coupons.
**If you want it super-admin-only:** add `superAdminOnly: true` to the nav item, `requireSuperAdmin()` in `app/admin/(dashboard)/shipping/page.tsx`, and `requireSuperAdmin()` in `updateShippingRatesAction` (3 one-line edits + a test). Effect: plain admins lose access to fee editing; no data changes. **Owner approval: only if you want the change.**

## 5. Overselling / zero-stock ordering (Business rule; no change)
**Findings:** ordering never checks stock. Order creation locks the product rows and then runs `UPDATE products SET stock_quantity = GREATEST(stock_quantity - ?, 0)` (`lib/services/orders.ts:253-254`, comment "Ordering when out of stock is allowed by design"); the optional triggers also clamp stock at 0 (`db/mariadb/002_triggers.sql`). `/api/orders/quote` does not check stock either. Tested: 6 simultaneous buyers for stock 3 → 6 orders accepted, stock ends at 0, never negative, no lost updates; 20 parallel checkouts decremented stock by exactly 20.
**Business context (evidence in data and history):** **2,035 of 2,148 active products have stock 0** in the imported data, and 251 existing orders contain products that now sit at 0. Commits `6a70d3f` ("always report products as InStock"), `7fe414e` ("Order Anytime availability") and `040a7f4` ("show zero stock as available and clamp stock at zero") show this is a deliberate made-to-order / on-demand model, not an oversight.
**Implications:** (+) no lost sales from stale stock numbers; (−) nothing stops selling a product you cannot get; the stock column is informational for most products; "low stock" reports will flag most of the catalogue; stock is shown as a floor-at-zero number so over-sales are invisible in inventory. A customer-facing promise (delivery time) is the only safeguard.
**If you ever want a limit:** options are per-product "track stock" flag (on-demand vs tracked), or a global rule. Either changes order acceptance and must be designed with you. **Owner approval: yes, for any change.**

## 6. Unexpected Git branch (Info; nothing touched)
- **Current branch:** `migration/mariadb-final-validation`. **HEAD commit:** `bcd40e5` (same as `main` and `origin/main`). The branch exists **only locally** (no `origin/migration/...`).
- **`git reflog` (only branch-related entry):** `bcd40e5 HEAD@{2026-11-21 13:49:24 +0200}: checkout: moving from main to migration/mariadb-final-validation`. Before it, the last entry is the commit `bcd40e5` on 2026-11-19. No commits, resets, merges or stashes since.
- **Working tree:** 104 changed/untracked paths (the whole migration), all uncommitted; they were carried over by the checkout. Nothing is staged for commit that I know of; I did not stage, stash or discard anything.
- **When/how:** a `git checkout -b`-style switch at 13:49:24 local on 2026-11-21, during this working session, **not issued by me** (none of my commands ran `git checkout`/`switch`). The git log does not record who ran it. Circumstantial evidence of other activity in the same folder: a `next build` (started 13:58) and a Playwright run (started 14:17) that I did not start, and the branch name matches the "prepare a dedicated migration branch" step in the earlier plan. It was most likely you or another editor/agent session on this machine.
- **Safety assessment:** good. Hostinger deploys `main`; this branch is unpublished, so working here cannot trigger a deploy. `main` is untouched at `bcd40e5`.
- **Recommended action:** keep working on this branch; do not push it to the Hostinger-connected branch without the approved cutover procedure. **Owner approval: none needed; just confirm the branch was yours.**

## 7. `.env.local` handling (Medium hygiene; nothing changed)
Values were never printed; only names, lengths and counts were inspected.
- **`.env.local`** (last modified 2026-10-30, so it predates the migration) contains 5 variables: `NEXT_PUBLIC_SUPABASE_URL` (40 chars), `NEXT_PUBLIC_SUPABASE_ANON_KEY` (46), `SUPABASE_SERVICE_ROLE_KEY` (41), `NEXT_PUBLIC_SITE_URL` (22, the production site URL), **`META_CAPI_ACCESS_TOKEN` (206 chars, real)**. The three Supabase variables are **obsolete**: the migrated app reads none of them (`tests/no-supabase.test.ts` enforces that). `SUPABASE_SERVICE_ROLE_KEY` is full-power database access to the still-live Supabase project.
- **`.env.migration`** (modified 2026-11-20 03:15): `PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PGSSLMODE` for the Supabase export.
- **Tracked/leaked?** Both files are untracked and ignored (`.gitignore:34` `.env*`; only `.env.example` is tracked). Value-based search: the Meta token, the Supabase service key and the Postgres password appear in **0 tracked files, 0 commits in the whole history (`git log --all -S`), 0 other files on disk, 0 files of the built client bundle, 0 test/audit logs and server logs from this session**. The built bundle also contains no `NEXT_PUBLIC_SUPABASE` string.
- **Real risks found:** (1) the test-suite leak in item 0 (fixed); (2) any `next dev` / `next start` run from this folder loads the real token and the production site URL, so a developer machine can send real events; (3) a live-capable Supabase service key sits in a plaintext file although it is no longer used by the app.
- **Recommended actions (all need your approval; I did not delete or rotate anything):**
  1. Remove the three Supabase variables from `.env.local` **after the rollback window**, because the old pre-migration build needs them in *hPanel*, not in this local file. Keep your own copy in a password manager.
  2. Remove the Meta token from `.env.local` (production reads it from hPanel) or move it to a file that is not loaded by default.
  3. Rotate the Supabase database password / service key and the Postgres password after the migration is complete and Supabase is retired.
  4. Optionally adopt the opt-in `META_CAPI_ENABLED` flag from item 0.

## Files changed in this review
`lib/uploads.ts`, `app/api/admin/upload/route.ts` (upload signature check); `tests/upload-sniff.test.ts` (new), `tests/test-isolation.test.ts` (new), `tests/api-http.test.ts`, `tests/performance.test.ts`, `playwright.config.ts`, `scripts/run-all-checks.sh` (Meta-token isolation + upload regression tests); `docs/testing/04-business-workflows.md` (corrected one role sentence), this document. Nothing deleted; nothing committed; no branch change; no `.env*` file touched.
