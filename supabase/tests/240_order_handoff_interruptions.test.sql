-- Stack the real dispatch, incident and item-decision authorities. This also
-- exercises both holds on the same orders table and the existing cron fixture.
\set ON_ERROR_STOP on
\ir 235_order_item_recovery.test.sql
\ir ../migrations/240_order_handoff_interruptions.sql
create table hf as select gen_random_uuid() as ticket, gen_random_uuid() as delivery, gen_random_uuid() as ops, gen_random_uuid() as old_key, gen_random_uuid() as outsider;
insert into users(id,role,display_name) select ops,'dispatcher','Dispatch' from hf union all select outsider,'customer','Unrelated buyer' from hf;
insert into orders(id,restaurant_id,user_id,status,assigned_driver_id,payment_method,payment_status,total_egp,short_code)
 select oid,venue,buyer,step::order_status_type,vehicle,'cash_on_delivery','pending',210,'H1'
 from f,hf cross join lateral(values(hf.ticket,'ready'),(hf.delivery,'out_for_delivery')) orders(oid,step);
insert into order_assignments(order_id,driver_id,status) select oid,vehicle,'accepted' from f,hf cross join lateral(values(hf.ticket),(hf.delivery)) ids(oid);

do $test$
declare h hf%rowtype; v f%rowtype; j jsonb; issue_id uuid; dup_key uuid:=gen_random_uuid(); receipt jsonb; case_episode int; old_due timestamptz;
begin
 select * into h from hf; select * into v from f;
 assert not has_function_privilege('anon','public.report_order_handoff_issue(uuid,text,uuid)','execute');
 assert not has_table_privilege('authenticated','private.order_handoff_issues','select');
 perform pg_temp.login(h.outsider,'customer');
 begin perform report_order_handoff_issue(h.ticket,'restaurant_closed',h.old_key); raise exception 'stranger reported a pickup';
 exception when insufficient_privilege then null; end;
 perform pg_temp.login(v.courier,'driver');
 begin perform report_order_handoff_issue(h.ticket,'customer_unreachable',h.old_key); raise exception 'wrong delivery step';
 exception when check_violation then assert sqlerrm='HANDOFF_CHANGED'; end;
 j:=report_order_handoff_issue(h.ticket,'restaurant_closed',h.old_key); issue_id:=(j->>'id')::uuid;
 assert j->>'status'='awaiting_response' and j->'actions' ? 'contact_restored';
 assert report_order_handoff_issue(h.ticket,'restaurant_closed',dup_key)->>'id'=issue_id::text;
 assert (select count(*)=1 from fixture_pushes where oid=h.ticket and event='merchant_handoff_request' and recipients=array[v.cook]);
 assert (select handoff_issue_id=issue_id from orders where id=h.ticket);
 perform pg_temp.login(h.outsider,'customer');
 assert get_order_handoff_issue(h.ticket) is null, 'an unrelated customer can see the interruption';
 begin perform respond_order_handoff_issue(issue_id,'available'); raise exception 'stranger answered'; exception when insufficient_privilege then null; end;
 perform pg_temp.login(v.buyer,'customer');
 assert get_order_handoff_issue(h.ticket)->'actions'='[]'::jsonb;
 perform pg_temp.login(v.cook,'merchant_staff');
 j:=respond_order_handoff_issue(issue_id,'available');
 assert j->>'status'='contact_available' and j->>'response'='available';
 assert respond_order_handoff_issue(issue_id,'available')->>'id'=issue_id::text;
 assert (select count(*)=1 from fixture_pushes where oid=h.ticket and event='driver_handoff_update' and recipients=array[v.courier]);
 begin update orders set status='picked_up' where id=h.ticket; raise exception 'reported availability allowed pickup';
 exception when check_violation then assert sqlerrm='HANDOFF_CONTACT_REQUIRED'; end;
 -- The rider has not confirmed physical contact even after the restaurant responds.
 update private.order_handoff_issues set deadline_at=now()-interval '1 minute' where id=issue_id;
 perform private.sync_order_ops_exceptions(); perform private.sync_order_ops_exceptions();
 select episode,response_due_at into strict case_episode,old_due from private.order_ops_exceptions
    where order_id=h.ticket and owner_id=h.ops and reasons @> array['restaurant_closed'] and resolved_at is null;
 assert (select count(*)=1 from private.order_ops_events where order_id=h.ticket and event='opened');
 perform pg_temp.login(h.ops,'dispatcher');
 begin perform manage_order_ops_exception(h.ticket,case_episode,'resolve'); raise exception 'operator bypassed driver contact';
 exception when check_violation then assert sqlerrm='RECOVERY_NOT_CONFIRMED'; end;
 assert exists(select from order_ops_exception_history(h.ticket) where source='handoff' and event='handoff_available');
 perform pg_temp.login(v.courier,'driver');
 j:=respond_order_handoff_issue(issue_id,'contact_restored'); assert j->>'status'='resolved';
 assert respond_order_handoff_issue(issue_id,'contact_restored')->>'status'='resolved';
 assert report_order_handoff_issue(h.ticket,'restaurant_closed',dup_key)->>'status'='resolved';
 assert (select resolved_at is not null and owner_id=h.ops and response_due_at=old_due from private.order_ops_exceptions where order_id=h.ticket);
 assert (select status='ready' and assigned_driver_id=v.vehicle and payment_status='pending' and handoff_issue_id is null from orders where id=h.ticket);
 update orders set status='picked_up' where id=h.ticket;
 perform pg_temp.login(v.cook,'merchant_staff');
 begin perform respond_order_handoff_issue(issue_id,'need_help'); raise exception 'late response after pickup';
 exception when check_violation then assert sqlerrm='HANDOFF_CHANGED'; end;

 perform pg_temp.login(v.courier,'driver');
 j:=report_order_handoff_issue(h.delivery,'customer_unreachable',gen_random_uuid()); issue_id:=(j->>'id')::uuid;
 assert (select count(*)=1 from fixture_pushes where oid=h.delivery and event='customer_handoff_request' and recipients=array[v.buyer] and route='/order/'||h.delivery);
 perform pg_temp.login(v.cook,'merchant_staff'); assert get_order_handoff_issue(h.delivery) is null;
 perform pg_temp.login(v.buyer,'customer');
 assert get_order_handoff_issue(h.delivery)->'actions' @> '["available","need_help"]';
 update private.order_handoff_issues set deadline_at=now()-interval '2 minutes' where id=issue_id;
 perform private.sync_order_ops_exceptions();
 j:=respond_order_handoff_issue(issue_id,'available');
 assert j->>'response'='available' and j->>'status'='escalated';
 assert not exists(select from public.get_my_order_recovery(h.delivery)), 'handoff alone appeared as a dispatch failure';
 begin update orders set status='delivered',payment_status='paid' where id=h.delivery; raise exception 'declared delivered without contact';
 exception when check_violation then assert sqlerrm='HANDOFF_CONTACT_REQUIRED'; end;
 begin update orders set payment_status='paid' where id=h.delivery; raise exception 'cash settled while contact unresolved';
 exception when check_violation then assert sqlerrm='HANDOFF_CONTACT_REQUIRED'; end;
 begin update orders set assigned_driver_id=null where id=h.delivery; raise exception 'unassigned a collected order';
 exception when check_violation then assert sqlerrm='HANDOFF_CONTACT_REQUIRED'; end;
 assert (select status='out_for_delivery' and payment_status='pending' and assigned_driver_id=v.vehicle and total_egp=210 from orders where id=h.delivery);
 perform pg_temp.login(v.courier,'driver');
 j:=respond_order_handoff_issue(issue_id,'contact_restored');
 assert j->>'status'='resolved' and (select status='out_for_delivery' and payment_status='pending' from orders where id=h.delivery);
