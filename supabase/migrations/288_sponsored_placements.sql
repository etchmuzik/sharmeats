-- Each sale reserves one position for whole Cairo calendar days. Its agreed
-- flat fee and off-platform payment records never affect a customer order,
-- a restaurant settlement, the editorial carousel or Gold qualification.
create extension if not exists btree_gist with schema extensions;

create table public.sponsored_placements (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  slot text not null check (slot in ('home', 'browse')),
  starts_on date not null,
  ends_on date not null,
  fee_egp integer not null check (fee_egp > 0),
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid references public.users(id) on delete set null,
  paid_at timestamptz,
  paid_by uuid references public.users(id) on delete set null,
  cancelled_at timestamptz,
  cancelled_by uuid references public.users(id) on delete set null,
  refunded_at timestamptz,
  refunded_by uuid references public.users(id) on delete set null,
  views bigint not null default 0 check (views >= 0),
  taps bigint not null default 0 check (taps >= 0),
  check (isfinite(starts_on) and ends_on between starts_on and date '9999-12-31'),
  check (refunded_at is null or (paid_at is not null and cancelled_at is not null)),
  -- The constraint arbitrates simultaneous reservations, including retries
  -- after a lost response. A cancelled sale releases its days immediately.
  constraint sponsored_no_double_booking exclude using gist
    (slot with =, daterange(starts_on, ends_on, '[]') with &&)
    where (cancelled_at is null)
);
revoke all on public.sponsored_placements from public, anon, authenticated;
alter table public.sponsored_placements enable row level security;

-- Only ordinary food partners can buy a spot. Recheck eligibility at
-- publication even if the restaurant has changed since the booking.
create view private.sponsorable_restaurants as
  select id from public.restaurants
  where is_active and vertical_id = 'food' and merchant_type = 'third_party';
revoke all on private.sponsorable_restaurants from public, anon, authenticated;

create function private.require_sponsorship_admin(p_write boolean) returns void
language plpgsql set search_path = '' as $$
begin
  if public.auth_role()::text is distinct from 'admin' or not exists (
    select from public.users where id = auth.uid() and not is_blocked
  ) then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;
  perform public.require_admin();
  -- Older require_admin versions allow accounts with no enrolled factor.
  if public.ops_can('manage_finance') is not true then
    raise exception 'MFA_REQUIRED' using errcode = '23514';
  end if;
  if p_write then
    perform private.require_ops_capability('manage_finance');
    -- The capability can also be delegated to staff. Recheck the admin
    -- role after acquiring the operator lock in case of a concurrent demotion.
    if public.auth_role()::text is distinct from 'admin' then
      raise exception 'NOT_AUTHORIZED' using errcode = '42501';
    end if;
  end if;
end $$;
revoke all on function private.require_sponsorship_admin(boolean) from public, anon, authenticated;

