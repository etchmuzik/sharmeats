\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
create function public.auth_role() returns text language sql as $$ select current_setting('test.role',true) $$;
create table public.users(id uuid primary key, role text default 'customer', is_blocked boolean default false);
create function public.ops_can(cap text) returns boolean language sql stable as $$
 select public.auth_role()='dispatcher' and cap='dispatch_orders' and current_setting('test.dispatch_grant',true)='verified';
$$;
create table drivers(id uuid primary key, profile_id uuid, name text, is_active boolean default true);
create table orders(id uuid primary key, short_code text, status text, assigned_driver_id uuid,
  user_id uuid,restaurant_id uuid,vertical_id text);
create table merchant_staff(profile_id uuid,restaurant_id uuid);
create table notification_prefs(user_id uuid,transactional boolean);
create table order_status_events(order_id uuid, status text);
create table order_assignments(id uuid primary key, order_id uuid, driver_id uuid, status text,
  assigned_at timestamptz default now(), offer_expires_at timestamptz, responded_at timestamptz);
create table push_messages(id uuid primary key default gen_random_uuid(), event text, order_id uuid,
  recipient_user_ids uuid[], idempotency_key text unique, expires_at timestamptz, status text,
  suppression_reason text, settled_at timestamptz,queued_at timestamptz default now(),
  opened_at timestamptz, route text, vertical text);
create table push_tokens(id uuid primary key default gen_random_uuid(), user_id uuid, token text,
  platform text, updated_at timestamptz default now(), created_at timestamptz default now());
create table push_attempts(id uuid primary key default gen_random_uuid(), message_id uuid, push_token_id uuid,
  token_snapshot text, recipient_user_id uuid, attempt_no smallint, status text, claimed_at timestamptz, error_code text, next_attempt_at timestamptz);
create function public.enqueue_push(p_event text,p_order uuid,p_users uuid[],p_key text) returns uuid
language sql as $$ insert into push_messages(event,order_id,recipient_user_ids,idempotency_key,expires_at,status)
values(p_event,p_order,p_users,p_key,now()+interval '1 hour','queued') on conflict do nothing returning id $$;
create function public.settle_push_attempt(uuid,text,text,text,text) returns void language sql as
$$ update push_attempts set status=$2,error_code=$4 where id=$1 $$;
-- Load the real producer bodies to check the payload patch against both the
-- manual and automatic paths, without calling external providers.
set local check_function_bodies=off;
\ir ../migrations/212_register_push_token_reapply.sql
\ir ../migrations/175_notification_open.sql
\ir ../migrations/179_notification_inbox.sql
\ir ../migrations/189_dispatch_pickup_centered.sql
\ir ../migrations/210_manual_assign_offer_ttl.sql
create table customer_loyalty(user_id uuid,tier text);
create table driver_loyalty(driver_id uuid,tier text);
create table restaurant_settlements(id uuid primary key,restaurant_id uuid);
create table kyc_documents(id uuid primary key,subject_type text,subject_id uuid);
-- Migration 242 also updates the real loyalty trigger's producer payload.
create function public.notify_loyalty_tier_change() returns trigger language plpgsql as $$
declare v_uid uuid;
begin perform jsonb_build_object('event', 'tier_promoted', 'orderId', v_uid::text, 'route', null); return new; end $$;
\ir ../migrations/242_scoped_mobile_push.sql
\ir ../migrations/266_driver_offer_notification_fallbacks.sql
set local check_function_bodies=on;
create trigger notify_delivery_test after insert on order_status_events for each row execute function notify_order_status_event();
