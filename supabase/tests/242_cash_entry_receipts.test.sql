\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema auth;
create function auth.uid() returns uuid language sql as $$select current_setting('test.actor')::uuid$$;
create type app_role as enum ('admin','dispatcher','driver');
create function auth_role() returns app_role language sql as $$select current_setting('test.role')::app_role$$;
create table public.drivers(id uuid primary key, name text, profile_id uuid);
create table public.orders(id uuid primary key);
\ir ../migrations/104_driver_cash_reconciliation.sql
\ir ../migrations/242_cash_entry_receipts.sql
do $$
declare
  driver uuid := gen_random_uuid();
  operator_id uuid := gen_random_uuid();
  first_receipt uuid := gen_random_uuid();
  next_receipt uuid := gen_random_uuid();
begin
  perform set_config('test.actor', operator_id::text, true);
  perform set_config('test.role','admin', true);
  insert into public.drivers(id) values (driver);
  insert into public.driver_cash_ledger(driver_id,delta_egp,reason) values(driver,100,'cod_collected');
  if public.record_cash_entry_once(first_receipt, driver, 20, 'hand_in') <> 80 then raise exception 'first balance'; end if;
  if public.record_cash_entry_once(next_receipt, driver, 20, 'hand_in') <> 60 then raise exception 'second same-amount hand-in'; end if;
  if public.record_cash_entry_once(first_receipt, driver, 20, 'hand_in') <> 80 then raise exception 'lost-response retry'; end if;
  if (select count(*) from public.driver_cash_ledger where reason='hand_in') <> 2 then raise exception 'entry count'; end if;
  begin
    perform public.record_cash_entry_once(first_receipt, driver, 25, 'hand_in');
    raise exception 'changed amount accepted';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('test.role','driver', true);
  begin
    perform public.record_cash_entry_once(first_receipt, driver, 20, 'hand_in');
    raise exception 'driver read operator receipt';
  exception when insufficient_privilege then null;
  end;
end;
$$;
rollback;
