-- 269_driver_settlement_exclusivity.sql
--
-- Mig 263 stopped restaurant settlement periods from overlapping, but
-- driver_settlements still only had unique(driver_id, period_start,
-- period_end). Two overlapping driver periods would both count the same
-- driver_earnings rows, which is a double payout.
--
-- Same rule as 263: inclusive date ranges per driver may not overlap. The
-- exact-period unique key stays for draft refreshes (ON CONFLICT).
-- Prod had no overlapping driver periods on 2026-12-12.
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- Never rewrite existing statements to fit the rule. Refuse rollout until a
-- finance owner resolves any overlap.
do $$
begin
  if exists (
    select from public.driver_settlements a join public.driver_settlements b
      on a.driver_id = b.driver_id and a.id < b.id
     and a.period_start <= b.period_end and b.period_start <= a.period_end
  ) then
    raise exception 'DRIVER_SETTLEMENT_PERIOD_OVERLAP_REQUIRES_REVIEW';
  end if;
end;
$$;

alter table public.driver_settlements
  add constraint driver_settlements_nonoverlapping_periods
  exclude using gist (driver_id with =, daterange(period_start, period_end, '[]') with &&);
