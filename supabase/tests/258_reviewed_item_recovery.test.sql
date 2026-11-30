\set ON_ERROR_STOP on
\ir 257_order_item_line_identity.test.sql
begin;
-- Match the 007 helper search path (the small 235 fixture uses an unqualified table).
alter function public.is_merchant_staff(uuid) set search_path=public,pg_temp;
-- The focused 235 fixture predates the 248 stock clock.
alter table public.menu_items add column restock_at timestamptz;
create function public.item_in_stock(public.menu_items) returns boolean language sql stable as $$
 select $1.is_available or coalesce($1.restock_at<=statement_timestamp(),false)
$$;
\ir ../migrations/258_reviewed_item_recovery.sql
create temporary table review_tickets as select v.*,gen_random_uuid() replacement_ticket,gen_random_uuid() cancellation_ticket from line_fixture v;
insert into orders(id,restaurant_id,user_id,status,total_egp,items,payment_method,payment_status)
 select oid,venue,buyer,'accepted',210,jsonb_build_array(line),'cash_on_delivery','pending'
 from review_tickets cross join lateral (values(replacement_ticket),(cancellation_ticket)) ids(oid);
insert into order_items(order_id,catalog_item_id,name_snapshot,quantity,unit_price_snapshot,modifiers_snapshot,line_total)
 select oid,original,'Lime',2,100,'[]',200 from review_tickets cross join lateral(values(replacement_ticket),(cancellation_ticket)) ids(oid);
commit;

begin read only;
select pg_temp.login(v.cook,'merchant_staff') from review_tickets v;
select (preview_order_item_recovery(replacement_ticket,0,line,alt)->>'reason'='can_replace') as read_only_preview from review_tickets \gset
\if :read_only_preview
\else
 \quit 1
\endif
commit;

begin;
do $test$
declare v review_tickets; checked jsonb; stale jsonb; cancel jsonb; receipt jsonb; again jsonb;
begin
 select * into strict v from review_tickets;
 assert not has_function_privilege('anon','public.preview_order_item_recovery(uuid,int,jsonb,uuid)','execute');
 assert not has_function_privilege('anon','public.propose_reviewed_order_item_recovery(uuid,int,jsonb,uuid,uuid,jsonb)','execute');
 assert not has_function_privilege('authenticated','private.item_replacement_line(public.menu_items,jsonb)','execute');
 perform pg_temp.login(v.stranger,'customer');
 begin perform preview_order_item_recovery(v.replacement_ticket,0,v.line,v.alt); raise exception 'foreign order was previewed';
 exception when insufficient_privilege then null; end;
 perform pg_temp.login(v.cook,'merchant_staff');
 checked:=preview_order_item_recovery(v.replacement_ticket,0,v.line,v.alt);
 assert checked->>'mode'='replace' and checked->>'reason'='can_replace' and (checked->>'order_total_egp')::int=210;
 assert (select count(*)=0 from fixture_pushes where oid=v.replacement_ticket);
 assert (select item_recovery_id is null from orders where id=v.replacement_ticket);

 stale:=preview_order_item_recovery(v.replacement_ticket,0,v.line,v.pricey);
 assert stale->>'reason'='different_price' and stale->>'mode'='cancel_reorder';
 begin perform propose_reviewed_order_item_recovery(v.replacement_ticket,0,v.line,v.pricey,null,stale);
   raise exception 'ineligible dish sent a silent cancellation'; exception when check_violation then assert sqlerrm='RECOVERY_PREVIEW_CHANGED'; end;
 update menu_items set name='Blood orange' where id=v.alt;
 begin perform propose_reviewed_order_item_recovery(v.replacement_ticket,0,v.line,v.alt,null,checked);
   raise exception 'renamed alternative used old consent'; exception when check_violation then assert sqlerrm='RECOVERY_PREVIEW_CHANGED'; end;
 update menu_items set name='Orange', is_available=false,restock_at=statement_timestamp()+interval '1 hour' where id=v.alt;
 assert preview_order_item_recovery(v.replacement_ticket,0,v.line,v.alt)->>'reason'='unavailable';
 begin perform propose_reviewed_order_item_recovery(v.replacement_ticket,0,v.line,v.alt,null,checked);
   raise exception 'unavailable replacement sent'; exception when check_violation then assert sqlerrm='RECOVERY_PREVIEW_CHANGED'; end;
 update menu_items set restock_at=statement_timestamp()-interval '1 second' where id=v.alt;
 insert into modifiers(item_id) values(v.alt);
 assert preview_order_item_recovery(v.replacement_ticket,0,v.line,v.alt)->>'reason'='requires_new_checkout';
 begin perform propose_reviewed_order_item_recovery(v.replacement_ticket,0,v.line,v.alt,null,checked);
   raise exception 'changed customization sent'; exception when check_violation then assert sqlerrm='RECOVERY_PREVIEW_CHANGED'; end;
 delete from modifiers where item_id=v.alt;
 assert (select count(*)=0 from private.order_item_recoveries where order_id=v.replacement_ticket);
 assert (select count(*)=0 from fixture_pushes where oid=v.replacement_ticket);
 assert (select item_recovery_id is null and total_egp=210 from orders where id=v.replacement_ticket);
 receipt:=propose_reviewed_order_item_recovery(v.replacement_ticket,0,v.line,v.alt,null,checked);
 assert receipt->>'mode'='replace' and receipt->>'status'='pending';
 update menu_items set price_egp=120 where id=v.alt;
 again:=propose_reviewed_order_item_recovery(v.replacement_ticket,0,v.line,v.alt,null,checked);
 assert again->'id'=receipt->'id';
 assert (select count(*)=1 from private.order_item_recoveries where order_id=v.replacement_ticket);
 assert (select count(*)=1 from fixture_pushes where oid=v.replacement_ticket and recipients=array[v.buyer]);
 cancel:=preview_order_item_recovery(v.cancellation_ticket,0,v.line,null);
 assert cancel->>'mode'='cancel_reorder' and cancel->>'reason'='cancel_requested';
 receipt:=propose_reviewed_order_item_recovery(v.cancellation_ticket,0,v.line,null,null,cancel);
 again:=propose_reviewed_order_item_recovery(v.cancellation_ticket,0,v.line,null,null,cancel);
 assert again->'id'=receipt->'id' and receipt->>'mode'='cancel_reorder';
 assert (select status='accepted' and total_egp=210 from orders where id=v.cancellation_ticket);
 perform pg_temp.login(v.buyer,'customer');
 perform decide_order_item_recovery((receipt->>'id')::uuid,'cancel_order');
 assert (select status='cancelled' from orders where id=v.cancellation_ticket);
end $test$;
rollback;
