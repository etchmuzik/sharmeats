-- 271_pin_helper_search_path.sql
--
-- Supabase's security advisor flags four small helper functions whose
-- search_path is not pinned (lint 0011, function_search_path_mutable). None of
-- them reads a table: they only build arrays, compare uuids or truncate dates.
-- Pinning the path changes no result and keeps a future caller from changing
-- what an unqualified name means inside them.
--
-- Reversible: `alter function ... reset search_path;`

alter function public.menu_items_staff_writable_columns() set search_path = public, pg_temp;
alter function private.delivery_filter(uuid, uuid) set search_path = public, pg_temp;
alter function private.cairo_delivery_bucket(text, timestamp with time zone) set search_path = public, pg_temp;
alter function private.legacy_delivery_terminal_time(jsonb, text) set search_path = public, pg_temp;

do $assert$
declare
  v_missing text;
begin
  select string_agg(n.nspname || '.' || p.proname, ', ')
    into v_missing
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname, p.proname) in (('public', 'menu_items_staff_writable_columns'),
                                    ('private', 'delivery_filter'),
                                    ('private', 'cairo_delivery_bucket'),
                                    ('private', 'legacy_delivery_terminal_time'))
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_missing is not null then
    raise exception '[271] search_path still unpinned on %', v_missing;
  end if;
end;
$assert$;
