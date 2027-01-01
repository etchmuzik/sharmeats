-- Run atomically. Restore the previous resolver and approval eligibility.
-- Keep private evidence, existing staff links, applications and orders intact.
set local lock_timeout = '4s';

do $patch$
declare step record; src text;
begin
  for step in select * from (values
    ('public.approve_restaurant(uuid,text,text)',
      $a$and merchant_type='third_party' and vertical_id in ('food','grocery','pharmacy') for update;$a$,
      $b$and ((merchant_type='third_party' and vertical_id in ('food','grocery','pharmacy'))
      or (merchant_type='own_brand' and vertical_id in ('grocery','pharmacy'))) for update;
  if found and venue.merchant_type='own_brand' then
    perform private.require_admin_with_code();
    if private.store_pickup_current(venue) is not true then raise exception 'PICKUP_REVIEW_REQUIRED' using errcode='23514'; end if;
  end if;$b$),
    ('public.resolve_owned_storefronts(text,uuid)',
      $a$order by brand.key, (r.zone = destination) desc, f.distance_m, r.id;$a$,
      $b$and private.store_pickup_current(r)
    order by brand.key, public.st_distance(r.geo, dropoff), (r.zone = destination) desc, r.id;$b$)
  ) as changes(signature,becomes,was) loop
    src := pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.was,''))<>length(step.was) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $patch$;

drop trigger zz_check_store_pickup_order on public.orders;
drop function private.check_store_pickup_order();
drop trigger guard_store_pickup_open on public.restaurants;
drop function private.guard_store_pickup_open();
drop function public.admin_store_operator(text),public.admin_store_pickups(),
  public.admin_register_store_pickup(uuid,uuid,text,text,double precision,double precision,text,text);
drop function private.store_pickup_current(public.restaurants),private.pickup_operator_eligible(uuid),
  private.owned_store_pickup(public.restaurants);
notify pgrst,'reload schema';
