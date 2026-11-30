\set ON_ERROR_STOP on
-- Reuse the actual 151/184/232 support pipeline and its isolated customers/orders.
\ir 232_order_support_reports.test.sql
begin;
alter table users add column role text default 'customer', add column display_name text default 'Customer';
create or replace function public.auth_role() returns text language sql stable as $$ select role from public.users where id=auth.uid() $$;
create function public.require_admin() returns void language plpgsql as $$ begin
 if auth.uid() is null or public.auth_role()::text is distinct from 'admin' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
end $$;
insert into users(id,role,display_name) values
 ('00000000-0000-4000-8000-000000000011','admin','First operator'),
 ('00000000-0000-4000-8000-000000000012','admin','Second operator'),
 ('00000000-0000-4000-8000-000000000013','dispatcher','Dispatcher');
\ir ../migrations/236_operator_support_inbox.sql
do $$
declare
 cust uuid:='00000000-0000-4000-8000-000000000001'; second_customer uuid:='00000000-0000-4000-8000-000000000002';
 op uuid:='00000000-0000-4000-8000-000000000011'; other_op uuid:='00000000-0000-4000-8000-000000000012';
 actor uuid; urgent uuid; unrelated uuid; gen_message uuid; order_message uuid; reply uuid; request uuid:=gen_random_uuid(); r record;
begin
 select id into urgent from support_cases where reason_code='food_safety' and status='open';
 select id into unrelated from support_cases where reason_code='payment';
 select id into order_message from support_messages where case_id=urgent limit 1;
 insert into support_messages(user_id,body,author_id) values(cust,'General account question',cust) returning id into gen_message;
 foreach actor in array array[cust,'00000000-0000-4000-8000-000000000013'::uuid] loop
  perform set_config('test.uid',actor::text,true);
  begin perform support_operator_queue('active'); raise exception 'unexpected inbox access';
  exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;
  begin perform reply_to_support_inbox(cust,null,'Generic reply',request); raise exception 'unexpected reply access';
  exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;
 end loop;
 if has_function_privilege('anon','support_operator_queue(text,integer)','execute') or
   has_function_privilege('anon','reply_to_support_inbox(uuid,uuid,text,uuid)','execute') then raise exception 'anon grants'; end if;
 perform set_config('test.uid',op::text,true);
 select * into r from support_operator_queue('active') limit 1;
 if r.case_id is distinct from urgent or r.order_code<>'ABC' or r.unread<>1 or r.priority<>'urgent' or
    r.response_due_at is null or r.resolution_due_at is null then raise exception 'urgent triage or timestamps failed'; end if;
 select * into r from support_operator_queue('general') where customer_id=cust;
 if r.case_id is not null or r.unread<>1 or r.last_body<>'General account question' then raise exception 'general inbox mixed cases'; end if;
 perform mark_support_inbox_read(cust,null,array[gen_message,order_message]);
 if (select read_at is null from support_messages where id=gen_message) or
    (select read_at is not null from support_messages where id=order_message) then raise exception 'general read crossed case boundary'; end if;
 perform mark_support_inbox_read(cust,urgent,array[order_message]);
 if (select read_at is null from support_messages where id=order_message) then raise exception 'case remained unread'; end if;
 perform claim_support_case(urgent); perform claim_support_case(urgent);
 if (select count(*) from support_case_events where case_id=urgent and event='assigned')<>1 then raise exception 'claim replayed'; end if;
 perform set_config('test.uid',other_op::text,true);
 begin perform claim_support_case(urgent); raise exception 'ownership overwritten'; exception when check_violation then if sqlerrm<>'CASE_OWNED' then raise; end if; end;
 begin perform resolve_support_case(urgent,'no_action','Test'); raise exception 'different owner resolved'; exception when check_violation then if sqlerrm<>'CASE_OWNED' then raise; end if; end;
 begin perform reply_to_support_inbox(cust,urgent,'Different owner',request); raise exception 'different owner replied'; exception when check_violation then if sqlerrm<>'CASE_OWNED' then raise; end if; end;
 begin perform release_support_case(urgent,other_op); raise exception 'stale release'; exception when check_violation then if sqlerrm<>'CASE_OWNED' then raise; end if; end;
 perform release_support_case(urgent,op); perform claim_support_case(urgent);
 begin perform reply_to_support_inbox(second_customer,urgent,'Cross-customer',request); raise exception 'customer mixed'; exception when check_violation then if sqlerrm<>'CASE_UNAVAILABLE' then raise; end if; end;
 reply:=reply_to_support_inbox(cust,urgent,'We received your report.',request);
 perform reply_to_support_inbox(cust,urgent,'Additional update',gen_random_uuid());
 if (select body from support_messages where id=reply)<>E'#ABC\nWe received your report.'
   or (select status from support_cases where id=urgent)<>'waiting_customer'
   or (select count(*) from support_case_events where case_id=urgent and event='first_response')<>1 then raise exception 'case response not linked'; end if;
 begin perform resolve_support_case(urgent,'explained',null); raise exception 'safety case missing incident record';
 exception when check_violation then if sqlerrm<>'INCIDENT_NOTE_REQUIRED' then raise; end if; end;
 perform resolve_support_case(urgent,'explained','Evidence recorded and incident reviewed.');
 perform resolve_support_case(urgent,'explained','Evidence recorded and incident reviewed.');
 if (reply_to_support_inbox(cust,urgent,'We received your report.',request))<>reply then raise exception 'lost reply acknowledgment duplicated'; end if;
 if (select count(*) from support_case_events where case_id=urgent and event='resolved')<>1
   or not exists(select 1 from support_operator_queue('closed') where case_id=urgent and resolution_code='explained')
   or exists(select 1 from support_operator_queue('active') where case_id=urgent) then raise exception 'resolution not archived'; end if;
 perform reply_to_support_inbox(cust,null,'General response',gen_random_uuid());
 if not exists(select from support_messages where body='General response' and case_id is null and from_support) then raise exception 'general chat failed'; end if;
end $$;
commit;

create function fixture_support_claim(actor uuid) returns text language plpgsql as $$
begin
 perform set_config('test.uid',actor::text,true);
 perform claim_support_case((select id from support_cases where reason_code='payment' limit 1));
 return 'claimed';
exception when check_violation then return sqlerrm;
end $$;
do $$
declare
 dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
   coalesce(inet_server_addr()::text,split_part(current_setting('unix_socket_directories'),',',1)),current_setting('port'));
 second_pid int; stop_at timestamptz; outcome text;
begin
 perform dblink_connect('case_a',dsn), dblink_connect('case_b',dsn);
 select pid into second_pid from dblink('case_b','select pg_backend_pid()') as r(pid int);
 perform dblink_exec('case_a','begin');
 select result into outcome from dblink('case_a',$q$select fixture_support_claim('00000000-0000-4000-8000-000000000011')$q$) as r(result text);
 if outcome<>'claimed' then raise exception 'first case owner failed'; end if;
 perform dblink_send_query('case_b',$q$select fixture_support_claim('00000000-0000-4000-8000-000000000012')$q$);
 stop_at:=clock_timestamp()+interval '5 seconds';
 while cardinality(pg_blocking_pids(second_pid))=0 loop
  if clock_timestamp()>stop_at then raise exception 'second operator did not wait'; end if;
  perform pg_sleep(0.02);
 end loop;
 perform dblink_exec('case_a','commit');
 select result into outcome from dblink_get_result('case_b') as r(result text);
 if outcome<>'CASE_OWNED' then raise exception 'competing case owner overwritten'; end if;
 perform dblink_disconnect('case_a'),dblink_disconnect('case_b');
end $$;
