\set ON_ERROR_STOP on
\ir 247_restaurant_service_hours.test.sql
-- Keep the real order writer, busy estimate, kitchen snapshot and calendars.
-- The route fixture uses metre coordinates in lieu of a PostGIS extension.
create domain geography as point;
alter table restaurants add geo geography;
alter table addresses alter column geo type geography;
create function st_distance(geography,geography) returns float8 language sql immutable as $$select $1::point <-> $2::point$$;
drop function delivery_feasibility(uuid,point);
\ir ../migrations/186_busy_mode.sql
create function public.dispatch_offer_at(p_scheduled_for timestamptz,p_sla_minutes integer) returns timestamptz language sql immutable as
$$ select p_scheduled_for-make_interval(mins=>greatest(0,coalesce(p_sla_minutes,30))) $$;
-- 252 also defines incident polling functions. Their separate ops fixture is
-- exercised by the 252 suite; only the checkout plan trigger is needed here.
set check_function_bodies=off;
\ir ../migrations/252_order_kitchen_plan.sql
set check_function_bodies=on;
\ir ../migrations/253_address_aware_delivery_slots.sql
insert into platform_settings(key,value) values('scheduled_orders_enabled','true'),('dispatch_buffer_minutes','5'),
 ('max_delivery_radius_m','12000'),('delivery_avg_speed_kmh','60') on conflict(key) do update set value=excluded.value;
update restaurants r set geo=point(0,0),prep_time_high=20,is_open=true from hours_fixture h where r.id=h.venue;
update addresses a set geo=point(9500,0) from hours_fixture h where a.id=h.address;
do $cases$
declare h hours_fixture; f record; zone text:='Africa/Cairo'; day date:=(now() at time zone 'Africa/Cairo')::date+3;
 open_at timestamptz; close_at timestamptz; shift jsonb; cart jsonb; key uuid:=gen_random_uuid(); receipt uuid; rechecked uuid; some_times timestamptz[];
begin
 select * into h from hours_fixture;
 perform set_config('test.customer',h.buyer::text,true);
 assert not has_function_privilege('anon','public.get_checkout_delivery_slots(uuid,uuid,timestamptz[])','execute');
 assert not has_function_privilege('authenticated','private.checkout_delivery_slots(uuid,uuid,timestamptz[])','execute');
 assert has_function_privilege('authenticated','public.get_checkout_delivery_slots(uuid,uuid,timestamptz[])','execute');
 begin perform get_checkout_delivery_slots(h.hidden,h.address,array[now()]);raise exception 'Hidden venue exposed';exception when check_violation then assert sqlerrm='MERCHANT_NOT_FOUND';end;
 perform set_config('test.customer',h.staff::text,true);
 begin perform get_checkout_delivery_slots(h.venue,h.address,array[now()]);raise exception 'Foreign address exposed';exception when check_violation then assert sqlerrm='ADDRESS_NOT_FOUND';end;
 perform set_config('test.customer',h.buyer::text,true);
 begin perform get_checkout_delivery_slots(h.venue,h.address,array_fill(now(),array[17]));raise exception 'Unbounded query';exception when check_violation then assert sqlerrm='INVALID_AVAILABILITY_QUERY';end;
 begin perform get_checkout_delivery_slots(h.venue,h.address,array['infinity'::timestamptz]);raise exception 'Nonfinite slot';exception when check_violation then assert sqlerrm='INVALID_AVAILABILITY_QUERY';end;
 shift:=jsonb_build_array(jsonb_build_object('weekday',extract(dow from day)::int,'opens_at','10:00','closes_at','12:00'),
                         jsonb_build_object('weekday',extract(dow from day)::int,'opens_at','12:05','closes_at','13:00'));
 update private.restaurant_service_settings set weekly_hours=shift,paused_until=null where restaurant_id=h.venue;
 open_at:=(day+time '10:00') at time zone zone;close_at:=(day+time '13:00') at time zone zone;
 some_times:=array[close_at+interval '10 minutes',open_at,close_at+interval '10 minutes'];
 assert (select array_agg(delivery_at)=some_times from get_checkout_delivery_slots(h.venue,h.address,some_times));
 assert (select reason='outside_hours' from get_checkout_delivery_slots(h.venue,h.address,array[open_at]));
 select * into strict f from get_checkout_delivery_slots(h.venue,h.address,array[close_at+interval '10 minutes']);
 assert f.available and f.pickup_at=close_at and f.prep_start_at=close_at-interval '25 minutes',format('slot %s, closing %s',to_jsonb(f),close_at);
 assert (select not is_open from get_restaurant_availability(array[h.venue],f.delivery_at)); -- catalog hours stay truthful
 assert (select reason='outside_hours' from get_checkout_delivery_slots(h.venue,h.address,array[open_at+interval '2 hours 20 minutes'])); -- crosses a five minute break
 assert (select reason='outside_hours' from get_checkout_delivery_slots(h.venue,h.address,array[close_at+interval '10 minutes 1 second']));
 cart:=jsonb_build_array(jsonb_build_object('item_id',h.item,'quantity',1,'modifier_option_ids','[]'::jsonb));
 begin perform place_order(h.venue,h.address,cart,'cash_on_delivery',p_scheduled_for=>open_at,p_idempotency_key=>gen_random_uuid());
  raise exception 'Booked prep before opening';exception when check_violation then assert sqlerrm='SCHEDULED_SLOT_UNAVAILABLE';end;
 select id into strict receipt from place_order(h.venue,h.address,cart,'cash_on_delivery',p_scheduled_for=>f.delivery_at,p_idempotency_key=>key);
 assert (select sla_minutes=35 and kitchen_prep_minutes=20 and kitchen_start_at=f.prep_start_at and kitchen_ready_by=f.pickup_at-interval '5 minutes' and eta_at=f.delivery_at from orders where id=receipt);
 update private.restaurant_service_settings set paused_until=close_at+interval '2 hours' where restaurant_id=h.venue;
 assert (select reason='paused' from get_checkout_delivery_slots(h.venue,h.address,array[f.delivery_at]));
 select id into strict rechecked from place_order(h.venue,h.address,cart,'cash_on_delivery',p_scheduled_for=>f.delivery_at,p_idempotency_key=>key);
 assert rechecked=receipt and (select count(*)=1 from orders where idempotency_key=key);
 drop table pg_temp._lines; -- each signed RPC normally runs in its own transaction
 update private.restaurant_service_settings set weekly_hours=null,paused_until=null where restaurant_id=h.venue;
 update restaurants set busy_extra_minutes=15,busy_until=now()+interval '1 hour' where id=h.venue;
 select * into strict f from private.checkout_delivery_slots(h.venue,h.address,array[statement_timestamp()+interval '55 minutes']);
 assert f.available and f.prep_minutes=35 and f.sla_minutes=50;
 select * into strict f from private.checkout_delivery_slots(h.venue,h.address,array[statement_timestamp()+interval '4 hours']);
 assert f.available and f.prep_minutes=20 and f.sla_minutes=35;
 select id into strict receipt from place_order(h.venue,h.address,cart,'cash_on_delivery',p_scheduled_for=>f.delivery_at,p_idempotency_key=>gen_random_uuid());
 assert (select kitchen_prep_minutes=20 and kitchen_start_at=f.prep_start_at and sla_minutes=35 from orders where id=receipt);
 assert (select reason='too_soon' from get_checkout_delivery_slots(h.venue,h.address,array[now()+interval '5 minutes']));
 update addresses set geo=point(20000,0) where id=h.address;
 assert (select reason='out_of_range' from get_checkout_delivery_slots(h.venue,h.address,array[f.delivery_at]));
 update addresses set geo=null where id=h.address;
 assert (select reason='route_unverified' and pickup_at is null from get_checkout_delivery_slots(h.venue,h.address,array[f.delivery_at]));
 begin perform place_order(h.venue,h.address,cart,'cash_on_delivery',p_scheduled_for=>f.delivery_at,p_idempotency_key=>gen_random_uuid());
  raise exception 'Booked unknown route';exception when check_violation then assert sqlerrm='SCHEDULED_ROUTE_UNVERIFIED';end;
 drop table pg_temp._lines;
 perform place_order(h.venue,h.address,cart,'cash_on_delivery',p_idempotency_key=>gen_random_uuid()); -- normal missing-geo ASAP
 update platform_settings ps set value='false' where ps.key='scheduled_orders_enabled';
 assert (select reason='scheduling_disabled' from get_checkout_delivery_slots(h.venue,h.address,array[f.delivery_at]));
