\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create function auth.uid() returns uuid language sql as $$ select current_setting('test.uid')::uuid $$;
create type app_role as enum ('admin','dispatcher','driver','merchant_staff','customer');
create function auth_role() returns app_role language sql as $$ select current_setting('test.role')::app_role $$;
create domain geography as text;
create type order_status_type as enum ('placed','accepted','preparing','ready','picked_up','out_for_delivery','delivered','cancelled','rejected');
create table order_status_events(order_id uuid,status order_status_type,actor_role app_role,actor_id uuid,note text);
create function is_merchant_staff(uuid) returns boolean language sql as $$ select false $$;
create table drivers(id uuid primary key, profile_id uuid, status text, is_active boolean, is_verified boolean);
create table orders(id uuid primary key, assigned_driver_id uuid, rider jsonb, status order_status_type, user_id uuid, accepted_at timestamptz,ready_at timestamptz,picked_up_at timestamptz,delivered_at timestamptz,cancel_reason text, fulfillment_type text default 'platform',
 payment_method text default 'cash_on_delivery', payment_status text default 'pending', placed_at timestamptz default now(),
 restaurant_id uuid, zone text, dropoff_geo geography default 'dropoff', dispatch_eligible_at timestamptz, dispatch_mode text);
create table order_assignments(id uuid primary key default gen_random_uuid(), order_id uuid, driver_id uuid,
 status text, assigned_by text, assigned_by_id uuid, offer_expires_at timestamptz, assigned_at timestamptz default now(), responded_at timestamptz);
create table platform_settings(key text primary key,value jsonb);
create table zones(id text primary key,dispatch_mode text);
create table restaurants(id uuid,geo geography);
create table driver_loyalty(driver_id uuid, tier text, first_look_seconds integer);
create table push_log(id text);
create function enqueue_push(p_event text,p_order_id uuid,p_idempotency_key text) returns void language sql as $$ insert into push_log values(p_idempotency_key) $$;
create function rider_snapshot(uuid) returns jsonb language sql as $$ select jsonb_build_object('id',$1) $$;
create function driver_cod_capacity(uuid,uuid) returns table(outcome text,held_egp int,prospective_egp int,soft_limit_egp int,hard_limit_egp int,mode text)
 language sql as $$ select 'ok'::text, 0,0,0,0,'observe'::text $$;
create function log_cod_limit_event(uuid,uuid,text,int,int,int,int,text) returns void language sql as $$ select $$;
create function nearest_drivers(geography,int,int) returns table(driver_id uuid,distance_m integer)
 language sql as $$ select id,row_number() over(order by id)::integer from drivers where status='online' $$;

\ir ../migrations/103_card_delivery_driver_earnings.sql
\ir ../migrations/189_dispatch_pickup_centered.sql
\ir ../migrations/210_manual_assign_offer_ttl.sql

insert into orders(id,status,rider) values ('abc00000-0000-0000-0000-000000000001','ready','{"old":"pending"}');
\ir ../migrations/230_dispatch_offer_confirmation.sql

do $$
declare
  a uuid := '10000000-0000-0000-0000-000000000001'; b uuid := '10000000-0000-0000-0000-000000000002';
  o uuid := 'abc00000-0000-0000-0000-000000000001'; first_offer uuid; next_offer uuid; expired_offer uuid;
begin
  if (select rider is not null from orders where id=o) then raise exception 'legacy unaccepted rider still visible'; end if;
  insert into drivers values(a,a,'online',true,true),(b,b,'online',true,true);
  insert into platform_settings values('dispatch_mode','"auto"');
  perform set_config('test.uid',a::text,true),set_config('test.role','dispatcher',true);
  perform dispatch_offer_driver(o,a,null);
  perform dispatch_offer_driver(o,a,null);
  select id into strict first_offer from order_assignments where order_id=o;
  if (select rider is not null from orders where id=o) then raise exception 'unconfirmed rider published'; end if;

  perform set_config('test.role','driver',true);
  begin
    perform advance_order_status(o,'picked_up',null);
    raise exception 'pickup before offer acceptance';
  exception when check_violation then if sqlerrm <> 'ASSIGNMENT_NOT_ACCEPTED' then raise; end if; end;
  perform driver_respond(first_offer,false);
  perform driver_respond(first_offer,false);
  if dispatch_sweep() <> 1 then raise exception 'automatic re-offer missing'; end if;
  select id into strict next_offer from order_assignments where order_id=o and driver_id=b and status='offered';
  perform driver_respond(first_offer,false); -- late replay after re-offer
  if (select assigned_driver_id is distinct from b or rider is not null from orders where id=o) then
    raise exception 'decline replay changed the second offer'; end if;

  perform set_config('test.uid',b::text,true);
  update order_assignments set offer_expires_at=now() where id=next_offer;
  begin
    perform driver_respond(next_offer,true);
    raise exception 'accepted an expired offer';
  exception when check_violation then if sqlerrm <> 'OFFER_EXPIRED' then raise; end if; end;
  update platform_settings set value='"manual"' where key='dispatch_mode';
  perform dispatch_sweep();
  if (select status <> 'expired' from order_assignments where id=next_offer) or
     (select assigned_driver_id is not null or rider is not null from orders where id=o) then raise exception 'expiry did not clear pending rider'; end if;

  perform set_config('test.role','dispatcher',true);
  perform assign_driver(o,b);
  select id into strict next_offer from order_assignments where order_id=o and status='offered';
  perform set_config('test.role','driver',true);
  perform driver_respond(next_offer,true);
  perform driver_respond(next_offer,true);
  if (select rider is distinct from rider_snapshot(b) from orders where id=o) or (select count(*) from push_log) <> 1 then
    raise exception 'accepted rider or repeat-safe confirmation incorrect'; end if;

  insert into order_assignments(order_id,driver_id,status,offer_expires_at) values(o,a,'offered',null) returning id into expired_offer;
  perform dispatch_sweep();
  if (select status <> 'expired' from order_assignments where id=expired_offer) or
     (select assigned_driver_id is distinct from b or rider is distinct from rider_snapshot(b) from orders where id=o) then
    raise exception 'older overdue offer displaced the accepted rider'; end if;
  perform set_config('test.role','dispatcher',true);
  begin
    perform dispatch_offer_driver(o,a,next_offer);
    raise exception 'stale dispatcher action overwrote accepted rider';
  exception when check_violation then if sqlerrm <> 'OFFER_CHANGED' then raise; end if; end;
  perform set_config('test.role','driver',true);
  perform advance_order_status(o,'picked_up',null);
  perform set_config('test.role','dispatcher',true);
  begin
    perform assign_driver(o,a);
    raise exception 'created pickup offer after handoff';
  exception when check_violation then if sqlerrm <> 'ORDER_NOT_ASSIGNABLE' then raise; end if; end;

  insert into orders(id,status,fulfillment_type) values(gen_random_uuid(),'ready','self_delivery');
  insert into orders(id,status,payment_method) values(gen_random_uuid(),'ready','card');
  update platform_settings set value='"auto"' where key='dispatch_mode';
  if dispatch_sweep() <> 0 then raise exception 'routed self-delivery or unpaid card order'; end if;
end $$;
rollback;