create function public.admin_book_sponsored_placement(
  p_restaurant_id uuid, p_slot text, p_starts_on date, p_ends_on date, p_fee_egp integer
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  booking_id uuid;
begin
  perform private.require_sponsorship_admin(true);
  if p_slot is null or p_slot not in ('home', 'browse')
    or p_starts_on is null or p_starts_on < (statement_timestamp() at time zone 'Africa/Cairo')::date
    or p_ends_on is null or p_ends_on not between p_starts_on and date '9999-12-31'
    or p_fee_egp is null or p_fee_egp < 1 then
    raise exception 'INVALID_BOOKING' using errcode = '23514';
  end if;
  perform 1 from private.sponsorable_restaurants where id = p_restaurant_id for share;
  if not found then
    raise exception 'INELIGIBLE_RESTAURANT' using errcode = '23514';
  end if;
  insert into public.sponsored_placements(restaurant_id, slot, starts_on, ends_on, fee_egp, created_by)
  values (p_restaurant_id, p_slot, p_starts_on, p_ends_on, p_fee_egp, auth.uid())
  returning id into booking_id;
  return booking_id;
exception when exclusion_violation then
  raise exception 'SLOT_TAKEN' using errcode = '23514';
end $$;

create function public.admin_update_sponsored_placement(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  booking public.sponsored_placements;
  today date := (statement_timestamp() at time zone 'Africa/Cairo')::date;
begin
  perform private.require_sponsorship_admin(true);
  select * into booking from public.sponsored_placements where id = p_id for update;
  if p_action = 'pay' and booking.cancelled_at is null and booking.paid_at is null and booking.ends_on >= today then
    perform 1 from private.sponsorable_restaurants where id = booking.restaurant_id for share;
    if not found then
      raise exception 'INELIGIBLE_RESTAURANT' using errcode = '23514';
    end if;
    update public.sponsored_placements set paid_at = clock_timestamp(), paid_by = auth.uid() where id = p_id;
  -- An operator who confirmed release of an unpaid hold must see the
  -- refund warning if someone else has since recorded a payment.
  elsif p_action = (case when booking.paid_at is null then 'cancel' else 'cancel_paid' end)
    and booking.cancelled_at is null and booking.ends_on >= today then
    update public.sponsored_placements set cancelled_at = clock_timestamp(), cancelled_by = auth.uid() where id = p_id;
  elsif p_action = 'refund' and booking.cancelled_at is not null and booking.paid_at is not null
    and booking.refunded_at is null then
    update public.sponsored_placements set refunded_at = clock_timestamp(), refunded_by = auth.uid() where id = p_id;
  else
    raise exception 'INVALID_ACTION' using errcode = '23514';
  end if;
end $$;

create function public.admin_sponsored_placements()
returns table (
  id uuid, restaurant_id uuid, restaurant_name text, slot text, starts_on date, ends_on date,
  fee_egp integer, status text, paid_at timestamptz, cancelled_at timestamptz, refunded_at timestamptz,
  views bigint, taps bigint, eligible boolean
) language plpgsql stable security definer set search_path = '' as $$
declare today date := (statement_timestamp() at time zone 'Africa/Cairo')::date;
begin
  perform private.require_sponsorship_admin(false);
  return query
    select p.id, p.restaurant_id, r.name, p.slot, p.starts_on, p.ends_on, p.fee_egp,
      case when p.cancelled_at is not null then 'cancelled'
           when p.ends_on < today then 'ended'
           when p.paid_at is null then 'reserved'
           when p.starts_on > today then 'scheduled'
           else 'active' end,
      p.paid_at, p.cancelled_at, p.refunded_at, p.views, p.taps, s.id is not null
    from public.sponsored_placements p join public.restaurants r on r.id = p.restaurant_id
    left join private.sponsorable_restaurants s on s.id = p.restaurant_id
    order by p.created_at desc, p.id;
end $$;

-- Minimal guest projection. The existing availability RPC checks vertical
-- access, opening hours, manual closures and kitchen pauses for this caller.
create function public.active_sponsored_placement(p_slot text)
returns table (placement_id uuid, restaurant_id uuid, remaining_seconds integer)
language sql stable security definer set search_path = '' as $$
  select p.id, p.restaurant_id,
    least(2147483647, ceil(extract(epoch from (
      ((p.ends_on + 1)::timestamp at time zone 'Africa/Cairo') - statement_timestamp()
    ))))::integer
  from public.sponsored_placements p join private.sponsorable_restaurants r on r.id = p.restaurant_id
  where p.slot = p_slot and p.cancelled_at is null and p.paid_at is not null
    and daterange(p.starts_on, p.ends_on, '[]') @> (statement_timestamp() at time zone 'Africa/Cairo')::date
    and exists (select from public.get_restaurant_availability(array[p.restaurant_id]) a where a.is_open);
$$;

-- Aggregate client reports only. No audience identifiers, search text,
-- order history or location are stored. These counters have no billing role.
create function public.record_sponsored_event(p_placement_id uuid, p_event text)
returns void language sql security definer set search_path = '' as $$
  update public.sponsored_placements p
  set views = p.views + (p_event = 'view')::int,
      taps = p.taps + (p_event = 'tap')::int
  where p.id = p_placement_id and p_event in ('view', 'tap')
    and p.cancelled_at is null
    and exists (select from public.active_sponsored_placement(p.slot) a where a.placement_id = p.id);
$$;

revoke all on function public.admin_book_sponsored_placement(uuid,text,date,date,integer),
  public.admin_update_sponsored_placement(uuid,text), public.admin_sponsored_placements(),
  public.active_sponsored_placement(text), public.record_sponsored_event(uuid,text)
  from public, anon, authenticated;
grant execute on function public.admin_book_sponsored_placement(uuid,text,date,date,integer),
  public.admin_update_sponsored_placement(uuid,text), public.admin_sponsored_placements()
  to authenticated;
grant execute on function public.active_sponsored_placement(text), public.record_sponsored_event(uuid,text)
  to anon, authenticated;
notify pgrst, 'reload schema';
