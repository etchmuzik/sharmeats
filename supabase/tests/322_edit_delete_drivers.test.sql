-- Made-up people in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
\set keep_rider_fixture 1
\ir 310_rider_application_portal.test.sql

create function public.has_verified_mfa_factor(p uuid) returns boolean language sql stable as
  $$select coalesce(current_setting('test.factor',true),'')<>'none'$$;
create function public.auth_aal() returns text language sql stable as $$select coalesce(nullif(current_setting('test.aal',true),''),'aal2')$$;
alter table public.users drop constraint if exists users_login;
alter table public.users add constraint users_login foreign key(id) references auth.users(id) on delete cascade;
alter table public.orders add column user_id uuid, add column assigned_driver_id uuid references public.drivers(id) on delete set null;
-- Who may be offered an order is 296's test, not this one's.
alter table public.order_assignments disable trigger user;
create table public.delivery_jobs(assigned_driver_id uuid,requester_user_id uuid,completed_at timestamptz,cancelled_at timestamptz,returned_at timestamptz);
create table public.driver_cash_ledger(driver_id uuid,delta_egp int);
create table public.support_cases(customer_id uuid);
do $$ declare t text; begin
  foreach t in array array['public.delivery_proofs','public.driver_cash_entry_receipts','public.driver_cod_limit_events','public.driver_cod_overrides',
    'public.driver_earnings','public.driver_settlements','private.delivery_photo_reviews','private.delivery_trip_meter'] loop
    execute 'create table '||t||'(driver_id uuid)';
  end loop;
  foreach t in array array['public.support_messages','public.credit_ledger'] loop execute 'create table '||t||'(user_id uuid)'; end loop;
end $$;
create table private.kitchen_providers(owner_id uuid);
create table private.kitchen_bookings(customer_id uuid);
create table private.meal_groups(host_id uuid);
create table private.meal_requests(participant uuid);
\ir ../migrations/322_edit_delete_drivers.sql

create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    assert sqlerrm like p_error||'%', format('%s gave %s, not %s',p_sql,sqlerrm,p_error); return;
  end;
  raise exception '% was allowed',p_sql;
end $$;
-- One new driver with a login, as the dashboard makes them.
create function pg_temp.driver(p_n int) returns uuid language plpgsql as $$
declare login uuid:=('00000000-0000-0000-0000-0000000010'||lpad(p_n::text,2,'0'))::uuid;
begin
  insert into auth.users(id,email) values(login,'driver'||p_n||'@example.invalid');
  insert into public.users(id,role) values(login,'customer');
  return public.provision_driver(login,'Driver '||p_n,'010200000'||lpad(p_n::text,2,'0'),'scooter','OLD '||p_n);
end $$;

do $$ declare
  rider uuid:=current_setting('test.rider')::uuid; -- approved papers, from 310
  app uuid:=current_setting('test.app')::uuid;
  fresh uuid; login uuid; busy uuid; o uuid:=gen_random_uuid(); request uuid; r jsonb; f text;
