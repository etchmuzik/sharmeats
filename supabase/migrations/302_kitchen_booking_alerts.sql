-- Home cooks and private chefs use the customer app. A booking is never an
-- orders row. Keep its identifier inside the outbox key, off the lock screen.
create function private.kitchen_notice_route(ev text)
returns text language sql immutable parallel safe set search_path='' as $$
  select case
    when ev in ('kitchen_requested','kitchen_customer_cancelled','kitchen_quote_accepted')
      then '/kitchens/provider'
    when ev in ('kitchen_meal_confirmed','kitchen_declined','kitchen_quoted','kitchen_provider_cancelled')
      then '/kitchens/bookings'
  end
$$;
revoke all on function private.kitchen_notice_route(text) from public,anon,authenticated;

create function private.notify_kitchen_booking()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  cook uuid;
  recipient uuid;
  ev text;
begin
  if actor is null or (tg_op = 'UPDATE' and old.status = new.status) then return null; end if;
  select owner_id into cook from private.kitchen_providers where id=new.provider_id;
  if cook is null or cook=new.customer_id then return null; end if;

  if actor=new.customer_id then
    recipient:=cook;
    if tg_op='INSERT' and new.status='requested' then ev:='kitchen_requested';
    elsif tg_op='UPDATE' and new.status='cancelled' then ev:='kitchen_customer_cancelled';
    elsif tg_op='UPDATE' and new.kind='chef' and old.status='quoted' and new.status='confirmed'
      then ev:='kitchen_quote_accepted';
    end if;
  elsif actor=cook and tg_op='UPDATE' then
    recipient:=new.customer_id;
    ev:=case
      when new.kind='meal' and new.status='confirmed' then 'kitchen_meal_confirmed'
      when new.status='declined' then 'kitchen_declined'
      when new.status='quoted' then 'kitchen_quoted'
      when new.status='cancelled' then 'kitchen_provider_cancelled'
    end;
  end if;
  if ev is null or not private.kitchen_account_enabled(recipient) then return null; end if;

  -- Each transition in the booking state machine occurs at most once.
  perform public.enqueue_push(
    p_event=>ev, p_recipient_user_ids=>array[recipient],
    p_idempotency_key=>'booking:'||new.id||':'||ev,
    p_route=>private.kitchen_notice_route(ev),
    -- A last-minute cancellation or decline must survive the next 30s sweep
    -- and a failed first send. Requests and confirmations still stop at service.
    p_expires_in=>least(interval '6 hours',case when new.status in ('cancelled','declined')
      then greatest(interval '30 minutes',new.service_at-now()) else new.service_at-now() end));
  return null;
exception when others then
  -- Never fail a reservation or leak any request text into the log.
  raise warning 'Kitchen notification unavailable (%)',sqlstate;
  return null;
end $$;
revoke all on function private.notify_kitchen_booking() from public,anon,authenticated;
create trigger kitchen_booking_alert after insert or update of status on private.kitchen_bookings
  for each row execute function private.notify_kitchen_booking();

-- Preserve the producer's per-booking key through dispatch and recovery
-- (241, 246). Otherwise two requests for one cook share a null order_id.
create or replace function public.is_repeatable_order_push(p_event text)
returns boolean language sql immutable parallel safe set search_path='' as $$
  select p_event = any(array['order_item_decision','driver_pickup_update','merchant_ticket_update',
    'driver_handoff_update','merchant_handoff_request','customer_handoff_request','new_message',
    'kitchen_requested','kitchen_customer_cancelled','kitchen_quote_accepted',
    'kitchen_meal_confirmed','kitchen_declined','kitchen_quoted','kitchen_provider_cancelled']);
$$;

-- Use the durable identity and live booking for the first send and every
-- retry. A quote may already have been accepted or a request withdrawn.
create function private.kitchen_notice_current(m public.push_messages, recipient uuid)
returns boolean language plpgsql stable set search_path='' as $$
declare
  booking_id uuid;
