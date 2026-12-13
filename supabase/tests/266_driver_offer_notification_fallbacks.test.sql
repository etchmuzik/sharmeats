\ir 266_driver_offer_fixture.sql

do $$
declare
  driver uuid := gen_random_uuid(); profile uuid := gen_random_uuid(); delivery uuid := gen_random_uuid();
  first_offer uuid := gen_random_uuid(); reoffer uuid := gen_random_uuid();
  third_offer uuid := gen_random_uuid(); device uuid := gen_random_uuid();
  attempt record; retry_id uuid; reason text;
begin
  if has_function_privilege('authenticated','prepare_driver_offer_push(uuid,uuid[])','execute') or
     has_function_privilege('anon','dispatch_offer_notification_issues()','execute') then
    raise exception 'offer diagnostics privileges are too broad';
  end if;
  perform set_config('test.role','customer',true);
  begin
    perform * from dispatch_offer_notification_issues();
    raise exception 'customer saw ops diagnostics';
  exception when insufficient_privilege then null; end;
  perform set_config('test.role','dispatcher',true);
  perform set_config('test.dispatch_grant','verified',true);
  insert into public.users(id,role) values(profile,'driver');
  insert into drivers values(driver,profile,'Driver');
  insert into orders values(delivery,'TEST-266','ready',driver);
  insert into order_assignments values(first_offer,delivery,driver,'offered', now()-interval '20 seconds',now()+interval '2 minutes');
  if exists(select from prepare_driver_offer_push(first_offer)) then raise exception 'no token sent'; end if;
  select issue into reason from dispatch_offer_notification_issues();
  if reason is distinct from 'no_token' then raise exception 'no token hidden: %',reason; end if;
  update order_assignments set status='reassigned' where id=first_offer;
  insert into order_assignments values(reoffer,delivery,driver,'offered',now()-interval '20 seconds',now()+interval '2 minutes');
  select issue into reason from dispatch_offer_notification_issues();
  if reason is distinct from 'unconfirmed' then raise exception 'same-time active offer hidden'; end if;
  insert into push_tokens values(device,profile,'ExpoPushToken[second-phone]');
  perform set_config('test.uid', profile::text, true);
  perform public.register_app_push_token('ExpoPushToken[second-phone]','android','driver','85b2822a-7672-4a68-b7af-364773c5500c');
  if (select app_surface from push_tokens where id=device) is distinct from 'driver' then
    raise exception 'registered device has no app scope'; end if;
  insert into push_tokens(user_id,token,app_surface,expo_project_id)
    values(profile,'ExpoPushToken[customer-app]','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
  insert into push_tokens(user_id,token) values(profile,'ExpoPushToken[unclassified]');
  select * into strict attempt from prepare_driver_offer_push(reoffer);
  if attempt.token <> 'ExpoPushToken[second-phone]' or attempt.recipient_user_id <> profile then
    raise exception 'wrong device'; end if;
  if exists(select from prepare_driver_offer_push(reoffer)) or
     exists(select from prepare_driver_offer_push(null,array[attempt.attempt_id])) then
    raise exception 'duplicate initial send or replay';
  end if;
  update push_attempts set status='retryable_failed' where id=attempt.attempt_id;
  insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status,claimed_at)
    values(attempt.message_id,device,attempt.token,profile,2,'processing',now()) returning id into retry_id;
  update order_assignments set status='reassigned' where id=reoffer;
  -- Even a new offer to the SAME driver cannot revive the previous offer.
  insert into order_assignments values(third_offer,delivery,driver,'offered',now(),now()+interval '1 minute');
  perform * from prepare_driver_offer_push(null,array[retry_id]);
  if found then raise exception 'stale retry sent'; end if;
  if (select error_code from push_attempts where id=retry_id) is distinct from 'OFFER_UNAVAILABLE' then
    raise exception 'retry survived reassignment'; end if;
  select * into strict attempt from prepare_driver_offer_push(third_offer);
  insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status,claimed_at)
    values(attempt.message_id,device,attempt.token,profile,2,'processing',now()) returning id into retry_id;
  update push_tokens set user_id=gen_random_uuid() where id=device;
  if exists(select from prepare_driver_offer_push(null,array[retry_id])) then raise exception 'revoked token received retry'; end if;
  update order_assignments set offer_expires_at=now()-interval '1 second' where id=third_offer;
  begin
    update order_assignments set status='accepted' where id=third_offer;
    raise exception 'expired offer accepted';
  exception when check_violation then null; end;
  select issue into reason from dispatch_offer_notification_issues();
  if reason is distinct from 'expired_unanswered' then raise exception 'missing unanswered fallback'; end if;
  update orders set status='cancelled' where id=delivery;
  if exists(select from dispatch_offer_notification_issues()) then raise exception 'closed order left in queue'; end if;
