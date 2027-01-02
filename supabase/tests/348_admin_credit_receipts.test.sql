\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema private;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select current_setting('test.uid')::uuid $$;
create function public.auth_role() returns text language sql stable as $$ select current_setting('test.role') $$;
create table public.users(id uuid primary key);
create table public.orders(id uuid primary key, user_id uuid not null, total_egp integer not null);
create table public.platform_settings(key text primary key, value jsonb);
create table public.credit_ledger(user_id uuid, delta_egp int, reason text, ref_order_id uuid, note text, actor_id uuid);
create table public.customer_credit_balance(user_id uuid primary key, balance_egp int, updated_at timestamptz default now());
\ir ../migrations/130_admin_issue_credit.sql
\ir ../migrations/261_order_credit_ceiling.sql
\ir ../migrations/348_admin_credit_receipts.sql

do $$
declare
  actor uuid := gen_random_uuid(); shopper uuid := gen_random_uuid(); other_user uuid := gen_random_uuid();
  purchase uuid := gen_random_uuid(); request uuid := gen_random_uuid(); second_request uuid := gen_random_uuid();
  receipt uuid;
begin
  assert not has_function_privilege('anon','public.admin_issue_credit_once(uuid,uuid,uuid,integer,text,uuid,text)','execute');
  assert has_function_privilege('authenticated','public.admin_issue_credit_once(uuid,uuid,uuid,integer,text,uuid,text)','execute');
  assert not has_function_privilege('authenticated','public.admin_issue_credit(uuid,integer,text,uuid,text)','execute');
  assert not has_function_privilege('authenticated','public.issue_credit(uuid,integer,text,uuid,text)','execute');
  assert not has_table_privilege('authenticated','private.admin_credit_receipts','select,insert,update,delete,truncate');
  insert into public.users values (shopper),(other_user);
  insert into public.orders values (purchase,shopper,300);
  perform set_config('test.uid',actor::text,true);
  perform set_config('test.role','dispatcher',true);
  begin
    perform public.admin_issue_credit_once(request,actor,shopper,50,'refund',purchase,'Late');
    raise exception 'Unauthorized credit';
  exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
  perform set_config('test.role','admin',true);
  begin
    perform public.admin_issue_credit_once(request,other_user,shopper,50,'refund',purchase,'Late');
    raise exception 'Stale actor';
  exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
  begin
    perform public.admin_issue_credit_once(request,actor,shopper,5001,'refund',null,null);
    raise exception 'Amount cap lost';
  exception when check_violation then assert sqlerrm='INVALID_AMOUNT'; end;
  begin
    perform public.admin_issue_credit_once(request,actor,shopper,50,'sla_late',purchase,null);
    raise exception 'Non-human reason';
  exception when check_violation then assert sqlerrm='INVALID_REASON'; end;
  begin
    perform public.admin_issue_credit_once(request,actor,other_user,50,'refund',purchase,'Late');
    raise exception 'Wrong customer';
  exception when check_violation then assert sqlerrm='ORDER_CREDIT_RECIPIENT_MISMATCH'; end;
  assert not exists(select from private.admin_credit_receipts);
  receipt := public.admin_issue_credit_once(request,actor,shopper,50,'refund',purchase,'Late');
  assert receipt = request;
  assert public.admin_issue_credit_once(request,actor,shopper,50,'refund',purchase,'Late') = receipt;
  assert (select count(*) from public.credit_ledger)=1;
  assert (select balance_egp from public.customer_credit_balance where user_id=shopper)=50;
  begin
    perform public.admin_issue_credit_once(request,actor,shopper,51,'refund',purchase,'Late');
    raise exception 'Changed amount';
  exception when check_violation then assert sqlerrm='REQUEST_CHANGED'; end;
  begin
    perform public.admin_issue_credit_once(request,actor,shopper,50,'refund',purchase,null);
    raise exception 'Changed note';
  exception when check_violation then assert sqlerrm='REQUEST_CHANGED'; end;
  perform set_config('test.uid',other_user::text,true);
  begin
    perform public.admin_issue_credit_once(request,other_user,shopper,50,'refund',purchase,'Late');
    raise exception 'Changed operator';
  exception when check_violation then assert sqlerrm='REQUEST_CHANGED'; end;
  perform set_config('test.uid',actor::text,true);
  begin
    perform public.admin_issue_credit_once(second_request,actor,shopper,251,'refund',purchase,'Late');
    raise exception 'Order ceiling lost';
  exception when check_violation then assert sqlerrm='ORDER_CREDIT_LIMIT_EXCEEDED'; end;
  assert public.admin_issue_credit_once(second_request,actor,shopper,50,'refund',purchase,'Late') = second_request;
  assert (select count(*) from private.admin_credit_receipts)=2;
  assert (select count(*) from public.credit_ledger)=2;
  assert (select balance_egp from public.customer_credit_balance where user_id=shopper)=100;
end $$;
rollback;
