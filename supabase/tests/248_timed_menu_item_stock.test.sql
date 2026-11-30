\set ON_ERROR_STOP on
set plpgsql.check_asserts=on;
begin;
\ir 229_order_customization_fixture.sql
\ir ../migrations/229_order_customization_and_checkout.sql
create schema cron;
create table cron.jobs(name text,schedule text,command text);
create function cron.schedule(text,text,text) returns void language sql as $$insert into cron.jobs values($1,$2,$3)$$;
\ir ../migrations/233_timed_modifier_stock.sql
\ir ../migrations/234_order_choice_consent.sql
\ir ../migrations/168_customer_carts.sql
\ir ../migrations/169_upsert_my_cart.sql
\ir ../migrations/237_order_modifier_quantities.sql
\ir ../migrations/247_restaurant_service_hours.sql
alter table menu_items add column description text,add column flags text[],add column sort_order int default 0;
create table favorite_items(menu_item_id uuid,restaurant_id uuid,user_id uuid,created_at timestamptz default now());
create type app_role as enum('customer','restaurant','admin');
create function auth_role() returns app_role language sql as $$select 'customer'::app_role$$;
create function can_view_vertical(text) returns boolean language sql as $$select $1='food'$$;
create or replace function is_merchant_staff(uuid) returns boolean language sql stable security definer set search_path='' as
$$select exists(select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=$1)$$;
create policy menu_items_read on public.menu_items for select using(is_available);
alter table menu_items enable row level security;
-- Match 153's parent-row visibility for nested customer reads.
alter table modifiers enable row level security;
create policy stock_fixture_visible_groups on modifiers for select using(exists(select from menu_items i where i.id=modifiers.item_id));
alter table modifier_options enable row level security;
create policy stock_fixture_visible_options on modifier_options for select using(exists(select from modifiers g where g.id=modifier_options.modifier_id));
grant select on restaurants,menu_items,modifiers,modifier_options to anon,authenticated;
grant update on menu_items to authenticated;
create policy menu_items_fixture_staff on menu_items for update using(is_merchant_staff(restaurant_id));
\ir ../migrations/188_c0_catalog_foundations.sql
\ir ../migrations/140_saved_items_read_unavailable.sql
\ir ../migrations/248_timed_menu_item_stock.sql
create table stock_fixture as select gen_random_uuid() venue,gen_random_uuid() other,gen_random_uuid() cook,gen_random_uuid() buyer,gen_random_uuid() foreign_cook,
 gen_random_uuid() dish,gen_random_uuid() grp,gen_random_uuid() opt,gen_random_uuid() address;
insert into users(id) select cook from stock_fixture union all select buyer from stock_fixture union all select foreign_cook from stock_fixture;
insert into restaurants(id,name,min_order_egp) select venue,'Kitchen',0 from stock_fixture union all select other,'Other kitchen',0 from stock_fixture;
insert into merchant_staff select cook,venue,'staff' from stock_fixture union all select foreign_cook,other,'staff' from stock_fixture;
insert into addresses select address,buyer,point(34,27),'Hotel' from stock_fixture;
insert into menu_items(id,restaurant_id,name,price_egp) select dish,venue,'Falafel',100 from stock_fixture;
insert into modifiers(id,item_id,name,required,min_select,max_select) select grp,dish,'Extras',false,0,1 from stock_fixture;
insert into modifier_options(id,modifier_id,name,price_delta_egp) select opt,grp,'Cheese',10 from stock_fixture;
insert into favorite_items(menu_item_id,restaurant_id,user_id) select dish,venue,buyer from stock_fixture;
commit;

