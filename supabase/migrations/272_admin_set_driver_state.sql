-- 272_admin_set_driver_state.sql
--
-- A new rider is created unapproved (provision_driver sets is_verified=false)
-- and cannot go online until approved. Nothing in the app could approve one:
-- KYC review only ever turns approval OFF on a rejection, and mig 081 rightly
-- stops a rider writing their own is_verified. Approval was SQL-only.
--
-- admin_set_driver_state lets an admin (with their second factor, via
-- require_admin) approve or un-approve a rider, and switch a rider on or off.
-- NULL leaves a field as it is. Un-approving or switching off also takes the
-- rider offline so dispatch stops offering them work at once.
--
-- Reversible: `drop function public.admin_set_driver_state(uuid, boolean, boolean);`

create or replace function public.admin_set_driver_state(
  p_driver_id uuid,
  p_verified  boolean default null,
  p_active    boolean default null
)
returns table (driver_id uuid, is_verified boolean, is_active boolean, status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.require_admin();

  if not exists (select 1 from public.drivers d where d.id = p_driver_id) then
    raise exception 'DRIVER_NOT_FOUND' using errcode = 'check_violation';
  end if;

  update public.drivers d
     set is_verified = coalesce(p_verified, d.is_verified),
         is_active   = coalesce(p_active, d.is_active),
         status      = case when p_verified is false or p_active is false then 'offline' else d.status end,
         updated_at  = now()
   where d.id = p_driver_id;

  return query
    select d.id, d.is_verified, d.is_active, d.status::text
      from public.drivers d
     where d.id = p_driver_id;
end;
$function$;

revoke all on function public.admin_set_driver_state(uuid, boolean, boolean) from public, anon;
grant execute on function public.admin_set_driver_state(uuid, boolean, boolean) to authenticated;
