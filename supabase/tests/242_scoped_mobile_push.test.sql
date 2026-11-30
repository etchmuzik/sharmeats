\set ON_ERROR_STOP on
begin;
do $$ begin
 if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create schema net;
create schema vault;
create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$;
create function touch_updated_at() returns trigger language plpgsql as $$begin new.updated_at=now();return new;end$$;
create table users(id uuid primary key,role text,is_blocked boolean default false);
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
\ir ../migrations/173_push_retry_claim.sql
\ir ../migrations/212_register_push_token_reapply.sql
\ir ../migrations/242_scoped_mobile_push.sql
do $test$
declare
 shared uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); spare uuid:=gen_random_uuid();
 job uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid(); driver uuid:=gen_random_uuid();
 cust_project uuid:='d3628b78-b35a-4d15-a48a-c12b9579b682'; driver_project uuid:='85b2822a-7672-4a68-b7af-364773c5500c'; kitchen_project uuid:='b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0';
 cust_token text:='ExponentPushToken[shared-customer]'; driver_token text:='ExpoPushToken[shared-driver]'; kitchen_token text:='ExponentPushToken[shared-kitchen]';
 old_token text:='ExponentPushToken[legacy-install]'; msg uuid; attempt uuid; token_id uuid; kyc uuid:=gen_random_uuid(); settlement uuid:=gen_random_uuid();
begin
 assert not has_function_privilege('authenticated','public.scoped_push_targets(text,uuid,text,uuid[])','execute');
 assert not has_function_privilege('anon','public.register_app_push_token(text,text,text,uuid)','execute');
 assert has_function_privilege('service_role','public.scoped_push_retry_targets(uuid[])','execute');
 insert into users(id,role) values(shared,'customer'),(buyer,'customer'),(spare,'customer');
 insert into drivers values(driver,shared,true);insert into merchant_staff values(venue,shared);
 insert into orders values(job,shared,venue,driver,'ready',null);
 perform set_config('test.uid',shared::text,true);
 execute 'set local role authenticated';
 begin perform scoped_push_targets('new_message',job,null,array[shared]);raise exception 'authenticated role bypassed dispatcher-only audience lookup';
 exception when insufficient_privilege then null;end;
 perform register_app_push_token(cust_token,'ios','customer',cust_project);
 perform register_app_push_token(driver_token,'android','driver',driver_project);
 perform register_app_push_token(kitchen_token,'ios','restaurant',kitchen_project);
 execute 'reset role';
 perform register_push_token(old_token,'ios');
 begin perform register_app_push_token(cust_token,'ios','driver',cust_project);raise exception 'accepted mismatched Expo project';
 exception when check_violation then null;end;
 begin perform register_app_push_token(cust_token,'ios','restaurant',kitchen_project);raise exception 'reclassified a known project token';
 exception when check_violation then null;end;
 execute 'set local role service_role';
 assert (select count(*)=1 and min(token)=kitchen_token from scoped_push_targets('merchant_handoff_request',job,null,array[shared]));
 execute 'reset role';
 assert (select count(*)=1 and min(token)=cust_token from scoped_push_targets('customer_handoff_request',job,null,array[shared]));
 assert (select count(*)=1 and min(token)=driver_token from scoped_push_targets('driver_handoff_update',job,null,array[shared]));
 assert (select count(*)=3 from scoped_push_targets('new_message',job,null,array[shared]));
 assert not exists(select from scoped_push_targets('order_item_decision',job,null,array[buyer]));
 insert into order_assignments values(job,driver,'offered',now()+interval '2 minutes');
 assert (select count(*)=1 and min(token)=driver_token from scoped_push_targets('new_offer',job,null,array[shared]));
 update order_assignments set status='rejected' where order_id=job;
 assert not exists(select from scoped_push_targets('new_offer',job,null,array[shared]));

 assert not exists(select from scoped_push_targets('support_new_message',null,null,array[shared]));
 insert into kyc_documents values(kyc,'driver',driver);
 assert (select count(*)=1 and min(token)=driver_token from scoped_push_targets('kyc_approved',kyc,null,array[shared]));
 insert into restaurant_settlements values(settlement,venue);
 assert (select count(*)=1 and min(token)=kitchen_token from scoped_push_targets('settlement_paid',settlement,null,array[shared]));
 assert (select count(*)=1 and min(token)=driver_token from scoped_push_targets('settlement_paid',null,'/history',array[shared]));
 insert into platform_settings values('functions_base_url','"https://example.test"');
 insert into customer_loyalty values(shared,'bronze'); insert into driver_loyalty values(driver,'bronze');
 update customer_loyalty set tier='silver';update driver_loyalty set tier='silver';
 assert (select count(distinct body->>'route')=2 from net.captured where body->>'event'='tier_promoted');
 perform set_config('test.uid',buyer::text,true);perform register_push_token(old_token,'ios');
 assert (select count(*)=1 and min(token)=old_token from scoped_push_targets('reorder_reminder',null,null,array[buyer]));
 assert not exists(select from scoped_push_targets('support_reply',null,null,array[buyer]));
 perform register_app_push_token(old_token,'ios','customer',cust_project);
 assert (select count(*)=1 from scoped_push_targets('support_reply',null,null,array[buyer]));
 begin perform register_app_push_token(old_token,'ios','restaurant',kitchen_project);raise exception 'unaffiliated account registered a kitchen';
 exception when insufficient_privilege then null;end;

 insert into push_messages(event,order_id,idempotency_key,status) values('customer_handoff_request',job,'test:handoff','processing') returning id into msg;
 select id into token_id from push_tokens where token=cust_token;
 insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,status)
 values(msg,token_id,cust_token,shared,'processing') returning id into attempt;
 assert (select count(*)=1 and min(token)=cust_token from scoped_push_retry_targets(array[attempt]));
 perform set_config('test.uid',spare::text,true);perform register_app_push_token(cust_token,'ios','customer',cust_project);
 assert not exists(select from scoped_push_retry_targets(array[attempt])), 'reclaimed send reached the next owner';
 assert not exists(select from scoped_push_targets('customer_handoff_request',job,null,array[shared]));
 perform set_config('test.uid',shared::text,true);perform register_app_push_token(cust_token,'ios','customer',cust_project);
 delete from push_tokens where token=cust_token;perform register_app_push_token(cust_token,'ios','customer',cust_project);
 assert not exists(select from scoped_push_retry_targets(array[attempt])), 'a revoked installation was silently rebound to a queued retry';
 insert into push_messages(event,order_id,idempotency_key,status) values('merchant_handoff_request',job,'test:kitchen','processing') returning id into msg;
 select id into token_id from push_tokens where token=kitchen_token;
 insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,status)
 values(msg,token_id,kitchen_token,shared,'processing') returning id into attempt;
 assert (select count(*)=1 from scoped_push_retry_targets(array[attempt]));
 delete from merchant_staff where restaurant_id=venue;
 assert not exists(select from scoped_push_retry_targets(array[attempt])), 'retry delivered to a former restaurant staff member';

 assert not exists(select from scoped_push_targets('merchant_ticket_update',job,null,array[shared]));
 update users set is_blocked=true where id=shared;
 assert not exists(select from scoped_push_targets('driver_pickup_update',job,null,array[shared]));
end;
$test$;
rollback;
