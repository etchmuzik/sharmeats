\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create table auth.users(id uuid primary key, is_anonymous boolean not null default false,
  email text default 'test@example.invalid', email_confirmed_at timestamptz default now(), deleted_at timestamptz, banned_until timestamptz);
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

do $$
declare
  a uuid := gen_random_uuid();
  admin uuid := gen_random_uuid();
  r1 uuid; claim uuid; res record;
begin
  insert into auth.users(id) values (a), (admin);
  insert into public.users(id,email,role) values (a,'a@x','customer'), (admin,'admin@x','admin');
  insert into public.restaurants(name,address) values ('Arafa','Hadaba Rd') returning id into r1;

  perform set_config('test.actor', a::text, true);
  claim := public.request_restaurant_claim(r1, 'Mona Ali', '+201000000000', 'owner', null, 'v1');

  -- Blocked after applying: approval refuses and links nothing.
  update public.users set is_blocked = true where id = a;
  perform set_config('test.actor', admin::text, true);
  begin
    perform public.admin_decide_restaurant_claim(claim, true, null);
    raise exception 'blocked claimant approved';
  exception when check_violation then
    if sqlerrm not like 'NOT_ELIGIBLE%' then raise exception 'blocked claimant got %', sqlerrm; end if;
  end;
  if exists (select 1 from public.merchant_staff where profile_id = a) then raise exception 'blocked claimant linked'; end if;

  -- Turned into a guest session after applying: same.
  update public.users set is_blocked = false where id = a;
  update auth.users set is_anonymous = true where id = a;
  begin
    perform public.admin_decide_restaurant_claim(claim, true, null);
    raise exception 'guest claimant approved';
  exception when check_violation then
    if sqlerrm not like 'NOT_ELIGIBLE%' then raise exception 'guest claimant got %', sqlerrm; end if;
  end;

  -- A normal account still gets approved, and rejecting still works for anyone.
  update auth.users set is_anonymous = false where id = a;
  update auth.users set email_confirmed_at=null where id=a;
  begin
    perform public.admin_decide_restaurant_claim(claim,true,null);
    raise exception 'unverified user approved';
  exception when check_violation then
    if sqlerrm not like 'NOT_ELIGIBLE%' then raise; end if;
  end;
  update auth.users set email_confirmed_at=now(), deleted_at=now() where id=a;
  begin
    perform public.admin_decide_restaurant_claim(claim,true,null);
    raise exception 'deleted user approved';
  exception when check_violation then
    if sqlerrm not like 'NOT_ELIGIBLE%' then raise; end if;
  end;
  update auth.users set deleted_at=null where id=a;
  select * into res from public.admin_decide_restaurant_claim(claim, true, null);
  if res.decided_status <> 'approved' or not exists (select 1 from public.merchant_staff where profile_id = a and restaurant_id = r1)
    then raise exception 'normal approval broke'; end if;

  -- One overload, no anon execute.
  if (select count(*) from pg_proc where proname = 'admin_decide_restaurant_claim') <> 1
     or has_function_privilege('anon', 'public.admin_decide_restaurant_claim(uuid,boolean,text)', 'execute')
     or not has_function_privilege('authenticated', 'public.admin_decide_restaurant_claim(uuid,boolean,text)', 'execute')
    then raise exception 'grants changed'; end if;

  -- Audit view: no client access, service role keeps it.
  if has_table_privilege('authenticated', 'public.ranking_integrity_audit', 'select')
     or has_table_privilege('anon', 'public.ranking_integrity_audit', 'select')
     or not has_table_privilege('service_role', 'public.ranking_integrity_audit', 'select')
    then raise exception 'audit view still readable by clients'; end if;
end $$;
rollback;
