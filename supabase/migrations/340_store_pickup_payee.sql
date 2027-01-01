-- 339 links a manager. Managers cannot enter the company's payee via 312.
-- Give the existing MFA admin a first-entry form for these closed applications
-- only. Keep the payout trigger, settlement classification and approval checks.
set local lock_timeout = '4s';

create function public.admin_set_store_pickup_payee(
  p_restaurant_id uuid, p_holder text, p_wallet text, p_bank_name text, p_iban text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  venue public.restaurants;
  holder text := btrim(p_holder);
  bank text := btrim(p_bank_name);
  account text := upper(regexp_replace(p_iban, '[[:space:]]', '', 'g'));
  mobile text := private.partner_mobile(p_wallet);
begin
  perform private.require_admin_with_code();
  select * into venue from public.restaurants where id=p_restaurant_id for update;
  if not found or private.store_pickup_current(venue) is not true
     or venue.is_active is not false or venue.is_open is not false
     or coalesce(venue.onboarding_status,'') not in ('submitted','rejected')
     or coalesce(venue.payout_method,venue.payout_holder,venue.payout_wallet,
                 venue.payout_bank_name,venue.payout_iban) is not null then
    raise exception 'PAYOUT_LOCKED' using errcode='23514';
  end if;
  -- Exactly one method. No partial writes or returned account details.
  if coalesce(length(holder),0) not between 2 and 120
     or concat_ws('',p_holder,p_wallet,p_bank_name,p_iban) ~ '[[:cntrl:]]'
     or not ((mobile is not null and p_bank_name is null and p_iban is null)
             or (p_wallet is null and coalesce(length(bank),0) between 2 and 120
                 and coalesce(account,'') ~ '^EG[0-9]{27}$')) then
    raise exception 'PAYOUT_REQUIRED' using errcode='23514';
  end if;
  update public.restaurants set payout_holder=holder, payout_wallet=mobile,
    payout_method=case when mobile is not null then 'wallet' else 'bank' end,
    payout_bank_name=bank, payout_iban=account, updated_at=now()
  where id=venue.id returning * into venue;
  if not found or private.partner_payee_ready(venue) is not true then
    raise exception 'PAYOUT_REQUIRED' using errcode='23514';
  end if;
  perform private.log_admin_change('edited','restaurant',venue.id,array['pickup_payee']);
end $$;
revoke all on function public.admin_set_store_pickup_payee(uuid,text,text,text,text) from public,anon;
grant execute on function public.admin_set_store_pickup_payee(uuid,text,text,text,text) to authenticated;
notify pgrst,'reload schema';
