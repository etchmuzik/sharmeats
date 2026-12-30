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

-- What 327 uses from later migrations.
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated, anon;
grant select,insert,update,delete on storage.objects to authenticated, anon;
create function public.auth_aal() returns text language sql stable as $$select nullif(current_setting('test.aal',true),'')$$;
create table public.fixture_factors(user_id uuid);
create function public.has_verified_mfa_factor(p uuid) returns boolean language sql stable security definer as
  $$select exists(select from public.fixture_factors where user_id=p)$$;
create function public.is_merchant_staff(p uuid) returns boolean language sql stable security definer as
  $$select exists(select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=p)$$;
create table private.feed_lines(line text,page text);
create function private.feed(p_line text,p_page text default '',p_urgent boolean default false) returns void language sql as
  $$insert into private.feed_lines values(p_line,p_page)$$;
create function private.feed_shop(p uuid) returns text language sql as $$select name from public.restaurants where id=p$$;
-- The one line of 324 that 327 adds to.
create function private.restaurant_delete_facts(p_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('keeps_records', false
      or exists(select from public.menu_items where restaurant_id=p_id))
$$;

\ir ../migrations/327_restaurant_menu_files.sql

create function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'accepted: %', p_sql using errcode = 'P0001';
exception when check_violation then
  if sqlerrm <> p_code then raise; end if;
end $f$;
-- Sends a file the way the storage service does: an insert under the sender's own rights.
create function pg_temp.send(p_actor uuid, p_name text, p_aal text default 'aal1') returns boolean language plpgsql as $f$
begin
  perform set_config('test.actor',p_actor::text,true), set_config('test.aal',p_aal,true);
  set local role authenticated;
  insert into storage.objects values('menu-files',p_name);
  reset role;
  return true;
exception when insufficient_privilege then
  reset role;
  return false;
end $f$;
create function pg_temp.opens(p_actor uuid, p_aal text default 'aal1') returns int language plpgsql as $f$
declare n int;
begin
  perform set_config('test.actor',p_actor::text,true), set_config('test.aal',p_aal,true);
  set local role authenticated;
  select count(*) into n from storage.objects where bucket_id='menu-files';
  reset role;
  return n;
end $f$;
create function pg_temp.act(p_actor uuid, p_aal text default 'aal1') returns void language sql as
  $f$select set_config('test.actor',p_actor::text,true), set_config('test.aal',p_aal,true)$f$;
set local plpgsql.check_asserts=on;

do $$
declare
  admin uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid(); cook uuid:=gen_random_uuid(); rival uuid:=gen_random_uuid();
  claimant uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid(); r uuid; r2 uuid; listed uuid; f uuid:=gen_random_uuid();
  one text; two text; p text; id1 uuid; id2 uuid; n int; g int; row record;
begin
  -- Nobody can go round the function, and guests get nothing.
  assert not has_table_privilege('authenticated','private.menu_files','select,insert,update,delete');
  assert not has_function_privilege('authenticated','public.record_menu_file(uuid,text,text,text,bigint)','execute');
  assert not has_function_privilege('authenticated','public.forget_menu_file(uuid)','execute');
  assert has_function_privilege('service_role','public.record_menu_file(uuid,text,text,text,bigint)','execute');
  assert not has_function_privilege('anon','public.my_menu_files(uuid)','execute');
  assert not has_function_privilege('anon','public.admin_menu_files(uuid)','execute');
  assert not has_function_privilege('anon','public.can_read_menu_file(text)','execute');
  assert (select not public and file_size_limit=20971520 and 'application/pdf'=any(allowed_mime_types)
            and not 'image/svg+xml'=any(allowed_mime_types) from storage.buckets where id='menu-files');

  insert into auth.users(id,email) select u,u::text||'@example.invalid' from unnest(array[admin,owner,cook,rival,claimant,guest]) u;
  update auth.users set is_anonymous=true where id=guest;
  insert into public.users(id,email,role) select id,email,'customer' from auth.users;
  update public.users set role='admin' where id=admin;
  insert into public.fixture_factors values(admin);
  perform pg_temp.act(admin,'aal2');
  insert into public.restaurants(name) values('Rival Grill') returning id into r2;

  -- Before applying: own folder only, known types only, no guests.
  one:=owner||'/new/'||f||'.jpg';
  assert pg_temp.send(owner,one);
  assert not pg_temp.send(owner,rival||'/new/'||f||'.jpg'),'someone else''s folder';
  assert not pg_temp.send(owner,owner||'/new/'||f||'.svg'),'unknown type';
  assert not pg_temp.send(owner,owner||'/new/../'||f||'.jpg'),'path trick';
  assert not pg_temp.send(owner,owner||'/'||r2||'/'||f||'.jpg'),'a restaurant that is not theirs';
  assert not pg_temp.send(guest,guest||'/new/'||f||'.jpg'),'guest';
  assert not pg_temp.send(admin,admin||'/new/'||f||'.jpg','aal2'),'an admin always names the restaurant';

  -- Recorded once, however often the phone retries.
  perform pg_temp.refused(format('select public.record_menu_file(%L,%L,''x'',''photo'',10)',owner,owner||'/new/'||gen_random_uuid()||'.jpg'),'FILE_NOT_FOUND');
  perform pg_temp.refused(format('select public.record_menu_file(%L,%L,''x'',''photo'',10)',rival,one),'NOT_AUTHORIZED');
  id1:=(public.record_menu_file(owner,one,'  menu <b>1</b>.jpg ','photo',1000)->>'id')::uuid;
  assert (public.record_menu_file(owner,one,'again','photo',1000)->>'id')::uuid=id1;
  assert (select count(*)=1 and min(file_name)='menu b 1 /b .jpg' from private.menu_files);
  assert (select count(*) from private.feed_lines where line='📎 Menu photo uploaded by someone still signing up' and page='/menu-files/')=1;

  -- Private: the sender and an admin with the code. Not a stranger, not the admin's password alone.
  assert pg_temp.opens(owner)=1 and pg_temp.opens(rival)=0 and pg_temp.opens(admin,'aal2')=1 and pg_temp.opens(admin,'aal1')=0;
  perform pg_temp.act(owner); assert (select count(*) from public.my_menu_files())=1;
  perform pg_temp.act(rival); assert (select count(*) from public.my_menu_files())=0;
  perform pg_temp.refused('select * from public.admin_menu_files()','NOT_AUTHORIZED');
  perform pg_temp.refused(format('select public.menu_file_to_remove(%L)',id1),'FILE_NOT_FOUND');
  perform pg_temp.refused(format('select public.admin_mark_menu_files(array[%L]::uuid[],true)',id1),'NOT_AUTHORIZED');
  perform pg_temp.act(admin,'aal2');
  assert (select stage='not_applied' and restaurant_id is null and sender=owner from public.admin_menu_files());

  -- Applying carries the file along, and a photo still on its way lands there too.
  perform pg_temp.act(owner);
  insert into public.restaurants(name,onboarding_status,terms_version,payout_method,payout_holder,payout_wallet)
    values('Fixture Grill','submitted','2026-07-24-merchant-v1','wallet','A Owner','01000000000') returning id into r;
  insert into public.merchant_staff values(owner,r,'owner');
  update public.users set role='merchant_staff' where id=owner;
  assert (select restaurant_id=r from private.menu_files where id=id1);
  assert (private.restaurant_delete_facts(r)->>'keeps_records')::boolean and not (private.restaurant_delete_facts(r2)->>'keeps_records')::boolean;
  assert exists(select from private.feed_lines where line='📎 Fixture Grill: menu came with the sign-up (1 file)');
  two:=owner||'/new/'||gen_random_uuid()||'.pdf';
  assert pg_temp.send(owner,two);
  id2:=(public.record_menu_file(owner,two,'menu.pdf','pdf',5000)->>'id')::uuid;
  assert (select restaurant_id=r from private.menu_files where id=id2);
  assert exists(select from private.feed_lines where line='📎 Menu PDF uploaded by Fixture Grill');
  -- The same photo again, now under the restaurant's own folder: still one file.
  p:=owner||'/'||r||'/'||f||'.jpg';
  assert pg_temp.send(owner,p);
  assert public.record_menu_file(owner,p,'menu 1','photo',1000)->>'path'=one;

  -- Kitchen staff look but don't send or remove. Another owner sees nothing.
  alter table public.merchant_staff disable trigger partner_staff_guard;
  insert into public.merchant_staff values(cook,r,'staff');
  update public.users set role='merchant_staff' where id=cook;
  assert not pg_temp.send(cook,cook||'/'||r||'/'||gen_random_uuid()||'.jpg') and not pg_temp.send(cook,cook||'/new/'||gen_random_uuid()||'.jpg');
  perform pg_temp.act(cook);
  assert (select count(*) from public.my_menu_files(r))=2;
  perform pg_temp.refused(format('select public.menu_file_to_remove(%L)',id1),'FILE_NOT_FOUND');
  perform pg_temp.act(rival);
  perform pg_temp.refused(format('select * from public.my_menu_files(%L)',r),'NOT_AUTHORIZED');
  assert pg_temp.opens(cook)=2 and pg_temp.opens(rival)=0;

  -- Nobody overwrites or deletes a stored file directly.
  perform pg_temp.act(owner);
  set local role authenticated;
  update storage.objects set name=name; get diagnostics n=row_count; assert n=0;
  delete from storage.objects; get diagnostics n=row_count; assert n=0;
  reset role;

  -- Removing: allowed until the dishes were made from it.
  assert public.menu_file_to_remove(id2)=two;
  perform pg_temp.act(admin,'aal2');
  assert public.admin_mark_menu_files(array[id1],true)=1;
  assert (select used_at is not null and used_by=admin from private.menu_files where id=id1);
  assert (select count(*) filter (where used_at is null)=1 and bool_and(stage='submitted' and not visible) from public.admin_menu_files(r));
  perform pg_temp.act(owner);
  assert (select used from public.my_menu_files(r) where id=id1);
  perform pg_temp.refused(format('select public.menu_file_to_remove(%L)',id1),'MENU_FILE_USED');
  perform pg_temp.act(admin,'aal2');
  perform public.admin_mark_menu_files(array[id1],false);
  assert public.menu_file_to_remove(id1)=one;
  perform public.forget_menu_file(id2);
  assert (select count(*) from private.menu_files)=1;

  -- 20 files for a restaurant. The counter page counts towards the same 20.
  for g in 2..20 loop
    p:=admin||'/'||r||'/'||gen_random_uuid()||'.png';
    assert pg_temp.send(admin,p,'aal2');
    perform public.record_menu_file(admin,p,'page '||g,'photo',10);
  end loop;
  p:=owner||'/'||r||'/'||gen_random_uuid()||'.png';
  assert pg_temp.send(owner,p);
  perform pg_temp.refused(format('select public.record_menu_file(%L,%L,''x'',''photo'',10)',owner,p),'MENU_FILES_FULL');
  assert not pg_temp.send(admin,admin||'/'||gen_random_uuid()||'/'||gen_random_uuid()||'.png','aal2'),'no such restaurant';

  -- A sender can't fill the storage with files that are never recorded.
  n:=0;
  for g in 1..40 loop if pg_temp.send(claimant,claimant||'/new/'||gen_random_uuid()||'.jpg') then n:=n+1; end if; end loop;
  assert n=30, n;

  -- Someone claiming a listed restaurant: the team sees the menu next to that listing.
  perform pg_temp.act(admin,'aal2');
  insert into public.restaurants(name,onboarding_status) values('Listed Grill','live') returning id into listed;
  select name into p from storage.objects where name like claimant||'/%' limit 1;
  perform public.record_menu_file(claimant,p,'menu','photo',10);
  perform pg_temp.act(claimant);
  perform public.request_restaurant_claim(listed,'A Claimant','01000000001','owner',null,'2026-07-24-merchant-v1');
  perform pg_temp.act(admin,'aal2');
  assert (select stage='claim' and restaurant_name='Listed Grill' from public.admin_menu_files(listed));

  -- A problem with the files never stops a sign-up.
  drop function private.feed_shop(uuid);
  insert into public.merchant_staff values(claimant,listed,'staff');
  raise notice 'PASS 327 restaurant menu files';
end $$;
rollback;
