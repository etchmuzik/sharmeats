-- Run on a migrated test database. All fixtures and writes roll back.
begin;
set local plpgsql.check_asserts = on;
create function pg_temp.kitchen_login(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub',actor,'role','authenticated','aal','aal1')::text, true);
$$;
create function pg_temp.kitchen_expect(statement text, expected text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlerrm = expected then return; end if;
    raise;
  end;
  raise exception 'Expected % but operation succeeded', expected;
end;
$$;

grant execute on function pg_temp.kitchen_login(uuid), pg_temp.kitchen_expect(text,text) to authenticated;

do $test$
declare
  cook uuid := gen_random_uuid(); other_cook uuid := gen_random_uuid();
  buyer uuid := gen_random_uuid(); second_buyer uuid := gen_random_uuid();
  provider uuid := gen_random_uuid(); batch uuid := gen_random_uuid();
  meal uuid := gen_random_uuid(); split uuid := gen_random_uuid(); chef uuid := gen_random_uuid();
  phone text := '+447700900123';
  offer jsonb := jsonb_build_object('request_id',batch,'title','Sample','description','Test',
      'price_egp',80,'allergens','Eggs','portions',12,'max_per_customer',3,
      'cutoff_at',now()+interval '1 day','ready_at',now()+interval '2 days');
  lunch jsonb := jsonb_build_object('request_id',meal,'batch_id',batch,'quantity',2,'location','Test','details','','contact_phone',phone);
  visit jsonb := jsonb_build_object('request_id',chef,'provider_id',provider,'hours',2,'guests',5,
      'service_at',now()+interval '3 days','location','Test','details','','contact_phone',phone);
  invalid jsonb;
begin
  insert into auth.users(id,is_anonymous) values(cook,false),(other_cook,false),(buyer,true),(second_buyer,false);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
    values(provider,cook,'Sample cook','Test area','',true,true,'approved'),
          (gen_random_uuid(),other_cook,'Other cook','Test area','',true,true,'approved');
  assert not has_table_privilege('authenticated','private.kitchen_provider_booking_cards','SELECT');
  assert not has_table_privilege('anon','private.kitchen_provider_booking_cards','SELECT');
  set local role authenticated;
  perform pg_temp.kitchen_login(cook);
  perform pg_temp.kitchen_expect(format('select public.kitchen_publish_batch(%L)',offer-'max_per_customer'),'INVALID_CUSTOMER_LIMIT');
  for invalid in select value from jsonb_array_elements('[null,0,13,1.5,"3"]') loop
    perform pg_temp.kitchen_expect(format('select public.kitchen_publish_batch(%L)',
      offer || jsonb_build_object('max_per_customer',invalid)),'INVALID_CUSTOMER_LIMIT');
  end loop;
  assert public.kitchen_publish_batch(offer) = batch;
  assert public.kitchen_publish_batch(offer) = batch;
  assert public.kitchen_workspace()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch,'max_per_customer',3));

  perform pg_temp.kitchen_login(buyer);
  perform pg_temp.kitchen_expect(format('select public.kitchen_request_meal(%L)',lunch-'contact_phone'),'INVALID_CONTACT_PHONE');
  perform pg_temp.kitchen_expect(format('select public.kitchen_request_chef(%L)',visit-'contact_phone'),'INVALID_CONTACT_PHONE');
  for invalid in select value from jsonb_array_elements('[null,12345678,"","guest","+123","1234567890","+0012345678","+1234567890123456","+1234ext5678"]') loop
    perform pg_temp.kitchen_expect(format('select public.kitchen_request_meal(%L)',
      lunch || jsonb_build_object('contact_phone',invalid)),'INVALID_CONTACT_PHONE');
    perform pg_temp.kitchen_expect(format('select public.kitchen_request_chef(%L)',
      visit || jsonb_build_object('contact_phone',invalid)),'INVALID_CONTACT_PHONE');
  end loop;
  assert public.kitchen_request_meal(lunch) = meal;
  assert public.kitchen_request_meal(lunch) = meal;
  assert public.kitchen_request_chef(visit) = chef;
  assert public.kitchen_request_chef(visit) = chef;
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(
    jsonb_build_object('id',batch,'max_per_customer',3,'customer_remaining',1,'portions_left',10));
  assert position('contact_phone' in public.kitchen_catalog()::text) = 0;
  assert position('contact_phone' in public.kitchen_my_bookings()::text) = 0;
  perform pg_temp.kitchen_expect(format('select public.kitchen_request_meal(%L)',
    lunch || jsonb_build_object('request_id',split,'contact_phone','+447700900124')),'CUSTOMER_LIMIT_EXCEEDED');
  assert public.kitchen_request_meal(lunch || jsonb_build_object('request_id',split,'quantity',1)) = split;
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch,'customer_remaining',0));

  perform pg_temp.kitchen_login(other_cook);
  assert public.kitchen_workspace()->'bookings' = '[]'::jsonb;
  perform pg_temp.kitchen_login(second_buyer);
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch,'customer_remaining',3));
  perform public.kitchen_request_meal(lunch || jsonb_build_object('request_id',gen_random_uuid(),'quantity',3,'contact_phone','+447700900125'));

  perform pg_temp.kitchen_login(cook);
  assert public.kitchen_workspace()->'bookings' @> jsonb_build_array(
    jsonb_build_object('id',meal,'contact_phone',phone), jsonb_build_object('id',chef,'contact_phone',phone));
  perform public.kitchen_booking_action(meal,'confirm_meal');
  perform public.kitchen_booking_action(split,'decline');
  perform public.kitchen_booking_action(chef,'quote',900,'Dinner');
  perform pg_temp.kitchen_login(buyer);
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(
    jsonb_build_object('id',batch,'customer_remaining',1,'portions_left',7));
  perform public.kitchen_booking_action(meal,'cancel');
  perform public.kitchen_booking_action(chef,'cancel');
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(
    jsonb_build_object('id',batch,'customer_remaining',3,'portions_left',9));
  perform pg_temp.kitchen_login(cook);
  assert position(phone in public.kitchen_workspace()::text) = 0;
  assert position('+447700900125' in public.kitchen_workspace()::text) > 0;
  reset role;
  update public.users set is_blocked=true where id=cook;
  set local role authenticated;
  perform pg_temp.kitchen_login(cook);
  assert position('+447700900125' in public.kitchen_workspace()::text) = 0;
  reset role;
end;
$test$;
rollback;
