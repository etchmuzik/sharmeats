-- Each chat message has its own outbox row, including when the same sender
-- writes twice to the same order. Transport retries adopt that row by its ID.
create or replace function public.is_repeatable_order_push(p_event text)
returns boolean language sql immutable parallel safe set search_path = '' as $$
  select p_event = any(array['order_item_decision','driver_pickup_update','merchant_ticket_update',
    'driver_handoff_update','merchant_handoff_request','customer_handoff_request','new_message']);
$$;

create or replace function public.notify_order_message()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  recipients uuid[];
begin
  select array_agg(p.uid order by p.uid) into recipients
  from public.orders o
  cross join lateral (
    select o.user_id as uid
    union select d.profile_id from public.drivers d where d.id = o.assigned_driver_id
    union select m.profile_id from public.merchant_staff m where m.restaurant_id = o.restaurant_id
  ) p
  where o.id = new.order_id and p.uid <> new.sender_id;

  if cardinality(recipients) > 0 then
    perform public.enqueue_push(
      p_event => 'new_message', p_order_id => new.order_id, p_recipient_user_ids => recipients,
      p_idempotency_key => 'order-message:' || new.id::text
    );
  end if;
  return new;
exception when others then
  -- Saving the conversation still succeeds if the notification cannot be queued.
  raise warning 'Order chat notification enqueue failed (%)', sqlstate;
  return new;
end;
$$;
revoke all on function public.notify_order_message() from public, anon, authenticated;
comment on function public.notify_order_message() is
  'Queues one generic notification per order_messages.id for the other order participants. The dispatcher rechecks recipient preferences and current app roles before delivery.';
