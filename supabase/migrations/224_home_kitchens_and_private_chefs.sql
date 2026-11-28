-- Meal prices include the cook's delivery within their published area.
-- Chef quotes are fixed totals for the requested time, location, hours and party.
-- All storage is private. The RPCs below are the entire client-facing surface.
create table private.kitchen_providers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid unique references auth.users(id) on delete set null,
  name text not null check (length(btrim(name)) between 1 and 120),
  area text not null check (length(btrim(area)) between 1 and 180),
  bio text not null check (length(bio) <= 2000),
  offers_meals boolean not null,
  offers_chef boolean not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  check (offers_meals or offers_chef)
);

create table private.kitchen_batches (
  id uuid primary key,
  provider_id uuid not null references private.kitchen_providers(id),
  request_digest bytea not null,
  title text not null check (length(btrim(title)) between 1 and 160),
  description text not null check (length(description) <= 2000),
  allergens text not null check (length(btrim(allergens)) between 1 and 1000),
  price_egp numeric not null check (price_egp > 0 and price_egp <= 1000000 and price_egp = round(price_egp, 2)),
  portions integer not null check (portions between 1 and 500),
  cutoff_at timestamptz not null,
  ready_at timestamptz not null,
  closed boolean not null default false,
  check (isfinite(cutoff_at) and isfinite(ready_at) and cutoff_at < ready_at)
);
create index kitchen_batches_provider on private.kitchen_batches(provider_id, ready_at);
create index kitchen_batches_open on private.kitchen_batches(cutoff_at) where not closed;

create table private.kitchen_bookings (
  id uuid primary key,
  request_digest bytea not null,
  customer_id uuid not null references auth.users(id) on delete cascade,
  provider_id uuid not null references private.kitchen_providers(id),
  batch_id uuid references private.kitchen_batches(id),
  kind text not null check (kind in ('meal','chef')),
  title text not null,
  status text not null default 'requested' check (status in ('requested','quoted','confirmed','declined','cancelled','completed')),
  service_at timestamptz not null check (isfinite(service_at)),
  hours integer check (hours between 1 and 24),
  guests integer check (guests between 1 and 200),
  quantity integer check (quantity between 1 and 500),
  location text not null check (length(btrim(location)) between 1 and 500),
  details text not null check (length(details) <= 2000),
  total_egp numeric check (total_egp > 0 and total_egp <= 500000000 and total_egp = round(total_egp, 2)),
  quote_details text check (length(quote_details) <= 2000),
  check (case kind when 'meal' then batch_id is not null and quantity is not null
      and hours is null and guests is null and total_egp is not null and status <> 'quoted'
    else batch_id is null and quantity is null and hours is not null and guests is not null end)
);
create index kitchen_bookings_customer on private.kitchen_bookings(customer_id, service_at);
create index kitchen_bookings_provider on private.kitchen_bookings(provider_id, service_at);
create index kitchen_bookings_reserved on private.kitchen_bookings(batch_id)
  where kind = 'meal' and status in ('requested','confirmed','completed');

alter table private.kitchen_providers enable row level security;
alter table private.kitchen_batches enable row level security;
alter table private.kitchen_bookings enable row level security;

-- Explicit projection keeps identity, request digests and private booking fields off the catalog.
create view private.kitchen_provider_cards as
select id, name, area, bio, offers_meals, offers_chef, status from private.kitchen_providers;

-- A reservation is represented by the booking itself. Cancel, decline and account
-- deletion automatically return inventory, without a second counter to reconcile.
create view private.kitchen_batch_cards as
select b.id, b.provider_id, b.title, b.description, b.allergens, b.price_egp,
       (b.portions - coalesce((
          select sum(r.quantity) from private.kitchen_bookings r where r.batch_id = b.id
          and r.kind = 'meal' and r.status in ('requested','confirmed','completed')
          and (r.status <> 'requested' or r.service_at > statement_timestamp())
       ),0))::integer as portions_left,
       b.cutoff_at, b.ready_at, b.closed
from private.kitchen_batches b;

create view private.kitchen_booking_cards as
select r.id, provider_id, p.name as provider_name, kind, title,
       case when r.status in ('requested','quoted') and service_at <= statement_timestamp()
         then 'cancelled' else r.status end as status,
       service_at, hours, guests, quantity, location, details, total_egp, quote_details
from private.kitchen_bookings r join private.kitchen_providers p on p.id = r.provider_id;

