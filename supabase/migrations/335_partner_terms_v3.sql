-- The partner terms changed on December 31, 2026: a complete restaurant usually
-- appears by itself, without a separate approval (334). New sign-ups record the
-- new version. Both earlier versions stay valid, and nobody is asked again.
-- Undo: scripts/rollback-335-partner-terms-v3.sql.
set local lock_timeout='3s';
create or replace function private.partner_terms_known(p_version text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_version in ('2026-07-24-merchant-v1','2026-12-30-merchant-v2','2026-12-31-merchant-v3'),false)
$$;
