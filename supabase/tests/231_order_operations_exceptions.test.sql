-- Isolated fixture database; the final section opens two local PostgreSQL sessions.
\set ON_ERROR_STOP on
begin;
do $$ begin
 if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema auth;
create schema private;
create schema cron;
create function cron.schedule(text,text,text) returns bigint language sql as $$ select 1::bigint $$;
create table public.users(id uuid primary key,role text,display_name text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
create function public.auth_role() returns text language sql stable as $$ select role from public.users where id=auth.uid() $$;
create table public.orders(id uuid primary key,user_id uuid,status text,placed_at timestamptz,scheduled_for timestamptz,
   payment_method text default 'cash_on_delivery', payment_status text default 'pending', fulfillment_type text default 'platform',
   assigned_driver_id uuid,short_code text default 'QA01',restaurant_name text default 'Kitchen');
create table public.order_assignments(order_id uuid,driver_id uuid,status text);
create table public.order_status_events(order_id uuid,status text,actor_role text,created_at timestamptz default now());
create table public.platform_settings(key text primary key,value jsonb);
-- Feed the watchdog's defined result contract. Its own migration 202 tests the classifier.
create table private.watchdog_fixture(order_id uuid,shape text,age_minutes numeric);
create function private.dispatch_stuck_rows() returns table(order_id uuid,shape text,age_minutes numeric)
 language sql as $$ select * from private.watchdog_fixture $$;
insert into users values
 ('00000000-0000-0000-0000-000000000001','customer','Customer'),
 ('00000000-0000-0000-0000-000000000002','dispatcher','Dispatch A'),
 ('00000000-0000-0000-0000-000000000003','dispatcher','Dispatch B'),
 ('00000000-0000-0000-0000-000000000004','admin','Ops');
insert into orders(id,user_id,status,placed_at)
 values ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','placed',now()-interval '20 minutes');
insert into orders(id,status,placed_at,payment_method,payment_status)
 values(gen_random_uuid(),'placed',now()-interval '20 minutes','card','pending');
insert into orders(id,status,placed_at,scheduled_for) values(gen_random_uuid(),'placed',now()-interval '1 day',now()+interval '1 day');

\ir ../migrations/231_order_operations_exceptions.sql

do $$
declare
 o uuid:='10000000-0000-0000-0000-000000000001'; customer uuid:='00000000-0000-0000-0000-000000000001';
 da uuid:='00000000-0000-0000-0000-000000000002'; db uuid:='00000000-0000-0000-0000-000000000003';
 admin_id uuid:='00000000-0000-0000-0000-000000000004'; rider uuid:=gen_random_uuid(); deadline timestamptz;
begin
 if (select count(*) from private.order_ops_exceptions) <> 1 then raise exception 'backfill included unpaid or future order'; end if;
 if exists(select from private.order_ops_exceptions where reasons<>array['restaurant_confirmation'] or response_due_at>now()) then raise exception 'missing acknowledgment threshold or deadline'; end if;
 if has_function_privilege('authenticated','private.sync_order_ops_exceptions()','execute') or
 has_function_privilege('anon','public.order_ops_exception_queue()','execute') or
 has_table_privilege('authenticated','private.order_ops_exceptions','update') then raise exception 'unexpected grant'; end if;

 perform set_config('test.uid',customer::text,true);
 if (select stage from get_my_order_recovery(o)) is distinct from 'restaurant_confirmation' then raise exception 'missing customer recovery'; end if;
 begin perform * from order_ops_exception_queue(); raise exception 'customer accessed queue'; exception when insufficient_privilege then null; end;
 begin perform * from order_ops_exception_history(o); raise exception 'customer accessed timeline'; exception when insufficient_privilege then null; end;
 begin perform manage_order_ops_exception(o,1,'claim'); raise exception 'customer claimed ops issue'; exception when insufficient_privilege then null; end;
 perform set_config('test.uid',da::text,true);
 if exists(select from get_my_order_recovery(o)) then raise exception 'non-owner saw customer state'; end if;
 select response_due_at into strict deadline from order_ops_exception_queue() where ownership='team';
 perform manage_order_ops_exception(o,1,'claim');
 perform manage_order_ops_exception(o,1,'claim');
 perform set_config('test.uid',db::text,true);
 begin perform manage_order_ops_exception(o,1,'claim'); raise exception 'stole claim'; exception when check_violation then if sqlerrm<>'ALREADY_CLAIMED' then raise; end if; end;
 begin perform manage_order_ops_exception(o,1,'release'); raise exception 'released colleague claim'; exception when check_violation then if sqlerrm<>'NOT_OWNER' then raise; end if; end;
 perform set_config('test.uid',da::text,true);
 perform manage_order_ops_exception(o,1,'release');
 perform set_config('test.uid',db::text,true);
 perform manage_order_ops_exception(o,1,'claim');
 begin perform manage_order_ops_exception(o,1,'resolve'); raise exception 'resolved from a timer'; exception when check_violation then if sqlerrm<>'RECOVERY_NOT_CONFIRMED' then raise; end if; end;

 update orders set status='ready' where id=o;
 insert into order_status_events(order_id,status,actor_role) values(o,'ready','merchant_staff');
 insert into private.watchdog_fixture values(o,'undispatched',20),(o,'offer_churn',20);
 perform set_config('test.uid','',true);
 perform private.sync_order_ops_exceptions(); perform private.sync_order_ops_exceptions();
 delete from private.watchdog_fixture; -- next driver got an offer but has not accepted yet
 perform private.sync_order_ops_exceptions();
 if (select count(*) from private.order_ops_events where event='opened')<>1 or
    (select count(*) from private.order_ops_events where event='claimed')<>2 or
    (select count(*) from private.order_ops_events where event='conditions_changed')<>1 then raise exception 'duplicate or missing transitions'; end if;
 perform set_config('test.uid',db::text,true);
 if not exists(select from order_ops_exception_queue() where episode=1 and ownership='mine' and response_due_at=deadline and reasons=array['offer_churn','undispatched']) then raise exception 'phase change lost the owner, deadline or causes'; end if;

 update orders set assigned_driver_id=rider where id=o;
 insert into order_assignments values(o,rider,'accepted');
 perform set_config('test.uid',customer::text,true);
 if exists(select from get_my_order_recovery(o)) then raise exception 'customer still sees recovered issue before watchdog tick'; end if;
 perform set_config('test.uid','',true); perform private.sync_order_ops_exceptions(); perform private.sync_order_ops_exceptions();
 if (select count(*) from private.order_ops_events where event='recovered')<>1 then raise exception 'missed automatic recovery'; end if;
 perform set_config('test.uid',db::text,true);
 if exists(select from order_ops_exception_queue()) or not exists(select from order_ops_exception_history(o) where source='order' and event='ready') then raise exception 'queue or timeline wrong after recovery'; end if;

 -- A genuine later dispatch failure opens a new episode. A delayed command for the previous one is inert.
 delete from order_assignments; update orders set assigned_driver_id=null where id=o;
 insert into private.watchdog_fixture values(o,'undispatched',21);
 perform set_config('test.uid','',true); perform private.sync_order_ops_exceptions();
 perform set_config('test.uid',admin_id::text,true);
 begin perform manage_order_ops_exception(o,1,'resolve'); raise exception 'closed wrong episode'; exception when check_violation then if sqlerrm<>'EXCEPTION_CHANGED' then raise; end if; end;
 perform manage_order_ops_exception(o,2,'claim');
 update orders set status='cancelled' where id=o;
 perform manage_order_ops_exception(o,2,'resolve'); perform manage_order_ops_exception(o,2,'resolve');
 if (select count(*) from private.order_ops_events where event='resolved')<>1 then raise exception 'manual resolution failed'; end if;
 -- An auto-accepted ticket still lacks a restaurant acknowledge even after
 -- dispatch finds a driver. A real kitchen update clears the remaining issue.
 update orders set status='accepted',assigned_driver_id=rider where id=o;
 insert into order_assignments values(o,rider,'accepted');
 delete from order_status_events where order_id=o;
 insert into order_status_events(order_id,status,actor_role) values(o,'accepted',null);
 perform set_config('test.uid','',true); perform private.sync_order_ops_exceptions();
 perform set_config('test.uid',customer::text,true);
 if (select stage from get_my_order_recovery(o)) is distinct from 'restaurant_confirmation' then raise exception 'timer counted as kitchen acknowledgment'; end if;
 insert into order_status_events(order_id,status,actor_role) values(o,'preparing','merchant_staff');
 update orders set status='preparing' where id=o;
 perform set_config('test.uid','',true); perform private.sync_order_ops_exceptions();
 if exists(select from private.order_ops_exceptions where resolved_at is null) then raise exception 'verified kitchen response did not close the issue'; end if;
end $$;
commit;

create extension if not exists dblink;
insert into orders(id,status,placed_at) values ('20000000-0000-0000-0000-000000000001','placed',now()-interval '20 minutes');
select private.sync_order_ops_exceptions();
create function public.fixture_claim(p_actor uuid) returns text language plpgsql as $$
begin
  perform set_config('test.uid',p_actor::text,true);
  perform public.manage_order_ops_exception('20000000-0000-0000-0000-000000000001',1,'claim');
  return 'claimed';
exception when check_violation then return sqlerrm; end $$;

do $$
declare
  dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
    coalesce(inet_server_addr()::text,split_part(current_setting('unix_socket_directories'),',',1)),current_setting('port'));
  second_pid int;
  outcome text;
  timeout_at timestamptz;