-- A deleted cook cannot receive new business. Customers retain a record of
-- the cancellation, including their own booking details, after the cook leaves.
create function private.retire_deleted_kitchen_provider() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.name := 'Former kitchen';
  new.area := 'Unavailable';
  new.bio := '';
  new.status := 'rejected';
  update private.kitchen_bookings set
    status = case when status in ('requested','quoted','confirmed') then 'cancelled' else status end,
    title = case when kind = 'chef' then 'Private chef' else title end
  where provider_id = old.id;
  return new;
end;
$$;
create trigger kitchen_owner_deleted before update of owner_id on private.kitchen_providers
for each row when (old.owner_id is not null and new.owner_id is null)
execute function private.retire_deleted_kitchen_provider();

create function private.kitchen_account_enabled(p_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.users u where u.id = p_id and not u.is_blocked)
$$;

create function private.kitchen_chef_available(p_provider uuid, p_start timestamptz, p_hours integer)
returns boolean language sql stable set search_path = '' as $$
  select not exists (
    select 1 from private.kitchen_bookings b where b.provider_id = p_provider
      and b.kind = 'chef' and b.status = 'confirmed'
      and b.service_at < p_start + make_interval(hours => p_hours)
      and p_start < b.service_at + make_interval(hours => b.hours)
  )
$$;

create function public.kitchen_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'providers', coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p.id)
      from private.kitchen_provider_cards p join private.kitchen_providers profile using(id) where p.status = 'approved'
        and private.kitchen_account_enabled(profile.owner_id)), '[]'::jsonb),
    'batches', coalesce((select jsonb_agg(to_jsonb(b) order by b.ready_at, b.id)
      from private.kitchen_batch_cards b join private.kitchen_providers p on p.id = b.provider_id
      where p.status = 'approved' and p.offers_meals and private.kitchen_account_enabled(p.owner_id) and not b.closed
        and b.cutoff_at > statement_timestamp() and b.portions_left > 0), '[]'::jsonb))
$$;

create function public.kitchen_workspace() returns jsonb
language sql stable security definer set search_path = '' as $$
  with mine as (select id from private.kitchen_providers where owner_id = auth.uid())
  select jsonb_build_object(
    'provider', (select to_jsonb(p) from private.kitchen_provider_cards p join mine using(id)),
    'batches', coalesce((select jsonb_agg(to_jsonb(b) order by b.ready_at desc, b.id)
      from private.kitchen_batch_cards b where b.provider_id in (select id from mine)), '[]'::jsonb),
    'bookings', coalesce((select jsonb_agg(to_jsonb(r) order by r.service_at desc, r.id)
      from private.kitchen_booking_cards r where r.provider_id in (select id from mine)), '[]'::jsonb))
$$;

create function public.kitchen_my_bookings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(c) order by c.service_at desc, c.id), '[]'::jsonb)
  from private.kitchen_booking_cards c join private.kitchen_bookings r using(id)
  where r.customer_id = auth.uid()
$$;

