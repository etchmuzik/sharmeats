-- A dispatcher can lose the HTTP response after an offer was committed. Keep
-- the original assignment identity even after the driver responds or its TTL expires.
create table private.dispatch_offer_receipts (
 actor_id uuid not null references public.users(id) on delete cascade,
 request_id uuid not null,
 order_id uuid not null references public.orders(id) on delete cascade,
 driver_id uuid not null,
 previous_offer_id uuid,
 assignment_id uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(actor_id,request_id)
);
create index dispatch_offer_receipts_order_idx on private.dispatch_offer_receipts(order_id);
alter table private.dispatch_offer_receipts enable row level security;
revoke all on private.dispatch_offer_receipts from public,anon,authenticated;

create function public.get_dispatch_offer_receipt(p_request_id uuid)
returns table(request_id uuid,order_id uuid,driver_id uuid,assignment_id uuid,status text)
language sql stable security definer set search_path='' as $$
 select r.request_id,r.order_id,r.driver_id,r.assignment_id,coalesce(a.status::text,'removed')
 from private.dispatch_offer_receipts r join public.users u on u.id=r.actor_id
 left join public.order_assignments a on a.id=r.assignment_id and a.driver_id=r.driver_id and a.order_id=r.order_id
 where r.actor_id=auth.uid() and r.request_id=p_request_id and not u.is_blocked and u.role in ('dispatcher','admin')
$$;

create function public.dispatch_offer_driver_once(p_request_id uuid,p_order_id uuid,p_driver_id uuid,p_previous_offer_id uuid)
returns table(request_id uuid,order_id uuid,driver_id uuid,assignment_id uuid,status text)
language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); receipt private.dispatch_offer_receipts; assignment uuid;
begin
 if caller is null or coalesce(public.auth_role()::text,'') not in ('dispatcher','admin') or not exists(
   select from public.users u where u.id=caller and not u.is_blocked and u.role in ('dispatcher','admin')) then
   raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 if p_request_id is null or p_order_id is null or p_driver_id is null then
   raise exception 'INVALID_DISPATCH_REQUEST' using errcode='23514'; end if;
 -- Acquire the intent lock first. Two retries wait for each other even when a
 -- changed payload names a different order. A rollback leaves the key usable.
 perform pg_advisory_xact_lock(hashtextextended('sharmeats:dispatch-offer:'||caller||':'||p_request_id,0));
 select r.* into receipt from private.dispatch_offer_receipts r where r.actor_id=caller and r.request_id=p_request_id;
 if found then
   if (receipt.order_id,receipt.driver_id,receipt.previous_offer_id) is distinct from (p_order_id,p_driver_id,p_previous_offer_id) then
     raise exception 'DISPATCH_REQUEST_CHANGED' using errcode='23514'; end if;
 else
   -- This authority locks the order for the remainder of the transaction,
   -- including when it acknowledges an existing unanswered or accepted offer.
   perform public.dispatch_offer_driver(p_order_id,p_driver_id,p_previous_offer_id);
   select a.id into assignment from public.order_assignments a join public.orders o on o.id=a.order_id and o.assigned_driver_id=a.driver_id
     where a.order_id=p_order_id and a.driver_id=p_driver_id and a.status in ('offered','accepted')
     order by a.assigned_at desc,a.id desc limit 1;
   if assignment is null then raise exception 'OFFER_CHANGED' using errcode='23514'; end if;
   insert into private.dispatch_offer_receipts(actor_id,request_id,order_id,driver_id,previous_offer_id,assignment_id)
   values(caller,p_request_id,p_order_id,p_driver_id,p_previous_offer_id,assignment);
 end if;
 return query select r.* from public.get_dispatch_offer_receipt(p_request_id) r;
end $$;
revoke all on function public.get_dispatch_offer_receipt(uuid),public.dispatch_offer_driver_once(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_dispatch_offer_receipt(uuid),public.dispatch_offer_driver_once(uuid,uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';
