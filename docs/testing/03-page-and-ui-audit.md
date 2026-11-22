# 03 — Page and UI audit

Date: 2026-11-21. Tool: `scripts/testing/ui-audit.mjs` (Chromium via Playwright). Run against the **production build** (port 3201). The same audit on the dev server (port 3200) passed 125/128; the 3 differences were dev-server artifacts (an `innerText` error from Next dev tooling and a dev-chunk `ERR_CONNECTION_RESET`; the add-to-cart item was a script timing issue) and all three pass on the production build. Raw results: `_ui-results-prod.json`.

**Totals: 128 checks, 128 PASS, 0 FAIL** — 115 page loads (every page × desktop 1280×800 and mobile 390×844 × role) + 13 flow/summary checks.

Every page load checks: HTTP status, redirect target, uncaught JS errors, console errors, failed requests, 4xx/5xx responses, hydration messages, directly-broken images, blank page, mobile horizontal overflow.

**Isolation:** every non-local request (production images on forher-272.com, fonts) was intercepted and answered locally; the only external host the browser tried to contact was `forher-272.com` (image URLs stored in the data) and none reached the network. Consequence: real product images are **not** visually verified (BLOCKED by the safety rule against contacting production); `/uploads` serving of locally uploaded files is verified in doc 02.

## Pages discovered from `app/` — 44 page files

