\set ON_ERROR_STOP on
\ir 250_scheduled_dispatch_window.test.sql
\ir ../migrations/259_item_hold_dispatch_recovery.sql
begin;
create temp table hold_259 as select f.*,gen_random_uuid() ride,gen_random_uuid() mixed,
  jsonb_build_object('itemId',original,'name','Lime','quantity',2,'basePriceEgp',100,'lineTotalEgp',200,
    'modifierChoices','[]'::jsonb,'notes',null) as line from f;
insert into orders(id,user_id,restaurant_id,status,items,total_egp,payment_method,payment_status,placed_at,fulfillment_type)
select id,buyer,venue,'accepted',jsonb_build_array(line),210,'cash_on_delivery','pending',now()-interval '2 hours','platform'
from hold_259 cross join lateral(values(ride),(mixed)) t(id);
insert into order_items(order_id,catalog_item_id,name_snapshot,quantity,unit_price_snapshot,modifiers_snapshot,line_total)
select id,original,'Lime',2,100,'[]',200 from hold_259 cross join lateral(values(ride),(mixed)) t(id);
insert into order_status_events(order_id,status,created_at) select mixed,'accepted',now()-interval '2 hours' from hold_259;
insert into order_assignments(order_id,driver_id,status,assigned_at) select ride,vehicle,'rejected',now()-interval '90 minutes'
from hold_259 cross join generate_series(1,3);
update menu_items set is_available=true,price_egp=100 where id=(select alt from hold_259);
do $hold$
declare v hold_259; p jsonb; proposal uuid; renewal uuid; mixed_request jsonb; first_episode integer;
  original_deadline timestamptz; recorded_events integer;
begin
 select * into strict v from hold_259;
 assert not has_function_privilege('authenticated','private.dispatch_recovery_since(public.orders)','execute');
 perform private.sync_order_ops_exceptions();
 assert (select reasons @> array['undispatched','offer_churn'] from private.order_ops_exceptions where order_id=v.ride and resolved_at is null);
 select episode into strict first_episode from private.order_ops_exceptions where order_id=v.ride;
 assert (select reasons @> array['undispatched','restaurant_confirmation'] from private.order_ops_exceptions where order_id=v.mixed);
 select response_due_at into original_deadline from private.order_ops_exceptions where order_id=v.mixed;
 update private.order_ops_exceptions set owner_id=v.stranger where order_id=v.mixed;
 perform pg_temp.login(v.cook,'merchant_staff');
 p:=propose_order_item_recovery(v.ride,0,v.line,v.alt);proposal:=(p->>'id')::uuid;
 mixed_request:=propose_order_item_recovery(v.mixed,0,v.line,v.alt);
 assert exists(select from private.order_ops_exceptions where order_id=v.ride and resolved_at is not null);
 assert (select reasons=array['restaurant_confirmation'] and resolved_at is null and owner_id=v.stranger
   and response_due_at=original_deadline from private.order_ops_exceptions where order_id=v.mixed);
 assert not exists(select from private.dispatch_stuck_rows() where order_id in(v.ride,v.mixed));
 perform pg_temp.login(v.buyer,'customer');
 assert not exists(select from get_my_order_recovery(v.ride));
 assert (select stage='restaurant_confirmation' from get_my_order_recovery(v.mixed));
 update private.order_item_recoveries set expires_at=now()-interval '20 minutes' where id=proposal;
 perform private.sync_order_ops_exceptions(); perform private.sync_order_ops_exceptions();
 assert (select reasons=array['item_recovery_expired'] and resolved_at is null from private.order_ops_exceptions where order_id=v.ride);
 assert not exists(select from private.dispatch_stuck_rows() where order_id=v.ride);
 assert (select status='accepted' and total_egp=210 and payment_status='pending' from orders where id=v.ride);
 perform pg_temp.login(v.cook,'merchant_staff');
 p:=propose_order_item_recovery(v.ride,0,v.line,v.alt,proposal); renewal:=(p->>'id')::uuid;
 perform pg_temp.login(v.buyer,'customer');
 perform decide_order_item_recovery(renewal,'approve'); perform decide_order_item_recovery(renewal,'approve');
 perform private.sync_order_ops_exceptions();
 assert not exists(select from private.dispatch_stuck_rows() where order_id=v.ride);
 assert not exists(select from get_my_order_recovery(v.ride));
 assert not exists(select from private.order_ops_exceptions where order_id=v.ride and resolved_at is null);
 assert (select count(*)=3 from order_assignments where order_id=v.ride);
 -- Move only the isolated approval timestamp across the real grace boundary.
 update private.order_item_recoveries set decided_at=now()-interval '11 minutes' where id=renewal;
 assert (select array_agg(shape)=array['undispatched'] from private.dispatch_stuck_rows() where order_id=v.ride);
 perform private.sync_order_ops_exceptions();
 assert (select reasons=array['undispatched'] and resolved_at is null and episode>first_episode
   from private.order_ops_exceptions where order_id=v.ride);
 assert (select stage='driver_assignment' from get_my_order_recovery(v.ride));
 select count(*) into recorded_events from private.order_ops_events where order_id=v.ride;
 perform private.sync_order_ops_exceptions();
 assert (select count(*)=recorded_events from private.order_ops_events where order_id=v.ride);
 assert not exists(select from order_assignments where order_id=v.ride and status in ('accepted','offered'));
 assert (select items->0->>'name'='Orange' and total_egp=210 and payment_status='pending' and status='accepted' from orders where id=v.ride);
end $hold$;
rollback;
