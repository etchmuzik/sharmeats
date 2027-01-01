-- Empty DB only. Capture the real dispatcher in a local table, with no network.
\set ON_ERROR_STOP on
do $$ begin
 if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create table auth.users(id uuid primary key, is_anonymous boolean);
grant usage on schema auth to authenticated;
create schema private;
create schema net;
create schema vault;
create function auth.uid() returns uuid language sql as $$select (current_setting('request.jwt.claims',true)::jsonb->>'sub')::uuid$$;
create function touch_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now();return new;end$$;
create table users(id uuid primary key,role text,is_blocked boolean default false);
create function public.seed_test_user() returns trigger language plpgsql as $$
begin
  insert into public.users(id,role) values(new.id,'customer');
  return new;
end $$;
create trigger seed_test after insert on auth.users for each row execute function public.seed_test_user();
create table orders(id uuid primary key,user_id uuid,restaurant_id uuid,assigned_driver_id uuid,status text,rating_food integer);
create table merchant_staff(restaurant_id uuid,profile_id uuid);
create table drivers(id uuid primary key,profile_id uuid,is_active boolean);
create table order_assignments(order_id uuid, driver_id uuid, status text, offer_expires_at timestamptz);
create table customer_loyalty(user_id uuid,tier text);
create table driver_loyalty(driver_id uuid,tier text);
create table platform_settings(key text primary key,value jsonb);
create table restaurant_settlements(id uuid primary key,restaurant_id uuid);
create table kyc_documents(id uuid primary key,subject_type text,subject_id uuid);
create table vault.decrypted_secrets(name text,decrypted_secret text);
create table net.captured(body jsonb);
create function net.http_post(url text,body jsonb,headers jsonb) returns bigint language plpgsql as $$
 begin insert into net.captured values(body);return 1;end $$;
\ir ../migrations/014_push_tokens.sql
\ir ../migrations/073_notification_coverage_medium.sql
\ir ../migrations/171_push_outbox.sql
\ir ../migrations/172_enqueue_push.sql
\ir ../migrations/173_push_retry_claim.sql
\ir ../migrations/212_register_push_token_reapply.sql
\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/241_repeatable_order_notifications.sql
\ir ../migrations/242_scoped_mobile_push.sql
\ir ../migrations/246_order_chat_notification_identity.sql
\ir ../migrations/302_kitchen_booking_alerts.sql
\ir 302_kitchen_booking_alerts.test.sql

begin;
set local plpgsql.check_asserts = on;
insert into public.platform_settings values ('functions_base_url','"http://127.0.0.1:54321/functions/v1"');
do $$
declare
  cook uuid:=gen_random_uuid();
  booking uuid;
  msg uuid;
  envelope jsonb;
  ord uuid:=gen_random_uuid();
begin
  for i in 1..2 loop
    booking:=gen_random_uuid();
    msg:=public.enqueue_push('kitchen_requested',null,array[cook],'booking:'||booking||':kitchen_requested','/kitchens/provider');
    assert public.dispatch_push_outbox(10)=1;
    select body into strict envelope from net.captured where body->>'enqueuedMessageId'=msg::text;
    assert envelope->>'messageId'=msg::text and envelope->>'event'='kitchen_requested';
    assert envelope->'recipientUserIds'=jsonb_build_array(cook) and envelope->>'route'='/kitchens/provider';
    assert not (envelope ?| array['orderId','title','body']) and strpos(envelope::text,booking::text)=0;
    assert public.enqueue_push('kitchen_requested',null,array[cook],'booking:'||booking||':kitchen_requested','/kitchens/provider')=msg;
    assert public.dispatch_push_outbox(10)=0;
  end loop;
  assert (select count(*)=2 from net.captured);
  -- A chat alert must still match the exact order and be claimable once.
  insert into public.orders(id) values(ord);
  msg:=public.enqueue_push('new_message',ord,array[cook],'order-message:'||gen_random_uuid());
  assert public.dispatch_push_outbox(10)=1;
  assert not public.claim_enqueued_order_push(msg,'new_message',null);
  assert public.claim_enqueued_order_push(msg,'new_message',ord);
  assert not public.claim_enqueued_order_push(msg,'new_message',ord);
end $$;
rollback;

-- The notice is released after the approval lock, so test it in that order.
\ir ../migrations/303_kitchen_meal_limits_and_contact.sql
\ir ../migrations/304_blocked_kitchen_workspace.sql
\ir ../migrations/307_chef_hours.sql
\ir ../migrations/308_chef_catalog_hours.sql
-- Who may review is covered by 325's own test.
create function private.require_admin_with_code() returns void language sql as $$select$$;
\ir ../migrations/325_cook_chef_lock.sql
begin;
\ir ../migrations/332_kitchen_application_notice.sql
commit;
\ir 332_kitchen_application_notice.test.sql
\ir 302_kitchen_booking_alerts.test.sql

