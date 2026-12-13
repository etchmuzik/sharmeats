-- Run via scripts/test-delivery-operations.sh against a disposable, seeded local stack.
-- One transaction keeps all records and pg_net requests out of other sessions.
\set ON_ERROR_STOP on
begin;
set local timezone = 'Africa/Cairo';
create function pg_temp.check_result(ok boolean, explanation text) returns void
language plpgsql as $$ begin if ok is distinct from true then raise exception '%', explanation; end if; end $$;
select pg_temp.check_result(exists(select from public.restaurants where slug='fixture-restaurant'
  and id='e2e00000-0000-4000-8000-000000000010'), 'Local staging fixture required');

create function pg_temp.sign_in(profile uuid, aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',json_build_object('sub',profile,'role','authenticated','aal',aal)::text,true);
$$;
create function pg_temp.new_profile(kind app_role) returns uuid language plpgsql as $$
declare profile uuid := gen_random_uuid();
begin
  insert into auth.users(id, raw_user_meta_data,raw_app_meta_data,email,email_confirmed_at)
    values(profile,'{}','{}',profile||'@example.invalid',now());
  update public.users set role=kind, display_name='Journey '||kind::text where id=profile;
  return profile;
end $$;
select pg_temp.new_profile('admin') as admin, pg_temp.new_profile('dispatcher') as dispatcher,
       pg_temp.new_profile('driver') as first_profile, pg_temp.new_profile('driver') as last_profile \gset
insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
values(gen_random_uuid(),:'admin','totp','verified',now(),now()),
      (gen_random_uuid(),:'dispatcher','totp','verified',now(),now());
insert into private.platform_operator_capabilities(user_id,capability,granted_by,reason)
values(:'dispatcher','dispatch_orders',:'admin','Local rollback-only dispatch journey');
insert into public.drivers(profile_id,name,is_active,is_verified,status,last_ping_at,current_geo)
values(:'first_profile','Journey first driver',true,true,'online',now()-interval '4 hours',st_point(34.33,27.91,4326)) returning id as first_driver \gset
insert into public.drivers(profile_id,name,is_active,is_verified,status,last_ping_at,current_geo)
values(:'last_profile','Journey completing driver',true,true,'online',now(),st_point(34.331,27.911,4326)) returning id as last_driver \gset
\ir fixture_driver_documents.sql
select pg_temp.driver_documents(:'first_profile',:'admin'),pg_temp.driver_documents(:'last_profile',:'admin');
select pg_temp.sign_in(:'admin','aal2');
select public.save_delivery_company('Journey North',null) as north, public.save_delivery_company('Journey South',8.5) as south \gset
select public.set_driver_delivery_company(:'first_driver',:'north'), public.set_driver_delivery_company(:'last_driver',:'south');
-- RPCs normally run in separate transactions; establish pre-existing membership
-- for this single rollback-only session, whose now() is fixed at BEGIN.
update public.driver_company_history set effective_at=now()-interval '1 day' where driver_id in (:'first_driver',:'last_driver');
update public.zones set dispatch_mode='manual' where id='naama';
create function pg_temp.place() returns uuid language plpgsql as $$
declare result uuid;
begin
  perform pg_temp.sign_in('e2e00000-0000-4000-8000-000000000001');
  drop table if exists pg_temp._lines;
  select id into strict result from public.place_order(
    'e2e00000-0000-4000-8000-000000000010','e2e00000-0000-4000-8000-000000000003',
    '[{"item_id":"e2e00000-0000-4000-8000-000000000012","quantity":1}]','cash_on_delivery');
  return result;
end $$;
select pg_temp.place() as cod \gset
select pg_temp.sign_in(:'dispatcher','aal2');
select public.advance_order_status(:'cod','accepted');
select public.advance_order_status(:'cod','preparing');
select public.advance_order_status(:'cod','ready');
-- Manual dispatch also refuses stale GPS. Refresh the rider before retrying.
create function pg_temp.verify_stale(p_order uuid,p_driver uuid) returns void language plpgsql as $$
begin
  perform public.assign_driver(p_order,p_driver);
  raise exception 'Stale GPS was assigned';
exception when check_violation then
  if sqlerrm not like 'DRIVER_NOT_ELIGIBLE%' then raise; end if;
end $$;
select pg_temp.verify_stale(:'cod',:'first_driver');
select pg_temp.sign_in(:'first_profile');
select public.driver_ping(34.33,27.91,'online');
select pg_temp.sign_in(:'dispatcher','aal2');
select public.assign_driver(:'cod',:'first_driver');
select id as old_offer from public.order_assignments where order_id=:'cod' and driver_id=:'first_driver' and status='offered' \gset
select pg_temp.sign_in(:'first_profile');
select public.register_app_push_token('ExpoPushToken[journey-fixture-only]','ios','driver','85b2822a-7672-4a68-b7af-364773c5500c');
select pg_temp.sign_in(:'dispatcher','aal2');
select attempt_id as failed_attempt from public.prepare_driver_offer_push(:'old_offer') \gset
select public.settle_push_attempt(:'failed_attempt','permanent_failed',null,'DeviceNotRegistered','Local test');
select pg_temp.check_result(exists(select from public.dispatch_offer_notification_issues() where offer_id=:'old_offer' and issue='push_failed'), 'Failed driver notification missing from dispatch');
select public.assign_driver(:'cod',:'last_driver');
-- The displaced phone goes silent before the report is viewed.
update public.drivers set last_ping_at=now()-interval '4 hours' where id=:'first_driver';
select pg_temp.check_result(not exists(select from public.prepare_driver_offer_push(:'old_offer')), 'Reassigned offer sent again');
select id as final_offer from public.order_assignments where order_id=:'cod' and driver_id=:'last_driver' and status='offered' \gset
select count(*) from public.prepare_driver_offer_push(:'final_offer');
select pg_temp.check_result(exists(select from public.dispatch_offer_notification_issues() where offer_id=:'final_offer' and issue='no_token'), 'Missing-token fallback missing from dispatch');
select pg_temp.sign_in(:'last_profile');
select public.driver_respond(:'final_offer',true);
select public.advance_order_status(:'cod','picked_up');
select public.advance_order_status(:'cod','out_for_delivery');
select public.advance_order_status(:'cod','delivered');
select total_egp as collected, short_code as cod_code from public.orders where id=:'cod' \gset
select public.mark_cod_collected(:'cod',:collected);
select pg_temp.sign_in(:'dispatcher','aal2');
select gen_random_uuid() as handin_request \gset
select public.record_cash_entry_once(:'handin_request',:'last_driver',:collected - 10,'hand_in');
select public.record_cash_entry_once(:'handin_request',:'last_driver',:collected - 10,'hand_in');
select pg_temp.place() as cancelled \gset
select pg_temp.sign_in(:'dispatcher','aal2');
select public.advance_order_status(:'cancelled','cancelled','Local test cancellation');

-- The checkout rejects new card sales. Recreate a single historical settled
-- card delivery to exercise reporting while preserving the live checkout rule.
alter table public.orders disable trigger orders_reject_non_cod_payment_trg;
insert into public.orders(user_id,restaurant_id,restaurant_name,short_code,address_snapshot,items,
  subtotal_egp,delivery_fee_egp,tax_egp,total_egp,payment_method_kind,payment_label,payment_method,
  payment_status,eta_at,status,delivered_at,assigned_driver_id)
select user_id,restaurant_id,restaurant_name,'JRPC01','{}','[]',90,10,0,100,'card','Card','card',
  'paid',now(), 'delivered', now(),:'last_driver' from public.orders where id=:'cod' returning id as prepaid \gset
alter table public.orders enable trigger orders_reject_non_cod_payment_trg;

select pg_temp.sign_in(:'admin','aal2');
select date_trunc('day',now(),'Africa/Cairo') as win_start, (current_date+1)::timestamptz as win_end \gset
select public.delivery_cash_report(:'win_start',:'win_end',:'south',:'last_driver') as cash \gset
select pg_temp.check_result((:'cash'::jsonb->'total'->>'collected')::int=:collected
  and (:'cash'::jsonb->'total'->>'closing')::int=10 and (:'cash'::jsonb->'total'->>'prepaid')::int=100
  and (:'cash'::jsonb->'total'->>'handed_in')::int=:collected-10,'Cash and prepaid do not reconcile');
select pg_temp.check_result((select sum(delta_egp)=10 from public.driver_cash_ledger where driver_id=:'last_driver')
  and exists(select from jsonb_array_elements(:'cash'::jsonb->'entries') e join public.driver_cash_ledger l
    on l.id=(e->>'source_id')::uuid where l.ref_order_id=:'cod' and e->>'order_id'=:'cod'), 'Missing underlying ledger receipt');
select pg_temp.check_result(count(*)=2 and count(*) filter(where distance_source='estimated' and order_id=:'cod')=1
  and count(*) filter(where distance_source='unavailable' and order_id=:'prepaid')=1,'Delivery fallback distance incorrect')
from public.delivery_operations_deliveries(:'win_start',:'win_end',:'south',:'last_driver',100,0);
select pg_temp.check_result(bool_and((select sum((b->>'completed')::int)=2 from jsonb_array_elements(report->'buckets') b)), 'Incorrect filtered completions in calendar buckets')
from (select public.delivery_operations_report(:'win_start',:'win_end',g,:'south',:'last_driver') report
  from unnest(array['hour','day','week','month']) g) v;
select public.delivery_operations_report(:'win_start',:'win_end','day') as fleet \gset
select pg_temp.check_result(exists(select from jsonb_array_elements(:'fleet'::jsonb->'companies') c
 where c->>'company_id'=:'south' and (c->>'completed')::int=2 and (c->>'active_drivers')::int=1)
 and exists(select from jsonb_array_elements(:'fleet'::jsonb->'companies') c where c->>'company_id'=:'north' and (c->>'completed')::int=0)
 and exists(select from jsonb_array_elements(:'fleet'::jsonb->'drivers') d where d->>'id'=:'first_driver' and (d->>'stale')::boolean)
 and exists(select from jsonb_array_elements(:'fleet'::jsonb->'companies') c where c->>'company_id' is null and (c->>'cancelled')::int>=1),
 'Reassignment, freshness or unassigned cancellation diverged from the order records');
select pg_temp.check_result(not exists(select from public.dispatch_offer_notification_issues() where offer_id in (:'old_offer',:'final_offer')), 'Closed offers remained actionable');
\if :{?browser_fixture}
\ir delivery_operations_browser_capture.sql
\endif
\echo Delivery operations journey passed.
rollback;
