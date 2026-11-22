# 10 — Rollback plan (PREPARED, NOT TESTED ON HOSTINGER)

**There is no MariaDB → Supabase synchronisation, and none has been built or tested. Rollback is lossless only before real customers write to MariaDB.** Once MariaDB takes real orders, switching back to Supabase loses them unless they are copied across by hand.

## What must exist before cutover (retain until the observation period ends)
1. Supabase: untouched and running. Never pause, delete or alter it. **[APPROVAL needed ever to change it]**
2. Fresh Supabase dump plus SHA256 (and the 2026-11-20 dump `C:\forher-backup\forher_full_20261120-032419.dump`).
3. The last pre-migration commit **`bcd40e5`** (the old working application). Confirm it is still reachable in GitHub before cutover.
4. A private copy of **every** production env var value (Supabase URL and keys, `UPLOAD_DIR`, Meta values) as they are *before* any change.
5. Hostinger DB baseline backup and the export files of the final import.
6. The upload folder is never modified by the migration, so it needs no restore. A file count recorded before cutover lets you notice changes.

## A. Rollback BEFORE any real customer order or registration on MariaDB (lossless)
Use for failures in the smoke test, before unfreezing.
1. Keep the site frozen or stopped.
2. Restore the previous deployment: switch the connected branch back to `main`, or revert the merge, and redeploy `bcd40e5` (route per doc 09 §1).
3. Restore the env vars from your private copy (Supabase keys must be present; they were left in place).
4. Start the app, then check home, login, an old image URL and admin. Everything is served from Supabase as before; the site never lost its data.
5. Delete the test order/account records on MariaDB later (never on Supabase). Unfreeze.

## B. Rollback AFTER real writes exist on MariaDB (data-loss risk)
Writes made on MariaDB after unfreezing (orders, order_items, new customers, carts, wishlist, coupon counters, stock decrements, admin edits) do **not** exist in Supabase.
1. **Prefer fix-forward** (fix the bug and redeploy). This is the default decision once any real order exists.
2. If rollback is unavoidable:
   - Freeze writes again first.
   - Export the new MariaDB rows (everything with `created_at` or `updated_at` after the cutover time) from `orders`, `order_items`, `profiles`, `coupons`, `products` (stock), `carts`, `wishlists`.
   - Restore the old deployment and env vars as in A.
   - Re-enter the new orders and registrations into Supabase by hand, or with a reviewed one-off script (not written; needs a separate approval). Order numbers (`order_number`) are sequences and will clash, and bcrypt hashes of new customers need copying.
   - Reconcile stock and coupon `used_count` manually.
3. Orders you cannot re-create remain in the MariaDB export. Contact those customers directly from the exported phone numbers.

## How to avoid losing orders
- Short window; **smoke test before unfreezing**; make the keep-or-roll-back decision before the first real order whenever possible.
- Watch the first orders personally; keep a running list of order numbers and times after cutover.
- Do not delete Supabase until the agreed observation period (suggested 14 days of clean operation) has passed and you approve separately.

## Not covered / unknown
- Reverse sync (not built). Hostinger deployment rollback mechanics (a "previous deployment" button may not exist **[UNVERIFIED]**; the reliable method is redeploying `bcd40e5`).
- A timed dry run of the rollback has not been performed. It cannot be done on Hostinger without touching the live site, so it is untested there.
