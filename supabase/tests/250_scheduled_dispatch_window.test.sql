\set ON_ERROR_STOP on
\ir 249_kitchen_progress_fixture.sql
-- Earlier 235 tests inject an empty symptom source. Install the production
-- return signature before the scheduling migration supplies its actual query.
drop function private.dispatch_stuck_rows();
create function private.dispatch_stuck_rows() returns table(shape text,order_id uuid,status text,age_minutes numeric,detail text)
language sql as $$select null::text,null::uuid,null::text,null::numeric,null::text where false$$;
\ir ../migrations/133_watchdog_placed_orders.sql
alter table public.orders add sla_minutes integer not null default 30;
\ir ../migrations/250_scheduled_dispatch_window.sql
create table dispatch_250 as select gen_random_uuid() dispatcher,gen_random_uuid() first_driver,gen_random_uuid() second_driver,
  gen_random_uuid() future_order,gen_random_uuid() due_order,gen_random_uuid() asap_order,gen_random_uuid() legacy_order,
  gen_random_uuid() expired_order,gen_random_uuid() accepted_order,gen_random_uuid() locked_order;
insert into public.drivers(id,profile_id,status,is_active,is_verified)
 select id,id,'online',true,true from dispatch_250 f cross join lateral(values(f.first_driver),(f.second_driver)) v(id);
insert into public.zones values('dispatch_250','auto');
insert into public.orders(id,status,scheduled_for,sla_minutes,zone,placed_at)
 select id,'accepted',promise,lead,'dispatch_250',clock_timestamp() from dispatch_250 f cross join lateral(values
 (f.future_order,now()+interval '2 hours',30),(f.due_order,now()+interval '25 minutes',30),
 (f.asap_order,null::timestamptz,0),(f.legacy_order,now()+interval '2 days',30),(f.expired_order,now()+interval '3 days',30),
 (f.accepted_order,now()+interval '4 days',30),(f.locked_order,now()+interval '5 days',30)) v(id,promise,lead);
-- These older future orders would fill the first 50 candidates if the boundary
-- were applied only inside auto_assign_order() or after the sweep limit.
insert into public.orders(id,status,scheduled_for,zone,placed_at)
 select gen_random_uuid(),'accepted',now()+interval '24 hours','dispatch_250',now()-interval '2 days' from generate_series(1,60);
