-- 273_restaurant_claims.sql
--
-- Let a restaurant owner claim a listing that already exists.
--
-- THE GAP. Most restaurants in the app were added by the team (the June import
-- and the 13 Dec 2026 batch of 28 hidden Google listings). None of them has an
-- owner account, and the only way to give one is an admin typing the owner's
-- email into Riders & logins (admin_link_merchant_staff, mig 223). The merchant
-- sign-up only offers apply_as_restaurant, which always creates a NEW
-- restaurant, so an owner who signs up today makes a duplicate of their own
-- listing.
--
-- WHAT THIS DOES.
--   * restaurant_claims: one row per "this is my restaurant" request.
--   * list_claimable_restaurants(p_search): signed-in users see food
--     restaurants that have no staff yet (name, area, address, cuisine; never
--     phone, payout or commission).
--   * request_restaurant_claim(...): a customer account with no restaurant asks
--     to claim one. It grants NOTHING; the claim waits for an admin.
--   * withdraw_restaurant_claim(id): the claimant takes back a pending request.
--   * my_restaurant_claim(): the caller's latest claim with the listing name.
--   * admin_list_restaurant_claims(status): admin queue with the claimant's
--     email and the listing's own phone, so the admin can call the venue to
--     check before approving.
--   * admin_decide_restaurant_claim(id, approve, reason): admin approves (links
--     the claimant as owner/manager exactly like admin_link_merchant_staff,
--     stamps the partner terms the claimant accepted, rejects the other
--     pending claims on that restaurant) or rejects with a reason.
--
-- Approving never changes is_active or onboarding_status: customer visibility
-- stays a separate admin decision.
--
-- House rules: table revoked from public/anon/authenticated before its grants
-- (5b); every definer RPC revoked from public, anon (3); role checks fail
-- closed (4); require_admin() carries the second-factor gate.

create table if not exists public.restaurant_claims (
  id              uuid primary key default gen_random_uuid(),
  restaurant_id   uuid not null references public.restaurants(id) on delete cascade,
  profile_id      uuid not null references public.users(id) on delete cascade,
  contact_name    text not null check (length(btrim(contact_name)) between 2 and 120),
  contact_phone   text not null check (length(btrim(contact_phone)) between 6 and 20),
  claimant_role   text not null check (claimant_role in ('owner', 'manager')),
  note            text check (note is null or length(note) <= 500),
  terms_version   text not null check (length(btrim(terms_version)) > 0),
  status          text not null default 'pending'
                  check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  decision_reason text check (decision_reason is null or length(decision_reason) <= 500),
  decided_by      uuid,
  decided_at      timestamptz,
  created_at      timestamptz not null default now()
);

comment on table public.restaurant_claims is
  'Owner requests to take over an existing restaurant listing. Written only by '
  'the claim RPCs; approval links merchant_staff. Migration 273.';

-- One open request per account at a time.
create unique index if not exists restaurant_claims_one_pending_per_account
  on public.restaurant_claims (profile_id) where status = 'pending';
create index if not exists restaurant_claims_pending_queue
  on public.restaurant_claims (created_at) where status = 'pending';
create index if not exists restaurant_claims_restaurant_idx
  on public.restaurant_claims (restaurant_id);

alter table public.restaurant_claims enable row level security;
revoke all on table public.restaurant_claims from public, anon, authenticated;
grant select on table public.restaurant_claims to authenticated;
grant select, insert, update, delete on table public.restaurant_claims to service_role;

drop policy if exists restaurant_claims_read on public.restaurant_claims;
create policy restaurant_claims_read on public.restaurant_claims
  for select to authenticated
  using (
    profile_id = auth.uid()
    or coalesce(public.auth_role()::text, '') = 'admin'
  );

