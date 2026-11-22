# 07 — Rollback plan

Legend as in 01. **No reverse synchronisation (MariaDB → Supabase) exists or has been tested.** Do not rely on one.

## What rollback means here
The Supabase project and all its data are never modified by this migration, and the old application (commit **`bcd40e5`**, the last pre-migration commit; verify against hPanel's deployment history) needs only its original Supabase environment variables, which stay set until the end. Rollback = run the old build again against Supabase. Hostinger has **no per-commit rollback button** [DOCS]: reverting means pointing the app at the old code via Git.

## A. Rollback before any real customer data exists on MariaDB (lossless)
Use when the failure is found in the smoke test or in the first minutes.
1. hPanel → the site's deployment settings: change the connected branch back to the production branch (still at `bcd40e5`, since the migration branch was never merged) and *Save and redeploy*. *(If instead the production branch was changed: `git revert` the merge — or reset to `bcd40e5` — and push; this is the only path when the merge route was used.)*
2. Environment variables: leave `DATABASE_URL` in place (unused by the old build) or remove it; the Supabase variables are untouched, so nothing else to restore.
3. Verify: home, login, an old image URL, admin dashboard — all served from Supabase again. `UPLOAD_DIR` was never changed, so images are unaffected.
4. Test orders/accounts you created in MariaDB are irrelevant; reset the MariaDB DB later (05 §6).

## B. Rollback after real MariaDB orders/registrations exist — **data cannot flow back automatically**
Records created on MariaDB after the switch (orders, order items, new customers, carts, wishlists, coupon use counters, stock decrements, admin changes, uploads' DB rows) are not in Supabase. Rolling back would silently drop them. Therefore:
1. **Prefer fix-forward** once real orders exist (fix the bug, redeploy the migration branch).
2. If rollback is unavoidable: *before* switching back, export the new records from MariaDB (phpMyAdmin → export `orders`, `order_items`, `profiles`, `coupons` filtered by `created_at >= <cutover time UTC>`; `orders.order_number >= 324` identifies post-cutover orders), keep that file safe, switch back (A), then **re-enter** the orders through the old admin's manual-order feature and contact the new customers (they have no account on Supabase and must register again). Re-apply stock changes manually. This is manual work proportional to the number of orders.
3. Duplicated or out-of-sync coupon counters and stock are possible; reconcile by hand.
4. Image files uploaded during the MariaDB period are on disk and remain valid; only their DB references are in MariaDB.

## How to avoid losing orders
- Keep the window short, do the smoke test before announcing, watch the first orders personally.
- Take the decision "keep or roll back" before the first real order whenever possible (checkpoints in 06 §5).
- Do the staging stages first so surprises appear before cutover.
- Do **not** rely on dual-writing or a reverse-sync script; none exists. If you need a safety net for the first 24–48 h, the only supported one is the manual export + re-entry above.

## C. What is never touched by rollback (and by the migration)
DNS, domain, hosting account, `/home/u893466605/for-her-uploads` and every file in it, the Supabase project and its backups, the production branch until you approve a merge.

## D. Rollback triggers (decide in advance)
Persistent 5xx > a few minutes; DB connection errors or "too many connections"; checkout failing; admin unusable; data mismatch found after cutover (counts/sums); uploads not writable and not fixable by permissions within the window.
