-- A dispatch snapshot includes the identity of every active order we checked.
-- Missing IDs (including a concurrent new order) are never clearance to offer.
-- The purchase desk and purchase_offer_guard in 341 remain authoritative.
create function public.dispatch_purchase_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare operator_role text;
begin
  select u.role::text into operator_role from public.users u where u.id = auth.uid();
  if coalesce(operator_role,'') not in ('admin','dispatcher') or not coalesce(public.ops_can('dispatch_orders'), false) then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'can_open', operator_role = 'admin',
    'orders', coalesce((
      select jsonb_object_agg(o.id, case
        when p.order_id is null then 'standard'
        when p.purchased_at is null or o.status not in ('preparing', 'ready') then 'purchase_pending'
        else 'purchased' end)
      from public.orders o
      left join private.independent_purchases p on p.order_id = o.id
      where o.status not in ('delivered', 'cancelled', 'rejected')
    ), '{}'::jsonb)
  );
end $$;
revoke all on function public.dispatch_purchase_status() from public, anon, authenticated, service_role;
grant execute on function public.dispatch_purchase_status() to authenticated;
notify pgrst,'reload schema';
