-- Run after scripts/staging-local-up.sh in disposable local Supabase only.
-- Exercise the public RPCs and real triggers together. All fixtures roll back.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$
begin
  if to_regclass('private.local_staging_migrations') is null
     or not exists (select from public.restaurants where slug = 'fixture-restaurant'
       and id = 'e2e00000-0000-4000-8000-000000000010')
     or exists (select from public.platform_settings
       where key in ('functions_base_url', 'ops_alert_webhook_url') and nullif(value #>> '{}', '') is not null)
  then raise exception 'Disposable staging and disabled transports are required'; end if;
end $$;

create function pg_temp.applicant(p_id uuid, p_aal text default 'aal1')
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub',p_id,'role','authenticated','aal',p_aal)::text, true);
$$;
grant execute on function pg_temp.applicant(uuid,text) to authenticated;

do $test$
declare
  owner_id uuid := gen_random_uuid();
  cook uuid := gen_random_uuid();
  chef uuid := gen_random_uuid();
  reviewer uuid := gen_random_uuid();
  restaurant uuid;
  rider uuid;
  chef_id uuid;
  cook_id uuid;
  chef_view jsonb;
  cook_view jsonb;
  catalog jsonb;
  receipt text := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
  seen jsonb := '{"identity":true,"health_certificate":true,"payment":true,"terms":true}'::jsonb
    || jsonb_build_object('health_valid_until',current_date+300);
  profile jsonb := '{"name":"Chef fixture","area":"Naama","bio":"Dinner","offers_meals":false,"offers_chef":true}';
  cook_profile jsonb := '{"name":"Cook fixture","area":"Hadaba","bio":"Lunch","offers_meals":true,"offers_chef":false}';
begin
  insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data)
    select uid, uid||'@example.invalid', now(), '{}', '{}' from unnest(array[owner_id,cook,chef,reviewer]) as uid;
  update public.users set role = 'admin' where id = reviewer;
  insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
    values(gen_random_uuid(),reviewer,'totp','verified',now(),now());

  -- A lost response must not cause a duplicate or overwrite the first request.
  set local role anon;
  assert public.submit_rider_application(receipt,'Fixture rider','٠١٠٠٠٠٠٠٠٠٠','naama','scooter',true) = 'new';
  assert public.submit_rider_application(receipt,'Lost response','01100000000','other','car',true) = 'new';
  assert public.get_rider_application_status(receipt) = 'new';
  assert public.get_rider_application_status(repeat('a',64)) is null;
  reset role;
  select id into strict rider from public.driver_applications
    where receipt_digest = sha256(convert_to(receipt,'UTF8')) and full_name = 'Fixture rider'
      and phone = '+201000000000' and provisioned_driver_id is null;

  -- An address suffices at application time. Completing the pin and payout
  -- steps must still leave the restaurant hidden until the team reviews it.
  set local role authenticated;
  perform pg_temp.applicant(owner_id);
  restaurant := public.apply_as_restaurant('مطعم تجريبي','','{egyptian}','01000000000',
    'Naama Street 12','naama',null,null,false,15,30,'','','','','','2026-07-24-merchant-v1');
  assert restaurant = public.apply_as_restaurant('Retry','','{egyptian}','01000000000',
    'Naama Street 12','naama',null,null,false,15,30,'','','','','','2026-07-24-merchant-v1');
  assert public.partner_onboarding_checklist(restaurant) @>
    '{"terms_accepted":true,"login_ready":true,"location_set":false,"payout_ready":false,"visible":false}';
  perform public.set_restaurant_location(restaurant,27.9133,34.3267);
  perform public.submit_partner_payout(restaurant,'Fixture owner','01000000000');
  assert public.partner_onboarding_checklist(restaurant) @>
    '{"location_set":true,"payout_ready":true,"visible":false}';
  begin
    perform public.approve_restaurant(restaurant,'approve');
    raise exception 'Restaurant owner approved their own application';
  exception when check_violation then assert sqlerrm = 'NOT_AUTHORIZED'; end;

  perform pg_temp.applicant(chef);
  chef_id := public.kitchen_apply(profile);
  assert public.kitchen_apply(profile) = chef_id;
  assert public.kitchen_workspace()->'provider'->>'status' = 'pending';
  assert not (public.kitchen_catalog()->'providers' @> jsonb_build_array(jsonb_build_object('id',chef_id)));
  begin
    perform public.kitchen_admin_approve_service(chef_id,'chef',seen);
    raise exception 'Chef approved their own application';
  exception when check_violation then assert sqlerrm = 'NOT_AUTHORIZED'; end;
  begin
    perform public.admin_review_rider_application(rider,'approved','Fixture evidence');
    raise exception 'Customer approved a rider';
  exception when check_violation then assert sqlerrm = 'NOT_AUTHORIZED'; end;
  perform pg_temp.applicant(cook);
  cook_id := public.kitchen_apply(cook_profile);
  assert cook_id <> chef_id and public.kitchen_apply(cook_profile) = cook_id;
  assert public.kitchen_workspace()->'provider'->>'id' = cook_id::text;

  -- Even an enrolled reviewer needs a second factor to decide.
  perform pg_temp.applicant(reviewer);
  begin
    perform public.kitchen_admin_approve_service(chef_id,'chef',seen);
    raise exception 'First-factor admin approved a chef';
  exception when check_violation then assert starts_with(sqlerrm,'MFA_REQUIRED'); end;
  perform pg_temp.applicant(reviewer,'aal2');
  assert public.kitchen_admin_applications() @> jsonb_build_array(
    jsonb_build_object('id',chef_id),jsonb_build_object('id',cook_id));
  begin
    perform public.approve_restaurant(restaurant,'approve');
    raise exception 'Restaurant published before document review';
  exception when check_violation then assert sqlerrm = 'KYC_INCOMPLETE'; end;
  assert exists (select from public.admin_rider_applications() where application_id = rider and public_state = 'new');
  perform public.admin_review_rider_application(rider,'needs_info');
  begin
    perform public.kitchen_admin_review(chef_id,true);
    raise exception 'One-press approval skipped the checks';
  exception when check_violation then assert sqlerrm = 'SERVICE_CHECKS_REQUIRED'; end;
  perform public.kitchen_admin_approve_service(chef_id,'chef',seen);
  perform public.kitchen_admin_approve_service(chef_id,'chef',seen);
  perform public.kitchen_admin_review(cook_id,false);
  perform pg_temp.applicant(chef);
  chef_view := public.kitchen_workspace();
  assert chef_view->'provider'->>'status' = 'approved';
  perform pg_temp.applicant(cook);
  cook_view := public.kitchen_workspace();
  assert cook_view->'provider'->>'status' = 'rejected';
  reset role;
  set local role anon;
  assert public.get_rider_application_status(receipt) = 'needs_info';
  catalog := public.kitchen_catalog();
  -- Approval without hours must not offer a private visit to a customer.
  assert catalog->'providers' @> jsonb_build_array(jsonb_build_object('id',chef_id,'offers_chef',false));
  assert not (catalog->'providers' @> jsonb_build_array(jsonb_build_object('id',cook_id)));
  reset role;

  assert exists (select from public.restaurants where id = restaurant and onboarding_status = 'submitted'
    and not is_open and not is_active);
  assert (select count(*) from public.merchant_staff where profile_id = owner_id) = 1;
  assert (select count(*) from private.kitchen_providers where kitchen_providers.owner_id in (cook,chef)) = 2;
  assert (select count(*) from public.push_messages where event = 'kitchen_application_reviewed'
    and recipient_user_ids = array[chef] and route = '/kitchens/provider') = 1;
  assert (select count(*) from public.push_messages where event = 'kitchen_application_reviewed'
    and recipient_user_ids = array[cook] and route = '/kitchens/provider') = 1;
  -- Neither the column name nor either private notice ID can reach clients.
  assert (select count(distinct review_notice_id) from private.kitchen_providers where id in (chef_id,cook_id)) = 2;
  assert not exists (
    select from private.kitchen_providers p cross join unnest(array[chef_view,cook_view,catalog]) as v(payload)
    where p.id in (chef_id,cook_id) and (strpos(v.payload::text,'review_notice_id') > 0
      or strpos(v.payload::text,p.review_notice_id::text) > 0));
  -- The feed combines repeated lines in the same transaction. Count hits
  -- so that duplicate notifications from a retry cannot pass unnoticed.
  assert exists (select from private.activity_feed where txid = txid_current() and page = '/onboarding/'
    and line like '%مطعم تجريبي%' and line like '%Restaurant added%' and hits = 1);
  assert (select count(*) from public.ops_alert_deliveries where created_at = now()
    and alert_text like '%New restaurant application: مطعم تجريبي%' and request_id is null) = 1;
  assert exists (select from private.activity_feed where txid = txid_current() and page = '/riders/'
    and urgent and line like 'New rider application%' and hits = 1);
  assert exists (select from private.activity_feed where txid = txid_current() and page = '/kitchen-providers/'
    and urgent and line like '%New home cook or chef%' and hits = 2);
  assert not exists (select from private.activity_feed where txid = txid_current() and
    (line like '%01000000000%' or line like '%Fixture rider%' or line like '%Naama Street 12%' or line like '%'||receipt||'%'));
end $test$;
rollback;
\echo PASS restaurant, rider, home cook and private chef application, review and alert checks
