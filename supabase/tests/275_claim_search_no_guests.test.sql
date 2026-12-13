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

\ir ../migrations/273_restaurant_claims.sql
\ir ../migrations/275_claim_search_no_guests.sql

do $$
declare
  a uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  r1 uuid; r2 uuid; r3 uuid; n int; claim uuid;
begin
  insert into public.zones values ('naama','Naama Bay'), ('hadaba','Hadaba');
  insert into auth.users(id, is_anonymous) values (a, false), (guest, true);
  insert into public.users(id,email,role) values (a,'a@x','customer'), (guest,null,'customer');
  insert into public.restaurants(name,zone,address) values ('C''La Vie Sharm','naama','Naama St') returning id into r1;
  insert into public.restaurants(name,zone,address) values ('Fish Mart Seafood','hadaba','Old Market') returning id into r2;
  insert into public.restaurants(name,zone,address) values ('Arafa','hadaba','Hadaba Rd') returning id into r3;

  perform set_config('test.actor', a::text, true);

  -- Punctuation and spaces ignored.
  select count(*) into n from public.list_claimable_restaurants('cla vie');
  if n <> 1 then raise exception 'cla vie matched %', n; end if;
  select count(*) into n from public.list_claimable_restaurants('fishmart');
  if n <> 1 then raise exception 'fishmart matched %', n; end if;
  -- Area name.
  select count(*) into n from public.list_claimable_restaurants('naama bay');
  if n <> 1 then raise exception 'zone search matched %', n; end if;
  select count(*) into n from public.list_claimable_restaurants('hadaba');
  if n <> 2 then raise exception 'hadaba matched %', n; end if;
  -- Punctuation-only terms still match nothing; plain search still works.
  select count(*) into n from public.list_claimable_restaurants('%');
  if n <> 0 then raise exception 'wildcard matched %', n; end if;
  select count(*) into n from public.list_claimable_restaurants('!!');
  if n <> 0 then raise exception 'punctuation-only matched %', n; end if;
  select count(*) into n from public.list_claimable_restaurants('arafa');
  if n <> 1 then raise exception 'plain search matched %', n; end if;
  select count(*) into n from public.list_claimable_restaurants(null);
  if n <> 3 then raise exception 'empty search listed %', n; end if;

  -- A real account can claim.
  claim := public.request_restaurant_claim(r1, 'Mona Ali', '+201000000000', 'owner', null, 'v1');
  if claim is null then raise exception 'real account could not claim'; end if;

  -- A guest session cannot.
  perform set_config('test.actor', guest::text, true);
  begin
    perform public.request_restaurant_claim(r2, 'Guest Person', '+201000000001', 'owner', null, 'v1');
    raise exception 'guest claimed';
  exception when check_violation then
    if sqlerrm <> 'NOT_ELIGIBLE' then raise exception 'guest got %', sqlerrm; end if;
  end;

  -- One overload each, no anon execute.
  if (select count(*) from pg_proc where proname in ('list_claimable_restaurants','request_restaurant_claim')) <> 2 then
    raise exception 'extra overloads';
  end if;
  if has_function_privilege('anon', 'public.request_restaurant_claim(uuid,text,text,text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.list_claimable_restaurants(text)', 'execute') then
    raise exception 'anon can execute';
  end if;
end $$;

rollback;
