-- Aggregate platform-delivery cohorts for the current 30 days and all recorded
-- history. Test exclusions are the known reconciliation exclusions in migration
-- 213. Pilot activity without an exclusion can still be present. No order IDs,
-- money amounts or guest details leave the database.
with cohort as (
  select o.id,o.placed_at,o.status,
    (select min(e.created_at) from public.order_status_events e where e.order_id=o.id and e.status='accepted') as acknowledged_at,
    (select min(a.responded_at) from public.order_assignments a where a.order_id=o.id
      and a.status in ('accepted','completed')) as driver_accepted_at,
    (select count(*) from public.support_cases s where s.order_id=o.id) as cases,
    exists(select from public.order_status_events e where e.order_id=o.id and e.actor_role in ('dispatcher','admin') and e.actor_id is not null)
      or exists(select from public.order_assignments a where a.order_id=o.id and a.assigned_by='dispatcher') as ops_assisted
  from public.orders o where o.fulfillment_type='platform'
    and not exists(select from public.payment_reconciliation_exclusions x where x.order_id=o.id)
), periods(label,starts_at) as (values ('last_30_days',now()-interval '30 days'), ('history','-infinity'::timestamptz))
select p.label, count(c.id) as placed, count(*) filter(where c.status='delivered') as delivered,
  count(c.acknowledged_at) as acknowledgment_samples,
  round((percentile_cont(0.5) within group(order by extract(epoch from (c.acknowledged_at-c.placed_at))/60))::numeric,1) as median_ack_minutes,
  count(c.driver_accepted_at) as confirmed_assignment_samples,
  round((percentile_cont(0.5) within group(order by extract(epoch from (c.driver_accepted_at-c.placed_at))/60))::numeric,1) as median_assignment_minutes,
  coalesce(sum(c.cases),0) as order_linked_support_cases,
  round(100.0*sum(c.cases)/nullif(count(c.id),0),1) as support_cases_per_100_orders,
  count(*) filter(where c.status in ('delivered','rejected','cancelled')) as terminal_eligible,
  count(*) filter(where c.status='delivered' and c.driver_accepted_at is not null and c.acknowledged_at is not null
    and not c.ops_assisted and c.cases=0) as delivered_without_recorded_ops_help,
  round(100.0*count(*) filter(where c.status='delivered' and c.driver_accepted_at is not null and c.acknowledged_at is not null
    and not c.ops_assisted and c.cases=0)/nullif(count(*) filter(where c.status in ('delivered','rejected','cancelled')),0),1) as unassisted_completion_pct
from periods p left join cohort c on c.placed_at >= p.starts_at group by p.label order by p.label;
