\set ON_ERROR_STOP on
begin;
create table public.driver_settlements (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null,
  period_start date not null,
  period_end date not null,
  status text not null default 'draft',
  unique (driver_id, period_start, period_end)
);
\ir ../migrations/269_driver_settlement_exclusivity.sql
do $$
declare
  driver uuid := gen_random_uuid();
  second_driver uuid := gen_random_uuid();
begin
  insert into public.driver_settlements(driver_id,period_start,period_end,status)
    values(driver,'2026-11-01','2026-11-07','paid');
  -- An exact rerun still uses the existing unique arbiter.
  insert into public.driver_settlements(driver_id,period_start,period_end)
    values(driver,'2026-11-01','2026-11-07')
    on conflict(driver_id,period_start,period_end) do update set status='draft'
    where driver_settlements.status <> 'paid';
  if not exists (select from public.driver_settlements where driver_id=driver and status='paid') then
    raise exception 'paid statement changed on repeat';
  end if;
  begin
    insert into public.driver_settlements(driver_id,period_start,period_end)
      values(driver,'2026-11-05','2026-11-12');
    raise exception 'overlapping period accepted';
  exception when exclusion_violation then null;
  end;
  insert into public.driver_settlements(driver_id,period_start,period_end)
    values(driver,'2026-11-08','2026-11-14'), (second_driver,'2026-11-01','2026-11-07');
  if (select count(*) from public.driver_settlements) <> 3 then raise exception 'adjacent or separate driver failed'; end if;
end;
$$;
rollback;

-- An existing overlap blocks the rollout instead of being rewritten.
begin;
create table public.driver_settlements (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null,
  period_start date not null,
  period_end date not null,
  unique (driver_id, period_start, period_end)
);
insert into public.driver_settlements(driver_id,period_start,period_end)
  values('11111111-1111-4111-8111-111111111111','2026-11-01','2026-11-07'),
        ('11111111-1111-4111-8111-111111111111','2026-11-07','2026-11-13');
savepoint before_rollout;
\set ON_ERROR_STOP off
\ir ../migrations/269_driver_settlement_exclusivity.sql
\set ON_ERROR_STOP on
rollback to savepoint before_rollout;
do $$ begin
  if exists (select from pg_constraint where conname = 'driver_settlements_nonoverlapping_periods') then
    raise exception 'rollout added the rule over an existing overlap';
  end if;
  if (select count(*) from public.driver_settlements) <> 2 then raise exception 'existing statements changed'; end if;
end $$;
rollback;
