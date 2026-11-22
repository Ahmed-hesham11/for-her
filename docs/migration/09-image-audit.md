# 09 — Image / media reference audit

Legend: **[LIVE]** production Supabase, read-only, 2026-11-20, query [sql/audit-img.sql](sql/audit-img.sql). **[CODE]** read from the repository. **[UNVERIFIED]** not checked.
Nothing was modified or deleted; only counts and URL prefixes (no filenames, no customer data) were read.

## Result: zero Supabase-hosted image references [LIVE]
Query: for **every** `text`, `text[]`, `jsonb`, `json`, `varchar` column in `public` (≈65 columns, discovered via `information_schema.columns`), `count(*) where col::text ilike '%supabase%'`.
Every column returned **0** — including `products.image_url/images/videos`, `product_colors.image_url/images/videos`, `categories.image_url`, `order_items.image_url`, `profiles.avatar_url`, `meta_event_outbox.context`, audit log text fields, and notes/descriptions.

## Where image/media references live [LIVE]
| Column | Non-null rows / elements | Supabase | Pattern |
|---|---|---|---|
| products.image_url | 2,147 (1 NULL) | 0 | absolute `https://forher-272.com/uploads/products/…` |
| products.images (text[]) | 2,612 elements | 0 | same |
| products.videos (text[]) | 66 elements | 0 | same host, `/uploads/…` |
| product_colors.image_url | 3,456 | 0 | same |
| product_colors.images (text[]) | 4,542 elements | 0 | same |
| product_colors.videos (text[]) | 5 elements | 0 | same |
| categories.image_url | 72 | 0 | absolute `https://forher-272.com/uploads/categories/…` |
| order_items.image_url (snapshot) | 335 | 0 | same host |
| profiles.avatar_url | 0 | 0 | unused |

Distinct URL prefixes across all image/video columns (host + first two path segments): `https://forher-272.com/uploads/products` — 13,163 refs; `https://forher-272.com/uploads/categories` — 72 refs. No other host, no relative `/uploads/…` URLs, no `*.supabase.co`.

## Implications for the migration [INFER]
- URLs are stored **absolute with the production origin** (`https://forher-272.com`). They keep working unchanged as long as the same domain serves `/uploads/*` (route `app/uploads/[...path]/route.ts`, files in `UPLOAD_DIR`) [CODE: `app/api/admin/upload/route.ts:66` builds `${origin}/uploads/${folder}/${fileName}`]. **Do not rewrite them** during the DB migration. Caveat: any staging/preview domain would show images from production; if the domain ever changes a one-off `REPLACE()` update is needed (not now).
- No data migration is needed for images — only the **files on the Hostinger disk** (`UPLOAD_DIR`) must stay intact and be backed up. The disk contents were **not** inspected from here [UNVERIFIED]: I cannot confirm that all 13,235 referenced files exist. A reference-vs-disk reconciliation (list URLs → `HEAD` / filesystem check) is recommended as a read-only follow-up.
- `next.config.ts` still whitelists the Supabase hostname and `images.unsplash.com` in `images.remotePatterns` [CODE]. The Supabase entry is dead config once Supabase is removed, but removal is a later, separate change.

## Supabase Storage leftovers [LIVE]
`storage.buckets`: one bucket `catalog-images` (public). `storage.objects`: **3 objects** in it. No DB column references them (0 matches above), and the repo has no `.storage` calls (grep of `app lib components`: 0 hits) [CODE]. Migration `20260910070000_catalog_images_storage.sql` created the bucket; uploads moved to the Hostinger disk afterwards. Those 3 objects are orphans [INFER] — left untouched; owner may download them before deleting the Supabase project if desired (not required for the app).

## Not yet verified
- Existence of the 13,235 referenced files on the Hostinger disk, and total disk size of `UPLOAD_DIR`.
- That `UPLOAD_DIR` is outside the deploy directory and survives redeploy (Hostinger question, see 11).
