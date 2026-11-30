\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema vault;
create schema net;
create table public.users (id uuid primary key);
create table public.orders (id uuid primary key);
create table public.push_tokens (id uuid primary key);
create table public.platform_settings (key text primary key,value jsonb);
create table vault.decrypted_secrets(name text,decrypted_secret text);
create table net.captured (id bigint generated always as identity, url text, body jsonb);
create function net.http_post(url text,body jsonb,headers jsonb) returns bigint language sql as $$
  insert into net.captured(url,body) values ($1,$2) returning id;
$$;
\ir ../migrations/171_push_outbox.sql
\ir ../migrations/172_enqueue_push.sql
\ir ../migrations/241_repeatable_order_notifications.sql

insert into public.platform_settings values ('functions_base_url','"http://127.0.0.1:54321/functions/v1"');
do $$
declare
  ord uuid:=gen_random_uuid(); recipient uuid:=gen_random_uuid();
  first_id uuid; second_id uuid; route text; ev text;
begin
  insert into public.orders values(ord);
  foreach ev in array array['order_item_decision','driver_pickup_update','merchant_ticket_update',
    'driver_handoff_update','merchant_handoff_request','customer_handoff_request'] loop
    route := case when ev like 'driver_%' then '/job/' else '/order/' end || ord;
    first_id:=public.enqueue_push(ev,ord,array[recipient],ev||':first',route);
    if first_id is null or public.dispatch_push_outbox(10)<>1 then raise exception 'First dispatch failed %',ev; end if;
    if not exists (select 1 from net.captured where body->>'enqueuedMessageId'=first_id::text
      and body->>'orderId'=ord::text and body->>'event'=ev and body->>'route'=route
      and body->'recipientUserIds'=jsonb_build_array(recipient)) then raise exception 'Wrong envelope'; end if;
    if public.claim_enqueued_order_push(first_id,ev,gen_random_uuid()) then raise exception 'Wrong order claimed'; end if;
    if not public.claim_enqueued_order_push(first_id,ev,ord) or public.claim_enqueued_order_push(first_id,ev,ord)
      then raise exception 'Expected exactly one edge claim for %',ev; end if;
    update public.push_messages set status='complete',settled_at=now() where id=first_id;
    if public.enqueue_push(ev,ord,array[recipient],ev||':first',route)<>first_id then raise exception 'Producer replay duplicated %',ev; end if;
    second_id:=public.enqueue_push(ev,ord,array[recipient],ev||':second',route);
    if second_id=first_id or public.dispatch_push_outbox(10)<>1 or not public.claim_enqueued_order_push(second_id,ev,ord)
      then raise exception 'Second distinct message was suppressed for %',ev; end if;
    if public.dispatch_push_outbox(10)<>0 then raise exception 'Dispatch replayed an already claimed row'; end if;
    if (select count(*) from net.captured where body->>'event'=ev)<>2 then raise exception 'Wrong transport count %',ev; end if;
  end loop;
  -- A newly claimed, old queue row must not be immediately claimed by another
  -- worker; a stale empty claim is safe to retry. Recorded tokens own their retries.
  update public.push_messages set queued_at=now()-interval '11 minutes' where id=second_id;
  if public.reclaim_stuck_push_messages()<>0 then raise exception 'Reclaimed live edge worker'; end if;
  update public.push_messages set edge_claimed_at=now()-interval '11 minutes' where id=second_id;
  if public.reclaim_stuck_push_messages()<>1 or public.dispatch_push_outbox(10)<>1 or
    not public.claim_enqueued_order_push(second_id,ev,ord) then raise exception 'Empty stale claim never recovered'; end if;
  insert into public.push_attempts(message_id,token_snapshot,status) values(second_id,'synthetic','retryable_failed');
  update public.push_messages set edge_claimed_at=now()-interval '11 minutes' where id=second_id;
  if public.reclaim_stuck_push_messages()<>0 then raise exception 'Fresh send redrove a token retry'; end if;
  first_id:=public.enqueue_push('driver_assigned',ord,array[recipient],'legacy:a',route);
  if public.dispatch_push_outbox(10)<>1 then raise exception 'Legacy dispatch failed'; end if;
  if exists(select from net.captured where body->>'messageId'=first_id::text and body ? 'enqueuedMessageId') then raise exception 'Legacy edge contract changed'; end if;
  update public.push_messages set status='complete',settled_at=now() where id=first_id;
  perform public.enqueue_push('driver_assigned',ord,array[recipient],'legacy:b',route);
  if public.dispatch_push_outbox(10)<>0 then raise exception 'Legacy duplicate no longer suppressed'; end if;
  if has_function_privilege('authenticated','public.claim_enqueued_order_push(uuid,text,uuid)','execute') then raise exception 'Edge claim must be service-only'; end if;
end $$;
rollback;
