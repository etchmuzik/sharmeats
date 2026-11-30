-- Receipt readback has the same live operator authority as issuing an offer.
-- A receipt created during an MFA session remains private after assurance drops.
create or replace function public.get_dispatch_offer_receipt(p_request_id uuid)
returns table(request_id uuid,order_id uuid,driver_id uuid,assignment_id uuid,status text)
language sql stable security definer set search_path='' as $$
 select r.request_id,r.order_id,r.driver_id,r.assignment_id,coalesce(a.status::text,'removed')
 from private.dispatch_offer_receipts r join public.users u on u.id=r.actor_id
 left join public.order_assignments a on a.id=r.assignment_id and a.driver_id=r.driver_id and a.order_id=r.order_id
 where r.actor_id=auth.uid() and r.request_id=p_request_id and not u.is_blocked and public.auth_role() in ('dispatcher','admin')
$$;
