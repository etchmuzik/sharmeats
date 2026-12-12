\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create table public.platform_settings(key text primary key,value jsonb);
create table public.orders(id uuid primary key,user_id uuid not null,status text not null);
create table public.support_cases(id uuid primary key,customer_id uuid not null,order_id uuid references orders,
  reason_code text,status text,priority text,first_responded_at timestamptz,last_message_at timestamptz);
create table public.support_messages(id uuid primary key default gen_random_uuid(),user_id uuid not null,
  from_support boolean not null default false,case_id uuid references support_cases,body text);
\ir ../migrations/268_customer_ai_support.sql

do $$
declare
  uid uuid:=gen_random_uuid(); other_uid uuid:=gen_random_uuid();
  owned uuid:=gen_random_uuid(); foreign_order uuid:=gen_random_uuid();
  owned_case uuid:=gen_random_uuid(); wrong_order_case uuid:=gen_random_uuid(); closed_case uuid:=gen_random_uuid();
  m0 uuid; m1 uuid; m2 uuid; m3 uuid; m4 uuid; token uuid; new_token uuid;
begin
  if has_function_privilege('anon','support_ai_claim(integer)','execute')
    or has_function_privilege('authenticated','support_ai_claim(integer)','execute')
    or has_function_privilege('authenticated','support_ai_finish(uuid,uuid,text,text)','execute')
    or not has_function_privilege('service_role','support_ai_claim(integer)','execute')
    or not has_function_privilege('service_role','support_ai_finish(uuid,uuid,text,text)','execute')
    or has_table_privilege('authenticated','private.support_ai_jobs','SELECT')
  then raise exception 'AI queue or mutation grants wrong'; end if;
  insert into support_messages(user_id,body) values(uid,'Disabled message') returning id into m0;
  if exists(select from private.support_ai_jobs) then raise exception 'not default off'; end if;
  update platform_settings set value='true' where key='support_ai_enabled';
  insert into orders values(owned,uid,'preparing'),(foreign_order,other_uid,'delivered');
  insert into support_cases(id,customer_id,order_id,reason_code,status,priority) values
    (owned_case,uid,owned,'order_late','open','normal'),
    (wrong_order_case,uid,foreign_order,'other','open','normal'),
    (closed_case,uid,owned,'other','closed','normal');
  insert into support_messages(user_id,case_id,body) values(uid,owned_case,'Late') returning id into m1;
  insert into support_messages(user_id,case_id,body) values(uid,wrong_order_case,'Wrong relation') returning id into m2;
  insert into support_messages(user_id,case_id,body) values(uid,closed_case,'Already closed') returning id into m3;
  insert into support_messages(user_id,body) values(uid,'Guest checkout') returning id into m4;
  create temporary table claimed on commit drop as select * from support_ai_claim(10);
  if (select count(*) from claimed)<>4 or exists(select from support_ai_claim(10))
    or not exists(select from claimed where message_id=m1 and order_status='preparing')
    or exists(select from claimed where message_id in (m2,m4) and order_status is not null)
  then raise exception 'lease or order scope incorrect'; end if;
  select lease_token into token from claimed where message_id=m1;
  update platform_settings set value='false' where key='support_ai_enabled';
  if support_ai_finish(m1,token,'This should not send','urgent') then raise exception 'paused worker sent reply'; end if;
  update platform_settings set value='true' where key='support_ai_enabled';
  if support_ai_finish(m1,gen_random_uuid(),'Wrong lease','reply') then raise exception 'wrong lease accepted'; end if;
  if not support_ai_finish(m1,token,'AI replied','ops') then raise exception 'reply rejected'; end if;
  if support_ai_finish(m1,token,'Second reply','ops')
    or not exists(select from support_messages where user_id=uid and case_id=owned_case and from_support)
    or (select count(*) from private.support_ai_jobs)<>4
    or not exists(select from support_cases where id=owned_case and status='waiting_ops' and first_responded_at is not null)
  then raise exception 'reply scope, retry or incident routing failed'; end if;
  select lease_token into token from claimed where message_id=m3;
  if support_ai_finish(m3,token,'Closed reply','reply')
    or exists(select from support_messages where case_id=closed_case and from_support)
  then raise exception 'closed case got a reply'; end if;
  select lease_token into token from claimed where message_id=m4;
  update private.support_ai_jobs set lease_until=now()-interval '1 second' where message_id=m4;
  select lease_token into strict new_token from support_ai_claim(10) where message_id=m4;
  if new_token=token or support_ai_finish(m4,token,'Old worker lost lease','reply') then raise exception 'stale worker'; end if;
  if not support_ai_finish(m4,new_token,'General reply','reply') then raise exception 'general reply rejected'; end if;
  if not exists(select from support_messages where case_id is null and from_support and user_id=uid)
  then raise exception 'general reply not captured'; end if;
end $$;
rollback;
