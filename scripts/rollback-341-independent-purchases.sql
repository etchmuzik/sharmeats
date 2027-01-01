-- Run in one transaction after rolling back 342. Never undo an order's
-- purchase identity. If sales exist, close shifts and roll forward instead.
do $$ begin
  if exists(select from private.independent_purchases) then raise exception 'Purchase history exists'; end if;
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.unschedule('sharmeats-close-purchase-shifts');
  end if;
end $$;
update public.restaurants r set is_open=false,is_active=false from private.purchase_branches b where r.id=b.restaurant_id;
select private.purchase_hooks(false);
create or replace view private.sponsorable_restaurants as
  select id from public.restaurants
  where is_active and vertical_id='food' and merchant_type='third_party';
drop trigger zz_purchase_order on public.orders;
drop trigger aa_stamp_purchase on public.orders;
drop trigger purchase_offer_guard on public.order_assignments;
drop trigger zz_purchase_price on public.menu_items;
drop trigger zz_purchase_branch on public.restaurants;
drop trigger purchase_staff_guard on public.merchant_staff;
drop trigger purchase_claim_guard on public.restaurant_claims;
update public.menu_items i set price_egp=round(p.base_egp)::integer,is_available=false,restock_at=null
  from private.purchase_prices p where i.id=p.item_id;
update public.restaurants r set commission_pct=15,description='' from private.purchase_branches b where r.id=b.restaurant_id;
drop function public.advance_purchase(uuid,text,numeric,text),public.set_purchase_shift(uuid,boolean),
  public.independent_purchase_desk(),private.guard_purchase_order(),private.stamp_purchase(),
  private.guard_purchase_offer(),private.guard_purchase_price(),private.guard_purchase_branch(),
  private.guard_purchase_link(),private.purchase_hooks(boolean),private.close_purchase_shifts(),
  private.purchase_staffed(private.purchase_branches),private.purchase_driver_available(public.geography,uuid);
drop table private.independent_purchases,private.purchase_prices,private.purchase_branches;
notify pgrst,'reload schema';
