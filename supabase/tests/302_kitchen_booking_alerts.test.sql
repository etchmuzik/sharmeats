-- Run on a disposable Supabase DB after 302. No HTTP or dispatch sweeps.
-- Fixtures, synthetic tokens and the injected outbox fault all roll back.
begin;
set local plpgsql.check_asserts = on;

create function pg_temp.booking_actor(uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',uid,'role','authenticated')::text,true);
$$;
grant execute on function pg_temp.booking_actor(uuid) to authenticated;
create function pg_temp.reject_test_alert() returns trigger language plpgsql as $$
begin
  if new.idempotency_key=current_setting('test.reject_alert',true) then raise exception 'Test push outage'; end if;
  return new;
end $$;
create trigger reject_test_alert before insert on public.push_messages
  for each row execute function pg_temp.reject_test_alert();

do $test$
declare
  buyer uuid:=gen_random_uuid(); cook uuid:=gen_random_uuid(); provider uuid:=gen_random_uuid();
  batch uuid:=gen_random_uuid(); meal uuid:=gen_random_uuid(); chef uuid:=gen_random_uuid();
  cancel_id uuid:=gen_random_uuid(); decline_id uuid:=gen_random_uuid(); fault_id uuid:=gen_random_uuid();
  request jsonb:=jsonb_build_object('request_id',meal,'batch_id',batch,'quantity',1,
    'contact_phone','+201000000001','location','PRIVATE address','details','PRIVATE contact');
  visit jsonb:=jsonb_build_object('request_id',chef,'provider_id',provider,'hours',2,'guests',4,
    'service_at',now()+interval '3 days','contact_phone','+201000000001','location','PRIVATE address','details','PRIVATE needs');
  msg uuid; retry_id uuid; target uuid; expected record;
begin
  assert not has_function_privilege('authenticated','private.notify_kitchen_booking()','execute');
  assert not has_function_privilege('authenticated','public.claim_enqueued_order_push(uuid,text,uuid)','execute');
  assert public.is_repeatable_order_push('new_message') and public.is_repeatable_order_push('order_item_decision')
    and not public.is_repeatable_order_push('order_accepted');
  insert into auth.users(id,is_anonymous) values(cook,false),(buyer,false);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
  values(provider,cook,'PRIVATE cook','Hadaba','Test',true,true,'approved');
  -- Since 325 a service is live only with its own review.
  if to_regclass('private.kitchen_service_reviews') is not null then
    insert into private.kitchen_service_reviews(provider_id,service,health_valid_until,approved_by,approved_at)
      select provider,service,current_date+300,cook,now() from unnest(array['meals','chef']) service;
  end if;
  insert into public.push_tokens(user_id,token,platform,app_surface,expo_project_id)
    values (cook,'ExpoPushToken['||gen_random_uuid()||']','ios','customer','d3628b78-b35a-4d15-a48a-c12b9579b682')
    returning id into target;
  insert into public.push_tokens(user_id,token,platform,app_surface,expo_project_id) values
    (cook,'ExpoPushToken['||gen_random_uuid()||']','ios','restaurant','b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0'),
    (buyer,'ExpoPushToken['||gen_random_uuid()||']','ios','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');

  set local role authenticated;
  perform pg_temp.booking_actor(cook);
  -- The isolated 302 fixture predates schedules. The full ledger requires
  -- an explicit open window before the buyer can request a visit.
  if to_regprocedure('public.kitchen_save_chef_hours(jsonb,jsonb,integer)') is not null then
    perform public.kitchen_save_chef_hours(
      to_jsonb(array_fill('[{"start":0,"end":1440}]'::jsonb,array[7])), '[]', 0);
  end if;
  perform public.kitchen_publish_batch(jsonb_build_object('request_id',batch,'title','PRIVATE menu','description','test',
    'max_per_customer',4,'allergens','Eggs','price_egp',50,'portions',8,'cutoff_at',now()+interval '1 day','ready_at',now()+interval '2 days'));
  perform pg_temp.booking_actor(buyer);
  perform public.kitchen_request_meal(request);
  perform public.kitchen_request_meal(request);
  perform public.kitchen_request_chef(visit);
  perform public.kitchen_request_chef(visit);
  reset role;

  -- Two requests to the same cook must retain separate producer keys.
  assert (select count(*)=2 from public.push_messages where recipient_user_ids=array[cook] and event='kitchen_requested');
  select id into strict msg from public.push_messages where idempotency_key='booking:'||meal||':kitchen_requested';
  assert (select count(*)=1 and bool_and(id=target)
    from public.scoped_push_targets('kitchen_requested',null,'/kitchens/provider',array[cook,buyer]));
  update public.push_messages set status='processing' where id=msg;
  assert not public.claim_enqueued_order_push(msg,'kitchen_requested',gen_random_uuid());
  assert not public.claim_enqueued_order_push(msg,'kitchen_declined',null);
  assert public.claim_enqueued_order_push(msg,'kitchen_requested',null);
  assert not public.claim_enqueued_order_push(msg,'kitchen_requested',null);
  insert into public.push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,status)
    select msg,id,token,user_id,'processing' from public.push_tokens where id=target returning id into retry_id;
  assert (select count(*)=1 from public.scoped_push_retry_targets(array[retry_id]));
  update public.users set is_blocked=true where id=cook;
  assert not exists(select from public.scoped_push_retry_targets(array[retry_id]));
  update public.users set is_blocked=false where id=cook;

  set local role authenticated;
  perform pg_temp.booking_actor(cook);
  perform public.kitchen_booking_action(meal,'confirm_meal');
  perform public.kitchen_booking_action(meal,'confirm_meal');
  perform public.kitchen_booking_action(chef,'quote',500,'PRIVATE menu');
  perform public.kitchen_booking_action(chef,'quote',500,'PRIVATE menu');
  reset role;
  assert not exists(select from public.scoped_push_retry_targets(array[retry_id]));
  update public.push_messages set status='processing'
    where idempotency_key='booking:'||chef||':kitchen_requested' returning id into strict msg;
  assert not public.claim_enqueued_order_push(msg,'kitchen_requested',null);
  assert (select status='suppressed' from public.push_messages where id=msg);
  assert (select count(*)=1 from public.scoped_push_targets('kitchen_quoted',null,'/kitchens/bookings',array[buyer]));
  assert not exists(select from public.scoped_push_targets('kitchen_quoted',null,'/kitchens/provider',array[buyer]));

  -- The sending worker has claimed a confirmation and persisted attempt #1,
  -- but the cook cancels before its last audience check.
  update public.push_messages set status='processing'
    where idempotency_key='booking:'||meal||':kitchen_meal_confirmed' returning id into strict msg;
  assert public.claim_enqueued_order_push(msg,'kitchen_meal_confirmed',null);
  insert into public.push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,status)
    select msg,id,token,user_id,'processing' from public.push_tokens where user_id=buyer returning id into strict retry_id;
  assert (select count(*)=1 from public.scoped_push_retry_targets(array[retry_id]));

  set local role authenticated;
  perform pg_temp.booking_actor(buyer);
  perform public.kitchen_booking_action(chef,'accept_quote');
  perform public.kitchen_booking_action(chef,'accept_quote');
  perform public.kitchen_request_meal(request||jsonb_build_object('request_id',cancel_id));
  perform public.kitchen_request_meal(request||jsonb_build_object('request_id',decline_id));
  reset role;
  update private.kitchen_bookings set service_at=clock_timestamp()+interval '20 seconds'
    where id in (meal,cancel_id,decline_id);
  set local role authenticated;
  perform pg_temp.booking_actor(buyer);
  perform public.kitchen_booking_action(cancel_id,'cancel');
  perform public.kitchen_booking_action(cancel_id,'cancel');
  perform pg_temp.booking_actor(cook);
  perform public.kitchen_booking_action(meal,'cancel');
  perform public.kitchen_booking_action(meal,'cancel');
  perform public.kitchen_booking_action(decline_id,'decline');
  perform public.kitchen_booking_action(decline_id,'decline');
  reset role;
  assert not exists(select from public.scoped_push_retry_targets(array[retry_id])),
    'A cancelled meal cannot send a previously claimed confirmation';

  -- Simulate the next dispatcher sweep landing just after the scheduled time.
  -- Only the final decision remains eligible. Its deadline also bounds retries.
  update private.kitchen_bookings set service_at=now()-interval '10 seconds' where id in (meal,cancel_id,decline_id);
  for expected in select * from (values
    (cancel_id,'kitchen_customer_cancelled',cook),
    (meal,'kitchen_provider_cancelled',buyer),
    (decline_id,'kitchen_declined',buyer)
  ) as terminal(booking,ev,recipient) loop
    update public.push_messages set status='processing'
      where idempotency_key='booking:'||expected.booking||':'||expected.ev
        and expires_at=now()+interval '30 minutes' returning id into strict msg;
    assert public.claim_enqueued_order_push(msg,expected.ev,null),expected.ev;
    insert into public.push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,status)
      select msg,id,token,user_id,'processing' from public.push_tokens
      where user_id=expected.recipient and app_surface='customer' returning id into strict retry_id;
    assert (select count(*)=1 from public.scoped_push_retry_targets(array[retry_id]));
    update public.push_messages set expires_at=now()-interval '1 second' where id=msg;
    assert not exists(select from public.scoped_push_retry_targets(array[retry_id]));
  end loop;

  for expected in select * from (values
    (meal,'kitchen_requested',cook),(chef,'kitchen_requested',cook),
    (cancel_id,'kitchen_requested',cook),(decline_id,'kitchen_requested',cook),
    (meal,'kitchen_meal_confirmed',buyer),(chef,'kitchen_quoted',buyer),
    (chef,'kitchen_quote_accepted',cook),(cancel_id,'kitchen_customer_cancelled',cook),
    (meal,'kitchen_provider_cancelled',buyer),(decline_id,'kitchen_declined',buyer)
  ) as transitions(booking,ev,recipient) loop
    assert (select count(*)=1 from public.push_messages m where
      m.idempotency_key='booking:'||expected.booking||':'||expected.ev
      and m.event=expected.ev and public.is_repeatable_order_push(m.event)
      and m.recipient_user_ids=array[expected.recipient] and m.order_id is null
      and m.route=case when expected.recipient=cook then '/kitchens/provider' else '/kitchens/bookings' end
      and m.category='operational' and m.custom_body is null and m.custom_title is null
      and to_jsonb(m)::text not like '%PRIVATE%' and to_jsonb(m)::text not like '%201000000001%'), expected.ev;
  end loop;
  assert (select count(*)=10 from public.push_messages where recipient_user_ids && array[cook,buyer]);

  perform set_config('test.reject_alert','booking:'||fault_id||':kitchen_requested',true);
  set local role authenticated;
  perform pg_temp.booking_actor(buyer);
  perform public.kitchen_request_meal(request||jsonb_build_object('request_id',fault_id));
  reset role;
  assert exists(select from private.kitchen_bookings where id=fault_id and status='requested');
  assert not exists(select from public.push_messages where idempotency_key=current_setting('test.reject_alert'));
end $test$;
rollback;
