-- Edit and delete for restaurants and their logins. Goes with 322.
--
-- Only an empty listing is erased: no menu, login, claim, papers, orders or
-- money. Anything else is hidden and closed, and can be restored.
-- Undo: scripts/rollback-324-edit-delete-restaurants.sql.
set local lock_timeout='3s';

create function private.restaurant_delete_facts(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'live_orders', (select count(*) from public.orders where restaurant_id=p_id
      and status in ('placed','accepted','preparing','ready','picked_up','out_for_delivery')),
    'claim_waiting', exists(select from public.restaurant_claims where restaurant_id=p_id and status='pending'),
    'keeps_records', exists(select from public.orders where restaurant_id=p_id)
      or exists(select from public.menu_items where restaurant_id=p_id)
      or exists(select from public.merchant_staff where restaurant_id=p_id)
      or exists(select from public.restaurant_claims where restaurant_id=p_id)
      or exists(select from public.order_financials where restaurant_id=p_id)
      or exists(select from public.restaurant_settlements where restaurant_id=p_id)
      or exists(select from public.sponsored_placements where restaurant_id=p_id)
      or exists(select from public.delivery_jobs where requester_restaurant_id=p_id)
      or exists(select from private.founding_agreements where restaurant_id=p_id)
      or exists(select from private.on_the_spot_onboardings where restaurant_id=p_id)
      or exists(select from private.partner_terms_acceptances where restaurant_id=p_id)
      or exists(select from public.kyc_documents where subject_type::text='restaurant' and subject_id=p_id))
$$;

create function public.admin_restaurant_delete_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  if not exists(select from public.restaurants where id=p_id) then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  return private.restaurant_delete_facts(p_id);
end $$;

