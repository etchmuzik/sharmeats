\set ON_ERROR_STOP on
begin;
do $$ begin
 if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
create function public.auth_role() returns text language sql as $$ select 'customer'::text $$;
create table public.users(id uuid primary key);
create table public.orders(id uuid primary key, user_id uuid references users, short_code text);
create table public.support_messages(id uuid primary key default gen_random_uuid(), user_id uuid references users,
  from_support boolean not null default false, author_id uuid references users, body text check(length(btrim(body)) between 1 and 2000),
  created_at timestamptz default now(), read_at timestamptz);
create table public.platform_settings(key text primary key, value jsonb);
create table public.restaurants(id uuid primary key,name text,merchant_type text,featured boolean,commission_pct numeric);
create table public.restaurant_settlements(id uuid,restaurant_id uuid,status text);
create table public.alert_fixture(body text);
create function public.ops_alert(text) returns void language sql as $$ insert into alert_fixture values($1) $$;
\ir ../migrations/151_support_cases.sql
\ir ../migrations/184_marketplace_integrity_and_food_safety.sql
\ir ../migrations/232_order_support_reports.sql

insert into users values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
insert into orders values
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','ABC'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','DEF'),
 ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','GHI');
do $$
declare
 a uuid := '00000000-0000-4000-8000-000000000001';
 first_order uuid := '10000000-0000-4000-8000-000000000001';
 next_order uuid := '10000000-0000-4000-8000-000000000002';
 other_order uuid := '10000000-0000-4000-8000-000000000003';
 req uuid := gen_random_uuid(); first_msg support_messages; safety support_messages; reply support_messages; generic_id uuid;
begin
 if has_function_privilege('anon','post_order_support_report(uuid,text,text,uuid,uuid)','execute')
   or not has_function_privilege('authenticated','post_order_support_report(uuid,text,text,uuid,uuid)','execute')
   then raise exception 'RPC grants incorrect'; end if;
 begin
  perform post_order_support_report(first_order,'driver','Delivery',req);
  raise exception 'Authentication guard missing';
 exception when check_violation then if sqlerrm<>'AUTH_REQUIRED' then raise; end if; end;
 perform set_config('test.uid',a::text,true);
 generic_id := open_support_case('account');
 if generic_id <> open_support_case('other') then raise exception 'generic thread split'; end if;
 first_msg := post_order_support_report(first_order,'order_late','Late order',gen_random_uuid());
 if first_msg.case_id = generic_id then raise exception 'order attached to account issue'; end if;
 if (post_order_support_report(next_order,'order_late','Late order',gen_random_uuid())).case_id = first_msg.case_id then
  raise exception 'two orders share a case'; end if;
 safety := post_order_support_report(first_order,'food_safety','Safety concern',req);
 if safety.case_id = first_msg.case_id or safety.body <> E'#ABC\nSafety concern'
   or not exists (select from support_cases where id=safety.case_id and priority='urgent' and customer_id=a and order_id=first_order)
   or (select count(*) from alert_fixture where body like '%' || safety.case_id::text || '%') <> 1 then
   raise exception 'urgent report lost order, thread, or page'; end if;
 update support_cases set status='waiting_customer' where id=safety.case_id;
 reply := post_order_support_report(first_order,'food_safety','More details',gen_random_uuid(),safety.case_id);
 if reply.case_id<>safety.case_id or (select status from support_cases where id=safety.case_id) <> 'waiting_ops' then
  raise exception 'follow-up lost case or queue'; end if;
 begin
  perform post_order_support_report(next_order,'food_safety','Wrong case',gen_random_uuid(),safety.case_id);
  raise exception 'case and order mismatch accepted';
 exception when check_violation then if sqlerrm<>'CASE_UNAVAILABLE' then raise; end if; end;
 begin
  perform post_order_support_report(other_order,'driver','Not mine',gen_random_uuid());
  raise exception 'order owner guard missing';
 exception when check_violation then if sqlerrm<>'ORDER_NOT_FOUND' then raise; end if; end;
 begin
  perform post_order_support_report(first_order,'food_safety','Changed body',req);
  raise exception 'changed replay not detected';
 exception when check_violation then if sqlerrm<>'REQUEST_CHANGED' then raise; end if; end;
 update support_cases set status='resolved',resolution_code='explained' where id=safety.case_id;
 if (post_order_support_report(first_order,'food_safety','Safety concern',req)).id <> safety.id
    or (select count(*) from support_messages where case_id=safety.case_id)<>2
    or (select count(*) from alert_fixture)<>1 then raise exception 'post-resolution retry duplicated effects'; end if;
 begin
  perform post_order_support_report(first_order,'food_safety','New issue',gen_random_uuid(),safety.case_id);
  raise exception 'closed case accepted a new message';
 exception when check_violation then if sqlerrm<>'CASE_UNAVAILABLE' then raise; end if; end;
 reply := post_order_support_report(first_order,'food_safety','New report',gen_random_uuid());
 if reply.case_id=safety.case_id
    or (select count(*) from alert_fixture)<>2 then raise exception 'new incident never escalated'; end if;
end $$;
commit;

create extension if not exists dblink;
create function fixture_retry() returns uuid language plpgsql as $$
begin
 perform set_config('test.uid','00000000-0000-4000-8000-000000000001',true);
 return (post_order_support_report('10000000-0000-4000-8000-000000000002','payment','Payment issue',
   '30000000-0000-4000-8000-000000000001')).id;
end $$;
do $$
declare
 dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
   coalesce(inet_server_addr()::text,split_part(current_setting('unix_socket_directories'),',',1)),current_setting('port'));
 original uuid; retried uuid; second_pid int; stop_at timestamptz;
begin
 perform dblink_connect('a',dsn), dblink_connect('b',dsn);
 select pid into second_pid from dblink('b','select pg_backend_pid()') as r(pid int);
 perform dblink_exec('a','begin');
 select id into original from dblink('a','select fixture_retry()') as r(id uuid);
 perform dblink_send_query('b','select fixture_retry()');
 stop_at := clock_timestamp() + interval '5 seconds';
 while cardinality(pg_blocking_pids(second_pid))=0 loop
  if clock_timestamp()>stop_at then raise exception 'second request did not wait'; end if;
  perform pg_sleep(0.02);
 end loop;
 perform dblink_exec('a','commit');
 select id into retried from dblink_get_result('b') as r(id uuid);
 if original is distinct from retried or (select count(*) from support_cases where reason_code='payment')<>1
   then raise exception 'concurrent retry produced duplicates'; end if;
 perform dblink_disconnect('a'),dblink_disconnect('b');
end $$;
