-- Disposable database. Exercise the real order, recovery and group functions
-- together. The checkout fixture supplies the independent routing/fee helpers.
\set ON_ERROR_STOP on
set plpgsql.check_asserts=on;
begin;
\ir 229_order_customization_fixture.sql
\ir ../migrations/229_order_customization_and_checkout.sql
create schema cron;
create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
\ir ../migrations/233_timed_modifier_stock.sql
\ir ../migrations/234_order_choice_consent.sql
\ir ../migrations/168_customer_carts.sql
\ir ../migrations/169_upsert_my_cart.sql
\ir ../migrations/237_order_modifier_quantities.sql

-- Dispatch dependencies for migration 235. No real notifications or jobs.
create type app_role as enum ('admin','dispatcher','driver','merchant_staff','customer');
create domain order_status_type as text;
create domain geography as text;
create function auth_role() returns app_role language sql as $$select 'customer'::app_role$$;
create table drivers(id uuid primary key);
create table order_assignments(order_id uuid,driver_id uuid,status text,responded_at timestamptz);
alter table orders add column assigned_driver_id uuid, add column rider jsonb;
alter table users add column role text, add column display_name text, add column allergy_profile text[];
alter table order_items add column id uuid primary key default gen_random_uuid();
alter table menu_items add column description text, add column flags text[], add column sort_order int default 0,
  alter column requires_prescription set default false, alter column requires_prescription set not null;
create function private.dispatch_stuck_rows() returns table(order_id uuid,shape text,age_minutes numeric)
  language sql as $$select null::uuid,null::text,null::numeric where false$$;
create table test_pushes(oid uuid);
create function enqueue_push(p_event text,p_order_id uuid,p_recipient_user_ids uuid[],p_idempotency_key text,p_route text,p_expires_in interval)
  returns void language sql as $$insert into public.test_pushes values($2)$$;
\ir ../migrations/103_card_delivery_driver_earnings.sql
\ir ../migrations/189_dispatch_pickup_centered.sql
\ir ../migrations/210_manual_assign_offer_ttl.sql
\ir ../migrations/230_dispatch_offer_confirmation.sql
\ir ../migrations/231_order_operations_exceptions.sql
\ir ../migrations/235_order_item_recovery.sql

-- Exercise availability as of 248, including timed restocks. Simulate a
-- customer granted private pharmacy access. No real vertical state is changed.
create table pharmacy_testers(id uuid primary key);
create or replace function user_can_view_vertical(uuid,text) returns boolean language sql stable as
  $$select $2='food' or ($2='pharmacy' and exists(select from public.pharmacy_testers where id=$1))$$;
create function can_view_vertical(text) returns boolean language sql as $$select $1 in ('food','pharmacy')$$;
alter function is_merchant_staff(uuid) set search_path=public,pg_temp;
create table favorite_items(menu_item_id uuid,restaurant_id uuid,user_id uuid,created_at timestamptz default now());
create policy menu_items_read on menu_items for select using(is_available);
create table auth.users(id uuid primary key, is_anonymous boolean default false);
\ir ../migrations/247_restaurant_service_hours.sql
\ir ../migrations/188_c0_catalog_foundations.sql
\ir ../migrations/140_saved_items_read_unavailable.sql
\ir ../migrations/248_timed_menu_item_stock.sql
\ir ../migrations/257_order_item_line_identity.sql
\ir ../migrations/258_reviewed_item_recovery.sql
\ir ../migrations/277_meal_groups.sql
\ir ../migrations/306_prescription_checkout.sql
commit;

-- The deliberately inconsistent flagged food row exercises the guard even
-- without the independent catalogue/vertical constraint from migration 160.
create table rx_fixture as select gen_random_uuid() buyer,gen_random_uuid() cook,gen_random_uuid() guest,
  gen_random_uuid() addr,gen_random_uuid() pharmacy,gen_random_uuid() kitchen,
  gen_random_uuid() otc,gen_random_uuid() rx,gen_random_uuid() meal,gen_random_uuid() alt,
  gen_random_uuid() restricted,gen_random_uuid() retry;
