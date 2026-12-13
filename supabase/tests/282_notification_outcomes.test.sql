\set ON_ERROR_STOP on
begin;
set plpgsql.check_asserts=on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema private;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function public.ops_can(text) returns boolean language sql stable as $$
  select current_setting('test.capability',true)=$1
$$;
create table public.users(id uuid primary key,is_blocked boolean);
create table public.drivers(profile_id uuid unique,is_active boolean,is_verified boolean);
create table public.restaurants(id uuid primary key,is_active boolean);
create table public.merchant_staff(restaurant_id uuid,profile_id uuid);
create table public.push_tokens(user_id uuid,app_surface text,expo_project_id uuid,token text);
create table public.orders(id uuid primary key,user_id uuid);
create table public.order_assignments(status text,offer_expires_at timestamptz,responded_at timestamptz);
create table private.order_ops_events(order_id uuid,episode int,event text,actor_id uuid,reasons text[],created_at timestamptz);
create table private.order_item_recoveries(order_id uuid,status text,created_at timestamptz,
  expires_at timestamptz,decided_at timestamptz,decided_by uuid);

\ir ../migrations/282_notification_outcomes.sql

do $$
declare
  actor uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid();
  t timestamptz:=statement_timestamp(); due timestamptz:=t-interval '1 hour'; sent timestamptz:=due-interval '10 minutes';
  driver uuid:=gen_random_uuid(); staff uuid:=gen_random_uuid(); blocked uuid:=gen_random_uuid();
  inactive uuid:=gen_random_uuid(); unverified uuid:=gen_random_uuid();
  restaurant uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  driver_project uuid:='85b2822a-7672-4a68-b7af-364773c5500c';
  kitchen_project uuid:='b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0';
  kitchen text[]:=array['restaurant_confirmation']; result record;
begin
  assert not has_function_privilege('anon','public.dispatch_notification_outcomes()','execute');
  assert has_function_privilege('authenticated','public.dispatch_notification_outcomes()','execute');
  perform set_config('test.capability','dispatch_orders',true);
  begin perform public.dispatch_notification_outcomes(); raise exception 'missing user allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('test.uid',actor::text,true);
  perform set_config('test.capability','other',true);
  begin perform public.dispatch_notification_outcomes(); raise exception 'non-dispatch user allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('test.capability','dispatch_orders',true);
  select * into strict result from public.dispatch_notification_outcomes();
  assert result.unanswered_offers=0 and result.kitchen_cases=0 and result.item_requests=0;
  assert result.eligible_drivers=0 and result.active_restaurants=0 and result.restaurants_missing_staff=0;
  insert into restaurants values(restaurant,true);
  select * into strict result from public.dispatch_notification_outcomes();
  assert result.eligible_drivers=0 and result.registered_drivers=0;
  assert result.registered_restaurants=0 and result.active_restaurants=1 and result.restaurants_missing_staff=1;
  insert into users values(driver,false),(staff,false),(blocked,true),(actor,false),(buyer,false),
    (inactive,false),(unverified,false);
  insert into drivers values(driver,true,true),(staff,true,true),(blocked,true,true),
    (null,true,true),(inactive,false,true),(unverified,true,false);
  insert into restaurants values(other,true),(blocked,true),(inactive,false),(buyer,true);
  insert into merchant_staff values(restaurant,staff),(restaurant,actor),(other,driver),
    (other,blocked),(blocked,blocked),(inactive,staff);
  -- Blocked staff, legacy registrations, invalid tokens and another app on
  -- the same account cannot cover an otherwise eligible driver or restaurant.
  insert into push_tokens values
    (blocked,'driver',driver_project,'ExpoPushToken[blocked]'),
    (blocked,'restaurant',kitchen_project,'ExpoPushToken[blocked-staff]'),
    (staff,null,null,'ExpoPushToken[legacy]'),
    (driver,null,null,'ExpoPushToken[legacy2]'),
    (staff,'driver',driver_project,'invalid'),
    (driver,'restaurant',kitchen_project,'invalid'),
    (driver,'customer','d3628b78-b35a-4d15-a48a-c12b9579b682','ExpoPushToken[customer]');
  select * into strict result from public.dispatch_notification_outcomes();
  assert result.registered_drivers=0 and result.eligible_drivers=2;
  assert result.registered_restaurants=0 and result.active_restaurants=4 and result.restaurants_missing_staff=2;
  insert into push_tokens values
    (driver,'driver',driver_project,'ExpoPushToken[first]'),
    (driver,'driver',driver_project,'ExponentPushToken[second]'),
    (staff,'restaurant',kitchen_project,'ExpoPushToken[staff]'),
    (staff,'restaurant',kitchen_project,'ExpoPushToken[staff2]'),
    (actor,'restaurant',kitchen_project,'ExpoPushToken[manager]');
  insert into orders values(ticket,buyer);
  insert into order_assignments values
    ('expired',due,due+interval '1 second'),('expired',null,due),('rejected',due,sent),
    ('expired',t-interval '24 hours',due),('offered',due,null),('accepted',due,sent);
  insert into private.order_ops_events values
    (ticket,1,'opened',null,kitchen,due),
    (ticket,1,'claimed',actor,kitchen,due+interval '60 seconds'),
    (ticket,1,'claimed',actor,kitchen,due+interval '60 seconds'),
    (ticket,2,'opened',null,kitchen,due+interval '10 minutes'),
    (ticket,2,'claimed',actor,kitchen,due+interval '11 minutes 1 second'),
    (ticket,3,'opened',null,kitchen,t-interval '60 seconds'),
    (ticket,3,'claimed',null,kitchen,t),
    (ticket,4,'opened',null,kitchen,t-interval '59 seconds'),
    (ticket,5,'opened',null,array['stale_offer'],due),
    (ticket,6,'opened',null,kitchen,t-interval '24 hours');
  insert into private.order_item_recoveries values
    (ticket,'approved',sent,due,due-interval '1 second',buyer),
    (ticket,'cancelled',sent,due,due-interval '1 minute',buyer),
    (ticket,'pending',sent,due,null,null),
    (ticket,'cancelled',sent,due,due,buyer),
    (ticket,'superseded',sent,due,due+interval '10 seconds',actor),
    (ticket,'superseded',sent,due,due-interval '1 second',actor),
    (ticket,'cancelled',sent,due,due-interval '1 second',actor),
    (ticket,'pending',sent,t+interval '1 minute',null,null),
    (ticket,'pending',sent-interval '1 day',due-interval '1 day',null,null);
  select * into strict result from public.dispatch_notification_outcomes();
  assert result.registered_drivers=1 and result.eligible_drivers=2;
  assert result.registered_restaurants=1 and result.active_restaurants=4 and result.restaurants_missing_staff=2;
  assert result.as_of=t and result.unanswered_offers=1;
  assert result.kitchen_claimed_60s=1 and result.kitchen_cases=3;
  assert result.item_decisions_on_time=2 and result.item_requests=5;
end $$;
rollback;