end;
$test$;

-- Two devices for the same rider can independently report the same interruption.
create table handoff_race as select gen_random_uuid() as ticket;
insert into orders(id,restaurant_id,user_id,status,assigned_driver_id,payment_method,payment_status,total_egp,short_code)
 select handoff_race.ticket,venue,buyer,'ready',vehicle,'cash_on_delivery','pending',210,'RACE' from f,handoff_race;
insert into order_assignments(order_id,driver_id,status) select handoff_race.ticket,vehicle,'accepted' from f,handoff_race;
create function report_handoff_race() returns uuid language plpgsql as $$
begin
 perform set_config('test.uid',(select courier::text from f),true),set_config('test.role','driver',true);
 return (public.report_order_handoff_issue((select ticket from handoff_race),'restaurant_closed',gen_random_uuid())->>'id')::uuid;
end $$;
do $race$
declare dsn text := format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
 split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 first_pid int; second_pid int; deadline timestamptz; first_issue uuid; second_issue uuid;
begin
 perform dblink_connect('rider_phone',dsn),dblink_connect('rider_tablet',dsn);
 select pid into first_pid from dblink('rider_phone','select pg_backend_pid()') as x(pid int);
 select pid into second_pid from dblink('rider_tablet','select pg_backend_pid()') as x(pid int);
 perform dblink_exec('rider_phone','begin');
 select id into first_issue from dblink('rider_phone','select report_handoff_race()') as x(id uuid);
 assert dblink_send_query('rider_tablet','select report_handoff_race()')=1;
 deadline:=clock_timestamp()+interval '15 seconds';
 loop
   exit when first_pid=any(pg_blocking_pids(second_pid));
   if clock_timestamp()>deadline then raise exception 'Second handoff report did not wait for the first'; end if;
   perform pg_sleep(0.01);
 end loop;
 perform dblink_exec('rider_phone','commit');
 select id into second_issue from dblink_get_result('rider_tablet') as x(id uuid);
 assert first_issue=second_issue and first_issue is not null, 'concurrent devices created different interruptions';
 assert (select count(*)=1 from private.order_handoff_issues where order_id=(select ticket from handoff_race));
 assert (select count(*)=1 from fixture_pushes where oid=(select ticket from handoff_race) and event='merchant_handoff_request');
 assert (select count(*)=2 from private.order_handoff_report_keys where issue_id=first_issue);
 perform dblink_disconnect('rider_phone'),dblink_disconnect('rider_tablet');
end $race$;