end $$;
do $$
declare
  delivery uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid(); merchant uuid:=gen_random_uuid(); staff uuid:=gen_random_uuid();
  msg uuid; attempt record; retry_id uuid; res text; first_receipt timestamptz; device uuid:=gen_random_uuid();
begin
  perform set_config('test.role','dispatcher',true);
  perform set_config('test.dispatch_grant','verified',true);
  insert into public.users values(customer),(staff);
  insert into orders(id,short_code,status,user_id,restaurant_id,vertical_id) values(delivery,'STA-266','placed',customer,merchant,'food');
  insert into order_status_events values(delivery,'placed');
  if not exists(select from dispatch_delivery_notice_status() where order_code='STA-266' and transport='no_recipient') then
    raise exception 'missing merchant recipient invisible'; end if;
  insert into merchant_staff values(staff,merchant);
  insert into order_status_events values(delivery,'placed'),(delivery,'placed');
  select id into strict msg from push_messages where order_id=delivery and recipient_user_ids=array[staff];
  if exists(select from prepare_delivery_notice_push(msg)) then raise exception 'pushed to missing kitchen token'; end if;
  select transport into res from dispatch_delivery_notice_status() where message_id=msg;
  if res is distinct from 'no_token' then raise exception 'merchant failure hidden: %',res; end if;
  update orders set status='accepted' where id=delivery;
  insert into order_status_events values(delivery,'accepted');
  insert into notification_prefs values(customer,false);
  select id into msg from push_messages where event='order_accepted' and order_id=delivery;
  perform * from prepare_delivery_notice_push(msg);
  if found then raise exception 'opted-out notice sent'; end if;
  if (select suppression_reason from push_messages where id=msg) is distinct from 'opted_out' then
    raise exception 'transactional preference ignored'; end if;
  update orders set status='ready' where id=delivery;
  insert into order_status_events values(delivery,'ready');
  insert into push_tokens(id,user_id,token,app_surface,expo_project_id) values(device,customer,'ExponentPushToken[customer-device]','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
  select id into msg from push_messages where event='order_ready' and order_id=delivery;
  select * into strict attempt from prepare_delivery_notice_push(msg);
  if attempt.recipient_user_id<>customer or exists(select from prepare_delivery_notice_push(msg)) then
    raise exception 'wrong or duplicate status push'; end if;
  update push_attempts set status='provider_accepted' where id=attempt.attempt_id;
  select transport into res from dispatch_delivery_notice_status() where message_id=msg;
  if res is distinct from 'provider_accepted' then raise exception 'receipt confused with a device open: %',res; end if;
  perform set_config('test.uid',staff::text,true);
  perform public.record_notification_open(msg);
  if (select opened_at from push_messages where id=msg) is not null then raise exception 'nonrecipient counted as device open'; end if;
  perform public.record_notification_received(msg);
  if exists(select from notification_device_receipts where message_id=msg) then raise exception 'nonrecipient receipt'; end if;
  perform set_config('test.uid',customer::text,true);
  perform public.record_notification_received(msg);
  select transport,received_at into res,first_receipt from dispatch_delivery_notice_status() where message_id=msg;
  if res is distinct from 'app_received' or first_receipt is null or (select opened_at from push_messages where id=msg) is not null then
    raise exception 'app-observed, untapped receipt was conflated with a tap'; end if;
  perform public.record_notification_received(msg);
  if (select count(*) from notification_device_receipts where message_id=msg)<>1 or
     (select received_at from notification_device_receipts where message_id=msg) is distinct from first_receipt then
    raise exception 'duplicate device callback changed first receipt'; end if;
  delete from notification_device_receipts where message_id=msg;
  perform public.record_notification_open(msg);
  if not exists(select from notification_device_receipts where message_id=msg and recipient_user_id=customer) then raise exception 'tap failed to confirm receipt'; end if;
  select transport into res from dispatch_delivery_notice_status() where message_id=msg;
  if res is distinct from 'opened' then raise exception 'recipient open invisible'; end if;
  insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status)
    values(msg,device,attempt.token,customer,2,'processing') returning id into retry_id;
  update orders set status='delivered' where id=delivery;
  perform * from prepare_delivery_notice_push(null,array[retry_id]);
  if found then raise exception 'obsolete status sent'; end if;
  if (select error_code from push_attempts where id=retry_id) is distinct from 'NOTICE_NO_LONGER_ELIGIBLE' then
    raise exception 'obsolete ready push survived delivery'; end if;
  -- A stale retry on a never-opened message is a withdrawn notice, not an
  -- outstanding provider failure for the dispatcher to chase.
  update push_messages set opened_at=null where id=msg;
  delete from notification_device_receipts where message_id=msg;
  select transport into res from dispatch_delivery_notice_status() where message_id=msg;
  if res is distinct from 'expired' then raise exception 'superseded push reported as %',res; end if;
end $$;
rollback;