| Route | Role tested | Desktop | Mobile | Notes |
|---|---|---|---|---|
| `/` (home) | anon | PASS 200 2790ms | PASS 200 3157ms |  |
| `/products` (products) | anon | PASS 200 2715ms | PASS 200 2831ms |  |
| `/products?q=%D9%81%D8%B3%D8%AA%D8%A7%D9%86` (products search (ar)) | anon | PASS 200 2646ms | PASS 200 2814ms |  |
| `/products?q=zzzzzzzzqq` (products search (none)) | anon | PASS 200 2655ms | PASS 200 2804ms |  |
| `/categories` (categories) | anon | PASS 200 2658ms | PASS 200 2662ms |  |
| `/categories/body-care` (category) | anon | PASS 200 2524ms | PASS 200 2500ms |  |
| `/product/{id}` (product detail) | anon | PASS 200 2552ms | PASS 200 2832ms |  |
| `/product/{id}` (product detail (colours)) | anon | PASS 200 2545ms | PASS 200 2714ms |  |
| `/login` (login) | anon | PASS 200 2474ms | PASS 200 2391ms |  |
| `/register` (register) | anon | PASS 200 2434ms | PASS 200 2413ms |  |
| `/cart` (cart (anon)) | anon | PASS 200 2435ms | PASS 200 2448ms | → /login |
| `/wishlist` (wishlist (anon)) | anon | PASS 200 2416ms | PASS 200 2441ms | → /login |
| `/checkout` (checkout (anon)) | anon | PASS 200 2445ms | PASS 200 2427ms | → /login |
| `/categories/clothes/pants` (subcategory) | anon | PASS 200 2821ms | PASS 200 3021ms | → /products |
| `/product/{id}` (product detail (sizes)) | anon | PASS 200 2543ms | PASS 200 2698ms |  |
| `/sitemap.xml` (sitemap) | anon | PASS 200 2285ms | PASS 200 2254ms |  |
| `/robots.txt` (robots) | anon | PASS 200 2135ms | PASS 200 2182ms |  |
| `/definitely-not-a-page` (unknown route) | anon | PASS 200 2418ms | PASS 200 2418ms |  |
| `/product/{id}` (unknown product id) | anon | PASS 200 2431ms | PASS 200 2403ms |  |
| `/admin` (admin (anon => login)) | anon | PASS 200 2467ms | PASS 200 2420ms | → /login |
| `/account` (account) | customer | PASS 200 2477ms | PASS 200 2530ms |  |
| `/orders` (orders) | customer | PASS 200 2625ms | PASS 200 2671ms |  |
| `/orders/{id}` (order detail) | customer | PASS 200 2455ms | PASS 200 2413ms |  |
| `/cart` (cart) | customer | PASS 200 2445ms | PASS 200 2403ms |  |
| `/wishlist` (wishlist) | customer | PASS 200 2426ms | PASS 200 2441ms |  |
| `/checkout` (checkout) | customer | PASS 200 2435ms | PASS 200 2536ms |  |
| `/admin` (admin (customer => unauthorized)) | customer | PASS 200 2404ms | PASS 200 2392ms | → /admin/unauthorized |
| `/admin` (dashboard) | super_admin | PASS 200 2652ms | PASS 200 2791ms |  |
| `/admin/products` (products) | super_admin | PASS 200 2554ms | PASS 200 2647ms |  |
| `/admin/products?search=%D9%81%D8%B3%D8%AA%D8%A7%D9%86` (products search) | super_admin | PASS 200 2448ms | PASS 200 2463ms |  |
| `/admin/products/new` (product new) | super_admin | PASS 200 2604ms | PASS 200 2536ms |  |
| `/admin/products/{id}` (product edit) | super_admin | PASS 200 2524ms | PASS 200 2556ms |  |
| `/admin/products/{id}/details` (product details) | super_admin | PASS 200 2498ms | PASS 200 2410ms |  |
| `/admin/categories` (categories) | super_admin | PASS 200 2932ms | PASS 200 3062ms |  |
| `/admin/categories/new` (category new) | super_admin | PASS 200 2422ms | PASS 200 2428ms |  |
| `/admin/categories/{id}` (category edit) | super_admin | PASS 200 2444ms | PASS 200 2440ms |  |
| `/admin/inventory` (inventory) | super_admin | PASS 200 2603ms | PASS 200 2672ms |  |
| `/admin/orders` (orders) | super_admin | PASS 200 2728ms | PASS 200 2675ms |  |
| `/admin/orders/new` (order new) | super_admin | PASS 200 2482ms | PASS 200 2493ms |  |
| `/admin/orders/{id}` (order detail) | super_admin | PASS 200 2439ms | PASS 200 2433ms |  |
| `/admin/orders/{id}/print` (order print) | super_admin | PASS 200 2463ms | PASS 200 2424ms |  |
| `/admin/orders/print?ids={id}` (orders print) | super_admin | PASS 200 2447ms | PASS 200 2423ms |  |
| `/admin/suppliers` (suppliers) | super_admin | PASS 200 2953ms | PASS 200 2969ms |  |
| `/admin/suppliers/new` (supplier new) | super_admin | PASS 200 2410ms | PASS 200 2403ms |  |
| `/admin/suppliers/{id}` (supplier edit) | super_admin | PASS 200 2601ms | PASS 200 2626ms |  |
| `/admin/purchases` (purchases) | super_admin | PASS 200 2464ms | PASS 200 2414ms |  |
| `/admin/purchases/new` (purchase new) | super_admin | PASS 200 2532ms | PASS 200 2661ms |  |
| `/admin/customers` (customers) | super_admin | PASS 200 2505ms | PASS 200 2418ms |  |
| `/admin/customers/{id}` (customer detail) | super_admin | PASS 200 2456ms | PASS 200 2436ms |  |
| `/admin/shipping` (shipping) | super_admin | PASS 200 2489ms | PASS 200 2523ms |  |
| `/admin/coupons` (coupons) | super_admin | PASS 200 2456ms | PASS 200 2442ms |  |
| `/admin/coupons/new` (coupon new) | super_admin | PASS 200 2444ms | PASS 200 2404ms |  |
| `/admin/coupons/{id}` (coupon edit) | super_admin | PASS 200 2419ms | PASS 200 2423ms |  |
| `/admin/users` (users) | super_admin | PASS 200 2512ms | PASS 200 2496ms |  |
| `/admin/users/{id}` (user detail) | super_admin | PASS 200 2468ms | PASS 200 2450ms |  |
| `/admin` (dashboard) | admin | PASS 200 2752ms | — | → /admin/orders |
| `/admin/products` (products) | admin | PASS 200 2534ms | — |  |
| `/admin/products?search=%D9%81%D8%B3%D8%AA%D8%A7%D9%86` (products search) | admin | PASS 200 2431ms | — |  |
| `/admin/products/new` (product new) | admin | PASS 200 2504ms | — |  |
| `/admin/coupons` (coupons (plain admin => unauthorized)) | admin | PASS 200 2467ms | — | → /admin/unauthorized |

