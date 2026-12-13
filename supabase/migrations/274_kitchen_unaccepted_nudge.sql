-- 274_kitchen_unaccepted_nudge.sql
--
-- Per-order Telegram nudge when a kitchen has not accepted an order.
--
-- Why: auto_accept_enabled is false in prod, and the restaurant dashboard only
-- rings while its browser tab is open. Today an unaccepted order pages nobody
-- until dispatch_watchdog sees it 10+ minutes later, as a count with no
-- restaurant name, then stays silent for a 60-minute cooldown. For the El
-- Fanar pilot that is far too late: a hungry customer and a cold lead.
--
-- What: every minute, each order still 'placed' N minutes after it became due
-- (kitchen_nudge_minutes, default 2) gets ONE line in the ops Telegram chat,
-- naming the order, the restaurant, the wait and the restaurant's phone, so
-- someone can call the kitchen. One line per order, ever (private.kitchen_nudges),
-- and only for orders that became due in the last hour, so a backlog or a
-- restore never floods the chat. Scheduled orders count from scheduled_for.
--
-- Muting: the same ops_notify_orders switch as the order feed (mig 117), plus
-- kitchen_nudge_minutes = 0 turns the nudge off on its own.
--
-- Read-only on orders; never raises (cron must keep running).

insert into public.platform_settings (key, value)
values ('kitchen_nudge_minutes', to_jsonb(2))
on conflict (key) do nothing;

create schema if not exists private;

create table if not exists private.kitchen_nudges (
  order_id uuid primary key references public.orders(id) on delete cascade,
  sent_at  timestamptz not null default now()
);
revoke all on private.kitchen_nudges from public, anon, authenticated;

comment on table private.kitchen_nudges is
  'One row per order the kitchen nudge has already announced, so each order is nudged once. Migration 274.';

create or replace function private.kitchen_nudge_unaccepted()
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_on    bool;
  v_mins  int;
  v_sent  int := 0;
  v_name  text;
  v_phone text;
  r       record;
begin
  select coalesce((value #>> '{}')::bool, false) into v_on
    from public.platform_settings where key = 'ops_notify_orders';
  if not coalesce(v_on, false) then
    return 0;
  end if;

  select coalesce((value #>> '{}')::int, 2) into v_mins
    from public.platform_settings where key = 'kitchen_nudge_minutes';
  v_mins := coalesce(v_mins, 2);
  if v_mins <= 0 then
    return 0;
  end if;

  for r in
    select o.id, o.short_code, o.restaurant_name, o.total_egp, rs.phone,
           greatest(o.placed_at, o.scheduled_for) as due_at
      from public.orders o
      left join public.restaurants rs on rs.id = o.restaurant_id
     where o.status = 'placed'
       and greatest(o.placed_at, o.scheduled_for) < now() - make_interval(mins => v_mins)
       and greatest(o.placed_at, o.scheduled_for) > now() - interval '60 minutes'
       and not exists (select 1 from private.kitchen_nudges k where k.order_id = o.id)
     order by greatest(o.placed_at, o.scheduled_for)
     limit 20
  loop
    insert into private.kitchen_nudges (order_id) values (r.id)
    on conflict (order_id) do nothing;
    if not found then
      continue;
    end if;

    -- Merchant-editable text: strip markup, collapse whitespace, cap length
    -- (same treatment as the order feed in mig 117).
    v_name  := left(regexp_replace(translate(coalesce(r.restaurant_name, ''), '<>', ''), '\s+', ' ', 'g'), 40);
    v_phone := nullif(left(regexp_replace(coalesce(r.phone, ''), '[^0-9+ ]', '', 'g'), 20), '');

    perform public.ops_alert(
      '⏰ #' || r.short_code || ' ' || v_name
      || ' has not accepted after '
      || greatest(floor(extract(epoch from (now() - r.due_at)) / 60)::int, v_mins) || ' min'
      || ' · EGP ' || r.total_egp
      || coalesce(' · call ' || v_phone, ' · no phone on file')
    );
    v_sent := v_sent + 1;
  end loop;

  return v_sent;
exception when others then
  raise warning 'kitchen_nudge_unaccepted failed: % (%)', sqlerrm, sqlstate;
  return v_sent;
end;
$function$;

revoke all on function private.kitchen_nudge_unaccepted() from public, anon, authenticated;

comment on function private.kitchen_nudge_unaccepted() is
  'Cron, every minute: one ops Telegram line per order a kitchen has left unaccepted for kitchen_nudge_minutes (default 2). Migration 274.';

-- Prune: rows only matter while their order can still be 'placed'.
create or replace function private.kitchen_nudges_prune()
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from private.kitchen_nudges where sent_at < now() - interval '7 days';
$$;
revoke all on function private.kitchen_nudges_prune() from public, anon, authenticated;

select cron.schedule('sharmeats-kitchen-nudge', '* * * * *', 'select private.kitchen_nudge_unaccepted();');
select cron.schedule('sharmeats-kitchen-nudge-prune', '17 3 * * *', 'select private.kitchen_nudges_prune();');