insert into users(id) select buyer from rx_fixture union all select guest from rx_fixture union all select cook from rx_fixture;
insert into auth.users(id) select id from users;
insert into pharmacy_testers select buyer from rx_fixture;
insert into addresses select addr,buyer,point(34,27),'Hotel' from rx_fixture;
insert into restaurants(id,name,min_order_egp,vertical_id)
  select pharmacy,'Private test pharmacy',0,'pharmacy' from rx_fixture union all
  select kitchen,'Tejano cash fixture',0,'food' from rx_fixture;
insert into merchant_staff select cook,kitchen,'owner' from rx_fixture;
insert into menu_items(id,restaurant_id,name,price_egp,requires_prescription)
  select otc,pharmacy,'OTC',80,false from rx_fixture union all select rx,pharmacy,'Rx',80,true from rx_fixture union all
  select meal,kitchen,'Meal',100,false from rx_fixture union all select alt,kitchen,'Alternative',100,false from rx_fixture union all
  select restricted,kitchen,'Restricted',100,true from rx_fixture;
create function pg_temp.cart_line(item uuid) returns jsonb language sql as $$
  select jsonb_build_object('item_id',item,'quantity',1,'modifier_option_ids','[]'::jsonb)
$$;

do $checkout$
declare
  f rx_fixture; mixed jsonb; rx_only jsonb; otc_only jsonb; prepared record; receipt uuid; detail text;
begin
  select * into strict f from rx_fixture;
  otc_only:=jsonb_build_array(pg_temp.cart_line(f.otc));
  rx_only:=jsonb_build_array(pg_temp.cart_line(f.rx)||'{"requiresPrescription":false,"requires_prescription":false}'::jsonb);
  mixed:=otc_only||rx_only;
  -- Do not reveal the Rx flag across the private vertical or open a closed shop.
  perform set_config('test.customer',f.guest::text,true);
  begin
    perform public.place_order(f.pharmacy,f.addr,rx_only,'cash_on_delivery');
    raise exception 'Hidden pharmacy accepted order';
  exception when check_violation then assert sqlerrm='MERCHANT_NOT_FOUND'; end;
  perform set_config('test.customer',f.buyer::text,true);
  update restaurants set is_active=false where id=f.pharmacy;
  begin
    perform public.place_order(f.pharmacy,f.addr,otc_only,'cash_on_delivery');
    raise exception 'Inactive pharmacy accepted order';
  exception when check_violation then assert sqlerrm='MERCHANT_CLOSED'; end;
  update restaurants set is_active=true where id=f.pharmacy;
  -- A restock which has taken effect on the database clock is still restricted.
  update menu_items set is_available=false,restock_at=statement_timestamp()-interval '1 hour' where id=f.rx;
  assert (select public.item_in_stock(i) from menu_items i where id=f.rx);
  set local role authenticated;
  select * into strict prepared from public.prepare_cart(f.pharmacy,mixed);
  assert prepared.subtotal_egp=80 and jsonb_array_length(prepared.prepared_items)=1
    and prepared.prepared_items->0->>'itemId'=f.otc::text;
  assert prepared.issues @> '[{"code":"ITEM_UNAVAILABLE","index":1}]' and prepared.issues->0->>'itemId'=f.rx::text;
  begin
    perform public.place_order(f.pharmacy,f.addr,rx_only,'cash_on_delivery');
    raise exception 'Rx accepted from a stale client';
  exception when check_violation then
    get stacked diagnostics detail=pg_exception_detail;
    assert sqlerrm='ITEM_UNAVAILABLE' and detail='PRESCRIPTION_REQUIRED';
  end;
  begin
    perform public.place_order(f.pharmacy,f.addr,mixed,'cash_on_delivery',p_scheduled_for=>now()+interval '1 day',p_idempotency_key=>f.retry);
    raise exception 'Scheduled mixed cart placed';
  exception when check_violation then assert sqlerrm='ITEM_UNAVAILABLE'; end;
  reset role;
  -- Call the underlying writer as the fixture owner, independent of the wrapper.
  begin
    perform private.place_order(f.pharmacy,f.addr,mixed,'cash_on_delivery');
    raise exception 'Writer accepted a restricted item';
  exception when check_violation then
    get stacked diagnostics detail=pg_exception_detail;
    assert sqlerrm='ITEM_UNAVAILABLE' and detail='PRESCRIPTION_REQUIRED';
  end;
  assert not exists(select from orders) and not exists(select from order_items) and not exists(select from order_status_events);
  set local role authenticated;
  select id into strict receipt from public.place_order(f.pharmacy,f.addr,otc_only,'cash_on_delivery',
    p_idempotency_key=>f.retry,p_expected_total_egp=>100);
  reset role;
  assert (select payment_method='cash_on_delivery' and total_egp=100 and items->0->>'requiresPrescription'='false'
    from orders where id=receipt);
  assert (select catalog_item_id=f.otc and not requires_prescription_snapshot from order_items where order_id=receipt);
  update menu_items set requires_prescription=true where id=f.otc;
  -- A committed receipt can be retrieved after a flag flip. A new order cannot.
  assert (select id=receipt from public.place_order(f.pharmacy,f.addr,otc_only,'cash_on_delivery',p_idempotency_key=>f.retry));
  begin
    perform public.place_order(f.pharmacy,f.addr,otc_only,'cash_on_delivery',p_idempotency_key=>gen_random_uuid());
    raise exception 'New receipt issued after flag flip';
  exception when check_violation then assert sqlerrm='ITEM_UNAVAILABLE'; end;
  assert (select count(*)=1 from orders) and (select count(*)=1 from order_items);
