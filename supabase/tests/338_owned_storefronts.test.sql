\set ON_ERROR_STOP on
-- Disposable fixture. Real PostGIS, zone assignment and delivery feasibility.
-- The other services expose their existing predicates with controllable inputs.
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create extension postgis;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.buyer',true),'')::uuid
$$;
create table public.users(id uuid primary key, is_blocked boolean default false, allowed text[]);
create function public.user_can_view_vertical(uuid,text) returns boolean language sql stable as $$
  select $2 = any(allowed) from public.users where id=$1
$$;
create table public.addresses(id uuid primary key, user_id uuid, geo geography(Point,4326));
create table public.platform_settings(key text primary key, value jsonb);
create type public.zone_type as enum ('naama','hadaba','nabq','old_market','soho','sharks_bay',
  'el_salam','mubarak_7','el_rowaisat','hay_el_nour','el_hadaba_residential');
create table public.zones(id zone_type primary key, centroid geography(Point,4326),
  boundary geography(Polygon,4326), is_active boolean default true);
create table public.restaurants(
  id uuid primary key, slug text unique, zone zone_type, vertical_id text, geo geography(Point,4326),
  merchant_type text default 'own_brand', onboarding_status text default 'approved', prep_time_high integer default 20,
  is_active boolean default true, is_open boolean default true, accepts_cash boolean default true
);
create table private.restaurant_service_settings(restaurant_id uuid primary key, weekly_hours jsonb, paused_until timestamptz);
create function private.service_open_reason(boolean,jsonb,timestamptz,timestamptz)
returns text language sql stable as $$
  select case when not $1 then 'manual_closed' when $3>$4 then 'paused'
              when $2='[]'::jsonb then 'outside_hours' else 'open' end
$$;
create table public.menu_items(
  restaurant_id uuid, is_available boolean, restock_at timestamptz, reviewed boolean default true,
  choices_available boolean default true, price_egp int default 30, requires_prescription boolean default false
);
create index on public.menu_items(restaurant_id);
create function private.shop_product_sellable(item public.menu_items) returns boolean language sql stable as $$
  select item.price_egp>0 and not item.requires_prescription and item.reviewed and item.choices_available
    and (item.is_available or item.restock_at<=statement_timestamp())
$$;
create table private.licences(restaurant_id uuid primary key);
create function private.pharmacy_signed_off(uuid) returns boolean language sql stable as $$
  select exists(select from private.licences where restaurant_id=$1)
$$;
create table private.fees(vertical_id text, zone zone_type, primary key(vertical_id,zone));
create function private.service_fee_matches(text,zone_type) returns boolean language sql stable as $$
  select exists(select from private.fees where vertical_id=$1 and zone=$2)
$$;
create function public.is_within_service_area(float8,float8) returns boolean language sql stable as $$
  select $1 between 27.70 and 28.35 and $2 between 34.20 and 34.70
$$;
\ir ../migrations/128_zone_distance_guard.sql
\ir ../migrations/186_busy_mode.sql
\ir ../migrations/338_owned_storefronts.sql

insert into platform_settings values ('max_delivery_radius_m','8000'),('dispatch_buffer_minutes','5'),('delivery_avg_speed_kmh','18');
insert into zones(id,centroid)
  select zone, st_setsrid(st_makepoint(34.33,27.90 + (n-1)*0.004),4326)::geography
  from unnest(enum_range(null::zone_type)) with ordinality as z(zone,n);
insert into private.fees select service,id from zones cross join unnest(array['grocery','pharmacy']) service;
insert into restaurants(id,slug,zone,vertical_id,geo)
  select gen_random_uuid(), 'sharm-eats-'||brand||'-'||replace(id::text,'_','-'), id, service, centroid
  from zones cross join (values ('groceries','grocery'),('market','grocery'),('pharmacy','pharmacy')) b(brand,service);
insert into private.licences select id from restaurants where vertical_id='pharmacy';
-- The only available grocery item in each branch is the 1,214th row.
insert into menu_items(restaurant_id,is_available)
  select id,false from restaurants cross join generate_series(1,1213) where slug like 'sharm-eats-groceries-%';
