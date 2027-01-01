-- Sharm Eats acts as the buyer. These are not partner approvals, brand
-- ownership, commission agreements, merchant accounts or restaurant payouts.
-- Registration is a separate, restricted data operation AFTER 342 is in place.
set local lock_timeout = '4s';

create table private.purchase_branches (
  restaurant_id uuid primary key references public.restaurants(id),
  slug text not null unique,
  name text not null, zone public.zone_type not null, address text not null,
  geo public.geography(Point,4326) not null,
  staffed_by uuid, staffed_until timestamptz,
  check ((staffed_by is null) = (staffed_until is null)),
  check ((restaurant_id,slug) in (
    ('74e068df-c8d1-5fb0-af29-f99a381a7e1f','mcdonalds-roza-mall'),
    ('8881c5bb-3e17-570f-8d4f-f96957e626d7','pizza-hut-naama-bay'),
    ('783ea071-1baa-511e-877b-0ab3f66b448b','kfc-naama-bay'),
    ('5e9092e7-0234-5e53-9e49-caeee7b711eb','kfc-nabq-bay')
  ))
);
-- Keep the exact unrounded reference amount separate from the whole-pound
-- customer price. Never multiply an already marked-up menu on a retry.
create table private.purchase_prices (
  item_id uuid primary key references public.menu_items(id) deferrable initially deferred,
  restaurant_id uuid not null references private.purchase_branches(restaurant_id),
  base_egp numeric(12,2) not null check (base_egp between 1 and 100000),
  sale_egp integer generated always as (round(base_egp * 1.10)::integer) stored
);
create index purchase_prices_branch_idx on private.purchase_prices(restaurant_id);
create table private.independent_purchases (
  order_id uuid primary key references public.orders(id),
  restaurant_id uuid not null references private.purchase_branches(restaurant_id),
  operator_id uuid, claimed_at timestamptz,
  purchased_at timestamptz, cost_egp numeric(12,2), receipt_ref text, ready_at timestamptz,
  check ((operator_id is null) = (claimed_at is null)),
  check ((purchased_at is null and cost_egp is null and receipt_ref is null and ready_at is null)
    or (operator_id is not null and purchased_at is not null and cost_egp is not null
      and cost_egp between 0.01 and 999999.99 and receipt_ref is not null
      and length(btrim(receipt_ref)) between 1 and 80 and receipt_ref !~ '[[:cntrl:]]'))
);
create unique index independent_purchases_receipt_idx on private.independent_purchases
  (restaurant_id, ((purchased_at at time zone 'Africa/Cairo')::date), lower(receipt_ref)) where purchased_at is not null;
create index independent_purchases_branch_idx on private.independent_purchases(restaurant_id);
alter table private.purchase_branches enable row level security;
alter table private.purchase_prices enable row level security;
alter table private.independent_purchases enable row level security;
revoke all on private.purchase_branches,private.purchase_prices,private.independent_purchases
  from public,anon,authenticated,service_role;

