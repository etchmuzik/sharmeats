-- 275_claim_search_no_guests.sql
--
-- Two small fixes to the restaurant claim flow from migration 273.
--
-- 1. Guest sessions can't claim. The customer app's guest checkout signs people
--    in anonymously, and those accounts are role 'customer', so they passed the
--    claim check (434 such accounts in prod on 13 Dec 2026). The restaurant
--    dashboard itself needs an email sign-up, so this only closes the direct
--    API route. Same NOT_ELIGIBLE error the dashboard already explains.
--
-- 2. Friendlier search. A search now also matches with spaces and punctuation
--    ignored ("cla vie" finds "C'La Vie", "fishmart" finds "Fish Mart") and
--    matches the area name ("naama" lists Naama Bay restaurants). A term that
--    is only punctuation still matches nothing.
--
-- Same signatures as 273 (no new overloads); bodies start from 273, which is
-- what prod runs (applied 13 Dec 2026). Grants re-stated.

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

  -- [275] Guest (anonymous) sessions are customers too, but a claim must come
  -- from a real account with an email the admin can check.
  if exists (select 1 from auth.users a where a.id = v_uid and coalesce(a.is_anonymous, false)) then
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

revoke all on function public.request_restaurant_claim(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.request_restaurant_claim(uuid, text, text, text, text, text) to authenticated;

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
  v_norm text;
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;

  if v_term is not null and length(v_term) > 80 then
    v_term := left(v_term, 80);
  end if;
  -- [275] Letters and digits only, for a match that ignores spaces and punctuation.
  v_norm := nullif(regexp_replace(lower(coalesce(v_term, '')), '[^[:alnum:]]+', '', 'g'), '');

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
         or strpos(lower(coalesce(z.name_en, '')), lower(v_term)) > 0
         or (v_norm is not null
             and strpos(regexp_replace(lower(r.name), '[^[:alnum:]]+', '', 'g'), v_norm) > 0)
       )
     order by r.name
     limit 50;
end;
$function$;

revoke all on function public.list_claimable_restaurants(text) from public, anon;
grant execute on function public.list_claimable_restaurants(text) to authenticated;
