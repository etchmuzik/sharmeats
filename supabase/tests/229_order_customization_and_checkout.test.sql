\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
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
\ir ../migrations/229_order_customization_and_checkout.sql
\ir ../migrations/234_order_choice_consent.sql

create function pg_temp.opt(id uuid,name text,delta integer) returns jsonb language sql immutable as $$
 select jsonb_build_array(jsonb_build_object('id',id,'name',name,'price_delta_egp',delta,'is_default',false))
$$;
do $test$
declare
  venue uuid := gen_random_uuid(); buyer uuid := gen_random_uuid(); cook uuid := gen_random_uuid(); manager uuid := gen_random_uuid();
  addr uuid := gen_random_uuid(); item uuid := gen_random_uuid(); size_group uuid := gen_random_uuid();
  extra_group uuid := gen_random_uuid(); large uuid := gen_random_uuid(); cheese uuid := gen_random_uuid();
  key uuid := gen_random_uuid(); receipt uuid; actual record; line jsonb; cart jsonb; quote record;
begin
  insert into users(id) values(buyer),(manager),(cook);
  insert into merchant_staff values(manager,venue,'owner'),(cook,venue,'staff');
  insert into restaurants(id,name,min_order_egp) values(venue,'Local test kitchen',180);
  insert into menu_items(id,restaurant_id,name,price_egp) values(item,venue,'Meal',100);
  insert into addresses values(addr,buyer,point(34,27),'Hotel reception');
  insert into platform_settings values('service_fee_pct','10'),('small_order_fee_mode','"fee"'),('small_order_fee_egp','7');
  perform set_config('test.customer',manager::text,true);
  perform merchant_save_modifier_group(item,size_group,'Size','size',true,1,1,pg_temp.opt(large,'Large',20));
  perform merchant_save_modifier_group(item,extra_group,'Extras','addons',false,0,1,pg_temp.opt(cheese,'Cheese',10));
  update modifier_options set icon='cheese' where id=cheese;
  perform set_config('test.customer',cook::text,true);
  perform merchant_set_modifier_option_available(cheese,false);
  begin
    perform merchant_save_modifier_group(item,extra_group,'Extras','addons',false,0,1,pg_temp.opt(cheese,'Cheese',15));
    raise exception 'cook was allowed to change a price';
  exception when insufficient_privilege then null; end;
  perform set_config('test.customer',manager::text,true);
  perform merchant_save_modifier_group(item,extra_group,'Extras','addons',false,0,1,pg_temp.opt(cheese,'Cheese',15));
  assert (select not is_available and icon='cheese' and price_delta_egp=15 from modifier_options where id=cheese);
  line := jsonb_build_object('item_id',item,'quantity',1,'modifier_option_ids',jsonb_build_array(large,cheese),
     'expected_base_price_egp',100,'expected_modifier_prices',jsonb_build_object(large::text,20,cheese::text,15),'notes','بدون بصل / No onion');
  cart := jsonb_build_array(line);
  perform set_config('test.customer',buyer::text,true);
  begin
    perform merchant_set_modifier_option_available(cheese,true); raise exception 'buyer changed stock';
  exception when insufficient_privilege then null; end;
  select * into actual from prepare_cart(venue,cart);
  assert actual.issues @> '[{"index":0,"code":"MODIFIER_GONE"}]' and actual.subtotal_egp=120;
  select * into actual from prepare_cart(venue,jsonb_build_array(line || '{"modifier_option_ids":[]}'));
  assert actual.issues @> '[{"index":0,"code":"REQUIRED_MODIFIER_MISSING"}]';
  begin
    perform place_order(venue,addr,cart,'cash_on_delivery'); raise exception 'sold-out extra accepted';
  exception when check_violation then assert sqlerrm='MODIFIER_UNAVAILABLE'; end;
  perform set_config('test.customer',cook::text,true); perform merchant_set_modifier_option_available(cheese,true);
  perform set_config('test.customer',buyer::text,true);
  select * into quote from quote_checkout(venue,addr,135,5);
  assert quote.delivery_fee_egp=20 and quote.service_fee_egp=14 and quote.small_order_fee_egp=7 and quote.total_egp=181 and not quote.below_minimum;
  begin
    perform place_order(venue,addr,cart,'cash_on_delivery',p_tip=>5,p_idempotency_key=>key,p_expected_total_egp=>180);
    raise exception 'unexpected total accepted';
  exception when check_violation then assert sqlerrm='ORDER_PRICE_CHANGED'; end;
  assert not exists(select from orders) and not exists(select from order_items) and not exists(select from order_status_events);
  begin
    perform place_order(venue,addr,jsonb_build_array(line || jsonb_build_object('expected_modifier_prices',jsonb_build_object(large::text,25,cheese::text,10))),
      'cash_on_delivery',p_tip=>5,p_expected_total_egp=>181);
    raise exception 'offsetting changes accepted';
  exception when check_violation then assert sqlerrm='ORDER_PRICE_CHANGED'; end;
  line := line || jsonb_build_object('expected_item_name','Meal','expected_modifier_labels',
     jsonb_build_object(large::text,jsonb_build_array('Size','Large'),cheese::text,jsonb_build_array('Extras','Cheese')));
  cart := jsonb_build_array(line);
  update modifier_options set name='Peanut sauce' where id=cheese;
  begin
    perform place_order(venue,addr,cart,'cash_on_delivery',p_tip=>5,p_expected_total_egp=>181);
    raise exception 'same-price changed option placed';
  exception when check_violation then assert sqlerrm='ORDER_SELECTION_CHANGED'; end;
  update modifier_options set name='Cheese' where id=cheese;
  update modifiers set name='Remove' where id=extra_group;
  begin
    perform place_order(venue,addr,cart,'cash_on_delivery');
    raise exception 'same-price renamed group placed';
  exception when check_violation then assert sqlerrm='ORDER_SELECTION_CHANGED'; end;
  update modifiers set name='Extras' where id=extra_group;
  begin
    perform place_order(venue,addr,jsonb_build_array(line || jsonb_build_object('expected_item_name','Original meal')),'cash_on_delivery');
    raise exception 'same-price renamed dish placed';
  exception when check_violation then assert sqlerrm='ORDER_SELECTION_CHANGED'; end;
  assert not exists(select from orders) and not exists(select from order_items);
  select * into actual from place_order(venue,addr,cart,'cash_on_delivery',p_tip=>5,p_idempotency_key=>key,p_expected_total_egp=>181);
  receipt := actual.id;
  assert actual.total_egp=181;
  assert (select line_total=135 and notes='بدون بصل / No onion' and modifiers_snapshot @> '[{"modifierName":"Size","optionName":"Large"},{"modifierName":"Extras","optionName":"Cheese"}]' from order_items where order_id=receipt);
  assert (select items->0->>'notes'='بدون بصل / No onion' and address_snapshot->>'label'='Hotel reception' from orders where id=receipt);
  update modifier_options set is_available=false where id=cheese;
  select * into actual from place_order(venue,addr,cart,'cash_on_delivery',p_idempotency_key=>key,p_expected_total_egp=>1);
  assert actual.id=receipt and actual.total_egp=181;
  assert (select count(*)=1 from orders) and (select count(*)=1 from order_items) and (select count(*)=1 from order_status_events);
  assert (select count(*)=1 from pg_proc where pronamespace='public'::regnamespace and proname='place_order');
  assert not has_function_privilege('anon','public.merchant_set_modifier_option_available(uuid,boolean)','EXECUTE');
  assert not has_function_privilege('anon','public.quote_checkout(uuid,uuid,integer,integer,text)','EXECUTE');
end;
$test$;
rollback;
