-- A second kitchen decision or handoff report on the same order is a new notification.
-- Keep the producer's unique transition key intact. The edge worker adopts that
-- exact queue row, so transport retries never create a second logical message.
alter table public.push_messages add column if not exists edge_claimed_at timestamptz;

create or replace function public.is_repeatable_order_push(p_event text)
returns boolean language sql immutable parallel safe set search_path = '' as $$
  select p_event = any(array['order_item_decision','driver_pickup_update','merchant_ticket_update',
    'driver_handoff_update','merchant_handoff_request','customer_handoff_request']);
$$;

create or replace function public.claim_enqueued_order_push(p_id uuid,p_event text,p_order_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.push_messages set edge_claimed_at=clock_timestamp()
  where id=p_id and event=p_event and order_id=p_order_id and public.is_repeatable_order_push(event)
    and status='processing' and edge_claimed_at is null and expires_at>now();
  return found;
end;
$$;
revoke all on function public.claim_enqueued_order_push(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.claim_enqueued_order_push(uuid,text,uuid) to service_role;

create or replace function public.dispatch_push_outbox(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_limit   int := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_base    text;
  v_secret  text;
  v_headers jsonb;
  v_sent    int := 0;
  r         record;
begin
  select value #>> '{}' into v_base
    from public.platform_settings where key = 'functions_base_url';
  if v_base is null or v_base = '' then
    return 0;  -- not configured (fresh/staging DB); nothing to do, no error
  end if;

  -- Same Vault read as every other push caller (mig 035). Degrades to no header
  -- rather than failing: expo-push only enforces it when its own secret is set.
  begin
    select decrypted_secret into v_secret
      from vault.decrypted_secrets where name = 'push_internal_secret';
  exception when others then
    v_secret := null;
  end;

  v_headers := '{"Content-Type": "application/json"}'::jsonb;
  if v_secret is not null and v_secret <> '' then
    v_headers := v_headers || jsonb_build_object('x-internal-secret', v_secret);
  end if;

  -- One-off events retain the historical recipient/order deduplication contract.
  update public.push_messages q
     set status = 'suppressed',
         suppression_reason = 'no_recipient',
         settled_at = now()
   where q.status = 'queued'
     and not public.is_repeatable_order_push(q.event)
     and exists (
       select 1 from public.push_messages c
        where c.id <> q.id
          and c.status <> 'queued'
          and c.event = q.event
          and c.order_id is not distinct from q.order_id
          and c.campaign_id is not distinct from q.campaign_id
          and c.recipient_user_ids is not distinct from q.recipient_user_ids
     );

  update public.push_messages
     set status = 'suppressed',
         suppression_reason = 'expired',
         settled_at = now()
   where status = 'queued'
     and expires_at <= now();

  -- The edge worker adopts repeatable events by ID and legacy events by canonical key.
  for r in
    with claimed as (
      select m.id
        from public.push_messages m
       where m.status = 'queued'
         and m.expires_at > now()
       order by m.queued_at
       limit v_limit
       for update of m skip locked
    ),
    bumped as (
      update public.push_messages m
         set status = 'processing',
             edge_claimed_at = null,
             idempotency_key = case when public.is_repeatable_order_push(m.event) then m.idempotency_key else
               'evt:' || m.event
               || case when m.order_id is not null then '|order:' || m.order_id::text else '' end
               || case when m.campaign_id is not null then '|campaign:' || m.campaign_id::text else '' end
               || case
                    when m.campaign_id is null
                     and m.recipient_user_ids is not null
                     and array_length(m.recipient_user_ids, 1) > 0
                    then '|to:' || (
                      select string_agg(u::text, ',' order by u::text)
                        from unnest(m.recipient_user_ids) u
                    )
                    else ''
                  end end
        from claimed c
       where m.id = c.id
      returning m.id, m.event, m.order_id, m.recipient_user_ids,
                m.route, m.vertical, m.custom_title, m.custom_body
    )
    select * from bumped
  loop
    -- expo-push resolves the audience itself when recipientUserIds is absent,
    -- which is the contract every customer-facing event already relies on.
    perform net.http_post(
      url     := v_base || '/expo-push',
      body    := jsonb_strip_nulls(jsonb_build_object(
                   'event',            r.event,
                   'orderId',          r.order_id::text,
                   'recipientUserIds', case
                                         when r.recipient_user_ids is null then null
                                         else to_jsonb(r.recipient_user_ids)
                                       end,
                   'route',            r.route,
                   'vertical',         r.vertical,
                   'title',            r.custom_title,
                   'body',             r.custom_body,
                   'messageId',        r.id::text,
                   'enqueuedMessageId', case when public.is_repeatable_order_push(r.event) then r.id::text end
                 )),
      headers := v_headers
    );
    v_sent := v_sent + 1;
  end loop;

  return v_sent;
exception when others then
  -- Never let a notification sweep raise into the cron runner: a failed tick
  -- must be retried on the next one, not left as a stuck job. Claimed-but-
  -- unsent rows are reclaimed by the stale-claim rule below.
  return v_sent;
end;
$function$;

comment on function public.dispatch_push_outbox(integer) is
  'Claims queued messages; preserves per-transition producer identity for repeatable order decisions and handoffs.';
revoke all on function public.dispatch_push_outbox(integer) from public,anon,authenticated;
grant execute on function public.dispatch_push_outbox(integer) to service_role;

-- Once the edge has started a tracked delivery, its token-specific retry worker
-- owns that attempt. An empty claim can be returned to the outbox after ten minutes.
create or replace function public.reclaim_stuck_push_messages()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_n int;
begin
  update public.push_messages m
     set status = 'queued'
   where m.status = 'processing'
     and greatest(m.queued_at, m.edge_claimed_at) < now() - interval '10 minutes'
     and m.settled_at is null
     and m.expires_at > now()
     and not exists (
       select 1
         from public.push_attempts a
        where a.message_id = m.id
          and (a.status = 'processing' or public.is_repeatable_order_push(m.event))
     );
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;

revoke all on function public.reclaim_stuck_push_messages()
  from public, anon, authenticated;
grant execute on function public.reclaim_stuck_push_messages()
  to service_role;

