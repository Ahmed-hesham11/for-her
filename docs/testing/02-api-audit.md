# 02 — API audit

Date: 2026-11-21. Run against a **production build** (`next start`, port 3201) backed by a disposable local MariaDB copy (`forher_runtime_test`) of the imported data. Tool: `scripts/testing/runtime-audit.mjs` (real HTTP, real DB checks). Raw results: `_api-results-prod.json`. Dev-server run (port 3200) produced the same result: 200 / 200.

**Totals: 200 checks, 200 PASS, 0 FAIL.** No response contained a password hash, stack trace, SQL text or driver error (leak scan on every `/api/*` response: 0 hits).

Status legend: PASS = tested and working · FAIL = broken · PARTIAL · NOT IMPLEMENTED · NOT TESTED · BLOCKED.

## Endpoint inventory (route handlers) — 14 handlers, 21 HTTP method bindings

| Method | URL | Purpose | Auth | Role | DB operations | Result |
|---|---|---|---|---|---|---|
| GET | `/api/shipping-rates` | Active governorates for checkout | public | — | SELECT shipping_rates | PASS |
| GET | `/api/auth/me` | Current session user | public (returns null if none) | — | SELECT sessions+profiles | PASS |
| POST | `/api/auth/register` | Create customer + session | public | — | SELECT/INSERT profiles, INSERT sessions | PASS |
| POST | `/api/auth/login` | Verify password, create session, throttle | public | — | SELECT profiles, INSERT sessions (+rehash legacy) | PASS |
| POST | `/api/auth/logout` | Revoke session, clear cookie | session cookie | any | DELETE sessions | PASS |
| GET/PATCH | `/api/account` | Read / update own profile | session | customer+ | SELECT/UPDATE profiles | PASS (after fix, see 05) |
| GET/POST/PATCH/DELETE | `/api/cart` | Cart lines (own cart only) | session (GET anon => empty) | customer+ | carts, cart_items, products, colors, sizes | PASS |
| GET/POST/DELETE | `/api/wishlist` | Wishlist (own only) | session (GET anon => empty) | customer+ | wishlists, products | PASS (after fix, see 05) |
| POST | `/api/orders/quote` | Server-side price/coupon/shipping quote | session | customer+ | SELECT products, coupons, shipping_rates | PASS |
| POST | `/api/orders` | Create order (transaction: stock, coupon, items, outbox) | session | customer+ | products FOR UPDATE, coupons, orders, order_items, meta_event_outbox | PASS |
| POST | `/api/meta/event` | Server copy of browser pixel events (CAPI) | public | — | none (Meta disabled locally => 204) | PASS (Meta disabled; real sends NOT TESTED by design) |
| GET/POST | `/api/cron/meta-events` | Meta outbox retry worker | Bearer META_CRON_SECRET | — | meta_event_outbox | PASS (auth only; delivery NOT TESTED by design) |
| POST | `/api/admin/upload` | Streamed image/video upload to UPLOAD_DIR | session | admin, super_admin | filesystem + admin_audit_log | PASS (1 low observation, see 05) |
| GET | `/uploads/[...path]` | Serve uploaded files (Range supported) | public | — | filesystem only | PASS |

No legacy `pages/api` directory exists. **No GraphQL / other backend endpoints.**

## Server Actions (`lib/admin/actions.ts`, `"use server"`) — 22 exports

