-- Empty isolated Postgres only. No provider extensions, credentials, live
-- payment operations or external message transports are used.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts=on;
set local timezone='Pacific/Honolulu';
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create schema cron;
create table cron.job(jobid bigint generated always as identity,jobname text,schedule text,command text,active boolean default true);
create function cron.schedule(text,text,text) returns bigint language sql as $$
  insert into cron.job(jobname,schedule,command) values($1,$2,$3) returning jobid
$$;
create function cron.alter_job(job_id bigint,schedule text) returns void language sql as $$
  update cron.job set schedule=$2 where jobid=$1
$$;
create type app_role as enum ('admin','dispatcher','driver','merchant_staff');
create function auth.uid() returns uuid language sql as $$select current_setting('test.actor')::uuid$$;
create function public.auth_role() returns app_role language sql as $$select current_setting('test.role')::public.app_role$$;
create function public.is_merchant_staff(uuid) returns boolean language sql as $$select false$$;
create function private.require_delivery_admin() returns void language plpgsql as $$
begin
  if public.auth_role() is distinct from 'admin' or current_setting('test.aal',true) is distinct from 'aal2'
    then raise insufficient_privilege; end if;
end $$;
create function public.ops_can(text) returns boolean language sql as $$
  select $1='dispatch_orders' and current_setting('test.aal',true)='aal2'
$$;
create table public.users(id uuid primary key,role app_role,is_blocked boolean default false);
create table public.drivers(id uuid primary key,name text,profile_id uuid);
create table public.restaurants(id uuid primary key, merchant_type text default 'third_party');
create table public.delivery_companies(id uuid primary key,name text);
create table public.driver_company_history(driver_id uuid,effective_at timestamptz,company_id uuid);
create function private.driver_company_at(uuid,timestamptz) returns uuid language sql stable as $$
  select company_id from public.driver_company_history where driver_id=$1 and effective_at<=$2 order by effective_at desc limit 1
$$;
create table public.orders(
  id uuid primary key,restaurant_id uuid,assigned_driver_id uuid,delivered_at timestamptz,
  subtotal_egp integer,discount_egp integer,total_egp integer,commission_pct_snapshot numeric,
  delivery_fee_egp integer,tip_egp integer,payment_method text,payment_status text,
  fulfillment_type text,status text,short_code text,paymob_txn_id text
);
create table public.order_financials(order_id uuid primary key,restaurant_id uuid,delivered_at timestamptz,
  subtotal_egp integer,discount_egp integer,commission_pct numeric,commission_egp integer,payment_method text);
create table public.driver_earnings(order_id uuid primary key,driver_id uuid,total int,delivery_fee_share int,
  tip int,bonus int,cod_collected int,created_at timestamptz default now());
create table public.driver_loyalty(driver_id uuid,bonus_per_delivery_egp int);
create table private.delivery_order_outcomes(order_id uuid primary key,driver_id uuid,company_id uuid,
  occurred_at timestamptz,terminal_status text);
create table public.payment_reconciliation_exclusions(order_id uuid primary key);
create table public.order_refunds(id uuid default gen_random_uuid(),order_id uuid,amount_egp int,
  status text,provider_ref text,updated_at timestamptz);
create table public.payment_attempts(order_id uuid,amount_egp int,status text,provider_txn_id text);
\ir ../migrations/074_restaurant_settlement.sql
\ir ../migrations/084_weekly_settlement_cron.sql
\ir ../migrations/104_driver_cash_reconciliation.sql
\ir ../migrations/105_payout_details_and_driver_settlements.sql
\ir ../migrations/262_cash_entry_receipts.sql
\ir ../migrations/265_delivery_cash_flow.sql
\ir ../migrations/268_cash_adjustments_admin_only.sql
-- Simulate broad project defaults. No internal routine or evidence table
-- should inherit a direct client grant.
alter default privileges in schema private grant all on tables to anon,authenticated,service_role;
alter default privileges in schema private grant all on functions to anon,authenticated,service_role;
alter default privileges in schema public grant all on functions to anon,authenticated,service_role;
\ir ../migrations/297_custody_settlements.sql

