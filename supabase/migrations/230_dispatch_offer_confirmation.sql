-- A pending offer reserves the driver slot. Only an accepted offer identifies
-- a rider to the customer. Lock the order first on every response and expiry
-- so manual reassignments, retries and the sweep agree on its current owner.
do $$
declare
  definition text := pg_get_functiondef('public.assign_driver(uuid,uuid)'::regprocedure);
  old_snapshot text := 'assigned_driver_id=p_driver_id, rider=public.rider_snapshot(p_driver_id)';
  previous_driver text := 'v_previous := v_order.assigned_driver_id;';
begin
  if position(old_snapshot in definition) = 0 or position(previous_driver in definition) = 0 then
    raise exception '230: unexpected assign_driver definition';
  end if;
  definition := replace(definition, old_snapshot, 'assigned_driver_id=p_driver_id, rider=null');
  definition := replace(definition, previous_driver, previous_driver || $guards$
  -- A dispatched bag cannot change hands through an unanswered pickup offer.
  if v_order.fulfillment_type is distinct from 'platform'
     or v_order.status in ('picked_up','out_for_delivery')
     or (v_order.payment_method = 'card' and v_order.payment_status is distinct from 'paid') then
    raise exception 'ORDER_NOT_ASSIGNABLE' using errcode='check_violation';
  end if;
  if v_previous = p_driver_id and exists (
    select 1 from public.order_assignments where order_id=p_order_id and driver_id=p_driver_id
      and (status='accepted' or (status='offered' and offer_expires_at > clock_timestamp()))
  ) then return; end if;
$guards$);
  execute definition;
end $$;

