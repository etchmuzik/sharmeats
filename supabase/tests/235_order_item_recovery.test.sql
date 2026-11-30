\set ON_ERROR_STOP on
set plpgsql.check_asserts=on;
begin;
\ir 230_order_dispatch_fixture.sql
\ir ../migrations/230_dispatch_offer_confirmation.sql
create schema private;
create schema cron;
create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
create table public.users(id uuid primary key, role text, display_name text, is_blocked boolean default false, allergy_profile text[] default '{}');
create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
alter table orders add column paymob_order_ref text,add column paymob_txn_id text;
create table order_refunds(id uuid primary key default gen_random_uuid(),order_id uuid references orders(id),amount_egp int,reason text,status text default 'requested',provider_ref text,provider_detail jsonb,actor_id uuid,created_at timestamptz default now());
\ir ../migrations/180_payment_integrity_reapply.sql
create table merchant_staff(profile_id uuid,restaurant_id uuid);
create or replace function is_merchant_staff(uuid) returns boolean language sql as $$select exists(select from merchant_staff where profile_id=auth.uid() and restaurant_id=$1)$$;
create function user_can_view_vertical(uuid,text) returns boolean language sql as $$select $2='food'$$;
alter table orders add column short_code text,add column restaurant_name text,add column total_egp int,add column items jsonb,add column kitchen_notes text,add column aggregate_allergens text[],add column scheduled_for timestamptz;
alter table order_status_events add column created_at timestamptz default now();
alter table restaurants add column vertical_id text default 'food',add column is_active boolean default true;
create table menu_items(id uuid primary key,restaurant_id uuid,is_available boolean default true,name text,price_egp int,
 sku text,barcode text,unit text,requires_prescription boolean default false,flags text[],description text);
create table order_items(id uuid primary key default gen_random_uuid(),order_id uuid,catalog_item_id uuid,name_snapshot text,unit_price_snapshot int,quantity int,modifiers_snapshot jsonb,line_total int,notes text,sku_snapshot text,barcode_snapshot text,unit_snapshot text,requires_prescription_snapshot boolean);
create table modifiers(id uuid primary key default gen_random_uuid(),item_id uuid);
create function private.dispatch_stuck_rows() returns table(order_id uuid,shape text,age_minutes numeric) language sql as $$select null::uuid,null::text,null::numeric where false$$;
create table fixture_pushes(event text,oid uuid,recipients uuid[],key text unique,route text);
create function enqueue_push(p_event text,p_order_id uuid,p_recipient_user_ids uuid[],p_idempotency_key text,p_route text,p_expires_in interval) returns void language sql as $$insert into public.fixture_pushes values($1,$2,$3,$4,$5) on conflict do nothing$$;
\ir ../migrations/231_order_operations_exceptions.sql
\ir ../migrations/235_order_item_recovery.sql
\ir ../migrations/239_pickup_hold_notifications.sql
create table f as select gen_random_uuid() buyer, gen_random_uuid() cook, gen_random_uuid() stranger,gen_random_uuid() venue,
 gen_random_uuid() original,gen_random_uuid() alt,gen_random_uuid() pricey,gen_random_uuid() ticket,gen_random_uuid() prepaid,gen_random_uuid() courier,gen_random_uuid() vehicle;
insert into users(id,role) select buyer,'customer' from f union all select cook,'merchant_staff' from f union all select stranger,'customer' from f;
insert into restaurants(id) select venue from f;
insert into merchant_staff select cook,venue from f;
insert into menu_items(id,restaurant_id,name,price_egp) select original,venue,'Lime',100 from f union all select alt,venue,'Orange',100 from f union all select pricey,venue,'Mango',130 from f;
insert into orders(id,restaurant_id,user_id,status,total_egp,items,payment_method,payment_status)
 select id,venue,buyer,'accepted',210,jsonb_build_array(jsonb_build_object('itemId',original,'name','Lime','quantity',2,'basePriceEgp',100,'lineTotalEgp',200,'modifierChoices','[]'::jsonb,'notes',null)),method,state
 from f cross join lateral (values(ticket,'cash_on_delivery','pending'),(prepaid,'card','paid')) o(id,method,state);
insert into users(id,role) select courier,'driver' from f;
insert into drivers(id,profile_id,status,is_verified,is_active) select vehicle,courier,'busy',true,true from f;
update orders o set assigned_driver_id=f.vehicle from f where o.id=f.ticket;
insert into order_assignments(order_id,driver_id,status) select ticket,vehicle,'accepted' from f;
insert into order_items(order_id,catalog_item_id,name_snapshot,quantity,unit_price_snapshot,modifiers_snapshot,line_total)
 select o.id,original,'Lime',2,100,'[]',200 from orders o,f;
create function pg_temp.login(uid uuid,role text) returns void language sql as $$select set_config('test.uid',uid::text,true),set_config('test.role',role,true)$$;

