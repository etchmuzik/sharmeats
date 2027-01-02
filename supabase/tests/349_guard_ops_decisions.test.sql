\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema private;
create schema auth;
create type public.app_role as enum ('admin','dispatcher','customer','merchant_staff','driver');
create type public.order_status_type as enum ('placed','accepted','preparing','ready','picked_up','out_for_delivery','delivered','cancelled','rejected');
create function auth.uid() returns uuid language sql stable as $$ select current_setting('test.uid')::uuid $$;
create function public.auth_role() returns public.app_role language sql stable as $$ select current_setting('test.role')::public.app_role $$;
create table public.users(id uuid primary key,display_name text);
create table public.orders(id uuid primary key, user_id uuid, status public.order_status_type,
  payment_method text default 'cash_on_delivery', payment_status text, assigned_driver_id uuid, short_code text,
  accepted_at timestamptz, ready_at timestamptz, picked_up_at timestamptz, delivered_at timestamptz, cancel_reason text);
create table public.order_status_events(order_id uuid, status public.order_status_type, actor_role public.app_role,actor_id uuid,note text);
create table public.drivers(id uuid primary key,status text);
create table public.support_messages(id uuid primary key default gen_random_uuid(), user_id uuid, author_id uuid,
  from_support boolean not null default false, body text, created_at timestamptz default now(), read_at timestamptz, client_request_id uuid);
create table public.platform_settings(key text primary key, value jsonb);
create table public.restaurant_claims(id uuid primary key);
create table public.driver_applications(id uuid primary key);
create table public.kyc_documents(id uuid primary key);
create table public.fx_rates(id uuid primary key,quote_currency text,status text,stale_after timestamptz);
create function public.ops_alert(text) returns void language sql as $$ select $$;
\ir ../migrations/103_card_delivery_driver_earnings.sql
\ir ../migrations/151_support_cases.sql
\ir ../migrations/236_operator_support_inbox.sql
\ir ../migrations/311_team_alerts.sql
\ir ../migrations/349_guard_ops_decisions.sql

do $$
declare
  actor uuid := gen_random_uuid(); shopper uuid := gen_random_uuid(); purchase uuid := gen_random_uuid();
  driver uuid := gen_random_uuid(); ticket uuid;
  first_message uuid := '00000000-0000-4000-8000-000000000001';
  follow_up uuid := '00000000-0000-4000-8000-000000000002';
begin
  assert not has_function_privilege('anon','public.cancel_dispatch_order(uuid,public.order_status_type,text)','execute');
  assert has_function_privilege('authenticated','public.cancel_dispatch_order(uuid,public.order_status_type,text)','execute');
  assert not has_function_privilege('anon','public.resolve_support_case(uuid,text,uuid,text)','execute');
  assert has_function_privilege('authenticated','public.resolve_support_case(uuid,text,uuid,text)','execute');
  assert not has_function_privilege('authenticated','public.resolve_support_case(uuid,text,text)','execute');
  insert into public.users(id) values (shopper),(actor);
  insert into public.drivers values(driver,'on_job');
  insert into public.orders(id,user_id,status,assigned_driver_id) values(purchase,shopper,'ready',driver);
  perform set_config('test.uid',shopper::text,true);
  perform set_config('test.role','customer',true);
  begin
    perform public.cancel_dispatch_order(purchase,'ready','Not allowed');
    raise exception 'Wrong role';
  exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
  perform set_config('test.uid',actor::text,true);
  perform set_config('test.role','dispatcher',true);
  perform public.advance_order_status(purchase,'picked_up',null);
  assert public.cancel_dispatch_order(purchase,'ready','Stale')='picked_up';
  assert (select status from public.orders where id=purchase)='picked_up';
  assert (select status from public.drivers where id=driver)='on_job';
  assert public.cancel_dispatch_order(purchase,'picked_up','Confirmed')='cancelled';
  assert public.cancel_dispatch_order(purchase,'picked_up','Retry')='cancelled';
  assert (select status from public.drivers where id=driver)='online';
  assert (select count(*) from public.order_status_events where order_id=purchase and status='cancelled')=1;
  assert (select cancel_reason from public.orders where id=purchase)='Confirmed';

  perform set_config('test.role','admin',true);
  insert into public.support_cases(customer_id,assigned_to) values(shopper,actor) returning id into ticket;
  -- Two customer messages with the same timestamp. An automatic reply is never the seen marker.
  insert into public.support_messages(id,user_id,case_id,body) values
    (first_message,shopper,ticket,'First'),(follow_up,shopper,ticket,'Second');
  insert into public.support_messages(user_id,case_id,body,from_support,automatic) values(shopper,ticket,'Auto',true,true);
  begin
    perform public.resolve_support_case(ticket,'explained',first_message,'Draft');
    raise exception 'Stale decision closed the case';
  exception when check_violation then assert sqlerrm='NEW_MESSAGE'; end;
  begin
    perform public.resolve_support_case(ticket,'explained',null,'Draft');
    raise exception 'Null accepted despite follow-up';
  exception when check_violation then assert sqlerrm='NEW_MESSAGE'; end;
  assert exists(select from private.support_waiting where case_id=ticket);
  assert (select status from public.support_cases where id=ticket)='open';
  assert not exists(select from public.support_case_events where case_id=ticket and event='resolved');
  perform set_config('test.uid',shopper::text,true);
  begin
    perform public.resolve_support_case(ticket,'explained',follow_up,'Draft');
    raise exception 'Other owner resolved';
  exception when check_violation then assert sqlerrm='CASE_OWNED'; end;
  perform set_config('test.uid',actor::text,true);
  perform public.resolve_support_case(ticket,'explained',follow_up,'Reviewed');
  perform public.resolve_support_case(ticket,'explained',follow_up,'Reviewed');
  assert not exists(select from private.support_waiting where case_id=ticket);
  assert (select count(*) from public.support_case_events where case_id=ticket and event='resolved')=1;
  insert into public.support_cases(customer_id,assigned_to) values(shopper,actor) returning id into ticket;
  perform public.resolve_support_case(ticket,'duplicate',null,null);
  assert (select status from public.support_cases where id=ticket)='resolved';
end $$;
rollback;
