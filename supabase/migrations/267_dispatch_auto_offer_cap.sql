-- 267_dispatch_auto_offer_cap.sql
--
-- Stop auto-dispatch from re-offering one order forever.
--
-- Production history (read 2026-12-06): between 18 and 24 July a single order
-- collected 3,429 auto offers, and 4,487 auto offers had expired across 14 orders by
-- 31 July. With two drivers online, dispatch_sweep re-offered each of them as soon as
-- the cooldown allowed, ~575 offers a day, and since mig 266 every offer is also a
-- push to the driver's phone. Today a driver who lets an offer expire is eligible
-- again dispatch_expiry_cooldown_seconds (60 s) after it was made, so one rider whose
-- phone is in a pocket gets an offer about every minute, indefinitely. Nothing caps
-- it: mig 202's churn watchdog only alerts.
--
-- Now: once an order in accepted/preparing/ready has dispatch_auto_max_offers
-- (default 4) auto offers that expired or were rejected, and nothing live, the sweep
-- stamps orders.auto_dispatch_halted_at, alerts ops once, and stops auto-offering it.
-- A dispatcher assigns it from the board: assign_driver and dispatch_offer_driver_once
-- do not go through this sweep and keep working. dispatch_sweep is the only caller of
-- auto_assign_order (checked in production 2026-12-06), so the one filter below covers
-- every automatic path.
--
-- The function body is production's dispatch_sweep as of 2026-12-06 (after mig 266),
-- read with pg_get_functiondef, with only the [267] lines added. Same signature, so
-- CREATE OR REPLACE keeps the existing grants and creates no second overload.
--
-- Resume auto-dispatch for one order (ops, if ever needed):
--   update public.orders set auto_dispatch_halted_at = null where id = '<order id>';

alter table public.orders add column if not exists auto_dispatch_halted_at timestamptz;

comment on column public.orders.auto_dispatch_halted_at is
  'Set by dispatch_sweep when this order reached dispatch_auto_max_offers unanswered auto offers. While set, auto-dispatch skips the order; manual dispatch still works. Mig 267.';

insert into public.platform_settings (key, value)
values ('dispatch_auto_max_offers', to_jsonb(4))
on conflict (key) do nothing;

create or replace function public.dispatch_sweep()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  delivery record;
  mode text;
  offers_made integer := 0;
  max_offers integer;  -- [267]
  halted_codes text;   -- [267]
begin
  for delivery in
    select o.id from public.orders o where exists (
      select 1 from public.order_assignments a where a.order_id=o.id and a.status='offered'
        and coalesce(a.offer_expires_at, '-infinity') <= now()
    ) order by o.id for update of o skip locked
  loop
    with expired as (
      update public.order_assignments set status='expired', responded_at=now()
       where order_id=delivery.id and status='offered' and coalesce(offer_expires_at, '-infinity') <= now()
       returning driver_id
    )
    update public.orders o set assigned_driver_id=null, rider=null
     where o.id=delivery.id and o.assigned_driver_id in (select driver_id from expired)
       and o.status in ('placed','accepted','preparing','ready')
       and not exists (
         select 1 from public.order_assignments a where a.order_id=o.id and a.driver_id=o.assigned_driver_id
           and (a.status='accepted' or (a.status='offered' and a.offer_expires_at > now()))
       );
  end loop;

  -- [267] Stop auto-offering orders nobody accepts, and tell ops once.
  select case when value #>> '{}' ~ '^[0-9]{1,4}$' then (value #>> '{}')::int end into max_offers
    from public.platform_settings where key = 'dispatch_auto_max_offers';
  max_offers := greatest(coalesce(max_offers, 4), 1);
  with exhausted as (
    select o.id from public.orders o
     where o.auto_dispatch_halted_at is null
       and o.status in ('accepted','preparing','ready')
       and o.fulfillment_type = 'platform'
       and not exists (select 1 from public.order_assignments a
                        where a.order_id = o.id and a.status in ('offered','accepted'))
       and (select count(*) from public.order_assignments a
             where a.order_id = o.id and a.assigned_by = 'auto'
               and a.status in ('expired','rejected')) >= max_offers
     for update of o skip locked
  ), halted as (
    update public.orders o set auto_dispatch_halted_at = now()
      from exhausted e
     where o.id = e.id
    returning o.short_code
  )
  select string_agg(short_code, ', ' order by short_code) into halted_codes from halted;
  if halted_codes is not null then
    begin
      perform public.ops_alert(format(
        '[dispatch] auto-dispatch stopped after %s unanswered offers. Assign a driver by hand: %s',
        max_offers, halted_codes));
    exception when others then
      null;  -- alerting must never break dispatch
    end;
  end if;

  select value #>> '{}' into mode from public.platform_settings where key='dispatch_mode';
  for delivery in
    select o.id from public.orders o left join public.zones z on z.id=o.zone
     where (o.scheduled_for is null or public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)<=statement_timestamp()) and o.item_recovery_id is null and o.status in ('accepted','preparing','ready') and o.fulfillment_type='platform'
       and o.dropoff_geo is not null and (o.payment_method='cash_on_delivery' or o.payment_status='paid')
       and coalesce(z.dispatch_mode, mode)='auto'
       and o.auto_dispatch_halted_at is null  -- [267]
       and not exists (select 1 from public.order_assignments a where a.order_id=o.id and a.status in ('offered','accepted'))
     order by o.placed_at, o.id limit 50 for update of o skip locked
  loop
    if public.auto_assign_order(delivery.id) is not null then offers_made := offers_made+1; end if;
  end loop;
  return offers_made;
end
$function$;

comment on function public.dispatch_sweep() is
  'Expires lapsed offers, halts auto-dispatch for orders with dispatch_auto_max_offers unanswered auto offers (mig 267), then auto-offers eligible orders. Cron: sharmeats-dispatch-sweep.';
