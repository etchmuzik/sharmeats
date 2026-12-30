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
create function storage.foldername(name text) returns text[] language sql immutable as $$select string_to_array(name,'/')$$;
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
alter table public.zones add column name_ar text;
\ir ../migrations/317_easier_restaurant_signup.sql
-- Extra stand-ins for 321 and 329.
create function public.auth_aal() returns text language sql stable as $$select nullif(current_setting('test.aal',true),'')$$;
create function public.is_merchant_staff(p uuid) returns boolean language sql stable security definer as
  $$select exists(select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=p)$$;
create policy "kyc_read_own_or_admin" on storage.objects for select to authenticated using (true);
create policy kyc_documents_select on public.kyc_documents for select using (true);
create function public.my_kyc_documents(p_subject_type public.kyc_subject_type,p_subject_id uuid)
  returns setof public.kyc_documents language sql stable as 'select * from public.kyc_documents';
\ir ../migrations/321_document_review.sql
create function private.require_admin_with_code() returns void language plpgsql stable security definer set search_path='' as $$
begin
  perform public.require_partner_admin();
  if coalesce(public.auth_aal(),'')<>'aal2' then raise exception 'MFA_REQUIRED' using errcode='23514'; end if;
end $$;
alter table public.users add column display_name text;
create table public.platform_settings(key text primary key,value jsonb not null);
create table public.before_329 as select p::text as name,pg_get_functiondef(p) as body from unnest(array[
  'private.assert_partner_ready(public.restaurants)','public.admin_decide_restaurant_claim(uuid,boolean,text)',
  'public.claim_review_status(uuid)','public.partner_onboarding_checklist(uuid)','public.accept_partner_terms(uuid,text)',
  'public.admin_verify_claim_authority(uuid,text)','private.guard_partner_claim()','private.guard_partner_publication()']::regprocedure[]) p;
\ir ../migrations/329_restaurant_papers_optional.sql
-- The terms that say so, in the same release.
\ir ../migrations/331_partner_terms_v2.sql
commit;

begin;

create function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'accepted: %', p_sql using errcode = 'P0001';
exception when check_violation then
  if sqlerrm <> p_code then raise; end if;
end $f$;
create function pg_temp.act(p uuid,p_aal text default 'aal2') returns void language sql as
  $f$select set_config('test.actor',p::text,true),set_config('test.aal',p_aal,true)$f$;
set local plpgsql.check_asserts=on;

do $test$
declare
  admin uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); claimant uuid:=gen_random_uuid();
  early uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); rider uuid:=gen_random_uuid();
  r uuid; listed uuid; other uuid; c uuid; state jsonb; path text; terms text:='2026-12-30-merchant-v2';
