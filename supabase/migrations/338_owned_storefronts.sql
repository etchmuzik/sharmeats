-- Browse only. A result is a real restaurant ID, so menu, cart and checkout
-- stay on that branch. No shop is published, renamed or granted access here.
set local lock_timeout = '4s';

create function public.resolve_owned_storefronts(p_vertical_id text, p_address_id uuid)
returns table(storefront text, restaurant_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare
  buyer uuid := auth.uid();
  dropoff public.geography;
  destination public.zone_type;
begin
  if buyer is null or p_address_id is null or p_vertical_id is null
     or p_vertical_id not in ('grocery', 'pharmacy')
     or public.user_can_view_vertical(buyer, p_vertical_id) is not true then
    return;
  end if;

  -- Like checkout, use only the caller's selected saved pin. The same empty
  -- result covers a missing address, another customer's address and no route.
  select a.geo into dropoff
    from public.addresses a join public.users u on u.id = a.user_id
    where a.id = p_address_id and a.user_id = buyer and u.is_blocked is not true;
  if dropoff is null or public.is_within_service_area(
    public.st_y(dropoff::public.geometry), public.st_x(dropoff::public.geometry)
  ) is not true then return; end if;

  destination := public.resolve_zone_nearest(dropoff);
  if not exists(select from public.zones z where z.id = destination and z.is_active)
     or private.service_fee_matches(p_vertical_id, destination) is not true then
    return;
  end if;

  return query
  select distinct on (brand.key) brand.key, r.id
    from (values ('groceries', 'grocery'), ('market', 'grocery'), ('pharmacy', 'pharmacy'))
      as brand(key, vertical_id)
    join public.zones z on z.is_active
    join public.restaurants r on r.zone = z.id and r.vertical_id = brand.vertical_id
      and r.merchant_type = 'own_brand'
      and r.slug = 'sharm-eats-' || brand.key || '-' || replace(z.id::text, '_', '-')
    left join private.restaurant_service_settings s on s.restaurant_id = r.id
    cross join lateral public.delivery_feasibility(r.id, dropoff) f
    where brand.vertical_id = p_vertical_id
      and r.is_active and r.onboarding_status = 'approved' and r.is_open and r.accepts_cash
      and r.geo is not null and public.is_within_service_area(
        public.st_y(r.geo::public.geometry), public.st_x(r.geo::public.geometry))
      and private.service_open_reason(r.is_open, s.weekly_hours, s.paused_until, statement_timestamp()) = 'open'
      and (r.vertical_id <> 'pharmacy' or private.pharmacy_signed_off(r.id))
      -- Checkout tolerates unknown distances for legacy venues. Routing needs
      -- both a verified distance and the server's configured radius decision.
      and f.in_range is true and f.distance_m >= 0 and f.distance_m < 'Infinity'::numeric
      and exists(select from public.menu_items m where m.restaurant_id = r.id and private.shop_product_sellable(m))
    order by brand.key, (r.zone = destination) desc, f.distance_m, r.id;
end $$;

revoke all on function public.resolve_owned_storefronts(text, uuid) from public, anon;
grant execute on function public.resolve_owned_storefronts(text, uuid) to authenticated;

notify pgrst, 'reload schema';
