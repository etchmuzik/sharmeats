-- Exercise the live preparation, placement, cart persistence and manager functions.
\set ON_ERROR_STOP on
begin;
set plpgsql.check_asserts = on;
\ir 229_order_customization_fixture.sql
\ir ../migrations/229_order_customization_and_checkout.sql
create schema cron;
create function cron.schedule(text,text,text) returns void language sql as $$select$$;
\ir ../migrations/233_timed_modifier_stock.sql
\ir ../migrations/234_order_choice_consent.sql
\ir ../migrations/168_customer_carts.sql
\ir ../migrations/169_upsert_my_cart.sql
\ir ../migrations/237_order_modifier_quantities.sql

create table race_quantity_fixture(venue uuid, item uuid, owner_id uuid, buyer uuid, address_id uuid, addon uuid, cheese uuid, options jsonb, line jsonb);

do $test$
declare
  venue uuid := gen_random_uuid(); item uuid := gen_random_uuid(); owner_id uuid := gen_random_uuid();
  buyer uuid := gen_random_uuid(); address_id uuid := gen_random_uuid(); addon uuid := gen_random_uuid();
  cheese uuid := gen_random_uuid(); basil uuid := gen_random_uuid(); checkout_key uuid := gen_random_uuid();
  options jsonb; line jsonb; adjusted jsonb; invalid jsonb; ticket record; prepared record; expected_choice jsonb;
