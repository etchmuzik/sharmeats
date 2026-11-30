\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql as $$ select 'a0000000-0000-0000-0000-000000000000'::uuid $$;
create function public.auth_aal() returns text language sql as $$ select current_setting('test.aal',true) $$;
create function public.has_verified_mfa_factor(uuid) returns boolean language sql as $$ select current_setting('test.factor',true) = 'verified' $$;
-- 264 owns this gate; its tests cover the deployed factor/JWT checks.
create function private.require_delivery_admin() returns void language plpgsql as $$
begin
  if current_setting('test.finance_authority', true) is distinct from 'verified-admin' or
    public.auth_aal() is distinct from 'aal2' or public.has_verified_mfa_factor(auth.uid()) is distinct from true
    then raise insufficient_privilege; end if;
end; $$;

create table public.drivers (id uuid primary key, name text);
create table public.delivery_companies (id uuid primary key, name text);
create table public.driver_company_history(driver_id uuid, effective_at timestamptz, company_id uuid,
  primary key(driver_id,effective_at));
create function private.driver_company_at(uuid,timestamptz) returns uuid language sql stable as $$
  select company_id from public.driver_company_history where driver_id=$1 and effective_at <= $2 order by effective_at desc limit 1
$$;
create table public.orders(id uuid primary key, short_code text, total_egp int, assigned_driver_id uuid, delivered_at timestamptz,
  payment_method text, payment_status text, status text);
create table private.delivery_order_outcomes(order_id uuid primary key, driver_id uuid, company_id uuid,
  occurred_at timestamptz,terminal_status text);
create table public.order_financials(order_id uuid primary key, delivered_at timestamptz, commission_egp int);
create table public.payment_reconciliation_exclusions(order_id uuid primary key);
create table public.driver_settlements(id uuid primary key, driver_id uuid, paid_at timestamptz, status text, net_payable_egp int, paid_reference text);
create table public.restaurant_settlements(id uuid primary key, paid_at timestamptz, status text, net_payable_egp int, paid_reference text);
create table public.driver_cash_ledger(id uuid primary key default gen_random_uuid(),driver_id uuid not null,created_at timestamptz not null default now(),
  reason text not null check(reason in ('cod_collected','hand_in','adjustment','write_off')), delta_egp int not null, ref_order_id uuid, note text, actor_id uuid);
\ir ../migrations/265_delivery_cash_flow.sql

do $test$
declare
  t timestamptz := now()-interval '5 hours'; e timestamptz := now()+interval '1 hour';
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); d uuid := gen_random_uuid(); other_driver uuid := gen_random_uuid();
  cod uuid := gen_random_uuid(); card uuid := gen_random_uuid(); cancelled uuid := gen_random_uuid(); demo uuid := gen_random_uuid();
  no_id uuid := '00000000-0000-0000-0000-000000000000'; receipt uuid; r jsonb; entry jsonb;
  report_signature text := 'public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)';
