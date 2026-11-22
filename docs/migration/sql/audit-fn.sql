select '### '||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'||E'\n'
 ||'returns: '||pg_get_function_result(p.oid)||E'\n'
 ||'kind: '||p.prokind::text||' | lang: '||l.lanname||' | security: '||case when p.prosecdef then 'DEFINER' else 'INVOKER' end||' | volatility: '||p.provolatile::text||' | owner: '||pg_get_userbyid(p.proowner)||E'\n'
 ||'config: '||coalesce(array_to_string(p.proconfig,','),'-')||E'\n'
 ||'acl: '||coalesce(p.proacl::text,'default(PUBLIC execute)')||E'\n'
 ||'```sql'||E'\n'||pg_get_functiondef(p.oid)||E'\n```\n'
from pg_proc p join pg_language l on l.oid=p.prolang
where p.pronamespace='public'::regnamespace and p.prokind in ('f','p','a','w')
order by p.proname, 1;
