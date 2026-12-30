-- Disposable DB only. Two independent authenticated sessions commit test bookings.
-- Local socket default; for a dedicated remote test instance pass -v dblink_dsn=...
\set ON_ERROR_STOP on
set plpgsql.check_asserts = on;
create extension if not exists dblink;
set search_path = public, extensions, pg_catalog;
\if :{?dblink_dsn}
\else
select format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
  coalesce(inet_server_addr()::text,split_part(current_setting('unix_socket_directories'),',',1)),
  current_setting('port')) as dblink_dsn \gset
\endif
select dblink_connect('k_first', :'dblink_dsn'), dblink_connect('k_second', :'dblink_dsn');
create temp table kitchen_race as select gen_random_uuid() cook, gen_random_uuid() buyer_a,
  gen_random_uuid() buyer_b, gen_random_uuid() provider, gen_random_uuid() batch,
  gen_random_uuid() meal_a, gen_random_uuid() meal_b, gen_random_uuid() chef_a, gen_random_uuid() chef_b;
begin;
insert into auth.users(id,is_anonymous) select cook,false from kitchen_race
  union all select buyer_a,true from kitchen_race union all select buyer_b,false from kitchen_race;
insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
  select provider,cook,'Concurrency fixture','Hadaba','',true,true,'approved' from kitchen_race;
-- Make both quotes individually bookable, so the losing session is blocked
-- by the competing confirmation, even if the test runs across Cairo midnight.
do $$
begin
  -- Since 325 a service is live only with its own review.
  if to_regclass('private.kitchen_service_reviews') is not null then
    insert into private.kitchen_service_reviews(provider_id,service,health_valid_until,approved_by,approved_at)
      select provider,service,current_date+300,cook,now() from kitchen_race cross join unnest(array['meals','chef']) service;
  end if;
  if to_regclass('private.kitchen_chef_hours') is not null then
    insert into private.kitchen_chef_hours(provider_id,weekly,overrides)
      select provider,to_jsonb(array_fill('[{"start":0,"end":1440}]'::jsonb,array[7])), '[]'
      from kitchen_race;
  end if;
end $$;
insert into private.kitchen_batches(id,provider_id,request_digest,title,description,allergens,price_egp,portions,max_per_customer,cutoff_at,ready_at)
  select batch,provider,''::bytea,'One portion','','Contains milk',50,1,1,now()+interval '1 day',now()+interval '2 days'
  from kitchen_race;
insert into private.kitchen_bookings(id,customer_id,provider_id,request_digest,kind,title,status,service_at,hours,
                                    guests,location,details,total_egp,quote_details)
  select id,buyer,provider,''::bytea,'chef','Private dinner','quoted',now()+interval '1 day',2,4,'Test address','',800,'Dinner'
  from kitchen_race cross join lateral (values(chef_a,buyer_a),(chef_b,buyer_b)) bookings(id,buyer);
commit;

create function pg_temp.kitchen_race_calls(
  first_uid uuid, second_uid uuid, first_query text, second_query text, expected_error text
) returns void language plpgsql as $$
declare first_pid integer; second_pid integer; deadline timestamptz; result uuid; error_message text;
begin
  perform dblink_exec('k_first','begin');
  perform dblink_exec('k_first','set local role authenticated');
  perform dblink_exec('k_first',format('set local "request.jwt.claims" = %L', jsonb_build_object('sub',first_uid)));
  perform dblink_exec('k_second','set role authenticated');
  perform dblink_exec('k_second',format('set "request.jwt.claims" = %L',jsonb_build_object('sub',second_uid)));
  select pid into first_pid from dblink('k_first','select pg_backend_pid()') as t(pid integer);
  select pid into second_pid from dblink('k_second','select pg_backend_pid()') as t(pid integer);
  select id into strict result from dblink('k_first',first_query) as t(id uuid);
  assert dblink_send_query('k_second',second_query) = 1;
  deadline := clock_timestamp() + interval '5 seconds';
  loop
    exit when first_pid = any(pg_blocking_pids(second_pid));
    if clock_timestamp() > deadline then raise exception 'Second booking did not wait for the first'; end if;
    perform pg_sleep(0.02);
  end loop;
  perform dblink_exec('k_first','commit');
  select id into result from dblink_get_result('k_second',false) as t(id uuid);
  error_message := dblink_error_message('k_second');
  if expected_error is null then
    assert result is not null and error_message='OK', error_message;
  else
    assert result is null and position(expected_error in error_message) > 0, error_message;
  end if;
  -- libpq requires consuming the trailing empty result before the next query.
  perform id from dblink_get_result('k_second',false) as t(id uuid);
