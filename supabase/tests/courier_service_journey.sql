-- Courier (mig 318) end to end: book, offer, collect with cash, deliver with a
-- code, the failure paths, and what it must not change for food. Needs the full
-- schema, so it runs in .github/workflows/delivery-operations.yml after
-- scripts/staging-local-up.sh. Everything rolls back.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
begin;
set local timezone = 'Africa/Cairo';
create function pg_temp.ok(result boolean, explanation text) returns void
language plpgsql as $$ begin if result is distinct from true then raise exception 'FAIL: %', explanation; end if; end $$;
create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm not like p_error || '%' and sqlstate <> p_error then raise exception 'FAIL: % gave %, expected %', p_sql, sqlerrm, p_error; end if;
    return;
  end;
  raise exception 'FAIL: % was allowed, expected %', p_sql, p_error;
end $$;
create function pg_temp.sign_in(profile uuid, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', profile, 'role', 'authenticated', 'aal', aal)::text, true);
$$;
create function pg_temp.new_profile(kind app_role) returns uuid language plpgsql as $$
declare profile uuid := gen_random_uuid();
begin
  insert into auth.users(id, raw_user_meta_data, raw_app_meta_data, email, email_confirmed_at, is_anonymous)
    values (profile, '{}', '{}', profile || '@example.invalid', now(), false);
  update public.users set role = kind, display_name = 'Courier ' || kind::text where id = profile;
  return profile;
end $$;
select pg_temp.ok(exists(select from public.restaurants where slug = 'fixture-restaurant'), 'local staging fixture required');
\ir fixture_driver_documents.sql

select pg_temp.new_profile('admin') as admin, pg_temp.new_profile('customer') as sender, pg_temp.new_profile('customer') as stranger,
       pg_temp.new_profile('driver') as rider_profile, pg_temp.new_profile('driver') as other_profile \gset
insert into auth.mfa_factors(id, user_id, factor_type, status, created_at, updated_at)
  values (gen_random_uuid(), :'admin', 'totp', 'verified', now(), now());
insert into public.drivers(profile_id, name, phone, is_active, is_verified, status, last_ping_at, current_geo)
  values (:'rider_profile', 'Parcel rider', '+201000000001', true, true, 'online', now(), st_point(34.33, 27.91, 4326)) returning id as rider \gset
insert into public.drivers(profile_id, name, is_active, is_verified, status, last_ping_at, current_geo)
  values (:'other_profile', 'Food rider', true, true, 'online', now(), st_point(34.331, 27.911, 4326)) returning id as other \gset
select pg_temp.driver_documents(:'rider_profile', :'admin'), pg_temp.driver_documents(:'other_profile', :'admin');
select service_area_id as area from public.delivery_service_configs limit 1 \gset
-- The weekly statement must stay equal for food; keep it to compare at the end.
create temp table food_before as select * from private.driver_period((now() - interval '6 days')::date, now()::date);

-- ---------- OFF ----------
select pg_temp.ok((select launch_stage = 'disabled' and intake_state = 'closed' and not auto_offer
  from public.delivery_service_configs where service_area_id = :'area'), 'the migration leaves courier off');
select pg_temp.sign_in(:'sender');
select pg_temp.ok(public.courier_options() = '{"sign_in": false, "available": false}', 'nothing is offered while off');
create function pg_temp.quote(p_value int default 500, p_lat float default 27.93, p_cat text default 'documents') returns uuid language sql as $$
  select quote_id from public.quote_my_courier(27.91, 34.33, p_lat, 34.35, p_cat, 'small', p_value, false, gen_random_uuid()) $$;
select pg_temp.fails('select pg_temp.quote()', 'DELIVERY_NOT_AVAILABLE');
-- Off is off for everyone, even somebody already on the invited list.
savepoint off_for_all;
insert into public.delivery_customer_pilot_access (user_id, service_area_id, status, granted_by, reason) values (:'sender', :'area', 'active', :'admin', 'Off check');
insert into public.delivery_driver_pilot_access (driver_id, service_area_id, status, granted_by, reason) values (:'rider', :'area', 'active', :'admin', 'Off check');
select pg_temp.ok(public.courier_options() = '{"sign_in": false, "available": false}', 'an invited sender sees nothing while off');
select pg_temp.fails('select pg_temp.quote()', 'DELIVERY_NOT_AVAILABLE');
rollback to off_for_all;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.ok(public.courier_options() = '{"sign_in": false, "available": false}', 'a visitor sees nothing while off');
select pg_temp.sign_in(p) from unnest(array[:'rider_profile', :'other_profile']::uuid[]) p;
select pg_temp.ok(w -> 'offers' = '[]' and w -> 'job' = 'null' and not (w ->> 'allowed')::boolean and w -> 'week' ->> 'count' = '0', 'a rider sees nothing while off') from public.my_courier_work() w;
select private.courier_sweep();
select pg_temp.ok(not exists(select from public.delivery_jobs) and not exists(select from public.push_messages where event like 'courier%')
  and not exists(select from private.activity_feed where line ~* '(new parcel|DJ-)'), 'nothing is created, sent or posted while off');

-- ---------- THE OWNER'S RULES ----------
select pg_temp.ok((select b.n = 2 and b.cap = 1000 and v.status = 'approved' and v.terms_version = 'delivery-terms-v2'
    and (select array_agg(k order by k) from jsonb_object_keys(v.terms) k) = array['ar','de','en','it','ru']
    and (select count(distinct jsonb_array_length(value)) = 1 from jsonb_each(v.terms)) and v.terms -> 'en' ->> 7 like '%pay you back the value you entered, up to 1,000 EGP%'
    and p.base_fee_egp = 30 and p.included_distance_m = 2000 and p.per_started_km_egp = 8 and p.max_fee_egp = 300
    and p.driver_base_earning_egp = 25 and p.driver_per_started_km_egp = 6
  from public.delivery_service_configs c join public.delivery_parcel_policy_versions v on v.id = c.parcel_policy_version_id
  join public.delivery_pricing_versions p on p.id = c.pricing_version_id,
  lateral (select count(*) n, max(max_declared_value_egp) cap from public.delivery_parcel_bands where policy_version_id = v.id) b
  where c.service_area_id = :'area'), 'prices, the 1,000 limit and the terms are the ones the owner chose');
select pg_temp.sign_in(:'admin', 'aal2');
select pg_temp.fails('select public.admin_courier_board()', 'COURIER_ACCESS_REQUIRED');
insert into private.platform_operator_capabilities(user_id, capability, granted_by, reason)
  select :'admin', c, :'admin', 'Local rollback-only courier journey' from unnest(array['delivery_dispatch','delivery_config','delivery_access']) c;
select pg_temp.sign_in(:'admin', 'aal1');
select pg_temp.fails('select public.admin_courier_board()', 'MFA_REQUIRED');
select pg_temp.sign_in(:'admin', 'aal2');
select pg_temp.ok(public.admin_courier_board() -> 'service' ->> 'stage' = 'disabled', 'the team sees that it is off');

-- ---------- INVITED TESTERS ONLY ----------
select public.set_delivery_service_config(:'area', 'customer_private', 'open', 'Courier journey');
select pg_temp.sign_in(:'sender');
select pg_temp.fails('select pg_temp.quote()', 'DELIVERY_NOT_AVAILABLE');
update public.delivery_service_configs set launch_stage = 'public' where service_area_id = :'area';
savepoint unapproved_terms;
update public.delivery_parcel_policy_versions set terms_version = 'delivery-terms-v3-provisional' where status = 'approved';
select pg_temp.ok(public.courier_options() ->> 'available' = 'false', 'terms still marked provisional cannot open to the public');
rollback to unapproved_terms;
update public.delivery_service_configs set launch_stage = 'customer_private' where service_area_id = :'area';
select pg_temp.sign_in(:'admin', 'aal2');
select public.grant_delivery_pilot_access('customer', :'sender', :'area', 'Courier journey', now() + interval '1 day');
select public.grant_delivery_pilot_access('driver', :'rider', :'area', 'Courier journey', now() + interval '1 day');
select pg_temp.sign_in(:'sender');
select pg_temp.ok((o ->> 'available')::boolean and (o ->> 'rider_free')::boolean and o -> 'refused' ? 'cash' and not o -> 'categories' ? 'cash' and jsonb_array_length(o -> 'terms' -> 'ar') = 10,
  'an invited sender sees the form') from public.courier_options() o;
select pg_temp.sign_in(:'stranger');
select pg_temp.fails('select pg_temp.quote()', 'DELIVERY_NOT_AVAILABLE');

-- ---------- PRICE ----------
select pg_temp.sign_in(:'sender');
select pg_temp.fails('select pg_temp.quote(500, 30.05)', 'OUT_OF_SERVICE_AREA');
select pg_temp.fails('select pg_temp.quote(500, ''NaN'')', 'INVALID_COORDINATES');
select pg_temp.fails('select pg_temp.quote(1001)', 'DECLARED_VALUE_OUT_OF_BAND');
select pg_temp.ok(pg_temp.quote(1000) is not null, 'the limit itself is allowed');
select pg_temp.fails('select pg_temp.quote(500, 27.93, ''medicine'')', 'PARCEL_CATEGORY_NOT_ALLOWED');
select gen_random_uuid() as rq \gset
select quote_id as q, price_egp as price from public.quote_my_courier(27.91, 34.33, 27.93, 34.35, 'documents', 'small', 500, true, :'rq') \gset
select pg_temp.ok((select quote_id = :'q' and price_egp = :price from public.quote_my_courier(27.91, 34.33, 27.93, 34.35, 'documents', 'small', 500, true, :'rq')), 'a repeated quote is the same quote');
select pg_temp.ok((select :price = least(greatest(v.base_fee_egp + v.per_started_km_egp * ceil(greatest(0, q.billable_distance_m - v.included_distance_m) / 1000.0), v.min_fee_egp), v.max_fee_egp)
  from private.delivery_quotes q join public.delivery_pricing_versions v on v.id = q.pricing_version_id where q.id = :'q'), 'the price follows the price list');

-- ---------- BOOKING ----------
create function pg_temp.book(p_quote uuid, p_key uuid default gen_random_uuid(), p_terms boolean default true, p_phone text default '+20 100 000 0009') returns uuid language sql as $$
  select public.book_my_courier(p_quote, '{"name":"Sara","phone":"+201000000002","address":"Hadaba, building 4"}',
    jsonb_build_object('name','Omar','phone',p_phone,'address','Naama Bay, gate 2','notes','Call first'), 'Signed papers', p_terms, p_key) $$;
select pg_temp.fails(format('select pg_temp.book(%L, gen_random_uuid(), false)', :'q'), 'TERMS_REQUIRED');
select pg_temp.fails(format('select pg_temp.book(%L, gen_random_uuid(), true, ''12'')', :'q'), 'INVALID_CONTACT_PHONE');
select pg_temp.sign_in(:'stranger');
select pg_temp.fails(format('select pg_temp.book(%L)', :'q'), 'QUOTE_NOT_FOUND');
select pg_temp.sign_in(:'sender');
select pg_temp.book(:'q', :'rq') as job \gset
select pg_temp.ok(pg_temp.book(:'q', :'rq') = :'job', 'a repeated booking is one parcel');
select pg_temp.fails(format('select pg_temp.book(%L)', :'q'), 'QUOTE_ALREADY_CONSUMED');
select pg_temp.book(pg_temp.quote()) as second \gset
select pg_temp.fails('select pg_temp.book(pg_temp.quote())', 'TOO_MANY_OPEN_PARCELS');
select pg_temp.ok((select count(*) from private.activity_feed where line like '%New parcel%' and urgent) >= 1, 'the team is told at once');
select pg_temp.ok((select position('Omar'::bytea in contact_name_ciphertext) = 0 and phone_last4 = '0009'
  from private.delivery_job_endpoints where delivery_job_id = :'job' and contact_kind = 'dropoff'), 'contacts are stored encrypted');
create function pg_temp.mine(p uuid) returns jsonb language sql as $$ select public.my_courier_jobs(p) -> 0 $$;
select pg_temp.ok(m ->> 'status' = 'requested' and m ->> 'to_name' = 'Omar' and m -> 'detail' -> 'dropoff' ->> 'phone' = '+201000000009'
  and m -> 'detail' ->> 'delivery_code' ~ '^\d{4}$' and m -> 'detail' ->> 'pickup_code' is null and m -> 'detail' -> 'rider' = 'null', 'the sender sees the parcel')
  from pg_temp.mine(:'job') m;
select pg_temp.sign_in(:'stranger');
select pg_temp.ok(public.my_courier_jobs() = '[]' and public.my_courier_jobs(:'job') = '[]', 'nobody else sees it');
select pg_temp.sign_in(:'sender');
select pg_temp.fails('select public.anonymize_my_account()', 'ACTIVE_ORDER');

-- ---------- OFFER ----------
select pg_temp.sign_in(:'admin', 'aal2');
select pg_temp.fails(format('select public.admin_offer_courier(%L, %L, gen_random_uuid())', :'job', :'other'), 'DRIVER_NOT_ELIGIBLE');
select public.admin_offer_courier(:'job', :'rider', :'rq');
select public.admin_offer_courier(:'job', :'rider', :'rq');
select pg_temp.fails(format('select public.admin_offer_courier(%L, %L, gen_random_uuid())', :'second', :'rider'), 'DRIVER_NOT_ELIGIBLE');
select pg_temp.ok(not private.driver_slot_free(:'rider', null) and not exists(select from public.nearest_drivers(st_point(34.33, 27.91, 4326)::geography, 5000, 20) n where n.driver_id = :'rider'),
  'food dispatch skips a rider holding a parcel offer');
select pg_temp.sign_in(:'rider_profile');
select pg_temp.ok((w ->> 'allowed')::boolean and jsonb_array_length(w -> 'offers') = 1 and w -> 'job' = 'null' and w::text !~ 'Omar|Sara|Naama Bay', 'an offer shows no names or addresses') from public.my_courier_work() w;
select public.my_courier_work() -> 'offers' -> 0 ->> 'id' as offer \gset
select pg_temp.sign_in(:'other_profile');
select pg_temp.fails(format('select public.respond_courier_offer(%L, true)', :'offer'), 'NOT_YOUR_OFFER');
select pg_temp.ok(not (public.my_courier_work() ->> 'allowed')::boolean, 'a food-only rider has no parcel work');
select pg_temp.sign_in(:'rider_profile');
select public.respond_courier_offer(:'offer', true);
select public.respond_courier_offer(:'offer', true);
select pg_temp.ok((select status from public.drivers where id = :'rider') = 'on_job' and private.driver_has_live_job(:'rider'), 'the rider is busy');
select pg_temp.ok(w -> 'job' -> 'dropoff' ->> 'name' = 'Omar' and w::text !~ 'code', 'the rider sees contacts and no codes') from public.my_courier_work() w;

-- ---------- PICKUP, CASH, DELIVERY ----------
create function pg_temp.step(p_job uuid, p_step text, p_code text default null, p_cash int default null, p_reason text default null) returns jsonb language sql as $$
  select public.courier_rider_step(p_job, p_step, p_code, p_cash, p_reason) $$;
select pg_temp.fails(format('select pg_temp.step(%L, ''deliver'', ''0000'')', :'job'), 'STEP_NOT_AVAILABLE');
select pg_temp.fails(format('select pg_temp.step(%L, ''teleport'')', :'job'), 'STEP_NOT_AVAILABLE');
select pg_temp.step(:'job', 'arrived');
select pg_temp.sign_in(:'other_profile');
select pg_temp.fails(format('select pg_temp.step(%L, ''collect'')', :'job'), 'NOT_YOUR_PARCEL');
select pg_temp.sign_in(:'sender');
select m -> 'detail' ->> 'pickup_code' as pickup_code, m -> 'detail' ->> 'delivery_code' as delivery_code,
  pg_temp.ok(m -> 'detail' -> 'rider' ->> 'name' = 'Parcel rider' and m -> 'detail' -> 'rider' ->> 'lat' is not null, 'the sender can follow the rider')
  from pg_temp.mine(:'job') m \gset
select pg_temp.sign_in(:'rider_profile');
select pg_temp.fails(format('select pg_temp.step(%L, ''collect'', %L, %s)', :'job', :'pickup_code', :price - 1), 'CASH_AMOUNT_MISMATCH');
select pg_temp.ok(pg_temp.step(:'job', 'collect', case :'pickup_code' when '0000' then '0001' else '0000' end, :price) ->> 'error' = 'WRONG_CODE', 'a wrong code is refused');
select pg_temp.ok(pg_temp.step(:'job', 'collect', null, :price) ->> 'error' = 'WRONG_CODE', 'a missing code is refused');
select pg_temp.ok((pg_temp.step(:'job', 'collect', :'pickup_code', :price) ->> 'ok')::boolean, 'collected');
select pg_temp.ok((pg_temp.step(:'job', 'collect', :'pickup_code', :price) ->> 'ok')::boolean, 'a repeated collect is fine');
select pg_temp.ok((select count(*) = 1 and sum(delta_egp) = :price and bool_and(ref_order_id is null and reason = 'cod_collected') from public.driver_cash_ledger where driver_id = :'rider'), 'the cash is recorded once');
select pg_temp.sign_in(:'sender');
select pg_temp.fails(format('select public.cancel_delivery_job(%L, %s, ''changed_mind'', ''c1'')', :'job', (pg_temp.mine(:'job') ->> 'version')), 'TRANSITION_NOT_ALLOWED');
select pg_temp.sign_in(:'rider_profile');
select pg_temp.step(:'job', 'deliver', case :'delivery_code' when '0000' then '0001' else '0000' end) from generate_series(1, 5);
select pg_temp.ok(pg_temp.step(:'job', 'deliver', :'delivery_code') ->> 'error' = 'CODE_LOCKED', 'guessing locks the code');
select pg_temp.sign_in(:'admin', 'aal2');
select public.admin_courier_step(:'job', (select version from public.delivery_jobs where id = :'job'), 'reset_code', 'Called the receiver');
select pg_temp.sign_in(:'rider_profile');
select pg_temp.ok((pg_temp.step(:'job', 'deliver', :'delivery_code') ->> 'ok')::boolean, 'delivered');
select pg_temp.ok((select status from public.drivers where id = :'rider') = 'online' and private.driver_slot_free(:'rider', null), 'the rider is free again');
select pg_temp.ok((public.my_courier_work() -> 'week' ->> 'count')::int = 1, 'the rider sees what they earned');
select pg_temp.sign_in(:'sender');
select pg_temp.ok(m ->> 'status' = 'delivered' and m -> 'detail' -> 'rider' = 'null' and m -> 'detail' ->> 'delivery_code' is null, 'contact with the rider ends') from pg_temp.mine(:'job') m;
select pg_temp.ok((select array_agg(distinct event order by event) from public.push_messages where route = '/courier/' || :'job')
  = array['courier_accepted','courier_delivered','courier_offer','courier_picked_up'], 'each side is told once');
select pg_temp.ok(private.push_surface_matches('courier_offer', null, '/courier/' || :'job', :'rider_profile', 'driver')
  and not private.push_surface_matches('courier_offer', null, '/courier/' || :'job', :'rider_profile', 'customer')
  and private.push_surface_matches('courier_delivered', null, '/courier/' || :'job', :'sender', 'customer')
  and not private.push_surface_matches('courier_delivered', null, '/courier/' || :'job', :'stranger', 'customer'), 'messages reach the right app');

-- ---------- REFUSED OFFER, RETURN ----------
select pg_temp.sign_in(:'admin', 'aal2');
select public.admin_offer_courier(:'second', :'rider', gen_random_uuid());
select pg_temp.sign_in(:'rider_profile');
select public.respond_courier_offer((public.my_courier_work() -> 'offers' -> 0 ->> 'id')::uuid, false);
select pg_temp.ok((select status = 'requested' and assigned_driver_id is null from public.delivery_jobs where id = :'second'), 'a refused parcel waits again');
select pg_temp.sign_in(:'admin', 'aal2');
select public.admin_offer_courier(:'second', :'rider', gen_random_uuid());
-- An offer nobody answers comes back on its own.
update private.delivery_job_assignments set expires_at = clock_timestamp() - interval '1 second' where delivery_job_id = :'second' and status = 'offered' returning id as late \gset
select pg_temp.sign_in(:'rider_profile');
select pg_temp.fails(format('select public.respond_courier_offer(%L, true)', :'late'), 'OFFER_EXPIRED');
select private.courier_sweep();
select pg_temp.ok((select status from public.delivery_jobs where id = :'second') = 'requested'
  and (select status from private.delivery_job_assignments where id = :'late') = 'expired', 'an unanswered offer expires');
select pg_temp.sign_in(:'admin', 'aal2');
select public.admin_offer_courier(:'second', :'rider', gen_random_uuid());
select pg_temp.sign_in(:'rider_profile');
select public.respond_courier_offer((public.my_courier_work() -> 'offers' -> 0 ->> 'id')::uuid, true);
select pg_temp.step(:'second', 'arrived');
select private.delivery_decrypt(pickup_ciphertext) as p2, private.delivery_decrypt(return_ciphertext) as r2 from private.delivery_job_codes where delivery_job_id = :'second' \gset
select quoted_fee_egp as fee2 from public.delivery_jobs where id = :'second' \gset
select pg_temp.step(:'second', 'collect', :'p2', :fee2);
select pg_temp.fails(format('select pg_temp.step(%L, ''cannot_deliver'')', :'second'), 'REASON_REQUIRED');
select pg_temp.step(:'second', 'cannot_deliver', null, null, 'no_answer');
select pg_temp.ok(private.driver_has_live_job(:'rider'), 'a rider bringing a parcel back is still busy');
select pg_temp.sign_in(:'sender');
select pg_temp.ok(pg_temp.mine(:'second') -> 'detail' ->> 'return_code' = :'r2', 'the sender gets the return code');
select pg_temp.sign_in(:'rider_profile');
select pg_temp.ok((pg_temp.step(:'second', 'returned', :'r2') ->> 'ok')::boolean, 'returned');
select pg_temp.ok((select status from public.drivers where id = :'rider') = 'online', 'free after a return');

-- ---------- TEAM PATHS ----------
create function pg_temp.running(p_sender uuid, p_admin uuid, p_rider uuid, p_rider_profile uuid, p_collected boolean) returns uuid language plpgsql as $$
declare j uuid; begin
  perform pg_temp.sign_in(p_sender); j := pg_temp.book(pg_temp.quote());
  perform pg_temp.sign_in(p_admin, 'aal2'); perform public.admin_offer_courier(j, p_rider, gen_random_uuid());
  perform pg_temp.sign_in(p_rider_profile); perform public.respond_courier_offer((public.my_courier_work() -> 'offers' -> 0 ->> 'id')::uuid, true);
  if p_collected then
    perform pg_temp.step(j, 'arrived');
    perform pg_temp.step(j, 'collect', (select private.delivery_decrypt(pickup_ciphertext) from private.delivery_job_codes where delivery_job_id = j),
      (select quoted_fee_egp from public.delivery_jobs where id = j));
  end if;
  perform pg_temp.sign_in(p_admin, 'aal2');
  return j;
end $$;
create function pg_temp.team(p_job uuid, p_step text, p_want text) returns void language plpgsql as $$
begin
  perform public.admin_courier_step(p_job, (select version from public.delivery_jobs where id = p_job), p_step, 'Journey reason');
  perform pg_temp.ok((select status from public.delivery_jobs where id = p_job) = p_want, p_step || ' ends at ' || p_want);
end $$;
select pg_temp.running(:'sender', :'admin', :'rider', :'rider_profile', false) as j \gset
select pg_temp.fails(format('select public.admin_courier_step(%L, 1, ''cancel'', ''Journey reason'')', :'j'), 'STALE_JOB_STATE');
select pg_temp.fails(format('select pg_temp.team(%L, ''confirm_delivered'', ''x'')', :'j'), 'STEP_NOT_AVAILABLE');
select pg_temp.team(:'j', 'reopen', 'requested');
select pg_temp.ok((select status from public.drivers where id = :'rider') = 'online'
  and exists(select from public.push_messages where event = 'courier_cancelled_driver' and route = '/courier/' || :'j'), 'the rider is freed and told');
select pg_temp.team(:'j', 'cancel', 'cancelled');
select pg_temp.ok(exists(select from public.push_messages where event = 'courier_cancelled' and route = '/courier/' || :'j'), 'the sender is told');
select pg_temp.running(:'sender', :'admin', :'rider', :'rider_profile', false) as j \gset
select pg_temp.sign_in(:'sender');
select public.cancel_delivery_job(:'j', (pg_temp.mine(:'j') ->> 'version')::int, 'changed_mind', 'c1');
select pg_temp.ok((select status from public.drivers where id = :'rider') = 'online'
  and exists(select from public.push_messages where event = 'courier_cancelled_driver' and route = '/courier/' || :'j'), 'a sender can cancel before the rider arrives, and the rider is told');
select pg_temp.running(:'sender', :'admin', :'rider', :'rider_profile', true) as j \gset
select pg_temp.fails(format('select pg_temp.team(%L, ''cancel'', ''x'')', :'j'), 'STEP_NOT_AVAILABLE');
select pg_temp.team(:'j', 'confirm_delivered', 'delivered');
select pg_temp.running(:'sender', :'admin', :'rider', :'rider_profile', true) as j \gset
select pg_temp.team(:'j', 'send_back', 'returning');
select pg_temp.team(:'j', 'confirm_returned', 'returned');
select pg_temp.running(:'sender', :'admin', :'rider', :'rider_profile', true) as j \gset
select pg_temp.fails(format('select pg_temp.team(%L, ''paid_back'', ''x'')', :'j'), 'STEP_NOT_AVAILABLE');
select pg_temp.team(:'j', 'lost', 'lost');
select pg_temp.team(:'j', 'paid_back', 'lost'), pg_temp.team(:'j', 'paid_back', 'lost');
select pg_temp.ok((select count(*) = 1 and min(e.metadata ->> 'amount_egp') = min(d.declared_value_egp::text) from public.delivery_job_events e
  join public.delivery_jobs d on d.id = e.delivery_job_id where e.delivery_job_id = :'j' and e.event_type = 'paid_back')
  and (select (x ->> 'paid_back')::boolean from jsonb_array_elements(public.admin_courier_board() -> 'jobs') x where x ->> 'id' = :'j'), 'a lost parcel is paid back once, at its declared value');
select pg_temp.ok((select status from public.drivers where id = :'rider') = 'online' and not private.driver_has_live_job(:'rider'), 'a closed problem frees the rider');
select pg_temp.running(:'sender', :'admin', :'rider', :'rider_profile', true) as j \gset
select pg_temp.team(:'j', 'send_back', 'returning');
select pg_temp.team(:'j', 'damaged', 'damaged');
select pg_temp.ok(jsonb_array_length(public.admin_courier_board() -> 'jobs') >= 7, 'the team sees every parcel');

-- ---------- SENDER CANCELS, NOBODY COMES, AUTOMATIC OFFERS ----------
select pg_temp.sign_in(:'sender');
select pg_temp.book(pg_temp.quote()) as j \gset
select public.cancel_delivery_job(:'j', (pg_temp.mine(:'j') ->> 'version')::int, 'changed_mind', 'c2');
select pg_temp.ok(pg_temp.mine(:'j') ->> 'status' = 'cancelled' and not exists(select from public.push_messages where event = 'courier_cancelled' and route = '/courier/' || :'j'), 'a sender who cancels is not told so');
select pg_temp.book(pg_temp.quote()) as j \gset
update public.delivery_jobs set requested_at = now() - interval '2 hours' where id = :'j';
select private.courier_sweep();
select pg_temp.ok(pg_temp.mine(:'j') ->> 'status' = 'cancelled', 'a parcel nobody takes is closed');
select pg_temp.sign_in(:'admin', 'aal2');
select pg_temp.fails(format('select public.admin_set_courier_prices(%L, 40, 2000, 10, 40, 300, 30, 7, true, '''')', :'area'), 'REASON_REQUIRED');
select public.admin_set_courier_prices(:'area', 40, 2000, 10, 40, 300, 30, 7, true, 'Journey prices');
select pg_temp.ok((select count(*) = 1 and min(base_fee_egp) = 40 from public.delivery_pricing_versions where service_area_id = :'area' and status = 'active'), 'one active price list');
select pg_temp.sign_in(:'sender');
select pg_temp.book(pg_temp.quote()) as j \gset
select pg_temp.ok((pg_temp.mine(:'j') ->> 'fee_egp')::int >= 40, 'new parcels use the new price');
select private.courier_sweep();
select pg_temp.ok((select driver_id from private.delivery_job_assignments where delivery_job_id = :'j' and status = 'offered') = :'rider', 'the nearest allowed rider is asked');
select pg_temp.sign_in(:'rider_profile');
select public.respond_courier_offer((public.my_courier_work() -> 'offers' -> 0 ->> 'id')::uuid, false);
select private.courier_sweep();
select pg_temp.ok((select status from public.delivery_jobs where id = :'j') = 'requested', 'a rider who said no is not asked again');
select pg_temp.sign_in(:'sender');
select public.cancel_delivery_job(:'j', (pg_temp.mine(:'j') ->> 'version')::int, 'changed_mind', 'c3');

-- ---------- MONEY, FOOD UNCHANGED ----------
select pg_temp.ok((select sum(earning_egp) from private.courier_earnings where driver_id = :'rider')
  = (select sum(quoted_driver_earning_egp) from public.delivery_jobs where assigned_driver_id = :'rider' and status in ('delivered','returned')), 'riders earn on delivered and returned parcels only');
select pg_temp.ok(not exists((select * from food_before) except (select p.* from private.driver_period((now() - interval '6 days')::date, now()::date) p where p.driver_id <> :'rider')), 'food statements are unchanged');
select pg_temp.sign_in(:'admin', 'aal2');
select pg_temp.ok(public.delivery_cash_report(now() - interval '1 day', now() + interval '1 day', null, :'rider')::text like '%Parcel DJ-%', 'the cash report shows parcels');

-- ---------- PRIVACY ----------
select pg_temp.sign_in(:'sender');
select public.anonymize_my_account();
delete from auth.users where id = :'sender';
select pg_temp.ok((select count(*) > 0 and bool_and(requester_user_id is null) from public.delivery_jobs where requester_scope_key = :'sender'), 'the account can be deleted and the money record stays');
select pg_temp.ok((select bool_and(e.point is null and e.address_ciphertext is null and e.phone_last4 is null and e.redacted_at is not null)
  from private.delivery_job_endpoints e join public.delivery_jobs j on j.id = e.delivery_job_id where j.requester_scope_key = :'sender'), 'contacts go with the account');
insert into public.delivery_jobs select (jsonb_populate_record(j, jsonb_build_object('id', gen_random_uuid(), 'public_reference', 'DJ-OLD001', 'quote_id', gen_random_uuid(),
  'requester_kind', 'internal', 'internal_reason', 'journey', 'payment_method', 'internal', 'zero_fee_reason', 'journey', 'requester_user_id', null, 'idempotency_key', gen_random_uuid(), 'updated_at', now() - interval '91 days'))).*
  from public.delivery_jobs j where j.status = 'delivered' limit 1 returning id as old \gset
insert into private.delivery_job_endpoints (delivery_job_id, contact_kind, point, address_ciphertext) values (:'old', 'pickup', st_point(34.33, 27.91, 4326), 'x');
select private.courier_redact();
select pg_temp.ok((select point is null and address_ciphertext is null from private.delivery_job_endpoints where delivery_job_id = :'old'), 'contacts go after 90 days');
select pg_temp.ok(not exists(select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where (p.proname like '%courier%' and p.proname <> 'courier_options' and has_function_privilege('anon', p.oid, 'execute'))
     or (n.nspname = 'private' and p.proname like '%courier%' and has_function_privilege('authenticated', p.oid, 'execute'))), 'no courier call is open to visitors');
insert into public.delivery_parcel_policy_versions select (jsonb_populate_record(v, jsonb_build_object('id', gen_random_uuid(), 'terms_version', 'delivery-terms-v3'))).*
  from public.delivery_parcel_policy_versions v where v.status = 'approved' limit 1 returning id as policy \gset
update public.delivery_service_configs set launch_stage = 'public', parcel_policy_version_id = :'policy' where service_area_id = :'area';
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.ok(public.courier_options() = '{"sign_in": true, "available": false}', 'a visitor is asked to sign in once it is public');
select pg_temp.ok(not has_table_privilege('authenticated', 'private.delivery_job_codes', 'select') and not has_table_privilege('authenticated', 'private.delivery_job_assignments', 'select'), 'codes are not readable');
rollback;
\echo courier journey passed