create function public.admin_remove_restaurant(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare facts jsonb;
begin
  perform private.require_admin_with_code();
  perform from public.restaurants where id=p_id for update;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  if private.is_removed('restaurant',p_id) then return 'hidden'; end if;
  facts:=private.restaurant_delete_facts(p_id);
  if (facts->>'live_orders')::int>0 then raise exception 'RESTAURANT_HAS_ORDERS' using errcode='23514'; end if;
  if (facts->>'claim_waiting')::boolean then raise exception 'CLAIM_PENDING' using errcode='23514'; end if;
  if (facts->>'keeps_records')::boolean then
    update public.restaurants set is_active=false, is_open=false, updated_at=now() where id=p_id;
    insert into private.removed_partners(kind,record_id,removed_by) values('restaurant',p_id,auth.uid());
    perform private.log_admin_change('hidden','restaurant',p_id);
    return 'hidden';
  end if;
  delete from public.restaurants where id=p_id;
  perform private.log_admin_change('deleted','restaurant',p_id);
  return 'deleted';
end $$;

-- A dashboard page opened before this release follows the same rules.
create or replace function public.admin_delete_restaurant(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_remove_restaurant(p_id);
end $$;

-- Back in the list, still hidden from customers and closed.
create function public.admin_restore_restaurant(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  delete from private.removed_partners where kind='restaurant' and record_id=p_id;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  perform private.log_admin_change('restored','restaurant',p_id);
end $$;

-- Phone and address, which the restaurant editor could not change until now.
create function public.admin_edit_restaurant_contact(p_id uuid, p_phone text, p_address text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  venue public.restaurants;
  v_phone text:=nullif(btrim(p_phone),'');
  v_address text:=nullif(btrim(p_address),'');
  changed text[]:='{}';
begin
  perform private.require_admin_with_code();
  select * into venue from public.restaurants where id=p_id for update;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  if private.is_removed('restaurant',p_id) then raise exception 'RESTAURANT_REMOVED' using errcode='23514'; end if;
  if v_phone is distinct from venue.phone then
    if v_phone is null or length(v_phone) not between 6 and 20 or v_phone ~ '[[:cntrl:]]' then raise exception 'INVALID_PHONE' using errcode='23514'; end if;
    changed:=changed||'phone'::text;
  end if;
  if v_address is distinct from venue.address then
    if length(v_address)>300 or v_address ~ '[[:cntrl:]]' or (v_address is null and venue.geo is null) then raise exception 'INVALID_ADDRESS' using errcode='23514'; end if;
    changed:=changed||'address'::text;
  end if;
  if changed='{}' then return; end if;
  update public.restaurants set phone=v_phone, address=v_address, updated_at=now() where id=p_id;
  perform private.log_admin_change('edited','restaurant',p_id,changed);
end $$;

create function public.admin_restaurant_logins(p_restaurant_id uuid)
returns table(profile_id uuid, email text, staff_role text, added_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return query select s.profile_id, a.email::text, s.staff_role, s.created_at
    from public.merchant_staff s join auth.users a on a.id=s.profile_id
    where s.restaurant_id=p_restaurant_id order by s.created_at, s.profile_id;
end $$;

-- p_role null takes the access away. The login itself stays, as a customer's,
-- unless it was made for the owner at the counter and never used for anything else.
create function public.admin_change_restaurant_login(p_restaurant_id uuid, p_profile_id uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare link public.merchant_staff;
begin
  perform private.require_admin_with_code();
  if p_role is not null and p_role not in ('owner','manager','staff') then raise exception 'INVALID_ROLE' using errcode='23514'; end if;
  perform from public.restaurants where id=p_restaurant_id for update;
  select * into link from public.merchant_staff where restaurant_id=p_restaurant_id and profile_id=p_profile_id for update;
  if not found then raise exception 'LOGIN_NOT_FOUND' using errcode='23514'; end if;
  if link.staff_role is not distinct from p_role then return; end if;
  -- Someone has to be able to open and close a restaurant that customers see.
  if coalesce(p_role,'staff')='staff' and link.staff_role in ('owner','manager')
     and exists(select from public.restaurants where id=p_restaurant_id and is_active)
     and not exists(select from public.merchant_staff where restaurant_id=p_restaurant_id and profile_id<>p_profile_id and staff_role in ('owner','manager')) then
    raise exception 'LAST_MANAGER' using errcode='23514';
  end if;
  if p_role is not null then
    update public.merchant_staff set staff_role=p_role where restaurant_id=p_restaurant_id and profile_id=p_profile_id;
    perform private.log_admin_change('edited','restaurant_login',p_profile_id,array['role']);
    return;
  end if;
  delete from public.merchant_staff where restaurant_id=p_restaurant_id and profile_id=p_profile_id;
  if not exists(select from public.merchant_staff where profile_id=p_profile_id) then
    if exists(select from auth.users where id=p_profile_id and email like '%@owners.sharmeats.online')
       and exists(select from public.users where id=p_profile_id and role='merchant_staff')
       and not exists(select from public.orders where user_id=p_profile_id)
       and not exists(select from public.support_messages where user_id=p_profile_id)
       and not exists(select from public.support_cases where customer_id=p_profile_id)
       and not exists(select from public.restaurant_claims where profile_id=p_profile_id)
       and not exists(select from public.delivery_jobs where requester_user_id=p_profile_id)
       and not exists(select from private.kitchen_providers where owner_id=p_profile_id) then
      delete from auth.users where id=p_profile_id;
    else
      update public.users set role='customer', updated_at=now() where id=p_profile_id and role='merchant_staff';
    end if;
  end if;
  perform private.log_admin_change('deleted','restaurant_login',p_profile_id);
end $$;

-- A deleted restaurant can't be shown, opened, claimed or given a login by another route.
create function private.guard_removed_restaurant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_removed('restaurant', case tg_table_name when 'restaurants' then (to_jsonb(new)->>'id')::uuid
      else (to_jsonb(new)->>'restaurant_id')::uuid end) then
    raise exception 'RESTAURANT_REMOVED' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_removed_restaurant before update of is_active,is_open on public.restaurants
for each row when (new.is_active or new.is_open) execute function private.guard_removed_restaurant();
create trigger guard_removed_restaurant_login before insert on public.merchant_staff
for each row execute function private.guard_removed_restaurant();
create trigger guard_removed_restaurant_claim before insert on public.restaurant_claims
for each row execute function private.guard_removed_restaurant();

-- Owners looking for their place don't find a deleted one. The rest is the
-- function as it was.
do $migration$
declare
  src text:=pg_get_functiondef('public.list_claimable_restaurants(text)'::regprocedure);
  anchor text:=$a$     where r.vertical_id = 'food'$a$;
begin
  if (length(src)-length(replace(src,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected claim search'; end if;
  execute replace(src,anchor,anchor||$b$
       and not private.is_removed('restaurant', r.id)$b$);
end $migration$;

revoke all on function private.restaurant_delete_facts(uuid), private.guard_removed_restaurant() from public, anon, authenticated;
revoke all on function public.admin_restaurant_delete_preview(uuid), public.admin_remove_restaurant(uuid),
  public.admin_restore_restaurant(uuid), public.admin_edit_restaurant_contact(uuid,text,text),
  public.admin_restaurant_logins(uuid), public.admin_change_restaurant_login(uuid,uuid,text) from public, anon;
grant execute on function public.admin_restaurant_delete_preview(uuid), public.admin_remove_restaurant(uuid),
  public.admin_restore_restaurant(uuid), public.admin_edit_restaurant_contact(uuid,text,text),
  public.admin_restaurant_logins(uuid), public.admin_change_restaurant_login(uuid,uuid,text) to authenticated;
notify pgrst,'reload schema';
