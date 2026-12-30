-- Let an owner who skipped payout at the counter finish it on their own, and
-- let the checklist say whether an eligible login exists.
--
-- Until now a restaurant signed up with payout set to "Later" had no screen to
-- add it, and approval failed with PAYOUT_REQUIRED.
set local lock_timeout = '3s';

-- The guard_partner_payout trigger still decides who may change a payout and
-- when (the owner, before publication). This function adds clean input, never
-- returns the stored details and refuses to overwrite a complete payout, so a
-- borrowed session cannot quietly redirect money.
create function public.submit_partner_payout(
  p_restaurant_id uuid, p_holder text, p_wallet text default null,
  p_bank_name text default null, p_iban text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  venue public.restaurants%rowtype;
  mobile text := private.partner_mobile(p_wallet);
  account text := nullif(upper(regexp_replace(coalesce(p_iban, ''), '[[:space:]]', '', 'g')), '');
begin
  if not private.partner_login(auth.uid(), array['merchant_staff'])
     or not exists (select from public.merchant_staff where profile_id = auth.uid()
                     and restaurant_id = p_restaurant_id and staff_role = 'owner') then
    raise exception 'NOT_ELIGIBLE' using errcode = '23514';
  end if;
  select * into venue from public.restaurants where id = p_restaurant_id for update;
  if not found or venue.is_active or venue.onboarding_status not in ('submitted', 'rejected') then
    raise exception 'PAYOUT_LOCKED' using errcode = '23514';
  end if;
  if private.partner_payee_ready(venue) then
    raise exception 'PAYOUT_LOCKED' using errcode = '23514';
  end if;
  if coalesce(length(btrim(p_holder)), 0) not between 2 and 120
     or (account is null and mobile is null)
     or (account is not null and (account !~ '^EG[0-9]{27}$'
         or coalesce(length(btrim(p_bank_name)), 0) not between 2 and 120
         or nullif(btrim(coalesce(p_wallet, '')), '') is not null)) then
    raise exception 'PAYOUT_REQUIRED' using errcode = '23514';
  end if;
  update public.restaurants set
    payout_method = case when account is null then 'wallet' else 'bank' end,
    payout_holder = btrim(p_holder),
    payout_wallet = case when account is null then mobile end,
    payout_bank_name = case when account is not null then btrim(p_bank_name) end,
    payout_iban = account,
    updated_at = now()
  where id = p_restaurant_id;
end $$;
revoke all on function public.submit_partner_payout(uuid, text, text, text, text) from public, anon;
grant execute on function public.submit_partner_payout(uuid, text, text, text, text) to authenticated;

-- Same signature and access as before, plus login_ready.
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
revoke all on function public.partner_onboarding_checklist(uuid) from public, anon;
grant execute on function public.partner_onboarding_checklist(uuid) to authenticated;

-- The mobile an admin may message about a decision: the number on the owner's
-- approved claim, or the one their counter login was made from. Null when there
-- is no such number, never the restaurant's public line.
create function public.admin_partner_contact(p_restaurant_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return (
    select coalesce(
        (select private.partner_mobile(c.contact_phone) from public.restaurant_claims c
          where c.restaurant_id = s.restaurant_id and c.profile_id = s.profile_id and c.status = 'approved'
          order by c.created_at desc limit 1),
        private.partner_mobile(substring(a.email from '^owner-([0-9]+)@owners[.]sharmeats[.]online$')))
      from public.merchant_staff s join auth.users a on a.id = s.profile_id
     where s.restaurant_id = p_restaurant_id and s.staff_role in ('owner', 'manager')
     order by (s.staff_role = 'owner') desc, s.profile_id limit 1);
end $$;
revoke all on function public.admin_partner_contact(uuid) from public, anon;
grant execute on function public.admin_partner_contact(uuid) to authenticated;

notify pgrst, 'reload schema';
