# 17 — Final Migration Gap Analysis

Date: 2026-11-21. **[LOCAL]** and **[HOSTINGER]** status is stated explicitly. No production connection or deployment occurred.

## Git protection
- Branch: `migration/mariadb-final-validation`
- HEAD: `bcd40e5`
- Starting state: approximately 103 modified/untracked paths, plus deletions and untracked migration work.
- Branch creation preserved the working tree; no commit, reset, stash, merge, push or discard was performed.
- Same tracked/untracked changes remain on the validation branch.

## Five extra CHECK constraints
PostgreSQL has 30 CHECK constraints and MariaDB has 35. The five additions are JSON validity guards:

| Table | Constraint | Full SQL | PostgreSQL equivalent | Risk / recommendation |
|---|---|---|---|---|
| `products` | `products_images_json` | `CHECK (JSON_VALID(images))` | `products.images text[]`; source migration also used JSON text with valid arrays. PostgreSQL did not enforce JSON syntax for this text[] representation. | Rejects malformed JSON strings on direct writes. Required to preserve the array contract. Import source had valid arrays. Keep. |
| `products` | `products_videos_json` | `CHECK (JSON_VALID(videos))` | `products.videos text[]`, migrated as JSON text. No equivalent JSON validity CHECK; PostgreSQL type inherently represented arrays. | Same risk for malformed direct writes. Keep. |
| `product_colors` | `product_colors_images_json` | `CHECK (JSON_VALID(images))` | `product_colors.images text[]`, migrated as JSON text. | Malformed JSON can now be rejected; source app writes arrays through the application. Keep. |
| `product_colors` | `product_colors_videos_json` | `CHECK (JSON_VALID(videos))` | `product_colors.videos text[]`, migrated as JSON text. | Malformed JSON can now be rejected; required for JSON array consumers. Keep. |
| `meta_event_outbox` | `meta_event_outbox_context_json` | `CHECK (context IS NULL OR JSON_VALID(context))` | `meta_event_outbox.context jsonb` natively accepted only valid JSON. | Direct SQL with invalid JSON will now be rejected, matching PostgreSQL. Keep. |

The constraints do not reject the existing source data. They can reject malformed future direct SQL or malformed application input that bypassed the JSONB contract, so application write paths should continue validating/serializing JSON. They do not materially change behavior for valid source data and are required for MariaDB data integrity.

## Remaining blockers
- Fresh cutover export/freeze remains manual and not executed.
- Hostinger DDL/app/runtime/upload behavior remains manual verification.
- No reverse MariaDB-to-PostgreSQL synchronization exists.
- 805 sessions remain an owner decision; skipping is recommended.
- No staging Hostinger deployment was performed.
