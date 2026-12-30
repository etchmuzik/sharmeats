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
create table public.zones(id text primary key, name_en text);
create table public.restaurants(
  id uuid primary key default gen_random_uuid(), name text not null, zone text references public.zones(id),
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
alter table public.drivers add primary key(id);
create type public.vehicle_type as enum ('scooter','motorbike','bicycle','car');
alter table public.drivers alter column id set default gen_random_uuid(),
  add column name text,add column phone text,add column vehicle public.vehicle_type,
  add column plate text,add column status text,add column is_active boolean,
  add column current_geo text,add column last_ping_at timestamptz,add column updated_at timestamptz;
create table public.platform_settings(key text primary key,value jsonb);
create table public.orders(id uuid primary key, status text);
create table public.order_assignments(id uuid default gen_random_uuid(),driver_id uuid,order_id uuid,status text,offer_expires_at timestamptz);
create function private.driver_has_live_job(p_driver_id uuid) returns boolean language sql stable as $$
  select exists(select from public.order_assignments a join public.orders o on o.id=a.order_id
    where a.driver_id=p_driver_id and a.status='accepted' and o.status in ('placed','accepted','preparing','ready','picked_up','out_for_delivery'))
$$;
-- Stand in for the PostGIS distance calculation on plain PostgreSQL.
create domain geography as text;
create function public.nearest_drivers(geography,integer,integer) returns setof uuid language sql stable as $$
  select d.id from public.drivers d
  where d.is_active and d.is_verified and d.status='online' and d.current_geo is not null
  limit $3
$$;
\ir ../migrations/108_driver_provisioning_and_applications.sql
\ir ../migrations/296_driver_readiness.sql
-- Seed a legacy row before upgrade; ensure migration does not lose it.
insert into public.driver_applications(full_name,phone,city,vehicle,status) values('Legacy','01000000999','naama','scooter','contacted');
\ir ../migrations/310_rider_application_portal.sql
set local plpgsql.check_asserts=on;
insert into public.zones(id,name_en) values ('naama','Naama Bay');
insert into auth.users(id,email) values('00000000-0000-0000-0000-000000000001','operator@example.invalid'),('00000000-0000-0000-0000-000000000002','rider@example.invalid'),('00000000-0000-0000-0000-000000000003','other@example.invalid');
insert into public.users(id,role) values('00000000-0000-0000-0000-000000000001','admin'),('00000000-0000-0000-0000-000000000002','customer'),('00000000-0000-0000-0000-000000000003','customer');
do $$ begin
  assert not has_table_privilege('anon','public.driver_applications','select,insert,update,delete');
  assert not has_table_privilege('authenticated','public.driver_applications','select,insert,update,delete');
  assert not has_function_privilege('anon','public.admin_rider_applications(boolean,integer)','execute');
  assert not has_function_privilege('anon','public.admin_review_rider_application(uuid,text,text)','execute');
  assert not has_function_privilege('anon','public.admin_link_rider_application(uuid,uuid)','execute');
  assert not has_function_privilege('authenticated','private.rider_application_public_state(public.driver_applications)','execute');
  assert exists(select 1 from public.driver_applications where full_name='Legacy' and status='contacted' and receipt_digest is null);
end $$;
set local role anon;
do $$ begin
  assert public.get_rider_application_status(repeat('b',64)) is null;
  assert public.get_rider_application_status('invalid') is null;
  begin perform public.submit_rider_application('short','Fixture','01000000000','naama','motorbike',true); raise exception 'invalid key accepted';
  exception when check_violation then assert sqlerrm='APPLICATION_INVALID'; end;
  begin perform public.submit_rider_application(repeat('a',64),'Fixture','invalid','naama','motorbike',true); raise exception 'invalid mobile accepted';
  exception when check_violation then assert sqlerrm='APPLICATION_INVALID'; end;
  begin perform public.submit_rider_application(repeat('a',64),'Fixture','01000000000','naama','motorbike',false); raise exception 'missing consent accepted';
  exception when check_violation then assert sqlerrm='APPLICATION_INVALID'; end;
  begin perform public.submit_rider_application(repeat('a',64),'Fixture','01000000000','invalid','motorbike',true); raise exception 'invalid zone accepted';
  exception when check_violation then assert sqlerrm='APPLICATION_INVALID'; end;
  assert public.submit_rider_application(repeat('a',64),'Fixture Rider','٠١٠٠٠٠٠٠٠٠٠','naama','motorbike',true)='new';
  assert public.get_rider_application_status(repeat('a',64))='new';
  assert public.submit_rider_application(repeat('a',64),'Overwrite','01100000000','other','car',true)='new';
  assert public.get_rider_application_status(repeat('b',64)) is null;
  assert public.submit_rider_application(repeat('b',64),'Second','+201000000000','naama','motorbike',true)='new';
  assert public.submit_rider_application(repeat('c',64),'Third','00201000000000','naama','motorbike',true)='new';
  begin perform public.submit_rider_application(repeat('d',64),'Fourth','01000000000','naama','motorbike',true); raise exception 'no per-number rate ceiling';
  exception when check_violation then assert sqlerrm='APPLICATION_UNAVAILABLE'; end;
  begin perform * from public.driver_applications; raise exception 'anon raw select'; exception when insufficient_privilege then null; end;
  begin perform public.admin_rider_applications(); raise exception 'anon review list'; exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert (select count(*)=3 from public.driver_applications where phone='+201000000000');
  assert (select full_name='Fixture Rider' and consent_at is not null and length(receipt_digest)=32 from public.driver_applications where receipt_digest=sha256(convert_to(repeat('a',64),'UTF8')));
  assert not exists(select from public.drivers);
end $$;
select set_config('test.app',(select id::text from public.driver_applications where full_name='Fixture Rider'),true);
set local role authenticated;
select set_config('test.actor','00000000-0000-0000-0000-000000000002',true);
do $$ begin
  begin perform public.admin_rider_applications(); raise exception 'non-admin review list'; exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
  begin perform public.admin_review_rider_application(current_setting('test.app')::uuid,'approved','phone check'); raise exception 'self approved'; exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
end $$;
select set_config('test.actor','00000000-0000-0000-0000-000000000001',true);
do $$ declare app uuid:=current_setting('test.app')::uuid; rider uuid; wrong uuid; begin
  assert (select count(*)=4 and min(total_count)=4 from public.admin_rider_applications());
  assert (select count(*)=3 and min(total_count)=4 from public.admin_rider_applications(false,1));
  perform public.admin_review_rider_application(app,'contacted');
  assert public.get_rider_application_status(repeat('a',64))='contacted';
  perform public.admin_review_rider_application(app,'needs_info');
  assert public.get_rider_application_status(repeat('a',64))='needs_info';
  begin perform public.admin_review_rider_application(app,'approved',null); raise exception 'approval without evidence'; exception when check_violation then assert sqlerrm='APPLICATION_PROOF_REQUIRED'; end;
  perform public.admin_review_rider_application(app,'approved','contact checked');
  assert public.get_rider_application_status(repeat('a',64))='approved';
  rider:=public.provision_driver('00000000-0000-0000-0000-000000000002','Fixture Rider','01000000000','motorbike','');
  wrong:=public.provision_driver('00000000-0000-0000-0000-000000000003','Other Driver','01100000001','car','');
  begin perform public.admin_link_rider_application(app,wrong); raise exception 'wrong driver linked'; exception when check_violation then assert sqlerrm='APPLICATION_DRIVER_MISMATCH'; end;
  assert (select matching_driver_id=rider from public.admin_rider_applications() where application_id=app);
  perform public.admin_link_rider_application(app,rider);
  perform public.admin_link_rider_application(app,rider); -- idempotent retry
  assert public.get_rider_application_status(repeat('a',64))='onboarding';
  begin perform public.admin_set_driver_state(rider,true,true); raise exception 'KYC bypassed'; exception when check_violation then assert sqlerrm='KYC_INCOMPLETE'; end;
  begin perform public.admin_review_rider_application(app,'rejected',null); raise exception 'linked intake changed'; exception when check_violation then assert sqlerrm='APPLICATION_CHANGED'; end;
  perform set_config('test.rider',rider::text,true);
end $$;
reset role;
do $$ declare rider uuid:=current_setting('test.rider')::uuid; doc text; evidence uuid; begin
  assert (select status='offline' and not is_verified from public.drivers where id=rider);
  foreach doc in array array['national_id','driving_license','vehicle_reg'] loop
    insert into storage.objects values('kyc','fixture/'||doc);
    insert into public.kyc_documents(subject_id,subject_type,doc_type,storage_path) values(rider,'driver',doc,'fixture/'||doc) returning id into evidence;
    perform public.review_kyc_document(evidence,true);
  end loop;
  perform public.admin_set_driver_state(rider,true,true);
  assert public.get_rider_application_status(repeat('a',64))='verified';
  assert not exists(select from public.admin_rider_applications() where application_id=current_setting('test.app')::uuid);
  assert exists(select from public.admin_rider_applications(true,0) where application_id=current_setting('test.app')::uuid);
  assert (select status='offline' from public.drivers where id=rider);
  perform public.admin_set_driver_state(rider,false,false);
  assert public.get_rider_application_status(repeat('a',64))='onboarding';
end $$;
-- Fill this disposable fixture's hourly admission allowance. A new random
-- mobile is refused without creating an application, while a lost-response
-- retry with its original key continues to resolve.
insert into public.driver_applications(full_name,phone,city,vehicle,receipt_digest,consent_at)
  select 'Load fixture', '+20150000'||lpad(i::text,4,'0'),'naama','motorbike',sha256(convert_to('load-fixture-'||i,'UTF8')),now()
  from generate_series(1,117) i;
set local role anon;
do $$ begin
  begin perform public.submit_rider_application(repeat('e',64),'Capacity fixture','01500000999','naama','motorbike',true); raise exception 'no global cap';
  exception when check_violation then assert sqlerrm='APPLICATION_UNAVAILABLE'; end;
  assert public.submit_rider_application(repeat('a',64),'Retry','01000000000','naama','motorbike',true)='onboarding';
end $$;
reset role;
\echo Rider application privacy, idempotency, review and work-eligibility gates passed.
-- 322 goes on from this fixture.
\if :{?keep_rider_fixture}
\else
rollback;
\endif