create or replace function public.driver_respond(p_assignment_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  offer public.order_assignments;
  driver public.drivers;
  delivery public.orders;
  caller uuid := auth.uid();
begin
  if caller is null or p_accept is null then
    raise exception 'INVALID_OFFER_RESPONSE' using errcode='check_violation';
  end if;
  select a.* into offer from public.order_assignments a
    join public.drivers d on d.id = a.driver_id
   where a.id = p_assignment_id and d.profile_id = caller;
  if not found then raise exception 'NOT_YOUR_ASSIGNMENT' using errcode='check_violation'; end if;
  -- assign_driver and auto_assign_order also lock the order before the offer.
  select * into strict delivery from public.orders where id = offer.order_id for update;
  select * into strict offer from public.order_assignments where id = p_assignment_id for update;
  select * into strict driver from public.drivers where id = offer.driver_id for update;
  if driver.profile_id is distinct from caller then
    raise exception 'NOT_YOUR_ASSIGNMENT' using errcode='check_violation';
  end if;
  -- A response may be retried when the first HTTP acknowledgement was lost.
  if (not p_accept and offer.status = 'rejected') or
     (p_accept and offer.status = 'accepted' and delivery.assigned_driver_id = driver.id) then return; end if;
  if offer.status <> 'offered' or delivery.assigned_driver_id is distinct from driver.id then
    raise exception 'ALREADY_RESPONDED' using errcode='check_violation';
  end if;
  if coalesce(offer.offer_expires_at, '-infinity') <= clock_timestamp() then
    raise exception 'OFFER_EXPIRED' using errcode='check_violation';
  end if;

  if not p_accept then
    update public.order_assignments set status='rejected', responded_at=now() where id=offer.id;
    update public.orders set assigned_driver_id=null, rider=null where id=delivery.id;
    return;
  end if;
  if driver.is_verified is not true or driver.is_active is not true then
    raise exception 'DRIVER_NOT_ELIGIBLE' using errcode='check_violation';
  end if;
  if delivery.status not in ('placed','accepted','preparing','ready')
     or delivery.fulfillment_type is distinct from 'platform'
     or (delivery.payment_method = 'card' and delivery.payment_status is distinct from 'paid') then
    raise exception 'ORDER_NO_LONGER_AVAILABLE' using errcode='check_violation';
  end if;

  update public.order_assignments set status='accepted', responded_at=now() where id=offer.id;
  update public.drivers set status='on_job' where id=driver.id;
  update public.orders set rider=public.rider_snapshot(driver.id) where id=delivery.id;
  perform public.enqueue_push(p_event => 'driver_assigned', p_order_id => delivery.id,
    p_idempotency_key => 'driver_assigned:' || delivery.id::text || ':' || driver.id::text);
end $$;

revoke all on function public.driver_respond(uuid,boolean) from public, anon;
grant execute on function public.driver_respond(uuid,boolean) to authenticated, service_role;

create or replace function public.dispatch_sweep()
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  delivery record;
  mode text;
  offers_made integer := 0;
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

  select value #>> '{}' into mode from public.platform_settings where key='dispatch_mode';
  for delivery in
    select o.id from public.orders o left join public.zones z on z.id=o.zone
     where o.status in ('accepted','preparing','ready') and o.fulfillment_type='platform'
       and o.dropoff_geo is not null and (o.payment_method='cash_on_delivery' or o.payment_status='paid')
       and coalesce(z.dispatch_mode, mode)='auto'
       and not exists (select 1 from public.order_assignments a where a.order_id=o.id and a.status in ('offered','accepted'))
     order by o.placed_at, o.id limit 50 for update of o skip locked
  loop
    if public.auto_assign_order(delivery.id) is not null then offers_made := offers_made+1; end if;
  end loop;
  return offers_made;
end $$;

revoke all on function public.dispatch_sweep() from public, anon, authenticated;
grant execute on function public.dispatch_sweep() to service_role;

-- Existing in-flight orders can still contain a rider from an earlier offer.
update public.orders o set rider=null
 where o.fulfillment_type='platform' and o.status in ('placed','accepted','preparing','ready') and o.rider is not null
   and not exists (select 1 from public.order_assignments a where a.order_id=o.id and a.driver_id=o.assigned_driver_id and a.status='accepted');

-- Dashboard actions use the offer the dispatcher actually saw. If another
-- rider accepted in the meantime, the operator must review the current state.
create or replace function public.dispatch_offer_driver(p_order_id uuid, p_driver_id uuid, p_previous_offer_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  owner_id uuid;
  current_offer public.order_assignments;
begin
  if auth.uid() is null or coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode='check_violation';
  end if;
  select assigned_driver_id into owner_id from public.orders where id=p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode='check_violation'; end if;
  select * into current_offer from public.order_assignments where order_id=p_order_id and status in ('offered','accepted')
    order by assigned_at desc limit 1;
  if owner_id=p_driver_id and current_offer.driver_id=p_driver_id and
    (current_offer.status='accepted' or current_offer.offer_expires_at > clock_timestamp()) then return; end if;
  if (p_previous_offer_id is null and (current_offer.id is not null or owner_id is not null))
     or (p_previous_offer_id is not null and (current_offer.id is distinct from p_previous_offer_id or
         current_offer.status is distinct from 'offered' or owner_id is distinct from current_offer.driver_id)) then
    raise exception 'OFFER_CHANGED' using errcode='check_violation';
  end if;
  perform public.assign_driver(p_order_id,p_driver_id);
end $$;
revoke all on function public.dispatch_offer_driver(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.dispatch_offer_driver(uuid,uuid,uuid) to authenticated,service_role;

-- Reserving a rider at offer creation does not confirm physical pickup. Keep
-- the existing state machine and customer/merchant paths intact.
do $$
declare
  definition text := pg_get_functiondef('public.advance_order_status(uuid,public.order_status_type,text)'::regprocedure);
  anchor text := 'if not v_ok then raise exception ''NOT_AUTHORIZED''';
begin
  if position(anchor in definition)=0 then raise exception '230: unexpected advance_order_status definition'; end if;
  execute replace(definition, anchor, $guard$
  if v_actor='driver' and p_new_status='picked_up' and not exists (
    select 1 from public.order_assignments a where a.order_id=p_order_id
      and a.driver_id=v_order.assigned_driver_id and a.status='accepted'
  ) then raise exception 'ASSIGNMENT_NOT_ACCEPTED' using errcode='check_violation'; end if;
  $guard$ || anchor);
end $$;
