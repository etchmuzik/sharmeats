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
-- Extra stand-ins for 299: listing columns, service area and PostGIS shapes.
create type public.zone_type as enum ('naama','hadaba');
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

do $$
declare
  admin uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  rider uuid:=gen_random_uuid(); listed uuid; r uuid; doc text; path text; cl jsonb;
  terms text:='2026-07-24-merchant-v1';
begin
  if has_function_privilege('anon','public.admin_onboard_restaurant_on_the_spot(uuid,text,text,uuid,text,text,text,double precision,double precision,text,text,text,text,text,text)','execute')
    or has_function_privilege('anon','public.accept_partner_terms(uuid,text)','execute')
    or has_function_privilege('anon','public.partner_onboarding_checklist(uuid)','execute')
    or has_table_privilege('authenticated','private.on_the_spot_onboardings','select')
    or has_table_privilege('authenticated','private.partner_terms_acceptances','select')
    then raise exception 'unsafe grants'; end if;

  insert into auth.users(id,email) values (admin,'admin@example.invalid'),(owner,'o@example.invalid'),
    (other,'x@example.invalid'),(rider,'r@example.invalid');
  insert into public.users(id,email,role) values (admin,'admin@example.invalid','admin'),
    (owner,'o@example.invalid','customer'),(other,'x@example.invalid','customer'),(rider,'r@example.invalid','customer');
  insert into public.drivers(id,profile_id) values (gen_random_uuid(),rider);
  insert into public.restaurants(name,zone,onboarding_status) values ('Listed Grill','naama','live') returning id into listed;

  -- Only an admin may onboard.
  perform set_config('test.actor',owner::text,true);
  begin
    perform public.admin_onboard_restaurant_on_the_spot(owner,'owner','seen in person',listed);
    raise exception 'non-admin onboarded';
  exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;

  perform set_config('test.actor',admin::text,true);
  begin
    perform public.admin_onboard_restaurant_on_the_spot(owner,'owner','short',listed);
    raise exception 'missing proof accepted';
  exception when check_violation then if sqlerrm<>'PROOF_REQUIRED' then raise; end if; end;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(owner,'staff','seen in person',listed);
    raise exception 'bad role accepted';
  exception when check_violation then if sqlerrm<>'INVALID_ROLE' then raise; end if; end;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(rider,'owner','seen in person',listed);
    raise exception 'rider became owner';
  exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
  update auth.users set email_confirmed_at=null where id=other;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(other,'owner','seen in person',listed);
    raise exception 'unconfirmed login became owner';
  exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
  update auth.users set email_confirmed_at=now() where id=other;

  -- A visible listing is refused, so nothing goes live by this path.
  alter table public.restaurants disable trigger partner_publication_guard;
  update public.restaurants set is_active=true where id=listed;
  alter table public.restaurants enable trigger partner_publication_guard;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(owner,'owner','seen in person',listed);
    raise exception 'visible listing linked';
  exception when check_violation then if sqlerrm<>'HIDE_BEFORE_LINK' then raise; end if; end;
  alter table public.restaurants disable trigger partner_publication_guard;
  update public.restaurants set is_active=false where id=listed;
  alter table public.restaurants enable trigger partner_publication_guard;

  -- A bad payout rolls the whole call back.
  begin
    perform public.admin_onboard_restaurant_on_the_spot(owner,'owner','seen in person',listed,
      p_payout_method=>'wallet',p_payout_holder=>'A Owner',p_payout_wallet=>'12345');
    raise exception 'bad wallet accepted';
  exception when check_violation then if sqlerrm<>'PAYOUT_REQUIRED' then raise; end if; end;
  if exists(select from public.merchant_staff where profile_id=owner) then raise exception 'partial link'; end if;

  -- Existing listing: linked, submitted, hidden, closed, payout stored.
  r:=public.admin_onboard_restaurant_on_the_spot(owner,'owner','seen in person, CR 12345',listed,
      p_payout_method=>'wallet',p_payout_holder=>'A Owner',p_payout_wallet=>'010 0000 0000');
  if r<>listed or not exists(select from public.restaurants where id=r and onboarding_status='submitted'
      and not is_active and not is_open and payout_wallet='+201000000000' and terms_accepted_at is null)
    then raise exception 'listing not prepared'; end if;
  if not exists(select from public.merchant_staff where profile_id=owner and restaurant_id=r and staff_role='owner')
    or (select role from public.users where id=owner)<>'merchant_staff'
    or not exists(select from private.on_the_spot_onboardings where restaurant_id=r and verified_by=admin and not created_listing)
    then raise exception 'owner not linked'; end if;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(other,'owner','seen in person',listed);
    raise exception 'second owner linked';
  exception when check_violation then if sqlerrm<>'HIDE_BEFORE_LINK' then raise; end if; end;

  -- Admin cannot accept terms for the business, and cannot publish without them.
  begin
    perform public.accept_partner_terms(r,terms);
    raise exception 'admin accepted terms';
  exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
  foreach doc in array array['commercial_reg','tax_card','food_license'] loop
    path:=owner::text||'/restaurant-'||doc||'-1.jpg';
    insert into storage.objects values('kyc',path);
    insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path) values('restaurant',r,doc,path);
  end loop;
  perform public.review_kyc_document(id,true) from public.kyc_documents where subject_id=r;
  insert into public.menu_items(restaurant_id,price_egp) values (r,95);
  cl:=public.partner_onboarding_checklist(r);
  if (cl->>'terms_accepted')::boolean or not (cl->>'payout_ready')::boolean or (cl->>'docs_approved')::int<>3
    or (cl->>'priced_items')::int<>1 then raise exception 'checklist wrong: %',cl; end if;
  begin
    perform public.approve_restaurant(r,'approve');
    raise exception 'published without terms';
  exception when check_violation then if sqlerrm<>'TERMS_REQUIRED' then raise; end if; end;

  -- The owner accepts, once; checklist is theirs to read; others are refused.
  perform set_config('test.actor',other::text,true);
  begin
    perform public.partner_onboarding_checklist(r);
    raise exception 'stranger read checklist';
  exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;
  begin
    perform public.accept_partner_terms(r,terms);
    raise exception 'stranger accepted terms';
  exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
  perform set_config('test.actor',owner::text,true);
  begin
    perform public.accept_partner_terms(r,'old-version');
    raise exception 'wrong version accepted';
  exception when check_violation then if sqlerrm<>'TERMS_REQUIRED' then raise; end if; end;
  perform public.accept_partner_terms(r,terms);
  perform public.accept_partner_terms(r,terms);
  if not (public.partner_onboarding_checklist(r)->>'terms_accepted')::boolean
    or not exists(select from private.partner_terms_acceptances where restaurant_id=r and profile_id=owner)
    then raise exception 'terms not recorded'; end if;

  -- Now publication works through the normal approval, still closed.
  perform set_config('test.actor',admin::text,true);
  perform public.approve_restaurant(r,'approve');
  if not exists(select from public.restaurants where id=r and is_active and not is_open) then raise exception 'not published closed'; end if;

  -- New listing created on the spot; documents can follow, it stays hidden.
  r:=public.admin_onboard_restaurant_on_the_spot(other,'manager','visited 14 Dec, saw licence',null,
     'Corner Koshary','0693600000','hadaba',27.91,34.33,'Main street');
  if not exists(select from public.restaurants where id=r and name='Corner Koshary' and onboarding_status='submitted'
      and not is_active and not is_open and slug='corner-koshary' and zone='hadaba')
    or not exists(select from private.on_the_spot_onboardings where restaurant_id=r and created_listing)
    then raise exception 'new listing not created'; end if;
  begin
    perform public.approve_restaurant(r,'approve');
    raise exception 'published without documents';
  exception when check_violation then if sqlerrm<>'KYC_INCOMPLETE' then raise; end if; end;
  begin
    update public.restaurants set is_active=true where id=r;
    raise exception 'direct publish without documents';
  exception when check_violation then if sqlerrm not in ('APPROVAL_REQUIRED','KYC_INCOMPLETE') then raise; end if; end;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(gen_random_uuid(),'owner','seen in person',null,
      'Corner Koshary','0693600000','hadaba',27.91,34.33);
    raise exception 'duplicate name or ghost owner';
  exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
  insert into auth.users(id,email) values (rider,'r2@example.invalid') on conflict do nothing;
