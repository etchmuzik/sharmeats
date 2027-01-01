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

\ir ../../scripts/rollback-338-owned-storefronts.sql
do $$ begin
  assert to_regprocedure('public.resolve_owned_storefronts(text,uuid)') is null;
  assert (select count(*)=33 from restaurants);
end $$;
rollback;
