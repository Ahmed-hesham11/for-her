select c.relname||' | '||t.tgname||' | '||pg_get_triggerdef(t.oid)||' | fn='||p.proname||' | enabled='||t.tgenabled::text
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_proc p on p.oid=t.tgfoid
where c.relnamespace='public'::regnamespace and not t.tgisinternal order by 1;
select '--INTERNAL_TRIGGERS(FK)='||count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid where c.relnamespace='public'::regnamespace and t.tgisinternal;
select '--EVENT_TRIGGERS='||count(*) from pg_event_trigger;
select '--FUNCS_COUNT='||count(*)||' non-agg' from pg_proc where pronamespace='public'::regnamespace;