end;
$$;
do $test$
declare
  f kitchen_race%rowtype; meal jsonb; first_query text; second_query text;
begin
  select * into strict f from kitchen_race;
  meal := jsonb_build_object('batch_id',f.batch,'quantity',1,'location','Test address','details','','contact_phone','+447700900123');
  first_query := format('select public.kitchen_request_meal(%L)',meal || jsonb_build_object('request_id',f.meal_a));
  second_query := format('select public.kitchen_request_meal(%L)',meal || jsonb_build_object('request_id',f.meal_b));
  perform pg_temp.kitchen_race_calls(f.buyer_a, f.buyer_b, first_query, second_query, 'INSUFFICIENT_PORTIONS');
  assert (select portions_left=0 from private.kitchen_batch_cards where id=f.batch);
  assert (select count(*)=1 from private.kitchen_bookings where batch_id=f.batch);

  -- Retry race on the same request ID must return the already-committed booking.
  perform dblink_exec('k_first',format('delete from private.kitchen_bookings where id=%L',f.meal_a));
  perform pg_temp.kitchen_race_calls(f.buyer_a, f.buyer_a, first_query, first_query, null);
  assert (select count(*)=1 from private.kitchen_bookings where batch_id=f.batch);
  assert (select portions_left=0 from private.kitchen_batch_cards where id=f.batch);

  -- Enough stock for both requests, but one remaining customer allocation.
  -- Different request IDs and callback numbers must still serialize on the batch.
  perform dblink_exec('k_first',format('delete from private.kitchen_bookings where id=%L',f.meal_a));
  perform dblink_exec('k_first',format('update private.kitchen_batches set portions=8 where id=%L',f.batch));
  second_query := format('select public.kitchen_request_meal(%L)',
    meal || jsonb_build_object('request_id',f.meal_b,'contact_phone','+447700900124'));
  perform pg_temp.kitchen_race_calls(f.buyer_a,f.buyer_a,first_query,second_query,'CUSTOMER_LIMIT_EXCEEDED');
  assert (select count(*)=1 from private.kitchen_bookings where batch_id=f.batch);
  assert (select portions_left=7 from private.kitchen_batch_cards where id=f.batch);

  perform pg_temp.kitchen_race_calls(f.buyer_a,f.buyer_b,
    format('select public.kitchen_booking_action(%L,%L)',f.chef_a,'accept_quote'),
    format('select public.kitchen_booking_action(%L,%L)',f.chef_b,'accept_quote'),'CHEF_TIME_UNAVAILABLE');
  assert (select count(*)=1 from private.kitchen_bookings where provider_id=f.provider and kind='chef' and status='confirmed');
end;
$test$;
select dblink_disconnect('k_first'), dblink_disconnect('k_second');
begin;
delete from private.kitchen_bookings b using kitchen_race f where b.provider_id=f.provider;
delete from private.kitchen_batches b using kitchen_race f where b.provider_id=f.provider;
delete from private.kitchen_providers p using kitchen_race f where p.id=f.provider;
delete from auth.users u using kitchen_race f where u.id in (f.cook,f.buyer_a,f.buyer_b);
commit;
