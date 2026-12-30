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
create function storage.foldername(name text) returns text[] language sql immutable as $$select string_to_array(name,'/')$$;
create table storage.objects(bucket_id text,name text);
alter table auth.users add column email text, add column email_confirmed_at timestamptz default now(),
  add column deleted_at timestamptz, add column banned_until timestamptz;
alter table public.restaurants add column merchant_type text not null default 'third_party',
  add column is_open boolean not null default true, add column payout_method text, add column payout_holder text,
  add column payout_wallet text, add column payout_iban text, add column payout_bank_name text,
  add column onboarding_rejection_reason text, add column updated_at timestamptz;
create table public.drivers(id uuid,profile_id uuid,is_verified boolean);
create table public.menu_items(restaurant_id uuid,is_available boolean default true,price_egp int);
create type public.kyc_subject_type as enum ('driver','restaurant');
create type public.kyc_doc_status as enum ('pending','approved','rejected');
create table public.kyc_documents(id uuid primary key default gen_random_uuid(),subject_type public.kyc_subject_type,subject_id uuid,
  doc_type text,status public.kyc_doc_status default 'pending',review_note text,reviewed_by uuid,reviewed_at timestamptz,
  storage_path text,created_at timestamptz default now());
\ir ../migrations/223_admin_link_merchant_staff.sql
\ir ../migrations/295_partner_verification.sql


-- What 321 replaces in production: the policies and the 203 reader.
create function public.auth_aal() returns text language sql stable as $$select nullif(current_setting('test.aal',true),'')$$;
create function public.is_merchant_staff(p uuid) returns boolean language sql stable security definer as
  $$select exists(select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=p)$$;
create policy "kyc_read_own_or_admin" on storage.objects for select to authenticated using (true);
create policy kyc_documents_select on public.kyc_documents for select using (true);
alter table storage.objects enable row level security;
alter table public.kyc_documents enable row level security;
grant usage on schema storage to authenticated;
grant select on storage.objects,public.kyc_documents,public.drivers,public.merchant_staff to authenticated;
create function public.my_kyc_documents(p_subject_type public.kyc_subject_type,p_subject_id uuid)
  returns setof public.kyc_documents language sql stable as 'select * from public.kyc_documents';

\ir ../migrations/321_document_review.sql

create function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'accepted: %', p_sql using errcode = 'P0001';
exception when check_violation then
  if sqlerrm <> p_code then raise; end if;
end $f$;
-- What one signed-in person can read directly, as the apps and the API do.
create function pg_temp.readable(p_actor uuid,p_aal text) returns text language plpgsql as $f$
declare files int; rows int; mine int;
begin
  perform set_config('test.actor',p_actor::text,true), set_config('test.aal',p_aal,true);
  set local role authenticated;
  select count(*) into files from storage.objects;
  select count(*) into rows from public.kyc_documents;
  select count(*) into mine from public.my_kyc_documents('driver',(select subject_id from public.kyc_documents where subject_type='driver' limit 1));
  reset role;
  return files||'/'||rows||'/'||mine;
end $f$;
set local plpgsql.check_asserts=on;

do $$
declare
  admin uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); rider_login uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  claimant uuid:=gen_random_uuid(); r uuid; r2 uuid; rider uuid:=gen_random_uuid(); c uuid; doc text; path text;
  first_photo uuid; second_photo uuid; state jsonb;
