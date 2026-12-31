-- Takes away what 335_partner_terms_v3.sql added. Put the earlier terms page and
-- dashboard back first. Refuses while someone waiting accepted the newest terms.
begin;
do $undo$ begin
  if exists(select from public.restaurants where terms_version='2026-12-31-merchant-v3' and onboarding_status not in ('approved','live'))
     or exists(select from public.restaurant_claims where terms_version='2026-12-31-merchant-v3' and status='pending') then
    raise exception 'Someone waiting accepted the newest terms';
  end if;
end $undo$;
create or replace function private.partner_terms_known(p_version text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_version in ('2026-07-24-merchant-v1','2026-12-30-merchant-v2'),false)
$$;
commit;
