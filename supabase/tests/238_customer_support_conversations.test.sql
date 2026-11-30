\set ON_ERROR_STOP on
\ir 232_order_support_reports.test.sql

begin;
alter table users add column role text not null default 'customer';
create schema net;
create table fixture_support_notifications(id bigint generated always as identity, payload jsonb);
create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as $$
  insert into fixture_support_notifications(payload) values(body) returning id
$$;
\ir ../migrations/070_support_chat_push.sql
\ir ../migrations/238_customer_support_conversations.sql

do $$
declare
  customer uuid:='00000000-0000-4000-8000-000000000001';
  outsider uuid:='00000000-0000-4000-8000-000000000002';
  first_case uuid; order_id uuid; unrelated_case uuid; legacy_case uuid;
  owner_id uuid:=gen_random_uuid(); backup_id uuid:=gen_random_uuid(); customer_message uuid;
  general_msg uuid; legacy_msg uuid; case_reply uuid; other_reply uuid;
begin
  perform set_config('test.uid',customer::text,true);
  select c.id,c.order_id into strict first_case,order_id from support_cases c
    where c.customer_id=customer and reason_code='food_safety' and status='open';
  select c.id into strict unrelated_case from support_cases c where reason_code='payment';
  insert into support_cases(customer_id,reason_code,status,resolution_code,first_response_due_at,resolution_due_at)
    values(customer,'other','resolved','no_action',now(),now()) returning id into legacy_case;
  insert into platform_settings(key,value) values('functions_base_url','"http://example.invalid"'::jsonb)
    on conflict(key) do update set value=excluded.value;
  insert into support_messages(user_id,from_support,body) values(customer,true,'general') returning id into general_msg;
  insert into support_messages(user_id,from_support,body,case_id) values(customer,true,'legacy general',legacy_case) returning id into legacy_msg;
  insert into support_messages(user_id,from_support,body,case_id) values(customer,true,'order reply',first_case) returning id into case_reply;
  insert into support_messages(user_id,from_support,body,case_id) values(customer,true,'unrelated reply',unrelated_case) returning id into other_reply;
  if (select count(*) from my_support_conversation(null) where id in (general_msg,legacy_msg,case_reply,other_reply))<>2
    or exists(select from my_support_conversation(null) where id in (case_reply,other_reply))
    or not exists(select from my_support_conversation(first_case) where id=case_reply)
    or exists(select from my_support_conversation(first_case) where id in (general_msg,legacy_msg,other_reply)) then
    raise exception 'incorrect customer conversation scope'; end if;
  if not exists(select from fixture_support_notifications where payload->>'route'='/support/case/'||first_case::text
       and payload->>'supportMessageId'=case_reply::text and payload->>'orderId'=order_id::text and payload->'recipientUserIds'=jsonb_build_array(customer))
     or (select count(*) from fixture_support_notifications where payload->>'route'='/support' and not payload?'orderId')<>2 then
    raise exception 'customer reply destination is missing or wrong'; end if;
  if not exists(select from my_order_support_cases(null,first_case) c where c.id=first_case and c.unread=1)
    or exists(select from my_order_support_cases(null,first_case) c where c.id=unrelated_case) then
    raise exception 'case badge mixed replies or orders'; end if;
  insert into users(id,role) values(owner_id,'admin'),(backup_id,'admin');
  update support_cases set assigned_to=owner_id where id=first_case;
  insert into support_messages(user_id,from_support,body,case_id) values(customer,false,'following up with my case owner',first_case)
    returning id into customer_message;
  if not exists(select from fixture_support_notifications where payload->>'supportMessageId'=customer_message::text
      and payload->'recipientUserIds'=jsonb_build_array(owner_id)) then raise exception 'case owner was not directly notified'; end if;
  update users set role='customer' where id=owner_id;
  insert into support_messages(user_id,from_support,body,case_id) values(customer,false,'after a staff change',first_case)
    returning id into customer_message;
  if not exists(select from fixture_support_notifications where payload->>'supportMessageId'=customer_message::text
      and payload->'recipientUserIds'=jsonb_build_array(backup_id)) then raise exception 'unavailable case owner left no recipient'; end if;
  perform set_config('test.uid',outsider::text,true);
  if exists(select from my_order_support_cases(null,first_case)) then raise exception 'case visible to unrelated customer'; end if;
  if exists(select from my_support_conversation(first_case)) then raise exception 'unrelated customer could read the case'; end if;
  perform mark_my_support_messages_read(first_case,array[case_reply]);
  if (select read_at from support_messages where id=case_reply) is not null then raise exception 'unrelated customer marked a reply read'; end if;
  perform set_config('test.uid',customer::text,true);
  perform mark_my_support_messages_read(first_case,array[case_reply,other_reply,legacy_msg,general_msg]);
  if (select read_at from support_messages where id=case_reply) is null
    or exists(select from support_messages where id in (other_reply,legacy_msg,general_msg) and read_at is not null) then
    raise exception 'case read acknowledged a different conversation'; end if;
  perform mark_my_support_messages_read(null,array[other_reply,legacy_msg,general_msg]);
  if (select count(*) from support_messages where id in (legacy_msg,general_msg) and read_at is not null)<>2
    or (select read_at from support_messages where id=other_reply) is not null then raise exception 'general read scope changed'; end if;
end $$;
rollback;