end $$;

do $$
declare admin uuid; fresh uuid:=gen_random_uuid(); other uuid; r uuid;
begin
  select id into admin from public.users where role='admin';
  insert into auth.users(id,email) values (fresh,'f@example.invalid');
  insert into public.users(id,email,role) values (fresh,'f@example.invalid','customer');
  perform set_config('test.actor',admin::text,true);
  begin
    perform public.admin_onboard_restaurant_on_the_spot(fresh,'owner','seen in person',null,
      'corner koshary','0693600000','hadaba',27.91,34.33);
    raise exception 'duplicate name accepted';
  exception when check_violation then if sqlerrm<>'RESTAURANT_EXISTS' then raise; end if; end;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(fresh,'owner','seen in person',null,
      'Far Away Cafe','0693600000','hadaba',30.0,31.2);
    raise exception 'outside Sharm accepted';
  exception when check_violation then if sqlerrm<>'GEO_OUT_OF_AREA' then raise; end if; end;
  begin
    perform public.admin_onboard_restaurant_on_the_spot(fresh,'owner','seen in person',null,
      'Zone Cafe','0693600000','old_market',27.91,34.33);
    raise exception 'unserved zone accepted';
  exception when check_violation then if sqlerrm<>'ZONE_NOT_SERVED' then raise; end if; end;
  -- Staff of one restaurant cannot accept terms for another.
  r:=public.admin_onboard_restaurant_on_the_spot(fresh,'owner','seen in person',null,
      'Second Cafe','0693600001','naama',27.91,34.33);
  select profile_id into other from public.merchant_staff s join public.restaurants x on x.id=s.restaurant_id
   where x.name='Corner Koshary';
  perform set_config('test.actor',other::text,true);
  begin
    perform public.accept_partner_terms(r,'2026-07-24-merchant-v1');
    raise exception 'other restaurant accepted terms';
  exception when check_violation then if sqlerrm<>'NOT_ELIGIBLE' then raise; end if; end;
  begin
    perform public.partner_onboarding_checklist(r);
    raise exception 'other restaurant read checklist';
  exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;
