\set ON_ERROR_STOP on
\ir 250_scheduled_dispatch_window.test.sql
alter table public.orders add eta_at timestamptz,add subtotal_egp int default 100,add delivery_fee_egp int default 0,add discount_egp int default 0;
alter table public.restaurants add commission_pct numeric default 15;
\ir ../migrations/186_busy_mode.sql
\ir ../migrations/135_commission_snapshot_at_placement.sql
create table public.order_financials(order_id uuid primary key,restaurant_id uuid,subtotal_egp int,discount_egp int,commission_pct numeric,commission_egp int,
 commission_vat_egp int,delivery_fee_egp int,payment_method text,delivered_at timestamptz);
create table plan_credits(order_id uuid primary key,amount int,reason text);
create function public.issue_credit(p_user_id uuid,p_amount_egp int,p_reason text,p_order_id uuid,p_note text) returns void language sql as $$
 insert into plan_credits values(p_order_id,p_amount_egp,p_reason)
$$;
create trigger capture_financials after update of status on public.orders for each row execute function public.snapshot_order_financials();
insert into platform_settings(key,value) values('dispatch_buffer_minutes','5'),('sla_credit_grace_minutes','15'),('sla_credit_pct','10'),('sla_credit_max_egp','100'),('vat_pct','0') on conflict do nothing;
create table plan_252(kind text primary key,id uuid default gen_random_uuid());
insert into plan_252(kind) values ('legacy'),('busy'),('early'),('short_lead'),('capped'),('fresh'),('future'),('due'),('complete'),('late'),('resumed');
insert into orders(id,user_id,restaurant_id,status,scheduled_for,eta_at) select p.id,v.buyer,v.venue,'accepted',now()+interval '2 days',now()+interval '45 minutes'
 from plan_252 p cross join f v where p.kind='legacy';
