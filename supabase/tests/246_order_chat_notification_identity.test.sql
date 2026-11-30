\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema vault;
create schema net;
create table public.users(id uuid primary key);
create table public.orders(id uuid primary key,user_id uuid,restaurant_id uuid,assigned_driver_id uuid);
create table public.drivers(id uuid primary key,profile_id uuid);
create table public.merchant_staff(restaurant_id uuid,profile_id uuid);
create table public.order_messages(id uuid primary key default gen_random_uuid(),order_id uuid,sender_id uuid,body text);
create table public.push_tokens(id uuid primary key);
create table public.platform_settings(key text primary key,value jsonb);
create table vault.decrypted_secrets(name text,decrypted_secret text);
create table net.captured(id bigint generated always as identity,url text,body jsonb);
create function net.http_post(url text,body jsonb,headers jsonb) returns bigint language sql as $$
  insert into net.captured(url,body) values($1,$2) returning id;
$$;
\ir ../migrations/068_message_push.sql
\ir ../migrations/171_push_outbox.sql
\ir ../migrations/172_enqueue_push.sql
\ir ../migrations/241_repeatable_order_notifications.sql
\ir ../migrations/246_order_chat_notification_identity.sql

-- Invoke the same producer twice for each real INSERT, as in a producer replay.
create trigger fixture_duplicate_notification after insert on public.order_messages
  for each row execute function public.notify_order_message();
do $$
declare
  buyer uuid := gen_random_uuid(); cook uuid := gen_random_uuid(); rider uuid := gen_random_uuid();
  venue uuid := gen_random_uuid(); driver_id uuid := gen_random_uuid(); ord uuid := gen_random_uuid();
  first_message uuid; second_message uuid; first_push uuid; second_push uuid; envelope jsonb; push_id uuid;
begin
  insert into public.drivers values(driver_id,rider);
  insert into public.merchant_staff values(venue,cook),(venue,rider),(gen_random_uuid(),gen_random_uuid());
  insert into public.orders values(ord,buyer,venue,driver_id);
  insert into public.order_messages(order_id,sender_id,body) values(ord,buyer,'Private first instruction') returning id into first_message;
  insert into public.order_messages(order_id,sender_id,body) values(ord,buyer,'Private second instruction') returning id into second_message;
  select id into strict first_push from public.push_messages where idempotency_key='order-message:'||first_message;
  select id into strict second_push from public.push_messages where idempotency_key='order-message:'||second_message;
  assert first_push <> second_push;
  assert (select count(*)=2 from public.push_messages);
  assert (select bool_and(order_id=ord and event='new_message' and recipient_user_ids @> array[cook,rider]
    and cardinality(recipient_user_ids)=2 and custom_title is null and custom_body is null) from public.push_messages);
  insert into public.platform_settings values('functions_base_url','"http://127.0.0.1:54321/functions/v1"');
  assert public.dispatch_push_outbox(20)=2;
  foreach push_id in array array[first_push,second_push] loop
    select body into strict envelope from net.captured where body->>'enqueuedMessageId'=push_id::text;
    assert envelope->>'messageId'=push_id::text and envelope->>'orderId'=ord::text and envelope->>'event'='new_message';
    assert not (envelope ?| array['body','title']) and envelope::text not like '%Private%';
    assert public.claim_enqueued_order_push(push_id,'new_message',ord);
    assert not public.claim_enqueued_order_push(push_id,'new_message',ord);
  end loop;
  assert public.dispatch_push_outbox(20)=0 and (select count(*)=2 from net.captured);
  insert into public.orders(id,user_id) values(gen_random_uuid(),buyer) returning id into ord;
  insert into public.order_messages(order_id,sender_id,body) values(ord,buyer,'Only participant');
  assert (select count(*)=2 from public.push_messages);
  assert not has_function_privilege('authenticated','public.notify_order_message()','execute');
end $$;
rollback;