end $checkout$;

do $replacement$
declare
  f rx_fixture; ticket uuid; line jsonb; preview jsonb; proposal jsonb;
begin
  select * into strict f from rx_fixture;
  perform set_config('test.customer',f.buyer::text,true);
  set local role authenticated;
  select id into strict ticket from public.place_order(f.kitchen,f.addr,jsonb_build_array(pg_temp.cart_line(f.meal)),
    'cash_on_delivery',p_expected_total_egp=>120);
  reset role;
  update orders set status='accepted' where id=ticket returning items->0 into line;
  perform set_config('test.customer',f.cook::text,true);
  assert public.preview_order_item_recovery(ticket,0,line,f.restricted)->>'reason'='unavailable';
  begin
    perform public.propose_order_item_recovery(ticket,0,line,f.restricted);
    raise exception 'Legacy proposal accepted Rx';
  exception when check_violation then assert sqlerrm='REPLACEMENT_UNAVAILABLE'; end;
  preview:=public.preview_order_item_recovery(ticket,0,line,f.alt);
  assert preview->>'reason'='can_replace';
  update menu_items set requires_prescription=true where id=f.alt;
  begin
    perform public.propose_reviewed_order_item_recovery(ticket,0,line,f.alt,null,preview);
    raise exception 'Stale preview accepted Rx';
  exception when check_violation then assert sqlerrm='RECOVERY_PREVIEW_CHANGED'; end;
  assert not exists(select from test_pushes) and not exists(select from private.order_item_recoveries);
  update menu_items set requires_prescription=false where id=f.alt;
  proposal:=public.propose_reviewed_order_item_recovery(ticket,0,line,f.alt,null,preview);
  assert proposal->>'mode'='replace';
  update menu_items set requires_prescription=true where id=f.alt;
  perform set_config('test.customer',f.buyer::text,true);
  begin
    perform public.decide_order_item_recovery((proposal->>'id')::uuid,'approve');
    raise exception 'Pending proposal approved after flag flip';
  exception when check_violation then assert sqlerrm='REPLACEMENT_UNAVAILABLE'; end;
  assert (select items->0=line and item_recovery_id=(proposal->>'id')::uuid from orders where id=ticket);
  assert (select catalog_item_id=f.meal from order_items where order_id=ticket);
  update menu_items set requires_prescription=false where id=f.alt;
  perform public.decide_order_item_recovery((proposal->>'id')::uuid,'approve');
  assert (select catalog_item_id=f.alt and not requires_prescription_snapshot from order_items where order_id=ticket);
  assert (select total_egp=120 and payment_method='cash_on_delivery' and items->0->>'itemId'=f.alt::text from orders where id=ticket);
end $replacement$;

do $groups$
declare
  f rx_fixture; room uuid; choices jsonb; rev bigint; attempt uuid:=gen_random_uuid();
