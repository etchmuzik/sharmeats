\set ON_ERROR_STOP on
-- Use the complete incident authority including pickup holds and item recovery.
\ir 240_order_handoff_interruptions.test.sql
begin;
alter table orders add column dropoff_preference text;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
create or replace function public.auth_role() returns public.app_role language sql stable set search_path='' as $$select nullif(current_setting('test.role',true),'')::public.app_role$$;
create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
\ir ../migrations/194_proof_of_delivery.sql
\ir ../migrations/243_driver_proof_receipts.sql
\ir ../migrations/244_missing_delivery_photo_reviews.sql
alter table restaurants add column prep_time_high integer default 15;
alter table orders add column updated_at timestamptz default now();
\ir ../migrations/039_auto_advance_kitchen.sql
\ir ../migrations/249_kitchen_progress_recovery.sql
create temporary table kp(kind text primary key,id uuid default gen_random_uuid());
insert into kp(kind) values('start'),('ready'),('not_yet_due'),('future'),('paid'),('unpaid'),('terminal'),('held'),('concurrent_dispatch'),('restaurant_closed');
insert into public.orders(id,user_id,restaurant_id,short_code,restaurant_name,status,accepted_at,placed_at,scheduled_for,item_recovery_id,
 fulfillment_type,payment_method,payment_status,total_egp)
 select k.id,v.buyer,v.venue,k.kind,'QA Kitchen',
 case when kind='terminal' then 'delivered' when kind in ('ready','not_yet_due') then 'preparing' else 'accepted' end::order_status_type,
 now()-interval '1 hour',now()-interval '1 hour',
 case when kind='future' then now()+interval '1 day' end,
 case when kind='held' then gen_random_uuid() end,'self_delivery',
 case when kind in ('paid','unpaid') then 'card' else 'cash_on_delivery' end,
 case when kind='paid' then 'paid' else 'pending' end,95 from kp k cross join f v;
insert into order_status_events(order_id,status,actor_role,actor_id,created_at)
 select k.id,case when k.kind in ('ready','not_yet_due') then 'preparing' else 'accepted' end::order_status_type,'merchant_staff',v.cook,
 now()-case when k.kind='not_yet_due' then interval '3 minutes' else interval '1 hour' end from kp k cross join f v;
-- The overdue stock and closed-restaurant cases already have their own owners
-- and deadlines, and cannot be resolved by a different ticket's kitchen action.
insert into private.order_item_recoveries(id,order_id,line_index,original_line,order_total_egp,mode,expires_at,created_by)
 select o.item_recovery_id,o.id,0,'{}',95,'cancel_reorder',now()-interval '5 minutes',v.cook
 from orders o join kp k on k.id=o.id cross join f v where k.kind='held';
update orders o set assigned_driver_id=v.vehicle,fulfillment_type='platform' from f v,kp k where o.id=k.id and k.kind='restaurant_closed';
insert into order_assignments(order_id,driver_id,status) select k.id,v.vehicle,'accepted' from kp k cross join f v where k.kind='restaurant_closed';
select pg_temp.login(courier,'driver') from f;
select report_order_handoff_issue(id,'restaurant_closed',gen_random_uuid()) from kp where kind='restaurant_closed';
update private.order_handoff_issues set deadline_at=now()-interval '1 minute' where order_id=(select id from kp where kind='restaurant_closed');
update public.platform_settings set value='true' where key='auto_advance_enabled';
update public.platform_settings set value='60' where key='auto_advance_after_seconds';
-- Confirm only an actual ready status update can reach the normal notification hook.
create temporary table observed_kitchen_transitions(id uuid,step text);
create function pg_temp.record_kitchen_transition() returns trigger language plpgsql as $$
begin insert into observed_kitchen_transitions values(new.id,new.status::text);return null;end $$;
create trigger observe_kitchen_transition after update of status on public.orders for each row
 when(old.status is distinct from new.status) execute function pg_temp.record_kitchen_transition();