insert into menu_items(restaurant_id,is_available) select id,true from restaurants;
analyze menu_items;
set local test.buyer='00000000-0000-4000-8000-000000000001';
insert into users(id,allowed) values (auth.uid(),array['grocery','pharmacy','food']),
  ('00000000-0000-4000-8000-000000000002',array['grocery','pharmacy']);
insert into addresses select '00000000-0000-4000-8000-000000000003',auth.uid(),centroid from zones where id='naama';

-- Exercise the same grant used by signed-in customers and authenticated guest
-- accounts. No client needs direct access to the private tables.
set local role authenticated;
do $$ declare address_id uuid := '00000000-0000-4000-8000-000000000003'; begin
  assert not has_function_privilege('anon','public.resolve_owned_storefronts(text,uuid)','execute');
  assert (select count(*)=2 from public.resolve_owned_storefronts('grocery',address_id));
  assert not exists(select from public.resolve_owned_storefronts('food',address_id));
  assert not exists(select from public.resolve_owned_storefronts(null,address_id));
  assert not exists(select from public.resolve_owned_storefronts('grocery',gen_random_uuid()));
  assert not exists(select from public.resolve_owned_storefronts('grocery',null));
  perform set_config('test.buyer','00000000-0000-4000-8000-000000000002',true);
  assert not exists(select from public.resolve_owned_storefronts('grocery',address_id)), 'foreign address';
  perform set_config('test.buyer','',true);
  assert not exists(select from public.resolve_owned_storefronts('grocery',address_id)), 'missing subject';
end $$;
reset role;
set local test.buyer='00000000-0000-4000-8000-000000000001';

create function pg_temp.branch(brand text) returns text language sql stable as $$
  select r.slug from public.resolve_owned_storefronts(
    case when brand='pharmacy' then 'pharmacy' else 'grocery' end,
    '00000000-0000-4000-8000-000000000003'
  ) f join public.restaurants r on r.id=f.restaurant_id where f.storefront=brand
$$;
do $zones$
declare z zones; suffix text; pin uuid := '00000000-0000-4000-8000-000000000003';
begin
  assert (select count(*)=33 from restaurants);
  for z in select * from zones loop
    update addresses set geo=z.centroid;
    suffix := replace(z.id::text,'_','-');
    assert (select count(*)=2 from resolve_owned_storefronts('grocery',pin));
    assert (select count(*)=1 from resolve_owned_storefronts('pharmacy',pin));
    assert pg_temp.branch('groceries')='sharm-eats-groceries-'||suffix;
    assert pg_temp.branch('market')='sharm-eats-market-'||suffix;
    assert pg_temp.branch('pharmacy')='sharm-eats-pharmacy-'||suffix;
  end loop;
  update addresses set geo=(select centroid from zones where id='naama');
end $zones$;

savepoint clean;
do $routes$
declare home uuid := (select id from restaurants where slug='sharm-eats-groceries-naama');
  nearby uuid := (select id from restaurants where slug='sharm-eats-groceries-hadaba');
  next_id uuid := (select id from restaurants where slug='sharm-eats-groceries-nabq');
begin
  update restaurants set geo=(select centroid from zones where id='old_market') where id=home;
  assert pg_temp.branch('groceries')='sharm-eats-groceries-naama', 'same zone before shorter route';
  update restaurants set is_open=false where id=home;
  assert pg_temp.branch('groceries')='sharm-eats-groceries-hadaba', 'nearest eligible fallback';
  update restaurants set geo=(select geo from restaurants where id=nearby) where id=next_id;
  assert pg_temp.branch('groceries')=(select slug from restaurants where id=least(nearby,next_id)), 'stable distance tie';
  update zones set is_active=false where id='hadaba';
  assert pg_temp.branch('groceries')='sharm-eats-groceries-nabq', 'inactive pickup zone';
  update restaurants set geo=null where id=next_id;
  assert pg_temp.branch('groceries')='sharm-eats-groceries-old-market', 'unknown pickup distance';
  update platform_settings set value='300' where key='max_delivery_radius_m';
  assert pg_temp.branch('groceries') is null, 'no in-range fallback';
  assert pg_temp.branch('market')='sharm-eats-market-naama', 'brand independence';
  update addresses set geo=null;
  assert pg_temp.branch('market') is null, 'unknown drop-off distance';
  update addresses set geo=st_setsrid(st_makepoint(34.33,27.901),4326)::geography;
  update platform_settings set value='10' where key='service_zone_max_distance_m';
  assert pg_temp.branch('market') is null, 'valid radius but no delivery zone';
