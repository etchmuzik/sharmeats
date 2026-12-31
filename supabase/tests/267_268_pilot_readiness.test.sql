\set ON_ERROR_STOP on
\ir 250_scheduled_dispatch_window.test.sql

begin;
create temp table pilot_alerts(message text);
create function public.ops_alert(p_text text) returns void language sql as $$
  insert into pilot_alerts values (p_text);
$$;

\ir ../migrations/267_dispatch_auto_offer_cap.sql

insert into storage.buckets(id, name, public) values ('avatars', 'avatars', true);
\ir ../migrations/268_avatars_bucket_limits.sql

do $test$
declare
  capped uuid := gen_random_uuid();
  manual_history uuid := gen_random_uuid();
  driver uuid;
  dispatcher uuid;
  lapsed_offer uuid;
begin
  select first_driver, dispatch_250.dispatcher into strict driver, dispatcher from dispatch_250;
  assert (select value = '4'::jsonb from platform_settings where key = 'dispatch_auto_max_offers');
  assert (select public and file_size_limit = 5242880
    and allowed_mime_types = array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic']
    from storage.buckets where id = 'avatars');
  assert not exists(select from storage.buckets
    where id <> 'avatars' and allowed_mime_types is not null and 'image/jpg' = any(allowed_mime_types));

  insert into orders(id, short_code, status, zone)
  values (capped, 'CAP-267', 'ready', 'dispatch_250'),
         (manual_history, 'MANUAL-267', 'ready', 'dispatch_250');
  insert into order_assignments(order_id, driver_id, status, assigned_by, assigned_at)
  values (capped, driver, 'expired', 'auto', now() - interval '1 hour'),
         (capped, driver, 'expired', 'auto', now() - interval '1 hour'),
         (capped, driver, 'rejected', 'auto', now() - interval '1 hour');
  insert into order_assignments(order_id, driver_id, status, assigned_by, assigned_at)
    select manual_history, driver, 'expired', 'dispatcher', now() - interval '1 hour'
      from generate_series(1, 4);
  insert into order_assignments(order_id, driver_id, status, assigned_by, offer_expires_at)
  values (capped, driver, 'offered', 'auto', now() + interval '1 hour')
  returning id into lapsed_offer;
  update orders set assigned_driver_id = driver, rider = rider_snapshot(driver) where id = capped;
  -- Isolate automatic dispatch to the order with the open offer for this sweep.
  update orders set dropoff_geo = null where id <> capped;

  perform dispatch_sweep();
  assert (select auto_dispatch_halted_at is null from orders where id = capped), 'active offer interrupted';
  assert not exists(select from pilot_alerts), 'alert sent while the fourth offer was still live';

  update order_assignments set offer_expires_at = now() - interval '1 minute' where id = lapsed_offer;
  perform dispatch_sweep();
  assert (select status = 'expired' from order_assignments where id = lapsed_offer);
  assert (select auto_dispatch_halted_at is not null and assigned_driver_id is null and rider is null
    from orders where id = capped), 'the sweep missed the offer it just expired';
  assert (select count(*) = 4 from order_assignments where order_id = capped), 'a fifth auto offer was made';
  assert (select count(*) = 1 from pilot_alerts where message like '%4 unanswered offers%CAP-267%');
  assert (select auto_dispatch_halted_at is null from orders where id = manual_history), 'manual offers counted toward the cap';

  perform dispatch_sweep();
  assert (select count(*) = 1 from pilot_alerts), 'duplicate alert';
  assert (select count(*) = 4 from order_assignments where order_id = capped), 'later sweep re-offered a halted order';

  perform pg_temp.login(dispatcher, 'dispatcher');
  perform dispatch_offer_driver(capped, driver, null);
  assert exists(select from order_assignments where order_id = capped and status = 'offered'
    and driver_id = driver and assigned_by <> 'auto'), 'manual dispatch was blocked';
end $test$;
rollback;
