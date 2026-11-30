\set ON_ERROR_STOP on
\ir 235_order_item_recovery.test.sql
-- The small lifecycle fixture already has real role/hold/decision authorities.
-- Load the production checkout writer where the ordered ledger puts it.
begin;
set local check_function_bodies=off;
create domain dropoff_preference as text;
create domain allergy_key_type as text;
create function public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,dropoff_preference,text)
returns void language sql as $$select$$;
\ir ../migrations/214_place_order_aggregate_allergens.sql
alter function public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,dropoff_preference,text,allergy_key_type[]) set schema private;

create table line_fixture as select f.*,gen_random_uuid() duplicates,gen_random_uuid() legacy,gen_random_uuid() unique_legacy,
 jsonb_build_object('itemId',original,'name','Lime','quantity',2,'basePriceEgp',100,'lineTotalEgp',200,
   'modifierChoices','[]'::jsonb,'notes',null) as line from f;
insert into orders(id,restaurant_id,user_id,status,total_egp,items,payment_method,payment_status)
 select id,venue,buyer,'accepted',610,jsonb_build_array(line,line,jsonb_set(line,'{notes}','"Sauce separately"')),
        'cash_on_delivery','pending' from line_fixture cross join lateral (values(duplicates),(legacy),(unique_legacy)) oid(id);
insert into order_items(id,order_id,catalog_item_id,name_snapshot,quantity,unit_price_snapshot,modifiers_snapshot,line_total,notes)
 select gen_random_uuid(),o.id,v.original,'Lime',2,100,'[]',200,entry->>'notes'
 from orders o join line_fixture v on o.id in(v.duplicates,v.legacy,v.unique_legacy) cross join lateral jsonb_array_elements(o.items) entry;
-- Create a pending, formerly-approved-by-mode legacy proposal on a genuine tie.
select pg_temp.login(v.cook,'merchant_staff') from line_fixture v;
select propose_order_item_recovery(v.legacy,1,v.line,v.alt) from line_fixture v;
\ir ../migrations/257_order_item_line_identity.sql
set local check_function_bodies=on;

do $check$
declare v line_fixture; original_uuid uuid; chosen_uuid uuid; earlier uuid; p jsonb;
begin
 select * into strict v from line_fixture;
 assert not has_function_privilege('authenticated','private.item_recovery_order_item(public.orders,int,jsonb)','execute');
 -- Assign the lower UUID to position zero: the former ORDER BY id selected
 -- that row when staff chose the identical-looking meal at position one.
 with indexes as (
   select id,row_number() over(order by notes nulls first,id)-1 as ordinal
   from public.order_items where order_id=v.duplicates
 ) update order_items i set receipt_line_index=x.ordinal from indexes x where i.id=x.id;
 select id into strict original_uuid from order_items where order_id=v.duplicates and receipt_line_index=0;
 select id into strict chosen_uuid from order_items where order_id=v.duplicates and receipt_line_index=1;
 assert original_uuid < chosen_uuid;
 perform pg_temp.login(v.cook,'merchant_staff');
 p:=propose_order_item_recovery(v.duplicates,1,v.line,v.alt);
 assert p->>'mode'='replace';
 assert (select order_item_id=chosen_uuid from private.order_item_recoveries where id=(p->>'id')::uuid);
 perform pg_temp.login(v.buyer,'customer');
 perform decide_order_item_recovery((p->>'id')::uuid,'approve');
 perform decide_order_item_recovery((p->>'id')::uuid,'approve');
 assert (select catalog_item_id=v.original from order_items where id=original_uuid);
 assert (select catalog_item_id=v.alt from order_items where id=chosen_uuid);
 assert (select items->0=v.line and items->1->>'itemId'=v.alt::text and items->2->>'notes'='Sauce separately'
   and total_egp=610 and payment_status='pending' from orders where id=v.duplicates);
 -- A pre-migration tie stays held. The customer can cancel explicitly.
 p:=get_order_item_recovery(v.legacy);
 assert p->>'mode'='cancel_reorder' and p->>'status'='pending';
 begin perform decide_order_item_recovery((p->>'id')::uuid,'approve');raise exception 'Approved ambiguous old receipt';
 exception when check_violation then assert sqlerrm='PROPOSAL_CHANGED';end;
 assert (select status='accepted' and total_egp=610 from orders where id=v.legacy);
 perform pg_temp.login(v.cook,'merchant_staff');
 p:=propose_order_item_recovery(v.legacy,1,v.line,v.pricey,(p->>'id')::uuid);
 assert p->>'mode'='cancel_reorder';
 -- A single uniquely identifiable historical line retains the earlier feature.
 update orders set items=jsonb_build_array(v.line) where id=v.unique_legacy;
 delete from order_items where order_id=v.unique_legacy and id<>(select id from order_items where order_id=v.unique_legacy and notes is null order by id limit 1);
 p:=propose_order_item_recovery(v.unique_legacy,0,v.line,v.alt);
 assert p->>'mode'='replace';
 update menu_items set is_available=false where id=v.alt;
 perform pg_temp.login(v.buyer,'customer');
 begin perform decide_order_item_recovery((p->>'id')::uuid,'approve'); raise exception 'Approved unavailable replacement';
 exception when check_violation then assert sqlerrm='REPLACEMENT_UNAVAILABLE';end;
 update menu_items set is_available=true,price_egp=101 where id=v.alt;
 begin perform decide_order_item_recovery((p->>'id')::uuid,'approve');raise exception 'Approved changed price';
 exception when check_violation then assert sqlerrm='REPLACEMENT_CHANGED';end;
 update menu_items set price_egp=100 where id=v.alt;
 perform decide_order_item_recovery((p->>'id')::uuid,'approve');
 assert (select total_egp=610 from orders where id=v.unique_legacy);
end $check$;
commit;
