-- Measure workflow actions independently of push provider responses. These
-- cohorts include customers without tokens and kitchens with a muted feed.
create function public.dispatch_notification_outcomes()
returns table(as_of timestamptz, unanswered_offers bigint, kitchen_claimed_60s bigint,
  kitchen_cases bigint, item_decisions_on_time bigint, item_requests bigint)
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
    )
    select cutoff,
      -- The expiry sweep stamps responded_at even when the driver never replied.
      (select count(*) from public.order_assignments a where a.status='expired'
        and a.offer_expires_at > since_at and a.offer_expires_at <= cutoff),
      k.timely, k.total, i.timely, i.total
    from (select count(*) filter(where claimed) as timely,count(*) as total from kitchens) k
    cross join (select count(*) filter(where timely) as timely,count(*) as total from items) i;
end $$;
revoke all on function public.dispatch_notification_outcomes() from public,anon,authenticated;
grant execute on function public.dispatch_notification_outcomes() to authenticated;
notify pgrst,'reload schema';