begin
  assert not has_function_privilege('anon','public.can_review_documents()','execute');
  assert not has_function_privilege('anon','public.my_kyc_documents(public.kyc_subject_type,uuid)','execute');
  assert not has_function_privilege('anon','public.review_kyc_document(uuid,boolean,text)','execute');
  assert not has_function_privilege('authenticated','private.partner_documents_ready(uuid,text)','execute');
  insert into auth.users(id,email) select u,u::text||'@example.invalid' from unnest(array[admin,owner,rider_login,stranger,claimant]) u;
  insert into public.users(id,email,role) select id,email,'customer' from auth.users;
  update public.users set role='admin' where id=admin;
  update public.users set role='driver' where id=rider_login;
  insert into public.drivers values(rider,rider_login,true);
  insert into public.restaurants(name) values('Fixture Grill') returning id into r;
  update public.restaurants set onboarding_status='submitted',terms_accepted_at=now(),terms_version='2026-07-24-merchant-v1',
    payout_method='wallet',payout_holder='A Owner',payout_wallet='01000000000' where id=r;
  perform set_config('test.actor',admin::text,true);
  insert into public.merchant_staff values(owner,r,'owner');
  update public.users set role='merchant_staff' where id=owner;
  insert into public.menu_items(restaurant_id,price_egp) values(r,95);

  foreach doc in array array['commercial_reg','tax_card','food_license'] loop
    path:=owner::text||'/restaurant-'||doc||'-1.jpg';
    insert into storage.objects values('kyc',path);
    insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path) values('restaurant',r,doc,path);
  end loop;
  path:=rider_login::text||'/driver-national_id-1.jpg';
  insert into storage.objects values('kyc',path);
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path) values('driver',rider,'national_id',path);

  -- Files, rows and the reader function: an admin needs the authenticator code; people see their own only.
  assert pg_temp.readable(admin,'aal2')='4/4/1', 'verified admin: '||pg_temp.readable(admin,'aal2');
  assert pg_temp.readable(admin,'aal1')='0/0/0', 'password-only admin can read papers';
  assert pg_temp.readable(admin,'')='0/0/0', 'admin with no assurance level can read papers';
  assert pg_temp.readable(owner,'aal1')='3/3/0', 'owner: '||pg_temp.readable(owner,'aal1');
  assert pg_temp.readable(rider_login,'aal1')='1/1/1', 'rider: '||pg_temp.readable(rider_login,'aal1');
  assert pg_temp.readable(stranger,'aal2')='0/0/0', 'stranger can read papers';

  -- A retaken photo: the older one can't be approved or refused, so nobody is told twice or taken off duty.
  perform set_config('test.actor',admin::text,true);
  select id into first_photo from public.kyc_documents where subject_id=rider;
  insert into storage.objects values('kyc',rider_login::text||'/driver-national_id-2.jpg');
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path)
    values('driver',rider,'national_id',rider_login::text||'/driver-national_id-2.jpg') returning id into second_photo;
  update public.kyc_documents set created_at=now()+interval '1 minute' where id=second_photo;
  perform pg_temp.refused(format('select public.review_kyc_document(%L,false,''old photo'')',first_photo),'DOCUMENT_SUPERSEDED');
  perform pg_temp.refused(format('select public.review_kyc_document(%L,true)',first_photo),'DOCUMENT_SUPERSEDED');
  assert (select is_verified from public.drivers where id=rider);
  assert (select status='pending' from public.kyc_documents where id=first_photo);

  -- A refusal says why.
  perform pg_temp.refused(format('select public.review_kyc_document(%L,false)',second_photo),'REASON_REQUIRED');
  perform pg_temp.refused(format('select public.review_kyc_document(%L,false,''no'')',second_photo),'REASON_REQUIRED');
  perform public.review_kyc_document(second_photo,false,'The photo is blurred');
  assert (select status='rejected' and review_note='The photo is blurred' from public.kyc_documents where id=second_photo);
  assert (select not is_verified from public.drivers where id=rider);

  -- First publication is as strict as before: a newer unreviewed photo blocks it.
  perform public.review_kyc_document(id,true) from public.kyc_documents where subject_id=r;
  insert into storage.objects values('kyc',owner::text||'/restaurant-tax_card-2.jpg');
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,created_at)
    values('restaurant',r,'tax_card',owner::text||'/restaurant-tax_card-2.jpg',now()+interval '1 minute') returning id into second_photo;
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'KYC_INCOMPLETE');
  perform public.review_kyc_document(second_photo,true);
  perform public.approve_restaurant(r,'approve');

  -- Once live, sending a newer photo doesn't stop the kitchen from opening. Refusing it does.
  insert into storage.objects values('kyc',owner::text||'/restaurant-tax_card-3.jpg');
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,created_at)
    values('restaurant',r,'tax_card',owner::text||'/restaurant-tax_card-3.jpg',now()+interval '2 minutes') returning id into second_photo;
  perform set_config('test.actor',owner::text,true);
  update public.restaurants set is_open=true where id=r;
  update public.restaurants set is_open=false where id=r;
  perform set_config('test.actor',admin::text,true);
  perform public.review_kyc_document(second_photo,false,'This card has expired');
  perform set_config('test.actor',owner::text,true);
  perform pg_temp.refused(format('update public.restaurants set is_open=true where id=%L',r),'KYC_INCOMPLETE');

  -- An owner claiming a listing sees why a document was refused, and nobody else's reasons.
  insert into public.restaurants(name) values('Fixture Cafe') returning id into r2;
  perform set_config('test.actor',claimant::text,true);
  c:=public.request_restaurant_claim(r2,'A Claimant','01000000001','owner',null,'2026-07-24-merchant-v1');
  perform set_config('test.actor',admin::text,true);
  perform public.admin_verify_claim_authority(c,'ref-test');
  perform set_config('test.actor',claimant::text,true);
  path:=claimant::text||'/restaurant-tax_card-1.jpg';
  insert into storage.objects values('kyc',path);
  perform public.submit_claim_evidence(c,'tax_card',path);
  assert public.claim_review_status(c)->'notes'='{}'::jsonb;
  perform set_config('test.actor',admin::text,true);
  perform public.review_kyc_document(id,false,'One corner is missing') from public.kyc_documents where subject_id=r2;
  perform set_config('test.actor',claimant::text,true);
  state:=public.claim_review_status(c);
  assert state->'docs'->>'tax_card'='rejected' and state->'notes'='{"tax_card":"One corner is missing"}'::jsonb, state::text;
  assert state->>'holder' is null and state->>'email' is null;
  perform set_config('test.actor',stranger::text,true);
  perform pg_temp.refused(format('select public.claim_review_status(%L)',c),'NOT_AUTHORIZED');
end $$;
\echo Document review: code needed for papers, old photos ignored, refusals explained, live kitchens keep opening.
rollback;
