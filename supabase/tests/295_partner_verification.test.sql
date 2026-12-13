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

do $$
declare
  a uuid; admin uuid:=gen_random_uuid(); r uuid; c uuid; doc text; path text;
  terms text:='2026-07-24-merchant-v1';
begin
  insert into auth.users(id,email) values (admin,'admin@example.invalid');
  insert into public.users(id,email,role) values(admin,'admin@example.invalid','admin');
  if has_function_privilege('authenticated','public.admin_link_merchant_staff(text,uuid,text)','execute')
    or has_function_privilege('anon','public.submit_claim_evidence(uuid,text,text,text,text,text,text)','execute')
    or has_table_privilege('authenticated','private.claim_verifications','select')
    then raise exception 'unsafe grants'; end if;

  for i in 1..10 loop
    a:=gen_random_uuid();
    insert into auth.users(id,email) values (a,'test'||i||'@example.invalid');
    insert into public.users(id,email,role) values (a,'test'||i||'@example.invalid','customer');
    insert into public.restaurants(name,is_active,is_open) values ('Fixture',true,true) returning id into r;
    if exists(select from public.restaurants where id=r and (is_active or is_open)) then raise exception 'new restaurant open'; end if;
    perform set_config('test.actor',a::text,true);
    c:=public.request_restaurant_claim(r,'A Owner','٠١٠٠٠٠٠٠٠٠٠','owner',null,terms);
    if public.request_restaurant_claim(r,'A Owner','01000000000','owner',null,terms)<>c then raise exception 'duplicate claim'; end if;
    begin
      perform public.submit_claim_evidence(c,null,null,'A Owner','01000000000');
      raise exception 'unverified upload accepted';
    exception when check_violation then if sqlerrm<>'PROOF_REQUIRED' then raise; end if; end;
    begin
      perform public.admin_verify_claim_authority(c,'ref-test');
      raise exception 'self-approved proof';
    exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;
    perform set_config('test.actor',admin::text,true);
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'unverified approval';
    exception when check_violation then if sqlerrm<>'PROOF_REQUIRED' then raise; end if; end;
    perform public.admin_verify_claim_authority(c,'ref-test');
    perform set_config('test.actor',a::text,true);
    if i%2=0 then
      perform public.submit_claim_evidence(c,null,null,'A Owner',null,'Fixture Bank','EG'||repeat('1',27));
    else
      perform public.submit_claim_evidence(c,null,null,'A Owner','01000000000');
    end if;
    foreach doc in array array['commercial_reg','tax_card','food_license'] loop
      path:=a::text||'/restaurant-'||doc||'-123.jpg';
      insert into storage.objects values('kyc',path);
      perform public.submit_claim_evidence(c,doc,path);
    end loop;
    perform set_config('test.actor',admin::text,true);
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'missing KYC approved';
    exception when check_violation then if sqlerrm<>'KYC_INCOMPLETE' then raise; end if; end;
    perform public.review_kyc_document(id,true) from public.kyc_documents where subject_id=r;
    insert into public.menu_items(restaurant_id,price_egp) values (r,0);
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'zero price approved';
    exception when check_violation then if sqlerrm<>'MENU_EMPTY' then raise; end if; end;
    update public.menu_items set price_egp=40 where restaurant_id=r;
    update auth.users set deleted_at=now() where id=a;
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'deleted account approved';
    exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
    update auth.users set deleted_at=null,email_confirmed_at=null where id=a;
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'unconfirmed account approved';
    exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
    update auth.users set email_confirmed_at=now(),is_anonymous=true where id=a;
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'guest account approved';
    exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
    update auth.users set is_anonymous=false where id=a;
    update public.users set is_blocked=true where id=a;
    begin
      perform public.admin_decide_restaurant_claim(c,true);
      raise exception 'blocked account approved';
    exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
    update public.users set is_blocked=false where id=a;
    if exists(select from public.merchant_staff where profile_id=a) then raise exception 'early grant'; end if;
    perform public.admin_decide_restaurant_claim(c,true);
    if not exists(select from public.restaurants where id=r and not is_active and not is_open and (payout_wallet='+201000000000' or payout_iban='EG'||repeat('1',27)))
      then raise exception 'claim changed visibility or payout missing'; end if;
    begin
      update public.restaurants set is_active=true,is_open=true where id=r;
      raise exception 'published open';
    exception when check_violation then if sqlerrm<>'PUBLISH_CLOSED' then raise; end if; end;
    update public.restaurants set is_active=true where id=r;
    begin
      update public.restaurants set is_open=true where id=r;
      raise exception 'admin opened';
    exception when check_violation then if sqlerrm<>'MERCHANT_LOGIN_REQUIRED' then raise; end if; end;
    perform set_config('test.actor',a::text,true);
    update public.restaurants set is_open=true where id=r;
    if not exists(select from public.restaurants where id=r and is_open) then raise exception 'owner opening failed'; end if;
    begin
      update public.restaurants set payout_wallet='01011111111' where id=r;
      raise exception 'live payee changed';
    exception when check_violation then if sqlerrm<>'PAYOUT_REVIEW_REQUIRED' then raise; end if; end;
  end loop;
end $$;
\ir 296_driver_readiness.fixture.sql
rollback;
