-- 301_restaurant_claims_rls_initplan.sql
--
-- Clear the performance advisor's auth_rls_initplan warning on
-- public.restaurant_claims (policy restaurant_claims_read, added in 273).
--
-- The policy called auth.uid() and public.auth_role() bare, so Postgres
-- re-evaluated both for every row it scanned. Wrapping each in a scalar
-- sub-select lets the planner evaluate them once per statement, the same
-- pattern 089 and 198 used for the other tables. Both functions are STABLE,
-- so who can read which claim does not change: a signed-in user still sees
-- only their own claims, and an admin still sees all of them.
--
-- ALTER POLICY keeps the policy in place throughout (no drop/create window).

alter policy restaurant_claims_read on public.restaurant_claims
  using (
    profile_id = (select auth.uid())
    or coalesce((select public.auth_role())::text, '') = 'admin'
  );