create function pg_temp.deliver(m uuid,d uuid,c uuid,at_time timestamptz,method text default 'cash_on_delivery',
  rate numeric default 15) returns uuid language plpgsql as $$
declare ticket uuid:=gen_random_uuid();
begin
  insert into public.orders values(ticket,m,d,at_time,100,10,115,rate,20,5,method,
    case when method='card' then 'paid' else 'pending' end,
    case when d is null then 'self_delivery' else 'platform' end,'delivered','FX',ticket::text);
  insert into public.order_financials values(ticket,m,at_time,100,10,rate,floor(rate),method);
  insert into private.delivery_order_outcomes values(ticket,d,c,at_time,'delivered');
  if method='card' then
    insert into public.payment_attempts values(ticket,115,'paid',ticket::text);
    if d is not null then insert into public.driver_earnings values(ticket,d,25,20,5,0,0,at_time); end if;
  else
    perform public.mark_cod_collected(ticket,115);
    perform public.mark_cod_collected(ticket,115);
    update public.driver_cash_ledger set created_at=at_time where ref_order_id=ticket;
  end if;
  return ticket;
end $$;

do $test$
declare
  sunday date:=private.cairo_sunday(now());
  first_day date:=sunday-7;
  a timestamptz:=first_day::timestamp at time zone 'Africa/Cairo';
  b timestamptz:=sunday::timestamp at time zone 'Africa/Cairo';
  d uuid; m uuid; ticket uuid; receipt uuid; did uuid; mid uuid; report jsonb;
  c uuid:=gen_random_uuid(); moved uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid();
  self_id uuid:=gen_random_uuid(); hold_id uuid:=gen_random_uuid(); own_id uuid:=gen_random_uuid();
  withheld uuid; prepaid uuid; pending uuid; old_id uuid;