do $$
declare v f%rowtype; line jsonb; p jsonb; retry jsonb; expiry uuid; paid uuid; refund_id uuid;
begin
 select * into v from f; select items->0 into line from orders where id=v.ticket;
 perform pg_temp.login(v.stranger,'customer');
 begin perform propose_order_item_recovery(v.ticket,0,line,v.alt); raise exception 'foreign proposal accepted';
 exception when insufficient_privilege then null; end;
 perform pg_temp.login(v.cook,'merchant_staff');
 p:=propose_order_item_recovery(v.ticket,0,line,v.alt);
 assert p->>'mode'='replace' and p->'proposed_total_egp'='210' and p->'original_line'=line;
 assert p->'replacement_line'->>'name'='Orange' and (p->'replacement_line'->>'quantity')::int=2;
 retry:=propose_order_item_recovery(v.ticket,0,line,v.alt); assert retry->'id'=p->'id';
 assert (select count(*)=1 from fixture_pushes where recipients=array[v.buyer] and route='/order/'||v.ticket);
 assert (select count(*)=1 from fixture_pushes where event='driver_pickup_update' and recipients=array[v.courier]
   and key='driver_pickup_update:'||(p->>'id')||':held' and route='/job/'||v.ticket);
 perform pg_temp.login(v.courier,'driver');
 assert get_order_item_recovery(v.ticket) is null;
 perform pg_temp.login(v.cook,'merchant_staff');
 begin perform advance_order_status(v.ticket,'preparing',null); raise exception 'preparation continued';
 exception when check_violation then assert sqlerrm='CUSTOMER_ITEM_DECISION_PENDING'; end;
 begin insert into order_assignments(order_id,status) values(v.ticket,'offered'); raise exception 'offered while held';
 exception when check_violation then assert sqlerrm='CUSTOMER_ITEM_DECISION_PENDING'; end;
 assert auto_assign_order(v.ticket) is null;
 perform pg_temp.login(v.stranger,'customer');
 assert get_order_item_recovery(v.ticket) is null;
 begin perform decide_order_item_recovery((p->>'id')::uuid,'approve'); raise exception 'nonowner consent';
 exception when insufficient_privilege then null; end;
 perform pg_temp.login(v.buyer,'customer');
 update menu_items set name='Changed' where id=v.alt;
 begin perform decide_order_item_recovery((p->>'id')::uuid,'approve'); raise exception 'silently changed proposal';
 exception when check_violation then assert sqlerrm='REPLACEMENT_CHANGED'; end;
 update menu_items set name='Orange' where id=v.alt;
 expiry:=(p->>'id')::uuid;
 update private.order_item_recoveries set expires_at=statement_timestamp()-interval '1 minute' where id=expiry;
 assert get_order_item_recovery(v.ticket)->>'status'='expired';
 begin perform decide_order_item_recovery(expiry,'approve'); raise exception 'expired consent';
 exception when check_violation then assert sqlerrm='PROPOSAL_EXPIRED'; end;
 perform private.sync_order_ops_exceptions();
 assert (select reasons @> array['item_recovery_expired'] and resolved_at is null from private.order_ops_exceptions where order_id=v.ticket);
 update users set role='admin' where id=v.stranger;
 perform pg_temp.login(v.stranger,'admin');
 assert (select ownership='team' and admin_override from order_ops_exception_queue() where order_id=v.ticket);
 perform manage_order_ops_exception(v.ticket,1,'claim');
 assert (select ownership='mine' from order_ops_exception_queue() where order_id=v.ticket);
 begin perform manage_order_ops_exception(v.ticket,1,'resolve'); raise exception 'operator cleared unconfirmed expired choice';
 exception when check_violation then assert sqlerrm='RECOVERY_NOT_CONFIRMED'; end;
 assert (select items->0=line and item_recovery_id=expiry from orders where id=v.ticket);
 perform pg_temp.login(v.cook,'merchant_staff');
 p:=propose_order_item_recovery(v.ticket,0,line,v.alt,expiry);
 perform pg_temp.login(v.buyer,'customer');
 begin perform decide_order_item_recovery(expiry,'cancel_order'); raise exception 'stale proposal cancelled a new one';
 exception when check_violation then assert sqlerrm='PROPOSAL_CHANGED'; end;
 retry:=decide_order_item_recovery((p->>'id')::uuid,'approve'); assert retry->>'status'='approved';
 assert decide_order_item_recovery((p->>'id')::uuid,'approve')->>'status'='approved';
 assert (select count(*)=1 from fixture_pushes where event='driver_pickup_update' and recipients=array[v.courier]
   and key='driver_pickup_update:'||(p->>'id')||':released' and route='/job/'||v.ticket);
 assert (select count(*)=1 from fixture_pushes where event='merchant_ticket_update' and recipients=array[v.cook]
   and route='/order/'||v.ticket);
 assert not exists(select from fixture_pushes where event='driver_pickup_update' and oid=v.prepaid);
 assert (select items->0->>'name'='Orange' and item_recovery_id is null and total_egp=210 from orders where id=v.ticket);
 assert (select catalog_item_id=v.alt and line_total=200 from order_items where order_id=v.ticket);
 perform pg_temp.login(v.cook,'merchant_staff'); perform advance_order_status(v.ticket,'preparing',null);
 -- The prepaid bill remains captured and unchanged until an actual full provider refund is recorded.
 p:=propose_order_item_recovery(v.prepaid,0,line,v.pricey); paid:=(p->>'id')::uuid;
 assert p->>'mode'='cancel_reorder' and p->'proposed_total_egp'='null'::jsonb;
 perform pg_temp.login(v.buyer,'customer');
 begin perform decide_order_item_recovery(paid,'approve'); raise exception 'refunded or charged difference silently';
 exception when check_violation then assert sqlerrm='PROPOSAL_CHANGED'; end;
 assert decide_order_item_recovery(paid,'cancel_order')->>'refund_status'='review_required';
 assert (select status='cancelled' and payment_status='paid' and total_egp=210 and items->0=line and item_recovery_id is null from orders where id=v.prepaid);
 assert (select count(*)=1 from order_status_events where order_id=v.prepaid and status='cancelled' and actor_id=v.buyer);
 perform private.sync_order_ops_exceptions();
 assert (select reasons @> array['item_refund_review'] and resolved_at is null from private.order_ops_exceptions where order_id=v.prepaid);
 assert not private.order_ops_recovered(v.prepaid,array['item_refund_review']);
 insert into order_refunds(order_id,amount_egp) values(v.prepaid,210) returning id into refund_id;
 begin perform finalize_full_card_refund(refund_id,'fixture-receipt'); raise exception 'buyer finalized refund';
 exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 perform finalize_full_card_refund(refund_id,'fixture-receipt');
 assert get_order_item_recovery(v.prepaid)->>'refund_status'='refunded';
 perform private.sync_order_ops_exceptions();
 assert (select resolved_at is not null from private.order_ops_exceptions where order_id=v.prepaid);
 -- A price-changing cash decision uses cancellation and fresh checkout too.
 perform pg_temp.login(v.cook,'merchant_staff');
 select items->0 into line from orders where id=v.ticket;
 p:=propose_order_item_recovery(v.ticket,0,line,v.pricey,(get_order_item_recovery(v.ticket)->>'id')::uuid);
 assert p->>'mode'='cancel_reorder';
 update private.order_item_recoveries set expires_at=statement_timestamp()-interval '1 minute' where id=(p->>'id')::uuid;
 perform pg_temp.login(v.buyer,'customer');
 assert get_order_item_recovery(v.ticket)->>'status'='expired';
 assert decide_order_item_recovery((p->>'id')::uuid,'cancel_order')->>'refund_status'='not_needed';
 assert (select reasons=array['item_cancelled'] and resolved_at is not null from private.order_ops_exceptions where order_id=v.ticket);

