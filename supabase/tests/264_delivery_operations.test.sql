-- Standalone fixture for the fleet report, with real PostGIS distances and Cairo time.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts=on;
set local timezone='UTC';
do $$ begin
 if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
 if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists (select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create extension postgis;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
create function public.auth_role() returns text language sql stable as $$ select nullif(current_setting('test.role',true),'') $$;
create function public.auth_aal() returns text language sql stable as $$ select current_setting('test.aal',true) $$;
create function public.has_verified_mfa_factor(uuid) returns boolean language sql stable as $$ select current_setting('test.mfa',true)='verified' $$;
create function public.ops_can(cap text) returns boolean language sql stable as $$
 select public.auth_aal()='aal2' and public.has_verified_mfa_factor(auth.uid()) and
   (public.auth_role()='admin' or (public.auth_role()='dispatcher' and cap=current_setting('test.grant',true)));
$$;
create function public.require_admin() returns void language plpgsql as $$
begin if public.auth_role() is distinct from 'admin' then raise exception 'NOT_AUTHORIZED'; end if; end; $$;
create table public.restaurants(id uuid primary key,geo geography(Point,4326));
create table public.drivers(id uuid primary key,name text,profile_id uuid,status text,is_active boolean,
  current_geo geography(Point,4326),last_ping_at timestamptz);
create table public.orders(id uuid primary key,short_code text,restaurant_id uuid references public.restaurants,
  assigned_driver_id uuid references public.drivers,dropoff_geo geography(Point,4326),
  status text,history jsonb,placed_at timestamptz,picked_up_at timestamptz,delivered_at timestamptz);
create table public.order_status_events(order_id uuid,status text,created_at timestamptz);
create table public.driver_earnings(order_id uuid primary key,driver_id uuid);
create table public.order_assignments(order_id uuid,driver_id uuid,status text,offer_expires_at timestamptz);
create table public.platform_settings(key text,value jsonb);
create temp table case_ids as select gen_random_uuid() as old_driver,gen_random_uuid() driver,gen_random_uuid() restaurant,
 gen_random_uuid() trip,gen_random_uuid() old_order,gen_random_uuid() cancelled,gen_random_uuid() missing,gen_random_uuid() open_order;
insert into public.restaurants select restaurant,'SRID=4326;POINT(34.3 27.9)'::geography from case_ids;
insert into public.drivers select old_driver,'Old driver',old_driver,'online',true,'SRID=4326;POINT(34.31 27.9)'::geography,now()-interval '1 day' from case_ids
 union all select driver,'Active driver',driver,'on_job',true,'SRID=4326;POINT(34.32 27.9)'::geography,now() from case_ids;
-- Legacy completion comes from its immutable timeline, with no recorded GPS route or company.
insert into public.orders(id,short_code,restaurant_id,assigned_driver_id,status,placed_at,dropoff_geo)
 select old_order,'OLD',restaurant,driver,'delivered','2026-10-29 23:20+03','SRID=4326;POINT(34.31 27.9)'::geography from case_ids;
insert into public.driver_earnings select old_order,old_driver from case_ids;
insert into public.order_status_events select old_order,'delivered','2026-10-29 23:30+02' from case_ids;
\ir ../migrations/264_delivery_operations.sql

do $tests$
declare
  x case_ids; a uuid; b uuid; dashboard jsonb; c jsonb; active jsonb; trip_row record; t timestamptz=clock_timestamp();
  from_at timestamptz = date_trunc('hour',now())-interval '2 hours';
  until_at timestamptz = date_trunc('hour',now())+interval '2 hours';
begin
  select * into x from case_ids;
  assert not has_table_privilege('authenticated','private.delivery_trip_meter','select');
  assert not has_table_privilege('authenticated','public.driver_company_history','insert');
  assert not has_function_privilege('anon','public.delivery_operations_report(timestamptz,timestamptz,text,uuid,uuid)','execute');
  perform set_config('test.role','customer',true);
  begin perform public.delivery_operations_report(from_at,until_at,'hour'); raise exception 'unauthorized report returned';
    exception when raise_exception then if sqlerrm <> 'NOT_AUTHORIZED' then raise; end if; end;

  perform set_config('test.role','admin',true);
  begin perform public.delivery_operations_report(from_at,until_at,'day'); raise exception 'unverified admin read returned';
    exception when raise_exception then if sqlerrm <> 'MFA_ENROLLMENT_REQUIRED' then raise; end if; end;
  perform set_config('test.mfa','verified',true);
  begin perform public.save_delivery_company('Denied',null); raise exception 'aal1 write returned';
    exception when raise_exception then if sqlerrm <> 'MFA_REQUIRED' then raise; end if; end;
  perform set_config('test.aal','aal2',true);
  a:=public.save_delivery_company('North fleet',null);
  b:=public.save_delivery_company('South fleet',12.5);
  perform public.set_driver_delivery_company(x.old_driver,a);
  perform public.set_driver_delivery_company(x.old_driver,a);
  assert (select count(*) from public.driver_company_history where driver_id=x.old_driver)=1;
  -- These drivers joined before the fixtures' historical time window.
  update public.driver_company_history set effective_at=from_at-interval '1 day';
  insert into public.driver_company_history values(x.driver,from_at-interval '1 day',b);
  insert into public.orders(id,short_code,restaurant_id,assigned_driver_id,status,placed_at,picked_up_at)
    values(x.trip,'CASH',x.restaurant,x.old_driver,'picked_up',t-interval '10 minutes',t-interval '80 seconds');
  perform set_config('test.uid',x.old_driver::text,true);
  perform public.record_delivery_fix(x.trip,t-interval '75 seconds',27.9,34.28,7);
  update public.orders set assigned_driver_id=x.driver where id=x.trip;
  assert not exists(select from private.delivery_trip_meter where order_id=x.trip);
  perform public.record_delivery_fix(x.trip,t-interval '70 seconds',27.9,34.29,7);
  assert not exists(select from private.delivery_trip_meter where order_id=x.trip);
  perform set_config('test.uid',x.driver::text,true);
  perform public.record_delivery_fix(x.trip,t-interval '70 seconds',27.9,34.3,7);
  perform public.record_delivery_fix(x.trip,t-interval '5 seconds',27.9,34.31,7);
  perform public.record_delivery_fix(x.trip,t-interval '5 seconds',27.9,34.32,7);
  perform public.record_delivery_fix(x.trip,t-interval '30 seconds',27.9,34.32,7);
  perform public.record_delivery_fix(x.trip,t-interval '10 seconds',27.9,34.32,120);
  assert (select samples from private.delivery_trip_meter where order_id=x.trip)=2;
  update public.orders set status='delivered',delivered_at=t where id=x.trip;
  assert not exists(select from private.delivery_trip_meter where order_id=x.trip);
  insert into public.orders(id,short_code,restaurant_id,status,placed_at)
    values(x.cancelled,'CANCEL',x.restaurant,'placed',t);
  update public.orders set status='cancelled' where id=x.cancelled;
  insert into public.orders(id,short_code,restaurant_id,assigned_driver_id,status,placed_at,delivered_at)
    values(x.missing,'NO-GPS',x.restaurant,x.driver,'delivered',t-interval '1 day',t);
  insert into public.orders(id,short_code,restaurant_id,assigned_driver_id,status,placed_at)
    values(x.open_order,'ACTIVE',x.restaurant,x.driver,'ready',t);
  insert into public.order_assignments values(x.open_order,x.driver,'accepted',null);

  dashboard:=public.delivery_operations_report(from_at,until_at,'hour');
  select j into c from jsonb_array_elements(dashboard->'companies') j where j->>'company_id'=b::text;
  assert (c->>'registered')::int=1 and (c->>'online')::int=1 and (c->>'on_job')::int=1;
  assert (c->>'active_drivers')::int=1 and (c->>'completed')::int=2 and (c->>'completed_cohort')::int=1
     and (c->>'placed_cohort')::int=2 and (c->>'all_completed')::int=2;
  assert (c->>'gps_km')::numeric between 0.9 and 1.1 and (c->>'missing_distance')::int=1;
  assert (c->>'commission_percent')::numeric=12.5;
  select j into active from jsonb_array_elements(dashboard->'drivers') j where j->>'id'=x.driver::text;
  assert active->>'order_reference'='ACTIVE' and (active->>'latitude')::numeric=27.9 and not (active->>'stale')::boolean;
  assert exists(select from jsonb_array_elements(dashboard->'drivers') j where j->>'id'=x.old_driver::text and (j->>'stale')::boolean);
  assert exists(select from jsonb_array_elements(dashboard->'companies') j where j->'company_id'='null' and (j->>'cancelled')::int=1);
  select * into strict trip_row from public.delivery_operations_deliveries(from_at,until_at,b,x.driver) r where r.order_id=x.trip;
  assert trip_row.distance_source='gps' and trip_row.company_id=b and trip_row.driver_id=x.driver;
  assert (select count(*) from public.delivery_operations_deliveries(from_at,until_at,b,x.driver,1,1))=1;
  assert (select distance_km is null and distance_source='unavailable' from public.delivery_operations_deliveries(from_at,until_at,b,x.driver) where order_id=x.missing);
  dashboard:=public.delivery_operations_report(from_at,until_at,'hour',a,x.old_driver);
  assert (select sum((j->>'completed')::int) from jsonb_array_elements(dashboard->'buckets') j)=0;
  assert jsonb_array_length(dashboard->'company_options')=2 and jsonb_array_length(dashboard->'driver_options')=2;

  -- A tiny middle segment cannot stand in for a complete route.
  declare partial uuid := gen_random_uuid();
  begin
    insert into public.orders(id,short_code,restaurant_id,assigned_driver_id,status,placed_at,picked_up_at)
      values(partial,'PARTIAL',x.restaurant,x.driver,'picked_up',t,t-interval '85 seconds');
    perform public.record_delivery_fix(partial,t-interval '60 seconds',27.9,34.3,7);
    perform public.record_delivery_fix(partial,t-interval '50 seconds',27.9,34.301,7);
    update public.orders set status='delivered',delivered_at=t where id=partial;
    assert (select distance_source='unavailable' from public.delivery_operations_deliveries(from_at,until_at) where order_id=partial);
  end;
  perform public.set_driver_delivery_company(x.driver,a);
  assert private.driver_company_at(x.driver,clock_timestamp())=a;
  assert (select company_id from public.delivery_operations_deliveries(from_at,until_at) where order_id=x.trip)=b;
  perform set_config('test.role','dispatcher',true);
  begin perform public.delivery_operations_report(from_at,until_at,'day'); raise exception 'dispatcher without grant saw reports';
    exception when raise_exception then if sqlerrm <> 'NOT_AUTHORIZED' then raise; end if; end;
  perform set_config('test.grant','dispatch_orders',true);
  dashboard:=public.delivery_operations_report(from_at,until_at,'day');
  assert not exists(select from jsonb_array_elements(dashboard->'company_options') j where j->>'commission_percent' is not null);
  assert not exists(select from jsonb_array_elements(dashboard->'companies') j where j->>'commission_percent' is not null);
  begin perform public.save_delivery_company('No',0); raise exception 'unauthorized write returned';
    exception when raise_exception then if sqlerrm <> 'NOT_AUTHORIZED' then raise; end if; end;

  insert into public.orders(id,short_code,restaurant_id,status,placed_at)
    values(gen_random_uuid(),'UNDATED',x.restaurant,'cancelled',t);
  dashboard:=public.delivery_operations_report(from_at,until_at,'day');
  assert dashboard->>'undated_terminal_orders'='1';
  insert into public.order_status_events select id,'cancelled',t from public.orders where short_code='UNDATED';
  dashboard:=public.delivery_operations_report(from_at,until_at,'day');
  assert dashboard->>'undated_terminal_orders'='0';
  -- The two local 23:00 hours when Cairo turns its clocks back are distinct.
  dashboard:=public.delivery_operations_report('2026-10-29 23:00+03','2026-10-30 00:00+02','hour');
  assert jsonb_array_length(dashboard->'buckets')=2;
  assert dashboard->'buckets'->0->>'placed'='1' and dashboard->'buckets'->1->>'completed'='1';
  select * into strict trip_row from public.delivery_operations_deliveries('2026-10-29 23:00+02','2026-10-30 00:00+02');
  assert trip_row.order_id=x.old_order and trip_row.driver_id=x.driver and trip_row.company_id is null and trip_row.distance_source='estimated';
  dashboard:=public.delivery_operations_report('2026-10-29 23:00+03','2026-10-29 23:30+02','day');
  assert dashboard->'buckets'->0->>'completed'='0'; -- exact end excluded
  assert private.cairo_delivery_bucket('week','2026-11-01 22:10+00')='2026-11-02 00:00+02'::timestamptz;
  assert private.cairo_delivery_bucket('month','2026-10-31 22:10+00')='2026-11-01 00:00+02'::timestamptz;
  assert private.cairo_delivery_bucket('day','2026-04-24 02:00+03')='2026-04-24 01:00+03'::timestamptz;
end;
$tests$;
rollback;