do $test$
declare f stock_fixture; deadline timestamptz; prepared record; cart jsonb; o public.orders; key uuid:=gen_random_uuid(); receipt uuid;
begin
 select * into strict f from stock_fixture;
 cart:=jsonb_build_array(jsonb_build_object('item_id',f.dish,'quantity',1,'modifier_option_ids',jsonb_build_array(f.opt)));
 o.restaurant_id:=f.venue;
 assert not has_function_privilege('anon','public.merchant_set_menu_item_available(uuid,boolean,timestamptz,integer)','execute');
 assert not has_function_privilege('authenticated','private.restore_due_menu_item_stock()','execute');
 assert exists(select from cron.jobs where name='sharmeats-restore-dish-stock' and schedule='* * * * *');
 perform set_config('test.customer',f.foreign_cook::text,true);
 begin perform merchant_set_menu_item_available(f.dish,false,p_duration_minutes=>5);
  raise exception 'foreign cook set timer';exception when insufficient_privilege then null;end;
 perform set_config('test.customer',f.cook::text,true);
 begin perform merchant_set_menu_item_available(f.dish,false,now()+interval '1 day',5);
  raise exception 'ambiguous timer accepted';exception when check_violation then assert sqlerrm='INVALID_RESTOCK_TIME';end;
 begin perform merchant_set_menu_item_available(f.dish,true,p_duration_minutes=>1);
  raise exception 'timer attached to manual restock';exception when check_violation then assert sqlerrm='INVALID_RESTOCK_TIME';end;
 begin perform merchant_set_modifier_option_available(f.opt,false,p_duration_minutes=>10081);
  raise exception 'unbounded add-on preset';exception when check_violation then assert sqlerrm='INVALID_RESTOCK_TIME';end;
 execute 'set local role authenticated';
 begin update menu_items set restock_at=now()+interval '8 hours',is_available=false where id=f.dish;
  raise exception 'raw client scheduled a timer';exception when insufficient_privilege then assert sqlerrm='USE_STOCK_CONTROL';end;
 perform merchant_set_menu_item_available(f.dish,false,p_duration_minutes=>10);
 select restock_at into strict deadline from menu_items where id=f.dish and not item_in_stock(menu_items);
 assert deadline between clock_timestamp()+interval '9 minutes 58 seconds' and clock_timestamp()+interval '10 minutes';
 perform merchant_set_menu_item_available(f.dish,false,deadline); -- exact absolute replay
 assert (select restock_at=deadline from menu_items where id=f.dish);
 perform merchant_set_modifier_option_available(f.opt,false,p_duration_minutes=>1);
 assert (select not option_in_stock(modifier_options) and restock_at>clock_timestamp() from modifier_options where id=f.opt);
 perform merchant_set_modifier_option_available(f.opt,true);
 perform set_config('test.customer',f.buyer::text,true);
 assert not exists(select from menu_items where id=f.dish);
 assert not exists(select from modifier_options where id=f.opt),'a paused parent also conceals its extras';
 assert not exists(select from search_catalog('Falafel'));
 assert (select not is_available from my_favorite_items());
 select * into prepared from prepare_cart(f.venue,cart);
 assert prepared.issues @> '[{"code":"ITEM_UNAVAILABLE"}]';
 begin perform place_order(f.venue,f.address,cart,'cash_on_delivery',p_idempotency_key=>key);
  raise exception 'paused dish ordered';exception when check_violation then assert sqlerrm='ITEM_UNAVAILABLE';end;
 execute 'reset role';
 begin perform private.item_replacement_snapshot(o,'{"quantity":1}',f.dish);raise exception 'paused dish substituted';
 exception when check_violation then assert sqlerrm='REPLACEMENT_UNAVAILABLE';end;
 -- Simulate an overdue job. A privileged clock advance sets only the deadline.
 update menu_items set restock_at=clock_timestamp()-interval '2 seconds' where id=f.dish;
 execute 'set local role authenticated';
 assert (select not is_available and item_in_stock(menu_items) from menu_items where id=f.dish);
 assert (select option_in_stock(modifier_options) from modifier_options where id=f.opt),'extras become readable with their parent';
 assert (select is_available from search_catalog('Falafel')) and (select is_available from my_favorite_items());
 select * into prepared from prepare_cart(f.venue,cart);
 assert prepared.issues='[]' and prepared.subtotal_egp=110;
 select id into strict receipt from place_order(f.venue,f.address,cart,'cash_on_delivery',p_idempotency_key=>key);
 execute 'reset role';
 assert private.item_replacement_snapshot(o,'{"quantity":1}',f.dish)->>'itemId'=f.dish::text;
 perform private.restore_due_menu_item_stock(); perform private.restore_due_menu_item_stock();
 assert (select is_available and restock_at is null from menu_items where id=f.dish);
 assert (select count(*)=1 from menu_item_availability_events where menu_item_id=f.dish and source='system' and new_available);
 perform set_config('test.customer',f.cook::text,true);
 perform merchant_set_menu_item_available(f.dish,false,p_duration_minutes=>7);
 update menu_items set price_egp=101,is_available=false where id=f.dish;
 assert (select restock_at is not null from menu_items where id=f.dish),'unrelated full form cleared timer';
 update menu_items set is_available=false where id=f.dish;
 assert (select not is_available and restock_at is null from menu_items where id=f.dish),'legacy keep-sold-out lost';
 perform merchant_set_menu_item_available(f.dish,false,p_duration_minutes=>7);
 update menu_items set is_available=true where id=f.dish;
 assert (select is_available and restock_at is null from menu_items where id=f.dish),'legacy early restock failed';
 perform merchant_set_menu_item_available(f.dish,false);
 perform set_config('test.customer',f.buyer::text,true);
 assert (select id=receipt from place_order(f.venue,f.address,cart,'cash_on_delivery',p_idempotency_key=>key));
 assert (select count(*)=1 from orders);
 update users set is_blocked=true where id=f.cook;
 perform set_config('test.customer',f.cook::text,true);
 begin perform merchant_set_menu_item_available(f.dish,true);raise exception 'blocked cook set stock';exception when insufficient_privilege then null;end;
 update users set is_blocked=false where id=f.cook;