end $routes$;
rollback to clean;

do $gates$
declare home uuid := (select id from restaurants where slug='sharm-eats-market-naama');
begin
  -- The small delivery radius prevents a fallback from hiding a broken gate.
  update platform_settings set value='100' where key='max_delivery_radius_m';
  assert pg_temp.branch('market')='sharm-eats-market-naama';
  update restaurants set merchant_type='third_party' where id=home;
  assert pg_temp.branch('market') is null, 'third-party lookalike';
  update restaurants set merchant_type='own_brand',slug='sharm-eats-market-naama-extra' where id=home;
  assert pg_temp.branch('market') is null, 'partial slug';
  update restaurants set slug='sharm-eats-market-naama',zone='hadaba' where id=home;
  assert pg_temp.branch('market') is null, 'slug and zone disagree';
  update restaurants set zone='naama',vertical_id='pharmacy' where id=home;
  assert pg_temp.branch('market') is null, 'wrong vertical';
  update restaurants set vertical_id='grocery',is_active=false where id=home;
  assert pg_temp.branch('market') is null, 'hidden branch';
  update restaurants set is_active=true,onboarding_status='live' where id=home;
  assert pg_temp.branch('market') is null, 'unapproved import';
  update restaurants set onboarding_status='approved',accepts_cash=false where id=home;
  assert pg_temp.branch('market') is null, 'no COD';
  update restaurants set accepts_cash=true where id=home;
  insert into private.restaurant_service_settings values(home,null,now()+interval '1 hour');
  assert pg_temp.branch('market') is null, 'paused';
  update private.restaurant_service_settings set paused_until=null,weekly_hours='[]';
  assert pg_temp.branch('market') is null, 'outside hours';
  delete from private.restaurant_service_settings;
  update menu_items set is_available=false,restock_at=now()+interval '1 hour' where restaurant_id=home;
  assert pg_temp.branch('market') is null, 'no sellable item';
  update menu_items set restock_at=now()-interval '1 second' where restaurant_id=home;
  assert pg_temp.branch('market')='sharm-eats-market-naama', 'due restock';
  update menu_items set choices_available=false where restaurant_id=home;
  assert pg_temp.branch('market') is null, 'required choices sold out';
  update menu_items set choices_available=true,reviewed=false where restaurant_id=home;
  assert pg_temp.branch('market') is null, 'unreviewed product';
  delete from private.fees where zone='naama' and vertical_id='grocery';
  assert pg_temp.branch('groceries') is null, 'no matching fee';
  assert pg_temp.branch('pharmacy')='sharm-eats-pharmacy-naama';
  delete from private.licences;
  assert pg_temp.branch('pharmacy') is null, 'licence no longer current';
end $gates$;
rollback to clean;

do $visibility$ begin
  update users set allowed=array['grocery'] where id=auth.uid();
  assert pg_temp.branch('pharmacy') is null, 'private service hidden';
  assert pg_temp.branch('groceries')='sharm-eats-groceries-naama';
  update users set is_blocked=true where id=auth.uid();
  assert pg_temp.branch('groceries') is null, 'blocked account';
end $visibility$;
rollback to clean;

-- 339 uses the same 33 locations. Keep the 338 assertions above as the
-- rollback contract. Stand in for the identity, MFA and publication services.
alter table public.users add role text default 'customer',add display_name text;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,
  phone text,phone_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
