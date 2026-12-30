-- Let an owner apply with a written address and add the map pin afterwards.
--
-- Until now an application was refused without coordinates, so an owner whose
-- phone would not share its location had to type a latitude and a longitude.
-- The pin still matters: delivery_feasibility treats a restaurant without one
-- as in range of every address. So it moves from "before you apply" to "before
-- customers can see you", and the publication guard enforces it.
set local lock_timeout = '3s';

-- Same signature, so CREATE OR REPLACE keeps one overload and its grants. The
-- body is the live one; only the location check, geo and the alert differ.
create or replace function public.apply_as_restaurant(
  p_name text, p_description text, p_cuisines food_cuisine_type[], p_phone text,
  p_address text, p_zone zone_type, p_lat double precision, p_lng double precision,
  p_is_open_24h boolean, p_prep_low integer, p_prep_high integer,
  p_payout_method text, p_payout_bank_name text, p_payout_iban text,
  p_payout_wallet text, p_payout_holder text, p_terms_version text
) returns uuid
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_existing uuid;
  v_slug text;
  v_base_slug text;
  v_restaurant_id uuid;
  v_pinned boolean := p_lat is not null or p_lng is not null;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  select restaurant_id
    into v_existing
    from public.merchant_staff
   where profile_id = v_uid
   limit 1;
  if v_existing is not null then
    return v_existing;
  end if;

  select coalesce(role::text, '')
    into v_role
    from public.users
   where id = v_uid;
  if v_role is distinct from 'customer' then
    raise exception 'NOT_ELIGIBLE' using errcode = 'check_violation';
  end if;

  if p_name is null or length(btrim(p_name)) not between 2 and 120 then
    raise exception 'INVALID_NAME' using errcode = 'check_violation';
  end if;
  if p_phone is null or length(btrim(p_phone)) not between 6 and 20 then
    raise exception 'INVALID_PHONE' using errcode = 'check_violation';
  end if;
  if not exists (
    select 1 from public.zones where id = p_zone and is_active
  ) then
    raise exception 'ZONE_NOT_SERVED' using errcode = 'check_violation';
  end if;
  -- A pin must be inside the service area. No pin at all needs a written address.
  if v_pinned and public.is_within_service_area(p_lat, p_lng) is not true then
    raise exception 'GEO_OUT_OF_AREA' using errcode = 'check_violation';
  end if;
  if not v_pinned and length(btrim(coalesce(p_address, ''))) < 5 then
    raise exception 'LOCATION_REQUIRED' using errcode = 'check_violation';
  end if;
  if p_terms_version is null or btrim(p_terms_version) = '' then
    raise exception 'TERMS_REQUIRED' using errcode = 'check_violation';
  end if;

  v_base_slug := btrim(
    regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', '-', 'g'),
    '-'
  );
  if v_base_slug = '' then
    v_base_slug := 'restaurant';
  end if;
  v_slug := v_base_slug;
  while exists (select 1 from public.restaurants where slug = v_slug) loop
    v_slug := v_base_slug || '-'
      || substr(md5(clock_timestamp()::text || random()::text), 1, 4);
  end loop;

  insert into public.restaurants (
    slug, name, description, cuisines, cuisine_label, cover_image, zone, geo,
    phone, address, is_open_24h, prep_time_low, prep_time_high,
    payout_method, payout_bank_name, payout_iban, payout_wallet, payout_holder,
    is_active, is_open, onboarding_status, commission_pct, tourist_safe,
    terms_version, terms_accepted_at
  ) values (
    v_slug,
    btrim(p_name),
    coalesce(btrim(p_description), ''),
    coalesce(
      p_cuisines,
      '{}'::public.food_cuisine_type[]
    )::text[]::public.cuisine_type[],
    '',
    '',
    p_zone,
    case when v_pinned then st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography end,
    btrim(p_phone),
    nullif(btrim(coalesce(p_address, '')), ''),
    coalesce(p_is_open_24h, false),
    coalesce(nullif(p_prep_low, 0), 10),
    coalesce(nullif(p_prep_high, 0), 30),
    nullif(btrim(coalesce(p_payout_method, '')), ''),
    nullif(btrim(coalesce(p_payout_bank_name, '')), ''),
    nullif(btrim(coalesce(p_payout_iban, '')), ''),
    nullif(btrim(coalesce(p_payout_wallet, '')), ''),
    nullif(btrim(coalesce(p_payout_holder, '')), ''),
    false,
    false,
    'submitted',
    15.0,
    false,
    btrim(p_terms_version),
    now()
  )
  returning id into v_restaurant_id;

  insert into public.merchant_staff (profile_id, restaurant_id, staff_role)
  values (v_uid, v_restaurant_id, 'owner');

  update public.users
     set role = 'merchant_staff', updated_at = now()
   where id = v_uid;

  begin
    perform public.ops_alert(
      '🍽️ New restaurant application: '
      || btrim(p_name)
      || ' ('
      || p_zone::text
      || ')'
      || case when v_pinned then '' else ' · map pin still to add' end
    );
  exception when others then
    null;
  end;

  return v_restaurant_id;
end;
$function$;

-- The owner or manager sets or corrects the pin until the restaurant is
-- visible. After that riders depend on it, so only an admin may move it.
create function public.set_restaurant_location(
  p_restaurant_id uuid, p_lat double precision, p_lng double precision
) returns void
language plpgsql security definer set search_path = '' as $$
declare venue public.restaurants%rowtype;
begin
  if not private.partner_login(auth.uid(), array['merchant_staff'])
     or not exists (select from public.merchant_staff where profile_id = auth.uid()
                     and restaurant_id = p_restaurant_id and staff_role in ('owner', 'manager')) then
    perform public.require_partner_admin();
  end if;
  select * into venue from public.restaurants where id = p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode = '23514'; end if;
  if venue.is_active and coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'LOCATION_LOCKED' using errcode = '23514';
  end if;
  if public.is_within_service_area(p_lat, p_lng) is not true then
    raise exception 'GEO_OUT_OF_AREA' using errcode = '23514';
  end if;
  update public.restaurants
     set geo = public.st_setsrid(public.st_makepoint(p_lng, p_lat), 4326)::public.geography, updated_at = now()
   where id = venue.id;
end $$;
revoke all on function public.set_restaurant_location(uuid, double precision, double precision) from public, anon;
grant execute on function public.set_restaurant_location(uuid, double precision, double precision) to authenticated;

-- The live body plus one line: nothing becomes visible without a pin.
create or replace function private.guard_partner_publication() returns trigger
language plpgsql security definer set search_path to '' as $function$
begin
  if new.vertical_id<>'food' or new.merchant_type<>'third_party' then return new; end if;
  if tg_op='INSERT' then
    if new.onboarding_status='submitted' then
      if not private.partner_login(auth.uid(),array['customer']) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
      if new.terms_version is distinct from '2026-07-24-merchant-v1' then raise exception 'TERMS_REQUIRED' using errcode='23514'; end if;
      if not private.partner_payee_ready(new) then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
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

-- Same signature and access as migration 312, plus location_set.
create or replace function public.partner_onboarding_checklist(p_restaurant_id uuid) returns jsonb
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
    'location_set', venue.geo is not null,
    'login_ready', exists (select from public.merchant_staff s where s.restaurant_id = venue.id
        and s.staff_role in ('owner', 'manager') and private.partner_login(s.profile_id, array['merchant_staff'])),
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

notify pgrst, 'reload schema';
