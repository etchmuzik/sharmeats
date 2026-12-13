\ir 266_driver_offer_fixture.sql
-- Exercise the real settlement/cron chain as well as the offer-specific worker.
alter table drivers add column is_verified boolean default true;
alter table orders add column item_recovery_id uuid;
alter table push_attempts add column expo_ticket_id text, add column error_detail text,
  add column sent_at timestamptz, add column settled_at timestamptz,
  add column created_at timestamptz default now(), add unique (message_id,push_token_id,attempt_no);
alter table push_messages add column custom_title text, add column custom_body text;
drop function public.settle_push_attempt(uuid,text,text,text,text);
\ir ../migrations/20260815044230_repair_push_retry_state_machine.sql
\ir ../migrations/279_driver_offer_retry.sql

do $$
declare
  rider uuid := gen_random_uuid(); profile uuid := gen_random_uuid(); delivery uuid := gen_random_uuid();
  offer uuid; device uuid := gen_random_uuid(); sibling uuid := gen_random_uuid();
  first_try record; second_try record; other_try record; failure text;
begin
  if has_function_privilege('authenticated','claim_driver_offer_retries(uuid[])','execute') or
     has_function_privilege('anon','claim_driver_offer_retries(uuid[])','execute') or
     not has_function_privilege('service_role','claim_driver_offer_retries(uuid[])','execute') then
    raise exception 'wrong retry claim grants'; end if;
  insert into users(id,role) values(profile,'driver');
  insert into drivers values(rider,profile,'Driver');
  insert into orders values(delivery,'TEST-279','ready',rider);
  insert into push_tokens(id,user_id,token,app_surface,expo_project_id)
    values(device,profile,'ExpoPushToken[first]','driver','85b2822a-7672-4a68-b7af-364773c5500c'),
          (sibling,profile,'ExpoPushToken[second]','driver','85b2822a-7672-4a68-b7af-364773c5500c');

  foreach failure in array array['success','twice','network','old_assignment','transferred','expired','near_expiry','suspended','held','cron'] loop
    update order_assignments set status='reassigned' where status='offered';
    update push_tokens set user_id=profile where id=device;
    update drivers set is_verified=true where id=rider;
    update orders set item_recovery_id=null where id=delivery;
    offer := gen_random_uuid();
    insert into order_assignments values(offer,delivery,rider,'offered',now(),clock_timestamp()+interval '45 seconds');
    select * into strict first_try from prepare_driver_offer_push(offer) where token='ExpoPushToken[first]';
    select * into strict other_try from push_attempts where message_id=first_try.message_id and push_token_id=sibling;
    perform settle_push_attempt(other_try.id,'expo_accepted','ticket-sibling');
    if failure='near_expiry' then
      update push_messages set expires_at=clock_timestamp()+interval '6 seconds' where id=first_try.message_id;
    end if;
    perform settle_push_attempt(first_try.attempt_id,'retryable_failed',null,
      case failure when 'network' then 'NETWORK' when 'twice' then 'MessageRateExceeded' else 'HTTP_429' end);
    if failure in ('network','near_expiry') then
      if not exists(select from push_attempts where id=first_try.attempt_id and status='permanent_failed' and next_attempt_at is null)
        then raise exception 'unsafe retry on %',failure; end if;
      continue;
    end if;
    if not exists(select from push_attempts where id=first_try.attempt_id and status='retryable_failed'
       and next_attempt_at between clock_timestamp()+interval '1 second' and clock_timestamp()+interval '3 seconds')
      then raise exception 'early retry time not recorded'; end if;
    if exists(select from claim_driver_offer_retries(array[first_try.attempt_id])) then raise exception 'ignored delay'; end if;
    -- Advance only this attempt rather than sleeping in a database transaction.
    update push_attempts set next_attempt_at=now()-interval '1 second' where id=first_try.attempt_id;
    if failure='old_assignment' then
      update order_assignments set status='reassigned' where id=offer;
      insert into order_assignments values(gen_random_uuid(),delivery,rider,'offered',now(),now()+interval '1 minute');
    elsif failure='transferred' then
      update push_tokens set user_id=gen_random_uuid() where id=device;
    elsif failure='expired' then
      update order_assignments set offer_expires_at=clock_timestamp()-interval '1 second' where id=offer;
    elsif failure='held' then
      update orders set item_recovery_id=gen_random_uuid() where id=delivery;
    elsif failure='suspended' then
      update drivers set is_verified=false where id=rider;
    elsif failure='cron' then
      select * into strict second_try from claim_push_retries(1);
      if second_try.message_id<>first_try.message_id or second_try.attempt_no<>2 then raise exception 'cron claim failed'; end if;
      if exists(select from claim_driver_offer_retries(array[first_try.attempt_id])) then raise exception 'duplicate after cron'; end if;
      if (select count(*) from prepare_driver_offer_push(null,array[second_try.attempt_id]))<>1
        then raise exception 'cron winner could not reserve its one retry'; end if;
      continue;
    end if;
    select * into second_try from claim_driver_offer_retries(array[first_try.attempt_id,other_try.id,first_try.attempt_id]);
    if failure in ('old_assignment','transferred','expired','suspended','held') then
      if found then raise exception 'revoked offer still eligible on %',failure; end if;
      if not exists(select from push_attempts where message_id=first_try.message_id and attempt_no=2 and
        status='permanent_failed' and error_code='OFFER_UNAVAILABLE') then raise exception 'stale claim stranded'; end if;
      continue;
    end if;
    if not found or second_try.attempt_no<>2 or second_try.attempt_id=first_try.attempt_id or
       second_try.assignment_id<>offer or second_try.token<>first_try.token or
       second_try.message_id<>first_try.message_id or second_try.recipient_user_id<>profile or
       (select count(*) from push_attempts where message_id=first_try.message_id)<>3 then
      raise exception 'retry must be one new attempt on the rejected token only'; end if;
    if exists(select from claim_driver_offer_retries(array[first_try.attempt_id])) or
       exists(select from prepare_driver_offer_push(null,array[second_try.attempt_id])) or
       exists(select from claim_push_retries(1)) then raise exception 'duplicate claim'; end if;
    if failure='success' then
      perform settle_push_attempt(second_try.attempt_id,'expo_accepted','ticket-retry');
      if (select status from push_messages where id=first_try.message_id) <> 'complete' then raise exception 'success not rolled up'; end if;
      update push_attempts set status='retryable_failed',error_code='MessageRateExceeded' where id=other_try.id;
      if exists(select from push_attempts where id=other_try.id and status='retryable_failed') then raise exception 'receipt caused duplicate'; end if;
    else
      perform settle_push_attempt(second_try.attempt_id,'retryable_failed',null,'HTTP_429');
      if not exists(select from push_attempts where id=second_try.attempt_id and status='permanent_failed' and next_attempt_at is null)
        then raise exception 'second rejection was retryable'; end if;
    end if;
  end loop;

  -- A routine order notice retains the ordinary jittered backoff.
  insert into push_messages(event,expires_at,status) values('order_ready',now()+interval '1 hour','processing') returning id into offer;
  insert into push_attempts(message_id,push_token_id,attempt_no,status) values(offer,device,1,'processing') returning id into offer;
  perform settle_push_attempt(offer,'retryable_failed',null,'NETWORK');
  if not exists(select from push_attempts where id=offer and status='retryable_failed'
     and next_attempt_at between now()+interval '45 seconds' and now()+interval '75 seconds')
    then raise exception 'changed non-offer policy'; end if;
end $$;
rollback;
