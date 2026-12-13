\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create table public.users(id uuid primary key);
create table public.orders(id uuid primary key);
create table public.push_tokens(id uuid primary key);
\ir ../migrations/171_push_outbox.sql
\ir ../migrations/173_push_retry_claim.sql
\ir ../migrations/20260815044230_repair_push_retry_state_machine.sql
\ir ../migrations/283_promotion_settlement.sql

do $test$
declare
  promotion uuid;
  another uuid;
  notice uuid;
  ids uuid[];
  batch jsonb;
  bad jsonb;
  foreign_attempt uuid;
begin
  assert not has_function_privilege('anon','settle_promotion_attempts(uuid,jsonb)','execute');
  assert not has_function_privilege('authenticated','settle_promotion_attempts(uuid,jsonb)','execute');
  assert has_function_privilege('service_role','settle_promotion_attempts(uuid,jsonb)','execute');

  insert into push_messages(event,category,idempotency_key,status)
    values('campaign','marketing','one','processing') returning id into promotion;
  insert into push_messages(event,category,idempotency_key,status)
    values('cart_reminder','marketing','two','processing') returning id into another;
  insert into push_messages(event,category,idempotency_key,status)
    values('order_ready','operational','three','processing') returning id into notice;
  insert into push_tokens select gen_random_uuid() from generate_series(1,102);
  insert into push_attempts(message_id,push_token_id,token_snapshot,status)
    select promotion,id,id::text,'processing' from push_tokens;
  select array_agg(id order by id) into ids from push_attempts;
  insert into push_attempts(message_id,token_snapshot,status) values(another,'another','processing')
    returning id into foreign_attempt;

  select jsonb_agg(jsonb_build_object('attempt_id',ids[n],'status','expo_accepted','ticket_id','ticket-'||n))
    into batch from generate_series(1,100) n;
  for bad in select invalid from (values
    (null::jsonb), ('{}'::jsonb), ('[]'::jsonb),
    (batch || jsonb_build_object('attempt_id',ids[101],'status','expo_accepted')),
    (jsonb_build_array(batch->0,batch->0)),
    (jsonb_build_array(batch->0,jsonb_build_object('attempt_id',foreign_attempt,'status','expo_accepted'))),
    (jsonb_build_array(batch->0,jsonb_build_object('attempt_id',ids[2],'status','unknown'))),
    (jsonb_build_array(batch->0,jsonb_build_object('attempt_id',ids[2])))
  ) v(invalid) loop
    begin
      perform settle_promotion_attempts(promotion,bad);
      raise exception 'invalid promotion batch accepted';
    exception when check_violation then null; end;
  end loop;
  begin
    perform settle_promotion_attempts(notice,batch);
    raise exception 'operational settlement allowed';
  exception when check_violation then null; end;
  assert not exists(select from push_attempts where status<>'processing');

  perform settle_promotion_attempts(promotion,batch);
  assert (select count(*)=100 from push_attempts where status='expo_accepted');
  assert (select status='processing' from push_messages where id=promotion);
  -- When an acknowledgment is lost, idempotent replay cannot overwrite the
  -- original ticket, even if another worker reports a conflicting result.
  perform settle_promotion_attempts(promotion,jsonb_build_array(
    jsonb_build_object('attempt_id',ids[1],'status','permanent_failed','error_code','UNEXPECTED')));
  assert (select status='expo_accepted' and expo_ticket_id='ticket-1' from push_attempts where id=ids[1]);

  perform settle_promotion_attempts(promotion,jsonb_build_array(
    jsonb_build_object('attempt_id',ids[101],'status','retryable_failed','error_code','HTTP_429'),
    jsonb_build_object('attempt_id',ids[102],'status','permanent_failed',
                       'error_code','DeviceNotRegistered','error_detail',repeat('x',510))));
  assert (select status='partly_failed' and settled_at is null from push_messages where id=promotion);
  assert (select status='retryable_failed' and next_attempt_at>now() from push_attempts where id=ids[101]);
  assert (select status='permanent_failed' and length(error_detail)=500 from push_attempts where id=ids[102]);
  perform settle_promotion_attempts(another,jsonb_build_array(
    jsonb_build_object('attempt_id',foreign_attempt,'status','expo_accepted','ticket_id','ticket-x')));
  assert (select status='complete' from push_messages where id=another);
end $test$;
rollback;
