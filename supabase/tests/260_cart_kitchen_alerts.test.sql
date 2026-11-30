\set ON_ERROR_STOP on
\ir 237_order_modifier_quantities.test.sql
begin;
\ir ../migrations/260_cart_kitchen_alerts.sql
-- Reuse the installed versioned cart and the historical row written via 237.
grant usage on schema auth to authenticated;
grant select on race_quantity_fixture to authenticated;
do $$begin
 assert not has_function_privilege('authenticated','private.upsert_my_cart(uuid,jsonb,text,bigint)','execute');
end$$;
set local role authenticated;
do $test$
declare
 f race_quantity_fixture; saved record; revision bigint;
begin
 select * into strict f from race_quantity_fixture;
 assert not has_function_privilege('anon','public.upsert_my_cart_with_allergens(uuid,jsonb,text,bigint,public.allergy_key_type[])','execute');
 assert not has_table_privilege('authenticated','customer_carts','update');
 perform set_config('test.customer',f.buyer::text,true);
 select version into strict revision from customer_carts where user_id=f.buyer and aggregate_allergens is null;
 select * into strict saved from upsert_my_cart_with_allergens(f.venue,jsonb_build_array(f.line),'صلصة منفصلة',
   revision,array['sesame','dairy','sesame']::allergy_key_type[]);
 assert saved.version=revision+1;
 assert (select count(*)=1 from customer_carts where user_id=f.buyer and cardinality(aggregate_allergens)=2
     and aggregate_allergens @> array['dairy','sesame']::allergy_key_type[] and kitchen_notes='صلصة منفصلة' and items->0=f.line);
 begin
   perform upsert_my_cart_with_allergens(f.venue,jsonb_build_array(f.line),'stale',revision,'{}');
   raise exception 'stale cart write accepted';
 exception when check_violation then assert sqlerrm='CART_VERSION_CONFLICT'; end;
 begin
   perform upsert_my_cart_with_allergens(f.venue,jsonb_build_array(f.line),'invalid',saved.version,array[null]::allergy_key_type[]);
   raise exception 'invalid array accepted';
 exception when check_violation then assert sqlerrm='INVALID_CART'; end;
 assert (select version=saved.version and kitchen_notes='صلصة منفصلة' from customer_carts where user_id=f.buyer);
 perform set_config('test.customer',f.owner_id::text,true);
 assert not exists(select from customer_carts where user_id=f.buyer);
 begin
   perform upsert_my_cart_with_allergens(f.venue,jsonb_build_array(f.line),'stale after delete',4,'{}');
   raise exception 'recreated a forgotten cart';
 exception when check_violation then assert sqlerrm='CART_VERSION_CONFLICT'; end;
 assert not exists(select from customer_carts);
 perform upsert_my_cart_with_allergens(f.venue,jsonb_build_array(f.line),'my own',0,'{}');
 assert (select count(*)=1 from customer_carts where user_id=f.owner_id and aggregate_allergens='{}'::allergy_key_type[]);
 perform set_config('test.customer',f.buyer::text,true);
 perform upsert_my_cart(f.venue,jsonb_build_array(f.line),null,saved.version);
 assert (select aggregate_allergens is null and version=saved.version+1 from customer_carts where user_id=f.buyer);
 perform upsert_my_cart_with_allergens(null,'[]',null,saved.version+1,array['sesame']::allergy_key_type[]);
 assert (select items='[]'::jsonb and aggregate_allergens is null and kitchen_notes is null from customer_carts where user_id=f.buyer);
end $test$;
rollback;
