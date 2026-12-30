-- Made-up places and people in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
\set keep_signup_fixture 1
\ir 317_easier_restaurant_signup.test.sql

-- Stand-ins for what 322 and 324 read, only as wide as they need.
create function public.has_verified_mfa_factor(p uuid) returns boolean language sql stable as 'select true';
create function public.auth_aal() returns text language sql stable as $$select coalesce(nullif(current_setting('test.aal',true),''),'aal2')$$;
alter table public.users add constraint users_login foreign key(id) references auth.users(id) on delete cascade;
alter table public.merchant_staff add column created_at timestamptz default now(),
  add constraint staff_user foreign key(profile_id) references public.users(id) on delete cascade,
  add constraint staff_place foreign key(restaurant_id) references public.restaurants(id) on delete cascade;
create type public.vehicle_type as enum ('scooter','motorbike','bicycle','car');
create table public.driver_applications(id uuid,full_name text,phone text,city text,vehicle public.vehicle_type,status text,provisioned_driver_id uuid,review_reference text);
alter table public.drivers add column is_active boolean;
create function private.driver_can_work(uuid) returns boolean language sql as 'select false';
create function private.driver_has_live_job(uuid) returns boolean language sql as 'select false';
create table public.orders(id uuid default gen_random_uuid(),restaurant_id uuid,status text,user_id uuid,assigned_driver_id uuid);
create table public.delivery_jobs(requester_restaurant_id uuid,assigned_driver_id uuid,requester_user_id uuid,completed_at timestamptz,cancelled_at timestamptz,returned_at timestamptz);
create table public.driver_cash_ledger(driver_id uuid,delta_egp int);
create table public.order_assignments(driver_id uuid,status text,offer_expires_at timestamptz);
create table public.support_cases(customer_id uuid);
create table public.support_messages(user_id uuid);
create table private.kitchen_providers(owner_id uuid);
do $$ declare t text; begin
  foreach t in array array['public.delivery_proofs','public.driver_cash_entry_receipts','public.driver_cod_limit_events','public.driver_cod_overrides',
    'public.driver_earnings','public.driver_settlements','private.delivery_photo_reviews','private.delivery_trip_meter'] loop
    execute 'create table '||t||'(driver_id uuid)';
  end loop;
  foreach t in array array['public.order_financials','public.restaurant_settlements','public.sponsored_placements','private.founding_agreements','private.partner_terms_acceptances'] loop
    execute 'create table if not exists '||t||'(restaurant_id uuid)';
  end loop;
end $$;
create or replace function public.admin_delete_restaurant(p_id uuid) returns void language sql as 'delete from public.restaurants where id=p_id';
\ir ../migrations/322_edit_delete_drivers.sql
\ir ../migrations/324_edit_delete_restaurants.sql

create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    assert sqlerrm like p_error||'%', format('%s gave %s, not %s',p_sql,sqlerrm,p_error); return;
  end;
  raise exception '% was allowed',p_sql;
end $$;

do $$ declare
  admin uuid; f text;
  live uuid; owner uuid; -- Fixture Grill: approved, published closed, one owner
  counter uuid; counter_login uuid; -- Counter Cafe: signed up in person
  empty uuid; helper uuid:=gen_random_uuid(); o uuid; newcomer uuid:=gen_random_uuid();
