-- Keep the producer's per-proposal / per-handoff identity (235, 240, 241).
-- A notification that still names the right order may refer to an old decision.
-- NULL means it cannot be sent. Never extend a transport deadline.
create function private.notice_deadline(m public.push_messages, recipient uuid)
returns timestamptz language plpgsql stable set search_path = '' as $$
declare cutoff timestamptz;
begin
  if m.event = 'order_item_decision' then
    select least(m.expires_at, p.expires_at) into cutoff
      from public.orders o join private.order_item_recoveries p on p.id=o.item_recovery_id and p.order_id=o.id
      where o.id=m.order_id and o.user_id=recipient and o.status in ('accepted','preparing')
        and p.status='pending' and m.idempotency_key='order_item_decision:'||p.id;
  elsif m.event in ('customer_handoff_request','merchant_handoff_request','driver_handoff_update') then
    select case when m.event='driver_handoff_update' then m.expires_at
                else least(m.expires_at,i.deadline_at) end into cutoff
      from public.orders o join private.order_handoff_issues i on i.id=o.handoff_issue_id and i.order_id=o.id
      where o.id=m.order_id and i.resolved_at is null and private.handoff_current(i,o)
        and case when m.event='driver_handoff_update' then
              i.reported_by=recipient and i.response is not null
              and m.idempotency_key='handoff:'||i.id||':'||i.response
            else i.response is null and i.escalated_at is null
              and m.idempotency_key='handoff:'||i.id||':request'
              and case when m.event='customer_handoff_request' then
                    i.kind='customer_unreachable' and o.user_id=recipient
                  else i.kind='restaurant_closed' and exists (
                    select from public.merchant_staff s where s.restaurant_id=o.restaurant_id and s.profile_id=recipient)
                  end
            end;
  elsif m.event = 'driver_assigned' then
    -- The copy describes a driver heading to pickup. Use the same pre-pickup
    -- stages as driver_respond (230) on the initial claim and every retry.
    select m.expires_at into cutoff from public.orders o
      where o.id=m.order_id and o.user_id=recipient and o.assigned_driver_id is not null
        and o.status in ('placed','accepted','preparing','ready');
  elsif public.delivery_notice_eligible(m.event,m.order_id,recipient) then
    cutoff:=m.expires_at;
  end if;
  return cutoff;
end $$;
revoke all on function private.notice_deadline(public.push_messages,uuid) from public,anon,authenticated;

-- Keep the delivery notice claim, one-attempt-per-installation rule and
-- ambiguous-send protections from 266. Check the same decision at every retry.
create function private.routine_order_notice(ev text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select ev in ('order_accepted','driver_assigned','order_ready','order_picked_up','order_delivered');
$$;
revoke all on function private.routine_order_notice(text) from public,anon,authenticated;
create or replace function public.prepare_delivery_notice_push(p_message_id uuid default null, p_retry_attempt_ids uuid[] default null)
returns table (attempt_id uuid,message_id uuid,event text,order_id uuid,recipient_user_id uuid,token text,
               attempt_no smallint,vertical text,route text,expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m public.push_messages; ids uuid[]; recipients uuid[]; a record; owner_id uuid; audience uuid[];
  eligible_count integer; willing_count integer;
  supported text[] := array['order_placed_merchant','order_cancelled_merchant','order_ready_pickup','order_cancelled_driver',
    'driver_assigned','order_accepted','order_ready','order_picked_up','order_out_for_delivery','order_delivered','order_cancelled','order_rejected',
    'order_item_decision','customer_handoff_request','merchant_handoff_request','driver_handoff_update'];
begin
  if (p_message_id is null)=(p_retry_attempt_ids is null) then return; end if;
  if p_message_id is not null then
    update public.push_messages pm set status_notice_prepared_at=clock_timestamp(),status='processing'
     where pm.id=p_message_id and pm.event=any(supported) and pm.status in ('queued','processing')
       and pm.status_notice_prepared_at is null and pm.edge_claimed_at is null returning pm.* into m;
    if not found then return; end if;
    select o.user_id into owner_id from public.orders o where o.id=m.order_id;
    audience := coalesce(m.recipient_user_ids, array[owner_id]);
    select count(*), count(*) filter(where allowed), array_agg(u) filter(where allowed)
      into eligible_count,willing_count,recipients from (
        select distinct u, not private.routine_order_notice(m.event) or not exists(
          select from public.notification_prefs pref where pref.user_id=u and pref.transactional=false) as allowed
        from unnest(audience) u where u is not null and private.notice_deadline(m,u)>clock_timestamp()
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
    select pa.*,pm.event as notice,pm.order_id as delivery,private.notice_deadline(pm,pa.recipient_user_id) as deadline,pm.route as target,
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
    if a.deadline is null or a.deadline<=clock_timestamp() then
      perform public.settle_push_attempt(a.id,'permanent_failed',null,'NOTICE_NO_LONGER_ELIGIBLE',null);
      continue;
    end if;
    if private.routine_order_notice(a.notice) and exists(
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

-- Limit the customer inbox and its badge to the same surface and current
-- recipient. An operator who also orders food can use multiple apps.
do $migration$
declare
  src text;
  f regprocedure;
  anchor text := 'public.is_notification_recipient((select auth.uid()), m.id)';
begin
  foreach f in array array['public.my_notification_inbox(integer,timestamptz,uuid)'::regprocedure,
                           'public.my_unread_notification_count()'::regprocedure] loop
    src:=pg_get_functiondef(f);
    if strpos(src,anchor)=0 then raise exception 'Unknown notification inbox definition %', f; end if;
    execute replace(src,anchor,anchor||$predicate$
     and private.push_surface_matches(m.event,m.order_id,m.route,(select auth.uid()),'customer')
     and exists (select from public.users u where u.id=(select auth.uid()) and not u.is_blocked)
     and (m.event not in ('order_item_decision','customer_handoff_request')
          or private.notice_deadline(m,(select auth.uid()))>statement_timestamp())
    $predicate$);
  end loop;
  src:=pg_get_functiondef('public.dispatch_delivery_notice_status()'::regprocedure);
  anchor:=$events$'order_delivered','order_cancelled','order_rejected')$events$;
  if strpos(src,anchor)=0 then raise exception 'Unknown dispatch notice definition'; end if;
  execute replace(src,anchor,$events$'order_delivered','order_cancelled','order_rejected',
                'order_item_decision','customer_handoff_request','merchant_handoff_request','driver_handoff_update')
      and (m.event not in ('order_item_decision','customer_handoff_request','merchant_handoff_request','driver_handoff_update')
        or m.opened_at is not null or receipt.first_received is not null or s.provider_ok or s.expo_ok
        or exists(select from unnest(m.recipient_user_ids) recipient
                  where private.notice_deadline(m,recipient)>statement_timestamp()))$events$);
end $migration$;