create table public.merchant_staff(profile_id uuid,restaurant_id uuid,staff_role text,
  created_at timestamptz default now(),primary key(profile_id,restaurant_id));
create table public.drivers(profile_id uuid);
create table public.orders(restaurant_id uuid,vertical_id text);
create table public.restaurant_claims(restaurant_id uuid,profile_id uuid,status text);
create table private.menu_files(uploaded_by uuid,restaurant_id uuid);
create table private.sample_shops(restaurant_id uuid primary key);
create table private.removed_partners(record_id uuid primary key);
alter table public.restaurants add name text default 'Test',add address text,add phone text,
  add onboarding_rejection_reason text,add updated_at timestamptz,add terms_accepted_at timestamptz,add payout_holder text;

create function private.is_removed(text,uuid) returns boolean language sql stable as $$
  select exists(select from private.removed_partners where record_id=$2)
$$;
create function private.partner_login(uuid,text[]) returns boolean language sql stable as $$
  select exists(select from public.users u join auth.users a on a.id=u.id where u.id=$1
    and u.role=any($2) and not u.is_blocked and a.email_confirmed_at is not null and a.deleted_at is null
    and (a.banned_until is null or a.banned_until<=now()))
$$;
create function public.require_partner_admin() returns void language plpgsql stable as $$
begin
  if not private.partner_login(auth.uid(),array['admin']) then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
end $$;
create function private.require_admin_with_code() returns void language plpgsql stable as $$
begin
  perform public.require_partner_admin();
  if current_setting('test.factor',true) is distinct from 'verified'
     or current_setting('test.aal',true) is distinct from 'aal2' then raise exception 'MFA_REQUIRED' using errcode='23514'; end if;
end $$;
create function private.partner_mobile(p_number text) returns text language sql immutable as $$
  select '+20'||substring(p_number from '^(?:[+]20|0020|20|0)?(1[0125][0-9]{8})$')
