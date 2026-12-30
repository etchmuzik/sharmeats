-- Shorter restaurant sign-up: payout details can follow the application, the
-- counter sign-up can go ahead without a map fix, and an owner can look for a
-- listing by the Arabic name of its area.
--
-- Nothing here makes a restaurant visible. Publication still needs documents,
-- a priced menu, a login, terms, payout (295) and a map pin (316). A visible
-- restaurant can't lose that pin either, whoever makes the edit.
set local lock_timeout = '3s';

-- The 316 body without the payout check on a new application. Half-filled
-- details are still refused, so what is stored is either complete or absent.
create or replace function private.guard_partner_publication() returns trigger
language plpgsql security definer set search_path to '' as $function$
begin
  if new.vertical_id<>'food' or new.merchant_type<>'third_party' then return new; end if;
  if tg_op='INSERT' then
    if new.onboarding_status='submitted' then
      if not private.partner_login(auth.uid(),array['customer']) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
      if new.terms_version is distinct from '2026-07-24-merchant-v1' then raise exception 'TERMS_REQUIRED' using errcode='23514'; end if;
      if coalesce(new.payout_method,new.payout_holder,new.payout_wallet,new.payout_bank_name,new.payout_iban) is not null
         and not private.partner_payee_ready(new) then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
    end if;
    new.is_active:=false;
    new.is_open:=false;
    return new;
  end if;
  if not new.is_active then
    if new.is_open and not old.is_open then raise exception 'PARTNER_HIDDEN' using errcode='23514'; end if;
    new.is_open:=false;
  elsif not old.is_active then
    perform public.require_partner_admin();
    if new.onboarding_status not in ('approved','live') then raise exception 'APPROVAL_REQUIRED' using errcode='23514'; end if;
    if new.is_open then raise exception 'PUBLISH_CLOSED' using errcode='23514'; end if;
    perform private.assert_partner_ready(new);
    if new.geo is null then raise exception 'LOCATION_REQUIRED' using errcode='23514'; end if;
  elsif not old.is_open and new.is_open then
    if not private.partner_login(auth.uid(),array['merchant_staff']) or not exists (
      select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=old.id and staff_role in ('owner','manager')
    ) then raise exception 'MERCHANT_LOGIN_REQUIRED' using errcode='23514'; end if;
    if new.onboarding_status not in ('approved','live') then raise exception 'APPROVAL_REQUIRED' using errcode='23514'; end if;
    if new.onboarding_status='approved' then perform private.assert_partner_ready(new); end if;
  end if;
  return new;
end $function$;

-- The 275 body plus the Arabic area name, both in the search and in the result.
drop function public.list_claimable_restaurants(text);
create function public.list_claimable_restaurants(p_search text default null)
returns table(restaurant_id uuid, name text, zone text, zone_name text, address text, cuisine_label text, zone_name_ar text)
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_norm text;
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  if v_term is not null and length(v_term) > 80 then
    v_term := left(v_term, 80);
  end if;
  v_norm := nullif(regexp_replace(lower(coalesce(v_term, '')), '[^[:alnum:]]+', '', 'g'), '');

  return query
    select r.id, r.name, r.zone::text, z.name_en, r.address, r.cuisine_label, z.name_ar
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
         or strpos(lower(coalesce(z.name_en, '')), lower(v_term)) > 0
         or strpos(coalesce(z.name_ar, ''), v_term) > 0
         or (v_norm is not null
             and strpos(regexp_replace(lower(r.name), '[^[:alnum:]]+', '', 'g'), v_norm) > 0)
       )
     order by r.name
     limit 50;
end;
$function$;
revoke all on function public.list_claimable_restaurants(text) from public, anon;
grant execute on function public.list_claimable_restaurants(text) to authenticated;

-- The 299 body. With no map fix a written address is enough; the owner is then
-- asked for the pin on their own phone.
create or replace function public.admin_onboard_restaurant_on_the_spot(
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
    if (p_lat is not null or p_lng is not null) and public.is_within_service_area(p_lat, p_lng) is not true then
      raise exception 'GEO_OUT_OF_AREA' using errcode = '23514';
    end if;
    if p_lat is null and length(btrim(coalesce(p_address, ''))) < 5 then
      raise exception 'LOCATION_REQUIRED' using errcode = '23514';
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
            case when p_lat is not null then public.st_setsrid(public.st_makepoint(p_lng, p_lat), 4326)::public.geography end,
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

notify pgrst, 'reload schema';

-- 316 checks the pin when a restaurant is published. No screen or function can
-- clear it afterwards; this stops a direct database edit from doing so.
create or replace function private.guard_partner_pin() returns trigger
language plpgsql set search_path to '' as $function$
begin
  if new.geo is null and old.geo is not null and new.is_active
     and new.vertical_id='food' and new.merchant_type='third_party' then
    raise exception 'LOCATION_REQUIRED' using errcode='23514';
  end if;
  return new;
end $function$;
revoke all on function private.guard_partner_pin() from public, anon, authenticated;
drop trigger if exists partner_pin_guard on public.restaurants;
create trigger partner_pin_guard before update of geo on public.restaurants
  for each row execute function private.guard_partner_pin();