begin
  insert into users(id) values (buyer),(owner_id);
  insert into restaurants(id,name,min_order_egp) values (venue,'Kitchen',0);
  insert into merchant_staff values (owner_id,venue,'owner');
  insert into menu_items(id,restaurant_id,name,price_egp) values (item,venue,'Pizza',100);
  insert into addresses values (address_id,buyer,point(34,27),'Hotel entrance');
  perform set_config('test.customer',owner_id::text,true);
  options := jsonb_build_array(
    jsonb_build_object('id',cheese,'name','Cheese','price_delta_egp',12,'is_default',false,'max_quantity',3),
    jsonb_build_object('id',basil,'name','Basil','price_delta_egp',0,'is_default',false));
  perform merchant_save_modifier_group(item,addon,'Extras','addons',true,1,1,options);
  assert (select max_quantity=3 from modifier_options where id=cheese);
  assert (select max_quantity=1 from modifier_options where id=basil);
  -- An older merchant client edits the same group without erasing the cap.
  perform merchant_save_modifier_group(item,addon,'Extras','addons',true,1,1,options#-'{0,max_quantity}');
  assert (select max_quantity=3 from modifier_options where id=cheese);
  begin
    perform merchant_save_modifier_group(item,addon,'Sizes','size',true,1,1,options);
    raise exception 'size allowed repeated choices';
  exception when check_violation then assert sqlerrm='INVALID_MODIFIER_QUANTITY_LIMIT'; end;
  begin
    perform merchant_save_modifier_group(item,addon,'Extras','addons',true,1,1,jsonb_set(options,'{0,max_quantity}','3.5'));
    raise exception 'fractional cap accepted';
  exception when check_violation then assert sqlerrm='INVALID_MODIFIER_QUANTITY_LIMIT'; end;

  perform set_config('test.customer',buyer::text,true);
  line := jsonb_build_object('item_id',item,'quantity',2,'modifier_option_ids',jsonb_build_array(cheese),
    'modifier_quantities',jsonb_build_object(cheese::text,3),'notes','بدون بصل');
  perform upsert_my_cart(venue,jsonb_build_array(line),null,0);
  assert (select items->0=line from customer_carts where user_id=buyer);
  begin
    perform upsert_my_cart(venue,jsonb_build_array(jsonb_set(line,'{modifier_quantities}',jsonb_build_object(basil::text,2))),null,1);
    raise exception 'orphaned add-on quantities saved';
  exception when check_violation then assert sqlerrm='INVALID_CART'; end;
  assert (select version=1 from customer_carts where user_id=buyer);
  select * into prepared from prepare_cart(venue,jsonb_build_array(line));
  assert prepared.issues='[]'::jsonb and prepared.subtotal_egp=272;
  -- A client cannot present a unit price as its reviewed extended total.
  begin
    perform place_order(venue,address_id,jsonb_build_array(line || jsonb_build_object('expected_modifier_prices',
      jsonb_build_object(cheese::text,12))),'cash_on_delivery');
    raise exception 'underquoted multi-serving choice accepted';
  exception when check_violation then assert sqlerrm='ORDER_PRICE_CHANGED'; end;
  expected_choice := jsonb_build_object('optionId',cheese,'modifierId',addon,'modifierName','Extras',
     'optionName','3 × Cheese','priceDeltaEgp',36,'unitPriceDeltaEgp',12,'quantity',3,'catalogOptionName','Cheese');
  assert prepared.prepared_items->0->'modifierChoices' = jsonb_build_array(expected_choice);
  line := line || jsonb_build_object('expected_modifier_labels', jsonb_build_object(cheese::text,jsonb_build_array('Extras','Cheese')),
    'expected_modifier_prices', jsonb_build_object(cheese::text,36));

  foreach invalid in array array['0'::jsonb,'4','null','1.5','"3"'] loop
    adjusted := jsonb_set(line,array['modifier_quantities',cheese::text],invalid);
    select * into prepared from prepare_cart(venue,jsonb_build_array(adjusted));
    assert prepared.issues @> '[{"code":"MODIFIER_QUANTITY_CHANGED","index":0}]';
    begin
      perform place_order(venue,address_id,jsonb_build_array(adjusted),'cash_on_delivery');
      raise exception 'invalid quantity accepted';
    exception when check_violation then assert sqlerrm='MODIFIER_QUANTITY_INVALID'; end;
  end loop;
  adjusted := jsonb_set(line,'{modifier_quantities}',jsonb_build_object(basil::text,2));
  begin
    perform place_order(venue,address_id,jsonb_build_array(adjusted),'cash_on_delivery');
    raise exception 'extra count attached to an unselected option';
  exception when check_violation then assert sqlerrm='MODIFIER_QUANTITY_INVALID'; end;
  adjusted := jsonb_set(line,'{modifier_option_ids}',jsonb_build_array(cheese,basil));
  select * into prepared from prepare_cart(venue,jsonb_build_array(adjusted));
  assert prepared.issues @> '[{"code":"REQUIRED_MODIFIER_MISSING"}]';
  assert not exists(select from orders);

  select * into ticket from place_order(venue,address_id,jsonb_build_array(line),'cash_on_delivery',p_idempotency_key=>checkout_key);
  assert (select subtotal_egp=272 and items->0->'modifierChoices'=jsonb_build_array(expected_choice) from orders where id=ticket.id);
  assert (select quantity=2 and line_total=272 and modifiers_snapshot=jsonb_build_array(expected_choice) and notes='بدون بصل' from order_items where order_id=ticket.id);
  perform set_config('test.customer',owner_id::text,true);
  perform merchant_save_modifier_group(item,addon,'Extras','addons',true,1,1,jsonb_set(options,'{0,max_quantity}','1'));
  perform set_config('test.customer',buyer::text,true);
  select * into prepared from prepare_cart(venue,jsonb_build_array(line));
  assert prepared.subtotal_egp=224 and prepared.issues @> '[{"code":"MODIFIER_QUANTITY_CHANGED"}]';
  assert not ((prepared.prepared_items->0->'modifierChoices'->0) ? 'quantity');
  begin
    perform place_order(venue,address_id,jsonb_build_array(line),'cash_on_delivery');
    raise exception 'stale cap silently changed the order';
  exception when check_violation then assert sqlerrm='MODIFIER_QUANTITY_INVALID'; end;
  assert (select id=ticket.id from place_order(venue,address_id,jsonb_build_array(line),'cash_on_delivery',p_idempotency_key=>checkout_key));
  assert (select count(*)=1 from orders);
  select * into prepared from prepare_cart(venue,jsonb_build_array(line-'modifier_quantities'));
  assert prepared.issues='[]'::jsonb and prepared.subtotal_egp=224;
  -- Zero-price extras still retain the preparation quantity.
  perform set_config('test.customer',owner_id::text,true);
  perform merchant_save_modifier_group(item,addon,'Extras','addons',true,1,1,jsonb_set(options,'{1,max_quantity}','2'));
  perform set_config('test.customer',buyer::text,true);
  adjusted := jsonb_build_object('item_id',item,'quantity',1,'modifier_option_ids',jsonb_build_array(basil),
    'modifier_quantities',jsonb_build_object(basil::text,2));
  select * into prepared from prepare_cart(venue,jsonb_build_array(adjusted));
  assert prepared.subtotal_egp=100 and prepared.prepared_items->0->'modifierChoices' @>
    '[{"optionName":"2 × Basil","quantity":2,"priceDeltaEgp":0}]';

  insert into race_quantity_fixture values (venue,item,owner_id,buyer,address_id,addon,cheese,options,line);
  assert not has_function_privilege('authenticated','private.cart_modifier_amounts(uuid,uuid[],jsonb)','execute');
end;
$test$;
commit;

-- When the merchant is reducing a cap, a simultaneous checkout must wait for
-- that committed configuration before deciding whether the order is valid.
create extension dblink;
create function fixture_quantity_checkout() returns text language plpgsql as $$
declare f race_quantity_fixture%rowtype;
begin
  select * into strict f from race_quantity_fixture;
  perform set_config('test.customer',f.buyer::text,true);
  perform place_order(f.venue,f.address_id,jsonb_build_array(f.line),'cash_on_delivery');
  return 'PLACED';
exception when check_violation then return sqlerrm;
end $$;
do $race$
declare
  f race_quantity_fixture%rowtype;
  dsn text := format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
  manager_pid integer; checkout_pid integer; deadline timestamptz; result text;
begin
  select * into strict f from race_quantity_fixture;
  perform dblink_connect('menu',dsn), dblink_connect('checkout',dsn);
  select pid into manager_pid from dblink('menu','select pg_backend_pid()') as r(pid int);
  select pid into checkout_pid from dblink('checkout','select pg_backend_pid()') as r(pid int);
  perform dblink_exec('menu','begin');
  perform dblink_exec('menu',format('set local test.customer = %L',f.owner_id::text));
  perform id from dblink('menu',format('select merchant_save_modifier_group(%L,%L,%L,%L,true,1,1,%L::jsonb)',
      f.item,f.addon,'Extras','addons',jsonb_set(f.options,'{0,max_quantity}','1'))) as r(id uuid);
  assert dblink_send_query('checkout','select fixture_quantity_checkout()')=1;
  deadline := clock_timestamp()+interval '30 seconds';
  loop
    exit when manager_pid=any(pg_blocking_pids(checkout_pid));
    if clock_timestamp()>deadline then raise exception 'Checkout never waited for the menu editor'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('menu','commit');
  select msg into result from dblink_get_result('checkout') as r(msg text);
  assert result='MODIFIER_QUANTITY_INVALID',result;
  assert (select count(*)=1 from orders);
  perform dblink_disconnect('menu'),dblink_disconnect('checkout');
end;
$race$;

-- A kitchen must distinguish the same total number of extras across different meals.
begin;
do $portion_distribution$
declare
  f race_quantity_fixture%rowtype;
  two_portions jsonb; single_portion jsonb; receipt uuid;
begin
  select * into strict f from race_quantity_fixture;
  perform set_config('test.customer',f.owner_id::text,true);
  perform merchant_save_modifier_group(f.item,f.addon,'Extras','addons',true,1,1,f.options);
  perform set_config('test.customer',f.buyer::text,true);
  two_portions:=f.line||jsonb_build_object('quantity',1,'expected_modifier_prices',jsonb_build_object(f.cheese::text,24),'modifier_quantities',jsonb_build_object(f.cheese::text,2));
  single_portion:=(f.line-'modifier_quantities')||jsonb_build_object('quantity',2,'expected_modifier_prices',jsonb_build_object(f.cheese::text,12));
  select r.id into strict receipt from place_order(f.venue,f.address_id,jsonb_build_array(two_portions,single_portion),'cash_on_delivery') r;
  assert (select subtotal_egp=348 and jsonb_array_length(items)=2 from orders where id=receipt);
  assert (select count(*)=2 from order_items where order_id=receipt);
  assert exists(select 1 from order_items where order_id=receipt and quantity=1 and line_total=124
    and modifiers_snapshot->0->>'optionName'='2 × Cheese');
  assert exists(select 1 from order_items where order_id=receipt and quantity=2 and line_total=224
    and modifiers_snapshot->0->>'optionName'='Cheese');
end $portion_distribution$;
rollback;
