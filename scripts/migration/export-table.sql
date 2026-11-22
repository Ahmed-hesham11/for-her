-- Read-only: exports public.:t as JSON lines to /out/:t.jsonl (numerics + timestamps as text for exactness) and writes the
-- table's row count, taken in the SAME snapshot, to /out/:t.count. The validator compares the two, so a file that is
-- complete JSON but missing rows (truncated at a line boundary) is rejected.
\set ON_ERROR_STOP on
SELECT CASE WHEN EXISTS (
  SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname=:'t' AND c.relkind='r'
) THEN 1 ELSE 0 END AS table_present \gset
\if :table_present
\else
\echo export failed: missing public table :t
\quit 1
\endif
BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ;
select format('select to_jsonb(r) from (select %s from public.%I) r;', string_agg(
  case when data_type='numeric' then format('%1$I::text as %1$I', column_name)
       when data_type='timestamp with time zone' then format('to_char(%1$I at time zone ''UTC'',''YYYY-MM-DD HH24:MI:SS.MS'') as %1$I', column_name)
       else format('%I', column_name) end, ', ' order by ordinal_position), table_name) as q
 from information_schema.columns where table_schema='public' and table_name=:'t' group by table_name \gset
\o /out/:t.jsonl
:q
\o
\o /out/:t.count
select count(*) from public.:"t";
\o
ROLLBACK;