begin
  if m.order_id is not null or m.recipient_user_ids is distinct from array[recipient]
     or m.route is distinct from private.kitchen_notice_route(m.event)
     or not private.kitchen_account_enabled(recipient) then return false; end if;
  booking_id:=split_part(m.idempotency_key,':',2)::uuid;
  return exists (
    select from private.kitchen_bookings b join private.kitchen_providers p on p.id=b.provider_id
    where b.id=booking_id and m.idempotency_key='booking:'||b.id||':'||m.event
      and m.expires_at>statement_timestamp()
      and (b.service_at>statement_timestamp() or b.status in ('cancelled','declined'))
      and case m.event
        when 'kitchen_requested' then b.status='requested' and recipient=p.owner_id
        when 'kitchen_customer_cancelled' then b.status='cancelled' and recipient=p.owner_id
        when 'kitchen_quote_accepted' then b.status='confirmed' and b.kind='chef' and recipient=p.owner_id
        when 'kitchen_meal_confirmed' then b.status='confirmed' and b.kind='meal' and recipient=b.customer_id
        when 'kitchen_quoted' then b.status='quoted' and recipient=b.customer_id
        when 'kitchen_declined' then b.status='declined' and recipient=b.customer_id
        when 'kitchen_provider_cancelled' then b.status='cancelled' and recipient=b.customer_id
        else false end);
exception when invalid_text_representation then return false;
end $$;
revoke all on function private.kitchen_notice_current(public.push_messages,uuid) from public,anon,authenticated;

-- The service-only claim still requires a matching, non-null order for
-- all legacy events. Settle stale booking messages instead of reclaiming them.
create or replace function public.claim_enqueued_order_push(p_id uuid,p_event text,p_order_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare m public.push_messages;
begin
  if private.kitchen_notice_route(p_event) is not null then
    if p_order_id is not null then return false; end if;
    select * into m from public.push_messages
      where id=p_id and event=p_event and order_id is null and status='processing'
        and edge_claimed_at is null and expires_at>now() for update;
    if not found then return false; end if;
    if not private.kitchen_notice_current(m,m.recipient_user_ids[1]) then
      update public.push_messages set status='suppressed', suppression_reason='expired',settled_at=now() where id=p_id;
      return false;
    end if;
    update public.push_messages set edge_claimed_at=clock_timestamp() where id=p_id;
    return true;
  end if;
  update public.push_messages set edge_claimed_at=clock_timestamp()
  where id=p_id and event=p_event and order_id=p_order_id and public.is_repeatable_order_push(event)
    and status='processing' and edge_claimed_at is null and expires_at>now();
  return found;
end $$;
revoke all on function public.claim_enqueued_order_push(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.claim_enqueued_order_push(uuid,text,uuid) to service_role;

-- Extend the current surface and exact-token checks without replacing the
-- refund or campaign guards. Untagged devices remain ineligible (242).
do $migration$
declare
  src text:=pg_get_functiondef('private.push_surface_matches(text,uuid,text,uuid,text)'::regprocedure);
  anchor text:=$anchor$if ev in ('support_new_message','kyc_submitted')$anchor$;
begin
  if strpos(src,anchor)=0 then raise exception 'Unknown push surface mapping'; end if;
  execute replace(src,anchor,$scope$if private.kitchen_notice_route(ev) is not null then
    return ref is null and surface='customer' and route=private.kitchen_notice_route(ev)
      and private.kitchen_account_enabled(uid)
      and (route='/kitchens/bookings' or exists(select from private.kitchen_providers p
        where p.owner_id=uid and p.status='approved'));
  end if;
  $scope$||anchor);

  src:=pg_get_functiondef('public.scoped_push_retry_targets(uuid[])'::regprocedure);
  anchor:='and t.token=a.token_snapshot and t.id=a.push_token_id';
  if strpos(src,anchor)=0 then raise exception 'Unknown push retry target check'; end if;
  execute replace(src,anchor,anchor||$scope$
     and (private.kitchen_notice_route(m.event) is null or private.kitchen_notice_current(m,a.recipient_user_id))$scope$);
end $migration$;
