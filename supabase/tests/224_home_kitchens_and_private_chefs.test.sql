-- Run on the disposable 303 fixture or the full local staging schema.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
create function pg_temp.claim(p_uid uuid, p_aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role','authenticated','aal',p_aal)::text, true)::text;
$$;
create function pg_temp.expect_error(p_sql text, p_prefix text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if starts_with(sqlerrm,p_prefix) then return; end if;
    raise exception 'Expected %, got %', p_prefix, sqlerrm;
  end;
  raise exception 'Expected %, operation succeeded', p_prefix;
end;
$$;

grant execute on function pg_temp.claim(uuid,text), pg_temp.expect_error(text,text) to authenticated;

do $test$
declare
  cook uuid := gen_random_uuid(); buyer uuid := gen_random_uuid(); stranger uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid(); provider uuid; batch uuid := gen_random_uuid(); meal uuid := gen_random_uuid();
  chef uuid := gen_random_uuid(); overlap uuid := gen_random_uuid(); adjacent uuid := gen_random_uuid();
  app jsonb := '{"name":"Kitchen test","area":"Hadaba","bio":"Cook","offers_meals":true,"offers_chef":true}';
  batch_data jsonb := jsonb_build_object('request_id',batch,'title','Test meal','description','Test batch',
    'allergens','Contains eggs','price_egp',75.50,'portions',2,'max_per_customer',2,'cutoff_at',now()+interval '1 day','ready_at',now()+interval '2 days');
  meal_data jsonb := jsonb_build_object('request_id',meal,'batch_id',batch,'quantity',2,'location','Private address','contact_phone','+447700900123','details','Private instructions','total_egp',1);
  chef_data jsonb; before_catalog jsonb; c jsonb;
  -- Either way an admin without a second factor is refused. The shared check
  -- that 325 uses gives one reason for a missing factor and a missing code.
  no_factor text := case when to_regprocedure('private.require_admin_with_code()') is null
    then 'MFA_ENROLLMENT_REQUIRED' else 'MFA_REQUIRED' end;
begin
  insert into auth.users(id,is_anonymous) values(cook,false),(buyer,true),(stranger,false),(admin_id,false);
  update public.users set role='admin' where id=admin_id;
  -- Since 295 a reviewer also needs a confirmed email. The small fixture has none.
  if to_regprocedure('private.partner_login(uuid,text[])') is not null then
    update auth.users set email=id||'@example.invalid', email_confirmed_at=now() where id=admin_id;
  end if;

  assert not has_table_privilege('authenticated','private.kitchen_bookings','SELECT');
  assert not has_function_privilege('anon','public.kitchen_workspace()','EXECUTE');
  assert not has_function_privilege('authenticated','private.kitchen_request_digest(jsonb,text)','EXECUTE');
  set local role anon;
  before_catalog := public.kitchen_catalog();
  reset role;
  set local role authenticated;
  perform pg_temp.claim(buyer);
  perform pg_temp.expect_error(format('select public.kitchen_apply(%L)',app),'DURABLE_ACCOUNT_REQUIRED');
  perform pg_temp.claim(cook);
  provider := public.kitchen_apply(app);
  assert public.kitchen_apply(app) = provider;
  assert public.kitchen_catalog() = before_catalog;
  perform pg_temp.expect_error(format('select public.kitchen_publish_batch(%L)',batch_data),'APPROVED_MEAL_PROVIDER_REQUIRED');
  perform pg_temp.expect_error('select public.kitchen_admin_applications()','NOT_AUTHORIZED');
  perform pg_temp.claim(admin_id);
  perform pg_temp.expect_error('select public.kitchen_admin_applications()',no_factor);
  perform pg_temp.expect_error(format('select public.kitchen_admin_review(%L,true)',provider),no_factor);
  perform pg_temp.claim(admin_id,'aal2');
  perform pg_temp.expect_error('select public.kitchen_admin_applications()',no_factor);
  perform pg_temp.expect_error(format('select public.kitchen_admin_review(%L,true)',provider),no_factor);
  reset role;
  insert into auth.mfa_factors(id,user_id,status,factor_type,friendly_name,secret,created_at,updated_at)
    values(gen_random_uuid(),admin_id,'verified','totp','Kitchen regression','test',now(),now());
  set local role authenticated;
  perform pg_temp.claim(admin_id);
  perform pg_temp.expect_error('select public.kitchen_admin_applications()','MFA_REQUIRED');
  perform pg_temp.expect_error(format('select public.kitchen_admin_review(%L,true)',provider),'MFA_REQUIRED');
  perform pg_temp.claim(admin_id,'aal2');
  assert public.kitchen_admin_applications() @> jsonb_build_array(jsonb_build_object('id',provider));
  perform public.kitchen_admin_review(provider,false);
  perform pg_temp.claim(cook);
  assert public.kitchen_apply(app) = provider; -- Reapply after rejection.
  perform pg_temp.claim(admin_id,'aal2');
  -- 325 replaced the one-press approval with a checked approval per service.
  if to_regprocedure('public.kitchen_admin_approve_service(uuid,text,jsonb)') is null then
    perform public.kitchen_admin_review(provider,true);
  else
    perform pg_temp.expect_error(format('select public.kitchen_admin_review(%L,true)',provider),'SERVICE_CHECKS_REQUIRED');
    perform public.kitchen_admin_approve_service(provider,service,'{"identity":true,"health_certificate":true,"payment":true,"terms":true}'::jsonb
      || jsonb_build_object('health_valid_until',current_date+300)) from unnest(array['meals','chef']) service;
  end if;
  perform pg_temp.claim(cook);
  -- The 303 fixture predates mandatory hours. In the full schema a chef
  -- must choose a schedule before the visits below are bookable.
  if to_regprocedure('public.kitchen_save_chef_hours(jsonb,jsonb,integer)') is not null then
    perform public.kitchen_save_chef_hours(
      to_jsonb(array_fill('[{"start":0,"end":1440}]'::jsonb,array[7])), '[]', 0);
  end if;
  assert public.kitchen_publish_batch(batch_data) = batch;
  assert public.kitchen_publish_batch(batch_data) = batch;
  perform pg_temp.expect_error(format('select public.kitchen_publish_batch(%L)', batch_data || '{"portions":7}'),'REQUEST_ID_CONFLICT');
  perform pg_temp.expect_error(format('select public.kitchen_request_meal(%L)',meal_data),'BATCH_UNAVAILABLE');

  perform pg_temp.claim(buyer);
  assert public.kitchen_request_meal(meal_data) = meal;
  assert public.kitchen_request_meal(meal_data) = meal;
  assert public.kitchen_catalog()->'batches' = before_catalog->'batches';
  select item into c from jsonb_array_elements(public.kitchen_my_bookings()) item where item->>'id'=meal::text;
  assert c->>'provider_name'='Kitchen test' and (c->>'total_egp')::numeric=151 and c->>'status'='requested';
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L)',meal,'confirm_meal'),'BOOKING_ACTION_FORBIDDEN');
  perform pg_temp.expect_error(format('select public.kitchen_request_meal(%L)',meal_data || '{"quantity":1}'),'REQUEST_ID_CONFLICT');
  perform pg_temp.claim(stranger);
  assert public.kitchen_my_bookings()='[]'::jsonb and public.kitchen_workspace()->'bookings'='[]'::jsonb;
  assert position('Private address' in public.kitchen_catalog()::text)=0;
  perform pg_temp.expect_error(format('select public.kitchen_request_meal(%L)',meal_data),'REQUEST_ID_CONFLICT');
  perform pg_temp.expect_error(format('select public.kitchen_request_meal(%L)',meal_data || jsonb_build_object('request_id',gen_random_uuid())),'INSUFFICIENT_PORTIONS');
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L)',meal,'cancel'),'BOOKING_NOT_FOUND');
  perform pg_temp.expect_error(format('select public.kitchen_close_batch(%L)',batch),'BATCH_NOT_FOUND');
  perform pg_temp.claim(cook);
  assert public.kitchen_workspace()->'bookings' @> jsonb_build_array(jsonb_build_object('id',meal,'location','Private address'));
  perform public.kitchen_booking_action(meal,'confirm_meal');
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L)',meal,'complete'),'INVALID_BOOKING_TRANSITION');
  perform pg_temp.claim(buyer);
  perform public.kitchen_booking_action(meal,'cancel');
  perform public.kitchen_booking_action(meal,'cancel');
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch,'portions_left',2));
  meal := gen_random_uuid();
  perform public.kitchen_request_meal(meal_data || jsonb_build_object('request_id',meal));
  perform pg_temp.claim(cook);
  perform public.kitchen_booking_action(meal,'decline');
  perform public.kitchen_close_batch(batch);
  assert public.kitchen_catalog()->'batches' = before_catalog->'batches';
  assert public.kitchen_workspace()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch,'closed',true,'portions_left',2));
  perform pg_temp.claim(buyer);
  perform pg_temp.expect_error(format('select public.kitchen_request_meal(%L)',meal_data || jsonb_build_object('request_id',gen_random_uuid())),'BATCH_UNAVAILABLE');

  chef_data := jsonb_build_object('provider_id',provider,'service_at',now()+interval '3 days','hours',2,
      'guests',4,'location','Private villa','contact_phone','+447700900123','details','Dinner');
  perform public.kitchen_request_chef(chef_data || jsonb_build_object('request_id',chef));
  perform public.kitchen_request_chef(chef_data || jsonb_build_object('request_id',overlap));
  perform public.kitchen_request_chef(chef_data || jsonb_build_object('request_id',adjacent,'service_at',now()+interval '3 days 2 hours'));
  perform pg_temp.claim(cook);
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L,0,%L)',chef,'quote','Dinner'),'INVALID_QUOTE');
  perform public.kitchen_booking_action(chef,'quote',1100,'Includes pantry and service');
  perform public.kitchen_booking_action(chef,'quote',1100,'Includes pantry and service');
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L,1200,%L)',chef,'quote','Changed'), 'INVALID_BOOKING_TRANSITION');
  perform public.kitchen_booking_action(overlap,'quote',1200,'Dinner');
  perform public.kitchen_booking_action(adjacent,'quote',1500,'Evening');
  perform pg_temp.claim(buyer);
  perform public.kitchen_booking_action(chef,'accept_quote');
  perform public.kitchen_booking_action(adjacent,'accept_quote');
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L)',overlap,'accept_quote'),'CHEF_TIME_UNAVAILABLE');
  perform public.kitchen_booking_action(chef,'cancel');
  perform public.kitchen_booking_action(overlap,'accept_quote');
  reset role;

  update private.kitchen_bookings set service_at=now()-interval '3 hours' where id in (overlap,adjacent);
  update private.kitchen_bookings set status='quoted' where id=adjacent;
  set local role authenticated;
  perform pg_temp.claim(buyer);
  assert public.kitchen_my_bookings() @> jsonb_build_array(jsonb_build_object('id',adjacent,'status','cancelled'));
  perform pg_temp.expect_error(format('select public.kitchen_booking_action(%L,%L)',adjacent,'accept_quote'),'INVALID_BOOKING_TRANSITION');
  perform pg_temp.claim(cook);
  perform public.kitchen_booking_action(overlap,'complete');
  assert public.kitchen_workspace()->'bookings' @> jsonb_build_array(jsonb_build_object('id',overlap,'status','completed'));
  reset role;
  update public.users set is_blocked=true where id=buyer;
  set local role authenticated;
  perform pg_temp.claim(buyer);
  perform pg_temp.expect_error(format('select public.kitchen_request_chef(%L)',chef_data || jsonb_build_object('request_id',gen_random_uuid())), 'USER_BLOCKED');
  reset role;
  delete from auth.users where id=cook;
  assert not exists(select 1 from private.kitchen_providers where owner_id=cook);
  set local role authenticated;
  perform pg_temp.claim(buyer);
  assert public.kitchen_my_bookings() @> jsonb_build_array(jsonb_build_object('id',overlap,'provider_name','Former kitchen','status','completed'));
  reset role;
  delete from auth.users where id=buyer;
  assert not exists(select 1 from private.kitchen_bookings where provider_id=provider);
end
$test$;
rollback;