begin
  perform set_config('test.actor',owner_id::text,true);
  perform set_config('test.role','admin',true);
  perform set_config('test.aal','aal2',true);
  assert (select count(*) from cron.job where schedule in ('0 3 * * 0','5 3 * * 0'))=2;
  assert private.cairo_sunday('2026-07-04 21:00+00')='2026-07-05'::date;
  assert private.cairo_sunday('2026-12-12 21:59:59+00')='2026-12-06'::date;
  assert private.cairo_sunday('2026-12-12 22:00+00')='2026-12-13'::date;
  assert not has_function_privilege('authenticated','public.record_cash_handin(uuid,integer,text,text)','execute');
  assert not has_function_privilege('anon','public.record_settlement_payment(text,uuid,integer,text,text)','execute');
  assert not has_function_privilege('authenticated','public.driver_settlement_sweep()','execute');
  assert not has_table_privilege('authenticated','private.settlement_receipts','insert');
  assert not has_table_privilege('service_role','private.settlement_receipts','truncate');
  assert not has_table_privilege('anon','private.settlement_orders','select');
  assert not has_function_privilege('service_role','private.build_statements(text,date,date)','execute');
  assert not has_function_privilege('authenticated','private.driver_period(date,date)','execute');
  assert not has_function_privilege('anon','public.mark_cod_collected(uuid,integer)','execute');
  assert not has_function_privilege('service_role','public.record_settlement_payment(text,uuid,integer,text,text)','execute');
  assert has_function_privilege('authenticated','public.record_settlement_payment(text,uuid,integer,text,text)','execute');
  assert public.driver_settlement_sweep()=0 and public.settlement_sweep()=0;
  begin
    perform public.generate_driver_settlements(first_day,first_day+6);
    raise exception 'historical rewrite accepted';
  exception when invalid_parameter_value then assert sqlerrm='LEGACY_PERIOD_REQUIRES_REVIEW'; end;
  -- Emulate installation two weeks earlier, only in this disposable fixture.
  update private.settlement_cutover set first_sunday=sunday-14;
  begin
    perform public.generate_settlements(first_day+1,first_day+7);
    raise exception 'Monday period accepted';
  exception when invalid_parameter_value then assert sqlerrm='COMPLETED_CAIRO_WEEK_REQUIRED'; end;
  insert into public.delivery_companies values(c,'Original'),(moved,'New company');
  insert into public.restaurants(id) values(self_id),(hold_id);
  insert into public.restaurants values(own_id,'own_brand');
  insert into public.restaurant_settlements(restaurant_id,period_start,period_end,net_payable_egp)
    values(self_id,first_day-21,first_day-15,-100) returning id into old_id;
  begin
    perform public.finalize_settlement(old_id);
    raise exception 'legacy statement authorized';
  exception when check_violation then assert sqlerrm='STATEMENT_REVIEW_REQUIRED'; end;
  assert (select status='draft' and net_payable_egp=-100 from public.restaurant_settlements where id=old_id);

  for j in 1..10 loop
    d:=gen_random_uuid(); m:=gen_random_uuid(); receipt:=gen_random_uuid();
    insert into public.drivers(id,name,profile_id) values(d,'Rider',gen_random_uuid());
    insert into public.restaurants(id) values(m);
    insert into public.driver_company_history values(d,a-interval '1 hour',c),(d,a+interval '1 hour',moved);
    insert into public.driver_loyalty values(d,3);
    ticket:=pg_temp.deliver(m,d,c,a,'cash_on_delivery',12);
    assert (select count(*)=1 from public.driver_cash_ledger where driver_id=d);
    assert (select count(*)=1 from public.driver_earnings where driver_id=d and total=28);
    begin
      perform public.mark_cod_collected(ticket,114);
      raise exception 'retry accepted different cash';
    exception when check_violation then assert sqlerrm='COD_AMOUNT_MISMATCH'; end;
    perform set_config('test.role','dispatcher',true);
    perform set_config('test.aal','aal1',true);
    begin
      perform public.record_cash_entry_once(receipt,d,55,'hand_in');
      raise exception 'dispatcher without authorization';
    exception when insufficient_privilege then null; end;
    perform set_config('test.aal','aal2',true);
    assert public.record_cash_entry_once(receipt,d,55,'hand_in')=60;
    assert public.record_cash_entry_once(receipt,d,55,'hand_in')=60;
    begin
      perform public.record_cash_entry_once(receipt,d,50,'hand_in');
      raise exception 'mismatched replay';
    exception when invalid_parameter_value then assert sqlerrm='CASH_REQUEST_MISMATCH'; end;
    update public.driver_cash_ledger set created_at=a+interval '2 hours' where driver_id=d and reason='hand_in';
    perform set_config('test.role','admin',true);
    assert public.generate_driver_settlements(first_day,first_day+6)=1;
    assert public.generate_settlements(first_day,first_day+6)=1;
    assert public.driver_settlement_sweep()=1 and public.settlement_sweep()=1;
    select id into strict did from public.driver_settlements where driver_id=d and period_start=first_day
      and period_end=first_day+6 and net_payable_egp=28 and opening_cash_egp=0 and cod_collected_egp=115
      and handed_in_egp=55 and closing_cash_egp=60 and not review_required;
    select id into strict mid from public.restaurant_settlements where restaurant_id=m and period_start=first_day
      and net_payable_egp=88 and driver_cod_sales_egp=100 and self_cod_sales_egp=0 and not review_required;
    -- The rest is deposited the following week. It only changes live cash.
    assert public.record_cash_entry_once(gen_random_uuid(),d,60,'hand_in')=0;
    assert (select count(*)=2 from public.driver_cash_ledger where driver_id=d and reason='hand_in');
    assert (select opening_cash_egp=60 and closing_cash_egp=0 and handed_in_egp=60 and gross_earnings_egp=0
      from private.driver_period(sunday,sunday+6) where driver_id=d);
    begin
      perform public.record_driver_cash_refund(ticket,1,'no cash');
      raise exception 'spent cash already handed in';
    exception when invalid_parameter_value then assert sqlerrm='EXCEEDS_DRIVER_CASH'; end;
    report:=public.delivery_cash_report(a,b,null,d);
    assert report->'total' @> '{"collected":115,"closing":60,"handed_in":55,"earnings":28,"merchant_due":88,"commission":12}';
    assert public.delivery_cash_report(a,b,c,d)->'total' @> '{"closing":0,"transferred":-115,"earnings":28}';
    assert public.delivery_cash_report(a,b,moved,d)->'total' @> '{"closing":60,"transferred":115,"earnings":0}';
    assert (select sum((v->>'closing')::int)=60 from jsonb_array_elements(report->'companies') v);
    assert report->'entries' @> '[{"kind":"cod_collected","refundable_now":0}]';
    perform public.finalize_driver_settlement(did);
    perform public.finalize_settlement(mid);
    perform set_config('test.aal','aal1',true);
    begin
      perform public.record_settlement_payment('driver',did,10,'outgoing','bad');
      raise exception 'aal1 payment';
    exception when insufficient_privilege then null; end;
    perform set_config('test.aal','aal2',true);
    begin
      perform public.mark_driver_settlement_paid(did,E' \t');
      raise exception 'empty receipt';
    exception when invalid_parameter_value then assert sqlerrm='REFERENCE_REQUIRED'; end;
    assert public.record_settlement_payment('driver',did,10,'outgoing','A-'||j)=18;
    assert public.record_settlement_payment('driver',did,10,'outgoing',' a-'||j)=18;
    assert (select status='finalized' and paid_amount_egp=10 and paid_at is null
      from public.driver_settlements where id=did);
    begin
      perform public.record_settlement_payment('merchant',mid,10,'outgoing','A-'||j);
      raise exception 'reference reused across payees';
    exception when unique_violation then assert sqlerrm='REFERENCE_ALREADY_USED'; end;
    begin
      perform public.record_settlement_payment('driver',did,19,'outgoing','B-'||j);
      raise exception 'excessive payment accepted';
    exception when check_violation then assert sqlerrm='EXCEEDS_OUTSTANDING'; end;
    assert public.record_settlement_payment('driver',did,18,'outgoing','B-'||j)=0;
    assert public.record_settlement_payment('driver',did,18,'outgoing','B-'||j)=0;
    perform public.mark_settlement_paid(mid,'M-'||j);
    assert public.driver_settlement_sweep()=0 and public.settlement_sweep()=0;
    assert (select count(*)=2 and sum(amount_egp)=28 from private.settlement_receipts where driver_statement=did);
    assert public.delivery_cash_report(b,now()+interval '1 hour',moved,d)->'total' @> '{"driver_payout":28,"closing":0}';
  end loop;

  -- A self-delivering venue actually receives the discounted cash directly.
  perform pg_temp.deliver(self_id,null,null,b-interval '1 second');
  perform pg_temp.deliver(self_id,null,null,b); -- next period only
  perform pg_temp.deliver(own_id,null,null,a);
  ticket:=pg_temp.deliver(self_id,null,null,a);
  insert into public.payment_reconciliation_exclusions values(ticket);
  assert public.settlement_sweep()=1;
  select id into strict mid from public.restaurant_settlements where restaurant_id=self_id and period_start=first_day
    and order_count=1 and net_payable_egp=-5 and self_cod_sales_egp=100;
  perform public.finalize_settlement(mid);
  begin
    perform public.record_settlement_payment('merchant',mid,5,'outgoing','wrong');
    raise exception 'negative outgoing payment';
  exception when check_violation then assert sqlerrm='WRONG_PAYMENT_DIRECTION'; end;
  assert public.record_settlement_payment('merchant',mid,5,'incoming','self-in')=0;
  assert not exists(select from public.restaurant_settlements where restaurant_id=own_id);
  assert public.delivery_cash_report(b,now()+interval '1 hour')->'total' @>
    '{"driver_payout":280,"merchant_payout":880,"merchant_receipt":5}';

  -- A late refund before recording payment invalidates the finalized amount
  -- without rewriting it. No unsupported allocation to either counterparty.
  withheld:=pg_temp.deliver(hold_id,d,c,a);
  perform public.settlement_sweep();
  select id into strict mid from public.restaurant_settlements where restaurant_id=hold_id;
  perform public.finalize_settlement(mid);
  receipt:=public.record_driver_cash_refund(withheld,35,'FX-1');
  assert public.record_driver_cash_refund(withheld,35,'FX-1')=receipt;
  assert public.record_cash_entry_once(gen_random_uuid(),d,80,'hand_in')=0;
  begin
    perform public.record_settlement_payment('merchant',mid,85,'outgoing','withheld');
    raise exception 'post-refund stale payable accepted';
  exception when check_violation then assert sqlerrm='STATEMENT_EVIDENCE_CHANGED'; end;
  assert not exists(select from private.settlement_receipts where merchant_statement=mid);
  assert (select status='finalized' and net_payable_egp=85 from public.restaurant_settlements where id=mid);
  assert public.delivery_cash_report(a,b,c,d)->'total' @> '{"held_orders":1,"earnings":56,"merchant_due":88}';

  prepaid:=pg_temp.deliver(hold_id,null,null,a,'card');
  insert into public.order_refunds(order_id,amount_egp,status,provider_ref,updated_at)
    values(prepaid,115,'succeeded','provider-ref',a);
  update public.orders set payment_status='refunded' where id=prepaid;
  pending:=pg_temp.deliver(hold_id,null,null,a);
  update public.orders set payment_status='pending' where id=pending;
  assert public.delivery_cash_report(a,b)->'total' @> '{"prepaid":115,"prepaid_refunded":115,"held_orders":3}';
  assert (select review_required and net_payable_egp=0 from private.merchant_period(first_day,first_day+6)
    where restaurant_id=hold_id);
  assert (select third_party_orders=11 and own_brand_orders=1 and third_party_commission_egp=135
    from public.platform_revenue_report(first_day,first_day+6));