do $test$
declare f dispatch_250; legacy_id uuid; expired_id uuid; accepted_id uuid; original_snapshot jsonb;
begin
 select * into f from dispatch_250;
 assert public.dispatch_offer_at(null,15) is null;
 assert public.dispatch_offer_at(now(),-10)=now();
 assert public.dispatch_offer_at(now(),null)=now()-interval '30 minutes';
 assert public.dispatch_offer_at('2026-04-24 01:10+03',20)='2026-04-23 21:50Z'::timestamptz;
 assert has_function_privilege('authenticated','public.dispatch_offer_at(timestamptz,integer)','execute');
 perform pg_temp.login(f.dispatcher,'customer');
 begin perform dispatch_offer_driver(f.future_order,f.first_driver,null);raise exception 'Unauthorized early offer';exception when check_violation then assert sqlerrm='NOT_AUTHORIZED';end;
 perform pg_temp.login(f.dispatcher,'dispatcher');
 begin perform dispatch_offer_driver(f.future_order,f.first_driver,null);raise exception 'Manual early offer';exception when check_violation then assert sqlerrm='SCHEDULED_DISPATCH_NOT_DUE';end;
 assert auto_assign_order(f.future_order) is null;
 assert (select dispatch_eligible_at is null and assigned_driver_id is null and rider is null from orders where id=f.future_order);
 assert not exists(select from order_assignments where order_id=f.future_order);
 assert dispatch_sweep()=2,'future orders blocked dispatch for ASAP and due orders';
 assert not exists(select from order_assignments a join orders o on o.id=a.order_id where o.zone='dispatch_250' and o.id not in(f.asap_order,f.due_order));
 assert exists(select from order_assignments where order_id=f.due_order and status='offered');
 assert exists(select from order_assignments where order_id=f.asap_order and status='offered');

 -- Pending reservations created by older releases remain declineable. Old
 -- confirmed work can be reopened and retried without changing any rider.
 insert into order_assignments(order_id,driver_id,status,offer_expires_at) values(f.legacy_order,f.first_driver,'offered',now()+interval '1 hour') returning id into legacy_id;
 insert into order_assignments(order_id,driver_id,status,offer_expires_at) values(f.expired_order,f.first_driver,'offered',now()-interval '5 minutes') returning id into expired_id;
 insert into order_assignments(order_id,driver_id,status,offer_expires_at) values(f.accepted_order,f.second_driver,'accepted',null) returning id into accepted_id;
 update orders set assigned_driver_id=f.first_driver where id in(f.legacy_order,f.expired_order);
 update orders set assigned_driver_id=f.second_driver,rider=rider_snapshot(f.second_driver) where id=f.accepted_order returning rider into original_snapshot;
 perform dispatch_offer_driver(f.legacy_order,f.first_driver,null);
 begin perform dispatch_offer_driver(f.legacy_order,f.second_driver,legacy_id);raise exception 'Displaced early reservation';exception when check_violation then assert sqlerrm='SCHEDULED_DISPATCH_NOT_DUE';end;
 perform pg_temp.login(f.first_driver,'driver');
 begin perform driver_respond(legacy_id,true);raise exception 'Early legacy acceptance';exception when check_violation then assert sqlerrm='SCHEDULED_DISPATCH_NOT_DUE';end;
 assert (select status='offered' and responded_at is null from order_assignments where id=legacy_id);
 assert (select assigned_driver_id=f.first_driver and rider is null from orders where id=f.legacy_order);
 begin perform driver_respond(expired_id,true);raise exception 'Accepted expired offer';exception when check_violation then assert sqlerrm='OFFER_EXPIRED';end;
 perform driver_respond(legacy_id,false);perform driver_respond(legacy_id,false);
 assert (select status='rejected' from order_assignments where id=legacy_id);
 perform pg_temp.login(f.second_driver,'driver');
 perform driver_respond(accepted_id,true);
 assert dispatch_sweep()=0;
 assert (select status='expired' from order_assignments where id=expired_id);
 assert (select assigned_driver_id is null and rider is null from orders where id=f.expired_order);
 assert (select rider=original_snapshot and assigned_driver_id=f.second_driver and status='accepted' from orders where id=f.accepted_order);
 assert (select count(*)=1 from order_assignments where order_id=f.accepted_order);
 assert not exists(select from push_log where id='driver_assigned:'||f.legacy_order||':'||f.first_driver);

 -- A legitimate dispatcher can offer at the exact lead-time boundary.
 update orders set scheduled_for=statement_timestamp()+interval '30 minutes' where id=f.future_order;
 perform pg_temp.login(f.dispatcher,'dispatcher');
 perform dispatch_offer_driver(f.future_order,f.first_driver,null);
 perform dispatch_offer_driver(f.future_order,f.first_driver,null);
 select id into strict legacy_id from order_assignments where order_id=f.future_order and status='offered';
 perform pg_temp.login(f.first_driver,'driver');
 perform driver_respond(legacy_id,true);perform driver_respond(legacy_id,true);
 assert (select count(*)=1 from push_log where id='driver_assigned:'||f.future_order||':'||f.first_driver);
end $test$;

-- A concurrent schedule edit holds the order row. A waiting allocator must
-- re-read the committed promise. A rolled-back edit must not affect eligibility.
create function dispatch_250_race() returns uuid language sql as $$
 select public.auto_assign_order((select locked_order from dispatch_250))
