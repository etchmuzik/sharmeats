\set ON_ERROR_STOP on
begin;
create table public.restaurant_settlements (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null,
  period_start date not null,
  period_end date not null,
  status text not null default 'draft',
  unique (restaurant_id, period_start, period_end)
);
\ir ../migrations/243_settlement_period_exclusivity.sql
do $$
declare
  merchant uuid := gen_random_uuid();
  second_merchant uuid := gen_random_uuid();
begin
  insert into public.restaurant_settlements(restaurant_id,period_start,period_end,status)
    values(merchant,'2026-11-01','2026-11-07','paid');
  -- An exact rerun still uses the existing unique arbiter.
  insert into public.restaurant_settlements(restaurant_id,period_start,period_end)
    values(merchant,'2026-11-01','2026-11-07')
    on conflict(restaurant_id,period_start,period_end) do update set status='draft'
    where restaurant_settlements.status <> 'paid';
  if not exists (select from public.restaurant_settlements where restaurant_id=merchant and status='paid') then
    raise exception 'paid statement changed on repeat';
  end if;
  begin
    insert into public.restaurant_settlements(restaurant_id,period_start,period_end)
      values(merchant,'2026-11-07','2026-11-13');
    raise exception 'overlapping boundary date accepted';
  exception when exclusion_violation then null;
  end;
  insert into public.restaurant_settlements(restaurant_id,period_start,period_end)
    values(merchant,'2026-11-08','2026-11-14'), (second_merchant,'2026-11-01','2026-11-07');
  if (select count(*) from public.restaurant_settlements) <> 3 then raise exception 'adjacent or separate restaurant failed'; end if;
end;
$$;
rollback;
