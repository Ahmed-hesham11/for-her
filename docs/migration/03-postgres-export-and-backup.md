> **REVISION NOTE (2026-11-20):** being executed step by step with the owner. Changes versus the draft below:
> (1) credentials go in a git-ignored `.env.migration` passed with `docker run --env-file` instead of `$env:` variables + `Invoke-Expression`
> (removes the quoting risk; `.gitignore` pattern `.env*` already ignores it — verified with `git check-ignore`);
> (2) the metadata step must ALSO export **views, RLS status, policies and grants** (missing from the draft; added when we reach Step 2);
> (3) the draft's PowerShell commands were never run against Supabase — treat them as unverified until each step's result is checked.

# Exporting the PostgreSQL schema + full backup (Supabase) — exact commands

**Read-only.** Nothing below writes to Supabase. Run these yourself — Claude has no Supabase DB credentials and did not connect.
`pg_dump`/`psql` are not installed locally, so every command runs the official `postgres:17` image through Docker (Docker Desktop
must be running). `pg_dump` must be **>= the server's major version**; Supabase is 15 or 17 — `postgres:17` works for both.

> **The backup contains customer data and password hashes.** Store it OUTSIDE the git repo (e.g. `C:\forher-backup\`), never commit it,
> never paste it in chat. Share only the *schema* file (no rows) and the row-count output.

## 0. Connection details
Supabase Dashboard → **Connect** → *Session pooler* (works over IPv4; the "direct" host is IPv6-only on many networks).
You need: `HOST` (e.g. `aws-0-<region>.pooler.supabase.com`), `PORT` (5432 session mode), `USER` (`postgres.<project-ref>`), the DB password.
Do not use the transaction pooler (6543) for `pg_dump`.

PowerShell (password is prompted, not stored in history or files):
```powershell
New-Item -ItemType Directory -Force C:\forher-backup | Out-Null
Set-Location C:\forher-backup
$env:PGHOST = "aws-0-REGION.pooler.supabase.com"
$env:PGPORT = "5432"
$env:PGUSER = "postgres.PROJECTREF"
$env:PGDATABASE = "postgres"
$env:PGPASSWORD = (Read-Host "Supabase DB password")
$PG = "docker run --rm -e PGHOST -e PGPORT -e PGUSER -e PGDATABASE -e PGPASSWORD -v ${PWD}:/out postgres:17"
```
Sanity check (read-only):
```powershell
Invoke-Expression "$PG psql -c 'select version();'"
```

## 1. Schema only — this is the file to send for review (no data)
```powershell
Invoke-Expression "$PG pg_dump --schema-only --schema=public --no-owner --no-privileges -f /out/schema_public.sql"
```
Includes tables, columns, defaults, constraints, indexes, sequences, **functions and triggers** (the Postgres reference for Phase 5).

## 2. Introspection CSVs (exact types / FKs / indexes / triggers / counts) — also safe to share (no row data)
```powershell
$q = @{
 columns     = "select table_name, ordinal_position, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale from information_schema.columns where table_schema='public' order by 1,2"
 constraints = "select conrelid::regclass::text as tbl, conname, contype, pg_get_constraintdef(oid) as def from pg_constraint where connamespace='public'::regnamespace order by 1,2"
 indexes     = "select tablename, indexname, indexdef from pg_indexes where schemaname='public' order by 1,2"
 triggers    = "select event_object_table, trigger_name, action_timing, event_manipulation, action_statement from information_schema.triggers where trigger_schema='public' order by 1,2"
 functions   = "select p.proname, pg_get_function_identity_arguments(p.oid) as args, pg_get_functiondef(p.oid) as def from pg_proc p where p.pronamespace='public'::regnamespace order by 1,2"
 sequences   = "select sequencename, data_type, start_value, increment_by, last_value from pg_sequences where schemaname='public'"
}
foreach ($k in $q.Keys) {
  Invoke-Expression "$PG psql -c ""\copy ($($q[$k])) to '/out/$k.csv' csv header"""
}
```

## 3. Full backup (schema + all data) — restorable, compressed
```powershell
Invoke-Expression "$PG pg_dump --format=custom --schema=public --no-owner --no-privileges --verbose -f /out/forher_full.dump"
```
Optional human-readable data copy (large; only if you want a plain-text reference):
```powershell
Invoke-Expression "$PG pg_dump --data-only --schema=public --no-owner --no-privileges --column-inserts -f /out/forher_data_inserts.sql"
```
`auth.*` and `storage.*` are intentionally excluded (the app uses neither: custom `profiles`/`sessions`, files on disk).
If any legacy rows still reference Supabase Storage, see the image check in step 6.

## 4. Record exact row counts + per-table checksums (the "before" numbers for Phase 9)
```powershell
@'
SELECT string_agg(format('SELECT %L AS table_name, count(*) AS row_count FROM public.%I', table_name, table_name), ' UNION ALL ' ORDER BY table_name)
FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'
\gexec
'@ | Set-Content -Encoding utf8 counts.sql
Invoke-Expression "$PG psql -v ON_ERROR_STOP=1 -A -F ',' -f /out/counts.sql" | Tee-Object source_row_counts.csv

# order-independent md5 per table (fine for a shop-sized DB; skip huge tables if slow)
@'
SELECT string_agg(format('SELECT %L AS table_name, md5(coalesce(string_agg(t::text, '''' ORDER BY t::text), '''')) AS md5 FROM public.%I t', table_name, table_name), ' UNION ALL ' ORDER BY table_name)
FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'
\gexec
'@ | Set-Content -Encoding utf8 checksums.sql
Invoke-Expression "$PG psql -v ON_ERROR_STOP=1 -A -F ',' -f /out/checksums.sql" | Tee-Object source_checksums.csv

# financial totals to re-compare after migration
Invoke-Expression "$PG psql -A -F ',' -c ""select count(*) orders, sum(total_amount) total, sum(subtotal) subtotal, sum(discount) discount, sum(shipping_fee) shipping from public.orders""" | Tee-Object source_financial_orders.csv
Invoke-Expression "$PG psql -A -F ',' -c ""select count(*) products, sum(stock_quantity) stock, sum(selling_price) price_sum from public.products""" | Tee-Object source_financial_products.csv
```

## 5. Verify the backup is complete and restorable
```powershell
# 5a. file integrity + archive is readable
Get-FileHash forher_full.dump -Algorithm SHA256 | Tee-Object forher_full.dump.sha256
Invoke-Expression "$PG pg_restore --list /out/forher_full.dump" | Select-String "TABLE DATA" | Measure-Object   # one TABLE DATA entry per table

# 5b. restore into a THROWAWAY local Postgres (never Supabase, never Hostinger)
docker run -d --name pg-restore-check -e POSTGRES_PASSWORD=local_only -p 127.0.0.1:5433:5432 postgres:17
Start-Sleep 8
docker run --rm -v ${PWD}:/out postgres:17 pg_restore --no-owner --no-privileges --exit-on-error -h host.docker.internal -p 5433 -U postgres -d postgres /out/forher_full.dump
#   (If the dump references roles such as service_role/anon, restore with --no-privileges as above; remaining errors, if any, must be reviewed, not ignored.)

# 5c. recount in the restored copy and diff against the source numbers
$env:PGPASSWORD_BAK = $env:PGPASSWORD; $env:PGPASSWORD = "local_only"
docker run --rm -e PGPASSWORD -v ${PWD}:/out postgres:17 psql -h host.docker.internal -p 5433 -U postgres -d postgres -v ON_ERROR_STOP=1 -A -F ',' -f /out/counts.sql | Tee-Object restored_row_counts.csv
docker run --rm -e PGPASSWORD -v ${PWD}:/out postgres:17 psql -h host.docker.internal -p 5433 -U postgres -d postgres -v ON_ERROR_STOP=1 -A -F ',' -f /out/checksums.sql | Tee-Object restored_checksums.csv
$env:PGPASSWORD = $env:PGPASSWORD_BAK
fc.exe source_row_counts.csv restored_row_counts.csv      # must report "no differences"
fc.exe source_checksums.csv  restored_checksums.csv       # must report "no differences"

docker rm -f pg-restore-check
```
The backup is **verified only if** both comparisons show no differences and 5b finished without unreviewed errors.

## 6. Extra checks to run (read-only SQL, paste results back)
```sql
-- legacy image URLs that still point at Supabase Storage
select 'products.image_url' src, count(*) from public.products where image_url ilike '%supabase.co%'
union all select 'products.images', count(*) from public.products where images::text ilike '%supabase.co%'
union all select 'product_colors.image_url', count(*) from public.product_colors where image_url ilike '%supabase.co%'
union all select 'order_items.image_url', count(*) from public.order_items where image_url ilike '%supabase.co%'
union all select 'categories.image_url', count(*) from public.categories where image_url ilike '%supabase.co%';
-- Postgres version (picks the right pg_dump)
show server_version;
```

## 7. Uploads backup (Hostinger disk — read-only copy)
hPanel → File Manager (or SSH): compress the folder that `UPLOAD_DIR` points to (`products/`, `categories/`, `orders/`) into `uploads_backup.zip` and download it.
Record the file count: SSH `find "$UPLOAD_DIR" -type f | wc -l`, or File Manager item counts. Keep the original folder untouched.

## 8. What to send back for review
`schema_public.sql`, `columns.csv`, `constraints.csv`, `indexes.csv`, `triggers.csv`, `functions.csv`, `sequences.csv`, `source_row_counts.csv`,
the step-6 results, and the result of `fc.exe` in 5c. **Not** `forher_full.dump` / the inserts file.
