-- Filter the owner before ANY workspace projection, including future private
-- booking fields. Keep the installed projection and grants in either PR order.
do $migration$
declare
  source text := pg_get_functiondef('public.kitchen_workspace()'::regprocedure);
  target text := $old$with mine as (select id from private.kitchen_providers where owner_id = auth.uid())
  select jsonb_build_object($old$;
  guarded text := $new$with access as (select private.kitchen_account_enabled(auth.uid()) as enabled),
  mine as (select id from private.kitchen_providers where owner_id = auth.uid() and (select enabled from access))
  select jsonb_build_object(
    'access_blocked', not (select enabled from access),$new$;
begin
  if length(source) - length(replace(source,target,'')) <> length(target) then
    raise exception 'Unexpected kitchen_workspace owner lookup';
  end if;
  execute replace(source,target,guarded);
end;
$migration$;