end $$;

-- 312: an owner who skipped payout at the counter can finish it alone.
\ir ../migrations/312_owner_payout_step.sql
do $$
declare
  admin uuid; own uuid:=gen_random_uuid(); mgr uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  r uuid; cl jsonb; d text;
begin
  assert not has_function_privilege('anon','public.submit_partner_payout(uuid,text,text,text,text)','execute');
  assert not has_function_privilege('anon','public.partner_onboarding_checklist(uuid)','execute');
  select id into admin from public.users where role='admin';
  insert into auth.users(id,email) values (own,'own@example.invalid'),(mgr,'mgr@example.invalid'),(stranger,'s@example.invalid');
  insert into public.users(id,email,role) values (own,'own@example.invalid','customer'),(mgr,'mgr@example.invalid','merchant_staff'),
    (stranger,'s@example.invalid','merchant_staff');
  perform set_config('test.actor',admin::text,true);
  r:=public.admin_onboard_restaurant_on_the_spot(own,'owner','seen in person',null,'Payout Later Cafe','0693600002','naama',27.91,34.33);
  insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values (mgr,r,'manager');
  cl:=public.partner_onboarding_checklist(r);
  assert cl->>'payout_ready'='false' and cl->>'login_ready'='true' and cl->>'terms_accepted'='false';

  -- The contact comes from the login or an approved claim, for admins only.
  assert public.admin_partner_contact(r) is null;
  update auth.users set email='owner-201000000077@owners.sharmeats.online' where id=own;
  assert public.admin_partner_contact(r)='+201000000077';
  perform set_config('test.actor',own::text,true);
  begin perform public.admin_partner_contact(r); raise exception 'owner read contact';
  exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;

  -- Only the owner of this restaurant, with valid details, before it is complete.
  foreach d in array array[mgr::text,stranger::text] loop
    perform set_config('test.actor',d,true);
    begin perform public.submit_partner_payout(r,'Some Name','01000000001'); raise exception 'non-owner set payout';
    exception when check_violation then assert sqlerrm='NOT_ELIGIBLE'; end;
  end loop;
  perform set_config('test.actor',own::text,true);
  begin perform public.submit_partner_payout(r,'Owner Name','12345'); raise exception 'bad wallet';
  exception when check_violation then assert sqlerrm='PAYOUT_REQUIRED'; end;
  begin perform public.submit_partner_payout(r,'Owner Name',null,'Bank','EG12'); raise exception 'bad iban';
  exception when check_violation then assert sqlerrm='PAYOUT_REQUIRED'; end;
  begin perform public.submit_partner_payout(r,'Owner Name','01000000001','Bank','EG'||repeat('1',27)); raise exception 'both kinds';
  exception when check_violation then assert sqlerrm='PAYOUT_REQUIRED'; end;
  perform public.submit_partner_payout(r,' Owner Name ','010 0000 0001');
  assert exists(select from public.restaurants where id=r and payout_method='wallet' and payout_wallet='+201000000001'
    and payout_holder='Owner Name' and payout_iban is null and not is_active);
  assert public.partner_onboarding_checklist(r)->>'payout_ready'='true';
  begin perform public.submit_partner_payout(r,'Other Name','01000000002'); raise exception 'payout overwritten';
  exception when check_violation then assert sqlerrm='PAYOUT_LOCKED'; end;

  -- With terms, menu and documents the restaurant now passes the approval gate.
  perform public.accept_partner_terms(r,'2026-07-24-merchant-v1');
  insert into public.menu_items(restaurant_id,price_egp) values (r,50);
  insert into public.kyc_documents(subject_type,subject_id,doc_type,status,storage_path,reviewed_by,reviewed_at)
    select 'restaurant',r,t,'approved','x/'||t,admin,now() from unnest(array['commercial_reg','tax_card','food_license']) t;
  insert into storage.objects(bucket_id,name) select 'kyc','x/'||t from unnest(array['commercial_reg','tax_card','food_license']) t;
  assert public.partner_onboarding_checklist(r)->>'docs_approved'='3' and public.partner_onboarding_checklist(r)->>'priced_items'='1';
  perform private.assert_partner_ready(x) from public.restaurants x where x.id=r;

  -- Bank details also work, on a restaurant that was turned down.
  perform set_config('test.actor',null,true);
  update public.restaurants set payout_method=null,payout_holder=null,payout_wallet=null,onboarding_status='rejected' where id=r;
  perform set_config('test.actor',own::text,true);
  perform public.submit_partner_payout(r,'Owner Name',null,'National Bank','eg'||repeat('1',27));
  assert exists(select from public.restaurants where id=r and payout_method='bank' and payout_iban='EG'||repeat('1',27) and payout_wallet is null);
end $$;
\echo Owner payout step: owner only, valid only, never overwritten.
rollback;
