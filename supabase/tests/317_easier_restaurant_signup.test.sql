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

\ir ../migrations/317_easier_restaurant_signup.sql
alter table public.zones add column if not exists name_ar text;
update public.zones set name_ar='خليج نعمة' where id='naama';

create function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'accepted: %', p_sql using errcode = 'P0001';
exception when check_violation then
  if sqlerrm <> p_code then raise; end if;
end $f$;

do $$
declare
  admin uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); counter uuid:=gen_random_uuid();
  r uuid; r2 uuid; doc text; path text;
begin
  if has_function_privilege('anon','public.list_claimable_restaurants(text)','execute')
    or not has_function_privilege('authenticated','public.list_claimable_restaurants(text)','execute')
    or has_function_privilege('anon','public.admin_onboard_restaurant_on_the_spot(uuid,text,text,uuid,text,text,text,double precision,double precision,text,text,text,text,text,text)','execute')
    then raise exception 'unsafe grants'; end if;
  insert into auth.users(id,email) select u, u::text||'@example.invalid' from unnest(array[admin,owner,counter]) u;
  insert into public.users(id,email,role) select id,email,'customer' from auth.users;
  update public.users set role='admin' where id=admin;

  -- No payout details: accepted. Half of them: refused, so nothing broken is stored.
  perform set_config('test.actor',owner::text,true);
  perform pg_temp.refused($q$select public.apply_as_restaurant('Fixture Grill','','{}'::public.food_cuisine_type[],'01000000000',null,'naama',
    27.9133,34.3267,false,15,30,'wallet','','','','A Owner','2026-07-24-merchant-v1')$q$,'PAYOUT_REQUIRED');
  r:=public.apply_as_restaurant('Fixture Grill','','{}'::public.food_cuisine_type[],'01000000000',null,'naama',
    27.9133,34.3267,false,15,30,'','','','','','2026-07-24-merchant-v1');
  if (public.partner_onboarding_checklist(r)->>'payout_ready')::boolean then raise exception 'payout invented'; end if;

  -- The rest being ready, approval still waits for the payout; the owner adds it once.
  foreach doc in array array['commercial_reg','tax_card','food_license'] loop
    path:=owner::text||'/restaurant-'||doc||'-1.jpg';
    insert into storage.objects values('kyc',path);
    insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path) values('restaurant',r,doc,path);
  end loop;
  perform set_config('test.actor',admin::text,true);
  perform public.review_kyc_document(id,true) from public.kyc_documents where subject_id=r;
  insert into public.menu_items(restaurant_id,price_egp) values (r,95);
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'PAYOUT_REQUIRED');
  perform set_config('test.actor',owner::text,true);
  perform public.submit_partner_payout(r,'A Owner','01000000000');
  perform set_config('test.actor',admin::text,true);
  perform public.approve_restaurant(r,'approve');
  if not exists(select from public.restaurants where id=r and is_active and not is_open) then raise exception 'not published closed'; end if;
  perform pg_temp.refused(format('update public.restaurants set geo=null where id=%L',r),'LOCATION_REQUIRED');

  -- The counter: no map fix needs an address, and half a point is refused.
  perform pg_temp.refused(format('select public.admin_onboard_restaurant_on_the_spot(%L,''owner'',''seen in person'',null,''Counter Cafe'',''01000000001'',''naama'')',counter),'LOCATION_REQUIRED');
  perform pg_temp.refused(format('select public.admin_onboard_restaurant_on_the_spot(%L,''owner'',''seen in person'',null,''Counter Cafe'',''01000000001'',''naama'',27.9,null,''12 King Street'')',counter),'GEO_OUT_OF_AREA');
  r2:=public.admin_onboard_restaurant_on_the_spot(counter,'owner','seen in person',null,'Counter Cafe','01000000001','naama',null,null,'12 King Street');
  if not exists(select from public.restaurants where id=r2 and geo is null and onboarding_status='submitted' and not is_active)
    or (public.partner_onboarding_checklist(r2)->>'location_set')::boolean then raise exception 'counter sign-up wrong'; end if;

  -- An unclaimed listing is found by its area's Arabic name; claimed ones never show.
  insert into public.restaurants(name,zone,onboarding_status) values ('Listed Grill','naama','live'),('Hadaba Grill','hadaba','live');
  if (select string_agg(name||'/'||coalesce(zone_name_ar,''),',') from public.list_claimable_restaurants('نعمة')) is distinct from 'Listed Grill/خليج نعمة'
    then raise exception 'Arabic area search wrong'; end if;
  if (select count(*) from public.list_claimable_restaurants('grill'))<>2 then raise exception 'name search changed'; end if;
  raise notice 'PASS 317 easier restaurant sign-up';
end $$;
-- 324 goes on from this fixture.
\if :{?keep_signup_fixture}
\else
rollback;
\endif
