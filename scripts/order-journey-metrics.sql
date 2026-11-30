-- Read-only aggregates for platform deliveries. Run with reporting access to
-- the exception and delivery-photo audit tables through migration 252. No order or guest IDs are returned.
with cohort as (
  select o.id, o.placed_at, o.status, o.scheduled_for,
    case when o.scheduled_for is null then o.placed_at
      when o.kitchen_start_at is not null then greatest(o.placed_at, o.kitchen_start_at)
      when o.sla_minutes >= 0 then greatest(o.placed_at, o.scheduled_for - make_interval(mins => o.sla_minutes))
    end as dispatch_due_at,
    (o.payment_status = 'paid' or (o.total_egp = 0 and o.payment_status = 'pending')) as settled,
    (select min(e.created_at) from public.order_status_events e
      where e.order_id = o.id and e.actor_role = 'merchant_staff' and e.actor_id is not null
        and e.status in ('accepted', 'preparing', 'ready')) as acknowledged_at,
    (select min(a.responded_at) from public.order_assignments a
      where a.order_id = o.id and a.status in ('accepted', 'completed')) as driver_accepted_at,
    (select count(*) from public.support_cases s where s.order_id = o.id) as cases,
    exists(select from private.order_ops_exceptions x where x.order_id = o.id and x.resolved_at is null) as open_exception,
    exists(select from private.delivery_photo_reviews r where r.order_id = o.id and r.resolved_at is null) as pending_photo,
    exists(select from public.order_status_events e where e.order_id = o.id
      and e.actor_role in ('dispatcher', 'admin') and e.actor_id is not null)
      or exists(select from public.order_assignments a where a.order_id = o.id and a.assigned_by = 'dispatcher')
      or exists(select from private.order_ops_events e join public.users u on u.id = e.actor_id
        where e.order_id = o.id and e.event in ('claimed', 'released', 'resolved')
          and u.role in ('dispatcher', 'admin'))
      or exists(select from private.delivery_photo_reviews r where r.order_id = o.id and r.reviewed_by is not null) as ops_assisted
  from public.orders o
  where o.fulfillment_type = 'platform'
    and not exists(select from public.payment_reconciliation_exclusions x where x.order_id = o.id)
), classified as (
  select c.*, c.status in ('delivered', 'rejected', 'cancelled') as terminal,
    c.status = 'delivered' and c.settled and c.acknowledged_at is not null
      and c.driver_accepted_at is not null and not c.open_exception and not c.pending_photo
      and not c.ops_assisted and c.cases = 0 as unassisted
  from cohort c
), periods(label, starts_at) as (
  values ('last_30_days', now() - interval '30 days'), ('history', '-infinity'::timestamptz)
)
select p.label, count(c.id) as placed, count(*) filter(where c.status = 'delivered') as delivered,
  count(c.acknowledged_at) as acknowledgment_samples,
  round((percentile_cont(0.5) within group(order by extract(epoch from (c.acknowledged_at - c.placed_at)) / 60))::numeric, 1) as median_ack_minutes,
  count(c.driver_accepted_at) as confirmed_assignment_samples,
  round((percentile_cont(0.5) within group(order by extract(epoch from (c.driver_accepted_at - c.placed_at)) / 60))::numeric, 1) as median_assignment_minutes,
  count(*) filter(where c.scheduled_for is null and c.driver_accepted_at >= c.placed_at) as asap_assignment_samples,
  round((percentile_cont(0.5) within group(order by extract(epoch from (c.driver_accepted_at - c.placed_at)) / 60)
    filter(where c.scheduled_for is null and c.driver_accepted_at >= c.placed_at))::numeric, 1) as median_asap_assignment_minutes,
  count(*) filter(where c.scheduled_for is not null and c.driver_accepted_at >= c.dispatch_due_at) as scheduled_assignment_samples,
  round((percentile_cont(0.5) within group(order by extract(epoch from (c.driver_accepted_at - c.dispatch_due_at)) / 60)
    filter(where c.scheduled_for is not null and c.driver_accepted_at >= c.dispatch_due_at))::numeric, 1) as median_scheduled_minutes_from_dispatch_window,
  count(*) filter(where c.scheduled_for is not null and c.driver_accepted_at < c.dispatch_due_at) as scheduled_assignments_before_window,
  count(*) filter(where c.scheduled_for is not null and c.driver_accepted_at is not null and c.dispatch_due_at is null) as scheduled_assignments_without_recorded_window,
  coalesce(sum(c.cases), 0) as order_linked_support_cases,
  round(100.0 * sum(c.cases) / nullif(count(c.id), 0), 1) as support_cases_per_100_orders,
  count(*) filter(where c.terminal) as terminal_eligible,
  count(*) filter(where c.terminal and c.ops_assisted) as terminal_with_recorded_ops_action,
  count(*) filter(where c.status = 'delivered' and c.open_exception) as delivered_with_open_exception,
  count(*) filter(where c.status = 'delivered' and c.pending_photo) as delivered_awaiting_proof,
  count(*) filter(where c.status = 'delivered' and not c.settled) as delivered_with_unsettled_payment,
  count(*) filter(where c.unassisted) as delivered_without_recorded_ops_help,
  round(100.0 * count(*) filter(where c.unassisted) / nullif(count(*) filter(where c.terminal), 0), 1) as unassisted_completion_pct
from periods p left join classified c on c.placed_at >= p.starts_at
group by p.label order by p.label;