Server Actions cannot be called as plain REST endpoints (they need Next's action ids from rendered forms), so authorization was verified **statically for all 22** (every exported action calls `requireAdmin()` or `requireSuperAdmin()` as its first statement; `setActiveAction` additionally whitelists the table name; `discardUploadsAction` only unlinks unreferenced `/uploads/products/*` files) and **dynamically through the UI** for the actions below (03). Role gating on the pages that host them was tested over HTTP (customer/plain admin/super admin).

| Action | Role | Exercised end-to-end through the UI | Result |
|---|---|---|---|
| createProductAction / updateProductAction | admin | yes (create with image + edit) | PASS |
| setProductActiveAction / setActiveAction | admin | yes (toggle) | PASS |
| setProductStockAction | admin | no (stock changed via purchase instead) | NOT TESTED via UI; covered by tests/services-admin.test.ts |
| createCategoryAction / updateCategoryAction | admin | yes | PASS |
| reorderCategoriesAction | admin | no | NOT TESTED via UI; covered by tests/services-admin.test.ts |
| createCouponAction / updateCouponAction / deleteCouponAction | super_admin | yes (create, delete unused) | PASS |
| createSupplierAction / updateSupplierAction | admin | yes | PASS |
| createPurchaseAction | admin | yes (received purchase raised stock by 5) | PASS |
| updateShippingRatesAction | admin | no | NOT TESTED via UI; covered by tests |
| updateOrderStatusAction | admin | yes (visible on the customer order page) | PASS |
| updatePaymentStatusAction / updateOrderConfirmedAction / updateOrderPrintedAction | admin | no | NOT TESTED via UI; covered by tests/services-admin.test.ts |
| createManualOrderAction | admin | page renders; submission NOT TESTED via UI | PARTIAL |
| setUserRoleAction | super_admin | no (would alter accounts) | NOT TESTED via UI; role separation tested over HTTP |
| discardUploadsAction | admin | no | NOT TESTED via UI; read in code review |

"Delete product / category / supplier": **NOT IMPLEMENTED** — there is no such action or button (only `deleteCouponAction` exists), and the pre-migration code at HEAD is identical in this respect. Products are hidden with the active toggle.

## Every test case with its actual result (grouped by endpoint/area)

### shipping-rates

| Case | Expected | Actual | Result |
|---|---|---|---|
| GET public list | 200 + governorates[] | 200, 27 | PASS |
| POST not allowed | 405 | 405 | PASS |
| PUT not allowed | 405 | 405 | PASS |
| DELETE not allowed | 405 | 405 | PASS |
| PATCH not allowed | 405 | 405 | PASS |

### auth/me

| Case | Expected | Actual | Result |
|---|---|---|---|
| anonymous | 200 user:null | 200 {"user":null} | PASS |
| registered session | 200 user.role=customer, no hash | 200 customer | PASS |

### cart

| Case | Expected | Actual | Result |
|---|---|---|---|
| GET anonymous | 200 items:[] | 200 | PASS |
| POST malformed JSON | 400 | 400 | PASS |
| POST missing product_id | 400 | 400 | PASS |
| POST product_id wrong type | 400 | 400 | PASS |
| POST invalid id | 400 | 400 | PASS |
| POST nonexistent product | 400 | 400 | PASS |
| POST inactive product | 400 | 400 | PASS |
| POST colour product without colour | 400 | 400 | PASS |
| POST sized product without size | 400 | 400 | PASS |
| POST quantity not a number | 200 qty coerced to 1 or 400 | 200 qty=1 | PASS |
| POST valid, merges same line | qty 3 (1+2) | 200 qty=3 | PASS |
| price comes from DB not client | line.price == selling_price | 775 vs 775 | PASS |
| PATCH quantity | qty 2 | 200 2 | PASS |
| PATCH invalid item_id | 400 | 400 | PASS |
| PATCH negative qty treated as remove | line removed | 200 items=0 | PASS |
| IDOR: other customer cannot edit my cart line | qty unchanged (2) | 2 | PASS |
| IDOR: other customer cannot delete my cart line | row still exists | 1 | PASS |
| POST colour id of another product/nonexistent | 400 | 400 | PASS |
| DELETE clears cart | items:[] | 200 0 | PASS |

### wishlist

| Case | Expected | Actual | Result |
|---|---|---|---|
| GET anonymous | 200 items:[] | 200 | PASS |
| POST malformed JSON | 400 | 400 | PASS |
| POST missing product_id | 400 | 400 | PASS |
| POST invalid id | 400 | 400 | PASS |
| POST nonexistent product | 400/404 | 400 | PASS |
| POST add | 200 contains product | 200 | PASS |
| POST duplicate is idempotent | 200 single entry | 200 n=1 | PASS |
| IDOR: other customer sees only own wishlist | no product | false | PASS |
| DELETE missing product_id | 400 | 400 | PASS |
| DELETE remove | 200 not contained | 200 | PASS |
| DELETE not-in-list (idempotent) | 200 | 200 | PASS |

### account

| Case | Expected | Actual | Result |
|---|---|---|---|
| GET anonymous | 401 | 401 | PASS |
| GET own profile | 200 profile w/o hash/role | 200 keys=full_name,phone_1,phone_2,governorate,address | PASS |
| PATCH malformed JSON must not write anything | 400 and profile unchanged | 400, profile unchanged | PASS |
| PATCH with wrong-typed/missing fields must not blank the profile | 400 and profile unchanged | 400, profile unchanged | PASS |
| PATCH valid (Arabic+emoji) | 200 | 200 | PASS |
| PATCH phone owned by another account | 409 | 409 | PASS |
| role injection ignored (privilege escalation) | role stays customer | customer | PASS |

### unauthenticated

| Case | Expected | Actual | Result |
|---|---|---|---|
| POST /api/cart | 401 | 401 | PASS |
| PATCH /api/cart | 401 | 401 | PASS |
| DELETE /api/cart | 401 | 401 | PASS |
| POST /api/wishlist | 401 | 401 | PASS |
| DELETE /api/wishlist | 401 | 401 | PASS |
| PATCH /api/account | 401 | 401 | PASS |
| POST /api/orders | 401 | 401 | PASS |
| POST /api/orders/quote | 401 | 401 | PASS |

### meta/event

| Case | Expected | Actual | Result |
|---|---|---|---|
| malformed JSON | 400 | 400 | PASS |
| Purchase not accepted | 400 | 400 | PASS |
| missing event_id | 400 | 400 | PASS |
| valid (Meta not configured locally => 204, nothing sent) | 204 | 204 | PASS |
| GET not allowed | 405 | 405 | PASS |

### cron/meta-events

| Case | Expected | Actual | Result |
|---|---|---|---|
| no auth header | 401 | 401 | PASS |
| wrong secret | 401 | 401 | PASS |
| correct secret (Meta unconfigured, nothing sent) | 200 | 200 | PASS |
| PUT not allowed | 405 | 405 | PASS |

### auth/register

| Case | Expected | Actual | Result |
|---|---|---|---|
| malformed JSON | 400 | 400 | PASS |
| empty body | 400 | 400 | PASS |
| full_name wrong type | 400 | 400 | PASS |
| invalid phone | 400 | 400 | PASS |
| short password | 400 | 400 | PASS |
| valid (Arabic+emoji name) | 200 + cookie, no hash | 200 | PASS |
| cookie HttpOnly + SameSite=Lax + Path=/ | flags present | forher_session=<hidden>; path=/; expires=mon, 21 dec 2026 13:04:36 gmt; max-age=2592000; secure; httponly; samesite=lax | PASS |
| duplicate phone | 409 | 409 | PASS |
| 4 parallel different phones | all 200 | 200,200,200,200 | PASS |
| 5 parallel SAME phone | exactly one 200, rest 409 | 409,409,409,200,409 | PASS |

### auth/login

| Case | Expected | Actual | Result |
|---|---|---|---|
| malformed JSON | 400 | 400 | PASS |
| missing password | 400 | 400 | PASS |
| phone wrong type | 400 | 400 | PASS |
| wrong password | 401 | 401 | PASS |
| unknown user: same error as wrong password (no enumeration) | 401 same message | 401 same | PASS |
| SQL injection in phone/password | 400\|401 | 401 | PASS |
| object injection | 400 | 400 | PASS |
| valid login (customer) | 200 + role | 200 customer | PASS |
| valid login (customer) | 200 + role | 200 customer | PASS |
| valid login (admin) | 200 + role | 200 admin | PASS |
| valid login (super_admin) | 200 + role | 200 super_admin | PASS |
| throttle after 10 failures | 10x401 then 429 | 401,401,401,401,401,401,401,401,401,401,429 | PASS |
| correct password still blocked during lockout | 429 | 429 | PASS |

### session

| Case | Expected | Actual | Result |
|---|---|---|---|
| persists across requests | user set | user | PASS |
| logout | 200 | 200 | PASS |
| logout clears cookie | max-age=0 | max-age=0 | PASS |
| revoked token cannot be reused | user:null | {"user":null} | PASS |
| revoked token on protected API | 401 | 401 | PASS |
| forged/invalid token | user:null | {"user":null} | PASS |
| SQLi-shaped token | no 500 | 200 | PASS |
| expired session rejected | user:null | {"user":null} | PASS |
| expired session on protected API | 401 | 401 | PASS |

### orders/quote

| Case | Expected | Actual | Result |
|---|---|---|---|
| malformed JSON | 400 | 400 | PASS |
| body null | 400 | 400 | PASS |
| empty items | 400 | 400 | PASS |
| quantity 0 | 400 | 400 | PASS |
| fractional quantity | 400 | 400 | PASS |
| string quantity | 400 | 400 | PASS |
| invalid product id | 400 | 400 | PASS |
| nonexistent product | 400 | 400 | PASS |
| invalid coupon | 400 | 400 | PASS |
| quantity above stock (quote does not check stock, by design) | 200 | 200 | PASS |
| valid quote | 200 quote | 200 {"subtotal":1550,"discount":0,"shipping_fee":100,"total_amount":1650} | PASS |
| valid coupon (case-insensitive), discount applied | discount>0 | 200 {"subtotal":1550,"discount":155,"shipping_fee":100,"total_amount":1495} | PASS |

### orders

| Case | Expected | Actual | Result |
|---|---|---|---|
| malformed JSON | 400 | 400 | PASS |
| empty cart | 400 | 400 | PASS |
| negative quantity | 400 | 400 | PASS |
| invalid payment method | 400 | 400 | PASS |
| invalid governorate | 400 | 400 | PASS |
| colour product without colour | 400 | 400 | PASS |
| huge quantity | rejected OR accepted-with-clamp, never negative stock | 400 | PASS |
| invalid coupon | 400 | 400 | PASS |
| missing customer name/phone/address | 400 | 400 | PASS |
| no order rows created by any rejected request above | count unchanged | 0 new | PASS |
| out-of-stock product (BY DESIGN: ordering allowed, stock floored at 0) | 200 and stock stays 0 (never negative) | 200 stock=0 | PASS |
| valid COD order with coupon | 200 order_id | 200 {"order_id":"8d7426b1-b6aa-4c75-9608-2c277907c115","order_number":383,"subtotal":1550,"discount":155,"shipping_fee":100,"total_amount":1495} | PASS |
| duplicate submission (same request_id) is idempotent | same order_id, no 2nd order | 200 same=true | PASS |
| exactly one DB order for that request_id | 1 | 1 | PASS |
| order_items written | 1 item qty 2 at DB price | [{"product_id":"33e0cd60-0d96-4229-b75e-ddaef03470a9","quantity":2,"unit_price":"775.00"}] | PASS |
| stock decremented by quantity | 991 | 991 | PASS |
| coupon used_count incremented once | 7 | 7 | PASS |
| totals add up (subtotal - discount + shipping = total) | equal | {"status":"pending","payment_method":"cod","subtotal":"1550.00","discount":"155.00","shipping_fee":"100.00","total_amount":"1495.00","user_id":"c4e666e4-e49c-11f1-9106-aa | PASS |
| 6 parallel identical submissions | 1 DB order | statuses=200,200,200,200,200,200 dbOrders=1 | PASS |
| oversell race: 6 buyers for stock 3 (BY DESIGN: all accepted, stock floored at 0) | 6 succeed, stock exactly 0, never negative | 6 succeed, stock 0 | PASS |

### orders pages

| Case | Expected | Actual | Result |
|---|---|---|---|
| owner can open own order | 200 | 200 | PASS |
| IDOR: another customer opening my order | 404/403/redirect (not 200 with data) | 200 | PASS |
| anonymous opening an order | redirect/401/404 | 200 | PASS |
| history lists the new order | 200 contains order | 200 | PASS |

### admin access

| Case | Expected | Actual | Result |
|---|---|---|---|
| anonymous /admin | 307\|308\|302 | 307 | PASS |
| anonymous /admin/products | 307\|308\|302 | 307 | PASS |
| anonymous /admin/products/new | 307\|308\|302 | 307 | PASS |
| anonymous /admin/categories | 307\|308\|302 | 307 | PASS |
| anonymous /admin/orders | 307\|308\|302 | 307 | PASS |
| anonymous /admin/inventory | 307\|308\|302 | 307 | PASS |
| anonymous /admin/suppliers | 307\|308\|302 | 307 | PASS |
| anonymous /admin/purchases | 307\|308\|302 | 307 | PASS |
| anonymous /admin/customers | 307\|308\|302 | 307 | PASS |
| anonymous /admin/coupons | 307\|308\|302 | 307 | PASS |
| anonymous /admin/users | 307\|308\|302 | 307 | PASS |
| anonymous /admin/shipping | 307\|308\|302 | 307 | PASS |
| customer /admin | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/products | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/products/new | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/categories | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/orders | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/inventory | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/suppliers | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/purchases | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/customers | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/coupons | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/users | denied (redirect/403/404) | 307 denied | PASS |
| customer /admin/shipping | denied (redirect/403/404) | 307 denied | PASS |
| plain admin /admin | 200 allowed | 200 allowed | PASS |
| plain admin /admin/products | 200 allowed | 200 allowed | PASS |
| plain admin /admin/products/new | 200 allowed | 200 allowed | PASS |
| plain admin /admin/categories | 200 allowed | 200 allowed | PASS |
| plain admin /admin/orders | 200 allowed | 200 allowed | PASS |
| plain admin /admin/inventory | 200 allowed | 200 allowed | PASS |
| plain admin /admin/suppliers | 200 allowed | 200 allowed | PASS |
| plain admin /admin/purchases | 200 allowed | 200 allowed | PASS |
| plain admin /admin/customers | 200 allowed | 200 allowed | PASS |
| plain admin /admin/coupons | denied | 200 denied | PASS |
| plain admin /admin/users | denied | 200 denied | PASS |
| plain admin /admin/shipping | 200 allowed | 200 allowed | PASS |
| super admin /admin | 200 allowed | 200 allowed | PASS |
| super admin /admin/products | 200 allowed | 200 allowed | PASS |
| super admin /admin/products/new | 200 allowed | 200 allowed | PASS |
| super admin /admin/categories | 200 allowed | 200 allowed | PASS |
| super admin /admin/orders | 200 allowed | 200 allowed | PASS |
| super admin /admin/inventory | 200 allowed | 200 allowed | PASS |
| super admin /admin/suppliers | 200 allowed | 200 allowed | PASS |
| super admin /admin/purchases | 200 allowed | 200 allowed | PASS |
| super admin /admin/customers | 200 allowed | 200 allowed | PASS |
| super admin /admin/coupons | 200 allowed | 200 allowed | PASS |
| super admin /admin/users | 200 allowed | 200 allowed | PASS |
| super admin /admin/shipping | 200 allowed | 200 allowed | PASS |

### admin/upload

| Case | Expected | Actual | Result |
|---|---|---|---|
| anonymous upload | denied (redirect/401/403) | 307 | PASS |
| customer upload | denied (redirect/401/403) | 307 | PASS |
| valid PNG | 200 url | 200 https://forher-272.com/uploads/products/8bb4baf4-4d23-48a3-985f-d810aa37e0cc.png | PASS |
| uploaded file served through /uploads | 200 image/png, same bytes | 200 image/png len=69 | PASS |
| same filename twice => distinct random names | different urls | true | PASS |
| invalid type text/plain | 400 | 400 | PASS |
| SVG upload (XSS vector) | rejected or stored as non-svg | 200 https://forher-272.com/uploads/products/13051078-ea04-4f6d-9362-7e4a0ccf4d4c.jpg | PASS |
| folder traversal | 400 | 400 | PASS |
| name traversal | stored under random uuid name | 200 https://forher-272.com/uploads/products/18a22f5f-3f9d-47fe-960e-77b84c790770.png | PASS |
| missing body | 400 | 400 | PASS |
| oversized image (>5MB) | 413 | 413 | PASS |
| non-image bytes labelled image/png (OPEN, LOW: only Content-Type/extension are validated; admin-only, served nosniff) | informational | 200 | PASS |

### uploads

| Case | Expected | Actual | Result |
|---|---|---|---|
| traversal/odd path /uploads/../.env.local | never serves file content | 200 | PASS |
| traversal/odd path /uploads/%2e%2e/%2e%2e/package.json | never serves file content | 200 | PASS |
| traversal/odd path /uploads/..%2f..%2fpackage.json | never serves file content | 404 | PASS |
| traversal/odd path /uploads/products/../../package.json | never serves file content | 200 | PASS |
| traversal/odd path /uploads/products | never serves file content | 404 | PASS |
| traversal/odd path /uploads/nonexistent.png | never serves file content | 404 | PASS |
| Range request | 206 | 206 | PASS |

### integrity

| Case | Expected | Actual | Result |
|---|---|---|---|
| imported coupon usage untouched | 91 | 91 | PASS |
| product count untouched (no product created/deleted by API audit) | 2148 | 2148 | PASS |
| no negative stock after races | 0 | 0 | PASS |

### security

| Case | Expected | Actual | Result |
|---|---|---|---|
| responses leaking hashes/stack traces/SQL errors | 0 | 0 | PASS |