create function public.kitchen_apply(p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_provider private.kitchen_providers;
  v_name text := btrim(p_data->>'name');
  v_area text := btrim(p_data->>'area');
  v_bio text := btrim(p_data->>'bio');
  v_meals boolean := (p_data->>'offers_meals')::boolean;
  v_chef boolean := (p_data->>'offers_chef')::boolean;
begin
  if not exists (select 1 from auth.users where id = v_owner and is_anonymous is false) then
    raise exception 'DURABLE_ACCOUNT_REQUIRED' using errcode = '42501';
  end if;
  if not private.kitchen_account_enabled(v_owner) then raise exception 'USER_BLOCKED'; end if;
  insert into private.kitchen_providers(owner_id,name,area,bio,offers_meals,offers_chef)
  values(v_owner,v_name,v_area,v_bio,v_meals,v_chef)
  on conflict (owner_id) do nothing;
  select * into strict v_provider from private.kitchen_providers where owner_id = v_owner for update;
  if v_provider.status = 'rejected' then
    update private.kitchen_providers set name = v_name, area = v_area, bio = v_bio,
      offers_meals = v_meals, offers_chef = v_chef, status = 'pending' where id = v_provider.id;
  elsif (v_provider.name,v_provider.area,v_provider.bio,v_provider.offers_meals,v_provider.offers_chef)
       is distinct from (v_name,v_area,v_bio,v_meals,v_chef) then
    raise exception 'APPLICATION_ALREADY_EXISTS';
  end if;
  return v_provider.id;
end;
$$;

-- Serialize concurrent retries before checking time, capacity or cutoff. A retry
-- after confirmation, cancellation, or expiration still returns the original ID.
create function private.kitchen_request_digest(p_data jsonb, p_scope text) returns bytea
language plpgsql volatile set search_path = '' as $$
declare v_key uuid := (p_data->>'request_id')::uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode = '42501'; end if;
  if v_key is null then raise exception 'REQUEST_ID_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_scope || v_key::text, 0));
  return sha256(convert_to(p_data::text, 'UTF8'));
end;
$$;

create function public.kitchen_publish_batch(p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_digest bytea := private.kitchen_request_digest(p_data, 'batch');
  v_id uuid := (p_data->>'request_id')::uuid;
  v_cutoff timestamptz := (p_data->>'cutoff_at')::timestamptz;
  v_provider private.kitchen_providers;
  v_existing private.kitchen_batches;
begin
  select * into v_provider from private.kitchen_providers where owner_id = auth.uid() for share;
  select * into v_existing from private.kitchen_batches where id = v_id;
  if found then
    if v_existing.provider_id is distinct from v_provider.id or v_existing.request_digest <> v_digest then
      raise exception 'REQUEST_ID_CONFLICT';
    end if;
    return v_id;
  end if;
  if not private.kitchen_account_enabled(auth.uid()) then raise exception 'USER_BLOCKED'; end if;
  if v_provider.status is distinct from 'approved' or not v_provider.offers_meals then
    raise exception 'APPROVED_MEAL_PROVIDER_REQUIRED' using errcode = '42501';
  end if;
  if v_cutoff <= clock_timestamp() then raise exception 'CUTOFF_IN_PAST'; end if;
  insert into private.kitchen_batches(id,provider_id,request_digest,title,description,allergens,price_egp,
                                       portions,cutoff_at,ready_at)
  values(v_id,v_provider.id,v_digest,btrim(p_data->>'title'),btrim(p_data->>'description'),
         btrim(p_data->>'allergens'),(p_data->>'price_egp')::numeric,(p_data->>'portions')::integer,
         v_cutoff,(p_data->>'ready_at')::timestamptz);
  return v_id;
end;
$$;

create function public.kitchen_close_batch(p_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  update private.kitchen_batches b set closed = true from private.kitchen_providers p
    where b.id = p_id and p.id = b.provider_id and p.owner_id = auth.uid();
  if not found then raise exception 'BATCH_NOT_FOUND'; end if;
  return p_id;
end;
$$;

create function private.kitchen_existing_booking(p_id uuid, p_kind text, p_digest bytea) returns boolean
language plpgsql set search_path = '' as $$
declare r private.kitchen_bookings;
begin
  select * into r from private.kitchen_bookings where id = p_id;
  if not found then return false; end if;
  if r.customer_id is distinct from auth.uid() or r.kind <> p_kind or r.request_digest <> p_digest then
    raise exception 'REQUEST_ID_CONFLICT';
  end if;
  return true;
end;
$$;

create function public.kitchen_request_meal(p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_digest bytea := private.kitchen_request_digest(p_data, 'booking');
  v_id uuid := (p_data->>'request_id')::uuid;
  v_batch private.kitchen_batches;
  v_quantity integer := (p_data->>'quantity')::integer;
  v_remaining integer;
begin
  if private.kitchen_existing_booking(v_id, 'meal', v_digest) then return v_id; end if;
  if not private.kitchen_account_enabled(auth.uid()) then raise exception 'USER_BLOCKED'; end if;
  select b.* into v_batch from private.kitchen_batches b join private.kitchen_providers p on p.id = b.provider_id
    where b.id = (p_data->>'batch_id')::uuid and p.status = 'approved' and p.offers_meals
      and private.kitchen_account_enabled(p.owner_id) and p.owner_id <> auth.uid() for share of p for update of b;
  if not found or v_batch.closed or v_batch.cutoff_at <= clock_timestamp() then raise exception 'BATCH_UNAVAILABLE'; end if;
  select c.portions_left into v_remaining from private.kitchen_batch_cards c where c.id = v_batch.id;
  if v_quantity is null or v_quantity not between 1 and 500 then raise exception 'INVALID_QUANTITY'; end if;
  if v_remaining < v_quantity then raise exception 'INSUFFICIENT_PORTIONS'; end if;
  insert into private.kitchen_bookings(id,request_digest,customer_id,provider_id,batch_id,kind,title,service_at,
                                      quantity,location,details,total_egp)
  values(v_id,v_digest,auth.uid(),v_batch.provider_id,v_batch.id,'meal',v_batch.title,v_batch.ready_at,
         v_quantity,btrim(p_data->>'location'),btrim(p_data->>'details'),v_quantity * v_batch.price_egp);
  return v_id;
end;
$$;

create function public.kitchen_request_chef(p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_digest bytea := private.kitchen_request_digest(p_data, 'booking');
  v_id uuid := (p_data->>'request_id')::uuid;
  v_provider private.kitchen_providers;
  v_start timestamptz := (p_data->>'service_at')::timestamptz;
begin
  if private.kitchen_existing_booking(v_id, 'chef', v_digest) then return v_id; end if;
  if not private.kitchen_account_enabled(auth.uid()) then raise exception 'USER_BLOCKED'; end if;
  select * into v_provider from private.kitchen_providers p where p.id = (p_data->>'provider_id')::uuid
    and p.status = 'approved' and p.offers_chef and private.kitchen_account_enabled(p.owner_id) and p.owner_id <> auth.uid() for share;
  if not found then raise exception 'CHEF_UNAVAILABLE'; end if;
  if v_start <= clock_timestamp() then raise exception 'SERVICE_IN_PAST'; end if;
  if not private.kitchen_chef_available(v_provider.id, v_start, (p_data->>'hours')::integer) then
    raise exception 'CHEF_TIME_UNAVAILABLE';
  end if;
  insert into private.kitchen_bookings(id,request_digest,customer_id,provider_id,kind,title,service_at,
                                       hours,guests,location,details)
  values(v_id,v_digest,auth.uid(),v_provider.id,'chef',v_provider.name,v_start,
         (p_data->>'hours')::integer,(p_data->>'guests')::integer,btrim(p_data->>'location'),btrim(p_data->>'details'));
  return v_id;
end;
$$;

create function public.kitchen_booking_action(
  p_id uuid, p_action text, p_total_egp numeric default null, p_quote_details text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_cook uuid;
  r private.kitchen_bookings;
  v_now timestamptz;
  v_new_status text;
begin
  -- Keep a consistent provider -> booking lock order. In particular, acceptances
  -- of two overlapping quotes for the same cook must see each other's commits.
  select p.owner_id into v_cook from private.kitchen_providers p
    join private.kitchen_bookings b on b.provider_id = p.id
    where b.id = p_id and v_user in (p.owner_id, b.customer_id) for update of p;
  if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
  select * into strict r from private.kitchen_bookings where id = p_id for update;
  v_now := clock_timestamp();

  if p_action in ('confirm_meal','decline','quote','complete') and v_user is distinct from v_cook
     or p_action = 'accept_quote' and v_user <> r.customer_id then
    raise exception 'BOOKING_ACTION_FORBIDDEN' using errcode = '42501';
  end if;
  if p_action in ('confirm_meal','quote','accept_quote') and
     (not private.kitchen_account_enabled(r.customer_id) or not private.kitchen_account_enabled(v_cook)) then
    raise exception 'USER_BLOCKED';
  end if;
  case p_action
  when 'confirm_meal' then
    if r.kind = 'meal' and r.status = 'confirmed' then return p_id; end if;
    if r.kind = 'meal' and r.status = 'requested' and v_now < r.service_at then v_new_status := 'confirmed'; end if;
  when 'decline' then
    if r.status = 'declined' then return p_id; end if;
    if r.status in ('requested','quoted') and v_now < r.service_at then v_new_status := 'declined'; end if;
  when 'quote' then
    if r.kind = 'chef' and r.status = 'quoted' and r.total_egp = p_total_egp
       and r.quote_details = btrim(p_quote_details) and v_now < r.service_at then return p_id; end if;
    if r.kind = 'chef' and r.status = 'requested' and v_now < r.service_at then
      if p_total_egp is null or p_total_egp <= 0 or p_total_egp > 1000000 or p_total_egp <> round(p_total_egp, 2)
         or coalesce(length(btrim(p_quote_details)),0) not between 1 and 2000 then raise exception 'INVALID_QUOTE'; end if;
      if not private.kitchen_chef_available(r.provider_id, r.service_at, r.hours) then raise exception 'CHEF_TIME_UNAVAILABLE'; end if;
      update private.kitchen_bookings set status = 'quoted', total_egp = p_total_egp, quote_details = btrim(p_quote_details)
       where id = p_id;
      return p_id;
    end if;
  when 'accept_quote' then
    if r.kind = 'chef' and r.status = 'confirmed' then return p_id; end if;
    if r.kind = 'chef' and r.status = 'quoted' and v_now < r.service_at then
      if not private.kitchen_chef_available(r.provider_id, r.service_at, r.hours) then raise exception 'CHEF_TIME_UNAVAILABLE'; end if;
      v_new_status := 'confirmed';
    end if;
  when 'cancel' then
    if r.status = 'cancelled' then return p_id; end if;
    if (v_user = r.customer_id or r.status = 'confirmed')
       and (r.status in ('requested','quoted') or r.status = 'confirmed' and v_now < r.service_at) then
      v_new_status := 'cancelled';
    end if;
  when 'complete' then
    if r.status = 'completed' then return p_id; end if;
    if r.status = 'confirmed' and v_now >= r.service_at + make_interval(hours => coalesce(r.hours, 0)) then
      v_new_status := 'completed';
    end if;
  else raise exception 'UNKNOWN_BOOKING_ACTION';
  end case;
  if v_new_status is null then raise exception 'INVALID_BOOKING_TRANSITION'; end if;
  update private.kitchen_bookings set status = v_new_status where id = p_id;
  return p_id;
end;
$$;

create function public.kitchen_admin_applications() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  if not public.has_verified_mfa_factor(auth.uid()) then
    raise exception 'MFA_ENROLLMENT_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  if coalesce(public.auth_aal(), '') <> 'aal2' then
    raise exception 'MFA_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(p) order by p.name, p.id), '[]'::jsonb)
    from private.kitchen_provider_cards p where p.status = 'pending');
end;
$$;

create function public.kitchen_admin_review(p_id uuid, p_approve boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_status text := case when p_approve then 'approved' else 'rejected' end;
begin
  perform public.require_admin();
  if not public.has_verified_mfa_factor(auth.uid()) then
    raise exception 'MFA_ENROLLMENT_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  if coalesce(public.auth_aal(), '') <> 'aal2' then
    raise exception 'MFA_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  if p_approve is null then raise exception 'DECISION_REQUIRED'; end if;
  update private.kitchen_providers set status = v_status
    where id = p_id and owner_id is not null and status in ('pending',v_status);
  if not found then raise exception 'NO_PENDING_APPLICATION'; end if;
  return p_id;
end;
$$;

-- Supabase has historically granted broad default privileges in API schemas.
-- Revoke explicitly so roles cannot enumerate private rows or call helpers.
revoke all on private.kitchen_providers, private.kitchen_batches, private.kitchen_bookings,
  private.kitchen_provider_cards, private.kitchen_batch_cards, private.kitchen_booking_cards
  from public, anon, authenticated, service_role;
revoke all on function private.kitchen_request_digest(jsonb,text), private.kitchen_existing_booking(uuid,text,bytea),
  private.kitchen_account_enabled(uuid), private.kitchen_chef_available(uuid,timestamptz,integer),
  private.retire_deleted_kitchen_provider() from public, anon, authenticated, service_role;
revoke all on function public.kitchen_catalog(), public.kitchen_workspace(), public.kitchen_my_bookings(),
  public.kitchen_apply(jsonb), public.kitchen_publish_batch(jsonb), public.kitchen_close_batch(uuid),
  public.kitchen_request_meal(jsonb), public.kitchen_request_chef(jsonb),
  public.kitchen_booking_action(uuid,text,numeric,text), public.kitchen_admin_applications(),
  public.kitchen_admin_review(uuid,boolean) from public, anon, authenticated, service_role;
grant execute on function public.kitchen_catalog() to anon, authenticated;
grant execute on function public.kitchen_workspace(), public.kitchen_my_bookings(), public.kitchen_apply(jsonb),
  public.kitchen_publish_batch(jsonb), public.kitchen_close_batch(uuid), public.kitchen_request_meal(jsonb),
  public.kitchen_request_chef(jsonb), public.kitchen_booking_action(uuid,text,numeric,text),
  public.kitchen_admin_applications(), public.kitchen_admin_review(uuid,boolean) to authenticated;
