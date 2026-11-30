-- A delivered order contributes to a restaurant's statement by delivery date.
-- Keep the existing exact-period unique key for draft refreshes (ON CONFLICT).
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- Never change existing statements to reconcile a historical disagreement.
-- Refuse rollout until a finance owner resolves overlapping periods.
do $$
begin
  if exists (
    select from public.restaurant_settlements a join public.restaurant_settlements b
      on a.restaurant_id = b.restaurant_id and a.id < b.id
     and a.period_start <= b.period_end and b.period_start <= a.period_end
  ) then
    raise exception 'SETTLEMENT_PERIOD_OVERLAP_REQUIRES_REVIEW';
  end if;
end;
$$;

alter table public.restaurant_settlements
  add constraint restaurant_settlements_nonoverlapping_periods
  exclude using gist (restaurant_id with =, daterange(period_start, period_end, '[]') with &&);