create function private.purchase_driver_available(pin public.geography,ticket uuid default null) returns boolean
language sql stable set search_path='' as $$
  select exists(select from public.nearest_drivers(pin,coalesce(
    (select (value #>> '{}')::integer from public.platform_settings where key='dispatch_radius_m'),5000),20) d
    where ticket is null or exists(select from public.driver_cod_capacity(d.driver_id,ticket) c where c.outcome<>'blocked'))
$$;
create function private.purchase_staffed(b private.purchase_branches) returns boolean
language sql stable set search_path='' as $$
  select coalesce(b.staffed_until > statement_timestamp()
    and private.partner_login(b.staffed_by,array['admin'])
    and public.has_verified_mfa_factor(b.staffed_by)
    and exists(select from public.zones z where z.id=b.zone and z.is_active)
    and not private.is_removed('restaurant',b.restaurant_id),false)
$$;

-- Independent listings may be visible while closed. They never acquire a
-- partner login, payee, terms or an approval via a different admin screen.
create function private.guard_purchase_branch() returns trigger
language plpgsql security definer set search_path='' as $$
declare b private.purchase_branches;
begin
  select * into b from private.purchase_branches where restaurant_id=old.id;
  if not found then return new; end if;
  if (new.id,new.slug,new.name,new.zone,new.address) is distinct from
     (b.restaurant_id,b.slug,b.name,b.zone,b.address)
    or new.geo is null or not public.st_equals(new.geo::public.geometry,b.geo::public.geometry)
    or new.vertical_id<>'food' or new.merchant_type<>'third_party' or new.fulfillment_type<>'platform'
    or new.onboarding_status<>'draft' or new.commission_pct<>0 or new.accepts_cash is not true
    or new.accepts_card is not false or new.featured or new.featured_manual or new.is_open_24h
    or new.terms_version is not null or new.terms_accepted_at is not null or new.founding_rate_until is not null
    or coalesce(new.payout_holder,new.payout_method,new.payout_bank_name,new.payout_iban,new.payout_wallet) is not null then
    raise exception 'Independent purchase listing is managed by Sharm Eats.' using errcode='23514';
  end if;
  if not new.is_active then new.is_open:=false; end if;
  if new.is_open and not old.is_open then
    perform private.require_admin_with_code();
    if b.staffed_by is distinct from auth.uid() or not private.purchase_staffed(b)
       or not private.purchase_driver_available(b.geo) then
      raise exception 'Use the purchase desk to start a staffed shift.' using errcode='23514';
    end if;
  end if;
  return new;
end $$;
create trigger zz_purchase_branch before update on public.restaurants
  for each row execute function private.guard_purchase_branch();

create function private.guard_purchase_link() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select from private.purchase_branches where restaurant_id=new.restaurant_id) then
    raise exception 'Independent pickup is managed by Sharm Eats.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger purchase_staff_guard before insert or update of restaurant_id on public.merchant_staff
  for each row execute function private.guard_purchase_link();
create trigger purchase_claim_guard before insert or update of restaurant_id on public.restaurant_claims
  for each row execute function private.guard_purchase_link();

-- Availability may change. A supplied price change must start with the
-- reference amount, never with an increment to the previous sale price.
create function private.guard_purchase_price() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (exists(select from private.purchase_branches where restaurant_id=new.restaurant_id)
      or exists(select from private.purchase_prices where item_id=new.id))
    and not exists(select from private.purchase_prices p where p.item_id=new.id
      and p.restaurant_id=new.restaurant_id and p.sale_egp=new.price_egp) then
    raise exception 'A priced purchase menu entry is required.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger zz_purchase_price before insert or update of restaurant_id,price_egp on public.menu_items
  for each row execute function private.guard_purchase_price();

-- Reversible, fail-closed edits at the existing decision points.
-- Leave every ordinary merchant on the existing approval and dispatch paths.
create function private.purchase_hooks(install boolean) returns void
language plpgsql set search_path='' as $$
declare h record; body text; needle text; replacement text;
begin
  for h in select * from (values
    ('private.guard_partner_publication()',
     'if new.vertical_id not in (''grocery'',''pharmacy'')',
     'if tg_op=''UPDATE'' and exists(select from private.purchase_branches where restaurant_id=old.id) then return new; end if; '),
    ('public.list_claimable_restaurants(text)',
     'not private.is_removed(''restaurant'', r.id)',
     'not exists(select from private.purchase_branches b where b.restaurant_id=r.id) and '),
    ('public.loyalty_tier_sweep()',
     'r.merchant_type <> ''own_brand''',
     'not exists(select from private.purchase_branches b where b.restaurant_id=r.id) and '),
    ('public.auto_accept_sweep()',
     'o.status = ''placed''',
     'not exists(select from private.independent_purchases p where p.order_id=o.id) and '),
    ('public.dispatch_sweep()',
     'o.item_recovery_id is null and o.status in (''accepted'',''preparing'',''ready'')',
     'not exists(select from private.independent_purchases p where p.order_id=o.id and p.purchased_at is null) and ')
  ) t(signature,anchor,addition)
  loop
    body:=pg_get_functiondef(h.signature::regprocedure);
    needle:=case when install then h.anchor else h.addition||h.anchor end;
    replacement:=case when install then h.addition||h.anchor else h.anchor end;
    if array_length(string_to_array(body,needle),1)<>2 or (install and position(h.addition in body)>0) then
      raise exception 'Check purchase hook against current %',h.signature;
    end if;
    execute replace(body,needle,replacement);
  end loop;
end $$;
select private.purchase_hooks(true);

-- Advertising inventory is reserved for actual restaurant partners.
create or replace view private.sponsorable_restaurants as
  select r.id from public.restaurants r
  where r.is_active and r.vertical_id='food' and r.merchant_type='third_party'
    and not exists(select from private.purchase_branches b where b.restaurant_id=r.id);
revoke all on private.sponsorable_restaurants from public,anon,authenticated;

-- Insertion uses the same locked public restaurant record and prices as the
-- ordinary checkout. Decline scheduled orders, cards and unstaffed requests
-- here as well, including on older clients or when the sweep is delayed.
create function private.guard_purchase_order() returns trigger
language plpgsql security definer set search_path='' as $$
declare b private.purchase_branches; p private.independent_purchases;
begin
  if tg_op='INSERT' then
    select * into b from private.purchase_branches where restaurant_id=new.restaurant_id;
    if not found then return new; end if;
    if new.payment_method is distinct from 'cash_on_delivery' then
      raise exception 'purchase_cash_only' using errcode='23514';
    end if;
    if new.status is distinct from 'placed' or new.assigned_driver_id is not null
      or new.fulfillment_type is distinct from 'platform' or new.scheduled_for is not null
      or new.dropoff_geo is null or not exists(select from public.zones z
        where z.id=public.resolve_zone_nearest(new.dropoff_geo) and z.is_active)
      or not exists(select from public.delivery_feasibility(new.restaurant_id,new.dropoff_geo) f
        where f.in_range and f.distance_m is not null)
      or not exists(select from public.restaurants r where r.id=b.restaurant_id and r.is_active and r.is_open)
      or not private.purchase_staffed(b) or not private.purchase_driver_available(b.geo) then
      raise exception 'purchase_service_unavailable' using errcode='23514';
    end if;
    new.commission_pct_snapshot:=0;
    return new;
  end if;

  select * into p from private.independent_purchases where order_id=old.id;
  if not found then
    if new.restaurant_id is distinct from old.restaurant_id
       and exists(select from private.purchase_branches where restaurant_id=new.restaurant_id) then
      raise exception 'Purchase origin cannot change.' using errcode='23514';
    end if;
    return new;
  end if;
  if new.restaurant_id is distinct from p.restaurant_id or new.payment_method is distinct from 'cash_on_delivery'
     or new.fulfillment_type is distinct from 'platform' or new.commission_pct_snapshot is distinct from 0
     or (new.assigned_driver_id is not null and p.purchased_at is null)
     or (new.status in ('accepted','preparing','ready','picked_up','out_for_delivery','delivered') and p.claimed_at is null)
     or (new.status in ('preparing','ready','picked_up','out_for_delivery','delivered') and p.purchased_at is null)
     or (new.status in ('ready','picked_up','out_for_delivery','delivered') and p.ready_at is null) then
    raise exception 'Use the Sharm Eats purchase desk.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger zz_purchase_order before insert or update of restaurant_id,payment_method,fulfillment_type,
  commission_pct_snapshot,assigned_driver_id,status on public.orders for each row execute function private.guard_purchase_order();

create function private.stamp_purchase() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.independent_purchases(order_id,restaurant_id)
    select new.id,b.restaurant_id from private.purchase_branches b where b.restaurant_id=new.restaurant_id;
  if found and not exists(select from private.purchase_branches b where b.restaurant_id=new.restaurant_id
    and private.purchase_driver_available(b.geo,new.id)) then
    raise exception 'purchase_service_unavailable' using errcode='23514';
  end if;
  return null;
end $$;
create trigger aa_stamp_purchase after insert on public.orders for each row execute function private.stamp_purchase();

create function private.guard_purchase_offer() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select from private.independent_purchases p join public.orders o on o.id=p.order_id
    where p.order_id=new.order_id and (p.purchased_at is null or o.status not in ('preparing','ready'))) then
    raise exception 'Confirm the purchase before offering pickup.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger purchase_offer_guard before insert or update of status,order_id on public.order_assignments
  for each row when (new.status in ('offered','accepted')) execute function private.guard_purchase_offer();

create function public.independent_purchase_desk() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_admin_with_code();
  return jsonb_build_object('branches',coalesce((
    select jsonb_agg(jsonb_build_object('id',b.restaurant_id,'name',b.name,'address',b.address,'zone',b.zone,
      'open',r.is_active and r.is_open and private.purchase_staffed(b) and private.purchase_driver_available(b.geo),
      'staffed_until',b.staffed_until,'driver_available',private.purchase_driver_available(b.geo),
      'items',(select count(*) from public.menu_items i where i.restaurant_id=b.restaurant_id and public.item_in_stock(i)))
      order by b.name)
    from private.purchase_branches b join public.restaurants r on r.id=b.restaurant_id
  ),'[]'::jsonb),'orders',coalesce((
    select jsonb_agg(jsonb_build_object('id',o.id,'short_code',o.short_code,'restaurant_id',o.restaurant_id,
      'restaurant_name',o.restaurant_name,'status',o.status,'placed_at',o.placed_at,'subtotal_egp',o.subtotal_egp,
      'total_egp',o.total_egp,'kitchen_notes',o.kitchen_notes,'items',o.items,'mine',coalesce(p.operator_id=auth.uid(),false),
      'claimed_at',p.claimed_at,'purchased_at',p.purchased_at,'cost_egp',p.cost_egp,'receipt_ref',p.receipt_ref,'ready_at',p.ready_at)
      order by o.placed_at)
    from private.independent_purchases p join public.orders o on o.id=p.order_id
    where o.status not in ('cancelled','rejected','delivered') or o.updated_at>now()-interval '24 hours'
  ),'[]'::jsonb));
end $$;

create function public.set_purchase_shift(p_restaurant_id uuid,p_open boolean) returns void
language plpgsql security definer set search_path='' as $$
declare venue public.restaurants; b private.purchase_branches;
begin
  perform private.require_admin_with_code();
  select * into venue from public.restaurants where id=p_restaurant_id for update;
  select * into b from private.purchase_branches where restaurant_id=p_restaurant_id for update;
  if not found or p_open is null then raise exception 'Unknown purchase branch.' using errcode='23514'; end if;
  if p_open then
    if not venue.is_active or not exists(
      select from public.menu_items i join private.purchase_prices pp on pp.item_id=i.id
      where i.restaurant_id=p_restaurant_id and i.price_egp=pp.sale_egp and public.item_in_stock(i)
    ) then raise exception 'Check listing visibility and menu first.' using errcode='23514'; end if;
    if not private.purchase_driver_available(b.geo) then
      raise exception 'A verified rider must be available near this branch.' using errcode='23514';
    end if;
  end if;
  update private.purchase_branches set staffed_by=case when p_open then auth.uid() end,
    staffed_until=case when p_open then clock_timestamp()+interval '2 hours' end where restaurant_id=p_restaurant_id;
  update public.restaurants set is_open=p_open where id=p_restaurant_id;
  perform private.log_admin_change('edited','restaurant',p_restaurant_id,
    array[case when p_open then 'purchase_shift_open' else 'purchase_shift_closed' end]);
end $$;

-- Serialize all desk actions with cancellations and the normal order FSM.
-- The reference belongs only on the private record, never on order events.
create function public.advance_purchase(p_order_id uuid,p_action text,p_cost_egp numeric default null,p_receipt_ref text default null)
returns void language plpgsql security definer set search_path='' as $$
declare o public.orders; p private.independent_purchases; ref text:=btrim(p_receipt_ref);
begin
  perform private.require_admin_with_code();
  select * into o from public.orders where id=p_order_id for update;
  select * into p from private.independent_purchases where order_id=p_order_id for update;
  if not found then raise exception 'Unknown purchase order.' using errcode='23514'; end if;
  if p.operator_id is not null and p.operator_id<>auth.uid() then
    raise exception 'Order was already claimed.' using errcode='23514';
  end if;
  if p_action='reconcile' and o.status not in ('cancelled','rejected') then
    raise exception 'Only cancelled orders can be reconciled.' using errcode='23514';
  end if;
  if o.status in ('cancelled','rejected') and p_action is distinct from 'reconcile' then
    raise exception 'Order is cancelled. Check with operations.' using errcode='23514';
  end if;
  if p_action='claim' then
    if p.claimed_at is not null then return; end if;
    if o.status<>'placed' then raise exception 'Order is no longer pending.' using errcode='23514'; end if;
    if not exists(select from private.purchase_branches b where b.restaurant_id=p.restaurant_id
       and private.purchase_driver_available(b.geo,p_order_id)) then
      raise exception 'A verified rider must be available near this branch.' using errcode='23514';
    end if;
    update private.independent_purchases set operator_id=auth.uid(),claimed_at=clock_timestamp() where order_id=p_order_id;
    perform public.advance_order_status(p_order_id,'accepted',null);
  elsif p.operator_id is null then
    raise exception 'Claim the order before purchasing.' using errcode='23514';
  elsif p_action in ('purchase','reconcile') then
    if p.purchased_at is not null then
      if p.cost_egp=p_cost_egp and p.receipt_ref=ref then return; end if;
      raise exception 'Receipt already recorded.' using errcode='23514';
    end if;
    if (p_action='purchase' and o.status<>'accepted') or p_cost_egp is null or p_cost_egp not between 0.01 and 999999.99
       or round(p_cost_egp,2)<>p_cost_egp or ref is null or length(ref) not between 1 and 80 or ref ~ '[[:cntrl:]]' then
      raise exception 'Check the receipt amount and reference.' using errcode='23514';
    end if;
    begin
      update private.independent_purchases set cost_egp=p_cost_egp,receipt_ref=ref,purchased_at=clock_timestamp()
        where order_id=p_order_id;
    exception when unique_violation then raise exception 'Receipt already recorded.' using errcode='23514';
    end;
    -- Record already spent company funds even when a cancellation raced
    -- checkout at the counter. No transition or rider offer on reconciliation.
    if p_action='purchase' then perform public.advance_order_status(p_order_id,'preparing',null); end if;
  elsif p_action='ready' then
    if p.ready_at is not null then return; end if;
    if p.purchased_at is null or o.status<>'preparing' then
      raise exception 'Record the receipt before pickup.' using errcode='23514';
    end if;
    update private.independent_purchases set ready_at=clock_timestamp() where order_id=p_order_id;
    perform public.advance_order_status(p_order_id,'ready',null);
  else
    raise exception 'Unknown purchase step.' using errcode='23514';
  end if;
end $$;

-- Checkout always checks current eligibility. Also refresh the public badge
-- if a shift expires or the last rider leaves. Never reopen automatically.
create function private.close_purchase_shifts() returns void
language sql security definer set search_path='' as $$
  update public.restaurants r set is_open=false
    from private.purchase_branches b where b.restaurant_id=r.id and r.is_open
    and (not private.purchase_staffed(b) or not private.purchase_driver_available(b.geo))
$$;
do $$ begin
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.schedule('sharmeats-close-purchase-shifts','* * * * *','select private.close_purchase_shifts()');
  end if;
end $$;
revoke all on function private.purchase_driver_available(public.geography,uuid),private.purchase_staffed(private.purchase_branches),
  private.guard_purchase_branch(),private.guard_purchase_link(),private.guard_purchase_price(),private.purchase_hooks(boolean),
  private.guard_purchase_order(),private.stamp_purchase(),private.guard_purchase_offer(),private.close_purchase_shifts()
  from public,anon,authenticated,service_role;
revoke all on function public.independent_purchase_desk(),public.set_purchase_shift(uuid,boolean),
  public.advance_purchase(uuid,text,numeric,text) from public,anon,authenticated;
grant execute on function public.independent_purchase_desk(),public.set_purchase_shift(uuid,boolean),
  public.advance_purchase(uuid,text,numeric,text) to authenticated;
notify pgrst,'reload schema';
