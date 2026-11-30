\set ON_ERROR_STOP on
begin;
set plpgsql.check_asserts=on;
\ir 229_order_customization_fixture.sql
\ir ../migrations/229_order_customization_and_checkout.sql
create schema cron;
create function cron.schedule(text,text,text) returns void language sql as $$select$$;
\ir ../migrations/233_timed_modifier_stock.sql
\ir ../migrations/234_order_choice_consent.sql
\ir ../migrations/168_customer_carts.sql
\ir ../migrations/169_upsert_my_cart.sql
\ir ../migrations/237_order_modifier_quantities.sql
-- The small 229 fixture used an owner-only stand-in. Use the effective 136 manager tiers here.
create or replace function public.is_merchant_manager(uuid) returns boolean language sql stable security definer set search_path='' as
$$select exists(select from public.merchant_staff where restaurant_id=$1 and profile_id=auth.uid() and staff_role in ('owner','manager'))$$;
\ir ../migrations/247_restaurant_service_hours.sql
create table hours_fixture as select gen_random_uuid() venue,gen_random_uuid() hidden,gen_random_uuid() other,gen_random_uuid() buyer,
 gen_random_uuid() manager,gen_random_uuid() staff,gen_random_uuid() item,gen_random_uuid() address;
insert into users(id) select buyer from hours_fixture union all select manager from hours_fixture union all select staff from hours_fixture;
insert into restaurants(id,name,min_order_egp) select venue,'Hours fixture',0 from hours_fixture union all select other,'Other venue',0 from hours_fixture;
insert into restaurants(id,name,min_order_egp,vertical_id) select hidden,'Private vertical',0,'hidden' from hours_fixture;
insert into merchant_staff select manager,venue,'manager' from hours_fixture union all select staff,venue,'staff' from hours_fixture;
insert into menu_items(id,restaurant_id,name,price_egp) select item,venue,'Soup',100 from hours_fixture;
insert into addresses select address,buyer,point(34,27),'Hotel entrance' from hours_fixture;
commit;
begin;

do $test$
declare f hours_fixture; cfg jsonb; invalid jsonb; row record; receipt uuid; token uuid:=gen_random_uuid(); cart jsonb; slots timestamptz[];
 schedule jsonb:='[{"weekday":6,"opens_at":"22:00","closes_at":"02:00"},{"weekday":0,"opens_at":"09:00","closes_at":"12:00"},{"weekday":0,"opens_at":"15:00","closes_at":"17:00"}]';
 promised timestamptz:=(date_trunc('week',statement_timestamp() at time zone 'Africa/Cairo')+interval '13 days 09:00') at time zone 'Africa/Cairo';
 future_pause timestamptz:=clock_timestamp()+interval '2 days';
