\set ON_ERROR_STOP on
-- Disposable PostgreSQL fixture for migrations 353 and 354. Model the earlier
-- queue contracts (231, 266, 311) and compare against the real 254 scorecard.
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create schema auth;
create type public.app_role as enum ('admin','dispatcher','customer','merchant_staff','driver');
create type public.zone_type as enum ('naama','nabq');
create type public.order_status_type as enum
  ('placed','accepted','preparing','ready','picked_up','out_for_delivery','delivered','cancelled','rejected');
create table public.users(
  id uuid primary key, display_name text not null, role public.app_role, is_blocked boolean not null default false,
  verified boolean not null default true, dispatch_capability boolean not null default true
);
create table public.restaurants(
  id uuid primary key, name text not null, zone public.zone_type not null,
  onboarding_status text not null, created_at timestamptz not null default now()
);
create table public.drivers(id uuid primary key, name text not null, home_zone public.zone_type, status text not null);
create table public.orders(
  id uuid primary key default gen_random_uuid(), short_code text unique not null, restaurant_id uuid,
  restaurant_name text not null default 'Bay', assigned_driver_id uuid, status public.order_status_type not null,
  placed_at timestamptz not null default now()-interval '3 hours', eta_at timestamptz not null default now()-interval '1 hour',
  scheduled_for timestamptz, accepted_at timestamptz, delivered_at timestamptz, rating_food int
);
create table public.order_assignments(id uuid primary key, order_id uuid, driver_id uuid, status text);
create table public.order_status_events(
  order_id uuid, status public.order_status_type, actor_role public.app_role, actor_id uuid, created_at timestamptz
);
create table public.support_cases(id uuid primary key, priority text);
create table private.support_waiting(user_id uuid not null, case_id uuid, since timestamptz not null, reminded_at timestamptz);
create table private.removed_partners(kind text, record_id uuid);
create function private.is_removed(text,uuid) returns boolean language sql stable as $$
  select exists(select from private.removed_partners where kind=$1 and record_id=$2)
$$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.uid',true),'')::uuid
$$;
create function public.auth_role() returns public.app_role language sql stable as $$
  select u.role from public.users u where u.id=auth.uid() and not u.is_blocked
$$;
create function public.is_merchant_staff(uuid) returns boolean language sql stable as $$select false$$;
create function public.has_platform_capability(uuid,text) returns boolean language sql stable as $$
  select u.dispatch_capability and $2='dispatch_orders' from public.users u where u.id=$1
$$;
create function public.has_verified_mfa_factor(uuid) returns boolean language sql stable as $$
  select u.verified from public.users u where u.id=$1
$$;
create function public.ops_can(text) returns boolean language sql stable as $$
  select public.has_verified_mfa_factor(auth.uid()) and
    (public.auth_role()='admin' or (public.auth_role()='dispatcher' and public.has_platform_capability(auth.uid(),$1)))
$$;
create function public.order_ops_exception_queue()
returns table(order_id uuid,episode int,reasons text[],opened_at timestamptz,response_due_at timestamptz,
  owner_name text,ownership text,admin_override boolean,short_code text,restaurant_name text,status text)
language sql stable as $$
  select o.id,1,array['undispatched'],o.placed_at,o.placed_at+interval '10 minutes',
    null::text,'team'::text,false,o.short_code,o.restaurant_name,o.status::text
  from public.orders o where o.short_code like 'WAIT-%'
$$;
create function public.dispatch_offer_notification_issues()
returns table(offer_id uuid,order_code text,driver_name text,issue text,deadline timestamptz)
language sql stable as $$
  select a.id,o.short_code,d.name,'no_token'::text,now()+interval '1 minute'
  from public.order_assignments a join public.orders o on o.id=a.order_id
    join public.drivers d on d.id=a.driver_id where a.status='offered'
$$;
\ir ../migrations/254_evidenced_restaurant_scorecards.sql
\ir ../migrations/353_ops_workspace.sql
\ir ../migrations/354_ops_handover.sql

do $$
declare
  boss uuid:=gen_random_uuid(); agent uuid:=gen_random_uuid(); colleague uuid:=gen_random_uuid();
  blocked uuid:=gen_random_uuid(); missing_mfa uuid:=gen_random_uuid(); no_grant uuid:=gen_random_uuid();
  shopper uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid(); removed uuid:=gen_random_uuid();
  rider uuid:=gen_random_uuid(); removed_driver uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid();
  waiting uuid:=gen_random_uuid(); signoff uuid:=gen_random_uuid(); followup uuid:=gen_random_uuid();
  actor uuid; due timestamptz:=now()+interval '1 hour'; snapshot jsonb; report record; n int;
