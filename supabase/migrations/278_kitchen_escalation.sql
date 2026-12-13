-- Give dispatch one claimable case at the same threshold as the kitchen alert.
-- Keep the existing incident authority, payment checks, schedule, timers for
-- unrelated issues, owner, audit history and verified recovery rules intact.
-- A muted channel (including kitchen_nudge_minutes = 0) only mutes messages.
do $migration$
declare
  body text := pg_get_functiondef('private.sync_order_ops_exceptions()'::regprocedure);
  marker text := 'into acknowledgment_window,response_window;';
begin
  if strpos(body,marker) = 0 then raise exception 'Unknown kitchen confirmation clock'; end if;
  execute replace(body,marker,marker || $clock$
  acknowledgment_window := least(acknowledgment_window, make_interval(mins =>
    coalesce((select (value #>> '{}')::int from public.platform_settings
      where key='kitchen_nudge_minutes' and (value #>> '{}') ~ '^[1-9][0-9]{0,5}$'), 2)));
$clock$);
end $migration$;

-- Null episodes identify the old one-shot records. Keep their dedupe keys
-- without paging backup for historical attempts on upgrade.
alter table private.kitchen_nudges
  add column episode integer,
  add column escalated_at timestamptz;
create index kitchen_nudges_pending_backup on private.kitchen_nudges(sent_at)
  where episode is not null and escalated_at is null;
comment on table private.kitchen_nudges is
  'Attempt timestamps for the initial and backup kitchen pages. Delivery and human ownership are tracked separately.';

-- An optional second chat uses the existing Telegram bot and delivery log.
-- The secret_ prefix is protected by the platform settings policy (209).
-- Without a separate destination, mark the backup request in the ops channel.
create function private.kitchen_backup_alert(p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  chat text;
  endpoint text;
  request_id bigint;
begin
  select value #>> '{}' into chat from public.platform_settings where key='secret_kitchen_backup_chat_id';
  select value #>> '{}' into endpoint from public.platform_settings where key='ops_alert_webhook_url';
  if coalesce(chat,'') !~ '^-?[0-9]{1,20}$' or coalesce(endpoint,'') not like 'https://api.telegram.org/%' then
    perform public.ops_alert(p_text);
    return;
  end if;
  select net.http_post(url := endpoint, body := jsonb_build_object('chat_id',chat,'text',p_text),
    headers := jsonb_build_object('Content-Type','application/json')) into request_id;
  insert into public.ops_alert_deliveries(request_id,alert_text) values(request_id,p_text);
end $$;
revoke all on function private.kitchen_backup_alert(text) from public,anon,authenticated;

-- A sweep may overlap a claim, cancellation or another sweep. Only page for
-- the current payable, unacknowledged episode under row locks.
create function private.page_waiting_kitchens(p_backup boolean) returns int
language plpgsql security definer set search_path = '' as $$
declare
  minutes_waited int;
  pages int := 0;
  ticket record;
  message text;
  phone text;
begin
  if p_backup and not exists(select from private.kitchen_nudges
    where episode is not null and escalated_at is null and sent_at <= now()-interval '60 seconds'
      and sent_at > now()-interval '60 minutes') then return 0; end if;
  if not exists(select from public.platform_settings where key='ops_notify_orders' and value='true'::jsonb)
    then return 0; end if;
  select coalesce((select case when (value #>> '{}') ~ '^[0-9]{1,6}$' then (value #>> '{}')::int else 0 end
    from public.platform_settings where key='kitchen_nudge_minutes'),2) into minutes_waited;
  if minutes_waited <= 0 then return 0; end if;

  for ticket in
    select o.id,o.short_code,o.restaurant_name,o.total_egp,r.phone,e.episode,
           greatest(o.placed_at,o.scheduled_for) as due_at
      from private.order_ops_exceptions e
      join public.orders o on o.id=e.order_id
      left join public.restaurants r on r.id=o.restaurant_id
      left join private.kitchen_nudges k on k.order_id=o.id
     where e.resolved_at is null and e.owner_id is null and 'restaurant_confirmation'=any(e.reasons)
       and o.status in ('placed','accepted','preparing','ready')
       and private.restaurant_ack_pending(o.id,o.status::text)
       and (o.payment_method='cash_on_delivery' or o.payment_status='paid')
       and greatest(o.placed_at,o.scheduled_for) <= now()-make_interval(mins=>minutes_waited)
       and greatest(o.placed_at,o.scheduled_for) > now()-interval '60 minutes'
       and case when p_backup then k.episode=e.episode and k.escalated_at is null
                  and k.sent_at <= now()-interval '60 seconds'
                else k.order_id is null or coalesce(k.episode,1) < e.episode end
     order by due_at,o.id limit 20 for update of e,o skip locked
  loop
    if p_backup then
      update private.kitchen_nudges set escalated_at=now()
       where order_id=ticket.id and episode=ticket.episode and escalated_at is null;
    else
      -- A genuinely reopened episode gets its own alert and a fresh clock.
      insert into private.kitchen_nudges as prior(order_id,episode) values(ticket.id,ticket.episode)
        on conflict (order_id) do update set episode=excluded.episode,sent_at=now(),escalated_at=null
        where coalesce(prior.episode,1) < excluded.episode;
    end if;
    if not found then continue; end if;

    phone := nullif(left(regexp_replace(coalesce(ticket.phone,''),'[^0-9+ ]','','g'),20),'');
    message := (case when p_backup then '🚩 Backup dispatch needed · unclaimed #' else '⏰ #' end)
      || ticket.short_code || ' '
      || left(regexp_replace(translate(coalesce(ticket.restaurant_name,''),'<>',''),'\s+',' ','g'),40)
      || ' · kitchen confirmation pending for '
      || floor(extract(epoch from (now()-ticket.due_at))/60)::int || ' min · EGP ' || ticket.total_egp
      || coalesce(' · call '||phone,' · no phone on file')
      || chr(10) || 'Claim review https://admin.sharmeats.online/#review-' || ticket.id || '-' || ticket.episode;

    -- A transport failure must never roll back the case or let a retry send
    -- both pages. The timestamp records an attempt, not provider acceptance.
    begin
      if p_backup then perform private.kitchen_backup_alert(message);
      else perform public.ops_alert(message); end if;
    exception when others then
      raise warning 'Kitchen page failed for % (%)',ticket.id,sqlstate;
    end;
    pages := pages + 1;
  end loop;
  return pages;
end $$;
revoke all on function private.page_waiting_kitchens(boolean) from public,anon,authenticated;

create or replace function private.kitchen_nudge_unaccepted() returns int
language plpgsql security definer set search_path = '' as $$
begin
  -- Wait for a concurrent sync instead of skipping the case on the same tick.
  perform pg_advisory_xact_lock(hashtextextended('sharmeats:order-ops-exceptions',0));
  perform private.sync_order_ops_exceptions();
  begin
    return private.page_waiting_kitchens(false);
  exception when others then
    raise warning 'Kitchen page sweep failed (%)',sqlstate;
    return 0;
  end;
end $$;
revoke all on function private.kitchen_nudge_unaccepted() from public,anon,authenticated;
comment on function private.kitchen_nudge_unaccepted() is
  'Every minute, reconcile claimable incidents even when the kitchen Telegram feed is disabled, then attempt one initial alert.';

-- Check just the unclaimed backup work between minute ticks. This never runs
-- the full incident synchronizer or shortens a driver's offer window.
select cron.schedule('sharmeats-kitchen-backup', '15 seconds', 'select private.page_waiting_kitchens(true);');
