-- Staging-safe section: BEGIN through ROLLBACK only, after migration 307.
-- For earlier synthetic booking tests (224/302/303/305), open their test
-- chef after approval as its authenticated owner before testing bookings:
-- perform public.kitchen_save_chef_hours(to_jsonb(array_fill(
--   '[{"start":0,"end":1440}]'::jsonb,array[7])), '[]', 0);
begin;
set local plpgsql.check_asserts = on;
set local timezone = 'America/Los_Angeles';
create function pg_temp.chef_actor(uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',uid,'role','authenticated')::text,true);
$$;
create function pg_temp.chef_expect(command text, expected text) returns void language plpgsql as $$
begin
  begin execute command;
  exception when others then
    if sqlerrm=expected then return; end if;
    raise exception 'Expected %, got %',expected,sqlerrm;
  end;
  raise exception 'Expected %, operation succeeded',expected;
end;
$$;
grant execute on function pg_temp.chef_actor(uuid), pg_temp.chef_expect(text,text) to authenticated;
do $test$
declare
  cook uuid := gen_random_uuid(); buyer uuid := gen_random_uuid(); provider uuid := gen_random_uuid();
  closed jsonb := '[[],[],[],[],[],[],[]]';
  weekly jsonb := '[[{"start":1380,"end":1440}],[{"start":0,"end":30},{"start":30,"end":60}],[],[],[],[],[]]';
  all_days jsonb := to_jsonb(array_fill('[{"start":0,"end":1440}]'::jsonb,array[7]));
  special jsonb;
  bad jsonb;
  result jsonb;
  sunday date := date_trunc('week',now() at time zone 'Africa/Cairo')::date + 13;
  visit_at timestamptz := (sunday + time '23:00') at time zone 'Africa/Cairo';
  job uuid := gen_random_uuid();
  request jsonb := jsonb_build_object('request_id',job,'provider_id',provider,'hours',2,'guests',3,
    'service_at',visit_at,'location','Test location','details','','contact_phone','+447700900123');
begin
  assert not has_table_privilege('authenticated','private.kitchen_chef_hours','select,insert,update,delete');
  assert not has_function_privilege('anon','public.kitchen_chef_hours()','execute');
  assert not has_function_privilege('anon','public.kitchen_save_chef_hours(jsonb,jsonb,integer)','execute');
  assert not has_function_privilege('authenticated','private.kitchen_chef_available(uuid,timestamptz,integer)','execute');
  insert into auth.users(id,is_anonymous) values (cook,false),(buyer,false);
  insert into public.users(id,role) select actor,'customer' from unnest(array[cook,buyer]) actor
    where not exists (select from public.users u where u.id=actor);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
    values(provider,cook,'Test cook','Test area','',true,true,'approved');
  assert not private.kitchen_chef_available(provider,visit_at,2);

  set local role authenticated;
  perform pg_temp.chef_actor(buyer);
  perform pg_temp.chef_expect('select public.kitchen_chef_hours()','CHEF_UNAVAILABLE');
  perform pg_temp.chef_expect(format('select public.kitchen_save_chef_hours(%L,%L,0)',weekly,'[]'),'CHEF_UNAVAILABLE');
  perform pg_temp.chef_expect(format('select public.kitchen_request_chef(%L)',request),'CHEF_TIME_UNAVAILABLE');
  perform pg_temp.chef_actor(cook);
  assert public.kitchen_chef_hours() = jsonb_build_object('weekly',closed,'overrides','[]'::jsonb,'revision',0);
  perform pg_temp.chef_expect('select public.kitchen_save_chef_hours(null,null,null)','INVALID_CHEF_HOURS');
  perform pg_temp.chef_expect('select public.kitchen_save_chef_hours(''[]'',''[]'',0)','INVALID_CHEF_HOURS');
  foreach bad in array array[
    '[{"start":1200,"end":600}]'::jsonb, '[{"start":0,"end":1441}]', '[{"start":-1,"end":60}]',
    '[{"start":10.5,"end":30}]', '[{"start":"0","end":1}]', '[{"start":0,"end":60,"other":1}]',
    '[{"start":0,"end":60},{"start":59,"end":90}]', 'null', '[{}]', '[null]', '{}'
  ] loop
    perform pg_temp.chef_expect(format('select public.kitchen_save_chef_hours(%L,%L,0)',
      jsonb_set(closed,'{0}',bad),'[]'),'INVALID_CHEF_HOURS');
  end loop;
  foreach bad in array array[
    '[{"date":"2026-02-29","windows":[]}]'::jsonb,
    '[{"date":"2026-02-28","windows":[]},{"date":"2026-02-28","windows":[]}]',
    '[{"date":"2026-02-28"}]', '[{"date":"2026-02-28","windows":[{"start":3,"end":3}]}]'
  ] loop
    perform pg_temp.chef_expect(format('select public.kitchen_save_chef_hours(%L,%L,0)',closed,bad),'INVALID_CHEF_HOURS');
  end loop;
  result := public.kitchen_save_chef_hours(weekly,'[]',0);
  assert result->>'revision' = '1' and result->'weekly' = weekly and public.kitchen_chef_hours() = result;
  assert public.kitchen_save_chef_hours(weekly,'[]',0) = result;
  perform pg_temp.chef_expect(format('select public.kitchen_save_chef_hours(%L,%L,0)',closed,'[]'),'CHEF_HOURS_CHANGED');
  assert position('"weekly"' in public.kitchen_catalog()::text) = 0;
  reset role;
  assert private.kitchen_chef_available(provider,visit_at,2);
  assert not private.kitchen_chef_available(provider,visit_at + interval '1 microsecond',2);
  assert not private.kitchen_chef_available(provider,visit_at - interval '1 minute',1);
  assert not private.kitchen_chef_available(provider,visit_at,3);

  set local role authenticated;
  perform pg_temp.chef_actor(buyer);
  if to_regprocedure('public.kitchen_chef_availability(uuid,timestamptz[],integer)') is not null then
    assert public.kitchen_chef_availability(provider,array[visit_at,visit_at+interval '1h'],2)=array[true,false];
  end if;
  assert public.kitchen_request_chef(request)=job;
  perform pg_temp.chef_actor(cook);
  special := jsonb_build_array(jsonb_build_object('date',to_char(sunday+1,'YYYY-MM-DD'),'windows','[]'::jsonb));
  perform public.kitchen_save_chef_hours(weekly,special,1);
  perform pg_temp.chef_expect(format('select public.kitchen_booking_action(%L,''quote'',500,''Menu'')',job),
    'CHEF_TIME_UNAVAILABLE');
  special := jsonb_set(special,'{0,windows}','[{"start":0,"end":60}]');
  perform public.kitchen_save_chef_hours(weekly,special,2);
  assert public.kitchen_booking_action(job,'quote',500,'Menu')=job;
  perform public.kitchen_save_chef_hours(closed,'[]',3);
  perform pg_temp.chef_actor(buyer);
  perform pg_temp.chef_expect(format('select public.kitchen_booking_action(%L,''accept_quote'')',job),
    'CHEF_TIME_UNAVAILABLE');
  perform pg_temp.chef_actor(cook);
  perform public.kitchen_save_chef_hours(all_days,'[]',4);
  perform pg_temp.chef_actor(buyer);
  assert public.kitchen_booking_action(job,'accept_quote')=job;
  perform pg_temp.chef_actor(cook);
  perform public.kitchen_save_chef_hours(closed,'[]',5);
  perform public.kitchen_save_chef_hours(all_days,'[]',6);
  reset role;
  assert (select status='confirmed' from private.kitchen_bookings where id=job);
  assert not private.kitchen_chef_available(provider,visit_at,2);
  assert private.kitchen_chef_available(provider,visit_at + interval '2 hours',24);

  -- Cairo skips midnight on 24 April 2026 and repeats 23:00 on 29 October.
  special := '[{"date":"2026-04-23","windows":[{"start":1380,"end":1440}]},
               {"date":"2026-04-24","windows":[{"start":60,"end":120}]},
               {"date":"2026-10-29","windows":[{"start":1380,"end":1440}]}]';
  set local role authenticated;
  perform public.kitchen_save_chef_hours(closed,special,7);
  reset role;
  assert private.kitchen_chef_available(provider,'2026-04-23 21:00+00',2);
  assert not private.kitchen_chef_available(provider,'2026-04-23 21:00+00',3);
  assert private.kitchen_chef_available(provider,'2026-10-29 20:00+00',2);
  assert not private.kitchen_chef_available(provider,'2026-10-29 20:00+00',3);
  -- Endpoints alone would also accept this visit across a one-minute break.
  set local role authenticated;
  perform public.kitchen_save_chef_hours(
    jsonb_set(weekly,'{1,1,start}','31'),'[]',8);
  reset role;
  assert not private.kitchen_chef_available(provider,
    (sunday + 7 + time '23:00') at time zone 'Africa/Cairo', 2);
  update private.kitchen_providers set status='pending' where id=provider;
  set local role authenticated;
  perform pg_temp.chef_expect('select public.kitchen_chef_hours()','CHEF_UNAVAILABLE');
  perform pg_temp.chef_expect(format('select public.kitchen_save_chef_hours(%L,%L,9)',weekly,'[]'),'CHEF_UNAVAILABLE');
  reset role;
  update private.kitchen_providers set status='approved',offers_chef=false where id=provider;
  set local role authenticated;
  perform pg_temp.chef_expect('select public.kitchen_chef_hours()','CHEF_UNAVAILABLE');
  reset role;
  update private.kitchen_providers set offers_chef=true where id=provider;
  update public.users set is_blocked=true where id=cook;
  set local role authenticated;
  perform pg_temp.chef_expect('select public.kitchen_chef_hours()','CHEF_UNAVAILABLE');
  perform pg_temp.chef_expect(format('select public.kitchen_save_chef_hours(%L,%L,9)',weekly,'[]'),'CHEF_UNAVAILABLE');
  reset role;
end;
$test$;
rollback;
