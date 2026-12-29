-- Existing reservations stand. Older batches allow up to four portions per
-- customer (or the whole batch if smaller). New batches require a cook's choice.
alter table private.kitchen_batches add column max_per_customer integer;
update private.kitchen_batches set max_per_customer = least(4, portions);
alter table private.kitchen_batches
  alter column max_per_customer set not null,
  add constraint kitchen_batch_customer_limit check (max_per_customer between 1 and portions);

-- Old bookings have no dedicated phone. Never infer it from free text.
alter table private.kitchen_bookings add column contact_phone text
  check (contact_phone ~ '^[+][1-9][0-9]{7,14}$');

-- Share one reservation predicate between stock, the caller's allowance and
-- the locked write below. No other customer's identity or allowance is exposed.
create or replace view private.kitchen_batch_cards as
select b.id, b.provider_id, b.title, b.description, b.allergens, b.price_egp,
       b.portions - reserved.total as portions_left,
       b.cutoff_at, b.ready_at, b.closed, b.max_per_customer,
       greatest(0, b.max_per_customer - reserved.mine) as customer_remaining
from private.kitchen_batches b
cross join lateral (
  select coalesce(sum(r.quantity), 0)::integer as total,
         coalesce(sum(r.quantity) filter (where r.customer_id = (select auth.uid())), 0)::integer as mine
  from private.kitchen_bookings r
  where r.batch_id = b.id and r.kind = 'meal'
    and r.status in ('requested','confirmed','completed')
    and (r.status <> 'requested' or r.service_at > statement_timestamp())
) reserved;

-- Keep the contact off the shared booking projection, including My requests.
-- Use the effective status so an expired request no longer exposes its phone.
create view private.kitchen_provider_booking_cards as
select c.*, case when c.status in ('requested','quoted','confirmed') then r.contact_phone end as contact_phone
from private.kitchen_booking_cards c
join private.kitchen_bookings r on r.id = c.id
join private.kitchen_providers p on p.id = c.provider_id
where p.owner_id = auth.uid() and p.status = 'approved' and private.kitchen_account_enabled(p.owner_id);
revoke all on private.kitchen_provider_booking_cards from public, anon, authenticated, service_role;

-- Preserve the installed workspace's account and provider checks.
do $migration$
declare
  source text := pg_get_functiondef('public.kitchen_workspace()'::regprocedure);
  target text := 'from private.kitchen_booking_cards r';
begin
  if (length(source) - length(replace(source, target, ''))) <> length(target) then
    raise exception 'Unexpected kitchen workspace booking projection';
  end if;
  execute replace(source, target, 'from private.kitchen_provider_booking_cards r');
end;
$migration$;

-- Both request RPCs call this after recovering any successful retry, so a
-- pre-migration request can still recover its receipt without a new phone.
create function private.kitchen_contact_phone(p_data jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare v_phone text := p_data->>'contact_phone';
begin
  if v_phone is null or v_phone !~ '^[+][1-9][0-9]{7,14}$' then
    raise exception 'INVALID_CONTACT_PHONE' using errcode = '23514';
  end if;
  return v_phone;
end;
$$;
revoke all on function private.kitchen_contact_phone(jsonb) from public, anon, authenticated, service_role;

create or replace function public.kitchen_publish_batch(p_data jsonb) returns uuid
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
  if jsonb_typeof(p_data->'max_per_customer') is distinct from 'number'
     or (p_data->>'max_per_customer') !~ '^[1-9][0-9]{0,2}$'
     or (p_data->>'max_per_customer')::integer > (p_data->>'portions')::integer then
    raise exception 'INVALID_CUSTOMER_LIMIT' using errcode = '23514';
  end if;
  insert into private.kitchen_batches(id,provider_id,request_digest,title,description,allergens,price_egp,
                                       portions,cutoff_at,ready_at,max_per_customer)
  values(v_id,v_provider.id,v_digest,btrim(p_data->>'title'),btrim(p_data->>'description'),
         btrim(p_data->>'allergens'),(p_data->>'price_egp')::numeric,(p_data->>'portions')::integer,
         v_cutoff,(p_data->>'ready_at')::timestamptz,(p_data->>'max_per_customer')::integer);
  return v_id;
end;
$$;

create or replace function public.kitchen_request_meal(p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_digest bytea := private.kitchen_request_digest(p_data, 'booking');
  v_id uuid := (p_data->>'request_id')::uuid;
  v_batch private.kitchen_batches;
  v_quantity integer := (p_data->>'quantity')::integer;
  v_remaining integer;
  v_customer_remaining integer;
begin
  if private.kitchen_existing_booking(v_id, 'meal', v_digest) then return v_id; end if;
  if not private.kitchen_account_enabled(auth.uid()) then raise exception 'USER_BLOCKED'; end if;
  select b.* into v_batch from private.kitchen_batches b join private.kitchen_providers p on p.id = b.provider_id
    where b.id = (p_data->>'batch_id')::uuid and p.status = 'approved' and p.offers_meals
      and private.kitchen_account_enabled(p.owner_id) and p.owner_id <> auth.uid() for share of p for update of b;
  if not found or v_batch.closed or v_batch.cutoff_at <= clock_timestamp() then raise exception 'BATCH_UNAVAILABLE'; end if;
  -- A separate read after acquiring the batch row lock sees all earlier
  -- reservations, even when parallel requests use different request IDs.
  select c.portions_left, c.customer_remaining into v_remaining, v_customer_remaining
    from private.kitchen_batch_cards c where c.id = v_batch.id;
  if v_quantity is null or v_quantity not between 1 and 500 then raise exception 'INVALID_QUANTITY'; end if;
  if v_remaining < v_quantity then raise exception 'INSUFFICIENT_PORTIONS'; end if;
  if v_customer_remaining < v_quantity then raise exception 'CUSTOMER_LIMIT_EXCEEDED'; end if;
  insert into private.kitchen_bookings(id,request_digest,customer_id,provider_id,batch_id,kind,title,service_at,
                                      quantity,location,details,total_egp,contact_phone)
  values(v_id,v_digest,auth.uid(),v_batch.provider_id,v_batch.id,'meal',v_batch.title,v_batch.ready_at,
         v_quantity,btrim(p_data->>'location'),btrim(p_data->>'details'),v_quantity * v_batch.price_egp,
         private.kitchen_contact_phone(p_data));
  return v_id;
end;
$$;

create or replace function public.kitchen_request_chef(p_data jsonb) returns uuid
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
                                       hours,guests,location,details,contact_phone)
  values(v_id,v_digest,auth.uid(),v_provider.id,'chef',v_provider.name,v_start,
         (p_data->>'hours')::integer,(p_data->>'guests')::integer,btrim(p_data->>'location'),btrim(p_data->>'details'),
         private.kitchen_contact_phone(p_data));
  return v_id;
end;
$$;
