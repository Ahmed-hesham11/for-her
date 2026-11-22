# 05 — Bugs and fixes (2026-11-21)

> **Update:** see `06-final-open-issues-review.md`. After this report: O2 (upload content check) was **fixed**; a new **High** finding was added and fixed in the test harness (test servers could load the real Meta token from `.env.local` and send real Purchase events; owner must check Meta Events Manager); O1, O6, O8 and the Git-branch and `.env.local` items were investigated there.

Nothing committed. Each fix is the smallest change, has a regression test, and was re-tested through the affected workflow.

## Bugs fixed
### B1 — `PATCH /api/account` silently blanked the profile (MEDIUM, data-loss/lockout)
- **Symptom:** a request with malformed JSON, a non-object body, or missing/wrong-typed fields returned **200** and overwrote `full_name`, `phone_1`, address etc. with empty strings. `phone_1` is the login identifier, so the customer could lock themselves out (and a stray request could blank a real customer).
- **Root cause:** every field defaulted to `""` and was written without validation.
- **Fix:** `app/api/account/route.ts` — return **400** unless `full_name` and `phone_1` are non-empty strings (the account form already marks both as required, so no legitimate flow changes). Phone normalisation and the duplicate-phone 409 are unchanged.
- **Regression test:** `tests/api-http.test.ts` → "/api/account PATCH rejects missing/empty name or phone and leaves the profile untouched".
- **Was it in the Supabase version too?** Almost certainly the same logic (the code was ported 1:1); not verified against the old deployment.

### B2 — `POST /api/wishlist` returned 500 for a bad or nonexistent product id (LOW)
- **Symptom:** malformed id → 500 "Unable to add…"; valid-format but nonexistent id → 500 (foreign-key error).
- **Fix:** `app/api/wishlist/route.ts` — 400 for malformed id, 400 for a product that does not exist; DB errors still surface as 500. Idempotent duplicate add unchanged.
- **Regression tests:** `tests/api-http.test.ts` "/api/wishlist POST: malformed or nonexistent product id is a 400"; one old assertion that encoded the defect (`'; DROP TABLE wishlists;--` → 500) now expects 400.

### B3 — Staging/test safety gaps found while auditing (hardening, opt-in)
- A build without `NEXT_PUBLIC_META_PIXEL_ID` **falls back to the real production Pixel ID** hard-coded in `lib/meta-pixel.ts`, and `.env.local` contains a real CAPI token. Added `NEXT_PUBLIC_APP_ENV=staging` (forces an empty ID ⇒ Pixel and CAPI off) and `UPLOADS_READ_ONLY=true` (refuses uploads and file deletion). Both are inert unless set; production behaviour is unchanged. Tests: `tests/staging-guards.test.ts`; runtime check: read-only instance returned 403.

## Bugs / observations still OPEN
| # | Finding | Severity | Pre-existing? | Recommendation |
|---|---|---|---|---|
| O1 | Unknown URLs (`/no-such-page`, unknown product/category/order id) return **HTTP 200** with the 404 page and `noindex` (soft-404), also in production mode | Low (SEO) | Yes — streaming `loading.tsx` files and the slug page are unchanged vs HEAD | leave; fix separately if SEO matters |
| O2 | **FIXED (see 06 §2)** — was: `/api/admin/upload` checked only the declared Content-Type and file extension, not the file's bytes; a text file labelled `image/png` is stored as `.png` (served with `nosniff`, SVG is not accepted) | Low (admin-only) | Yes | optional magic-byte check later |
| O3 | **Product, category and supplier delete do not exist** in the admin UI (only coupon delete) | Info | Yes (identical at HEAD) | feature request, not a bug |
| O4 | Ordering out-of-stock products is accepted and stock floors at 0 (overselling possible); `quote` does not check stock | Business rule | Yes, documented in code | confirm with the business that this is wanted |
| O5 | Login throttle is in-memory per process (10 failures / 15 min); with N processes the limit is 10×N and it resets on restart | Low | Yes (documented in code) | acceptable; note for hosting |
| O6 | `/accessories` and `/bags` show **no products** on the imported data (categories are named "Accessories " / "Accessories" / "Bag" / "Bags"; products sit in "Accessories " and "Bag"). `lib/storefront-data.ts` and the page are unchanged vs HEAD | Data/UX | Yes | business decision about category names; not touched (instruction: do not normalise data) |
| O7 | `.env.local` holds old Supabase keys, a real CAPI token and the production site URL | Housekeeping | — | remove the unused Supabase keys; keep secrets only in hPanel |
| O8 | `/admin/shipping` is open to plain admins (not super-admin-only) | Info | Yes (same at HEAD) | confirm intended |
| O9 | Real product images and the Arabic (RTL) storefront locale were not verified in a browser | Gap | — | do a manual look on the first deployment |

## Test-harness corrections (not app bugs, recorded for honesty)
First runs reported failures that turned out to be test errors: leak-scan regex matching `order_id`, Next streaming redirects/404s as HTTP 200 (so role checks must read the body marker), `fetch` normalising `../`, selectors hitting the header search box, hydration check matching a product named "Hydration", and a dev-server crash caused by another process rebuilding `.next`. The corrected audits pass on the production build.