\ir ../migrations/252_order_kitchen_plan.sql
do $test$
declare v f; estimate integer; baseline timestamptz:=statement_timestamp(); due uuid; resume uuid;
begin
 select * into v from f;
 update restaurants set prep_time_high=20,busy_until=now()+interval '1 hour',busy_extra_minutes=10 where id=v.venue;
 select f0.eta_minutes into estimate from public.delivery_feasibility(v.venue,null) f0;
 assert estimate=35,'busy prep and dispatch buffer must contribute to the same checkout estimate';
 insert into orders(id,user_id,restaurant_id,placed_at,status,accepted_at,scheduled_for,sla_minutes,eta_at,fulfillment_type)
 select p.id,v.buyer,v.venue,baseline,'accepted',baseline,
  case when kind='early' then baseline+interval '1 day' when kind='short_lead' then baseline+interval '5 minutes' end,
  case when kind='capped' then 12 else estimate end,baseline+interval '35 minutes','self_delivery'
 from plan_252 p where kind in ('busy','early','short_lead','capped');
 assert exists(select from orders o join plan_252 p on p.id=o.id where kind='busy' and o.kitchen_prep_minutes=30 and o.kitchen_start_at=baseline and o.kitchen_ready_by=baseline+interval '30 minutes');
 assert exists(select from orders o join plan_252 p on p.id=o.id where kind='early' and o.eta_at=o.scheduled_for and o.kitchen_start_at=o.scheduled_for-interval '35 minutes'
   and o.kitchen_ready_by=o.scheduled_for-interval '5 minutes');
 assert exists(select from orders o join plan_252 p on p.id=o.id where kind='short_lead' and o.kitchen_start_at=baseline and o.kitchen_ready_by=o.scheduled_for);
 assert exists(select from orders o join plan_252 p on p.id=o.id where kind='capped' and o.kitchen_prep_minutes=12);
 update restaurants set prep_time_high=10,busy_until=baseline-interval '1 minute',busy_extra_minutes=45 where id=v.venue;
 assert (select eta_minutes=15 from public.delivery_feasibility(v.venue,null));
 update orders set kitchen_prep_minutes=1,kitchen_ready_by=baseline where id in(select id from plan_252 where kind in('legacy','busy'));
 assert exists(select from orders o join plan_252 p on p.id=o.id where p.kind='legacy' and o.kitchen_prep_minutes is null and o.kitchen_start_at is null
  and o.kitchen_ready_by is null and o.eta_at<o.scheduled_for);
 assert exists(select from orders o join plan_252 p on p.id=o.id where p.kind='busy' and o.kitchen_prep_minutes=30 and o.kitchen_ready_by=baseline+interval '30 minutes');
 update orders set scheduled_for=scheduled_for+interval '1 hour' where id=(select id from plan_252 where kind='early');
 assert exists(select from orders o join plan_252 p on p.id=o.id where p.kind='early' and o.kitchen_prep_minutes=30 and o.eta_at=o.scheduled_for
   and o.kitchen_start_at=o.scheduled_for-interval '35 minutes' and o.kitchen_ready_by=o.scheduled_for-interval '5 minutes');
 insert into orders(id,user_id,restaurant_id,placed_at,status,accepted_at,scheduled_for,sla_minutes,eta_at,fulfillment_type)
 select p.id,v.buyer,v.venue,baseline-interval '2 days',case when kind in ('due','resumed') then 'preparing' else 'accepted' end::order_status_type,
  baseline-interval '2 hours',
  case when kind='future' then baseline+interval '40 minutes' when kind in ('due','resumed') then baseline+interval '10 minutes'
    when kind in('complete','late') then baseline+interval '1 day' end,
  30,baseline-interval '1 day','self_delivery' from plan_252 p where kind in('fresh','future','due','complete','late','resumed');
 assert exists(select from orders o join plan_252 p on p.id=o.id where p.kind='fresh' and o.kitchen_prep_minutes=10);
 select id into due from plan_252 where kind='due'; select id into resume from plan_252 where kind='resumed';
 insert into private.order_item_recoveries(order_id,line_index,original_line,order_total_egp,mode,status,decided_at)
 values(resume,0,'{}',100,'replace','approved',baseline-interval '30 seconds');
 update restaurants set prep_time_high=100,busy_until=now()+interval '2 hours',busy_extra_minutes=60 where id=v.venue;
 update platform_settings set value='true' where key='auto_advance_enabled';
 update platform_settings set value='60' where key='auto_advance_after_seconds';
 perform public.auto_advance_sweep();perform public.auto_advance_sweep();
 assert exists(select from private.order_ops_exceptions where order_id=due and reasons=array['kitchen_ready_overdue'] and resolved_at is null);
 assert not exists(select from private.order_ops_exceptions e join plan_252 p on p.id=e.order_id where p.kind in('future','resumed') and e.reasons && array['kitchen_start_overdue','kitchen_ready_overdue']);
 assert not exists(select from fixture_pushes f0 join plan_252 p on p.id=f0.oid where p.kind='future' and f0.event='merchant_ticket_update');
 assert (select status='preparing' and ready_at is null from orders where id=due);
 perform pg_temp.login(v.cook,'merchant_staff');perform advance_order_status(due,'ready',null);perform private.sync_order_ops_exceptions();
 assert (select resolved_at is not null from private.order_ops_exceptions where order_id=due);
 -- The real financial trigger reads eta_at. A scheduled delivery at the grace
 -- boundary earns no credit; a minute beyond it earns one credit on this order.
 update public.orders o set status='delivered',delivered_at=o.scheduled_for+interval '15 minutes' from plan_252 p where p.id=o.id and p.kind='complete';
 update public.orders o set status='delivered',delivered_at=o.scheduled_for+interval '16 minutes' from plan_252 p where p.id=o.id and p.kind='late';
 update public.orders o set status='delivered' from plan_252 p where p.id=o.id and p.kind='late';
 assert not exists(select from plan_credits c join plan_252 p on p.id=c.order_id where kind='complete');
 assert (select count(*)=1 from plan_credits c join plan_252 p on p.id=c.order_id where kind='late' and c.amount=10 and c.reason='sla_late');
end $test$;
