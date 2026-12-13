-- Measure workflow actions independently of push provider responses. These
-- cohorts include customers without tokens and kitchens with a muted feed.
create function public.dispatch_notification_outcomes()
returns table(as_of timestamptz, unanswered_offers bigint, kitchen_claimed_60s bigint,
  kitchen_cases bigint, item_decisions_on_time bigint, item_requests bigint,
  registered_drivers bigint, eligible_drivers bigint, registered_restaurants bigint, active_restaurants bigint,
  restaurants_missing_staff bigint)
language plpgsql stable security definer set search_path='' as $$
declare
  cutoff timestamptz := statement_timestamp();
  since_at timestamptz := cutoff - interval '24 hours';
begin
  if auth.uid() is null or not coalesce(public.ops_can('dispatch_orders'),false) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  return query
    -- The audit event is when dispatch actually gained a claimable episode.
    -- The exception's opened_at can be backdated to when the kitchen was due.
    with kitchens as (
      select exists (
        select from private.order_ops_events c
         where c.order_id=e.order_id and c.episode=e.episode and c.event='claimed'
           and c.actor_id is not null and 'restaurant_confirmation'=any(c.reasons)
           and c.created_at between e.created_at and e.created_at+interval '60 seconds'
      ) as claimed
      from private.order_ops_events e
      where e.event='opened' and 'restaurant_confirmation'=any(e.reasons)
        and e.created_at > since_at and e.created_at <= cutoff-interval '60 seconds'
    ), items as (
      -- A proposal withdrawn before expiry did not get a full response window.
      -- Superseding it AFTER expiry cannot erase a missed deadline.
      select p.status in ('approved','cancelled') and p.decided_by=o.user_id
        and p.decided_at >= p.created_at and p.decided_at < p.expires_at as timely
      from private.order_item_recoveries p join public.orders o on o.id=p.order_id
      where p.expires_at > since_at and p.expires_at <= cutoff and o.user_id is not null
        and (p.status='pending' or p.decided_at >= p.expires_at
          or (p.status in ('approved','cancelled') and p.decided_by=o.user_id and p.decided_at>=p.created_at))
    ), registrations as (
      -- Snapshot of app-specific registrations, independent of the 24h window.
      -- Migration 242 enforces the project for each surface. Multiple installs
      -- and multiple staff accounts must not inflate either coverage ratio.
      select distinct t.user_id,t.app_surface from public.push_tokens t
      where t.app_surface in ('driver','restaurant') and t.expo_project_id is not null
        and t.token ~ '^(ExponentPushToken|ExpoPushToken)\[[^]]+\]$'
    ), drivers_now as (
      select count(t.user_id) as registered,count(*) as eligible
      from public.drivers d join public.users u on u.id=d.profile_id and not u.is_blocked
      left join registrations t on t.user_id=u.id and t.app_surface='driver'
      where d.is_active and d.is_verified
    ), restaurants_now as (
      -- Include venues even when nobody can register a kitchen device yet.
      select r.id, count(t.user_id)>0 as registered, count(u.id)=0 as missing_staff
      from public.restaurants r
      left join public.merchant_staff s on s.restaurant_id=r.id
      left join public.users u on u.id=s.profile_id and not u.is_blocked
      left join registrations t on t.user_id=u.id and t.app_surface='restaurant'
      where r.is_active
      group by r.id
    )
    select cutoff,
      -- The expiry sweep stamps responded_at even when the driver never replied.
      (select count(*) from public.order_assignments a where a.status='expired'
        and a.offer_expires_at > since_at and a.offer_expires_at <= cutoff),
      k.timely, k.total, i.timely, i.total, d.registered, d.eligible, r.registered, r.total, r.missing_staff
    from (select count(*) filter(where claimed) as timely,count(*) as total from kitchens) k
    cross join (select count(*) filter(where timely) as timely,count(*) as total from items) i
    cross join drivers_now d
    cross join (select count(*) filter(where registered) as registered, count(*) as total,
      count(*) filter(where missing_staff) as missing_staff from restaurants_now) r;
end $$;
revoke all on function public.dispatch_notification_outcomes() from public,anon,authenticated;
grant execute on function public.dispatch_notification_outcomes() to authenticated;
notify pgrst,'reload schema';
