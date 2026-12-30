-- Made-up people in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture 1
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
alter table auth.users add column is_anonymous boolean default false;
alter table public.users add column phone text;
\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/303_kitchen_meal_limits_and_contact.sql
\ir ../migrations/304_blocked_kitchen_workspace.sql
\ir ../migrations/307_chef_hours.sql
\ir ../migrations/308_chef_catalog_hours.sql
-- 322's own test covers this check; here it only has to be the one that is asked.
create function private.require_admin_with_code() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  if not public.has_verified_mfa_factor(auth.uid()) or coalesce(public.auth_aal(),'') <> 'aal2' then
    raise exception 'MFA_REQUIRED' using errcode='23514'; end if;
end $$;
revoke all on function private.require_admin_with_code() from public, anon, authenticated;
insert into auth.users(id,is_anonymous) values('00000000-0000-0000-0000-000000003250',false);
insert into public.users(id,role) values('00000000-0000-0000-0000-000000003250','customer') on conflict do nothing;
insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
  values('00000000-0000-0000-0000-000000003251','00000000-0000-0000-0000-000000003250','Approved before','Hadaba','',true,false,'approved');
\ir ../migrations/325_cook_chef_lock.sql

begin;
set local plpgsql.check_asserts = on;
create function pg_temp.claim(p_uid uuid, p_aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub',p_uid,'role','authenticated','aal',p_aal)::text, true)::text;
$$;
create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if starts_with(sqlerrm,p_error) then return; end if;
    raise exception '% gave %, not %', p_sql, sqlerrm, p_error;
  end;
  raise exception '% was allowed', p_sql;
end $$;
create function pg_temp.approve(p_id uuid, p_service text, p_change jsonb default '{}') returns text language sql as $$
  select format('select public.kitchen_admin_approve_service(%L,%L,%L)',p_id,p_service,
    jsonb_build_object('identity',true,'health_certificate',true,'payment',true,'terms',true,'health_valid_until',current_date+300)||p_change)
$$;
grant execute on all functions in schema pg_temp to authenticated;

do $test$
declare
  cook uuid:=gen_random_uuid(); chef uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); boss uuid:=gen_random_uuid();
  both_ways uuid; other uuid; batch uuid:=gen_random_uuid(); meal uuid:=gen_random_uuid(); waiting uuid:=gen_random_uuid();
  job uuid:=gen_random_uuid(); job2 uuid:=gen_random_uuid(); last_day uuid:=gen_random_uuid(); last_visit uuid:=gen_random_uuid();
  form jsonb:='{"name":"Lock test","area":"Hadaba","bio":"Cook","offers_meals":true,"offers_chef":true}';
  batch_data jsonb; meal_data jsonb; chef_data jsonb; hours text; missing text; row jsonb;
