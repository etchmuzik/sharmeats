\ir 280_action_fixture.sql

do $$
declare
  buyer uuid:=gen_random_uuid(); courier uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid();
  job uuid:=gen_random_uuid(); proposal uuid:=gen_random_uuid(); issue uuid:=gen_random_uuid();
  driver uuid:=gen_random_uuid(); due timestamptz:=now()+interval '5 minutes';
  msg uuid; retry uuid; late_msg uuid; turn record; ev text; stage text;
begin
  assert not has_function_privilege('authenticated','public.prepare_delivery_notice_push(uuid,uuid[])','execute');
  assert not has_function_privilege('anon','private.notice_deadline(push_messages,uuid)','execute');
  perform set_config('test.uid',buyer::text,true);
  insert into users(id,role) values(buyer,'customer'),(courier,'driver');
  insert into drivers(id,profile_id) values(driver,courier);
  insert into merchant_staff values(buyer,venue);
  insert into notification_prefs values(buyer,false),(courier,false);
  insert into orders(id,status,short_code,assigned_driver_id,user_id,restaurant_id,item_recovery_id)
    values(job,'preparing','QA280',driver,buyer,venue,proposal);
  insert into push_tokens(user_id,token,app_surface,expo_project_id) values
    (buyer,'ExpoPushToken[customer]','customer','d3628b78-b35a-4d15-a48a-c12b9579b682'),
    (buyer,'ExpoPushToken[kitchen]','restaurant','b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0'),
    (courier,'ExpoPushToken[driver]','driver','85b2822a-7672-4a68-b7af-364773c5500c');

  insert into private.order_item_recoveries values(proposal,job,'pending',due);
  msg:=enqueue_push('order_item_decision',job,array[buyer],'order_item_decision:'||proposal);
  select * into strict turn from prepare_delivery_notice_push(msg);
  assert turn.token='ExpoPushToken[customer]' and turn.expires_at=due;
  assert not exists(select from prepare_delivery_notice_push(msg));
  update push_messages set status='complete' where id=msg;
  assert (select count(*)=1 from my_notification_inbox()) and my_unread_notification_count()=1;
  -- A different pending proposal, even for this same order, cannot revive the old alert.
  update orders set item_recovery_id=gen_random_uuid() where id=job;
  insert into private.order_item_recoveries select item_recovery_id,id,'pending',due from orders where id=job;
  insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status,claimed_at)
    select msg,id,token,buyer,2,'processing',now() from push_tokens where app_surface='customer' returning id into retry;
  assert not exists(select from prepare_delivery_notice_push(null,array[retry]));
  assert (select error_code='NOTICE_NO_LONGER_ELIGIBLE' from push_attempts where id=retry);
  assert my_unread_notification_count()=0;
  update orders set item_recovery_id=null,handoff_issue_id=issue,status='ready' where id=job;
  insert into private.order_handoff_issues(id,order_id,kind,reported_by,deadline_at,driver_id)
    values(issue,job,'restaurant_closed',courier,due,driver);
  msg:=enqueue_push('merchant_handoff_request',job,array[buyer],'handoff:'||issue||':request');
  select * into strict turn from prepare_delivery_notice_push(msg);
  assert turn.token='ExpoPushToken[kitchen]' and turn.expires_at=due;
  update push_messages set status='complete' where id=msg;
  assert not exists(select from my_notification_inbox()) and my_unread_notification_count()=0;
  update private.order_handoff_issues set response='need_help',escalated_at=now();
  msg:=enqueue_push('driver_handoff_update',job,array[courier],'handoff:'||issue||':need_help');
  select * into strict turn from prepare_delivery_notice_push(msg);
  assert turn.token='ExpoPushToken[driver]';

  foreach ev in array array['driver_assigned','order_ready','order_picked_up','order_out_for_delivery'] loop
    if ev='order_picked_up' then update orders set status='picked_up'; end if;
    if ev='order_out_for_delivery' then update orders set status='out_for_delivery'; end if;
    msg:=enqueue_push(ev,job,array[buyer],ev);
    if ev='order_out_for_delivery' then
      assert exists(select from prepare_delivery_notice_push(msg));
    else
      assert not exists(select from prepare_delivery_notice_push(msg));
      assert (select suppression_reason='opted_out' from push_messages where id=msg);
    end if;
  end loop;
  issue:=gen_random_uuid();
  update orders set handoff_issue_id=issue;
  insert into private.order_handoff_issues(id,order_id,kind,reported_by,deadline_at,driver_id)
    values(issue,job,'customer_unreachable',courier,due,driver);
  msg:=enqueue_push('customer_handoff_request',job,array[buyer],'handoff:'||issue||':request');
  select * into strict turn from prepare_delivery_notice_push(msg);
  assert turn.token='ExpoPushToken[customer]' and turn.expires_at=due;
  perform set_config('test.role','dispatcher',true);
  perform set_config('test.dispatch_grant','verified',true);
  assert exists(select from dispatch_delivery_notice_status() where message_id=msg);
  update private.order_handoff_issues set response='available' where id=issue;
  assert not exists(select from dispatch_delivery_notice_status() where message_id=msg);
  insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status,claimed_at)
    select msg,id,token,buyer,2,'processing',now() from push_tokens where app_surface='customer' returning id into retry;
  assert not exists(select from prepare_delivery_notice_push(null,array[retry]));
  assert (select error_code='NOTICE_NO_LONGER_ELIGIBLE' from push_attempts where id=retry);
  issue:=gen_random_uuid();
  update orders set handoff_issue_id=issue;
  insert into private.order_handoff_issues(id,order_id,kind,reported_by,deadline_at,driver_id)
    values(issue,job,'customer_unreachable',courier,now()-interval '1 second',driver);
  msg:=enqueue_push('customer_handoff_request',job,array[buyer],'handoff:'||issue||':request');
  assert not exists(select from prepare_delivery_notice_push(msg));
  assert (select suppression_reason='expired' from push_messages where id=msg);
  -- An assignment may wait behind a transport outage while pickup and
  -- delivery advance. Check both a delayed first claim and a pending retry.
  update notification_prefs set transactional=true where user_id=buyer;
  foreach stage in array array['picked_up','out_for_delivery'] loop
    job:=gen_random_uuid();
    insert into orders(id,status,assigned_driver_id,user_id,restaurant_id) values(job,'ready',driver,buyer,venue);
    msg:=enqueue_push('driver_assigned',job,null,'driver_assigned:'||job||':'||driver);
    select * into strict turn from prepare_delivery_notice_push(msg);
    assert turn.token='ExpoPushToken[customer]' and turn.event='driver_assigned';
    insert into push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status,claimed_at)
      select msg,id,token,buyer,2,'processing',now() from push_tokens where app_surface='customer' returning id into retry;
    late_msg:=enqueue_push('driver_assigned',job,array[buyer],'evt:driver_assigned|order:'||job||'|to:'||buyer);
    update orders set status=stage where id=job;
    assert not exists(select from prepare_delivery_notice_push(late_msg));
    assert (select status='suppressed' and suppression_reason='expired' from push_messages where id=late_msg);
    assert not exists(select from push_attempts where message_id=late_msg);
    assert not exists(select from prepare_delivery_notice_push(null,array[retry]));
    assert (select status='permanent_failed' and error_code='NOTICE_NO_LONGER_ELIGIBLE'
      and delivery_send_started_at is null from push_attempts where id=retry);
    msg:=enqueue_push('order_'||stage,job,null,'order_'||stage||':'||job);
    assert exists(select from prepare_delivery_notice_push(msg));
  end loop;
end $$;
rollback;
