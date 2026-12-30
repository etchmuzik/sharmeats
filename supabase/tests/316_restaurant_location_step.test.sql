\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create table auth.users(id uuid primary key, is_anonymous boolean not null default false);
create function auth.uid() returns uuid language sql stable as
  $$select nullif(current_setting('test.actor', true), '')::uuid$$;
create type public.app_role as enum ('customer','driver','merchant_staff','dispatcher','admin');
create table public.users(
  id uuid primary key, email text, role public.app_role not null default 'customer',
  is_blocked boolean not null default false, updated_at timestamptz);
-- Stand-ins for the production helpers this migration calls.
create function public.auth_role() returns public.app_role language sql stable as
  $$select u.role from public.users u where u.id = auth.uid()$$;
create function public.require_admin() returns void language plpgsql as $$
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
end $$;
create type public.zone_type as enum ('naama','hadaba');
create table public.zones(id public.zone_type primary key, name_en text);
create table public.restaurants(
  id uuid primary key default gen_random_uuid(), name text not null, zone public.zone_type references public.zones(id),
  address text, cuisine_label text default '', vertical_id text not null default 'food', phone text,
  place_id text, is_active boolean not null default false, onboarding_status text not null default 'draft',
  terms_version text, terms_accepted_at timestamptz);
create table public.merchant_staff(
  profile_id uuid not null, restaurant_id uuid not null, staff_role text not null default 'staff',
  primary key (profile_id, restaurant_id));
grant usage on schema auth, public to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
grant select on public.users to authenticated;

create view public.ranking_integrity_audit as select r.id as restaurant_id, r.name, r.is_active from public.restaurants r;
grant select on public.ranking_integrity_audit to anon, authenticated;
\ir ../migrations/273_restaurant_claims.sql
\ir ../migrations/275_claim_search_no_guests.sql
\ir ../migrations/287_claim_recheck_and_audit_view.sql
create schema private;
create schema storage;
create table storage.objects(bucket_id text,name text);
alter table auth.users add column email text, add column email_confirmed_at timestamptz default now(),
  add column deleted_at timestamptz, add column banned_until timestamptz;
alter table public.restaurants add column merchant_type text not null default 'third_party',
  add column is_open boolean not null default true, add column payout_method text, add column payout_holder text,
  add column payout_wallet text, add column payout_iban text, add column payout_bank_name text,
  add column onboarding_rejection_reason text, add column updated_at timestamptz;
create table public.drivers(id uuid,profile_id uuid,is_verified boolean);
create table public.menu_items(restaurant_id uuid,is_available boolean default true,price_egp int);
create type public.kyc_doc_status as enum ('pending','approved','rejected');
create table public.kyc_documents(id uuid primary key default gen_random_uuid(),subject_type text,subject_id uuid,
  doc_type text,status public.kyc_doc_status default 'pending',review_note text,reviewed_by uuid,reviewed_at timestamptz,
  storage_path text,created_at timestamptz default now());
\ir ../migrations/223_admin_link_merchant_staff.sql
\ir ../migrations/295_partner_verification.sql
-- Extra stand-ins for 299 and 316: listing columns, service area and PostGIS shapes.
alter table public.zones add column is_active boolean not null default true;
insert into public.zones(id,name_en) values ('naama','Naama Bay'),('hadaba','Hadaba');
create domain public.geography as text;
create function public.st_makepoint(double precision,double precision) returns text language sql as $f$select $1||' '||$2$f$;
create function public.st_setsrid(text,integer) returns text language sql as $f$select $1$f$;
create function public.is_within_service_area(double precision,double precision) returns boolean language sql as
  $f$select $1 between 27.7 and 28.35 and $2 between 34.2 and 34.7$f$;
alter table public.restaurants add column slug text, add column cover_image text, add column geo text,
  add column commission_pct numeric default 15;
\ir ../migrations/299_on_the_spot_onboarding.sql
\ir ../migrations/312_owner_payout_step.sql
create type public.food_cuisine_type as enum ('egyptian');
create type public.cuisine_type as enum ('egyptian');
create table public.alerts(message text);
create function public.ops_alert(text) returns void language sql as 'insert into public.alerts values ($1)';
alter table public.restaurants add column description text, add column cuisines public.cuisine_type[],
  add column is_open_24h boolean, add column prep_time_low int, add column prep_time_high int, add column tourist_safe boolean;
-- 316 replaces this function in production, so keep its production access here.
create function public.apply_as_restaurant(text,text,public.food_cuisine_type[],text,text,public.zone_type,double precision,
  double precision,boolean,integer,integer,text,text,text,text,text,text) returns uuid language sql as 'select null::uuid';
revoke all on function public.apply_as_restaurant(text,text,public.food_cuisine_type[],text,text,public.zone_type,double precision,
  double precision,boolean,integer,integer,text,text,text,text,text,text) from public, anon;
\ir ../migrations/316_restaurant_location_step.sql

create function pg_temp.apply(p_address text, p_lat double precision, p_lng double precision) returns uuid language sql as $f$
  select public.apply_as_restaurant('Fixture Grill','','{}'::public.food_cuisine_type[],'01000000000',p_address,'naama',
    p_lat,p_lng,false,15,30,'wallet','','','01000000000','A Owner','2026-07-24-merchant-v1')
$f$;
create function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'accepted: %', p_sql using errcode = 'P0001';
exception when check_violation then
  if sqlerrm <> p_code then raise; end if;