begin
  insert into auth.users(id,is_anonymous) values(cook,false),(chef,false),(buyer,false),(boss,false);
  insert into public.users(id,role) select u,'customer' from unnest(array[cook,chef,buyer,boss]) u on conflict do nothing;
  update public.users set role='admin' where id=boss;
  update public.users set phone='+447700900001' where id=cook;
  insert into auth.mfa_factors(id,user_id,status) values(gen_random_uuid(),boss,'verified');
  batch_data:=jsonb_build_object('request_id',batch,'title','Test meal','description','Test','allergens','Eggs','price_egp',75,
    'portions',6,'max_per_customer',4,'cutoff_at',now()+interval '1 day','ready_at',now()+interval '2 days');
  hours:=format('select public.kitchen_save_chef_hours(%L,%L,0)',to_jsonb(array_fill('[{"start":0,"end":1440}]'::jsonb,array[7])),'[]');

  -- Someone approved before these checks existed goes back to review and off the list.
  assert (select status='pending' and requested_meals and not requested_chef from private.kitchen_providers where name='Approved before');
  assert not has_table_privilege('authenticated','private.kitchen_service_reviews','select');
  foreach missing in array array['kitchen_admin_approve_service(uuid,text,jsonb)','kitchen_admin_pause_service(uuid,text,text)',
    'kitchen_admin_review(uuid,boolean)','kitchen_admin_applications()'] loop
    assert not has_function_privilege('anon','public.'||missing,'execute'), missing;
    assert has_function_privilege('authenticated','public.'||missing,'execute'), missing;
  end loop;
  assert not has_function_privilege('authenticated','private.apply_kitchen_reviews(uuid)','execute');

  set local role authenticated;
  perform pg_temp.claim(cook); both_ways:=public.kitchen_apply(form);
  perform pg_temp.claim(chef); other:=public.kitchen_apply(form||'{"name":"Other way"}');
  assert public.kitchen_catalog()->'providers'='[]'::jsonb;
  -- Applicants can't approve themselves, and an admin needs the code.
  perform pg_temp.fails(pg_temp.approve(other,'chef'),'NOT_AUTHORIZED');
  perform pg_temp.fails(format('select public.kitchen_admin_pause_service(%L,%L,%L)',other,'chef','Not allowed'),'NOT_AUTHORIZED');
  perform pg_temp.claim(boss);
  perform pg_temp.fails(pg_temp.approve(both_ways,'chef'),'MFA_REQUIRED');
  perform pg_temp.fails('select public.kitchen_admin_applications()','MFA_REQUIRED');
  perform pg_temp.claim(boss,'aal2');
  -- The old single approval, and every missing check, is refused.
  perform pg_temp.fails(format('select public.kitchen_admin_review(%L,true)',both_ways),'SERVICE_CHECKS_REQUIRED');
  foreach missing in array array['identity','health_certificate','payment','terms'] loop
    perform pg_temp.fails(pg_temp.approve(both_ways,'chef',jsonb_build_object(missing,false)),'SERVICE_CHECKS_REQUIRED');
    perform pg_temp.fails(pg_temp.approve(both_ways,'chef',jsonb_build_object(missing,null)),'SERVICE_CHECKS_REQUIRED');
  end loop;
  perform pg_temp.fails(format('select public.kitchen_admin_approve_service(%L,%L,null)',both_ways,'chef'),'SERVICE_CHECKS_REQUIRED');
  foreach missing in array array['','soon','infinity',(current_date-1)::text,((now() at time zone 'Africa/Cairo')::date)::text] loop
    perform pg_temp.fails(pg_temp.approve(both_ways,'chef',jsonb_build_object('health_valid_until',missing)),'HEALTH_CERTIFICATE_EXPIRED');
  end loop;
  perform pg_temp.fails(pg_temp.approve(both_ways,'chef','{"health_valid_until":null}'),'HEALTH_CERTIFICATE_EXPIRED');
  perform pg_temp.fails(pg_temp.approve(both_ways,'catering'),'SERVICE_NOT_REQUESTED');
  perform pg_temp.fails(pg_temp.approve('00000000-0000-0000-0000-000000003251','chef'),'SERVICE_NOT_REQUESTED');
  assert public.kitchen_catalog()->'providers'='[]'::jsonb;

  -- Chef approved, meals not: hours open, no meal can be published.
  perform pg_temp.claim(boss,'aal2'); execute pg_temp.approve(both_ways,'chef');
  perform pg_temp.claim(cook);
  execute hours;
  perform pg_temp.fails(format('select public.kitchen_publish_batch(%L)',batch_data),'APPROVED_MEAL_PROVIDER_REQUIRED');
  assert public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',both_ways,'offers_chef',true,'offers_meals',false));
  assert public.kitchen_apply(form)=both_ways; -- a repeated send changes nothing
  -- And the reverse.
  perform pg_temp.claim(boss,'aal2'); execute pg_temp.approve(other,'meals');
  perform pg_temp.claim(chef);
  perform public.kitchen_publish_batch(batch_data||jsonb_build_object('request_id',gen_random_uuid()));
  perform pg_temp.fails(hours,'CHEF_UNAVAILABLE');
  assert public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',other,'offers_chef',false,'offers_meals',true));

  -- The second service joins without touching the first.
  perform pg_temp.claim(boss,'aal2'); execute pg_temp.approve(both_ways,'meals');
  select a into row from jsonb_array_elements(public.kitchen_admin_applications()) a where a->>'id'=both_ways::text;
  assert row->>'phone'='+447700900001' and row->'blocked'='false'
    and row->'services' @> '[{"service":"meals","state":"live","upcoming":0},{"service":"chef","state":"live"}]', row::text;
  perform pg_temp.claim(cook); perform public.kitchen_publish_batch(batch_data);
  perform pg_temp.claim(buyer);
  meal_data:=jsonb_build_object('batch_id',batch,'quantity',1,'location','Test place','contact_phone','+447700900123','details','');
  chef_data:=jsonb_build_object('provider_id',both_ways,'service_at',date_trunc('day',now())+interval '3 days 12 hours','hours',2,'guests',4,
    'location','Test place','contact_phone','+447700900123','details','Dinner');
  perform public.kitchen_request_meal(meal_data||jsonb_build_object('request_id',meal));
  perform public.kitchen_request_meal(meal_data||jsonb_build_object('request_id',waiting));
  perform public.kitchen_request_chef(chef_data||jsonb_build_object('request_id',job));
  perform pg_temp.claim(cook);
  perform public.kitchen_booking_action(meal,'confirm_meal');

  -- Pausing meals needs a reason, stops new and waiting meals, and leaves chef work alone.
  perform pg_temp.claim(boss,'aal2');
  perform pg_temp.fails(format('select public.kitchen_admin_pause_service(%L,%L,%L)',both_ways,'meals','  no  '),'REASON_REQUIRED');
  perform public.kitchen_admin_pause_service(both_ways,'meals','Certificate not renewed');
  perform pg_temp.fails(format('select public.kitchen_admin_pause_service(%L,%L,%L)',both_ways,'meals','Certificate not renewed'),'SERVICE_NOT_LIVE');
  select a into row from jsonb_array_elements(public.kitchen_admin_applications()) a where a->>'id'=both_ways::text;
  assert row->'services' @> '[{"service":"meals","state":"paused","pause_reason":"Certificate not renewed","upcoming":1},{"service":"chef","state":"live"}]', row::text;
  perform pg_temp.fails(format('select public.kitchen_admin_review(%L,false)',both_ways),'NO_PENDING_APPLICATION');
  perform pg_temp.claim(buyer);
  assert public.kitchen_catalog()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch)) is false;
  perform pg_temp.fails(format('select public.kitchen_request_meal(%L)',meal_data||jsonb_build_object('request_id',gen_random_uuid())),'BATCH_UNAVAILABLE');
  perform public.kitchen_request_chef(chef_data||jsonb_build_object('request_id',job2,'service_at',date_trunc('day',now())+interval '4 days 12 hours'));
  perform pg_temp.claim(cook);
  perform pg_temp.fails(format('select public.kitchen_booking_action(%L,%L)',waiting,'confirm_meal'),'SERVICE_PAUSED');
  perform pg_temp.fails(format('select public.kitchen_publish_batch(%L)',batch_data||jsonb_build_object('request_id',gen_random_uuid())),'APPROVED_MEAL_PROVIDER_REQUIRED');
  perform public.kitchen_booking_action(waiting,'decline');
  perform public.kitchen_booking_action(job,'quote',900,'Dinner for four');
  perform pg_temp.claim(buyer); perform public.kitchen_booking_action(job,'accept_quote');
  reset role;
  -- A meal already agreed can still be finished.
  update private.kitchen_bookings set service_at=now()-interval '1 hour' where id=meal;
  set local role authenticated;
  perform pg_temp.claim(cook); perform public.kitchen_booking_action(meal,'complete');

  -- With both paused, nothing is on offer; approving again brings back just that one.
  perform pg_temp.claim(boss,'aal2');
  perform public.kitchen_admin_pause_service(both_ways,'chef','Customer complaint');
  assert not public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',both_ways));
  perform pg_temp.fails(format('select public.kitchen_admin_review(%L,false)',both_ways),'NO_PENDING_APPLICATION');
  perform pg_temp.claim(cook);
  perform pg_temp.fails(format('select public.kitchen_booking_action(%L,%L,700,%L)',job2,'quote','Lunch'),'SERVICE_PAUSED');
  -- They still see what they agreed to: the app shows bookings only while approved.
  assert public.kitchen_workspace()->'provider' @> '{"status":"approved","offers_meals":false,"offers_chef":false}';
  assert public.kitchen_workspace()->'bookings' @> jsonb_build_array(jsonb_build_object('id',job,'status','confirmed'));
  assert public.kitchen_apply(form)=both_ways;
  perform pg_temp.claim(boss,'aal2'); execute pg_temp.approve(both_ways,'meals');
  assert public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',both_ways,'offers_meals',true,'offers_chef',false));

  -- A certificate counts on its last day in Cairo. From the next day nothing new
  -- starts, with no job or person needed, and agreed bookings stay.
  perform pg_temp.claim(boss,'aal2'); execute pg_temp.approve(both_ways,'chef');
  perform pg_temp.claim(buyer);
  for late in 0..1 loop
    reset role;
    update private.kitchen_service_reviews set health_valid_until=(now() at time zone 'Africa/Cairo')::date-late where provider_id=both_ways;
    set local role authenticated;
    perform pg_temp.claim(buyer);
    if late=0 then
      assert public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',both_ways,'offers_meals',true,'offers_chef',true));
      assert public.kitchen_catalog()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch));
      perform public.kitchen_request_meal(meal_data||jsonb_build_object('request_id',last_day));
      perform public.kitchen_request_chef(chef_data||jsonb_build_object('request_id',last_visit,'service_at',date_trunc('day',now())+interval '5 days 12 hours'));
      perform pg_temp.claim(cook);
      perform public.kitchen_booking_action(last_visit,'quote',800,'Dinner');
    else
      assert not public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',both_ways));
      assert not public.kitchen_catalog()->'batches' @> jsonb_build_array(jsonb_build_object('id',batch));
      perform pg_temp.fails(format('select public.kitchen_request_meal(%L)',meal_data||jsonb_build_object('request_id',gen_random_uuid())),'SERVICE_PAUSED');
      perform pg_temp.fails(format('select public.kitchen_request_chef(%L)',chef_data||jsonb_build_object('request_id',gen_random_uuid(),'service_at',date_trunc('day',now())+interval '6 days 12 hours')),'SERVICE_PAUSED');
      perform pg_temp.fails(format('select public.kitchen_booking_action(%L,%L)',last_visit,'accept_quote'),'SERVICE_PAUSED');
      perform pg_temp.claim(cook);
      perform pg_temp.fails(format('select public.kitchen_booking_action(%L,%L)',last_day,'confirm_meal'),'SERVICE_PAUSED');
      perform pg_temp.fails(format('select public.kitchen_publish_batch(%L)',batch_data||jsonb_build_object('request_id',gen_random_uuid())),'SERVICE_PAUSED');
      perform pg_temp.fails(replace(replace(hours,'1440','600'),',0)',',1)'),'SERVICE_PAUSED');
      assert public.kitchen_workspace()->'provider' @> '{"status":"approved","offers_meals":false,"offers_chef":false}';
      assert public.kitchen_workspace()->'bookings' @> jsonb_build_array(jsonb_build_object('id',job,'status','confirmed'));
      perform public.kitchen_booking_action(last_day,'decline');
    end if;
  end loop;
  -- A new certificate brings the service back.
  perform pg_temp.claim(boss,'aal2'); execute pg_temp.approve(both_ways,'chef');
  assert public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',both_ways,'offers_meals',false,'offers_chef',true));

  -- Sent back, corrected and sent again. The correction may ask for fewer services.
  perform public.kitchen_admin_review('00000000-0000-0000-0000-000000003251',false);
  perform pg_temp.fails(pg_temp.approve('00000000-0000-0000-0000-000000003251','meals'),'NO_OPEN_APPLICATION');
  perform pg_temp.claim('00000000-0000-0000-0000-000000003250');
  assert public.kitchen_apply(form||'{"name":"Corrected","offers_meals":false}')='00000000-0000-0000-0000-000000003251';
  perform pg_temp.fails(format('select public.kitchen_apply(%L)',form||'{"name":"Changed again"}'),'APPLICATION_ALREADY_EXISTS');
  perform pg_temp.claim(boss,'aal2');
  perform pg_temp.fails(pg_temp.approve('00000000-0000-0000-0000-000000003251','meals'),'SERVICE_NOT_REQUESTED');
  execute pg_temp.approve('00000000-0000-0000-0000-000000003251','chef');

  -- A blocked person can't be approved.
  reset role;
  update public.users set is_blocked=true where id=chef;
  set local role authenticated;
  perform pg_temp.claim(boss,'aal2');
  perform pg_temp.fails(pg_temp.approve(other,'chef'),'NO_OPEN_APPLICATION');
  assert exists(select from jsonb_array_elements(public.kitchen_admin_applications()) a where a->>'id'=other::text and a->'blocked'='true');
  reset role;
end $test$;
rollback;

-- Someone fully paused goes back to review when this is undone.
update private.kitchen_providers set status='approved',offers_meals=false where id='00000000-0000-0000-0000-000000003251';
-- The undo leaves the old approval, and nobody live without checks.
\ir ../../scripts/rollback-325-cook-chef-lock.sql
do $$ begin
  assert to_regclass('private.kitchen_service_reviews') is null
    and to_regprocedure('public.kitchen_admin_approve_service(uuid,text,jsonb)') is null
    and not exists(select from pg_attribute where attrelid='private.kitchen_providers'::regclass and attname='requested_meals' and not attisdropped)
    and (select status='pending' and offers_meals from private.kitchen_providers)
    and pg_get_functiondef('public.kitchen_catalog()'::regprocedure) not similar to '%(p.offers_meals or p.offers_chef|kitchen_service_live)%';
end $$;
\echo 'PASS 325 cook and chef lock'
