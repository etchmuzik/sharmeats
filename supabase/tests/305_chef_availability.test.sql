\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture 1
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
alter table auth.users add column is_anonymous boolean default false;
\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/305_chef_availability.sql

begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  cook uuid := gen_random_uuid();
  buyer uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  provider uuid := gen_random_uuid();
  job uuid := gen_random_uuid();
  start_at timestamptz := date_trunc('day',now()) + interval '2 days 23 hours';
  request jsonb := jsonb_build_object('request_id',gen_random_uuid(),'provider_id',provider,
    'hours',2,'guests',3,'service_at',start_at,'location','Private address','details','',
    'contact_phone','+447700900123');
begin
  assert not has_function_privilege('anon','public.kitchen_chef_availability(uuid,timestamptz[],integer)','EXECUTE');
  assert not has_function_privilege('authenticated','private.kitchen_chef_available(uuid,timestamptz,integer)','EXECUTE');
  insert into auth.users(id,is_anonymous) values(cook,false),(buyer,false),(guest,true);
  insert into public.users(id,role)
    select actor,'customer' from unnest(array[cook,buyer,guest]) actor
    where not exists(select from public.users u where u.id=actor);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
    values(provider,cook,'Test chef','Test area','',false,true,'approved');
  insert into private.kitchen_bookings(id,request_digest,customer_id,provider_id,kind,title,status,
      service_at,hours,guests,location,details,total_egp,quote_details)
    values(job,'test',buyer,provider,'chef','Dinner','quoted',start_at,2,4,'Private address','Private notes',800,'Menu');

  set local role authenticated;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest,'role','authenticated')::text,true);
  -- Quotes don't hold the slot.
  assert public.kitchen_chef_availability(provider,array[start_at],2) = array[true];
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer,'role','authenticated')::text,true);
  perform public.kitchen_booking_action(job,'accept_quote');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest,'role','authenticated')::text,true);
  -- Cross midnight, exact boundaries, full duration, unsorted and repeated times.
  assert public.kitchen_chef_availability(provider,array[start_at+interval '2h',start_at,
    start_at-interval '2h',start_at-interval '119min',start_at+interval '119min',start_at,now()-interval '1h'],2)
    = array[true,false,true,false,false,false,false];
  assert public.kitchen_chef_availability(provider,array[start_at-interval '1h'],1) = array[true];
  begin
    perform public.kitchen_request_chef(request);
    raise exception 'stale selection was accepted';
  exception when others then
    assert sqlerrm = 'CHEF_TIME_UNAVAILABLE', sqlerrm;
  end;
  begin
    perform public.kitchen_chef_availability(provider,array_fill(start_at,array[50]),1);
    raise exception 'too many candidates';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.kitchen_chef_availability(provider,array[start_at],25);
    raise exception 'duration too long';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer,'role','authenticated')::text,true);
  perform public.kitchen_booking_action(job,'cancel');
  assert public.kitchen_chef_availability(provider,array[start_at],2) = array[true];
  reset role;
  update public.users set is_blocked=true where id=cook;
  set local role authenticated;
  begin
    perform public.kitchen_chef_availability(provider,array[start_at],2);
    raise exception 'blocked chef was visible';
  exception when others then
    assert sqlerrm = 'CHEF_UNAVAILABLE', sqlerrm;
  end;
  reset role;
end;
$test$;
rollback;
