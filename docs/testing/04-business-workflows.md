# 04 — Business workflows (2026-11-21)

Executed on a production build against the disposable copy of the imported data, through the real API and real browser. Statuses: PASS / FAIL / PARTIAL / NOT IMPLEMENTED / NOT TESTED / BLOCKED.

## Scenario A — Customer purchase: **PASS**
| Step | Result | Evidence |
|---|---|---|
| Register a test customer (Arabic + emoji name) | PASS | 200, HttpOnly + SameSite=Lax cookie, no hash returned |
| Log in / wrong password | PASS | 200 / 401 with an identical error for unknown phone (no user enumeration) |
| Browse, open product details | PASS | pages render with DB data on desktop + mobile |
| Add to cart (UI click on the product page) | PASS | cart API shows 1 line |
| Update quantity; same product merges | PASS | 1 + 2 → 3 on one line; PATCH to 2 |
| Cart price is the live DB price, never the client's | PASS | line price == `products.selling_price` |
| Valid coupon `TESTRUN10` (10 %, case-insensitive) | PASS | discount = 10 % of subtotal |
| Invalid coupon | PASS | 400 "This coupon is invalid." (checkout creates no order) |
| Checkout, Cash on Delivery | PASS | 200, order number returned; UI shows "thank you"; cart emptied |
| Order created correctly | PASS | 1 order, correct `user_id`; subtotal − discount + shipping = total |
| Order items | PASS | 1 item, qty 2, `unit_price` = DB price |
| Stock behaviour | PASS | `stock_quantity` decreased by exactly the ordered quantity |
| Coupon `used_count` | PASS | +1 exactly once |
| Idempotency (same `request_id` twice, and 6 parallel) | PASS | same `order_id`, exactly 1 DB row |
| Order appears in history and details | PASS | `/orders`, `/orders/{id}` show address and items; another customer opening it gets no data |
| Meta Purchase outbox row created, nothing sent | PASS | outbox written in the order's transaction; Meta disabled |

Business rules observed (all pre-existing in the code, preserved):
- Ordering an **out-of-stock** product is accepted and stock is **floored at 0** (code comment: "ordering when out of stock is allowed by design"). 6 buyers for stock 3 → 6 orders accepted, stock ends exactly 0, never negative. This means the shop can oversell; it is the original behaviour and I did not change it.
- `/api/orders/quote` does not check stock.
- Payment: only Cash on Delivery is a working path; `card` is accepted as a value but no payment provider exists.

## Scenario B — Admin order management: **PASS**
Admin login; admin orders list/detail/print pages render; changing the order status in the admin UI updated the database and the customer's order page still renders. Print pages (`/admin/orders/{id}/print`, `/admin/orders/print?ids=`) render. Inventory effect of status changes (e.g. cancelling returns stock): **NOT TESTED** (no such behaviour was confirmed in code; covered, if present, by `tests/services-admin.test.ts`).

## Scenario C — Product management: **PARTIAL** (delete is NOT IMPLEMENTED)
| Step | Result |
|---|---|
| Create a product (Arabic + emoji name, category, prices) | PASS |
| Upload an image through the form | PASS — stored under `/uploads/products/<uuid>.png`, URL saved on the product, file served with HTTP 200 |
| Edit price | PASS (saved) |
| Change category, stock | stock via purchases PASS; category change on edit NOT TESTED via UI |
| Hide with the active toggle | PASS |
| **Delete product** | **NOT IMPLEMENTED** — no UI or action exists (same in the pre-migration code); only coupons can be deleted |
| Test data | removed afterwards by exact `UIAUDIT%` name match; imported product count unchanged (2148) |

## Scenario D — Wishlist: **PASS**
Add, duplicate add (idempotent), list, remove, remove non-member (idempotent), heart button on the product page (adds and removes), another customer never sees my items. Two defects found and fixed (05): invalid or nonexistent product id returned 500.

## Scenario E — Purchases and suppliers: **PASS**
Supplier create + edit (Arabic + emoji name). A **received** purchase of qty 5 raised the product's stock by exactly 5 and set its purchase price from the purchase (documented behaviour). Purchase list/detail/new pages render. (In production there are 0 purchases, so this path has no real-data precedent.) Supplier delete: NOT IMPLEMENTED.

## Other workflows
- **Coupons (super admin):** create, edit page, delete unused coupon via UI — PASS. A used coupon is not deletable (UI message in code).
- **Roles:** anonymous → `/login`; customer → `/admin/unauthorized`; plain admin: allowed on products, categories, orders, inventory, suppliers, purchases, customers, **shipping** (also allowed pre-migration); opening `/admin` redirects a plain admin to Orders (revenue KPIs are super-admin-only, `app/admin/(dashboard)/page.tsx:26`), denied on **coupons, users**; super admin: everything. Verified over HTTP for 12 admin pages × 4 roles.
- **Account:** profile view/update, duplicate phone → 409, role injection ignored.
- **Sessions:** persist across requests; logout revokes (old token no longer works); expired session rejected on `/api/auth/me` and protected APIs; forged and SQL-shaped tokens rejected; login throttle: 10 failures → 429 even for the correct password during lockout (in-memory, per process).
- **Meta outbox / cron:** unauthorized (no/wrong secret) → 401; correct secret → 200 with Meta disabled.