end $test$;
\echo Ten custody and settlement fixture cycles passed.

-- 341 stamps the purchase at order creation. Keep the actual 297 statement,
-- payment, driver and cash paths above, with a stand-in for that order marker.
alter table public.orders add tax_egp integer default 0;
create table private.independent_purchases(
  order_id uuid primary key,restaurant_id uuid not null,operator_id uuid,
  purchased_at timestamptz,cost_egp numeric(12,2),receipt_ref text
);
\ir ../migrations/342_independent_purchase_settlement.sql
savepoint before_purchases;
do $purchases$
declare
  first_day date:=private.cairo_sunday(now())-7;
  a timestamptz:=first_day::timestamp at time zone 'Africa/Cairo';
  b timestamptz:=(first_day+7)::timestamp at time zone 'Africa/Cairo';
  d uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid();
  first_order uuid; second_order uuid; cancelled uuid:=gen_random_uuid(); mid uuid; before_report jsonb;
begin
  assert not has_table_privilege('authenticated','private.settlement_orders','select');
  assert not has_table_privilege('authenticated',
    'private.settlement_evidence_297'::regclass, 'select');
  assert not has_function_privilege('anon','public.independent_purchase_report(date,date)','execute');
  perform set_config('test.aal','aal1',true);
  begin
    perform public.independent_purchase_report(first_day,first_day+6);
    raise exception 'unverified session read purchase costs';
  exception when insufficient_privilege then null; end;
  perform set_config('test.aal','aal2',true);
  select to_jsonb(r) into strict before_report from public.platform_revenue_report(first_day,first_day+6) r;
  insert into public.drivers(id,name,profile_id) values(d,'Purchase rider',gen_random_uuid());
  insert into public.restaurants(id) values(m);
  -- Paid at the store. Customer paid 115 after a 10 discount. Driver earns
  -- 20 delivery + 5 tip. The cost can exceed the listed food price.
  first_order:=pg_temp.deliver(m,d,null,a,'cash_on_delivery',0);
  insert into private.independent_purchases values(first_order,m,buyer,a,90.91,'receipt-1');
  assert (select food_margin_egp=9.09 and contribution_egp=-0.91 and review_orders=0
    from public.independent_purchase_report(first_day,first_day+6));
  second_order:=pg_temp.deliver(m,d,null,a,'cash_on_delivery',0);
  insert into private.independent_purchases values(second_order,m,buyer,a,110.25,'receipt-2');
  assert (select completed_orders=2 and receipt_cost_egp=201.16 and food_margin_egp=-1.16
    and customer_paid_egp=230 and driver_earnings_egp=50 and contribution_egp=-21.16
    from public.independent_purchase_report(first_day,first_day+6));
  assert (select count(*)=2 and bool_and(driver_ready and not merchant_ready and merchant_due is null)
    from private.settlement_orders where restaurant_id=m);
  assert (select to_jsonb(r)=before_report from public.platform_revenue_report(first_day,first_day+6) r);
  perform public.generate_settlements(first_day,first_day+6),public.settlement_sweep();
  assert not exists(select from public.restaurant_settlements where restaurant_id=m);
  perform public.driver_settlement_sweep();
  assert (select closing_cash_egp=230 and gross_earnings_egp=50 and not review_required
    from public.driver_settlements where driver_id=d);
  assert public.delivery_cash_report(a,b,null,d)->'total' @>
    '{"collected":230,"closing":230,"earnings":50,"merchant_due":0,"commission":0,"held_orders":0}';

  -- An untagged contractual sale at the very same location is still payable.
  perform pg_temp.deliver(m,d,null,a,'cash_on_delivery',15);
  perform public.settlement_sweep();
  select id into strict mid from public.restaurant_settlements where restaurant_id=m
    and order_count=1 and net_payable_egp=85 and commission_egp=15 and not review_required;
  perform public.finalize_settlement(mid);
  assert public.record_settlement_payment('merchant',mid,85,'outgoing','contractual-only')=0;
  assert public.record_settlement_payment('merchant',mid,85,'outgoing','contractual-only')=0;
  assert (select count(*)=1 from private.settlement_receipts where merchant_statement=mid);

  update private.independent_purchases set receipt_ref=' ' where order_id=first_order;
  perform public.record_driver_cash_refund(second_order,10,'purchase refund');
  insert into public.orders(id,restaurant_id,status) values(cancelled,m,'cancelled');
  insert into private.independent_purchases values(cancelled,m,buyer,a,40.20,'cancelled purchase');
  assert (select completed_orders=0 and review_orders=3 and review_cost_egp=241.36 and contribution_egp=0
    from public.independent_purchase_report(first_day,first_day+6));
  assert (select completed_orders=0 and review_orders=0
    from public.independent_purchase_report(first_day+7,first_day+13));
  assert (select count(*)=1 and sum(paid_amount_egp)=85 from public.restaurant_settlements where restaurant_id=m);
end $purchases$;
rollback to before_purchases;
\ir ../../scripts/rollback-342-independent-purchase-settlement.sql
do $$ begin
  assert to_regprocedure('public.independent_purchase_report(date,date)') is null;
  assert (select count(*)>0 from private.merchant_period(private.cairo_sunday(now())-7,private.cairo_sunday(now())-1));
end $$;
\echo Independent purchase separation and rollback passed.
rollback;
