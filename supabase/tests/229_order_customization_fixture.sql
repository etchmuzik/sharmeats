-- Thin fixtures for auth, routing, promo and PostGIS; the production order writer,
-- modifier validator, preparation and cash gate themselves execute below.
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$ select current_setting('test.customer',true)::uuid $$;
create domain dropoff_preference as text;
create domain allergy_key_type as text;
create domain zone_type as text;
create domain geometry as point;
create domain payment_kind_type as text;
create function st_x(geometry) returns float8 language sql immutable as $$ select ($1::point)[0] $$;
create function st_y(geometry) returns float8 language sql immutable as $$ select ($1::point)[1] $$;
create table users(id uuid primary key, is_blocked boolean default false, created_at timestamptz default now());
create table restaurants(id uuid primary key, name text, min_order_egp int, is_active boolean default true,
 is_open boolean default true, vertical_id text default 'food', accepts_cash boolean default true, accepts_card boolean default false,
 prep_time_high int default 30, fulfillment_type text default 'platform');
create table addresses(id uuid primary key,user_id uuid, geo point, label text);
create table menu_items(id uuid primary key, restaurant_id uuid, name text, price_egp int, image text,
 is_available boolean default true, sku text, barcode text, unit text, requires_prescription boolean);
create table modifiers(id uuid primary key, item_id uuid references menu_items, name text, style text, required boolean,
 min_select int, max_select int, sort_order int);
create table modifier_options(id uuid primary key, modifier_id uuid references modifiers, name text, price_delta_egp int,
 is_default boolean, sort_order int, icon text);
create table platform_settings(key text primary key,value jsonb);
create table orders(id uuid primary key default gen_random_uuid(), short_code text default 'SE-TICKET',user_id uuid,
 restaurant_id uuid,restaurant_name text,address_id uuid,address_snapshot jsonb,items jsonb,subtotal_egp int,
 delivery_fee_egp int,tax_egp int,service_fee_egp int,small_order_fee_egp int,tip_egp int,total_egp int,discount_egp int,
 promo_code text,payment_method_kind payment_kind_type,payment_label text,payment_method text,payment_status text,
 fulfillment_type text,dispatch_mode text,dropoff_geo point,zone zone_type,status text,history jsonb,eta_at timestamptz,
 sla_minutes int,kitchen_notes text,scheduled_for timestamptz,customer_phone text,idempotency_key uuid,
 dropoff_preference dropoff_preference,dropoff_note text,aggregate_allergens allergy_key_type[],placed_at timestamptz default now(),unique(user_id,idempotency_key));
create table order_items(order_id uuid,catalog_item_id uuid,name_snapshot text,unit_price_snapshot int,quantity int,
 modifiers_snapshot jsonb,line_total int,notes text,sku_snapshot text,barcode_snapshot text,unit_snapshot text,requires_prescription_snapshot boolean);
create table order_status_events(order_id uuid,status text,actor_role text,actor_id uuid,note text);
create table merchant_staff(profile_id uuid,restaurant_id uuid,staff_role text);
create function is_merchant_staff(uuid) returns boolean language sql stable as $$select exists(select from merchant_staff where restaurant_id=$1 and profile_id=auth.uid())$$;
create function is_merchant_manager(uuid) returns boolean language sql stable as $$select exists(select from merchant_staff where restaurant_id=$1 and profile_id=auth.uid() and staff_role='owner')$$;
create function user_can_view_vertical(uuid,text) returns boolean language sql stable as $$select $2='food'$$;
create function delivery_feasibility(uuid,point) returns table(in_range boolean,eta_minutes int) language sql as $$select true,35$$;
create function resolve_zone_nearest(point) returns zone_type language sql as $$select 'naama'::zone_type$$;
create function quote_delivery_fee(uuid,point,int) returns int language sql as $$select 20$$;
create function validate_promo(text,int) returns int language sql as $$select 0$$;
create function public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,dropoff_preference,text) returns void language sql as $$select$$;
\ir ../migrations/145_prepare_cart.sql
\ir ../migrations/214_place_order_aggregate_allergens.sql
\ir ../migrations/20260815044234_enforce_order_modifier_invariants.sql
\ir ../migrations/221_enforce_server_payment_gate.sql
