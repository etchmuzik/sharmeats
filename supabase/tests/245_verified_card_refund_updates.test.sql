\set ON_ERROR_STOP on
\ir 235_order_item_recovery.test.sql
begin;
-- Only the transport tables needed by the effective 242 audience functions.
create table push_tokens(id uuid,token text,user_id uuid);
create table push_messages(id uuid,event text,order_id uuid,route text,expires_at timestamptz);
create table push_attempts(id uuid,message_id uuid,recipient_user_id uuid,token_snapshot text,push_token_id uuid,status text);
create function public.notify_loyalty_tier_change() returns trigger language plpgsql as $$
declare v_uid uuid; begin perform jsonb_build_object('event', 'tier_promoted', 'orderId', v_uid::text, 'other',1);return new;end $$;
\ir ../migrations/242_scoped_mobile_push.sql
\ir ../migrations/245_verified_card_refund_updates.sql
do $test$
declare v f%rowtype; ticket uuid:=gen_random_uuid(); provider text:=gen_random_uuid()::text; line jsonb; suggestion jsonb; claim uuid;
begin
 select * into v from f;select items->0 into line from orders where orders.id=v.prepaid;
 insert into orders(id,restaurant_id,user_id,status,total_egp,items,payment_method,payment_status)
 values(ticket,v.venue,v.buyer,'accepted',210,jsonb_build_array(line),'card','paid');
 insert into order_items(order_id,catalog_item_id,name_snapshot,quantity,unit_price_snapshot,modifiers_snapshot,line_total)
 values(ticket,v.original,line->>'name',2,100,'[]',200);
 perform pg_temp.login(v.cook,'merchant_staff');
 suggestion:=propose_order_item_recovery(ticket,0,line,v.pricey);
 perform pg_temp.login(v.buyer,'customer');
 assert decide_order_item_recovery((suggestion->>'id')::uuid,'cancel_order')->>'refund_status'='review_required';
 assert decide_order_item_recovery((suggestion->>'id')::uuid,'cancel_order')->>'refund_status'='review_required';
 assert exists(select from private.order_ops_exceptions where order_id=ticket and owner_id=v.stranger and resolved_at is null), 'paid refund lacks an eligible owner';
 insert into order_refunds(order_id,amount_egp,status,actor_id) values(ticket,210,'requested',v.stranger) returning order_refunds.id into claim;
 assert get_order_item_recovery(ticket)->>'refund_status'='processing';
 assert not exists(select from fixture_pushes where oid=ticket and event='order_refunded');
 begin
  insert into order_refunds(order_id,amount_egp,status) values(ticket,210,'requested');
  raise exception 'Duplicate refund claim'; exception when unique_violation then null; end;
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 assert finalize_full_card_refund(claim,provider,null)=ticket;
 assert finalize_full_card_refund(claim,provider,null)=ticket;
 assert get_order_item_recovery(ticket)->>'refund_status'='refunded';
 assert (select count(*)=1 from order_refunds where order_id=ticket and status='succeeded' and amount_egp=210);
 assert (select count(*)=1 from fixture_pushes where oid=ticket and event='order_refunded' and recipients=array[v.buyer] and route='/order/'||ticket);
 assert private.push_surface_matches('order_refunded',ticket,null,v.buyer,'customer');
 assert not private.push_surface_matches('order_refunded',ticket,null,v.stranger,'customer');
 assert not private.push_surface_matches('order_refunded',ticket,null,v.buyer,'restaurant');
end;
$test$;
rollback;
