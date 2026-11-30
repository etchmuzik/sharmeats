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