begin
 select * into f from hours_fixture;
 cart:=jsonb_build_array(jsonb_build_object('item_id',f.item,'quantity',1,'modifier_option_ids','[]'::jsonb));
 execute 'set local role anon';
 assert (select count(*)=2 from get_restaurant_availability(array[f.venue,f.hidden,f.venue,f.other]));
 assert (select is_open and reason='open' and not schedule_configured and next_open_at is null from get_restaurant_availability(array[f.venue]));
 begin perform get_restaurant_service_settings(f.venue);raise exception 'guest read manager settings';exception when insufficient_privilege then null;end;
 execute 'reset role';
 -- Real checkout and receipt recovery with the existing effective money/catalog writer.
 perform set_config('test.customer',f.buyer::text,true);
 select id into strict receipt from place_order(f.venue,f.address,cart,'cash_on_delivery',p_idempotency_key=>token);
 -- Each real PostgREST checkout gets its own transaction and ON COMMIT DROP scratch table.
 drop table pg_temp._lines;
 execute 'set local role authenticated';
 begin perform set_restaurant_service_settings(f.venue,schedule,null,0);raise exception 'buyer changed settings';exception when insufficient_privilege then null;end;
 perform set_config('test.customer',f.staff::text,true);
 begin perform get_restaurant_service_settings(f.venue);raise exception 'line staff read settings';exception when insufficient_privilege then null;end;
 perform set_config('test.customer',f.manager::text,true);
 begin perform set_restaurant_service_settings(f.other,schedule,null,0);raise exception 'manager crossed venues';exception when insufficient_privilege then null;end;
 assert (get_restaurant_service_settings(f.venue)->>'revision')::int=0;
 cfg:=set_restaurant_service_settings(f.venue,schedule,null,0);
 assert (cfg->>'revision')::int=1 and cfg->>'timezone'='Africa/Cairo' and cfg->'weekly_hours'->0->>'weekday'='0';
 assert set_restaurant_service_settings(f.venue,schedule,null,0)=cfg,'same outcome after a lost save must be idempotent';
 begin perform set_restaurant_service_settings(f.venue,'[]',null,0);raise exception 'stale save replaced hours';exception when check_violation then assert sqlerrm='SERVICE_SETTINGS_CHANGED';end;
 foreach invalid in array array['[{"weekday":0,"opens_at":"24:01","closes_at":"01:00"}]'::jsonb,
   '[{"weekday":7,"opens_at":"12:00","closes_at":"13:00"}]','[{"weekday":0,"opens_at":"12:00","closes_at":"12:00"}]','[null]','{}'] loop
   begin perform set_restaurant_service_settings(f.venue,invalid,null,1);raise exception 'invalid hours accepted';exception when check_violation then null;end;
 end loop;
 begin perform set_restaurant_service_settings(f.venue,schedule||'[{"weekday":0,"opens_at":"01:00","closes_at":"03:00"}]'::jsonb,null,1);
  raise exception 'overlapping cross-week shifts accepted';exception when check_violation then assert sqlerrm='OVERLAPPING_SERVICE_HOURS';end;
 execute 'reset role';
 -- Saturday night, Sunday 01:59/02:00, both Sunday shifts and their half-open boundaries in Cairo winter time.
 assert (select is_open from get_restaurant_availability(array[f.venue], '2026-11-28 20:00Z'));
 assert (select is_open from get_restaurant_availability(array[f.venue], '2026-11-28 23:59Z'));
 assert (select not is_open and next_open_at='2026-11-29 07:00Z' from get_restaurant_availability(array[f.venue],'2026-11-29 00:00Z'));
 assert (select not is_open and next_open_at='2026-11-29 13:00Z' from get_restaurant_availability(array[f.venue],'2026-11-29 10:00Z'));
 assert (select not is_open and next_open_at='2026-12-05 20:00Z' from get_restaurant_availability(array[f.venue],'2026-11-29 15:00Z'));
 slots:=array['2026-11-29 07:00Z'::timestamptz,'2026-11-29 10:00Z','2026-11-29 13:00Z','2026-11-29 07:00Z'];
 assert (select array_agg(is_open order by evaluated_at)=array[true,false,true] from get_restaurant_availability_slots(f.venue,slots));
 begin perform get_restaurant_availability(array_fill(f.venue,array[101]));raise exception 'unbounded discovery';exception when check_violation then null;end;
 begin perform get_restaurant_availability_slots(f.venue,array_fill(now(),array[17]));raise exception 'unbounded slot lookup';exception when check_violation then null;end;
 perform set_config('test.customer',f.buyer::text,true);
 begin perform place_order(f.venue,f.address,cart,'cash_on_delivery',p_scheduled_for=>'2020-11-29 07:00Z',p_idempotency_key=>gen_random_uuid());
  raise exception 'a past Sunday opening cannot be booked';exception when check_violation then assert sqlerrm='MERCHANT_CLOSED';end;
 perform place_order(f.venue,f.address,cart,'cash_on_delivery',p_scheduled_for=>promised,p_idempotency_key=>gen_random_uuid());
 begin perform place_order(f.venue,f.address,cart,'cash_on_delivery',p_scheduled_for=>promised+interval '3 hours',p_idempotency_key=>gen_random_uuid());
  raise exception 'booked lunch after the kitchen closed';exception when check_violation then assert sqlerrm='MERCHANT_CLOSED';end;
 perform set_config('test.customer',f.manager::text,true);
 cfg:=set_restaurant_service_settings(f.venue,null,future_pause,1);
 assert (cfg->>'revision')::int=2 and (cfg->>'paused_until')::timestamptz=future_pause;
 assert (select not is_open and reason='paused' and next_open_at=future_pause from get_restaurant_availability(array[f.venue]));
 assert (select is_open and paused_until is null from get_restaurant_availability(array[f.venue],future_pause));
 update restaurants set is_open=false where id=f.venue;
 assert (select reason='manual_closed' and next_open_at is null from get_restaurant_availability(array[f.venue],future_pause+interval '1 day'));
 update restaurants set is_open=true where id=f.venue;
 -- An already expired pause disappears with no cron or customer/merchant mutation.
 update private.restaurant_service_settings set paused_until=clock_timestamp()-interval '1 second' where restaurant_id=f.venue;
 assert get_restaurant_service_settings(f.venue)->'paused_until'='null';
 assert (select is_open from get_restaurant_availability(array[f.venue]));
 perform set_restaurant_service_settings(f.venue,'[]',null,2);
 assert (select reason='outside_hours' and next_open_at is null and schedule_configured from get_restaurant_availability(array[f.venue]));
 perform set_config('test.customer',f.buyer::text,true);
 begin perform place_order(f.venue,f.address,cart,'cash_on_delivery',p_idempotency_key=>gen_random_uuid());
  raise exception 'placed while closed';exception when check_violation then assert sqlerrm='MERCHANT_CLOSED';end;
 assert (select id=receipt from place_order(f.venue,f.address,cart,'cash_on_delivery',p_idempotency_key=>token));
 assert (select count(*)=2 from orders where user_id=f.buyer);
 -- The public discovery result must retain the normal active/vertical visibility rules.
 update restaurants set is_active=false where id=f.other;
 assert not exists(select from get_restaurant_availability(array[f.other,f.hidden]));
 update users set is_blocked=true where id=f.manager;
 perform set_config('test.customer',f.manager::text,true);
 begin perform set_restaurant_service_settings(f.venue,null,null,3);raise exception 'blocked manager changed hours';exception when insufficient_privilege then null;end;