$$;
do $race$
declare dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 editor_pid int; allocator_pid int; cutoff timestamptz; winner uuid; finish text; ticket uuid:=(select locked_order from dispatch_250);
begin
 perform dblink_connect('schedule_editor',dsn),dblink_connect('allocator',dsn);
 select pid into editor_pid from dblink('schedule_editor','select pg_backend_pid()') x(pid int);
 select pid into allocator_pid from dblink('allocator','select pg_backend_pid()') x(pid int);
 foreach finish in array array['rollback','commit'] loop
   perform dblink_exec('schedule_editor','begin');
   perform dblink_exec('schedule_editor',format('update orders set scheduled_for=null where id=%L',ticket));
   assert dblink_send_query('allocator','select dispatch_250_race()')=1;
   cutoff:=clock_timestamp()+interval '10 seconds';
   loop
     exit when editor_pid=any(pg_blocking_pids(allocator_pid));
     if clock_timestamp()>cutoff then raise exception 'Allocator bypassed order-row serialization';end if;
     perform pg_sleep(0.01);
   end loop;
   perform dblink_exec('schedule_editor',finish);
   select id into winner from dblink_get_result('allocator') x(id uuid);
   perform * from dblink_get_result('allocator') x(id uuid);
   if finish='rollback' then assert winner is null;
   else assert winner is not null;end if;
 end loop;
 assert (select count(*)=1 from order_assignments where order_id=ticket and status='offered');
 perform dblink_disconnect('schedule_editor'),dblink_disconnect('allocator');
end $race$;

-- The recovery clock starts at the offer boundary, even if checkout occurred
-- days earlier. Affected buyers can see the normal recovery before the promise.
do $recovery$
declare f dispatch_250; buyer uuid:=(select f0.buyer from public.f f0);
 early uuid:=gen_random_uuid(); waiting uuid:=gen_random_uuid(); overdue uuid:=gen_random_uuid(); stale uuid:=gen_random_uuid();
 first_episode int; first_deadline timestamptz;
begin
 select * into f from dispatch_250;
 insert into orders(id,user_id,status,placed_at,scheduled_for,sla_minutes,fulfillment_type)
 select id,buyer,'accepted',now()-interval '2 days',now()+lead,30,'platform'
  from(values (early,interval '31 minutes'),(waiting,interval '21 minutes'),(overdue,interval '18 minutes'),(stale,interval '14 minutes')) v(id,lead);
 -- The raw operator report and the reconciler see the same periods.
 assert not exists(select from private.dispatch_stuck_rows() where order_id in (early,waiting));
 assert exists(select from private.dispatch_stuck_rows() where order_id=overdue and shape='undispatched' and age_minutes=12.0);
 insert into public.order_assignments(order_id,driver_id,status,assigned_at,offer_expires_at)
 values(stale,f.first_driver,'offered',now()-interval '1 day',now()+interval '1 hour');
 update orders set assigned_driver_id=f.first_driver where id=stale;
 assert exists(select from private.dispatch_stuck_rows() where order_id=stale and shape='stale_offer' and age_minutes=16.0);
 perform private.sync_order_ops_exceptions();perform private.sync_order_ops_exceptions();
 assert not exists(select from private.order_ops_exceptions where order_id in(early,waiting));
 select episode,response_due_at into strict first_episode,first_deadline from private.order_ops_exceptions
 where order_id=overdue and reasons=array['undispatched'] and resolved_at is null;
 assert (select count(*)=1 from private.order_ops_events where order_id=overdue and event='opened');
 assert exists(select from private.order_ops_exceptions where order_id=stale and reasons=array['stale_offer'] and resolved_at is null);
 perform pg_temp.login(buyer,'customer');
 assert (select stage='driver_assignment' from get_my_order_recovery(overdue));
 -- A newly offered replacement is still waiting for confirmation. Preserve
 -- ownership/deadline until an actual response, including before the promise.
 insert into public.order_assignments(order_id,driver_id,status,offer_expires_at) values(overdue,f.first_driver,'offered',now()+interval '1 hour');
 update public.orders set assigned_driver_id=f.first_driver where id=overdue;
 perform private.sync_order_ops_exceptions();
 assert exists(select from private.order_ops_exceptions where order_id=overdue and episode=first_episode and response_due_at=first_deadline and resolved_at is null);
 -- A verified promise edit moves dispatch back outside the window. Close the
 -- obsolete dispatch cause and do not show a kitchen/driver claim to the buyer.
 update orders set scheduled_for=now()+interval '2 days' where id=overdue;
 assert not exists(select from get_my_order_recovery(overdue));
 perform private.sync_order_ops_exceptions();
 assert exists(select from private.order_ops_exceptions where order_id=overdue and resolved_at is not null);
end $recovery$;