Times are first-view load incl. ~2 s of deliberate scroll/wait in the harness, not server latency (see 01 for latency).

## Interactive flows (real clicks, real MariaDB checks)

| Flow | Result | Detail |
|---|---|---|
| [customer-ui] login form → account page shows profile; wrong password shows an error | PASS |  |
| [customer-ui] add to cart from product page, update in cart page, coupon, checkout COD, order history/detail | PASS |  |
| [customer-ui] wishlist heart on product page adds and removes | PASS |  |
| [customer-ui] logout button ends the session | PASS |  |
| [admin-ui] create product (Arabic+emoji), upload image, edit price/stock, delete | PASS |  |
| [admin-ui] delete product / category / supplier from the admin UI | PASS | NOT IMPLEMENTED (also absent before the migration: only deleteCouponAction exists; products are hidden with the active toggle) |
| [admin-ui] product active toggle hides the test product | PASS |  |
| [admin-ui] category create → edit (delete NOT IMPLEMENTED) | PASS |  |
| [admin-ui] supplier create → edit (delete NOT IMPLEMENTED) | PASS |  |
| [admin-ui] coupon create (super admin) → edit → delete unused coupon | PASS |  |
| [admin-ui] order status update reflects in customer's order page | PASS |  |
| [admin-ui] purchase (received) increases stock of the chosen test product | PASS |  |
| [responsive] external hosts contacted by the browser (all intercepted locally, none reached the network) | PASS | forher-272.com |

## Additional pages checked by HTTP only (not in the browser crawl)
`app/[slug]/page.tsx` serves jewelry, accessories, bags, new-arrivals, best-sellers, offers, sale and contact-us. Fetched on the production build: all returned **200** with no server error (offers/sale list 182 product links, new-arrivals/best-sellers 11, jewelry lists the catalogue in ~1.2 s on first load). `accessories` and `bags` show **no products** on the imported data (category-name mismatch, see 05 O6; page code unchanged vs the pre-migration commit). `/no-such-slug` renders the 404 page with status 200 (05 O1). These routes were **not** loaded in a browser, so console/hydration/mobile checks for them are **NOT TESTED**.

## Language / RTL

- Admin dashboard pages render Arabic UI; customer pages default to English with an `EN / عربي` switch. Arabic **data** (product names, categories, addresses, emoji) rendered in all lists and details with no console errors.
- `<html dir>` is `ltr` on all pages in the default (English) locale; Arabic-locale (`rtl`) rendering of customer pages was **NOT TESTED** in a browser (locale switch not exercised). The admin forms use RTL-aware classes (`rtl:` variants) and the unit/E2E suites render them.

## Items that behave in an unexpected way (see 05)

1. Unknown URLs (`/definitely-not-a-page`, unknown product/category/order ids) return **HTTP 200** with the 404 page and `noindex`, in production mode too. Pre-existing: the same `loading.tsx` streaming files are tracked at HEAD, and `[slug]/page.tsx` / layout are unmodified. Not a migration regression. OPEN (low).
2. Product/category/supplier **delete** does not exist in the UI (NOT IMPLEMENTED; same before the migration).
3. Real product images could not be checked visually (BLOCKED, safety rule).
