-- Load both original RPCs and the real migration, including its drift checks.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema auth;
create type public.app_role as enum ('admin','dispatcher','merchant_staff','customer','driver');
create table public.users(id uuid primary key, role public.app_role not null);
create table public.merchant_staff(profile_id uuid, restaurant_id uuid);
create table public.drivers(id uuid primary key, name text, profile_id uuid);
create table public.orders(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('fixture.subject',true),'')::uuid;
$$;
create function public.auth_role() returns public.app_role language sql stable as $$
  select role from public.users where id = auth.uid();
$$;
create function public.is_merchant_staff(venue uuid) returns boolean language sql stable as $$
  select exists (select from public.merchant_staff where profile_id = auth.uid() and restaurant_id = venue);
$$;

\ir ../migrations/077_restaurant_scorecards.sql
\ir ../migrations/104_driver_cash_reconciliation.sql
\ir ../migrations/225_role_checks_fail_closed.sql

-- A session with no profile must receive the authorization error before any financial or report read.
select set_config('fixture.subject', gen_random_uuid()::text, true);
set local role authenticated;
do $$
begin
  begin
    perform public.restaurant_scorecard(gen_random_uuid(), 30);
    raise exception 'Expected a missing-profile scorecard denial';
  exception when check_violation then
    assert sqlerrm = 'NOT_AUTHORIZED', sqlerrm;
  end;
  begin
    perform public.record_cash_handin(gen_random_uuid(), 1, 'hand_in', null);
    raise exception 'Expected a missing-profile hand-in denial';
  exception when check_violation then
    assert sqlerrm = 'NOT_AUTHORIZED', sqlerrm;
  end;
end $$;
rollback;
