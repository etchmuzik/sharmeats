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

do $$
declare
  staff uuid:='00000000-0000-0000-0000-000000000002';
  shop uuid:=gen_random_uuid(); owner_order uuid; auto_order uuid; n int;
begin
  if has_function_privilege('anon','private.kitchen_backup_alert(text)','execute')
    or has_function_privilege('authenticated','private.page_waiting_kitchens(boolean)','execute')
    or has_function_privilege('authenticated','private.kitchen_nudge_unaccepted()','execute')
    then raise exception 'new worker accessible by client'; end if;
  insert into public.restaurants values(shop,'+20 100 000 0000');
  insert into orders(short_code,restaurant_id,restaurant_name) values ('MUTED',shop,'El <Fanar>') returning id into owner_order;
  insert into orders(short_code,placed_at) values ('FRESH',now()-interval '119 seconds');
  insert into orders(short_code,placed_at,scheduled_for) values ('FUTURE',now()-interval '1 day',now()+interval '1 minute');
  insert into orders(short_code,payment_method) values ('UNPAID','card');
  n:=private.kitchen_nudge_unaccepted();
  if n<>0 then raise exception 'muted feed sent'; end if;
  perform set_config('test.uid',staff::text,true);
  if (select count(*) from public.order_ops_exception_queue()) <> 2 or not exists(
    select from public.order_ops_exception_queue() where order_id=owner_order and ownership='team'
    and reasons=array['restaurant_confirmation'] and opened_at=now()) then raise exception 'missing or premature claimable case'; end if;
  update public.platform_settings set value='true' where key='ops_notify_orders';
  n:=private.kitchen_nudge_unaccepted();
  if n<>1 or not exists(
    select from public.sent where message like '%#MUTED El Fanar%call +20 100 000 0000%'
      and message like '%#review-'||owner_order||'-1') then raise exception 'alert did not link to dispatch episode'; end if;
  perform public.manage_order_ops_exception(owner_order,1,'claim');
  begin
    perform public.manage_order_ops_exception(owner_order,1,'resolve');
    raise exception 'timer/claim alone resolved a kitchen';
  exception when check_violation then if sqlerrm<>'RECOVERY_NOT_CONFIRMED' then raise; end if; end;
  insert into orders(short_code) values ('ERROR'),('DECLINE'),('UNOWNED');
  insert into orders(short_code,status) values ('AUTO','accepted') returning id into auto_order;
  insert into order_status_events values (auto_order,'accepted',null,now());
  n:=private.kitchen_nudge_unaccepted();
  if n<>4 or (select count(*) from public.order_ops_exception_queue())<>6
    then raise exception 'transport outage rolled back incident or auto-accept hid it'; end if;
  n:=private.kitchen_nudge_unaccepted();
  if n<>0 then raise exception 'duplicate first attempts'; end if;

  update orders set status='rejected' where short_code='DECLINE';
  update orders set status='preparing' where id=auto_order;
  insert into order_status_events values (auto_order,'preparing','merchant_staff',now());
  update private.kitchen_nudges set sent_at=now()-interval '59 seconds';
  n:=private.page_waiting_kitchens(true);
  if n<>0 then raise exception 'backup too early'; end if;
  update private.kitchen_nudges set sent_at=now()-interval '60 seconds';
  insert into public.platform_settings values ('secret_kitchen_backup_chat_id','"-999"'),('ops_alert_webhook_url','"https://api.telegram.org/test"');
  update public.platform_settings set value='false' where key='ops_notify_orders';
  n:=private.page_waiting_kitchens(true);
  if n<>0 then raise exception 'backup bypassed mute'; end if;
  update public.platform_settings set value='true' where key='ops_notify_orders';
  n:=private.page_waiting_kitchens(true);
  if n<>2 then raise exception 'backup eligibility changed'; end if;
  n:=private.page_waiting_kitchens(true);
  if n<>0 or (select count(*) from public.ops_alert_deliveries)<>2
     or (select count(*) from public.sent where destination='-999' and message ~ 'Backup dispatch needed.*#(ERROR|UNOWNED)')<>2
    then raise exception 'backup unlogged, stale or duplicated'; end if;
  perform private.kitchen_nudge_unaccepted();
  if exists(select from public.order_ops_exception_queue() where short_code in ('DECLINE','AUTO'))
     or not exists(select from public.order_ops_exception_queue() where order_id=owner_order and ownership='mine')
    then raise exception 'real kitchen action or case ownership lost'; end if;

  delete from public.platform_settings where key='secret_kitchen_backup_chat_id';
  update public.platform_settings set value='0' where key='kitchen_nudge_minutes';
  insert into orders(short_code) values ('FALLBACK');
  n:=private.kitchen_nudge_unaccepted();
  if n<>0 or not exists(
    select from public.order_ops_exception_queue() where short_code='FALLBACK') then raise exception 'muting removed the case'; end if;
  update public.platform_settings set value='2' where key='kitchen_nudge_minutes';
  perform private.kitchen_nudge_unaccepted();
  update private.kitchen_nudges set sent_at=now()-interval '60 seconds';
  n:=private.page_waiting_kitchens(true);
  if n<>1 or not exists(
    select from public.sent where destination='ops' and message like '%Backup dispatch needed%#FALLBACK%')
    then raise exception 'missing fallback without second chat'; end if;

  -- Reopen a resolved cause. Episode 1 had a backup, episode 2 starts clean.
  update orders set status='rejected' where short_code='FALLBACK';
  perform private.kitchen_nudge_unaccepted();
  update orders set status='placed' where short_code='FALLBACK';
  n:=private.kitchen_nudge_unaccepted();
  if n<>1 or not exists(select from public.sent where message like '%#FALLBACK%#review-%-2')
     or private.kitchen_nudge_unaccepted()<>0 or private.page_waiting_kitchens(true)<>0
    then raise exception 'new episode inherited an old page or deadline'; end if;
end $$;
rollback;
