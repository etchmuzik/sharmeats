-- Isolated DB. The last section exercises commit order in competing sessions.
\set ON_ERROR_STOP on
set plpgsql.check_asserts = on;
begin;
\ir 229_order_customization_fixture.sql
\ir ../migrations/229_order_customization_and_checkout.sql
create schema cron;
create table cron.jobs(name text, schedule text, command text);
create function cron.schedule(text,text,text) returns void language sql as $$insert into cron.jobs values ($1,$2,$3)$$;
\ir ../migrations/233_timed_modifier_stock.sql

create table fixtures as select gen_random_uuid() venue, gen_random_uuid() buyer, gen_random_uuid() cook,
 gen_random_uuid() item, gen_random_uuid() grp, gen_random_uuid() opt, gen_random_uuid() addr;
insert into users(id) select cook from fixtures union all select buyer from fixtures;
insert into restaurants(id,name,min_order_egp) select venue,'Kitchen',0 from fixtures;
insert into merchant_staff select cook,venue,'staff' from fixtures;
insert into addresses select addr,buyer,point(34,27),'Hotel' from fixtures;
insert into menu_items(id,restaurant_id,name,price_egp) select item,venue,'Pizza',100 from fixtures;
insert into modifiers(id,item_id,name,required,min_select,max_select) select grp,item,'Extras',false,0,1 from fixtures;
insert into modifier_options(id,modifier_id,name,price_delta_egp) select opt,grp,'Cheese',10 from fixtures;
alter table fixtures add column cart jsonb;
update fixtures set cart=jsonb_build_array(jsonb_build_object('item_id',item,'quantity',1,'modifier_option_ids',jsonb_build_array(opt)));
commit;

do $$
declare f fixtures%rowtype; prepared record;
begin
 select * into strict f from fixtures;
 assert (select schedule='* * * * *' and command='select private.restore_due_modifier_stock()' from cron.jobs);
 assert has_function_privilege('anon','public.option_in_stock(public.modifier_options)','execute')
   and not has_function_privilege('anon','public.merchant_set_modifier_option_available(uuid,boolean,timestamptz)','execute')
   and not has_function_privilege('authenticated','private.restore_due_modifier_stock()','execute');
 perform set_config('test.customer',f.buyer::text,true);
 begin
   perform merchant_set_modifier_option_available(f.opt,false,now()+interval '2 hours'); raise exception 'buyer paused stock';
 exception when insufficient_privilege then null; end;
 perform set_config('test.customer',f.cook::text,true);
 begin
   perform merchant_set_modifier_option_available(f.opt,true,now()+interval '2 hours'); raise exception 'invalid timer accepted';
 exception when check_violation then assert sqlerrm='INVALID_RESTOCK_TIME'; end;
 begin
   perform merchant_set_modifier_option_available(f.opt,false,now()-interval '1 hour'); raise exception 'past deadline accepted';
 exception when check_violation then assert sqlerrm='INVALID_RESTOCK_TIME'; end;
 perform merchant_set_modifier_option_available(f.opt,false,now()+interval '2 hours');
 assert not (select option_in_stock(o) from modifier_options o where o.id=f.opt);
 perform set_config('test.customer',f.buyer::text,true);
 select * into prepared from prepare_cart(f.venue,f.cart);
 assert prepared.issues @> '[{"code":"MODIFIER_GONE"}]' and prepared.subtotal_egp=100;
 begin
   perform place_order(f.venue,f.addr,f.cart,'cash_on_delivery'); raise exception 'paused option placed';
 exception when check_violation then assert sqlerrm='MODIFIER_UNAVAILABLE'; end;
 perform set_config('test.customer',f.cook::text,true);
 perform merchant_set_modifier_option_available(f.opt,true); -- old client, manual early restock
 assert (select is_available and restock_at is null from modifier_options where id=f.opt);
 perform merchant_set_modifier_option_available(f.opt,false,clock_timestamp()+interval '100 milliseconds');
end $$;

-- statement_timestamp advances between requests without any background job.
select pg_sleep(0.14);
do $$
declare f fixtures%rowtype; prepared record; receipt record;
begin
 select * into strict f from fixtures;
 assert (select option_in_stock(o) and not is_available from modifier_options o where o.id=f.opt);
 perform set_config('test.customer',f.buyer::text,true);
 select * into prepared from prepare_cart(f.venue,f.cart);
 assert prepared.issues='[]'::jsonb and prepared.subtotal_egp=110;
 select * into receipt from place_order(f.venue,f.addr,f.cart,'cash_on_delivery');
 assert receipt.id is not null and (select line_total=110 from order_items where order_id=receipt.id);
 perform private.restore_due_modifier_stock();
 perform private.restore_due_modifier_stock();
 assert (select is_available and restock_at is null from modifier_options where id=f.opt);
end $$;

-- Hold the manual override uncommitted while the sweep sees a previously due
-- row, then verify PostgreSQL rechecks the latest version. Run the reverse lock
-- order as well. All operations execute against the actual migration functions.
create extension dblink;
create function fixture_stock(p_state text) returns text language plpgsql as $$
declare f fixtures%rowtype;
begin
 select * into strict f from fixtures;
 perform set_config('test.customer',f.cook::text,true);
 case p_state
 when 'sweep' then perform private.restore_due_modifier_stock();
 when 'checkout' then
   perform set_config('test.customer',f.buyer::text,true);
   begin
     perform place_order(f.venue,f.addr,f.cart,'cash_on_delivery');
   exception when check_violation then return sqlerrm; end;
 when 'manual' then perform merchant_set_modifier_option_available(f.opt,false);
 when 'extend' then perform merchant_set_modifier_option_available(f.opt,false,now()+interval '1 day');
 end case;
 return 'OK';
end $$;

do $$
declare dsn text := format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
 split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 first_pid int; waiter int; limit_at timestamptz; actions text[]; first_action text; next_action text; result text;
begin
 perform dblink_connect('stock_a',dsn),dblink_connect('stock_b',dsn);
 select pid into first_pid from dblink('stock_a','select pg_backend_pid()') as c(pid int);
 select pid into waiter from dblink('stock_b','select pg_backend_pid()') as c(pid int);
 foreach actions slice 1 in array array[['manual','sweep'],['extend','sweep'],['sweep','manual'],['manual','checkout']] loop
   first_action := actions[1];
   next_action := actions[2];
   perform dblink_exec('stock_a',$q$update modifier_options set is_available=false,restock_at=now()-interval '1 hour'$q$);
   perform dblink_exec('stock_a','begin');
   select msg into result from dblink('stock_a',format('select fixture_stock(%L)',first_action)) as r(msg text);
   assert result='OK';
   assert dblink_send_query('stock_b',format('select fixture_stock(%L)',next_action))=1;
   limit_at := clock_timestamp()+interval '5 seconds';
   loop
     exit when first_pid=any(pg_blocking_pids(waiter));
     if clock_timestamp()>limit_at then raise exception 'Race never blocked (%,%)',first_action,next_action; end if;
     perform pg_sleep(0.01);
   end loop;
   perform dblink_exec('stock_a','commit');
   select msg into result from dblink_get_result('stock_b') as r(msg text);
   assert result = (case when next_action='checkout' then 'MODIFIER_UNAVAILABLE' else 'OK' end), result;
   perform msg from dblink_get_result('stock_b') as r(msg text);
   assert (select not option_in_stock(o) from modifier_options o);
   if first_action='extend' then assert (select restock_at>now() from modifier_options);
   else assert (select restock_at is null from modifier_options); end if;
 end loop;
 perform dblink_disconnect('stock_a'), dblink_disconnect('stock_b');
end $$;