-- Exercise the review trigger through the real outbox dispatcher. The local
-- net.http_post stub above captures the entire worker payload without a send.
begin;
set local plpgsql.check_asserts = on;
insert into public.platform_settings values ('functions_base_url','"http://127.0.0.1:54321/functions/v1"');
do $$
declare
  cook uuid := gen_random_uuid();
  provider uuid := gen_random_uuid();
  decision text;
  ev text := 'kitchen_application_reviewed';
  msg uuid;
  envelope jsonb;
begin
  insert into auth.users(id,is_anonymous) values(cook,false);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef)
    values(provider,cook,'PRIVATE name','PRIVATE area','PRIVATE bio',true,true);
  foreach decision in array array['rejected','approved'] loop
    update private.kitchen_providers set status='pending' where id=provider;
    assert public.dispatch_push_outbox(10)=0;
    update private.kitchen_providers set status=decision where id=provider;
    update private.kitchen_providers set status=decision where id=provider;
    assert public.dispatch_push_outbox(10)=1;
    select m.id into strict msg from public.push_messages m
      join private.kitchen_providers p on m.idempotency_key='cook-review:'||p.review_notice_id
      where p.id=provider;
    -- Exact shape keeps the result, notice ID and application out of the payload.
    select body into strict envelope from net.captured where body->>'enqueuedMessageId'=msg::text;
    assert envelope = jsonb_build_object('event',ev,'route','/kitchens/provider',
      'messageId',msg,'enqueuedMessageId',msg,'recipientUserIds',jsonb_build_array(cook));
    assert public.claim_enqueued_order_push(msg,ev,null);
    assert not public.claim_enqueued_order_push(msg,ev,null);
    assert public.dispatch_push_outbox(10)=0;
  end loop;
  assert (select count(*)=2 from net.captured);
end $$;
rollback;

-- One alert for each decision on an application. A second service, a renewed
-- certificate or a pause is not a new decision and sends nothing.
begin;
set local plpgsql.check_asserts = on;
do $$
declare
  cook uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); cook_id uuid; other_id uuid;
  form jsonb:='{"name":"Fixture","area":"Hadaba","bio":"Cook","offers_meals":true,"offers_chef":true}';
  seen jsonb:='{"identity":true,"health_certificate":true,"payment":true,"terms":true}'::jsonb
    || jsonb_build_object('health_valid_until',current_date+300);
  sent text:='select count(*) from public.push_messages where event=''kitchen_application_reviewed'' and recipient_user_ids=array[$1]';
  n integer;
begin
  insert into auth.users(id,is_anonymous) values(cook,false),(other,false);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',cook)::text,true);
  cook_id:=public.kitchen_apply(form);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',other)::text,true);
  other_id:=public.kitchen_apply(form);
  assert not exists(select from public.push_messages where event='kitchen_application_reviewed'), 'applying alerted someone';
  perform public.kitchen_admin_approve_service(cook_id,'meals',seen);
  execute sent into n using cook; assert n=1, 'first approval';
  perform public.kitchen_admin_approve_service(cook_id,'chef',seen);
  perform public.kitchen_admin_approve_service(cook_id,'meals',seen);
  perform public.kitchen_admin_pause_service(cook_id,'chef','Fixture reason');
  execute sent into n using cook; assert n=1, 'second service, renewal or pause';
  perform public.kitchen_admin_review(other_id,false);
  perform public.kitchen_admin_review(other_id,false);
  execute sent into n using other; assert n=1, 'decline';
  perform public.kitchen_apply(form);
  perform public.kitchen_admin_approve_service(other_id,'meals',seen);
  execute sent into n using other; assert n=2, 'a new decision after applying again';
end $$;
rollback;

-- The undo leaves bookings and approvals as they were before the notice.
begin;
\ir ../../scripts/rollback-332-cook-review-notice.sql
commit;
do $$ begin
  assert private.kitchen_notice_route('kitchen_application_reviewed') is null
    and not public.is_repeatable_order_push('kitchen_application_reviewed')
    and private.kitchen_notice_route('kitchen_requested')='/kitchens/provider';
  assert to_regprocedure('private.kitchen_review_notice()') is null;
end $$;
\ir 302_kitchen_booking_alerts.test.sql
