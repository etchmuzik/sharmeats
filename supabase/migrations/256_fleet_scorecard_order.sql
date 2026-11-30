-- Rank by the same four observed conditions highlighted by the admin dashboard.
create or replace function public.all_restaurant_scorecards(p_days integer default 30)
returns table (
  restaurant_id uuid, restaurant_name text, orders integer, acceptance_rate numeric,
  reject_rate numeric, cancel_rate numeric, on_time_rate numeric, avg_prep_minutes numeric,
  avg_food_rating numeric
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;

  return query
    select r.id, r.name, sc.orders, sc.acceptance_rate, sc.reject_rate, sc.cancel_rate,
           sc.on_time_rate, sc.avg_prep_minutes, sc.avg_food_rating
    from public.restaurants r
    cross join lateral public.restaurant_scorecard(r.id, p_days) sc
    where r.is_active and sc.orders > 0
    order by (
      case when sc.reject_rate >= 0.10 then 1 else 0 end +
      case when sc.cancel_rate >= 0.10 then 1 else 0 end +
      case when sc.on_time_rate < 0.80 then 1 else 0 end +
      case when sc.avg_food_rating < 4 then 1 else 0 end
    ) desc, sc.reject_rate desc nulls last, sc.cancel_rate desc nulls last,
    sc.on_time_rate asc nulls last, sc.avg_food_rating asc nulls last,
    r.name collate "C", r.id;
end;
$$;
comment on function public.all_restaurant_scorecards(integer) is
  'Admin fleet report. Active restaurants with orders are sorted by the number of observed dashboard alerts, then rejection, cancellation, on-time delivery, rating, name and ID.';
notify pgrst, 'reload schema';
