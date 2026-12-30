-- Takes away what 322_edit_delete_drivers.sql added. Run it as one transaction.
-- Records already erased don't come back. Drivers it hid show again, still
-- switched off and not approved. The log of who changed what stays.
begin;
drop trigger guard_removed_driver_link on public.driver_applications;
drop trigger guard_removed_driver on public.drivers;
create or replace function private.rider_application_public_state(p_app public.driver_applications) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_app.status='approved' and p_app.provisioned_driver_id is not null then
      case when exists(select from public.drivers d where d.id=p_app.provisioned_driver_id
        and private.driver_can_work(d.profile_id)) then 'verified' else 'onboarding' end
    else p_app.status end
$$;
drop function public.admin_removed_partners(text), public.admin_driver_delete_preview(uuid),
  public.admin_edit_driver(uuid,text,text,public.vehicle_type,text), public.admin_delete_driver(uuid),
  public.admin_restore_driver(uuid), public.admin_edit_rider_application(uuid,text,text,text,public.vehicle_type),
  public.admin_delete_rider_application(uuid), private.guard_removed_driver(), private.driver_delete_facts(uuid),
  private.log_admin_change(text,text,uuid,text[]), private.is_removed(text,uuid), private.require_admin_with_code();
drop table private.removed_partners;
commit;
notify pgrst,'reload schema';