end $f$;

do $$
declare
  admin uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); pinned uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  r uuid; r2 uuid; doc text; path text;
begin
  if has_function_privilege('anon','public.set_restaurant_location(uuid,double precision,double precision)','execute')
    or has_function_privilege('anon','public.partner_onboarding_checklist(uuid)','execute')
    or has_function_privilege('anon','public.apply_as_restaurant(text,text,public.food_cuisine_type[],text,text,public.zone_type,double precision,double precision,boolean,integer,integer,text,text,text,text,text,text)','execute')
    then raise exception 'unsafe grants'; end if;
  if (select count(*) from pg_proc where proname='apply_as_restaurant')<>1 then raise exception 'second overload'; end if;

  insert into auth.users(id,email) select u, u::text||'@example.invalid' from unnest(array[admin,owner,pinned,stranger]) u;
  insert into public.users(id,email,role) select id,email,'customer' from auth.users;
  update public.users set role='admin' where id=admin;

  -- With no pin a written address is required; half a pin or one outside Sharm is refused.
  perform set_config('test.actor',owner::text,true);
  perform pg_temp.refused('select pg_temp.apply(null,null,null)','LOCATION_REQUIRED');
  perform pg_temp.refused('select pg_temp.apply('' ab  '',null,null)','LOCATION_REQUIRED');
  perform pg_temp.refused('select pg_temp.apply(''12 King Street'',27.9,null)','GEO_OUT_OF_AREA');
  perform pg_temp.refused('select pg_temp.apply(''12 King Street'',null,34.3)','GEO_OUT_OF_AREA');
  perform pg_temp.refused('select pg_temp.apply(''12 King Street'',30.0,31.2)','GEO_OUT_OF_AREA');
  if exists(select from public.merchant_staff) then raise exception 'partial application'; end if;

  -- Address only: submitted and hidden, with no invented point.
  r:=pg_temp.apply('12 King Street',null,null);
  if not exists(select from public.restaurants where id=r and geo is null and address='12 King Street'
      and onboarding_status='submitted' and not is_active) then raise exception 'address-only application wrong'; end if;
  if not exists(select from public.alerts where message like '%map pin still to add') then raise exception 'team not told'; end if;
  if (public.partner_onboarding_checklist(r)->>'location_set')::boolean then raise exception 'pin invented'; end if;

  -- A pinned application still works as before and needs no address.
  perform set_config('test.actor',pinned::text,true);
  r2:=pg_temp.apply(null,27.9133,34.3267);
  if (select geo from public.restaurants where id=r2) is distinct from '34.3267 27.9133' then raise exception 'pin lost'; end if;
  if not (public.partner_onboarding_checklist(r2)->>'location_set')::boolean then raise exception 'pin not reported'; end if;

  -- Everything else ready: publication still waits for the pin.
  foreach doc in array array['commercial_reg','tax_card','food_license'] loop
    path:=owner::text||'/restaurant-'||doc||'-1.jpg';
    insert into storage.objects values('kyc',path);
    insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path) values('restaurant',r,doc,path);
  end loop;
  perform set_config('test.actor',admin::text,true);
  perform public.review_kyc_document(id,true) from public.kyc_documents where subject_id=r;
  insert into public.menu_items(restaurant_id,price_egp) values (r,95);
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'LOCATION_REQUIRED');

  -- Only this restaurant's owner or manager, or an admin, may set it, and only inside Sharm.
  perform set_config('test.actor',stranger::text,true);
  perform pg_temp.refused(format('select public.set_restaurant_location(%L,27.9,34.3)',r),'NOT_AUTHORIZED');
  perform set_config('test.actor',pinned::text,true);
  perform pg_temp.refused(format('select public.set_restaurant_location(%L,27.9,34.3)',r),'NOT_AUTHORIZED');
  perform set_config('test.actor',owner::text,true);
  perform pg_temp.refused(format('select public.set_restaurant_location(%L,30.0,31.2)',r),'GEO_OUT_OF_AREA');
  perform pg_temp.refused(format('select public.set_restaurant_location(%L,null,null)',r),'GEO_OUT_OF_AREA');
  alter table public.merchant_staff disable trigger user;
  update public.merchant_staff set staff_role='staff' where profile_id=owner;
  perform pg_temp.refused(format('select public.set_restaurant_location(%L,27.9,34.3)',r),'NOT_AUTHORIZED');
  update public.merchant_staff set staff_role='owner' where profile_id=owner;
  alter table public.merchant_staff enable trigger user;
  perform public.set_restaurant_location(r,27.90,34.30);
  perform public.set_restaurant_location(r,27.91,34.31);
  if (select geo from public.restaurants where id=r)<>'34.31 27.91' then raise exception 'pin not corrected'; end if;

  -- Then it publishes, closed, and the owner can no longer move the pin.
  perform set_config('test.actor',admin::text,true);
  perform public.approve_restaurant(r,'approve');
  if not exists(select from public.restaurants where id=r and is_active and not is_open) then raise exception 'not published closed'; end if;
  perform set_config('test.actor',owner::text,true);
  perform pg_temp.refused(format('select public.set_restaurant_location(%L,27.90,34.30)',r),'LOCATION_LOCKED');
  perform set_config('test.actor',admin::text,true);
  perform public.set_restaurant_location(r,27.90,34.30);
  raise notice 'PASS 316 restaurant location step';
end $$;
rollback;