-- ============================================================================
-- list_claimable_restaurants(p_search)
-- ============================================================================
create or replace function public.list_claimable_restaurants(p_search text default null)
returns table (
  restaurant_id uuid,
  name          text,
  zone          text,
  zone_name     text,
  address       text,
  cuisine_label text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  if v_term is not null and length(v_term) > 80 then
    v_term := left(v_term, 80);
  end if;

  return query
    select r.id, r.name, r.zone::text, z.name_en, r.address, r.cuisine_label
      from public.restaurants r
      left join public.zones z on z.id = r.zone
     where r.vertical_id = 'food'
       and not exists (
         select 1 from public.merchant_staff s where s.restaurant_id = r.id
       )
       and (
         v_term is null
         or strpos(lower(r.name), lower(v_term)) > 0
         or strpos(lower(coalesce(r.address, '')), lower(v_term)) > 0
       )
     order by r.name
     limit 50;
end;
$function$;

revoke all on function public.list_claimable_restaurants(text) from public, anon;
grant execute on function public.list_claimable_restaurants(text) to authenticated;

comment on function public.list_claimable_restaurants(text) is
  'Food restaurants with no staff account yet, for the merchant sign-up claim step. '
  'Signed-in only; returns no phone, payout or commission data. Migration 273.';

-- ============================================================================
-- request_restaurant_claim(...)
-- ============================================================================
create or replace function public.request_restaurant_claim(
  p_restaurant_id uuid,
  p_contact_name  text,
  p_contact_phone text,
  p_claimant_role text,
  p_note          text,
  p_terms_version text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_uid      uuid := auth.uid();
  v_role     text;
  v_blocked  boolean;
  v_existing public.restaurant_claims%rowtype;
  v_id       uuid;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  if exists (select 1 from public.merchant_staff where profile_id = v_uid) then
    raise exception 'ALREADY_A_MERCHANT' using errcode = 'check_violation';
  end if;

  select coalesce(u.role::text, ''), coalesce(u.is_blocked, true)
    into v_role, v_blocked
    from public.users u
   where u.id = v_uid;

  -- Same eligibility as apply_as_restaurant: a plain customer account only.
  if v_role is distinct from 'customer' or v_blocked is distinct from false then
    raise exception 'NOT_ELIGIBLE' using errcode = 'check_violation';
  end if;

  if p_contact_name is null or length(btrim(p_contact_name)) not between 2 and 120 then
    raise exception 'INVALID_NAME' using errcode = 'check_violation';
  end if;
  if p_contact_phone is null or length(btrim(p_contact_phone)) not between 6 and 20 then
    raise exception 'INVALID_PHONE' using errcode = 'check_violation';
  end if;
  if p_claimant_role is null or p_claimant_role not in ('owner', 'manager') then
    raise exception 'INVALID_ROLE' using errcode = 'check_violation';
  end if;
  if p_note is not null and length(p_note) > 500 then
    raise exception 'NOTE_TOO_LONG' using errcode = 'check_violation';
  end if;
  if p_terms_version is null or btrim(p_terms_version) = '' then
    raise exception 'TERMS_REQUIRED' using errcode = 'check_violation';
  end if;

  perform 1
     from public.restaurants r
    where r.id = p_restaurant_id
      and r.vertical_id = 'food';
  if not found then
    raise exception 'RESTAURANT_NOT_FOUND' using errcode = 'check_violation';
  end if;

  if exists (select 1 from public.merchant_staff s where s.restaurant_id = p_restaurant_id) then
    raise exception 'ALREADY_CLAIMED' using errcode = 'check_violation';
  end if;

  select * into v_existing
    from public.restaurant_claims c
   where c.profile_id = v_uid and c.status = 'pending'
   for update;

  if found then
    -- A repeat submit for the same listing is a no-op.
    if v_existing.restaurant_id = p_restaurant_id then
      return v_existing.id;
    end if;
    raise exception 'CLAIM_PENDING' using errcode = 'check_violation';
  end if;

  -- Keep one account from spraying requests across many listings.
  if (select count(*) from public.restaurant_claims c
       where c.profile_id = v_uid and c.created_at > now() - interval '1 day') >= 5 then
    raise exception 'TOO_MANY_CLAIMS' using errcode = 'check_violation';
  end if;

  insert into public.restaurant_claims (
    restaurant_id, profile_id, contact_name, contact_phone,
    claimant_role, note, terms_version
  ) values (
    p_restaurant_id, v_uid, btrim(p_contact_name), btrim(p_contact_phone),
    p_claimant_role, nullif(btrim(coalesce(p_note, '')), ''), btrim(p_terms_version)
  )
  returning id into v_id;

  return v_id;
end;
$function$;

revoke all on function public.request_restaurant_claim(uuid, text, text, text, text, text)
  from public, anon;
grant execute on function public.request_restaurant_claim(uuid, text, text, text, text, text)
  to authenticated;

comment on function public.request_restaurant_claim(uuid, text, text, text, text, text) is
  'Customer account asks to claim an unowned restaurant. Grants nothing; an admin '
  'decides with admin_decide_restaurant_claim. One pending claim per account. Migration 273.';

-- ============================================================================
-- withdraw_restaurant_claim(p_claim_id)
-- ============================================================================
create or replace function public.withdraw_restaurant_claim(p_claim_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  update public.restaurant_claims
     set status = 'withdrawn', decided_at = now(), decided_by = v_uid
   where id = p_claim_id
     and profile_id = v_uid
     and status = 'pending';

  if not found then
    raise exception 'CLAIM_NOT_PENDING' using errcode = 'check_violation';
  end if;
end;
$function$;

revoke all on function public.withdraw_restaurant_claim(uuid) from public, anon;
grant execute on function public.withdraw_restaurant_claim(uuid) to authenticated;

comment on function public.withdraw_restaurant_claim(uuid) is
  'The claimant withdraws their own pending restaurant claim. Migration 273.';

-- ============================================================================
-- my_restaurant_claim()
-- ============================================================================
-- The claimant cannot read a hidden restaurant row (restaurants_read only
-- shows active listings to non-staff), so their status screen reads the name
-- through here. Latest claim only.
create or replace function public.my_restaurant_claim()
returns table (
  claim_id        uuid,
  status          text,
  restaurant_id   uuid,
  restaurant_name text,
  decision_reason text,
  created_at      timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  return query
    select c.id, c.status, r.id, r.name, c.decision_reason, c.created_at
      from public.restaurant_claims c
      join public.restaurants r on r.id = c.restaurant_id
     where c.profile_id = v_uid
     order by c.created_at desc
     limit 1;
end;
$function$;

revoke all on function public.my_restaurant_claim() from public, anon;
grant execute on function public.my_restaurant_claim() to authenticated;

comment on function public.my_restaurant_claim() is
  'The caller''s latest restaurant claim with the listing name. Migration 273.';

-- ============================================================================
-- admin_list_restaurant_claims(p_status)
-- ============================================================================
create or replace function public.admin_list_restaurant_claims(p_status text default 'pending')
returns table (
  claim_id         uuid,
  status           text,
  created_at       timestamptz,
  decided_at       timestamptz,
  decision_reason  text,
  claimant_email   text,
  contact_name     text,
  contact_phone    text,
  claimant_role    text,
  note             text,
  restaurant_id    uuid,
  restaurant_name  text,
  restaurant_zone  text,
  restaurant_address text,
  listing_phone    text,
  listing_place_id text,
  restaurant_is_active boolean,
  restaurant_has_staff boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.require_admin();

  if p_status is not null and p_status not in ('pending', 'approved', 'rejected', 'withdrawn') then
    raise exception 'INVALID_STATUS' using errcode = 'check_violation';
  end if;

  return query
    select c.id, c.status, c.created_at, c.decided_at, c.decision_reason,
           u.email, c.contact_name, c.contact_phone, c.claimant_role, c.note,
           r.id, r.name, r.zone::text, r.address, r.phone, r.place_id, r.is_active,
           exists (select 1 from public.merchant_staff s where s.restaurant_id = r.id)
      from public.restaurant_claims c
      join public.restaurants r on r.id = c.restaurant_id
      left join public.users u on u.id = c.profile_id
     where p_status is null or c.status = p_status
     order by c.created_at desc
     limit 200;
end;
$function$;

revoke all on function public.admin_list_restaurant_claims(text) from public, anon;
grant execute on function public.admin_list_restaurant_claims(text) to authenticated;

comment on function public.admin_list_restaurant_claims(text) is
  'ADMIN: restaurant claim queue with the claimant email and the listing phone to '
  'call before approving. Migration 273.';

-- ============================================================================
-- admin_decide_restaurant_claim(p_claim_id, p_approve, p_reason)
-- ============================================================================
create or replace function public.admin_decide_restaurant_claim(
  p_claim_id uuid,
  p_approve  boolean,
  p_reason   text default null
)
returns table (
  decided_claim   uuid,
  decided_status  text,
  restaurant_name text,
  other_claims_closed integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_admin  uuid := auth.uid();
  v_claim  public.restaurant_claims%rowtype;
  v_name   text;
  v_role   text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_closed integer := 0;
begin
  perform public.require_admin();

  if p_approve is null then
    raise exception 'DECISION_REQUIRED' using errcode = 'check_violation';
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    raise exception 'REASON_TOO_LONG' using errcode = 'check_violation';
  end if;

  select * into v_claim
    from public.restaurant_claims c
   where c.id = p_claim_id
   for update;

  if not found or v_claim.status <> 'pending' then
    raise exception 'CLAIM_NOT_PENDING' using errcode = 'check_violation';
  end if;

  -- Serialise decisions per restaurant so two approvals cannot both link.
  select r.name into v_name
    from public.restaurants r
   where r.id = v_claim.restaurant_id
   for update;

  if not p_approve then
    if v_reason is null then
      raise exception 'REASON_REQUIRED' using errcode = 'check_violation';
    end if;
    update public.restaurant_claims
       set status = 'rejected', decision_reason = v_reason,
           decided_by = v_admin, decided_at = now()
     where id = v_claim.id;
    return query select v_claim.id, 'rejected'::text, v_name, 0;
    return;
  end if;

  if exists (select 1 from public.merchant_staff s where s.restaurant_id = v_claim.restaurant_id) then
    raise exception 'ALREADY_CLAIMED' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.merchant_staff s where s.profile_id = v_claim.profile_id) then
    raise exception 'ALREADY_A_MERCHANT' using errcode = 'check_violation';
  end if;

  select coalesce(u.role::text, '') into v_role
    from public.users u
   where u.id = v_claim.profile_id;

  -- Fail closed: only a plain customer account becomes a restaurant login.
  if v_role is distinct from 'customer' then
    raise exception 'NOT_ELIGIBLE: claimant account is %', coalesce(nullif(v_role, ''), 'missing')
      using errcode = 'check_violation';
  end if;

  insert into public.merchant_staff (profile_id, restaurant_id, staff_role)
  values (v_claim.profile_id, v_claim.restaurant_id, v_claim.claimant_role);

  update public.users
     set role = 'merchant_staff', updated_at = now()
   where id = v_claim.profile_id;

  -- The claimant accepted the partner terms when they asked; record it on the
  -- listing if nobody has before. Visibility (is_active) is left alone.
  update public.restaurants
     set terms_version = v_claim.terms_version,
         terms_accepted_at = v_claim.created_at
   where id = v_claim.restaurant_id
     and terms_accepted_at is null;

  update public.restaurant_claims
     set status = 'approved', decision_reason = v_reason,
         decided_by = v_admin, decided_at = now()
   where id = v_claim.id;

  update public.restaurant_claims
     set status = 'rejected',
         decision_reason = 'Another account was approved for this restaurant.',
         decided_by = v_admin, decided_at = now()
   where restaurant_id = v_claim.restaurant_id
     and status = 'pending'
     and id <> v_claim.id;
  get diagnostics v_closed = row_count;

  return query select v_claim.id, 'approved'::text, v_name, v_closed;
end;
$function$;

revoke all on function public.admin_decide_restaurant_claim(uuid, boolean, text) from public, anon;
grant execute on function public.admin_decide_restaurant_claim(uuid, boolean, text) to authenticated;

comment on function public.admin_decide_restaurant_claim(uuid, boolean, text) is
  'ADMIN: approve (links the claimant as merchant_staff owner/manager, flips the '
  'account to merchant_staff, stamps accepted terms, closes rival claims) or reject '
  'with a reason. Never changes customer visibility. Migration 273.';
