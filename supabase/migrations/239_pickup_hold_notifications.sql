-- A held order can already have an accepted driver. Approval changes the ticket
-- without advancing the order status. Wake the roles that need the revised state.
create function private.notify_pickup_hold_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  assigned_user uuid;
  kitchen_users uuid[];
  change_id text;
begin
  if new.item_recovery_id is not distinct from old.item_recovery_id then return new; end if;
  -- Cancellation has its own transactional driver and kitchen notifications.
  if new.status not in ('accepted','preparing','ready') then return new; end if;
  change_id := coalesce(new.item_recovery_id, old.item_recovery_id)::text ||
    case when new.item_recovery_id is null then ':released' else ':held' end;

  select d.profile_id into assigned_user
    from public.drivers d join public.order_assignments a on a.driver_id=d.id
    where d.id=new.assigned_driver_id and a.order_id=new.id and a.status='accepted' limit 1;
  if assigned_user is not null then
    perform public.enqueue_push(p_event=>'driver_pickup_update',p_order_id=>new.id,
      p_recipient_user_ids=>array[assigned_user],p_idempotency_key=>'driver_pickup_update:'||change_id,
      p_route=>'/job/'||new.id,p_expires_in=>interval '10 minutes');
  end if;

  if new.item_recovery_id is null then
    select array_agg(s.profile_id) into kitchen_users from public.merchant_staff s where s.restaurant_id=new.restaurant_id;
    if cardinality(kitchen_users)>0 then
      perform public.enqueue_push(p_event=>'merchant_ticket_update',p_order_id=>new.id,
        p_recipient_user_ids=>kitchen_users,p_idempotency_key=>'merchant_ticket_update:'||change_id,
        p_route=>'/order/'||new.id,p_expires_in=>interval '30 minutes');
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.notify_pickup_hold_change() from public,anon,authenticated;
create trigger notify_pickup_hold_change after update of item_recovery_id on public.orders
  for each row when (old.item_recovery_id is distinct from new.item_recovery_id)
  execute function private.notify_pickup_hold_change();
