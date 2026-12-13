\ir 266_driver_offer_fixture.sql
set local plpgsql.check_asserts=on;
create table auth.users(id uuid primary key,is_anonymous boolean default false);
alter table public.users add column locale text default 'ar';
create table public.platform_settings(key text primary key,value jsonb);
insert into public.platform_settings values
  ('functions_base_url','"https://example.invalid/functions/v1"'),
  ('ops_alert_telegram_chat_id','"-123"'),
  ('ops_alert_webhook_url','"https://api.telegram.org/test"');
create function public.push_headers() returns jsonb language sql as $$
  select case when current_setting('test.transport',true)='on'
    then '{"x-internal-secret":"fixture"}'::jsonb else '{}'::jsonb end
$$;
create schema net;
create table net.requests(id bigserial,url text,body jsonb);
create function net.http_post(url text,body jsonb,headers jsonb) returns bigint language plpgsql as $$
declare result bigint;
begin
  assert headers->>'x-internal-secret'='fixture';
  if current_setting('test.outage',true)='on' then raise exception 'synthetic outage'; end if;
  insert into net.requests(url,body) values ($1,$2) returning id into strict result;
  return result;
end $$;
\ir ../migrations/285_notification_self_test.sql

do $test$
declare
  actor uuid:=gen_random_uuid();
  other_user uuid:=gen_random_uuid();
  own_token text:='ExpoPushToken[own-device]';
  other_token text:='ExpoPushToken[other-device]';
  kitchen text:='ExponentPushToken[kitchen]';
  driver text:='ExpoPushToken[driver-phone]';
  ticket uuid;
  cmd jsonb;
  claimed record;
begin
  assert not has_function_privilege('anon','request_notification_test(text,text)','execute');
  assert has_function_privilege('authenticated','request_notification_test(text,text)','execute');
  assert not has_function_privilege('authenticated','claim_notification_test(uuid)','execute');
  assert not has_function_privilege('anon','claim_notification_test(uuid)','execute');
  assert has_function_privilege('service_role','claim_notification_test(uuid)','execute');
  assert not has_table_privilege('authenticated','private.notification_tests','select');
  assert not has_function_privilege('anon','dispatch_kitchen_backup_status()','execute');

  insert into public.users(id) values(actor),(other_user);
  insert into auth.users values(actor,true),(other_user,false);
  perform set_config('test.uid',actor::text,true);
  begin
    perform request_notification_test('customer',own_token);
    raise exception 'guest test accepted';
  exception when insufficient_privilege then null;
  end;
  update auth.users set is_anonymous=false where id=actor;
  begin
    perform dispatch_kitchen_backup_status();
    raise exception 'ungated ops information';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.role','dispatcher',true);
  perform set_config('test.dispatch_grant','verified',true);
  assert not dispatch_kitchen_backup_status();
  insert into platform_settings values('secret_kitchen_backup_chat_id','"-123"');
  assert not dispatch_kitchen_backup_status();
  update platform_settings set value='"-777"' where key='secret_kitchen_backup_chat_id';
  assert dispatch_kitchen_backup_status();
  update platform_settings set value='"bad"' where key='secret_kitchen_backup_chat_id';
  assert not dispatch_kitchen_backup_status();

  perform register_app_push_token(own_token,'ios','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
  perform register_app_push_token(other_token,'android','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
  insert into push_tokens(token,user_id,platform) values('ExpoPushToken[legacy]',actor,'ios');
  assert request_notification_test('customer','ExpoPushToken[legacy]')='unregistered';
  assert request_notification_test('driver',own_token)='unregistered';
  perform set_config('test.uid',other_user::text,true);
  assert request_notification_test('customer',own_token)='unregistered';
  perform set_config('test.uid',actor::text,true);
  assert request_notification_test('customer',own_token)='unavailable';
  perform set_config('test.transport','on',true);
  perform set_config('test.outage','on',true);
  assert request_notification_test('customer',own_token)='unavailable';
  assert not exists(select from private.notification_tests);
  perform set_config('test.outage','off',true);
  assert request_notification_test('customer',own_token)='queued';
  assert request_notification_test('customer',other_token)='rate_limited';
  assert (select count(*) from net.requests)=1;
  select body into strict cmd from net.requests;
  ticket:=(cmd->>'requestId')::uuid;
  assert cmd=jsonb_build_object('mode','notification_test','requestId',ticket);
  select * into strict claimed from claim_notification_test(ticket);
  assert claimed.token=own_token and claimed.app_surface='customer' and claimed.locale='ar';
  assert not exists(select from claim_notification_test(ticket));
  assert request_notification_test('customer',own_token)='rate_limited';

  update private.notification_tests set requested_at=now()-interval '61 seconds';
  assert request_notification_test('customer',own_token)='queued';
  select request_id into strict ticket from private.notification_tests;
  perform set_config('test.uid',other_user::text,true);
  perform register_app_push_token(own_token,'ios','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
  assert not exists(select from claim_notification_test(ticket));
  perform set_config('test.uid',actor::text,true);
  update private.notification_tests set requested_at=now()-interval '61 seconds';
  assert request_notification_test('customer',other_token)='queued';
  update private.notification_tests set requested_at=now()-interval '46 seconds' returning request_id into ticket;
  assert not exists(select from claim_notification_test(ticket));

  insert into merchant_staff values(actor,gen_random_uuid());
  perform register_app_push_token(kitchen,'android','restaurant','b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0');
  assert request_notification_test('restaurant',kitchen)='queued';
  select request_id into ticket from private.notification_tests where app_surface='restaurant';
  delete from merchant_staff;
  assert not exists(select from claim_notification_test(ticket));
  insert into drivers(id,profile_id) values(gen_random_uuid(),actor);
  perform register_app_push_token(driver,'android','driver','85b2822a-7672-4a68-b7af-364773c5500c');
  assert request_notification_test('driver',driver)='queued';
  select request_id into ticket from private.notification_tests where app_surface='driver';
  delete from push_tokens where token=driver;
  assert not exists(select from claim_notification_test(ticket));
  assert not exists(select from public.push_messages);
  assert not exists(select from public.push_attempts);
end $test$;
rollback;