begin
  assert not has_function_privilege('anon','public.admin_set_restaurant_papers_required(boolean)','execute');
  assert not has_function_privilege('anon','public.admin_partner_applicant(uuid)','execute');
  assert not has_function_privilege('anon','public.admin_restaurants_missing_papers()','execute');
  assert not has_function_privilege('authenticated','private.restaurant_papers_required()','execute');
  assert not has_function_privilege('anon','public.partner_onboarding_checklist(uuid)','execute')
    and has_function_privilege('authenticated','public.partner_onboarding_checklist(uuid)','execute');
  assert private.restaurant_papers_required(), 'the migration itself changes nothing';
  assert not has_table_privilege('authenticated','private.restaurant_papers_excused','select');

  insert into auth.users(id,email) select u,u::text||'@example.invalid' from unnest(array[admin,owner,claimant,early,stranger]) u;
  insert into public.users(id,email,role,display_name) select id,email,'customer','Person '||left(id::text,4) from auth.users;
  update public.users set role='admin' where id=admin;
  update public.users set display_name='Mona Owner' where id=owner;
  insert into public.restaurants(name,phone,zone,geo) values('Fixture  Grill!','069 3600000','naama','34.3 27.9') returning id into listed;

  perform pg_temp.act(admin);
  perform public.admin_set_restaurant_papers_required(false);

  -- A new restaurant with no papers: every other condition still holds it back, one at a time.
  perform pg_temp.act(owner,'aal1');
  r:=public.apply_as_restaurant('Fixture Grill','','{}'::public.food_cuisine_type[],'01000000000','Naama Bay street','naama',
    null,null,false,15,30,null,null,null,null,null,terms);
  assert (select not is_active and not is_open and onboarding_status='submitted' from public.restaurants where id=r);
  state:=public.partner_onboarding_checklist(r);
  assert state->'docs_required'='false' and state->'docs_approved'='0', state::text;
  perform pg_temp.refused(format('select public.admin_partner_applicant(%L)',r),'NOT_AUTHORIZED');
  perform pg_temp.refused('select public.admin_set_restaurant_papers_required(true)','NOT_AUTHORIZED');
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'NOT_AUTHORIZED');
  perform pg_temp.act(admin);
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'MENU_EMPTY');
  -- Accepted: the new terms and the earlier ones, nothing else.
  update public.restaurants set terms_version=null,terms_accepted_at=null where id=r;
  perform pg_temp.act(owner,'aal1');
  perform pg_temp.refused(format('select public.accept_partner_terms(%L,''2026-12-30-merchant-v3'')',r),'TERMS_REQUIRED');
  perform pg_temp.refused(format('select public.accept_partner_terms(%L,null)',r),'TERMS_REQUIRED');
  perform public.accept_partner_terms(r,'2026-07-24-merchant-v1');
  update public.restaurants set terms_version=null,terms_accepted_at=null where id=r;
  perform public.accept_partner_terms(r,terms);
  assert (select terms_version=terms and terms_accepted_at is not null from public.restaurants where id=r);
  perform pg_temp.act(stranger,'aal1');
  perform pg_temp.refused(format('select public.request_restaurant_claim(%L,''A Stranger'',''01000000009'',''owner'',null,''2025-01-01-merchant-v0'')',listed),'TERMS_REQUIRED');
  perform pg_temp.act(admin);
  insert into public.menu_items(restaurant_id,price_egp) values(r,95);
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'PAYOUT_REQUIRED');
  update public.restaurants set payout_method='wallet',payout_holder='Mona Owner',payout_wallet='01000000000' where id=r;
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'LOCATION_REQUIRED');
  update public.restaurants set geo='34.3 27.9' where id=r;
  update public.restaurants set terms_accepted_at=null where id=r;
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'TERMS_REQUIRED');
  update public.restaurants set terms_accepted_at=now() where id=r;
  update auth.users set email_confirmed_at=null where id=owner;
  perform pg_temp.refused(format('select public.approve_restaurant(%L,''approve'')',r),'MERCHANT_LOGIN_REQUIRED');
  update auth.users set email_confirmed_at=now() where id=owner;
  assert (select not is_active from public.restaurants where id=r), 'nothing shows it before the approval';

  -- The approver sees who is asking, and the public number of the listing with the same name.
  state:=public.admin_partner_applicant(r);
  assert state->>'name'='Mona Owner' and state->>'role'='owner' and state->>'email'=owner::text||'@example.invalid'
    and state->>'phone'='01000000000' and state->>'payout_holder'='Mona Owner' and state->'checked_in_person'='false'
    and state->'same_name'='[{"name":"Fixture  Grill!","phone":"069 3600000"}]'::jsonb, state::text;
  assert public.admin_partner_applicant(listed)->'name' is null;

  -- Approved without papers: visible and closed, then the owner opens it.
  perform public.approve_restaurant(r,'approve');
  assert (select is_active and not is_open from public.restaurants where id=r);
  perform pg_temp.act(owner,'aal1');
  update public.restaurants set is_open=true where id=r;

  -- Papers come later: the open restaurant is listed for the team, sends one, and stays open whatever the answer.
  perform pg_temp.refused('select * from public.admin_restaurants_missing_papers()','NOT_AUTHORIZED');
  path:=owner::text||'/restaurant-food_license-1.jpg';
  insert into storage.objects values('kyc',path);
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path) values('restaurant',r,'food_license',path);
  perform pg_temp.act(admin);
  assert (select count(*)=1 and bool_and(restaurant_id=r and approved=0 and waiting=1) from public.admin_restaurants_missing_papers());
  perform public.review_kyc_document(k.id,true) from public.kyc_documents k where k.subject_id=r;
  assert (select approved=1 and waiting=0 from public.admin_restaurants_missing_papers());
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,created_at)
    values('restaurant',r,'food_license',path,now()+interval '1 minute');
  perform public.review_kyc_document(k.id,false,'This one has expired') from public.kyc_documents k where k.subject_id=r and k.status='pending';
  assert (select is_open from public.restaurants where id=r);
  perform pg_temp.act(owner,'aal1');
  update public.restaurants set is_open=false where id=r;
  update public.restaurants set is_open=true where id=r;
  update public.restaurants set is_open=false where id=r;

  -- A claim: the authority check and the payout details stay, the papers don't.
  perform pg_temp.act(claimant,'aal1');
  c:=public.request_restaurant_claim(listed,'A Claimant','01000000001','owner',null,terms);
  assert public.claim_review_status(c)->'docs_required'='false';
  perform pg_temp.act(admin);
  insert into public.menu_items(restaurant_id,price_egp) values(listed,50);
  perform pg_temp.refused(format('select * from public.admin_decide_restaurant_claim(%L,true)',c),'PROOF_REQUIRED');
  perform public.admin_verify_claim_authority(c,'called the restaurant');
  perform pg_temp.refused(format('select * from public.admin_decide_restaurant_claim(%L,true)',c),'PAYOUT_REQUIRED');
  perform pg_temp.act(claimant,'aal1');
  perform public.submit_claim_evidence(c,p_holder=>'A Claimant',p_wallet=>'01000000001');
  -- An owner who wants to can still add a paper.
  path:=claimant::text||'/restaurant-tax_card-1.jpg';
  insert into storage.objects values('kyc',path);
  perform public.submit_claim_evidence(c,'tax_card',path);
  assert public.claim_review_status(c)->'docs'='{"tax_card":"pending"}'::jsonb;
  perform pg_temp.act(admin);
  assert (select decided_status='approved' from public.admin_decide_restaurant_claim(c,true));
  assert (select not is_active and not is_open from public.restaurants where id=listed), 'a claim must not publish';
  assert (select count(*)=1 from public.kyc_documents where subject_id=listed), 'papers are kept';

  -- The switch brings the old rule back everywhere, and needs the authenticator code.
  insert into public.restaurants(name,zone,geo) values('Fixture Cafe','naama','34.3 27.9') returning id into other;
  perform pg_temp.act(early,'aal1');
  -- This one signed up from a page that was open before the terms changed.
  c:=public.request_restaurant_claim(other,'Early Bird','01000000002','owner',null,'2026-07-24-merchant-v1');
  assert public.claim_review_status(c)->'account_ready'='true';
  perform pg_temp.act(admin);
  insert into public.menu_items(restaurant_id,price_egp) values(other,50);
  perform public.admin_verify_claim_authority(c,'called the restaurant');
  perform pg_temp.act(early,'aal1');
  perform public.submit_claim_evidence(c,p_holder=>'Early Bird',p_wallet=>'01000000002');
  perform pg_temp.act(admin,'aal1');
  perform pg_temp.refused('select public.admin_set_restaurant_papers_required(true)','MFA_REQUIRED');
  perform pg_temp.act(admin);
  perform pg_temp.refused('select public.admin_set_restaurant_papers_required(null)','DECISION_REQUIRED');
  perform public.admin_set_restaurant_papers_required(true);
  assert private.restaurant_papers_required();
  assert public.partner_onboarding_checklist(r)->'docs_required'='true' and public.claim_review_status(c)->'docs_required'='true';
  perform pg_temp.refused(format('select * from public.admin_decide_restaurant_claim(%L,true)',c),'KYC_INCOMPLETE');
  perform pg_temp.refused(format('update public.restaurants set is_active=true where id=%L',listed),'KYC_INCOMPLETE');
  -- The one customers already see keeps working: it opens, closes and opens, and stays on the team's list.
  perform pg_temp.act(owner,'aal1');
  update public.restaurants set is_open=true where id=r;
  update public.restaurants set is_open=false where id=r;
  update public.restaurants set is_open=true where id=r;
  perform pg_temp.act(admin);
  assert (select bool_and(restaurant_id=r) and count(*)=1 from public.admin_restaurants_missing_papers());
  -- Hidden by the team, it needs its papers like any other to be shown again.
  update public.restaurants set is_active=false where id=r;
  perform pg_temp.refused(format('update public.restaurants set is_active=true where id=%L',r),'KYC_INCOMPLETE');
  -- Asking again while papers are already asked for excuses nobody new.
  delete from private.restaurant_papers_excused;
  perform public.admin_set_restaurant_papers_required(true);
  assert not exists(select from private.restaurant_papers_excused);
  perform public.admin_set_restaurant_papers_required(false);
  assert (select decided_status='approved' from public.admin_decide_restaurant_claim(c,true));

  -- With no setting at all, papers are needed. Riders never follow this setting.
  delete from public.platform_settings;
  assert private.restaurant_papers_required();
  insert into public.platform_settings values('restaurant_papers_required','false');
  assert not private.partner_documents_ready(rider,'driver');
  insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,reviewed_by)
    select 'driver',rider,d,'x','approved',admin from unnest(array['national_id','driving_license']) d;
  assert not private.partner_documents_ready(rider,'driver');
end $test$;

rollback;

-- Undone, the eight functions are exactly what they were.
\ir ../../scripts/rollback-331-partner-terms.sql
\ir ../../scripts/rollback-329-restaurant-papers.sql
do $$ begin
  assert (select bool_and(pg_get_functiondef(name::regprocedure)=body) and count(*)=8 from public.before_329), 'undo';
  assert to_regprocedure('private.restaurant_papers_required()') is null
    and not exists(select from public.platform_settings where key='restaurant_papers_required');
end $$;
\echo 'PASS 329 restaurant papers optional'
