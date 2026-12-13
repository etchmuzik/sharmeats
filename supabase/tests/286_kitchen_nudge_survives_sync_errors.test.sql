\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema auth;
create schema private;
create schema cron;
create schema net;
create function cron.schedule(text,text,text) returns bigint language sql as $$ select 1::bigint $$;
create table public.users(id uuid primary key,role text,display_name text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
create function public.auth_role() returns text language sql stable as $$ select role from public.users where id=auth.uid() $$;
create table public.restaurants(id uuid primary key,phone text);
create table public.orders(id uuid primary key default gen_random_uuid(),user_id uuid,status text default 'placed',
  placed_at timestamptz default now()-interval '2 minutes',scheduled_for timestamptz,
  payment_method text default 'cash_on_delivery', payment_status text default 'pending', fulfillment_type text default 'platform',
  assigned_driver_id uuid,short_code text unique,restaurant_name text default 'Kitchen',restaurant_id uuid,total_egp int default 200);
create table public.order_assignments(order_id uuid,driver_id uuid,status text);
create table public.order_status_events(order_id uuid,status text,actor_role text,created_at timestamptz default now());
create table public.platform_settings(key text primary key,value jsonb);
create function private.dispatch_stuck_rows() returns table(order_id uuid,shape text,age_minutes numeric)
 language sql as $$ select null::uuid,null::text,null::numeric where false $$;
create table public.sent(destination text, message text);
create table public.ops_alert_deliveries(request_id bigint,alert_text text);
create function public.ops_alert(p_text text) returns void language plpgsql as $$
begin
  if p_text like '%#ERROR%' then raise exception 'Test transport outage'; end if;
  insert into public.sent values('ops',p_text);
end $$;
create function net.http_post(url text,body jsonb,headers jsonb) returns bigint language plpgsql as $$
begin
  insert into public.sent values(body->>'chat_id',body->>'text');
  return 123;
end $$;
insert into users values ('00000000-0000-0000-0000-000000000002','dispatcher','Dispatch');
insert into public.platform_settings values ('ops_notify_orders','false'),('dispatch_stuck_order_minutes','10');

\ir ../migrations/231_order_operations_exceptions.sql
\ir ../migrations/274_kitchen_unaccepted_nudge.sql

insert into orders(short_code) values ('OLD');
insert into private.kitchen_nudges(order_id,sent_at) select id,now()-interval '60 seconds' from orders;

\ir ../migrations/278_kitchen_escalation.sql
\ir ../migrations/286_kitchen_nudge_survives_sync_errors.sql

do $$
declare
  shop uuid:=gen_random_uuid(); first_order uuid; n int;
begin
  if has_function_privilege('authenticated','private.kitchen_nudge_unaccepted()','execute')
    or has_function_privilege('anon','private.kitchen_nudge_unaccepted()','execute')
    then raise exception 'kitchen nudge executable by clients'; end if;
  insert into public.restaurants values(shop,'+20 100 000 0000');
  insert into orders(short_code,restaurant_id) values ('FIRST',shop) returning id into first_order;
  -- Feed muted: the sync opens the case, nothing is paged yet.
  n:=private.kitchen_nudge_unaccepted();
  if n<>0 then raise exception 'muted feed sent'; end if;

  -- Break the incident sync the way a bad setting would.
  update public.platform_settings set value='"ten"' where key='dispatch_stuck_order_minutes';
  begin
    perform private.sync_order_ops_exceptions();
    raise exception 'test setup: sync did not fail';
  exception when invalid_text_representation then null; end;

  -- Unmuted with a failing sync: the job must not raise and must still page
  -- the case opened on the earlier tick.
  update public.platform_settings set value='true' where key='ops_notify_orders';
  n:=private.kitchen_nudge_unaccepted();
  if n<>1 or not exists(select from public.sent where message like '%#FIRST%')
    then raise exception 'failed sync stopped paging an open case (n=%)', n; end if;

  -- And it never pages the same case twice.
  n:=private.kitchen_nudge_unaccepted();
  if n<>0 then raise exception 'duplicate page after failed sync'; end if;
end $$;
rollback;
