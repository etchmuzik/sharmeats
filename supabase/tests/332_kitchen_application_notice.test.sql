-- Disposable DB only. No network or provider calls. The 302 fixture also
-- runs this after testing its original booking and order paths.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  cook uuid:=gen_random_uuid(); other_user uuid:=gen_random_uuid();
  provider uuid:=gen_random_uuid(); customer_device uuid;
  rejected uuid; approved uuid; attempt uuid;
  ev text:='kitchen_application_reviewed';
  path text:='/kitchens/provider';
begin
  assert not has_function_privilege('authenticated','private.kitchen_review_notice()','execute');
  assert public.is_repeatable_order_push(ev) and private.kitchen_notice_route(ev)=path;
  insert into auth.users(id,is_anonymous) values(cook,false),(other_user,false);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef)
    values(provider,cook,'PRIVATE name','PRIVATE area','PRIVATE bio',true,true);
  insert into public.push_tokens(user_id,token,platform,app_surface,expo_project_id)
    values(cook,'ExpoPushToken['||gen_random_uuid()||']','ios','customer','d3628b78-b35a-4d15-a48a-c12b9579b682')
    returning id into customer_device;
  insert into public.push_tokens(user_id,token,platform,app_surface,expo_project_id) values
    (cook,'ExpoPushToken['||gen_random_uuid()||']','ios','restaurant','b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0'),
    (other_user,'ExpoPushToken['||gen_random_uuid()||']','ios','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
  assert not exists(select from public.push_messages where recipient_user_ids=array[cook] and event=ev);
  update private.kitchen_providers set status='rejected' where id=provider;
  update private.kitchen_providers set status='rejected' where id=provider;
  select id into strict rejected from public.push_messages m where recipient_user_ids=array[cook] and event=ev
    and route=path and order_id is null and custom_body is null and custom_title is null
    and to_jsonb(m)::text not like '%PRIVATE%' and to_jsonb(m)::text not like '%rejected%';
  assert (select count(*)=1 and bool_and(id=customer_device) from public.scoped_push_targets(ev,null,path,array[cook,other_user]));
  assert not exists(select from public.scoped_push_targets(ev,null,'/kitchens/bookings',array[cook]));
  update public.push_messages set status='processing' where id=rejected;
  assert not public.claim_enqueued_order_push(rejected,ev,gen_random_uuid());
  assert public.claim_enqueued_order_push(rejected,ev,null);
  assert not public.claim_enqueued_order_push(rejected,ev,null);
  insert into public.push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,status)
    select rejected,id,token,user_id,'processing' from public.push_tokens where id=customer_device returning id into attempt;
  assert (select count(*)=1 from public.scoped_push_retry_targets(array[attempt]));
  update private.kitchen_providers set status='pending' where id=provider;
  assert not exists(select from public.scoped_push_retry_targets(array[attempt]));
  update private.kitchen_providers set status='approved' where id=provider;
  assert not exists(select from public.scoped_push_retry_targets(array[attempt]));
  select id into strict approved from public.push_messages where recipient_user_ids=array[cook] and event=ev and id<>rejected;
  update public.push_messages set status='processing' where id=approved;
  update public.users set is_blocked=true where id=cook;
  assert not public.claim_enqueued_order_push(approved,ev,null);
  assert (select status='suppressed' from public.push_messages where id=approved);
  assert not exists(select from public.scoped_push_targets(ev,null,path,array[cook]));
end $test$;
rollback;