end $$;

-- The decision row and the ticket must change once even if two devices choose
-- different actions before either sees the other's acknowledgement.
create table race as select gen_random_uuid() ticket, null::uuid proposal;
insert into orders(id,restaurant_id,user_id,status,total_egp,items,payment_method,payment_status)
 select r.ticket,v.venue,v.buyer,'accepted',210,pp.items,'cash_on_delivery','pending'
 from race r,f v,orders pp where pp.id=v.prepaid;
insert into order_items(order_id,catalog_item_id,name_snapshot,quantity,unit_price_snapshot,modifiers_snapshot,line_total)
 select r.ticket,v.original,'Lime',2,100,'[]',200 from race r,f v;
select pg_temp.login(cook,'merchant_staff') from f;
update race r set proposal=(propose_order_item_recovery(r.ticket,0,o.items->0,v.alt)->>'id')::uuid
 from f v,orders o where o.id=r.ticket;
create function decide_race(action text) returns text language plpgsql as $$
begin
 perform set_config('test.uid',(select buyer::text from f),true),set_config('test.role','customer',true);
 return decide_order_item_recovery((select proposal from race),action)->>'status';
exception when check_violation then return sqlerrm;
end $$;
commit;
create extension if not exists dblink;
do $$
declare dsn text := format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
 split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 first_pid int; second_pid int; deadline timestamptz; result text;
begin
 perform dblink_connect('accept',dsn),dblink_connect('cancel',dsn);
 select pid into first_pid from dblink('accept','select pg_backend_pid()') as x(pid int);
 select pid into second_pid from dblink('cancel','select pg_backend_pid()') as x(pid int);
 perform dblink_exec('accept','begin');
 select s into result from dblink('accept','select decide_race(''approve'')') as x(s text);
 assert result='approved';
 assert dblink_send_query('cancel','select decide_race(''cancel_order'')')=1;
 deadline:=clock_timestamp()+interval '5 seconds';
 loop
   exit when first_pid=any(pg_blocking_pids(second_pid));
   if clock_timestamp()>deadline then raise exception 'Competing consent did not wait'; end if;
   perform pg_sleep(0.01);
 end loop;
 perform dblink_exec('accept','commit');
 select s into result from dblink_get_result('cancel') as x(s text);
 assert result='PROPOSAL_CHANGED';
 assert (select o.status='accepted' and o.item_recovery_id is null and o.items->0->>'name'='Orange'
         from orders o join race r on r.ticket=o.id);
 perform dblink_disconnect('accept'),dblink_disconnect('cancel');
end $$;