end $cases$;

-- Both repeated Cairo wall times can be open while a real closure lies
-- between them. Overnight spring work may use the non-existent hour safely.
do $dst$
declare autumn jsonb:='[{"weekday":4,"opens_at":"23:15","closes_at":"23:35"}]';
 spring jsonb:='[{"weekday":4,"opens_at":"23:30","closes_at":"01:30"}]';
begin
 assert not private.kitchen_interval_open(autumn,'2026-10-29 20:25Z','2026-10-29 21:25Z');
 assert private.kitchen_interval_open(autumn,'2026-10-29 21:20Z','2026-10-29 21:35Z');
 assert private.kitchen_interval_open(spring,'2026-04-23 21:40Z','2026-04-23 22:30Z');
 assert not private.kitchen_interval_open(spring,'2026-04-23 21:40Z','2026-04-23 22:30:01Z');
end $dst$;
update platform_settings set value='true' where key='scheduled_orders_enabled';
update addresses a set geo=point(9500,0) from hours_fixture f where a.id=f.address;
create function checkout_address_253() returns text language plpgsql as $$
declare h hours_fixture;rec uuid;
begin
 select * into h from hours_fixture;
 perform set_config('test.customer',h.buyer::text,true);
 select id into strict rec from place_order(h.venue,h.address,jsonb_build_array(jsonb_build_object('item_id',h.item,'quantity',1)),
  'cash_on_delivery',p_scheduled_for=>now()+interval '2 days',p_idempotency_key=>gen_random_uuid());
 return rec::text;
exception when check_violation then return sqlerrm;
end $$;
do $race$
declare dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
 editor int; placer int; deadline timestamptz; outcome text;
begin
 perform dblink_connect('address_editor',dsn),dblink_connect('slot_placer',dsn);
 select pid into editor from dblink('address_editor','select pg_backend_pid()') s(pid int);
 select pid into placer from dblink('slot_placer','select pg_backend_pid()') s(pid int);
 perform dblink_exec('address_editor','begin');
 perform dblink_exec('address_editor','update addresses a set geo=null from hours_fixture h where a.id=h.address');
 assert dblink_send_query('slot_placer','select checkout_address_253()')=1;
 deadline:=clock_timestamp()+interval '10 seconds';
 loop exit when editor=any(pg_blocking_pids(placer));if clock_timestamp()>deadline then raise exception 'Scheduled checkout did not lock the chosen address';end if;perform pg_sleep(0.01);end loop;
 perform dblink_exec('address_editor','commit');
 select msg into outcome from dblink_get_result('slot_placer') x(msg text);
 assert outcome='SCHEDULED_ROUTE_UNVERIFIED',outcome;
 perform dblink_disconnect('address_editor'),dblink_disconnect('slot_placer');
end $race$;