do $test$
declare v f; h hf; start_id uuid; ready_id uuid; other_id uuid; episode_id int; first_deadline timestamptz;
begin
 select * into v from f;select * into h from hf;
 select id into start_id from kp where kind='start';select id into ready_id from kp where kind='ready';
 select id into other_id from kp where kind='concurrent_dispatch';
 assert not has_function_privilege('authenticated','public.auto_advance_sweep()','execute');
 assert not has_function_privilege('anon','private.kitchen_progress_candidates()','execute');
 perform pg_temp.login(null,null);
 assert public.auto_advance_sweep()=0;
 assert public.auto_advance_sweep()=0;
 assert not exists(select from observed_kitchen_transitions);
 assert not exists(select from orders o join kp k on k.id=o.id where o.ready_at is not null);
 assert not exists(select from order_status_events s join kp k on k.id=s.order_id where s.actor_role is null);
 assert not exists(select from private.order_ops_exceptions e join kp k on k.id=e.order_id
   where k.kind in ('future','unpaid','not_yet_due','terminal','held','restaurant_closed') and e.reasons && array['kitchen_start_overdue','kitchen_ready_overdue']);
 select e.episode,e.response_due_at into strict episode_id,first_deadline from private.order_ops_exceptions e
   where e.order_id=start_id and e.reasons=array['kitchen_start_overdue'] and e.owner_id is not null;
 assert exists(select from private.order_ops_exceptions where order_id=ready_id and reasons=array['kitchen_ready_overdue']);
 assert exists(select from private.order_ops_exceptions e join kp k on k.id=e.order_id where k.kind='paid' and 'kitchen_start_overdue'=any(e.reasons));
 assert (select count(*)=1 from private.order_ops_events where order_id=start_id and event='opened');
 assert (select count(*)=1 from fixture_pushes where oid=start_id and event='merchant_ticket_update' and recipients @> array[v.cook]);
 assert not exists(select from fixture_pushes p join kp k on k.id=p.oid where p.event not in ('merchant_ticket_update','merchant_handoff_request'));
 perform pg_temp.login(v.buyer,'customer');
 assert (select stage='kitchen_progress' from get_my_order_recovery(start_id));
 perform pg_temp.login(h.outsider,'customer');
 assert not exists(select from get_my_order_recovery(start_id));
 perform pg_temp.login(h.ops,'dispatcher');
 begin perform manage_order_ops_exception(start_id,episode_id,'resolve');raise exception 'cleared while kitchen still silent';
 exception when check_violation then assert sqlerrm in ('RECOVERY_NOT_CONFIRMED','NOT_OWNER');end;
 -- Existing accepted assignment recovery is independent of kitchen progress.
 update private.order_ops_exceptions set reasons=array['kitchen_start_overdue','stale_offer'] where order_id=other_id;
 perform private.sync_order_ops_exceptions();
 assert (select reasons @> array['kitchen_start_overdue','stale_offer'] from private.order_ops_exceptions where order_id=other_id);
 update public.platform_settings set value='false' where key='auto_advance_enabled';
 perform private.sync_order_ops_exceptions();
 assert (select resolved_at is null and response_due_at=first_deadline from private.order_ops_exceptions where order_id=start_id);
 perform pg_temp.login(v.cook,'merchant_staff');
 set local role authenticated;
 perform advance_order_status(start_id,'preparing',null);
 perform advance_order_status(ready_id,'ready',null);
 perform advance_order_status(other_id,'preparing',null);
 reset role;
 perform pg_temp.login(null,null);
 perform private.sync_order_ops_exceptions();
 assert (select resolved_at is not null from private.order_ops_exceptions where order_id=start_id);
 assert (select resolved_at is not null from private.order_ops_exceptions where order_id=ready_id);
 assert (select resolved_at is null and reasons=array['stale_offer'] from private.order_ops_exceptions where order_id=other_id);
 assert exists(select from private.order_ops_exceptions e join kp k on k.id=e.order_id where k.kind='held'
   and e.resolved_at is null and e.reasons=array['item_recovery_expired'] and not private.order_ops_recovered(k.id,array['kitchen_start_overdue','item_recovery_expired']));
 assert exists(select from private.order_ops_exceptions e join kp k on k.id=e.order_id where k.kind='restaurant_closed'
   and e.resolved_at is null and e.reasons=array['restaurant_closed'] and not private.order_ops_recovered(k.id,array['kitchen_start_overdue','restaurant_closed']));
 assert not private.order_ops_recovered(other_id,array['kitchen_start_overdue','stale_offer']);
 assert (select count(*)=1 from observed_kitchen_transitions where id=ready_id and step='ready');
 assert (select count(*)=1 from order_status_events where order_id=ready_id and status='ready' and actor_id=v.cook);
 assert (select status='ready' and ready_at is not null from orders where id=ready_id);
 -- A future reschedule withdraws the overdue kitchen symptom without advancing the ticket.
 update orders set scheduled_for=now()+interval '2 days' where id=(select id from kp where kind='paid');
 perform private.sync_order_ops_exceptions();
 assert (select resolved_at is not null from private.order_ops_exceptions e join kp k on k.id=e.order_id where k.kind='paid');
end $test$;
rollback;
