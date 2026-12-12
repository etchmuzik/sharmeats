\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql as $$select current_setting('test.actor')::uuid$$;
create type app_role as enum ('admin','dispatcher','driver');
create function auth_role() returns app_role language sql as $$select current_setting('test.role')::app_role$$;
-- Stand-in for mig 264's helper: admin + aal2 (+ verified factor, manage_operations).
create function private.require_delivery_admin() returns void language plpgsql as $$
begin
  if current_setting('test.role') <> 'admin' then raise exception 'NOT_AUTHORIZED'; end if;
  if coalesce(current_setting('test.aal', true), '') <> 'aal2' then raise exception 'MFA_REQUIRED'; end if;
end $$;
create table public.drivers(id uuid primary key, name text, profile_id uuid);
create table public.orders(id uuid primary key);
\ir ../migrations/104_driver_cash_reconciliation.sql
\ir ../migrations/262_cash_entry_receipts.sql
\ir ../migrations/268_cash_adjustments_admin_only.sql
do $$
declare
  driver uuid := gen_random_uuid();
  dispatcher uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
begin
  insert into public.drivers(id) values (driver);
  insert into public.driver_cash_ledger(driver_id,delta_egp,reason) values(driver,100,'cod_collected');

  perform set_config('test.actor', dispatcher::text, true);
  perform set_config('test.role','dispatcher', true);
  if public.record_cash_entry_once(gen_random_uuid(), driver, 30, 'hand_in') <> 70 then raise exception 'dispatcher hand-in'; end if;
  begin
    perform public.record_cash_entry_once(gen_random_uuid(), driver, 71, 'hand_in');
    raise exception 'hand-in above balance accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.record_cash_entry_once(gen_random_uuid(), driver, -70, 'adjustment');
    raise exception 'dispatcher adjustment accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_cash_handin(driver, 70, 'write_off', null);
    raise exception 'dispatcher write-off accepted';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.driver_cash_ledger where driver_id = driver) <> 2 then raise exception 'refused entries left rows'; end if;

  perform set_config('test.actor', admin_id::text, true);
  perform set_config('test.role','admin', true);
  perform set_config('test.aal','aal1', true);
  begin
    perform public.record_cash_handin(driver, 70, 'write_off', null);
    raise exception 'admin without two-step sign-in wrote off';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.aal','aal2', true);
  if public.record_cash_entry_once(gen_random_uuid(), driver, -20, 'adjustment') <> 50 then raise exception 'admin adjustment'; end if;
  if public.record_cash_handin(driver, 50, 'write_off', null) <> 0 then raise exception 'admin write-off'; end if;
  if public.record_cash_handin(driver, 10, 'adjustment', null) <> 10 then raise exception 'admin upward adjustment'; end if;
end;
$$;
rollback;
