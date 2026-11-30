-- Keep the offer's identity across pg_net, Expo tickets, and retries. An
-- order can be offered to the same driver again under a different assignment.
alter table public.push_messages add column offer_assignment_id uuid
  references public.order_assignments(id) on delete set null;
create unique index push_messages_offer_assignment_idx on public.push_messages (offer_assignment_id)
  where offer_assignment_id is not null;
alter table public.push_attempts add column delivery_send_started_at timestamptz;

-- Amend only the payload, preserving dispatch rules added by other migrations.
do $$
declare
  sender regprocedure;
  original text;
  marker text := '''event'',''new_offer'',''orderId'',p_order_id::text';
begin
  foreach sender in array array['public.auto_assign_order(uuid)'::regprocedure,
                                'public.assign_driver(uuid,uuid)'::regprocedure] loop
    original := pg_get_functiondef(sender);
    if position(marker in original) = 0 then
      raise exception 'Missing new_offer payload in %', sender;
    end if;
    execute replace(original, marker, marker || $payload$,'assignmentId',(
      select oa.id from public.order_assignments oa where oa.order_id = p_order_id and oa.status = 'offered'
    )$payload$);
  end loop;
end $$;

-- Invoked only by the trusted Edge worker. An empty result means no Expo
-- request should leave this worker. The driver home feed reads the assignment
-- independently, including when no push token or provider is available.
create function public.prepare_driver_offer_push(
  p_assignment_id uuid default null, p_retry_attempt_ids uuid[] default null
) returns table (
  attempt_id uuid, message_id uuid, event text, order_id uuid, recipient_user_id uuid,
  token text, attempt_no smallint, offer_expires_at timestamptz, assignment_id uuid
) language plpgsql security definer set search_path = public, pg_temp as $$
declare
  offer record;
  msg_id uuid;
  attempt_ids uuid[];
  candidate record;
begin
  if (p_assignment_id is null) = (p_retry_attempt_ids is null) then return; end if;
  if p_assignment_id is not null then
    select a.id, a.order_id, a.offer_expires_at, d.profile_id into offer
      from public.order_assignments a join public.drivers d on d.id = a.driver_id
      join public.orders o on o.id = a.order_id and o.assigned_driver_id = a.driver_id
     where a.id = p_assignment_id and a.status = 'offered' and d.profile_id is not null
       and a.offer_expires_at > clock_timestamp()
       and o.status in ('placed','accepted','preparing','ready');
    if not found then return; end if;

    insert into public.push_messages (event, order_id, recipient_user_ids, offer_assignment_id,
                                      idempotency_key, expires_at, status)
    values ('new_offer', offer.order_id, array[offer.profile_id], offer.id,
            'driver-offer:' || offer.id, offer.offer_expires_at, 'processing')
    on conflict do nothing returning id into msg_id;
    if msg_id is null then return; end if;

    with seeded as (
      insert into public.push_attempts (message_id, push_token_id, token_snapshot, recipient_user_id,
                                        attempt_no, status, claimed_at)
      select msg_id, t.id, t.token, t.user_id, 1, 'processing', clock_timestamp()
        from public.scoped_push_targets('new_offer', offer.order_id, null, array[offer.profile_id]) t
       where t.token ~ '^(ExponentPushToken|ExpoPushToken)\[[^]]+\]$'
      returning id
    ) select array_agg(id) into attempt_ids from seeded;
    if attempt_ids is null then
      update public.push_messages set status = 'suppressed', suppression_reason = 'no_token',
             settled_at = clock_timestamp() where id = msg_id;
      return;
    end if;
  else
    attempt_ids := p_retry_attempt_ids;
  end if;

  for candidate in
    select x.*, m.offer_assignment_id, m.order_id as offer_order_id from public.push_attempts x
      join public.push_messages m on m.id = x.message_id and m.event = 'new_offer'
     where x.id = any(attempt_ids) and x.status = 'processing'
     order by x.id for update of x
  loop
    -- One transport call per attempt, even when pg_net replays its request.
    -- A worker which died after reserving a send has an unknown outcome.
    if candidate.delivery_send_started_at is not null then
      if candidate.delivery_send_started_at < clock_timestamp() - interval '10 minutes' then
        perform public.settle_push_attempt(candidate.id, 'permanent_failed', null, 'OFFER_SEND_UNKNOWN', null);
      end if;
      continue;
    end if;
    select a.offer_expires_at into offer from public.order_assignments a
      join public.orders o on o.id = a.order_id and o.assigned_driver_id = a.driver_id
      join public.drivers d on d.id = a.driver_id
      join lateral public.scoped_push_targets('new_offer', o.id, null, array[d.profile_id]) t
        on t.id = candidate.push_token_id
     where a.id = candidate.offer_assignment_id and a.order_id = candidate.offer_order_id
       and a.status = 'offered' and a.offer_expires_at > clock_timestamp()
       and o.status in ('placed','accepted','preparing','ready')
       and d.profile_id = candidate.recipient_user_id and t.token = candidate.token_snapshot;
    if not found then
      perform public.settle_push_attempt(candidate.id, 'permanent_failed', null, 'OFFER_UNAVAILABLE', null);
      continue;
    end if;
    update public.push_attempts set delivery_send_started_at = clock_timestamp() where id = candidate.id;
    attempt_id := candidate.id;
    message_id := candidate.message_id;
    event := 'new_offer';
    order_id := candidate.offer_order_id;
    recipient_user_id := candidate.recipient_user_id;
    token := candidate.token_snapshot;
    attempt_no := candidate.attempt_no;
    offer_expires_at := offer.offer_expires_at;
    assignment_id := candidate.offer_assignment_id;
    return next;
  end loop;
end $$;
revoke all on function public.prepare_driver_offer_push(uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.prepare_driver_offer_push(uuid,uuid[]) to service_role;

-- A tap can outlive an offer even before the expiry sweep changes its status.
create function public.check_offer_acceptance_deadline() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.offer_expires_at is null or old.offer_expires_at <= clock_timestamp() then
    raise exception 'ORDER_NO_LONGER_AVAILABLE' using errcode='check_violation';
  end if;
  return new;
end $$;
revoke all on function public.check_offer_acceptance_deadline() from public, anon, authenticated;
create trigger check_offer_acceptance_deadline before update of status on public.order_assignments
for each row when (old.status = 'offered' and new.status = 'accepted')
execute function public.check_offer_acceptance_deadline();

-- A native callback is stronger evidence than a provider ticket. Keep each
-- recipient's first observation separately, including an open on a device
-- which was not running when the notification arrived.
create table public.notification_device_receipts (
  message_id uuid not null references public.push_messages(id) on delete cascade,
  recipient_user_id uuid not null references public.users(id) on delete cascade,
  received_at timestamptz not null default clock_timestamp(),
  primary key(message_id,recipient_user_id)
);
revoke all on public.notification_device_receipts from public,anon,authenticated;
alter table public.notification_device_receipts enable row level security;

create function public.record_notification_received(p_message_id uuid) returns void
language sql security definer set search_path=public,pg_temp as $$
  insert into public.notification_device_receipts(message_id,recipient_user_id)
    select p_message_id,auth.uid()
     where public.is_notification_recipient(auth.uid(),p_message_id)
  on conflict do nothing;
$$;
revoke all on function public.record_notification_received(uuid) from public,anon,authenticated;
grant execute on function public.record_notification_received(uuid) to authenticated;

-- The existing open RPC already validates the recipient. Keep its attribution
-- and first-open semantics, and let that same tap confirm device receipt.
create function public.record_tapped_notification_receipt() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.record_notification_received(new.id);
  return new;
end $$;
revoke all on function public.record_tapped_notification_receipt() from public,anon,authenticated;
create trigger record_tapped_notification_receipt after update of opened_at on public.push_messages
for each row when (new.opened_at is not null) execute function public.record_tapped_notification_receipt();

-- ACROSS ACTIVE ORDERS only: if the latest unanswered offer expired before
-- anyone acknowledged it, retain the issue until reassignment or order closure.
create function public.dispatch_offer_notification_issues()
returns table (offer_id uuid, order_code text, driver_name text, issue text, deadline timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not coalesce(public.ops_can('dispatch_orders'), false) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  return query
    select q.id, q.short_code, q.name, q.reason, q.offer_expires_at from (
      select a.id, o.short_code::text, d.name::text, a.offer_expires_at,
             case when a.status='expired' or a.offer_expires_at is null or a.offer_expires_at <= now() then 'expired_unanswered'
                  when m.opened_at is not null or exists(select from public.notification_device_receipts rc where rc.message_id=m.id) then null
                  when m.suppression_reason='no_token' then 'no_token'
                  when m.status='failed' and m.settled_at is null and exists(
                    select from public.push_attempts pa where pa.message_id=m.id and pa.status='retryable_failed'
                      and pa.next_attempt_at<m.expires_at and pa.attempt_no<5
                    ) then 'retry_pending'
                  when m.status='failed' then 'push_failed'
                  when m.status='suppressed' then 'push_suppressed'
                  when (m.id is null or m.status in ('queued','processing'))
                       and a.assigned_at <= now() - interval '5 seconds' then 'unconfirmed'
             end reason
        from public.orders o
        join lateral (select oa.* from public.order_assignments oa where oa.order_id = o.id
                      order by (oa.driver_id is not distinct from o.assigned_driver_id and oa.status in ('offered','accepted')) desc,
                               oa.assigned_at desc, oa.responded_at desc nulls last, oa.id desc limit 1) a on true
        join public.drivers d on d.id = a.driver_id
        left join public.push_messages m on m.offer_assignment_id = a.id
       where o.status in ('placed','accepted','preparing','ready')
         and a.status in ('offered','expired')
    ) q where q.reason is not null order by q.offer_expires_at asc nulls first;
end $$;
revoke all on function public.dispatch_offer_notification_issues() from public, anon, authenticated;
grant execute on function public.dispatch_offer_notification_issues() to authenticated;

-- Persist status notifications at the transition, including when the Edge URL
-- is missing. Keep a separate message for each kitchen staff member so one
-- successful token cannot hide a missing or failed notification for another.
create or replace function public.notify_order_status_event() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare delivery record; target record; msg_id uuid;
begin
  select user_id, restaurant_id into delivery from public.orders where id=new.order_id;
  if not found then return new; end if;
  for target in
    select delivery.user_id as recipient, 'order_' || new.status::text as event
      where new.status in ('accepted','ready','picked_up','out_for_delivery','delivered','cancelled','rejected')
    union all
    select distinct s.profile_id, case when new.status='placed' then 'order_placed_merchant' else 'order_cancelled_merchant' end
      from (values (delivery.restaurant_id)) shop(id)
      left join public.merchant_staff s on s.restaurant_id=shop.id
      where new.status in ('placed','cancelled','rejected')
  loop
    if target.recipient is not null then
      perform public.enqueue_push(target.event,new.order_id,array[target.recipient],
        'evt:'||target.event||'|order:'||new.order_id||'|to:'||target.recipient);
    else
      msg_id := public.enqueue_push(target.event,new.order_id,null,'no-recipient:'||target.event||':'||new.order_id);
      update public.push_messages set status='suppressed',suppression_reason='no_recipient',settled_at=clock_timestamp()
       where id=msg_id and status='queued';
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.notify_order_status_event() from public, anon, authenticated;

create or replace function public.notify_order_cancelled_driver() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare recipient uuid;
begin
  if new.status='cancelled' and old.status is distinct from new.status then
    select profile_id into recipient from public.drivers where id=coalesce(new.assigned_driver_id,old.assigned_driver_id);
    if recipient is not null then
      perform public.enqueue_push('order_cancelled_driver',new.id,array[recipient],
        'evt:order_cancelled_driver|order:'||new.id||'|to:'||recipient);
    end if;
  end if;
  return new;
end $$;
revoke all on function public.notify_order_cancelled_driver() from public, anon, authenticated;

-- Current audience, state and optional transactional preference apply at each
-- transport hand-off. The cancellation driver comes from the persisted
-- recipient snapshot captured before dispatch can release that driver.
create function public.delivery_notice_eligible(p_event text,p_order_id uuid,p_user_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists(select from public.orders o where o.id=p_order_id and
    case
      when p_event in ('order_placed_merchant','order_cancelled_merchant') then
        (case when p_event='order_placed_merchant' then o.status='placed' else o.status in ('cancelled','rejected') end)
        and exists(select from public.merchant_staff s where s.restaurant_id=o.restaurant_id and s.profile_id=p_user_id)
      when p_event='order_ready_pickup' then o.status='ready' and
        exists(select from public.drivers d where d.id=o.assigned_driver_id and d.profile_id=p_user_id)
      when p_event='order_cancelled_driver' then o.status='cancelled' and
        exists(select from public.drivers d where d.profile_id=p_user_id and
          (d.id=o.assigned_driver_id or exists(select from public.order_assignments a where a.driver_id=d.id and a.order_id=o.id)))
      when p_event='driver_assigned' then o.user_id=p_user_id and o.assigned_driver_id is not null
        and o.status in ('placed','accepted','preparing','ready','picked_up','out_for_delivery')
      when p_event='order_accepted' then o.user_id=p_user_id and o.status in ('accepted','preparing')
      else o.user_id=p_user_id and p_event in ('order_ready','order_picked_up','order_out_for_delivery',
                                                'order_delivered','order_cancelled','order_rejected')
           and p_event='order_'||o.status::text
    end);
$$;
revoke all on function public.delivery_notice_eligible(text,uuid,uuid) from public, anon, authenticated;

alter table public.push_messages add column status_notice_prepared_at timestamptz;
create function public.prepare_delivery_notice_push(p_message_id uuid default null, p_retry_attempt_ids uuid[] default null)
returns table (attempt_id uuid,message_id uuid,event text,order_id uuid,recipient_user_id uuid,token text,
               attempt_no smallint,vertical text,route text,expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m public.push_messages; ids uuid[]; recipients uuid[]; a record; owner_id uuid; audience uuid[];
  eligible_count integer; willing_count integer;
  supported text[] := array['order_placed_merchant','order_cancelled_merchant','order_ready_pickup','order_cancelled_driver',
    'driver_assigned','order_accepted','order_ready','order_picked_up','order_out_for_delivery','order_delivered','order_cancelled','order_rejected'];
begin
  if (p_message_id is null)=(p_retry_attempt_ids is null) then return; end if;
  if p_message_id is not null then
    update public.push_messages pm set status_notice_prepared_at=clock_timestamp()
     where pm.id=p_message_id and pm.event=any(supported) and pm.status in ('queued','processing')
       and pm.status_notice_prepared_at is null returning pm.* into m;
    if not found then return; end if;
    select o.user_id into owner_id from public.orders o where o.id=m.order_id;
    audience := coalesce(m.recipient_user_ids, array[owner_id]);
    select count(*), count(*) filter(where allowed), array_agg(u) filter(where allowed)
      into eligible_count,willing_count,recipients from (
        select distinct u, m.event not in ('order_accepted','order_delivered') or not exists(
          select from public.notification_prefs pref where pref.user_id=u and pref.transactional=false) as allowed
        from unnest(audience) u where u is not null and public.delivery_notice_eligible(m.event,m.order_id,u)
      ) checked;
    if m.expires_at<=clock_timestamp() or eligible_count=0 or willing_count=0 then
      update public.push_messages pm set status='suppressed',
        suppression_reason=case when m.expires_at<=clock_timestamp() or eligible_count=0 then 'expired' else 'opted_out' end,
        settled_at=clock_timestamp() where pm.id=m.id;
      return;
    end if;
    -- Keep recipient ownership explicit for both tap attribution and fallback.
    update public.push_messages pm set recipient_user_ids=recipients where pm.id=m.id;
    with seeded as (
      insert into public.push_attempts(message_id,push_token_id,token_snapshot,recipient_user_id,attempt_no,status,claimed_at)
      select m.id,t.id,t.token,t.user_id,1,'processing',clock_timestamp()
        from public.scoped_push_targets(m.event,m.order_id,m.route,recipients) t
       where t.token ~ '^(ExponentPushToken|ExpoPushToken)\[[^]]+\]$'
      on conflict do nothing returning id
    ) select array_agg(id) into ids from seeded;
    if ids is null then
      -- A pre-migration send may already own attempt #1.
      if not exists(select from public.push_attempts pa where pa.message_id=m.id) then
        update public.push_messages pm set status='suppressed',suppression_reason='no_token',settled_at=clock_timestamp() where pm.id=m.id;
      end if;
      return;
    end if;
  else ids := p_retry_attempt_ids;
  end if;
  for a in
    select pa.*,pm.event as notice,pm.order_id as delivery,pm.expires_at as deadline,pm.route as target,
           coalesce(pm.vertical,o.vertical_id::text) as order_vertical
    from public.push_attempts pa join public.push_messages pm on pm.id=pa.message_id
      left join public.orders o on o.id=pm.order_id
    where pa.id=any(ids) and pm.event=any(supported) and pa.status='processing'
    order by pa.id for update of pa
  loop
    if a.delivery_send_started_at is not null then
      if a.delivery_send_started_at<clock_timestamp()-interval '10 minutes' then
        perform public.settle_push_attempt(a.id,'permanent_failed',null,'SEND_OUTCOME_UNKNOWN',null);
      end if;
      continue;
    end if;
    if a.deadline<=clock_timestamp() or not public.delivery_notice_eligible(a.notice,a.delivery,a.recipient_user_id) then
      perform public.settle_push_attempt(a.id,'permanent_failed',null,'NOTICE_NO_LONGER_ELIGIBLE',null);
      continue;
    end if;
    if a.notice in ('order_accepted','order_delivered') and exists(
      select from public.notification_prefs n where n.user_id=a.recipient_user_id and n.transactional=false
    ) then
      perform public.settle_push_attempt(a.id,'permanent_failed',null,'NOTICE_OPTED_OUT',null);
      continue;
    end if;
    if not exists(select from public.scoped_push_targets(a.notice,a.delivery,a.target,array[a.recipient_user_id]) t
                  where t.id=a.push_token_id and t.token=a.token_snapshot) then
      perform public.settle_push_attempt(a.id,'permanent_failed',null,'NOTICE_DEVICE_UNAVAILABLE',null);
      continue;
    end if;
    update public.push_attempts set delivery_send_started_at=clock_timestamp() where id=a.id;
    attempt_id:=a.id; message_id:=a.message_id; event:=a.notice; order_id:=a.delivery; recipient_user_id:=a.recipient_user_id;
    token:=a.token_snapshot; attempt_no:=a.attempt_no; vertical:=a.order_vertical; route:=a.target; expires_at:=a.deadline;
    return next;
  end loop;
end $$;
revoke all on function public.prepare_delivery_notice_push(uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.prepare_delivery_notice_push(uuid,uuid[]) to service_role;

-- Inspect the last 24h, including terminal order transitions. Show the latest
-- attempt per token: an earlier failed try must not obscure a later receipt.
create function public.dispatch_delivery_notice_status()
returns table(message_id uuid,order_code text,event text,transport text,queued_at timestamptz,opened_at timestamptz,received_at timestamptz)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  if not coalesce(public.ops_can('dispatch_orders'), false) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  return query
    with statuses as (
    select m.id,o.short_code::text,m.event,
      case when m.opened_at is not null then 'opened'
           when receipt.first_received is not null then 'app_received'
           when m.suppression_reason is not null then m.suppression_reason
           when s.provider_ok then 'provider_accepted'
           when s.expo_ok then 'expo_accepted'
           when s.superseded then 'expired'
           when s.opted_out then 'opted_out'
           when s.no_device then 'no_token'
           when s.can_retry and m.expires_at>now() then 'retry_pending'
           when s.failed or m.status='failed' then 'failed'
           when m.expires_at<=now() then 'expired'
           when m.queued_at<now()-interval '2 minutes' then 'unconfirmed'
           else 'pending' end as state,
      m.queued_at,m.opened_at,least(receipt.first_received,m.opened_at) as first_received
    from public.push_messages m join public.orders o on o.id=m.order_id
    left join lateral (select min(r.received_at) as first_received from public.notification_device_receipts r
                       where r.message_id=m.id) receipt on true
    left join lateral (
      select bool_or(t.status='provider_accepted') as provider_ok,
        bool_or(t.status='expo_accepted') as expo_ok, bool_or(t.status='retryable_failed' and t.next_attempt_at<m.expires_at and t.attempt_no<5) as can_retry,
        bool_and(t.status='permanent_failed' and coalesce(t.error_code,'')='NOTICE_NO_LONGER_ELIGIBLE') as superseded,
        bool_and(t.status='permanent_failed' and coalesce(t.error_code,'')='NOTICE_OPTED_OUT') as opted_out,
        bool_and(t.status='permanent_failed' and coalesce(t.error_code,'')='NOTICE_DEVICE_UNAVAILABLE') as no_device,
        bool_and(t.status in ('permanent_failed','retryable_failed','expired')) as failed
      from (select distinct on (a.token_snapshot) a.status,a.next_attempt_at,a.attempt_no,a.error_code from public.push_attempts a where a.message_id=m.id
            order by a.token_snapshot,a.attempt_no desc) t
    ) s on true
    where m.queued_at>=now()-interval '24 hours'
      and m.event in ('new_offer','order_placed_merchant','order_cancelled_merchant','order_ready_pickup','order_cancelled_driver',
                      'driver_assigned','order_accepted','order_ready','order_picked_up','order_out_for_delivery','order_delivered','order_cancelled','order_rejected')
    ), recent as (
      select x.id from statuses x order by x.queued_at desc,x.id limit 100
    )
    select x.id,x.short_code,x.event,x.state,x.queued_at,x.opened_at,x.first_received from statuses x
     where x.id in (select r.id from recent r) or x.state in ('failed','retry_pending','unconfirmed','no_token','no_recipient')
     order by x.queued_at desc,x.id;
end $$;
revoke all on function public.dispatch_delivery_notice_status() from public, anon, authenticated;
grant execute on function public.dispatch_delivery_notice_status() to authenticated;

-- Direct pg_net requests queued before an update have no message id. Hand them
-- to the same durable queue, preserving the original sender's audience.
create function public.enqueue_legacy_delivery_notice(p_event text,p_order_id uuid,p_recipients uuid[] default null)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare recipient uuid; audience uuid[];
begin
  if p_recipients is null then
    if p_event in ('order_placed_merchant','order_cancelled_merchant','order_ready_pickup','order_cancelled_driver') then return; end if;
    select array[o.user_id] into audience from public.orders o where o.id=p_order_id;
  else audience:=p_recipients;
  end if;
  for recipient in select distinct u from unnest(audience) u where u is not null loop
    if public.delivery_notice_eligible(p_event,p_order_id,recipient) then
      perform public.enqueue_push(p_event,p_order_id,array[recipient],'evt:'||p_event||'|order:'||p_order_id||'|to:'||recipient);
    end if;
  end loop;
end $$;
revoke all on function public.enqueue_legacy_delivery_notice(text,uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.enqueue_legacy_delivery_notice(text,uuid,uuid[]) to service_role;
