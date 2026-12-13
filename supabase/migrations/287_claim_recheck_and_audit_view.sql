-- 287: two small tightenings found in the Dec 13 audit.
--
-- 1. admin_decide_restaurant_claim re-checks the claimant at approval time.
--    request_restaurant_claim (275) refuses blocked and guest (anonymous)
--    accounts, but an account blocked after it applied could still be
--    approved and turned into a restaurant login. Approval now refuses the
--    same accounts with the same NOT_ELIGIBLE error. Rejecting is unchanged.
--
-- 2. public.ranking_integrity_audit is a security-definer view over every
--    restaurant, hidden drafts included. Any signed-in account, guests
--    included, could read it. Nothing in the apps reads it; the weekly
--    marketplace-integrity job runs as the database owner. Only the service
--    role keeps access.

do $migration$
declare
  body text := pg_get_functiondef('public.admin_decide_restaurant_claim(uuid,boolean,text)'::regprocedure);
  marker text := $m$  -- Fail closed: only a plain customer account becomes a restaurant login.$m$;
begin
  if strpos(body, marker) = 0 then raise exception 'Unknown admin_decide_restaurant_claim body'; end if;
  execute replace(body, marker, $add$  -- Same eligibility as the request (275): blocked and guest accounts never
  -- become restaurant logins, even if they changed after applying (287).
  if exists (select 1 from public.users u where u.id = v_claim.profile_id and coalesce(u.is_blocked, true))
     or exists (select 1 from auth.users a where a.id = v_claim.profile_id and coalesce(a.is_anonymous, false)) then
    raise exception 'NOT_ELIGIBLE: claimant account is blocked or a guest' using errcode = 'check_violation';
  end if;

$add$ || marker);
end $migration$;

revoke all on function public.admin_decide_restaurant_claim(uuid, boolean, text) from public, anon;
grant execute on function public.admin_decide_restaurant_claim(uuid, boolean, text) to authenticated;

do $view$
begin
  if to_regclass('public.ranking_integrity_audit') is not null then
    revoke all on public.ranking_integrity_audit from public, anon, authenticated;
    grant select on public.ranking_integrity_audit to service_role;
  end if;
end $view$;