begin
  assert not has_function_privilege('anon',report_signature,'execute');
  assert not has_function_privilege('anon','public.record_driver_cash_refund(uuid,integer,text)','execute');
  begin
    perform public.delivery_cash_report(t,e);
    raise exception 'expected admin gate'; exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_driver_cash_refund(cod,1,'R-1');
    raise exception 'expected admin gate'; exception when insufficient_privilege then null;
  end;
  perform set_config('test.finance_authority','verified-admin',true);
  perform set_config('test.aal','aal1',true);
  perform set_config('test.factor','verified',true);
  begin
    perform public.delivery_cash_report(t,e);
    raise exception 'aal1 accepted'; exception when insufficient_privilege then null;
  end;
  perform set_config('test.aal','aal2',true);
  perform set_config('test.factor','removed',true);
  begin
    perform public.record_driver_cash_refund(cod,1,'R-1');
    raise exception 'removed factor accepted'; exception when insufficient_privilege then null;
  end;
  perform set_config('test.factor','verified',true);
  insert into public.drivers values (d,'Driver A'),(other_driver,'Driver B');
  insert into public.delivery_companies values(a,'Company A'),(b,'Company B');
  insert into public.driver_company_history values(d,t-interval '2 days',a),(d,t+interval '2 hours',b);
  insert into public.orders values
    (cod,'COD-1',100,d,t,'cash_on_delivery','paid','delivered'),
    (card,'CARD-1',120,other_driver,t+interval '1 hour','card','refunded','delivered'),
    (cancelled,'CANCEL',200,d,t,'card','paid','cancelled'),
    (demo,'DEMO',2000,d,t,'card','paid','delivered');
  insert into public.payment_reconciliation_exclusions values(demo);
  -- The mutable order points to another driver; commercial reporting must use its frozen completion.
  insert into private.delivery_order_outcomes values (cod,d,a,t,'delivered'),(card,d,a,t+interval '1 hour','delivered'),
    (cancelled,d,a,t,'cancelled'),(demo,d,a,t,'delivered');
  insert into public.order_financials values(card,t+interval '1 hour',12);
  insert into public.driver_cash_ledger(driver_id,created_at,reason,delta_egp,ref_order_id) values
    (d,t-interval '1 day','adjustment',40,null),
    (d,t,'cod_collected',100,cod),
    (d,t+interval '3 hours','hand_in',-35,null),
    (d,t+interval '4 hours','adjustment',5,null),
    (d,t+interval '4 hours','write_off',-2,null),
    (other_driver,t-interval '1 hour','adjustment',9,null),
    (other_driver,e,'adjustment',1000,null);
  insert into public.driver_settlements values
    (gen_random_uuid(),d,t+interval '4 hours','paid',15,'PAID-1'),
    (gen_random_uuid(),d,t+interval '4 hours','paid',-19,'NEGATIVE'),
    (gen_random_uuid(),d,null,'finalized',50,null);
  insert into public.restaurant_settlements values(gen_random_uuid(),t+interval '4 hours','paid',40,'PAID-2');
  receipt := public.record_driver_cash_refund(cod,25,' PAPER-1 ');
  assert public.record_driver_cash_refund(cod,25,'PAPER-1') = receipt;
  begin
    perform public.record_driver_cash_refund(cod,15,'PAPER-1'); raise exception 'expected mismatch';
  exception when invalid_parameter_value then assert sqlerrm='CASH_REFUND_RECEIPT_MISMATCH'; end;
  begin
    perform public.record_driver_cash_refund(cod,76,'PAPER-2'); raise exception 'expected amount cap';
  exception when invalid_parameter_value then assert sqlerrm='EXCEEDS_CASH_COLLECTED'; end;
  begin
    perform public.record_driver_cash_refund(card,1,'PAPER-3'); raise exception 'expected order guard';
  exception when invalid_parameter_value then assert sqlerrm='NO_CASH_COLLECTION'; end;
  r := public.delivery_cash_report(t,e);
  assert r->'total' @> '{"opening":49,"collected":100,"handed_in":35,"refunded":25,"transferred":0,"adjusted":3,"closing":92,"prepaid":120,"commission":12,"driver_payout":15,"merchant_payout":40}';
  assert (select sum((v->>'closing')::int) from jsonb_array_elements(r->'companies') v)=92;
  assert (select sum((v->>'closing')::int) from jsonb_array_elements(r->'drivers') v)=92;
  select v into entry from jsonb_array_elements(r->'entries') v where v->>'source_id'=receipt::text;
  assert entry @> jsonb_build_object('order_id',cod,'order_code','COD-1','amount_egp',-25,'reference','PAPER-1',
    'company_id',b,'driver_id',d);
  assert r->'entries' @> jsonb_build_array(jsonb_build_object('order_id',cod,'kind','cod_collected','refundable_now',75));
  assert public.delivery_cash_report(t,e,a,d)->'total' @> '{"opening":40,"collected":100,"transferred":-140,"closing":0,"prepaid":120,"commission":12}';
  assert public.delivery_cash_report(t,e,b,d)->'total' @> '{"opening":0,"handed_in":35,"refunded":25,"transferred":140,"adjusted":3,"closing":83,"driver_payout":15}';
  assert public.delivery_cash_report(t,e,no_id,null)->'total' @> '{"closing":9,"merchant_payout":40}';
  assert public.delivery_cash_report(t,e,null,no_id)->'total' @> '{"closing":0,"merchant_payout":40}';
  assert public.delivery_cash_report(t,e,null,null,'opening')->'entries' @> jsonb_build_array(jsonb_build_object('driver_id',d,'amount_egp',40));
  assert (select lifetime_handed_in_egp from public.driver_cash_balance where driver_id=d)=35;
  assert public.delivery_cash_report(t,e,gen_random_uuid())->'total' @> '{"opening":0,"closing":0}';
  insert into public.driver_cash_ledger(driver_id,created_at,reason,delta_egp)
    select d,t+interval '10 minutes','adjustment',1 from generate_series(1,55);
  r := public.delivery_cash_report(t,e);
  assert jsonb_array_length(r->'entries')=50 and (r->>'has_more')::boolean;
  assert not (public.delivery_cash_report(t,e,null,null,'period',50)->>'has_more')::boolean;
end $test$;
rollback;
