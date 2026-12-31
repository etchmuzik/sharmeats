-- Takes away what 324_edit_delete_restaurants.sql added. Run it as one
-- transaction, before the one for 322. Erased listings don't come back. Places
-- it hid show again in the admin list, still hidden from customers.
begin;
drop trigger guard_removed_restaurant on public.restaurants;
drop trigger guard_removed_restaurant_login on public.merchant_staff;
drop trigger guard_removed_restaurant_claim on public.restaurant_claims;
do $undo$
declare
  src text:=pg_get_functiondef('public.list_claimable_restaurants(text)'::regprocedure);
  added text:=$b$
       and not private.is_removed('restaurant', r.id)$b$;
begin
  if strpos(src,added)=0 then raise exception 'Unexpected claim search'; end if;
  execute replace(src,added,'');
end $undo$;
create or replace function public.admin_delete_restaurant(p_id uuid) returns void
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  delete from public.restaurants where id = p_id;
  if not found then
    raise exception 'RESTAURANT_NOT_FOUND' using errcode = 'check_violation';
  end if;
end;
$$;
drop function public.admin_restaurant_delete_preview(uuid), public.admin_remove_restaurant(uuid),
  public.admin_restore_restaurant(uuid), public.admin_edit_restaurant_contact(uuid,text,text),
  public.admin_restaurant_logins(uuid), public.admin_change_restaurant_login(uuid,uuid,text),
  private.restaurant_delete_facts(uuid), private.guard_removed_restaurant();
delete from private.removed_partners where kind='restaurant';
commit;
notify pgrst,'reload schema';
