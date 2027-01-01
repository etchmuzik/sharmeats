\set ON_ERROR_STOP on
-- The test database supplies the previous publication / dispatch entry
-- points, admin identity and the ability to take the only driver offline.
begin;
set local plpgsql.check_asserts=on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create extension postgis;
create schema private;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.admin',true),'')::uuid$$;
create function private.require_admin_with_code() returns void language plpgsql as $$
begin if auth.uid() is null then raise exception 'MFA_REQUIRED' using errcode='23514'; end if; end $$;
create function private.log_admin_change(text,text,uuid,text[]) returns void language sql as $$select$$;
create function private.partner_login(uuid,text[]) returns boolean language sql as $$select $1 is not null$$;
create function public.has_verified_mfa_factor(uuid) returns boolean language sql as $$ select true $$;
create function private.is_removed(text,uuid) returns boolean language sql as $$select false$$;
create table public.platform_settings(key text,value jsonb);
create type public.zone_type as enum ('naama','nabq');
create table public.zones(id zone_type,is_active boolean);
insert into zones values('naama',true);
create function public.nearest_drivers(geography,integer,integer) returns table(driver_id uuid) language sql stable as $$
  select gen_random_uuid() where current_setting('test.rider',true)='online' and $2=5000
$$;
create function public.driver_cod_capacity(uuid,uuid) returns table(outcome text) language sql stable as $$
  select coalesce(current_setting('test.capacity',true),'ok')
$$;
create function public.delivery_feasibility(uuid,geography) returns table(in_range boolean,distance_m int)
  language sql as $$select true,300$$;
create function public.resolve_zone_nearest(geography) returns public.zone_type language sql as $$select 'naama'::public.zone_type$$;
create table restaurants(id uuid primary key,description text,slug text,name text,zone zone_type,address text,geo geography,
  is_active boolean default false,is_open boolean default false,is_open_24h boolean,commission_pct numeric default 0,
  vertical_id text default 'food',merchant_type text default 'third_party',fulfillment_type text default 'platform',
  onboarding_status text default 'draft',accepts_cash boolean default true,accepts_card boolean default false,
  featured boolean,featured_manual boolean,terms_version text,terms_accepted_at timestamptz,founding_rate_until date,
  payout_holder text,payout_method text,payout_bank_name text,payout_iban text,payout_wallet text);
create table menu_items(id uuid primary key,restaurant_id uuid,price_egp int,is_available boolean,restock_at timestamptz);
create function public.item_in_stock(public.menu_items) returns boolean language sql as $$ select $1.is_available $$;
create table merchant_staff(restaurant_id uuid);
create table restaurant_claims(restaurant_id uuid);
create table orders(id uuid primary key default gen_random_uuid(),restaurant_id uuid,status text default 'placed',
  payment_method text default 'cash_on_delivery',assigned_driver_id uuid,fulfillment_type text default 'platform',
  dropoff_geo geography default st_point(34.33,27.91,4326),scheduled_for timestamptz,commission_pct_snapshot numeric default 15,item_recovery_id uuid,
  short_code text,restaurant_name text,placed_at timestamptz default now(),subtotal_egp integer,total_egp integer,
  kitchen_notes text,items jsonb,updated_at timestamptz default now());
create table order_assignments(order_id uuid,status text);
create function public.advance_order_status(uuid,text,text) returns void language sql as $$ update public.orders set status=$2 where id=$1 $$;
create function private.guard_partner_publication() returns trigger language plpgsql as $$
begin
  if new.vertical_id not in ('grocery','pharmacy') and new.is_active then
    raise exception 'ordinary merchant guard' using errcode='23514';
  end if;
  return new;
end $$;
create trigger publication before update of is_active,is_open on restaurants for each row execute function private.guard_partner_publication();
create function public.list_claimable_restaurants(text) returns setof uuid language sql as $$
  select r.id from public.restaurants r where not private.is_removed('restaurant', r.id)
$$;
create function public.loyalty_tier_sweep() returns setof uuid language sql as $$
  select r.id from public.restaurants r where r.merchant_type <> 'own_brand'
$$;
create function public.auto_accept_sweep() returns void language sql as $$
  update public.orders o set status='accepted' where o.status = 'placed'
$$;
create function public.dispatch_sweep() returns setof uuid language sql as $$
  select o.id from public.orders o where o.item_recovery_id is null and o.status in ('accepted','preparing','ready')
$$;
\ir ../migrations/341_independent_purchases.sql
create function pg_temp.refused(q text,msg text) returns void language plpgsql as $$
begin
  execute q;
  raise exception 'Unexpected success: %',q;
exception when check_violation then assert position(msg in sqlerrm)>0,sqlerrm;
end $$;
do $$
declare
  branch uuid:='8881c5bb-3e17-570f-8d4f-f96957e626d7'; other uuid:=gen_random_uuid();
  first_admin uuid:=gen_random_uuid(); dish uuid:=gen_random_uuid(); ticket uuid; second uuid;