begin
  select id into admin from public.users where role='admin';
  select id into live from public.restaurants where name='Fixture Grill';
  select profile_id into owner from public.merchant_staff where restaurant_id=live;
  select id into counter from public.restaurants where name='Counter Cafe';
  select profile_id into counter_login from public.merchant_staff where restaurant_id=counter;
  select id into empty from public.restaurants where name='Hadaba Grill';
  foreach f in array array['admin_restaurant_delete_preview(uuid)','admin_remove_restaurant(uuid)','admin_restore_restaurant(uuid)',
    'admin_edit_restaurant_contact(uuid,text,text)','admin_restaurant_logins(uuid)','admin_change_restaurant_login(uuid,uuid,text)'] loop
    assert not has_function_privilege('anon','public.'||f,'execute'), f;
    assert has_function_privilege('authenticated','public.'||f,'execute'), f;
  end loop;

  -- Only an admin with the code. The old Delete button's call follows the same rule.
  perform set_config('test.actor',owner::text,true);
  foreach f in array array['remove_restaurant(%L)','delete_restaurant(%L)','restore_restaurant(%L)','restaurant_logins(%L)','edit_restaurant_contact(%L,''01000000000'','''')'] loop
    perform pg_temp.fails(format('select public.admin_'||f,empty),'NOT_AUTHORIZED');
  end loop;
  perform set_config('test.actor',admin::text,true); perform set_config('test.aal','aal1',true);
  foreach f in array array['remove_restaurant(%L)','delete_restaurant(%L)','restore_restaurant(%L)','restaurant_logins(%L)','edit_restaurant_contact(%L,''01000000000'','''')'] loop
    perform pg_temp.fails(format('select public.admin_'||f,empty),'MFA_REQUIRED');
  end loop;
  perform set_config('test.aal','aal2',true);

  -- An empty listing is erased.
  assert public.admin_restaurant_delete_preview(empty)='{"live_orders":0,"claim_waiting":false,"keeps_records":false}';
  assert public.admin_remove_restaurant(empty)='deleted';
  assert not exists(select from public.restaurants where id=empty);
  perform pg_temp.fails(format('select public.admin_remove_restaurant(%L)',empty),'RESTAURANT_NOT_FOUND');

  -- A waiting claim or an order in progress: refused.
  select id into empty from public.restaurants where name='Listed Grill';
  insert into auth.users(id,email) values(newcomer,'newcomer@example.invalid'),(helper,'helper@example.invalid');
  insert into public.users(id,role) values(newcomer,'customer'),(helper,'customer');
  perform set_config('test.actor',newcomer::text,true);
  insert into public.restaurant_claims(restaurant_id,profile_id,contact_name,contact_phone,claimant_role,terms_version)
    values(empty,newcomer,'New Owner','01000000005','owner','2026-07-24-merchant-v1');
  perform set_config('test.actor',admin::text,true);
  perform pg_temp.fails(format('select public.admin_remove_restaurant(%L)',empty),'CLAIM_PENDING');
  update public.restaurant_claims set status='rejected' where restaurant_id=empty;
  insert into public.orders(restaurant_id,status) values(live,'ready') returning id into o;
  perform pg_temp.fails(format('select public.admin_delete_restaurant(%L)',live),'RESTAURANT_HAS_ORDERS');
  assert (select is_active from public.restaurants where id=live);
  update public.orders set status='delivered' where id=o;

  -- Logins: change the role, never leave a visible restaurant without someone in charge.
  assert (select count(*)=1 and min(l.staff_role)='owner' and min(l.email) like '%@example.invalid' from public.admin_restaurant_logins(live) l);
  perform pg_temp.fails(format('select public.admin_change_restaurant_login(%L,%L,null)',live,owner),'LAST_MANAGER');
  perform pg_temp.fails(format('select public.admin_change_restaurant_login(%L,%L,''staff'')',live,owner),'LAST_MANAGER');
  perform pg_temp.fails(format('select public.admin_change_restaurant_login(%L,%L,''boss'')',live,owner),'INVALID_ROLE');
  insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(helper,live,'staff');
  update public.users set role='merchant_staff' where id=helper;
  perform public.admin_change_restaurant_login(live,helper,'manager');
  perform public.admin_change_restaurant_login(live,owner,null);
  assert (select role='customer' from public.users where id=owner) and not exists(select from public.merchant_staff where profile_id=owner);
  perform pg_temp.fails(format('select public.admin_change_restaurant_login(%L,%L,null)',live,owner),'LOGIN_NOT_FOUND');
  -- A login made at the counter and used for nothing else goes completely.
  update auth.users set email='owner-201000000001@owners.sharmeats.online' where id=counter_login;
  perform public.admin_change_restaurant_login(counter,counter_login,null);
  assert not exists(select from auth.users where id=counter_login);

  -- With a menu, a login and an order: hidden and closed, and everything is kept.
  assert public.admin_remove_restaurant(live)='hidden' and public.admin_remove_restaurant(live)='hidden';
  assert (select not is_active and not is_open from public.restaurants where id=live);
  assert exists(select from public.menu_items where restaurant_id=live) and exists(select from public.orders where restaurant_id=live)
    and exists(select from public.merchant_staff where restaurant_id=live) and (select count(*)=3 from public.kyc_documents where subject_id=live);
  assert (select array_agg(x)=array[live] from public.admin_removed_partners('restaurant') x);
  perform pg_temp.fails(format('update public.restaurants set is_active=true where id=%L',live),'RESTAURANT_REMOVED');
  perform pg_temp.fails(format('insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(%L,%L,''staff'')',newcomer,live),'RESTAURANT_REMOVED');
  perform pg_temp.fails(format('select public.admin_edit_restaurant_contact(%L,''01000000000'',''x'')',live),'RESTAURANT_REMOVED');
  perform public.admin_restore_restaurant(live);
  assert (select not is_active from public.restaurants where id=live);
  update public.restaurants set is_active=true where id=live; -- the usual publishing checks passed again

  -- An owner can't find or claim a deleted listing.
  assert exists(select from public.list_claimable_restaurants('Listed Grill'));
  assert public.admin_remove_restaurant(empty)='hidden'; -- it had a claim once
  assert not exists(select from public.list_claimable_restaurants('Listed Grill'));
  perform set_config('test.actor',newcomer::text,true);
  perform pg_temp.fails(format('insert into public.restaurant_claims(restaurant_id,profile_id,contact_name,contact_phone,claimant_role,terms_version) values(%L,%L,''New Owner'',''01000000005'',''owner'',''v1'')',empty,newcomer),'RESTAURANT_REMOVED');
  perform set_config('test.actor',admin::text,true);

  -- Phone and address.
  perform public.admin_edit_restaurant_contact(live,' 01099999999 ','5 Peace Road');
  assert (select phone='01099999999' and address='5 Peace Road' from public.restaurants where id=live);
  assert (select fields=array['phone','address'] from private.admin_record_log where record_id=live order by id desc limit 1);
  perform pg_temp.fails(format('select public.admin_edit_restaurant_contact(%L,'''',''5 Peace Road'')',live),'INVALID_PHONE');
  perform pg_temp.fails(format('select public.admin_edit_restaurant_contact(%L,''01099999999'','''')',counter),'INVALID_ADDRESS'); -- no pin, so it needs its address
  assert not exists(select from private.admin_record_log l where (l.action,l.kind,l.fields)::text ~ '(010|Grill|Road|@)');
end $$;
\echo Restaurant and login edit, delete, hide and restore rules passed.
\if :{?keep_restaurant_fixture}
\else
rollback;
\endif
