\set ON_ERROR_STOP on
\ir 250_scheduled_dispatch_window.test.sql
\ir ../migrations/251_dispatch_offer_receipts.sql
create table offer_251 as select gen_random_uuid() staff,gen_random_uuid() colleague,gen_random_uuid() buyer,
 gen_random_uuid() first_order,gen_random_uuid() future_order,gen_random_uuid() race_order,gen_random_uuid() rollback_order,
 gen_random_uuid() first_key,gen_random_uuid() race_key,gen_random_uuid() rollback_key;
insert into users(id,role) select staff,'dispatcher' from offer_251 union all select colleague,'admin' from offer_251
 union all select buyer,'customer' from offer_251;
insert into orders(id,status,scheduled_for) select id,'accepted',scheduled from offer_251 f cross join lateral(values
 (f.first_order,null::timestamptz),(f.future_order,now()+interval '1 day'),(f.race_order,null),(f.rollback_order,null)) v(id,scheduled);
do $roles$
declare f offer_251; d dispatch_250; saved record; recovered record; next_key uuid:=gen_random_uuid(); fresh_key uuid:=gen_random_uuid(); next_id uuid;
begin
 select * into f from offer_251; select * into d from dispatch_250;
 assert not has_table_privilege('authenticated','private.dispatch_offer_receipts','select');
 assert not has_function_privilege('anon','public.get_dispatch_offer_receipt(uuid)','execute');
 assert not has_function_privilege('anon','public.dispatch_offer_driver_once(uuid,uuid,uuid,uuid)','execute');
 perform pg_temp.login(f.buyer,'customer');
 set local role authenticated;
 begin perform dispatch_offer_driver_once(f.first_key,f.first_order,d.first_driver,null);raise exception 'Customer offered driver';exception when insufficient_privilege then null;end;
 assert not exists(select from get_dispatch_offer_receipt(f.first_key));
 reset role;
 perform pg_temp.login(f.staff,'dispatcher');
 set local role authenticated;
 assert not exists(select from get_dispatch_offer_receipt(f.first_key));
 begin perform dispatch_offer_driver_once(f.first_key,f.future_order,d.first_driver,null);raise exception 'Created early offer';exception when check_violation then assert sqlerrm='SCHEDULED_DISPATCH_NOT_DUE';end;
 assert not exists(select from get_dispatch_offer_receipt(f.first_key));
 select * into strict saved from dispatch_offer_driver_once(f.first_key,f.first_order,d.first_driver,null);
 select * into strict recovered from get_dispatch_offer_receipt(f.first_key);
 assert saved=recovered and saved.request_id=f.first_key and saved.order_id=f.first_order and saved.driver_id=d.first_driver and saved.status='offered';
 -- A separate operator intent may acknowledge a live assignment without
 -- emitting another offer. Both retain the one original assignment ID.
 assert (select assignment_id=saved.assignment_id from dispatch_offer_driver_once(next_key,f.first_order,d.first_driver,null));
 begin perform dispatch_offer_driver_once(f.first_key,f.first_order,d.second_driver,null);raise exception 'Changed driver with same key';exception when check_violation then assert sqlerrm='DISPATCH_REQUEST_CHANGED';end;
 begin perform dispatch_offer_driver_once(f.first_key,f.future_order,d.first_driver,null);raise exception 'Changed order with same key';exception when check_violation then assert sqlerrm='DISPATCH_REQUEST_CHANGED';end;
 begin perform dispatch_offer_driver_once(f.first_key,f.first_order,d.first_driver,saved.assignment_id);raise exception 'Changed predecessor with same key';exception when check_violation then assert sqlerrm='DISPATCH_REQUEST_CHANGED';end;
 reset role;
 perform pg_temp.login(f.colleague,'admin');
 assert not exists(select from get_dispatch_offer_receipt(f.first_key));
 perform pg_temp.login(d.first_driver,'driver');
 perform driver_respond(saved.assignment_id,false);
 perform pg_temp.login(f.staff,'dispatcher');
 select * into strict recovered from dispatch_offer_driver_once(f.first_key,f.first_order,d.first_driver,null);
 assert recovered.assignment_id=saved.assignment_id and recovered.status='rejected';
 assert (select count(*)=1 from order_assignments where order_id=f.first_order);
 -- A genuinely new action after decline may issue another offer. The old
 -- request will still read back the declined one, including after TTL cleanup.
 select assignment_id into strict next_id from dispatch_offer_driver_once(fresh_key,f.first_order,d.first_driver,null);
 assert next_id<>saved.assignment_id;
 update order_assignments set offer_expires_at=now()-interval '1 minute' where id=next_id;
 perform dispatch_sweep();
 assert (select status='expired' and assignment_id=next_id from dispatch_offer_driver_once(fresh_key,f.first_order,d.first_driver,null));
 assert (select status='rejected' and assignment_id=saved.assignment_id from get_dispatch_offer_receipt(f.first_key));
 assert (select count(*)=2 from order_assignments where order_id=f.first_order);
 -- Historical removal is also a final readback. Never create a replacement
 -- solely because a cleanup job deleted the old assignment row.
 delete from order_assignments where id=next_id;
 assert (select status='removed' and assignment_id=next_id from dispatch_offer_driver_once(fresh_key,f.first_order,d.first_driver,null));
 update users set is_blocked=true where id=f.staff;
 assert not exists(select from get_dispatch_offer_receipt(f.first_key));
 begin perform dispatch_offer_driver_once(f.first_key,f.first_order,d.first_driver,null);raise exception 'Blocked operator saw stale receipt';exception when insufficient_privilege then null;end;
 update users set is_blocked=false where id=f.staff;