begin
  foreach f in array array['admin_removed_partners(text)','admin_driver_delete_preview(uuid)','admin_delete_driver(uuid)','admin_restore_driver(uuid)',
    'admin_edit_driver(uuid,text,text,public.vehicle_type,text)','admin_edit_rider_application(uuid,text,text,text,public.vehicle_type)','admin_delete_rider_application(uuid)'] loop
    assert not has_function_privilege('anon','public.'||f,'execute'), f;
    assert has_function_privilege('authenticated','public.'||f,'execute'), f;
  end loop;
  assert not has_table_privilege('authenticated','private.admin_record_log','select');
  assert not has_table_privilege('authenticated','private.removed_partners','select');

  -- Only an admin, and only with the code.
  fresh:=pg_temp.driver(1);
  perform set_config('test.actor','00000000-0000-0000-0000-000000000002',true);
  perform pg_temp.fails(format('select public.admin_delete_driver(%L)',fresh),'NOT_AUTHORIZED');
  perform pg_temp.fails(format('select public.admin_edit_driver(%L,''Me'',''01020000001'',''car'','''')',fresh),'NOT_AUTHORIZED');
  perform pg_temp.fails('select public.admin_removed_partners(''driver'')','NOT_AUTHORIZED');
  perform set_config('test.actor','00000000-0000-0000-0000-000000000001',true);
  foreach f in array array['delete_driver(%L)','restore_driver(%L)','delete_rider_application(%L)'] loop
    perform set_config('test.aal','aal1',true);
    perform pg_temp.fails(format('select public.admin_'||f,fresh),'MFA_REQUIRED');
    perform set_config('test.aal','aal2',true); perform set_config('test.factor','none',true);
    perform pg_temp.fails(format('select public.admin_'||f,fresh),'MFA_REQUIRED');
    perform set_config('test.factor','',true);
  end loop;

  -- A new driver with no records is erased with the login, and can be added again.
  select profile_id into login from public.drivers where id=fresh;
  r:=public.admin_driver_delete_preview(fresh);
  assert not (r->>'live_job')::boolean and (r->>'cash_egp')::int=0 and not (r->>'keeps_records')::boolean, r::text;
  r:=public.admin_delete_driver(fresh);
  assert r='{"result":"deleted","login":"deleted"}', r::text;
  assert not exists(select from public.drivers where id=fresh) and not exists(select from auth.users where id=login)
    and not exists(select from public.users where id=login);
  fresh:=pg_temp.driver(1);
  -- A login that also ordered food stays, as a customer.
  select profile_id into login from public.drivers where id=fresh;
  insert into public.orders(id,status,user_id) values(gen_random_uuid(),'delivered',login);
  r:=public.admin_delete_driver(fresh);
  assert r='{"result":"deleted","login":"customer"}', r::text;
  assert (select role='customer' from public.users where id=login);
  perform pg_temp.fails(format('select public.admin_delete_driver(%L)',fresh),'DRIVER_NOT_FOUND');

  -- On an order, offered one, or holding cash: refused, and nothing changes.
  busy:=pg_temp.driver(2);
  insert into public.orders(id,status,assigned_driver_id) values(o,'ready',busy);
  insert into public.order_assignments(driver_id,order_id,status,offer_expires_at) values(busy,o,'offered',now()+interval '1 minute');
  perform pg_temp.fails(format('select public.admin_delete_driver(%L)',busy),'DRIVER_ON_JOB');
  update public.order_assignments set status='accepted' where driver_id=busy;
  perform pg_temp.fails(format('select public.admin_delete_driver(%L)',busy),'DRIVER_ON_JOB');
  update public.orders set status='delivered' where id=o;
  insert into public.driver_cash_ledger values(busy,250);
  perform pg_temp.fails(format('select public.admin_delete_driver(%L)',busy),'DRIVER_HOLDS_CASH');
  assert (select is_active from public.drivers where id=busy) and not private.is_removed('driver',busy);
  -- Cash handed in: hidden, with order, cash and login kept.
  insert into public.driver_cash_ledger values(busy,-250);
  r:=public.admin_delete_driver(busy);
  assert r='{"result":"hidden","login":"kept"}', r::text;
  assert public.admin_delete_driver(busy)=r; -- a repeated press
  assert (select count(*)=1 from private.admin_record_log where record_id=busy and action='hidden');
  assert (select not is_active and not is_verified and status='offline' from public.drivers where id=busy);
  assert (select assigned_driver_id=busy from public.orders where id=o) and (select count(*)=2 from public.driver_cash_ledger where driver_id=busy);
  assert exists(select from auth.users a join public.drivers d on d.profile_id=a.id where d.id=busy);
  assert (select array_agg(x)=array[busy] from public.admin_removed_partners('driver') x);
  perform pg_temp.fails(format('select public.admin_set_driver_state(%L,null,true)',busy),'DRIVER_REMOVED');
  perform pg_temp.fails(format('select public.admin_edit_driver(%L,''New name'',''01020000002'',''car'','''')',busy),'DRIVER_REMOVED');
  perform public.admin_restore_driver(busy);
  assert (select not is_active and not is_verified from public.drivers where id=busy) and not private.is_removed('driver',busy);
  perform public.admin_set_driver_state(busy,null,true);
  perform pg_temp.fails(format('select public.admin_restore_driver(%L)',busy),'DRIVER_NOT_FOUND');

  -- Identity papers alone are enough to keep a driver, and the papers stay.
  r:=public.admin_delete_driver(rider);
  assert r->>'result'='hidden' and (select count(*)=3 from public.kyc_documents where subject_id=rider);
  assert public.get_rider_application_status(repeat('a',64))='rejected';
  assert not exists(select from public.admin_rider_applications() where application_id=app);
  perform public.admin_restore_driver(rider);
  assert public.get_rider_application_status(repeat('a',64))='onboarding';

  -- Edit. A phone fix keeps the approval; what the papers show does not.
  perform public.admin_set_driver_state(rider,true,true);
  r:=public.admin_edit_driver(rider,' Fixture Rider ','٠١٠٠٠٠٠٠٠٠٩','motorbike','');
  assert r='{"changed":["phone"],"approval_removed":false}', r::text;
  assert (select phone='+201000000009' and is_verified from public.drivers where id=rider);
  assert public.admin_edit_driver(rider,'Fixture Rider','+201000000009','motorbike','')='{"changed":[],"approval_removed":false}';
  perform pg_temp.fails(format('select public.admin_edit_driver(%L,''Fixture Rider'',''01020000002'',''motorbike'','''')',rider),'RIDER_PHONE_EXISTS');
  perform pg_temp.fails(format('select public.admin_edit_driver(%L,''Fixture Rider'',''12'',''motorbike'','''')',rider),'INVALID_PHONE');
  perform pg_temp.fails(format('select public.admin_edit_driver(%L,''F'',''01000000009'',''motorbike'','''')',rider),'INVALID_NAME');
  o:=gen_random_uuid();
  insert into public.orders(id,status) values(o,'ready');
  insert into public.order_assignments(driver_id,order_id,status) values(rider,o,'accepted');
  perform pg_temp.fails(format('select public.admin_edit_driver(%L,''Fixture Rider'',''01000000009'',''motorbike'',''NEW 1'')',rider),'DRIVER_ON_JOB');
  assert public.admin_edit_driver(rider,'Fixture Rider','01000000008','motorbike','')->'changed'='["phone"]'; -- still reachable mid-delivery
  update public.orders set status='delivered' where id=o;
  update public.drivers set status='online' where id=rider;
  r:=public.admin_edit_driver(rider,'Fixture Rider','01000000008','car','NEW 1');
  assert r='{"changed":["vehicle","plate"],"approval_removed":true}', r::text;
  assert (select not is_verified and is_active and status='offline' from public.drivers where id=rider);
  perform public.admin_set_driver_state(rider,true,true); -- papers unchanged, so one press approves again
  assert (select fields=array['vehicle','plate'] from private.admin_record_log where record_id=rider order by id desc limit 1);

  -- Requests.
  perform pg_temp.fails(format('select public.admin_delete_rider_application(%L)',app),'APPLICATION_LINKED');
  perform pg_temp.fails(format('select public.admin_edit_rider_application(%L,''Other'',''01000000000'',''naama'',''car'')',app),'APPLICATION_LINKED');
  select id into request from public.driver_applications where full_name='Second';
  perform public.admin_review_rider_application(request,'approved','Saw the licence');
  r:=public.admin_edit_rider_application(request,'Second','+201000000000','other','motorbike');
  assert r='{"changed":["area"],"review_again":false}', r::text;
  r:=public.admin_edit_rider_application(request,'Second','01099999999','other','motorbike');
  assert r='{"changed":["phone"],"review_again":true}', r::text;
  assert (select status='contacted' and review_reference is null and phone='+201099999999' from public.driver_applications where id=request);
  assert public.get_rider_application_status(repeat('b',64))='contacted'; -- the private link still works
  perform pg_temp.fails(format('select public.admin_edit_rider_application(%L,''Second'',''01099999999'',''nowhere'',''car'')',request),'INVALID_AREA');
  perform public.admin_delete_rider_application(request);
  assert public.get_rider_application_status(repeat('b',64)) is null;
  perform pg_temp.fails(format('select public.admin_delete_rider_application(%L)',request),'APPLICATION_NOT_FOUND');
  -- A deleted driver's number on a new request can't be linked until restored.
  perform public.admin_delete_driver(busy);
  insert into public.driver_applications(full_name,phone,city,vehicle,status,review_reference) values('Back again','+201020000002','naama','scooter','approved','phone check') returning id into request;
  perform pg_temp.fails(format('select public.admin_link_rider_application(%L,%L)',request,busy),'DRIVER_REMOVED');
  perform public.admin_restore_driver(busy);
  perform public.admin_link_rider_application(request,busy);

  -- The log says who, what and when, and holds no personal details.
  assert not exists(select from private.admin_record_log where admin_id<>'00000000-0000-0000-0000-000000000001');
  assert not exists(select from private.admin_record_log l where (l.action,l.kind,l.fields)::text ~ '(010|Fixture|Second)');
end $$;
\echo Driver and request edit, delete, hide and restore rules passed.
rollback;
