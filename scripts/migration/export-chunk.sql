-- Read-only: exports ONE chunk of public.:t as JSON lines, inside a previously exported snapshot (:snap).
-- Used by export-supabase-snapshot.mjs. Same column formatting as export-table.sql (numerics and timestamps as text), rows ordered by
-- primary key (or by row content for tables without one) so chunks are stable and disjoint. Variables: t, snap, off, lim, outfile.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\if :{?snap}
SET TRANSACTION SNAPSHOT :'snap';
\endif
select string_agg(
  case when data_type='numeric' then format('%1$I::text as %1$I', column_name)
       when data_type='timestamp with time zone' then format('to_char(%1$I at time zone ''UTC'',''YYYY-MM-DD HH24:MI:SS.MS'') as %1$I', column_name)
       else format('%I', column_name) end, ', ' order by ordinal_position) as cols
 from information_schema.columns where table_schema='public' and table_name=:'t' \gset
select coalesce(
  (select string_agg(format('t.%I', a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
     from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum = any(i.indkey)
    where i.indrelid = format('public.%I', :'t')::regclass and i.indisprimary),
  'to_jsonb(t)::text') as ord \gset
\o :outfile
select to_jsonb(r) from (select :cols from public.:"t" t order by :ord offset :off limit :lim) r;
\o
ROLLBACK;