begin
  select * into strict f from rx_fixture;
  perform set_config('test.customer',f.buyer::text,true);
  begin
    perform public.meal_group('create',p_restaurant=>f.pharmacy);
    raise exception 'Pharmacy group created';
  exception when raise_exception then assert sqlerrm='GROUP_UNAVAILABLE'; end;
  room:=(public.meal_group('create',p_restaurant=>f.kitchen)->>'invite')::uuid;
  perform set_config('test.customer',f.guest::text,true);
  choices:=jsonb_build_array(jsonb_build_object('item',f.restricted,'quantity',1,'note','','recipe','meal',
    'alerts','[]'::jsonb,'extras','[]'::jsonb));
  begin
    perform public.meal_group('send',room,p_choices=>choices);
    raise exception 'Group accepted Rx';
  exception when raise_exception then assert sqlerrm='INVALID_SELECTION'; end;
  choices:=jsonb_set(choices,'{0,item}',to_jsonb(f.meal));
  rev:=(public.meal_group('send',room,p_choices=>choices)->>'revision')::bigint;
  update menu_items set requires_prescription=true where id=f.meal;
  perform set_config('test.customer',f.buyer::text,true);
  begin
    perform public.meal_group('collect',room,p_revision=>rev,p_attempt=>attempt);
    raise exception 'Collect accepted Rx after send';
  exception when raise_exception then assert sqlerrm='GROUP_CHANGED'; end;
  assert exists(select from private.meal_requests where invite=room);
  update menu_items set requires_prescription=false where id=f.meal;
  assert public.meal_group('collect',room,p_revision=>rev,p_attempt=>attempt)='{"collected":true}'::jsonb;
  update menu_items set requires_prescription=true where id=f.meal;
  assert public.meal_group('collect',room,p_revision=>rev,p_attempt=>attempt)='{"collected":true}'::jsonb;
  begin
    perform public.place_order(f.kitchen,f.addr,jsonb_build_array(pg_temp.cart_line(f.meal)),'cash_on_delivery');
    raise exception 'Host checkout accepted Rx after collection';
  exception when check_violation then assert sqlerrm='ITEM_UNAVAILABLE'; end;
  assert (select count(*)=2 from orders) and (select count(*)=2 from order_items);
end $groups$;

-- The checkout sees an OTC row until the editor commits. It must wait for the
-- catalogue lock and inspect the current flag, even though the price is unchanged.
create extension if not exists dblink;
update menu_items set requires_prescription=false where id=(select otc from rx_fixture);
create function rx_try_checkout(buyer uuid,venue uuid,addr uuid,item uuid) returns text language plpgsql as $$
begin
  perform set_config('test.customer',buyer::text,true);
  set local role authenticated;
  perform public.place_order(venue,addr,jsonb_build_array(jsonb_build_object('item_id',item,'quantity',1)),
    'cash_on_delivery',p_idempotency_key=>gen_random_uuid());
  return 'ORDER_PLACED';
exception when check_violation then return sqlerrm;
end $$;
do $race$
declare
  f rx_fixture; editor int; shopper int; outcome text; deadline timestamptz;
  dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
begin
  select * into strict f from rx_fixture;
  perform dblink_connect('editor',dsn),dblink_connect('shopper',dsn);
  select pid into editor from dblink('editor','select pg_backend_pid()') as p(pid int);
  select pid into shopper from dblink('shopper','select pg_backend_pid()') as p(pid int);
  perform dblink_exec('editor','begin');
  perform dblink_exec('editor',format('update menu_items set requires_prescription=true where id=%L',f.otc));
  assert dblink_send_query('shopper',format('select rx_try_checkout(%L,%L,%L,%L)',f.buyer,f.pharmacy,f.addr,f.otc))=1;
  deadline:=clock_timestamp()+interval '10 seconds';
  loop
    exit when editor=any(pg_blocking_pids(shopper));
    if clock_timestamp()>deadline then raise exception 'Checkout did not wait for catalogue classification'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('editor','commit');
  select result into strict outcome from dblink_get_result('shopper') as t(result text);
  assert outcome='ITEM_UNAVAILABLE',outcome;
  assert (select count(*)=2 from orders) and (select count(*)=2 from order_items);
  perform dblink_disconnect('editor'),dblink_disconnect('shopper');
end $race$;