begin
  assert not has_function_privilege('anon','public.ops_shift_attention()','execute');
  assert not has_function_privilege('authenticated','private.require_shift_operator()','execute');
  assert not has_function_privilege('authenticated','private.shift_assignees(boolean)','execute');
  assert has_function_privilege('authenticated','public.ops_find(text,text,int)','execute');
  assert has_function_privilege('authenticated','public.ops_handover(boolean,int)','execute');
  assert not has_function_privilege('anon','public.save_ops_handover(uuid,int,text,uuid,uuid,timestamptz,text,boolean)','execute');
  assert not has_table_privilege('authenticated','private.ops_followups','select');
  assert not has_table_privilege('authenticated','private.ops_followup_events','insert');
  insert into public.users(id,display_name,role) values
    (boss,'Lead','admin'),(agent,'Shift A','dispatcher'),(colleague,'Shift B','dispatcher'),
    (shopper,'Shopper','customer'),(blocked,'Blocked','admin'),(missing_mfa,'No MFA','admin'),(no_grant,'No grant','dispatcher');
  update public.users set is_blocked=true where id=blocked;
  update public.users set verified=false where id=missing_mfa;
  update public.users set dispatch_capability=false where id=no_grant;
  foreach actor in array array[null::uuid,shopper,blocked,missing_mfa,no_grant] loop
    perform set_config('test.uid',coalesce(actor::text,''),true);
    begin
      perform public.ops_shift_attention();
      raise exception 'Unauthorized shift read';
    exception when insufficient_privilege then assert sqlerrm='OPS_ACCESS_REQUIRED'; end;
    begin
      perform public.save_ops_handover(signoff,0,'shift',null,boss,due,'Review shift',false);
      raise exception 'Unauthorized handover write';
    exception when insufficient_privilege then assert sqlerrm='OPS_ACCESS_REQUIRED'; end;
  end loop;

  perform set_config('test.uid',agent::text,true);
  insert into public.restaurants values
    (venue,'Bay Kitchen','naama','submitted',now()-interval '2 hours'),
    (removed,'Bay Kitchen','nabq','submitted',now()-interval '1 day');
  insert into public.drivers values(rider,'Bay Rider','naama','on_job'),(removed_driver,'Bay Rider','nabq','offline');
  insert into private.removed_partners values('restaurant',removed),('driver',removed_driver);
  insert into private.support_waiting(user_id,case_id,since) values(shopper,waiting,now()-interval '15 minutes');
  insert into public.orders(id,short_code,restaurant_id,status,assigned_driver_id) values
    (ticket,'SE-ABC',venue,'ready',rider);
  insert into public.order_assignments values(gen_random_uuid(),ticket,rider,'accepted');
  insert into public.orders(short_code,restaurant_id,status,assigned_driver_id) values
    ('SE-PICKED',venue,'picked_up',rider),('SE-OFFER',venue,'accepted',rider);
  insert into public.order_assignments select gen_random_uuid(),o.id,rider,'offered' from public.orders o where o.short_code='SE-OFFER';
  insert into public.orders(short_code,restaurant_id,status,assigned_driver_id,scheduled_for)
    values('SE-FUTURE',venue,'picked_up',rider,now()+interval '2 hours');
  insert into public.orders(short_code,restaurant_id,status,placed_at)
    select 'WAIT-'||i,venue,'accepted',now()-i*interval '1 hour' from generate_series(1,15) i;
  snapshot:=public.ops_shift_attention();
  assert not (snapshot ? 'support' or snapshot ? 'approvals');
  assert snapshot#>>'{urgent,count}'='15' and jsonb_array_length(snapshot#>'{urgent,items}')=8;
  assert snapshot#>>'{urgent,items,0,code}'='WAIT-15';
  assert (snapshot#>>'{urgent,oldest}')::timestamptz=now()-interval '15 hours';
  assert snapshot#>>'{alerts,count}'='1' and snapshot#>>'{alerts,items,0,code}'='SE-OFFER';
  assert snapshot#>>'{delayed,count}'='1' and jsonb_array_length(snapshot#>'{delayed,items}')=2;
  assert (select count(*) from public.ops_find('bay','all',0))=2;
  assert (select subtitle from public.ops_find('  BAY  ','restaurant',0))='naama';
  assert (select id from public.ops_find(rider::text,'rider',0))=rider;
  assert (select id from public.ops_find('se-AbC','order',0))=ticket;
  assert (select count(*) from public.ops_find('WAIT-','order',0))=13;
  assert (select count(*) from public.ops_find('WAIT-','order',1))=3;
  begin
    perform public.ops_find('x','all',0);
    raise exception 'Short query accepted';
  exception when check_violation then assert sqlerrm='INVALID_SEARCH'; end;
  begin
    perform public.ops_scorecard_orders(venue,7,'all',0);
    raise exception 'Dispatcher read admin metrics';
  exception when insufficient_privilege then assert sqlerrm='ADMIN_REQUIRED'; end;
  perform set_config('test.uid',boss::text,true);
  snapshot:=public.ops_shift_attention();
  assert snapshot#>>'{support,count}'='1' and snapshot#>>'{approvals,count}'='1';
  assert (snapshot#>>'{approvals,oldest}')::timestamptz=now()-interval '2 hours';

  -- Neither missing delivery evidence nor a customer-authored event establishes late delivery.
  insert into public.orders(short_code,restaurant_id,status,delivered_at,rating_food) values
    ('DONE-LATE',venue,'delivered',now()-interval '30 minutes',3),
    ('DONE-EVENT',venue,'delivered',null,5),('DONE-UNKNOWN',venue,'delivered',null,null),
    ('DONE-EARLY',venue,'delivered',now()-interval '2 hours',4),
    ('DONE-CANCEL',venue,'cancelled',null,null),('DONE-REJECT',venue,'rejected',null,null);
  insert into public.orders(short_code,restaurant_id,status,placed_at)
    values('DONE-OLD',venue,'cancelled',now()-interval '10 days'),('DONE-OTHER',removed,'cancelled',now());
  insert into public.order_status_events
    select id,'delivered','driver',rider,now()-interval '20 minutes' from public.orders where short_code='DONE-EVENT';
  insert into public.order_status_events
    select id,'delivered','customer',shopper,now()-interval '10 minutes' from public.orders where short_code='DONE-UNKNOWN';
  select * into report from public.restaurant_scorecard(venue,7);
  assert (select count(*) from public.ops_scorecard_orders(venue,7,'rejected',0))=report.rejected and report.rejected=1;
  assert (select count(*) from public.ops_scorecard_orders(venue,7,'cancelled',0))=report.cancelled and report.cancelled=1;
  assert (select count(*) from public.ops_scorecard_orders(venue,30,'cancelled',0))=2;
  assert (select array_agg(code order by code) from public.ops_scorecard_orders(venue,7,'late',0))=
    array['DONE-EVENT','DONE-LATE'] and report.on_time_rate=0.333;
  assert (select code from public.ops_scorecard_orders(venue,7,'rating',0))='DONE-LATE';
  assert (select count(*) from public.ops_scorecard_orders(venue,7,'all',0))=13;
  assert (select count(*) from public.ops_scorecard_orders(venue,7,'all',1))=report.orders-12;
  begin
    perform public.ops_scorecard_orders(venue,8,'all',0);
    raise exception 'Unsupported window';
  exception when check_violation then assert sqlerrm='INVALID_FILTER'; end;

  -- Only administrators can refer to the support inbox or partner queue.
  assert public.save_ops_handover(signoff,0,'support',waiting,boss,due,'Review case',false)=1;
  insert into public.support_cases values(waiting,'normal');
  insert into private.support_waiting(user_id,since)
    select gen_random_uuid(),now()-interval '2 hours' from generate_series(1,25);
  assert public.ops_waiting_position(signoff)=jsonb_build_object('page',1,'subject',waiting);
  update public.support_cases set priority='urgent' where id=waiting;
  assert public.ops_waiting_position(signoff)=jsonb_build_object('page',0,'subject',waiting);
  assert public.save_ops_handover(gen_random_uuid(),0,'restaurant',venue,boss,due,'Review menu',false)=1;
  assert public.save_ops_handover(gen_random_uuid(),0,'shift',null,boss,due,'Review shift',false)=1;
  begin
    perform public.save_ops_handover(signoff,1,'support',waiting,agent,due,'Review case',false);
    raise exception 'Dispatcher assigned to support';
  exception when check_violation then assert sqlerrm='INVALID_FOLLOW_UP'; end;
  perform set_config('test.uid',agent::text,true);
  begin
    perform public.ops_waiting_position(signoff);
    raise exception 'Dispatcher read support position';
  exception when insufficient_privilege then assert sqlerrm='ADMIN_REQUIRED'; end;
  snapshot:=public.ops_handover(false,0);
  assert snapshot->>'total'='0' and jsonb_array_length(snapshot->'staff')=3;
  begin
    perform public.save_ops_handover(gen_random_uuid(),0,'support',waiting,boss,due,'Review case',false);
    raise exception 'Dispatcher created support task';
  exception when check_violation then assert sqlerrm='INVALID_TASK'; end;
  foreach actor in array array[blocked,missing_mfa,no_grant,shopper] loop
    begin
      perform public.save_ops_handover(followup,0,'order',ticket,actor,due,'Review order',false);
      raise exception 'Ineligible owner';
    exception when check_violation then assert sqlerrm='INVALID_FOLLOW_UP'; end;
  end loop;
  begin
    perform public.save_ops_handover(followup,0,'order',ticket,agent,now(),'Check driver',false);
    raise exception 'Past deadline';
  exception when check_violation then assert sqlerrm='INVALID_FOLLOW_UP'; end;
  assert public.save_ops_handover(followup,0,'order',ticket,agent,due,'Check driver',false)=1;
  assert public.save_ops_handover(followup,0,'order',ticket,agent,due,'Check driver',false)=1;
  assert (select count(*) from private.ops_followup_events where task_id=followup)=1;
  perform set_config('test.uid',colleague::text,true);
  assert public.ops_handover(true,0)->>'total'='0';
  assert public.ops_handover(false,0)#>>'{items,0,can_edit}'='false';
  begin
    perform public.save_ops_handover(followup,1,'order',ticket,colleague,due,'Reassign order',false);
    raise exception 'Colleague edited another task';
  exception when insufficient_privilege then assert sqlerrm='TASK_NOT_AVAILABLE'; end;
  perform set_config('test.uid',agent::text,true);
  assert public.save_ops_handover(followup,1,'order',ticket,colleague,due,'Call driver',false)=2;
  begin
    perform public.save_ops_handover(followup,1,'order',ticket,agent,due,'Overwrite stale task',false);
    raise exception 'Stale revision accepted';
  exception when check_violation then assert sqlerrm='TASK_CHANGED'; end;
  perform set_config('test.uid',colleague::text,true);
  assert public.save_ops_handover(followup,2,'order',ticket,agent,due,'Check arrival',false)=3;
  assert public.save_ops_handover(followup,2,'order',ticket,agent,due,'Check arrival',false)=3;
  begin
    perform public.save_ops_handover(followup,3,'order',ticket,colleague,due,'Take it back',false);
    raise exception 'Lost owner edited task';
  exception when insufficient_privilege then assert sqlerrm='TASK_NOT_AVAILABLE'; end;
  perform set_config('test.uid',agent::text,true);
  assert public.save_ops_handover(followup,3,'order',ticket,null,null,null,true)=4;
  assert public.save_ops_handover(followup,3,'order',ticket,null,null,null,true)=4;
  assert (select count(*) from private.ops_followup_events where task_id=followup)=4;
  assert (select status from public.orders where id=ticket)='ready';
  assert public.ops_handover(false,0)->>'total'='0';
  perform set_config('test.uid',boss::text,true);
  assert public.save_ops_handover(signoff,1,'support',waiting,null,null,null,true)=2;
  assert public.ops_waiting_position(signoff) is null;
  assert exists(select from private.support_waiting where case_id=waiting);
  assert public.ops_handover(false,0)->>'total'='2';
  for n in 1..12 loop
    perform public.save_ops_handover(gen_random_uuid(),0,'shift',null,boss,due,'Check next shift',false);
  end loop;
  update private.ops_followups set due_at=now()-interval '1 minute' where kind='restaurant';
  snapshot:=public.ops_handover(true,0);
  assert snapshot->>'total'='14' and snapshot->>'overdue'='1' and jsonb_array_length(snapshot->'items')=12;
  assert snapshot#>>'{items,0,kind}'='restaurant' and snapshot#>>'{items,0,overdue}'='true';
  assert jsonb_array_length(public.ops_handover(true,1)->'items')=2;
end $$;

\ir ../../scripts/rollback-354-ops-handover.sql
\ir ../../scripts/rollback-353-ops-workspace.sql
do $$ begin
  assert to_regprocedure('public.ops_find(text,text,int)') is null;
  assert to_regprocedure('public.ops_handover(boolean,int)') is null;
  assert to_regprocedure('public.ops_waiting_position(uuid)') is null;
  assert to_regprocedure('private.require_shift_operator()') is null;
  assert (select count(*) from private.ops_followups)=16;
  assert (select count(*) from private.ops_followup_events)=20;
end $$;
\ir ../migrations/353_ops_workspace.sql
\ir ../migrations/354_ops_handover.sql
do $$ begin
  assert public.ops_handover(false,0)->>'total'='14';
  assert (select count(*) from private.ops_followup_events)=20;
end $$;
rollback;
