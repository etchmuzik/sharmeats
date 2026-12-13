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
  marker text := $m$  if v_role is distinct from 'customer' then$m$;
begin
  -- Production strips comments, so match the executable eligibility guard exactly once.
  if array_length(string_to_array(body, marker), 1) is distinct from 2 then raise exception 'Unknown admin_decide_restaurant_claim body'; end if;
  execute replace(body, marker, $add$  -- Same eligibility as the request (275): blocked and guest accounts never
  -- become restaurant logins, even if they changed after applying (287).
  if not exists (select from public.users u join auth.users a on a.id=u.id
                 where u.id=v_claim.profile_id and u.is_blocked is false and a.is_anonymous is false
                   and a.email_confirmed_at is not null and nullif(btrim(a.email),'') is not null
                   and a.deleted_at is null and (a.banned_until is null or a.banned_until <= now())
                 for update of u) then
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
