-- On-the-spot restaurant onboarding.
--
-- An admin standing in the restaurant verifies the owner in person, then one
-- call links the owner's new login to a hidden listing (an existing unclaimed
-- one, or a new one created here). Documents, the owner's own terms acceptance,
-- payout and the priced menu can follow. Nothing here makes a restaurant
-- visible or open: publication still goes through approve_restaurant and
-- private.guard_partner_publication, which require all five.
--
-- Additions only. No existing function body is replaced.

create table private.on_the_spot_onboardings (
  restaurant_id uuid primary key references public.restaurants(id),
  owner_profile_id uuid not null,
  verified_by uuid not null,
  proof_reference text not null check (length(btrim(proof_reference)) between 6 and 160),
  created_listing boolean not null,
  recorded_at timestamptz not null default now()
);
alter table private.on_the_spot_onboardings enable row level security;
revoke all on table private.on_the_spot_onboardings from public, anon, authenticated;

-- Who accepted which partner terms, and when. The business accepts through its
-- own owner or manager login; an admin can never accept on its behalf.
create table private.partner_terms_acceptances (
  restaurant_id uuid not null references public.restaurants(id),
  profile_id uuid not null,
  terms_version text not null,
  accepted_at timestamptz not null default now(),
  primary key (restaurant_id, terms_version)
);
alter table private.partner_terms_acceptances enable row level security;
revoke all on table private.partner_terms_acceptances from public, anon, authenticated;