end $roles$;

create function call_251(p_rollback boolean) returns uuid language plpgsql as $$
declare f offer_251; d dispatch_250; original uuid;
begin
 select * into f from offer_251;select * into d from dispatch_250;
 perform set_config('test.uid',f.staff::text,true),set_config('test.role','dispatcher',true);
 select assignment_id into strict original from dispatch_offer_driver_once(case when p_rollback then f.rollback_key else f.race_key end,
   case when p_rollback then f.rollback_order else f.race_order end,d.first_driver,null);
 return original;
end $$;
do $races$
declare dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 first_pid int; second_pid int; cutoff timestamptz; first_id uuid; second_id uuid; finish text; query text; winner uuid;
begin
 perform dblink_connect('ops_laptop',dsn),dblink_connect('ops_tablet',dsn);
 select id into first_pid from dblink('ops_laptop','select pg_backend_pid()') x(id int);
 select id into second_pid from dblink('ops_tablet','select pg_backend_pid()') x(id int);
 foreach finish in array array['commit','rollback'] loop
   query:=format('select call_251(%L)',finish='rollback');
   perform dblink_exec('ops_laptop','begin');
   select id into first_id from dblink('ops_laptop',query) x(id uuid);
   assert dblink_send_query('ops_tablet',query)=1;
   cutoff:=clock_timestamp()+interval '10 seconds';
   loop exit when first_pid=any(pg_blocking_pids(second_pid));if clock_timestamp()>cutoff then raise exception 'Concurrent intent did not serialize';end if;perform pg_sleep(0.01);end loop;
   perform dblink_exec('ops_laptop',finish);
   select id into second_id from dblink_get_result('ops_tablet') x(id uuid);
   perform * from dblink_get_result('ops_tablet') x(id uuid);
   assert second_id is not null;
   if finish='commit' then assert first_id=second_id;else assert first_id<>second_id;end if;
   select case when finish='commit' then race_order else rollback_order end into winner from offer_251;
   assert (select count(*)=1 from order_assignments where order_id=winner);
   assert (select count(*)=1 from private.dispatch_offer_receipts where order_id=winner and assignment_id=second_id);
 end loop;
 perform dblink_disconnect('ops_laptop'),dblink_disconnect('ops_tablet');
end $races$;