end $test$;

create extension dblink;
create function fixture_item_stock(action text) returns text language plpgsql as $$
declare f stock_fixture;
begin
 select * into strict f from stock_fixture;
 perform set_config('test.customer',f.cook::text,true);
 case action
  when 'manual' then perform merchant_set_menu_item_available(f.dish,false);
  when 'extend' then perform merchant_set_menu_item_available(f.dish,false,p_duration_minutes=>60);
  when 'sweep' then perform private.restore_due_menu_item_stock();
  when 'checkout' then
   perform set_config('test.customer',f.buyer::text,true);
   perform place_order(f.venue,f.address,jsonb_build_array(jsonb_build_object('item_id',f.dish,'quantity',1)),'cash_on_delivery',p_idempotency_key=>gen_random_uuid());
 end case;
 return 'OK';
exception when check_violation then return sqlerrm;
end $$;
do $race$
declare f stock_fixture; result text; steps text[]; owner_pid int; waiter_pid int; stop_at timestamptz;
 dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
begin
 select * into strict f from stock_fixture;
 perform dblink_connect('keeper',dsn),dblink_connect('race',dsn);
 select pid into owner_pid from dblink('keeper','select pg_backend_pid()') as r(pid int);
 select pid into waiter_pid from dblink('race','select pg_backend_pid()') as r(pid int);
 foreach steps slice 1 in array array[['extend','sweep'],['manual','sweep'],['sweep','manual'],['manual','checkout']] loop
   perform dblink_exec('keeper',$q$update menu_items set is_available=false,restock_at=clock_timestamp()-interval '1 hour'$q$);
   perform dblink_exec('keeper','begin');
   select msg into result from dblink('keeper',format('select fixture_item_stock(%L)',steps[1])) as r(msg text);
   assert result='OK',result;
   assert dblink_send_query('race',format('select fixture_item_stock(%L)',steps[2]))=1;
   if steps[2]='sweep' then
     -- The old deadline is visible, but the occupied venue is skipped.
     select msg into result from dblink_get_result('race') as r(msg text);
     assert result='OK',result;
   else
     stop_at:=clock_timestamp()+interval '10 seconds';
     loop
       exit when owner_pid=any(pg_blocking_pids(waiter_pid));
       if clock_timestamp()>stop_at then raise exception 'Stock authority did not serialize %',steps;end if;
       perform pg_sleep(0.01);
     end loop;
   end if;
   perform dblink_exec('keeper','commit');
   if steps[2]<>'sweep' then
     select msg into result from dblink_get_result('race') as r(msg text);
     assert result=case when steps[2]='checkout' then 'ITEM_UNAVAILABLE' else 'OK' end,result;
   end if;
   perform msg from dblink_get_result('race') as r(msg text);
   assert (select not item_in_stock(menu_items) from menu_items where id=f.dish),steps::text;
   assert (select (restock_at is not null)=(steps[1]='extend') from menu_items where id=f.dish);
 end loop;
 assert (select count(*)=1 from orders);
 perform dblink_disconnect('keeper'),dblink_disconnect('race');
end $race$;