$$;
-- Current 295 decision function with the 333 service expansion.
create function public.approve_restaurant(p_restaurant_id uuid,p_decision text,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare venue public.restaurants%rowtype;
begin
  perform public.require_partner_admin();
  select * into venue from public.restaurants where id=p_restaurant_id and onboarding_status in ('submitted','rejected')
    and not is_active and merchant_type='third_party' and vertical_id in ('food','grocery','pharmacy') for update;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  if p_decision='approve' then
    update public.restaurants set onboarding_status='approved',is_active=true,is_open=false,
      onboarding_rejection_reason=null,updated_at=now() where id=venue.id;
  elsif p_decision='reject' then
    if nullif(btrim(p_reason),'') is null then raise exception 'REASON_REQUIRED' using errcode='23514'; end if;
    update public.restaurants set onboarding_status='rejected',is_active=false,is_open=false,
      onboarding_rejection_reason=btrim(p_reason),updated_at=now() where id=venue.id;
  else raise exception 'INVALID_DECISION' using errcode='23514';
  end if;
end $$;
-- A real trigger on the decision write, with sentinel failures for missing
-- terms, payee, stock, COD and pharmacy sign-off. 339 must never bypass it.
create function private.test_publication() returns trigger language plpgsql as $$
begin
  if new.terms_accepted_at is null then raise exception 'TERMS_REQUIRED' using errcode='23514'; end if;
  if new.payout_holder is null then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
  if not new.accepts_cash then raise exception 'CASH_DISABLED' using errcode='23514'; end if;
  if not exists(select from public.menu_items m where m.restaurant_id=new.id and private.shop_product_sellable(m)) then
    raise exception 'MENU_EMPTY' using errcode='23514';
  end if;
  if new.vertical_id='pharmacy' and not private.pharmacy_signed_off(new.id) then
    raise exception 'SIGNOFF_REQUIRED' using errcode='23514';
  end if;
  return new;
end $$;
create trigger partner_publication_guard before update of is_active on public.restaurants
  for each row when (new.is_active and not old.is_active) execute function private.test_publication();

\ir ../migrations/339_store_pickups.sql

set local test.admin='00000000-0000-4000-8000-000000000004';
set local test.operator='00000000-0000-4000-8000-000000000005';
insert into public.users(id,role,display_name) values
  (current_setting('test.admin')::uuid,'admin','Admin'),(current_setting('test.operator')::uuid,'merchant_staff','Verified Operator');
insert into auth.users(id,email,email_confirmed_at,phone,phone_confirmed_at) values
  (current_setting('test.admin')::uuid,'admin@example.test',now(),null,null),
  (current_setting('test.operator')::uuid,'operator@example.test',now(),'+201000000001',now()),
  (auth.uid(),'customer@example.test',now(),null,null);
update restaurants set is_open=false,is_active=false,onboarding_status='draft',geo=null;
select set_config('test.shop',id::text,true) from restaurants where slug='sharm-eats-market-naama';
create function pg_temp.register_pickup(
  target uuid default current_setting('test.shop')::uuid, operator_id uuid default current_setting('test.operator')::uuid,
  kind text default 'warehouse', proof text default 'Verified agreement 42',
  lat float8 default 27.9001,lng float8 default 34.33, street text default 'Loading dock 3', mobile text default '01000000001'
) returns uuid language sql as $$
  select public.admin_register_store_pickup(target,operator_id,kind,proof,lat,lng,street,mobile)
$$;
create function pg_temp.refused(query text,reason text) returns void language plpgsql as $$
begin
  execute query;
  raise exception 'Expected % for %',reason,query;
exception when check_violation then
  assert sqlerrm=reason,format('Expected %s, got %s for %s',reason,sqlerrm,query);
end $$;

do $auth$ begin
  assert not has_function_privilege('anon','public.admin_register_store_pickup(uuid,uuid,text,text,float8,float8,text,text)','execute');
  assert not has_function_privilege('anon','public.admin_store_operator(text)','execute');
  assert not has_function_privilege('anon','public.admin_store_pickups()','execute');
  assert not has_table_privilege('authenticated','private.store_pickup_registrations','select,insert,update,delete');
  assert (select relrowsecurity from pg_class where oid='private.store_pickup_registrations'::regclass);
  perform pg_temp.refused('select pg_temp.register_pickup()','NOT_AUTHORIZED');
  perform pg_temp.refused('select public.admin_store_pickups()','NOT_AUTHORIZED');
  perform pg_temp.refused('select public.admin_store_operator(''operator@example.test'')','NOT_AUTHORIZED');
  perform set_config('test.buyer',current_setting('test.admin'),true);
  perform set_config('test.aal','aal2',true);
  perform pg_temp.refused('select pg_temp.register_pickup()','MFA_REQUIRED');
  perform set_config('test.factor','verified',true),set_config('test.aal','aal1',true);
  perform pg_temp.refused('select pg_temp.register_pickup()','MFA_REQUIRED');
  perform pg_temp.refused('select public.admin_store_pickups()','MFA_REQUIRED');
  perform pg_temp.refused('select public.admin_store_operator(''operator@example.test'')','MFA_REQUIRED');
  perform set_config('test.aal','aal2',true);
end $auth$;

savepoint unregistered;
do $eligibility$
declare shop uuid:=current_setting('test.shop')::uuid; op uuid:=current_setting('test.operator')::uuid;
begin
  assert (select count(*)=33 and bool_and(not registered and not registration_current) from admin_store_pickups());
  assert (select operator_profile_id=op and name='Verified Operator' from admin_store_operator(' Operator@EXAMPLE.TEST '));
  assert (select operator_profile_id=op from admin_store_operator('01000000001'));
  assert not exists(select from admin_store_operator('oper%'));
  assert not exists(select from admin_store_operator('customer@example.test'));
  update auth.users set phone_confirmed_at=null where id=op;
  assert not exists(select from admin_store_operator('01000000001'));
  update auth.users set phone_confirmed_at=now(),phone='01000000001';
  assert not exists(select from admin_store_operator('01000000001')), 'ambiguous verified mobile';
  perform pg_temp.refused('select pg_temp.register_pickup(operator_id=>''00000000-0000-4000-8000-000000000001'')','OPERATOR_NOT_ELIGIBLE');
  perform pg_temp.refused('select pg_temp.register_pickup(kind=>''restaurant'')','INVALID_PICKUP_TYPE');
  perform pg_temp.refused('select pg_temp.register_pickup(proof=>''  '')','PROOF_REQUIRED');
  perform pg_temp.refused('select pg_temp.register_pickup(street=>null)','INVALID_ADDRESS');
  perform pg_temp.refused('select pg_temp.register_pickup(mobile=>''1234'')','INVALID_PHONE');
  perform pg_temp.refused('select pg_temp.register_pickup(lat=>null)','GEO_OUT_OF_AREA');
  perform pg_temp.refused('select pg_temp.register_pickup(lat=>30.1)','GEO_OUT_OF_AREA');
  perform pg_temp.refused('select pg_temp.register_pickup(lat=>27.904)','PICKUP_ZONE_MISMATCH');
  update auth.users set email_confirmed_at=null where id=op;
  perform pg_temp.refused('select pg_temp.register_pickup()','OPERATOR_NOT_ELIGIBLE');
  update auth.users set email_confirmed_at=now() where id=op;
  insert into public.drivers values(op);
  perform pg_temp.refused('select pg_temp.register_pickup()','OPERATOR_NOT_ELIGIBLE');
  delete from public.drivers;
  insert into public.restaurant_claims values(gen_random_uuid(),op,'pending');
  perform pg_temp.refused('select pg_temp.register_pickup()','OPERATOR_NOT_ELIGIBLE');
  delete from public.restaurant_claims;
  insert into private.menu_files values(op,null);
  perform pg_temp.refused('select pg_temp.register_pickup()','OPERATOR_PENDING_UPLOADS');
  delete from private.menu_files;
  update restaurants set merchant_type='third_party' where id=shop;
  perform pg_temp.refused('select pg_temp.register_pickup()','PICKUP_DRAFT_REQUIRED');
  update restaurants set merchant_type='own_brand',slug=slug||'-extra' where id=shop;
  perform pg_temp.refused('select pg_temp.register_pickup()','PICKUP_DRAFT_REQUIRED');
  update restaurants set slug='sharm-eats-market-naama',vertical_id='pharmacy' where id=shop;
  perform pg_temp.refused('select pg_temp.register_pickup()','PICKUP_DRAFT_REQUIRED');
  update restaurants set vertical_id='grocery',onboarding_status='submitted' where id=shop;
  perform pg_temp.refused(format('select approve_restaurant(%L,''approve'')',shop),'PICKUP_REVIEW_REQUIRED');
  assert not exists(select from private.store_pickup_registrations);
  assert not exists(select from merchant_staff);
end $eligibility$;
rollback to unregistered;

set local role authenticated;
do $$ begin
  assert pg_temp.register_pickup()=current_setting('test.shop')::uuid;
  assert (select count(*)=1 from admin_store_pickups() where registered and registration_current);
end $$;
reset role;

savepoint registered;
do $review$
declare shop uuid:=current_setting('test.shop')::uuid; op uuid:=current_setting('test.operator')::uuid;
  approve text:=format('select approve_restaurant(%L,''approve'')',shop);
begin
  assert (select onboarding_status='submitted' and not is_active and not is_open and merchant_type='own_brand'
    and terms_accepted_at is null and payout_holder is null and phone='+201000000001' and address='Loading dock 3'
    from restaurants where id=shop);
  assert (select role='merchant_staff' from users where id=op);
  assert (select count(*)=1 and bool_and(profile_id=op and restaurant_id=shop and staff_role='manager') from merchant_staff);
  assert (select registered_by=auth.uid() and operator_profile_id=op and site_type='warehouse'
    and proof_reference='Verified agreement 42' from private.store_pickup_registrations where restaurant_id=shop);
  assert (select count(*)=33 from menu_items where is_available);
  perform pg_temp.refused('select pg_temp.register_pickup()','PICKUP_DRAFT_REQUIRED');
  perform set_config('test.aal','aal1',true);
  perform pg_temp.refused(approve,'MFA_REQUIRED');
  perform set_config('test.aal','aal2',true);
  perform pg_temp.refused(format('select approve_restaurant(%L,''reject'')',shop),'REASON_REQUIRED');
  perform approve_restaurant(shop,'reject','Check papers');
  assert (select onboarding_status='rejected' and not is_active and not is_open and onboarding_rejection_reason='Check papers'
    from restaurants where id=shop);
  perform pg_temp.refused(approve,'TERMS_REQUIRED');
  update restaurants set terms_accepted_at=now() where id=shop;
  perform pg_temp.refused(approve,'PAYOUT_REQUIRED');
  update restaurants set payout_holder='Fixture',accepts_cash=false where id=shop;
  perform pg_temp.refused(approve,'CASH_DISABLED');
  update restaurants set accepts_cash=true where id=shop;
  update menu_items set is_available=false where restaurant_id=shop;
  perform pg_temp.refused(approve,'MENU_EMPTY');
  update menu_items set is_available=true where restaurant_id=shop;
  update restaurants set phone='+201000000002' where id=shop;
  perform pg_temp.refused(approve,'PICKUP_REVIEW_REQUIRED');
  update restaurants set phone='+201000000001',geo=(select centroid from zones where id='naama') where id=shop;
  perform pg_temp.refused(approve,'PICKUP_REVIEW_REQUIRED');
  update restaurants set geo=(select geo from private.store_pickup_registrations where restaurant_id=shop) where id=shop;
  update merchant_staff set staff_role='staff' where restaurant_id=shop;
  perform pg_temp.refused(approve,'PICKUP_REVIEW_REQUIRED');
  update merchant_staff set staff_role='manager' where restaurant_id=shop;
  update auth.users set email='replacement@example.test' where id=op;
  perform pg_temp.refused(approve,'PICKUP_REVIEW_REQUIRED');
  update auth.users set email='operator@example.test' where id=op;
  perform approve_restaurant(shop,'approve');
  assert (select onboarding_status='approved' and is_active and not is_open from restaurants where id=shop);
  update auth.users set banned_until=now()+interval '1 hour' where id=op;
  perform pg_temp.refused(format('update restaurants set is_open=true where id=%L',shop),'PICKUP_REVIEW_REQUIRED');
  update auth.users set banned_until=now()-interval '1 hour' where id=op;
  update restaurants set is_open=true where id=shop;
  insert into orders values(shop,'grocery');
  perform set_config('test.buyer','00000000-0000-4000-8000-000000000001',true);
  assert pg_temp.branch('market')='sharm-eats-market-naama';
  update users set is_blocked=true where id=op;
  assert pg_temp.branch('market') is null, 'operator suspended after the shop opened';
  perform pg_temp.refused(format('insert into orders values(%L,''grocery'')',shop),'MERCHANT_CLOSED');
  update users set is_blocked=false where id=op;
  delete from merchant_staff where restaurant_id=shop;
  assert pg_temp.branch('market') is null, 'manager removed while open';
  perform pg_temp.refused(format('insert into orders values(%L,''grocery'')',shop),'MERCHANT_CLOSED');
  assert (select count(*)=1 from orders), 'existing order still present';
end $review$;
rollback to registered;

do $pharmacy$
declare shop uuid:=(select id from restaurants where slug='sharm-eats-pharmacy-naama');
begin
  perform pg_temp.register_pickup(target=>shop,kind=>'partner');
  assert (select site_type='partner' and registration_current from admin_store_pickups() where restaurant_id=shop);
  update restaurants set terms_accepted_at=now(),payout_holder='Fixture' where id=shop;
  delete from private.licences where restaurant_id=shop;
  perform pg_temp.refused(format('select approve_restaurant(%L,''approve'')',shop),'SIGNOFF_REQUIRED');
  assert (select not is_active and not is_open from restaurants where id=shop);
end $pharmacy$;
rollback to registered;

-- Independent merchants continue to use the existing decision and order path.
do $independent$
declare shop uuid:=(select id from restaurants where slug='sharm-eats-groceries-hadaba');
begin
  update restaurants set merchant_type='third_party',onboarding_status='submitted',terms_accepted_at=now(),payout_holder='Fixture'
    where id=shop;
  perform approve_restaurant(shop,'approve');
  assert (select is_active and not is_open from restaurants where id=shop);
  update restaurants set is_open=true where id=shop;
  insert into orders values(shop,'grocery');
  assert not exists(select from private.store_pickup_registrations where restaurant_id=shop);
end $independent$;
rollback to registered;

-- A tiny synthetic zone boundary lets us check a true tie and two pins on
-- opposite sides separated by less than one reported metre. Both pickups
-- resolve to their own zones. The customer's pin is in the first zone.
savepoint distances;
do $nearest$
declare home uuid := (select id from restaurants where slug='sharm-eats-groceries-naama');
  nearby uuid := (select id from restaurants where slug='sharm-eats-groceries-hadaba');
  buyer constant text:='00000000-0000-4000-8000-000000000001';
begin
  update zones set centroid=st_setsrid(st_makepoint(case id when 'naama' then 34.3125 else 34.34375 end,27.90625),4326)::geography
    where id in ('naama','hadaba');
  update zones set boundary=st_makeenvelope(34.327,27.905,34.329,27.907,4326)::geography where id='naama';
  perform pg_temp.register_pickup(target=>home,lat=>27.90625,lng=>34.3125);
  perform pg_temp.register_pickup(target=>nearby,lat=>27.90625,lng=>34.34375,kind=>'partner');
  update restaurants set terms_accepted_at=now(),payout_holder='Fixture' where id in (home,nearby);
  perform approve_restaurant(home,'approve'), approve_restaurant(nearby,'approve');
  update restaurants set is_open=true where id in (home,nearby);
  perform set_config('test.buyer',buyer,true);
  update addresses set geo=st_setsrid(st_makepoint(34.328125,27.90625),4326)::geography;
  assert pg_temp.branch('groceries')='sharm-eats-groceries-naama', 'zone breaks a true distance tie';
  update addresses set geo=st_setsrid(st_makepoint(34.3281251,27.90625),4326)::geography;
  assert (select resolve_zone_nearest(geo)='naama' from addresses);
  assert (select count(distinct f.distance_m)=1 from restaurants r cross join addresses a
    cross join lateral delivery_feasibility(r.id,a.geo) f where r.id in (home,nearby));
  assert pg_temp.branch('groceries')='sharm-eats-groceries-hadaba', 'closer partner pickup beats same zone warehouse';
  update menu_items set is_available=false where restaurant_id=nearby;
  assert pg_temp.branch('groceries')='sharm-eats-groceries-naama', 'sold out fallback';
  update platform_settings set value='100' where key='max_delivery_radius_m';
  assert pg_temp.branch('groceries') is null, 'no pickup within configured radius';
end $nearest$;
rollback to distances;

\ir ../../scripts/rollback-339-store-pickups.sql
do $$ begin
  assert to_regprocedure('public.admin_store_pickups()') is null;
  assert (select count(*)=1 from private.store_pickup_registrations), 'evidence retained';
  assert position('private.store_pickup_current' in pg_get_functiondef('public.resolve_owned_storefronts(text,uuid)'::regprocedure))=0;
  perform pg_temp.refused(format('select approve_restaurant(%L,''approve'')',current_setting('test.shop')),'RESTAURANT_NOT_FOUND');
end $$;
\ir ../../scripts/rollback-338-owned-storefronts.sql
do $$ begin
  assert to_regprocedure('public.resolve_owned_storefronts(text,uuid)') is null;
  assert (select count(*)=33 from restaurants);
end $$;
rollback;