create function public.admin_onboard_restaurant_on_the_spot(
  p_owner_profile_id uuid,
  p_owner_role text,
  p_proof_reference text,
  p_restaurant_id uuid default null,
  p_name text default null,
  p_phone text default null,
  p_zone text default null,
  p_lat double precision default null,
  p_lng double precision default null,
  p_address text default null,
  p_payout_method text default null,
  p_payout_holder text default null,
  p_payout_wallet text default null,
  p_payout_bank_name text default null,
  p_payout_iban text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  venue public.restaurants%rowtype;
  v_created boolean := p_restaurant_id is null;
  v_slug text;
  v_base text;
  v_payout boolean := coalesce(p_payout_method, p_payout_holder, p_payout_wallet, p_payout_bank_name, p_payout_iban) is not null;
begin
  perform public.require_partner_admin();

  if p_owner_role is null or p_owner_role not in ('owner', 'manager') then
    raise exception 'INVALID_ROLE' using errcode = '23514';
  end if;
  if coalesce(length(btrim(p_proof_reference)), 0) not between 6 and 160 then
    raise exception 'PROOF_REQUIRED' using errcode = '23514';
  end if;

  -- Same eligibility as a claim: a fresh, confirmed, unblocked login that is
  -- not already a merchant, rider or pending claimant.
  perform 1 from public.users where id = p_owner_profile_id for update;
  if p_owner_profile_id is null or p_owner_profile_id = auth.uid()
     or not private.partner_login(p_owner_profile_id, array['customer'])
     or exists (select from public.merchant_staff where profile_id = p_owner_profile_id)
     or exists (select from public.drivers where profile_id = p_owner_profile_id)
     or exists (select from public.restaurant_claims where profile_id = p_owner_profile_id and status = 'pending') then
    raise exception 'NOT_ELIGIBLE' using errcode = '23514';
  end if;

  if not v_created then
    select * into venue from public.restaurants
     where id = p_restaurant_id and vertical_id = 'food' and merchant_type = 'third_party'
       and not is_active and onboarding_status in ('draft', 'live')
     for update;
    if not found then raise exception 'HIDE_BEFORE_LINK' using errcode = '23514'; end if;
    if exists (select from public.merchant_staff where restaurant_id = venue.id) then
      raise exception 'ALREADY_CLAIMED' using errcode = '23514';
    end if;
    if exists (select from public.restaurant_claims where restaurant_id = venue.id and status = 'pending') then
      raise exception 'CLAIM_PENDING' using errcode = '23514';
    end if;
    update public.restaurants
       set onboarding_status = 'submitted',
           onboarding_rejection_reason = null,
           phone = coalesce(nullif(btrim(p_phone), ''), phone),
           address = coalesce(nullif(btrim(p_address), ''), address),
           updated_at = now()
     where id = venue.id
     returning * into venue;
  else
    if p_name is null or length(btrim(p_name)) not between 2 and 120 then
      raise exception 'INVALID_NAME' using errcode = '23514';
    end if;
    if p_phone is null or length(btrim(p_phone)) not between 6 and 20 then
      raise exception 'INVALID_PHONE' using errcode = '23514';
    end if;
    if not exists (select from public.zones where id::text = p_zone and is_active) then
      raise exception 'ZONE_NOT_SERVED' using errcode = '23514';
    end if;
    if p_lat is null or p_lng is null or not public.is_within_service_area(p_lat, p_lng) then
      raise exception 'GEO_OUT_OF_AREA' using errcode = '23514';
    end if;
    if exists (select from public.restaurants
                where lower(btrim(name)) = lower(btrim(p_name)) and vertical_id = 'food') then
      raise exception 'RESTAURANT_EXISTS' using errcode = '23514';
    end if;

    v_base := btrim(regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', '-', 'g'), '-');
    if v_base = '' then v_base := 'restaurant'; end if;
    v_slug := v_base;
    while exists (select from public.restaurants where slug = v_slug) loop
      v_slug := v_base || '-' || substr(md5(clock_timestamp()::text || random()::text), 1, 4);
    end loop;

    -- Inserted as a draft (the publication guard forces it hidden and closed),
    -- then marked submitted so it joins the onboarding queue.
    insert into public.restaurants (slug, name, cover_image, zone, geo, phone, address,
                                    vertical_id, merchant_type, is_active, is_open,
                                    onboarding_status, commission_pct)
    values (v_slug, btrim(p_name), '', p_zone::public.zone_type,
            public.st_setsrid(public.st_makepoint(p_lng, p_lat), 4326)::public.geography,
            btrim(p_phone), nullif(btrim(coalesce(p_address, '')), ''),
            'food', 'third_party', false, false, 'draft', 15)
    returning * into venue;
    update public.restaurants set onboarding_status = 'submitted', updated_at = now()
     where id = venue.id returning * into venue;
  end if;

  if v_payout then
    venue.payout_method := nullif(btrim(p_payout_method), '');
    venue.payout_holder := nullif(btrim(p_payout_holder), '');
    venue.payout_wallet := case when venue.payout_method = 'wallet' then private.partner_mobile(p_payout_wallet) end;
    venue.payout_bank_name := case when venue.payout_method = 'bank' then nullif(btrim(p_payout_bank_name), '') end;
    venue.payout_iban := case when venue.payout_method = 'bank'
                              then upper(regexp_replace(p_payout_iban, '[[:space:]]', '', 'g')) end;
    if venue.payout_method not in ('bank', 'wallet') or not private.partner_payee_ready(venue) then
      raise exception 'PAYOUT_REQUIRED' using errcode = '23514';
    end if;
    update public.restaurants
       set payout_method = venue.payout_method, payout_holder = venue.payout_holder,
           payout_wallet = venue.payout_wallet, payout_bank_name = venue.payout_bank_name,
           payout_iban = venue.payout_iban, updated_at = now()
     where id = venue.id;
  end if;

  insert into public.merchant_staff (profile_id, restaurant_id, staff_role)
  values (p_owner_profile_id, venue.id, p_owner_role);
  update public.users set role = 'merchant_staff', updated_at = now() where id = p_owner_profile_id;

  insert into private.on_the_spot_onboardings (restaurant_id, owner_profile_id, verified_by, proof_reference, created_listing)
  values (venue.id, p_owner_profile_id, auth.uid(), btrim(p_proof_reference), v_created);

  return venue.id;
end $$;
revoke all on function public.admin_onboard_restaurant_on_the_spot(uuid, text, text, uuid, text, text, text,
  double precision, double precision, text, text, text, text, text, text) from public, anon;
grant execute on function public.admin_onboard_restaurant_on_the_spot(uuid, text, text, uuid, text, text, text,
  double precision, double precision, text, text, text, text, text, text) to authenticated;

-- The owner or manager accepts the partner terms from their own login.
create function public.accept_partner_terms(p_restaurant_id uuid, p_terms_version text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_terms_version is distinct from '2026-07-24-merchant-v1' then
    raise exception 'TERMS_REQUIRED' using errcode = '23514';
  end if;
  if not private.partner_login(auth.uid(), array['merchant_staff'])
     or not exists (select from public.merchant_staff where profile_id = auth.uid()
                     and restaurant_id = p_restaurant_id and staff_role in ('owner', 'manager')) then
    raise exception 'NOT_ELIGIBLE' using errcode = '23514';
  end if;
  update public.restaurants
     set terms_version = p_terms_version, terms_accepted_at = now(), updated_at = now()
   where id = p_restaurant_id and not is_active and onboarding_status in ('submitted', 'rejected')
     and terms_accepted_at is null;
  if found then
    insert into private.partner_terms_acceptances (restaurant_id, profile_id, terms_version)
    values (p_restaurant_id, auth.uid(), p_terms_version) on conflict do nothing;
  elsif not exists (select from public.restaurants where id = p_restaurant_id
                     and terms_version = p_terms_version and terms_accepted_at is not null) then
    raise exception 'NOT_ELIGIBLE' using errcode = '23514';
  end if;
end $$;
revoke all on function public.accept_partner_terms(uuid, text) from public, anon;
grant execute on function public.accept_partner_terms(uuid, text) to authenticated;

-- What still stands between a hidden restaurant and publication, for its own
-- staff or an admin. Booleans and counts only: no payout or document contents.
create function public.partner_onboarding_checklist(p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare venue public.restaurants%rowtype;
begin
  if not exists (select from public.merchant_staff where profile_id = auth.uid() and restaurant_id = p_restaurant_id)
     or not private.partner_login(auth.uid(), array['merchant_staff']) then
    perform public.require_partner_admin();
  end if;
  select * into venue from public.restaurants where id = p_restaurant_id;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode = '23514'; end if;
  return jsonb_build_object(
    'terms_accepted', venue.terms_accepted_at is not null and nullif(btrim(venue.terms_version), '') is not null,
    'payout_ready', private.partner_payee_ready(venue),
    'docs_approved', (select count(*) from (
        select distinct on (doc_type) doc_type, status from public.kyc_documents
         where subject_id = venue.id and subject_type::text = 'restaurant'
           and doc_type in ('commercial_reg', 'tax_card', 'food_license')
         order by doc_type, created_at desc, id desc) d where d.status::text = 'approved'),
    'priced_items', (select count(*) from public.menu_items m
                      where m.restaurant_id = venue.id and m.is_available and m.price_egp > 0),
    'visible', venue.is_active
  );
end $$;
revoke all on function public.partner_onboarding_checklist(uuid) from public, anon;
grant execute on function public.partner_onboarding_checklist(uuid) to authenticated;

notify pgrst, 'reload schema';
