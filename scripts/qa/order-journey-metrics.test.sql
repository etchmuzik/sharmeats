-- Run in an empty test database. report_sql is the unmodified query used by reporting.
\set ON_ERROR_STOP on
begin;
create schema private;
create table public.users(id int primary key, role text);
create table public.orders(id int primary key, placed_at timestamptz, status text,
  scheduled_for timestamptz, kitchen_start_at timestamptz, sla_minutes integer,
  fulfillment_type text default 'platform', payment_status text default 'paid', total_egp int default 100);
create table public.order_status_events(order_id int, status text, actor_role text, actor_id int, created_at timestamptz);
create table public.order_assignments(order_id int, status text, assigned_by text, responded_at timestamptz);
create table public.support_cases(order_id int);
create table public.payment_reconciliation_exclusions(order_id int);
create table private.order_ops_exceptions(order_id int, resolved_at timestamptz);
create table private.order_ops_events(order_id int, actor_id int, event text);
create table private.delivery_photo_reviews(order_id int, resolved_at timestamptz, reviewed_by int);
create temporary view report as :report_sql ;

do $$ begin
  if exists(select from report where placed <> 0 or unassisted_completion_pct is not null or median_ack_minutes is not null)
    then raise exception 'An empty cohort must not yield a performance rate'; end if;
end $$;
insert into public.users values (10,'merchant_staff'), (20,'dispatcher'), (30,'driver');
insert into public.orders(id,placed_at,status) select n, now() - interval '2 hours', 'delivered' from generate_series(1,13) n;
update public.orders set payment_status = 'pending' where id in (5,10);
update public.orders set total_egp = 0 where id = 10;
update public.orders set status = 'rejected' where id = 8;
update public.orders set fulfillment_type = 'self_delivery' where id = 11;
insert into public.payment_reconciliation_exclusions values (9);
insert into public.order_status_events select id, 'accepted', null, null, placed_at + interval '1 minute' from public.orders;
insert into public.order_status_events select id, 'preparing', 'merchant_staff', 10, placed_at + interval '5 minutes'
  from public.orders where id not in (2,8);
insert into public.order_assignments select id,'completed', 'auto', placed_at + interval '7 minutes' from public.orders where id <> 8;
insert into private.order_ops_exceptions values (1, now()), (3, now()), (4, null);
-- Server-owned escalation recovers without operator action on 1. A dispatcher actually intervenes on 3.
insert into private.order_ops_events values (1, null, 'opened'), (1, 30, 'resolved'), (3, 20, 'claimed'), (3, 20, 'released');
insert into private.delivery_photo_reviews values (1, now(), null), (12, null, null), (13, now(), 20);
insert into public.support_cases values (6), (6);
update public.order_assignments set assigned_by = 'dispatcher' where order_id = 7;
do $$ declare sample record; begin
  select * into strict sample from report where label='last_30_days';
  if (sample.placed, sample.delivered, sample.acknowledgment_samples, sample.median_ack_minutes,
      sample.confirmed_assignment_samples, sample.median_assignment_minutes, sample.order_linked_support_cases,
      sample.terminal_with_recorded_ops_action, sample.delivered_with_open_exception,
      sample.delivered_awaiting_proof, sample.delivered_with_unsettled_payment, sample.terminal_eligible, sample.delivered_without_recorded_ops_help,
      sample.unassisted_completion_pct, sample.support_cases_per_100_orders)
    is distinct from (11::bigint,10::bigint,9::bigint,5.0,10::bigint,7.0,2::numeric,
      3::bigint,1::bigint,1::bigint,1::bigint,11::bigint,2::bigint,18.2,18.2)
    then raise exception 'Unexpected order journey cohort: %',row_to_json(sample); end if;
end $$;
-- Keep deliberate advance booking time out of the dispatch performance measurement.
update public.orders set scheduled_for = placed_at + interval '90 minutes', sla_minutes = 30 where id in (1,2,3,4);
update public.orders set kitchen_start_at = placed_at + interval '65 minutes' where id = 2;
update public.orders set sla_minutes = null where id = 4;
update public.order_assignments a set responded_at = o.placed_at + interval '67 minutes' from public.orders o where a.order_id=o.id and o.id=1;
update public.order_assignments a set responded_at = o.placed_at + interval '68 minutes' from public.orders o where a.order_id=o.id and o.id=2;
do $$ declare sample record; begin
  select * into strict sample from report where label='last_30_days';
  if (sample.asap_assignment_samples,sample.median_asap_assignment_minutes,
      sample.scheduled_assignment_samples,sample.median_scheduled_minutes_from_dispatch_window,
      sample.scheduled_assignments_before_window,sample.scheduled_assignments_without_recorded_window)
    is distinct from (6::bigint,7.0,2::bigint,5.0,1::bigint,1::bigint)
    then raise exception 'Incorrect elapsed time after dispatch opened: %',row_to_json(sample); end if;
end $$;
rollback;