begin
  assert not has_function_privilege('anon','public.independent_purchase_desk()','EXECUTE');
  assert not has_table_privilege('authenticated','private.independent_purchases','SELECT');
  perform pg_temp.refused('select public.independent_purchase_desk()','MFA_REQUIRED');
  insert into restaurants(id,slug,name,zone,address,geo) values
    (branch,'pizza-hut-naama-bay','Pizza Hut','naama','Test',st_point(34.33,27.91,4326)),(other,'other','Other','naama',null,null);
  insert into menu_items values(dish,branch,242,false);
  insert into private.purchase_branches(restaurant_id,slug,name,zone,address,geo)
    select id,slug,name,zone,address,geo from restaurants where id=branch;
  insert into private.purchase_prices(item_id,restaurant_id,base_egp) values(dish,branch,241.50);
  update menu_items set price_egp=(select sale_egp from private.purchase_prices),is_available=true;
  assert (select price_egp=266 from menu_items);
  perform pg_temp.refused('update menu_items set price_egp=293','priced purchase');
  perform pg_temp.refused(format('update restaurants set is_active=true where id=%L',other),'ordinary merchant guard');
  update restaurants set is_active=true where id=branch;
  assert (select array_agg(x)=array[other] from list_claimable_restaurants(null) x);
  assert not exists(select from private.sponsorable_restaurants where id=branch);
  perform pg_temp.refused(format('insert into merchant_staff values(%L)',branch),'managed by Sharm Eats');
  perform pg_temp.refused(format('insert into restaurant_claims values(%L)',branch),'managed by Sharm Eats');
  perform pg_temp.refused(format('update restaurants set payout_holder=''Test'' where id=%L',branch),'managed by Sharm Eats');
  perform set_config('test.admin',first_admin::text,true);
  perform pg_temp.refused(format('select set_purchase_shift(%L,true)',branch),'verified rider');
  perform set_config('test.rider','online',true);
  perform pg_temp.refused(format('insert into orders(restaurant_id) values(%L)',branch),'purchase_service_unavailable');
  perform set_purchase_shift(branch,true);
  perform pg_temp.refused(format('insert into orders(restaurant_id,payment_method) values(%L,''card'')',branch),'purchase_cash_only');
  assert (select array_agg(x)=array[other] from loyalty_tier_sweep() x);
  perform pg_temp.refused(format('insert into orders(restaurant_id,dropoff_geo) values(%L,null)',branch),'purchase_service_unavailable');
  perform set_config('test.capacity','blocked',true);
  perform pg_temp.refused(format('insert into orders(restaurant_id) values(%L)',branch),'purchase_service_unavailable');
  perform set_config('test.capacity','ok',true);
  insert into orders(restaurant_id) values(other),(branch);
  select id into ticket from orders where restaurant_id=branch;
  perform auto_accept_sweep();
  assert (select status='accepted' and commission_pct_snapshot=15 from orders where restaurant_id=other);
  assert (select status='placed' and commission_pct_snapshot=0 from orders where id=ticket);
  perform pg_temp.refused(format('update orders set status=''accepted'' where id=%L',ticket),'purchase desk');
  perform pg_temp.refused(format('select advance_purchase(%L,''purchase'',50,''X'')',ticket),'Claim');
  perform advance_purchase(ticket,'claim');
  perform advance_purchase(ticket,'claim');
  perform set_config('test.admin',gen_random_uuid()::text,true);
  perform pg_temp.refused(format('select advance_purchase(%L,''claim'')',ticket),'already claimed');
  perform set_config('test.admin',first_admin::text,true);
  assert not exists(select from dispatch_sweep() x where x=ticket);
  perform pg_temp.refused(format('insert into order_assignments values(%L,''offered'')',ticket),'Confirm');
  perform pg_temp.refused(format('select advance_purchase(%L,''ready'')',ticket),'receipt');
  perform pg_temp.refused(format('select advance_purchase(%L,''purchase'',10.001,''X'')',ticket),'amount');
  perform advance_purchase(ticket,'purchase',241.50,'A-10');
  perform advance_purchase(ticket,'purchase',241.50,'A-10');
  perform pg_temp.refused(format('select advance_purchase(%L,''purchase'',100,''Y'')',ticket),'already recorded');
  assert exists(select from dispatch_sweep() x where x=ticket);
  insert into order_assignments values(ticket,'offered');
  perform pg_temp.refused(format('update orders set status=''ready'' where id=%L',ticket),'purchase desk');
  perform advance_purchase(ticket,'ready');
  assert (independent_purchase_desk()#>>'{orders,0,status}')='ready';
  insert into orders(restaurant_id) values(branch) returning id into second;
  perform advance_purchase(second,'claim');
  perform pg_temp.refused(format('select advance_purchase(%L,''purchase'',241.50,''a-10'')',second),'already recorded');
  update orders set status='cancelled' where id=second;
  perform pg_temp.refused(format('select advance_purchase(%L,''purchase'',241.50,''a-11'')',second),'cancelled');
  perform advance_purchase(second,'reconcile',76.45,'A-11');
  assert (select o.status='cancelled' and p.cost_egp=76.45 and p.ready_at is null from orders o
    join private.independent_purchases p on p.order_id=o.id where o.id=second);
  assert not exists(select from dispatch_sweep() x where x=second);
  update private.purchase_branches set staffed_until=now()-interval '1 hour';
  perform pg_temp.refused(format('insert into orders(restaurant_id) values(%L)',branch),'purchase_service_unavailable');
  perform private.close_purchase_shifts();
  assert not exists(select from restaurants where is_open);
  perform set_purchase_shift(branch,true);
  perform set_config('test.rider','offline',true);
  perform pg_temp.refused(format('insert into orders(restaurant_id) values(%L)',branch),'purchase_service_unavailable');
  perform private.close_purchase_shifts();
  assert not exists(select from restaurants where is_open);
end $$;
-- Simulate pre-sale rollback only in this disposable database.
set constraints all immediate;
delete from private.independent_purchases;
\ir ../../scripts/rollback-341-independent-purchases.sql
do $$ begin
  assert not exists(select from restaurants where is_open or is_active);
  assert (select price_egp=242 and not is_available from menu_items);
  assert to_regclass('private.independent_purchases') is null;
end $$;
rollback;
