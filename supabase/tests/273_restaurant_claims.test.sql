\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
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

\ir ../migrations/273_restaurant_claims.sql
\ir ../migrations/301_restaurant_claims_rls_initplan.sql

do $$
declare
  admin_id uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  drv uuid := gen_random_uuid();
  blocked uuid := gen_random_uuid();
  existing_owner uuid := gen_random_uuid();
  r1 uuid; r2 uuid; r3 uuid; shop uuid;
  claim_a uuid; claim_b uuid; claim_c uuid; again uuid;
  n int;
  res record;
begin
  insert into public.zones values ('naama','Naama Bay'), ('hadaba','Hadaba');
  insert into public.users(id,email,role) values
    (admin_id,'admin@x','admin'), (a,'a@x','customer'), (b,'b@x','customer'), (c,'c@x','customer'),
    (drv,'d@x','driver'), (existing_owner,'o@x','merchant_staff');
  insert into public.users(id,email,role,is_blocked) values (blocked,'blk@x','customer',true);
  insert into public.restaurants(name,zone,address,phone,place_id) values ('Ayosha','naama','Naama St','+201','g1') returning id into r1;
  insert into public.restaurants(name,zone,address) values ('Boharat','naama','Naama St 2') returning id into r2;
  insert into public.restaurants(name,zone) values ('Owned Grill','hadaba') returning id into r3;
  insert into public.restaurants(name,zone,vertical_id) values ('Corner Shop','naama','grocery') returning id into shop;
  insert into public.merchant_staff values (existing_owner, r3, 'owner');

  -- Anonymous callers get nothing.
  perform set_config('test.actor', '', true);
  begin perform public.list_claimable_restaurants(null); raise exception 'anon listed';
  exception when check_violation then null; end;

  -- A customer sees unowned food listings only, and the search narrows them.
  perform set_config('test.actor', a::text, true);
  select count(*) into n from public.list_claimable_restaurants(null);
  if n <> 2 then raise exception 'expected 2 claimable, got %', n; end if;
  if exists (select 1 from public.list_claimable_restaurants(null) l where l.restaurant_id in (r3, shop)) then
    raise exception 'owned or non-food listing offered';
  end if;
  select count(*) into n from public.list_claimable_restaurants('ayo');
  if n <> 1 then raise exception 'search did not narrow: %', n; end if;
  select count(*) into n from public.list_claimable_restaurants('%');
  if n <> 0 then raise exception 'wildcard search matched %', n; end if;

  -- Validation.
  begin perform public.request_restaurant_claim(r1, 'Amr', '+201000000', 'owner', null, null);
    raise exception 'no terms accepted';
  exception when check_violation then null; end;
  begin perform public.request_restaurant_claim(r1, 'Amr', '+201000000', 'chef', null, 'v1');
    raise exception 'bad role accepted';
  exception when check_violation then null; end;
  begin perform public.request_restaurant_claim(r1, 'A', '+201000000', 'owner', null, 'v1');
    raise exception 'short name accepted';
  exception when check_violation then null; end;

  -- A claims Ayosha; a repeat submit is a no-op; a second listing is refused.
  claim_a := public.request_restaurant_claim(r1, 'Amr', '+201000000', 'owner', 'I run it', 'v1');
  again := public.request_restaurant_claim(r1, 'Amr', '+201000000', 'owner', 'I run it', 'v1');
  if again <> claim_a then raise exception 'repeat submit made a second claim'; end if;
  begin perform public.request_restaurant_claim(r2, 'Amr', '+201000000', 'owner', null, 'v1');
    raise exception 'second pending claim accepted';
  exception when check_violation then null; end;

  select * into res from public.my_restaurant_claim();
  if res.claim_id <> claim_a or res.restaurant_name <> 'Ayosha' or res.status <> 'pending' then
    raise exception 'my_restaurant_claim %', res;
  end if;

  -- A claim grants nothing until an admin decides.
  if exists (select 1 from public.merchant_staff where profile_id = a) then raise exception 'claim granted access'; end if;

  -- Ineligible accounts and owned listings.
  perform set_config('test.actor', drv::text, true);
  begin perform public.request_restaurant_claim(r2, 'Driver', '+201000001', 'owner', null, 'v1');
    raise exception 'driver claimed';
  exception when check_violation then null; end;
  perform set_config('test.actor', blocked::text, true);
  begin perform public.request_restaurant_claim(r2, 'Blocked', '+201000002', 'owner', null, 'v1');
    raise exception 'blocked account claimed';
  exception when check_violation then null; end;
  perform set_config('test.actor', existing_owner::text, true);
  begin perform public.request_restaurant_claim(r2, 'Owner', '+201000003', 'owner', null, 'v1');
    raise exception 'existing merchant claimed';
  exception when check_violation then null; end;
  perform set_config('test.actor', b::text, true);
  begin perform public.request_restaurant_claim(r3, 'Bassem', '+201000004', 'owner', null, 'v1');
    raise exception 'owned listing claimed';
  exception when check_violation then null; end;
  begin perform public.request_restaurant_claim(shop, 'Bassem', '+201000004', 'owner', null, 'v1');
    raise exception 'grocery listing claimed';
  exception when check_violation then null; end;

  -- B also claims Ayosha (rival claim).
  claim_b := public.request_restaurant_claim(r1, 'Bassem', '+201000004', 'manager', null, 'v1');

  -- C claims Boharat then withdraws; withdrawing twice fails; B cannot withdraw C's.
  perform set_config('test.actor', c::text, true);
  claim_c := public.request_restaurant_claim(r2, 'Cherif', '+201000005', 'owner', null, 'v1');
  perform set_config('test.actor', b::text, true);
  begin perform public.withdraw_restaurant_claim(claim_c); raise exception 'withdrew another account''s claim';
  exception when check_violation then null; end;
  perform set_config('test.actor', c::text, true);
  perform public.withdraw_restaurant_claim(claim_c);
  begin perform public.withdraw_restaurant_claim(claim_c); raise exception 'withdrew twice';
  exception when check_violation then null; end;

  -- Customers cannot see or decide the queue.
  begin perform public.admin_list_restaurant_claims('pending'); raise exception 'customer read queue';
  exception when check_violation then null; end;
  begin perform public.admin_decide_restaurant_claim(claim_a, true, null); raise exception 'customer approved';
  exception when check_violation then null; end;

  -- Admin queue shows both pending claims with the listing phone.
  perform set_config('test.actor', admin_id::text, true);
  select count(*) into n from public.admin_list_restaurant_claims('pending');
  if n <> 2 then raise exception 'queue size %', n; end if;
  if not exists (select 1 from public.admin_list_restaurant_claims('pending') q
                  where q.claim_id = claim_a and q.claimant_email = 'a@x' and q.listing_phone = '+201') then
    raise exception 'queue row missing details';
  end if;

  -- Rejection needs a reason.
  begin perform public.admin_decide_restaurant_claim(claim_b, false, '  '); raise exception 'reasonless reject';
  exception when check_violation then null; end;

  -- Approve A: owner link, role flip, terms stamped, rival closed, visibility untouched.
  select * into res from public.admin_decide_restaurant_claim(claim_a, true, null);
  if res.decided_status <> 'approved' or res.other_claims_closed <> 1 then raise exception 'approve result %', res; end if;
  if not exists (select 1 from public.merchant_staff where profile_id = a and restaurant_id = r1 and staff_role = 'owner') then
    raise exception 'owner not linked';
  end if;
  if (select role from public.users where id = a) <> 'merchant_staff' then raise exception 'role not flipped'; end if;
  if (select terms_version from public.restaurants where id = r1) is distinct from 'v1' then raise exception 'terms not stamped'; end if;
  if (select is_active from public.restaurants where id = r1) then raise exception 'approval made listing visible'; end if;
  if (select status from public.restaurant_claims where id = claim_b) <> 'rejected' then raise exception 'rival claim left open'; end if;
  begin perform public.admin_decide_restaurant_claim(claim_a, true, null); raise exception 'approved twice';
  exception when check_violation then null; end;

  perform set_config('test.actor', a::text, true);
  if (select m.status from public.my_restaurant_claim() m) <> 'approved' then raise exception 'claimant status not approved'; end if;
  perform set_config('test.actor', b::text, true);
  if (select m.decision_reason from public.my_restaurant_claim() m) is null then raise exception 'rival reason missing'; end if;

  -- The claimed listing leaves the claimable list.
  perform set_config('test.actor', b::text, true);
  if exists (select 1 from public.list_claimable_restaurants(null) l where l.restaurant_id = r1) then
    raise exception 'claimed listing still offered';
  end if;

  -- Rows are readable by their own account only (RLS), admins see all.
  perform set_config('test.actor', b::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.restaurant_claims;
  if n <> 1 then raise exception 'B sees % claims', n; end if;
  execute 'reset role';
  perform set_config('test.actor', admin_id::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.restaurant_claims;
  if n <> 3 then raise exception 'admin sees % claims', n; end if;
  begin
    insert into public.restaurant_claims(restaurant_id, profile_id, contact_name, contact_phone, claimant_role, terms_version)
    values (r2, admin_id, 'Direct', '+201000009', 'owner', 'v1');
    raise exception 'direct insert allowed';
  exception when insufficient_privilege then null; end;
  execute 'reset role';

  -- anon holds no execute on any claim function.
  if has_function_privilege('anon', 'public.list_claimable_restaurants(text)', 'execute')
     or has_function_privilege('anon', 'public.request_restaurant_claim(uuid,text,text,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.withdraw_restaurant_claim(uuid)', 'execute')
     or has_function_privilege('anon', 'public.my_restaurant_claim()', 'execute')
     or has_function_privilege('anon', 'public.admin_list_restaurant_claims(text)', 'execute')
     or has_function_privilege('anon', 'public.admin_decide_restaurant_claim(uuid,boolean,text)', 'execute')
     or has_table_privilege('anon', 'public.restaurant_claims', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_claims', 'insert,update,delete,truncate') then
    raise exception 'anon/authenticated privilege leak';
  end if;
end;
$$;
rollback;