end;
$test$;

do $dst$
declare spring jsonb:='[{"weekday":5,"opens_at":"00:30","closes_at":"02:00"}]';
 autumn jsonb:='[{"weekday":4,"opens_at":"23:15","closes_at":"23:35"}]';
begin
 assert private.next_service_open(spring,'2026-04-23 21:59Z')='2026-04-23 22:00Z','skipped hour should open at first real minute';
 assert private.weekly_service_open(spring,'2026-04-23 22:00Z');
 -- Expiring during a later closure does not start service before the next configured shift.
 assert (select reason='paused' and next_open_at='2026-11-29 13:00Z' from private.service_availability(null,true,
   '[{"weekday":0,"opens_at":"15:00","closes_at":"17:00"}]','2026-11-29 12:00Z','2026-11-29 11:00Z'));
 assert (select reason='manual_closed' and next_open_at is null from private.service_availability(null,false,
   spring,'2026-04-25 00:00Z','2026-04-23 22:00Z'));
 assert private.canonical_service_hours('[{"weekday":4,"opens_at":"12:00","closes_at":"13:00"},{"weekday":4,"opens_at":"13:00","closes_at":"14:00"}]') is not null;
 assert private.weekly_service_open(autumn,'2026-10-29 20:15Z') and private.weekly_service_open(autumn,'2026-10-29 21:15Z');
 assert private.next_service_open(autumn,'2026-10-29 20:40Z')='2026-10-29 21:15Z','repeated hour should offer second opening';
 assert private.weekly_service_open('[{"weekday":4,"opens_at":"00:00","closes_at":"24:00"}]','2026-10-29 21:59Z');
end;
$dst$;
rollback;

-- Two actual connections try to book and replace the weekly calendar while a
-- manager has saved a closure but their transaction has not committed yet.
create extension dblink;
create function fixture_racing_service_request(action text) returns text language plpgsql as $$
declare f hours_fixture;
begin
 select * into strict f from hours_fixture;
 if action='checkout' then
   perform set_config('test.customer',f.buyer::text,true);
   perform place_order(f.venue,f.address,jsonb_build_array(jsonb_build_object('item_id',f.item,'quantity',1,'modifier_option_ids','[]'::jsonb)),
     'cash_on_delivery',p_idempotency_key=>gen_random_uuid());
 else
   perform set_config('test.customer',f.manager::text,true);
   perform set_restaurant_service_settings(f.venue,'[{"weekday":2,"opens_at":"09:00","closes_at":"12:00"}]',null,0);
 end if;
 return 'APPLIED';
exception when check_violation then return sqlerrm;
end $$;
do $race$
declare f hours_fixture;
 dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 checkout_pid int; editor_pid int; deadline timestamptz; result text;
begin
 select * into strict f from hours_fixture;
 perform dblink_connect('manager',dsn),dblink_connect('checkout',dsn),dblink_connect('editor',dsn);
 select pid into checkout_pid from dblink('checkout','select pg_backend_pid()') as r(pid int);
 select pid into editor_pid from dblink('editor','select pg_backend_pid()') as r(pid int);
 perform dblink_exec('manager','begin');
 perform dblink_exec('manager',format('set local test.customer=%L',f.manager::text));
 perform cfg from dblink('manager',format('select set_restaurant_service_settings(%L,''[]''::jsonb,null,0)',f.venue)) as r(cfg jsonb);
 assert dblink_send_query('checkout',$q$select fixture_racing_service_request('checkout')$q$)=1;
 assert dblink_send_query('editor',$q$select fixture_racing_service_request('editor')$q$)=1;
 deadline:=clock_timestamp()+interval '15 seconds';
 loop
   exit when cardinality(pg_blocking_pids(checkout_pid))>0 and cardinality(pg_blocking_pids(editor_pid))>0;
   if clock_timestamp()>deadline then raise exception 'Checkout and competing calendar edit must wait for the manager commit'; end if;
   perform pg_sleep(0.01);
 end loop;
 perform dblink_exec('manager','commit');
 select msg into result from dblink_get_result('checkout') as r(msg text);
 assert result='MERCHANT_CLOSED',result;
 select msg into result from dblink_get_result('editor') as r(msg text);
 assert result='SERVICE_SETTINGS_CHANGED',result;
 assert (select count(*)=0 from orders) and (select revision=1 and weekly_hours='[]' from private.restaurant_service_settings where restaurant_id=f.venue);
 perform dblink_disconnect('manager'),dblink_disconnect('checkout'),dblink_disconnect('editor');
end $race$;