begin
  perform dblink_connect('owner_a',dsn), dblink_connect('owner_b',dsn);
  select pid into second_pid from dblink('owner_b','select pg_backend_pid()') as connection(pid int);
  perform dblink_exec('owner_a','begin');
  select result into outcome from dblink('owner_a',$q$select fixture_claim('00000000-0000-0000-0000-000000000002')$q$) as r(result text);
  if outcome<>'claimed' then raise exception 'first operator could not claim'; end if;
  perform dblink_send_query('owner_b',$q$select fixture_claim('00000000-0000-0000-0000-000000000003')$q$);
  timeout_at:=clock_timestamp()+interval '5 seconds';
  while cardinality(pg_blocking_pids(second_pid))=0 loop
    if clock_timestamp()>timeout_at then raise exception 'overlapping claim did not wait for the owner'; end if;
    perform pg_sleep(0.02);
  end loop;
  perform dblink_exec('owner_a','commit');
  select result into outcome from dblink_get_result('owner_b') as r(result text);
  if outcome<>'ALREADY_CLAIMED' or (select count(*) from private.order_ops_events
    where order_id='20000000-0000-0000-0000-000000000001' and event='claimed')<>1 then
    raise exception 'competing claims produced an incorrect owner or audit history'; end if;
  perform dblink_disconnect('owner_a'), dblink_disconnect('owner_b');
end $$;
