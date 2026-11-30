-- B_capability_vocabulary_add.sql
-- Draft migration. The number is assigned when it is applied (read the highest
-- NNN off disk with the CLAUDE.md sed command first). No BEGIN/COMMIT here:
-- apply_migration wraps the file in a transaction.
--
-- WHAT
--   Adds 8 grantable ops capability keys to the platform-capability vocabulary:
--     view_orders, dispatch_orders, handle_support, issue_credits,
--     review_onboarding, manage_catalog, manage_finance, view_analytics
--   This is additive only. All 10 existing keys stay, including the 5 that
--   have never been granted (compliance_evidence_manager,
--   product_compliance_reviewer, pharmacy_support, delivery_compliance,
--   delivery_finance). Nothing reads the new keys yet, so no caller's
--   behaviour changes. An owner can grant them from now on.
--
-- WHERE THE VOCABULARY LIVES (scanned in live prod on 2026-11-29)
--   1. CHECK private.platform_operator_capabilities_capability_chk
--      This is recreated with the SAME name. The table holds 1 row.
--   2. public.grant_platform_capability(uuid, text, text, timestamptz)
--      Its INVALID_CAPABILITY whitelist is the only multi-key literal in any
--      public/private function. The body below is the LIVE prod body
--      (prosrc md5 0c90823ccc92c808417aa76bdec43ae2), changed only at the end
--      of that literal (the 8 keys are appended). The signature, attributes,
--      search_path and ACL are unchanged.
--   These are NOT touched because they carry no whitelist:
--   revoke_platform_capability, assert_platform_capability,
--   has_platform_capability, i_have_platform_capability and
--   expire_platform_capabilities. RPCs and policies that test one fixed key
--   (the delivery_* and vertical RPCs, plus 4 RLS policies) are also not touched.
--
-- GRANTS
--   CREATE OR REPLACE keeps the existing ACL
--   {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}.
--   House rule 3 is re-asserted with REVOKE ... FROM PUBLIC, anon, which is a
--   no-op against that ACL. No GRANT is issued, so nothing is re-granted.
--
-- ORDER
--   Independent of A and C1 (neither touches grant_platform_capability or this
--   CHECK). MUST be applied BEFORE C2: C2 raises PRECONDITION_FAILED unless this
--   CHECK already accepts the 8 ops keys.
--
-- SIDE EFFECTS
--   The ALTER TABLE and CREATE FUNCTION fire the pgrst_ddl_watch event trigger
--   (NOTIFY pgrst, 'reload schema'), so PostgREST reloads its schema cache once
--   at commit. Nothing else leaves the transaction.
--
-- NOT CHANGED HERE (deferred to the round that adds MFA to this grant path)
--   A NULL p_capability skips the whitelist (NULL NOT IN (...) is NULL) and is
--   refused only by the column's NOT NULL (23502). The 'p_capability is null or'
--   arm, the MFA check and the ops-key target-role guard belong to that round.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Drift guard (house rule 2). Refuse to run if either object differs from
--    the live definition this file was built from. A stale copy would
--    otherwise silently revert a later change.
-- ---------------------------------------------------------------------------
do $guard$
declare
  v_n   int;
  v_src text;
  v_def text;
  v_chk text;
begin
  select count(*) into v_n
    from pg_proc p
   where p.proname = 'grant_platform_capability';
  if v_n <> 1 then
    raise exception 'PRECONDITION_FAILED: expected exactly 1 grant_platform_capability overload, found %', v_n;
  end if;

  select md5(prosrc) into v_src
    from pg_proc
   where oid = 'public.grant_platform_capability(uuid,text,text,timestamptz)'::regprocedure;
  if v_src is distinct from '0c90823ccc92c808417aa76bdec43ae2' then
    raise exception 'PRECONDITION_FAILED: grant_platform_capability body drifted from the captured live body (md5 %). Rebuild this migration from pg_get_functiondef.', v_src;
  end if;

  -- The body hash cannot see header-only changes (ALTER FUNCTION ... SET
  -- search_path / STABLE / STRICT / COST), yet CREATE OR REPLACE below rewrites
  -- the whole header. Pin the full definition too, so a header patch made in
  -- prod after this file was built aborts the apply instead of being reverted.
  select md5(pg_get_functiondef('public.grant_platform_capability(uuid,text,text,timestamptz)'::regprocedure))
    into v_def;
  if v_def is distinct from '036e0bbb146f89cdae70488b81026166' then
    raise exception 'PRECONDITION_FAILED: grant_platform_capability header/attributes drifted from the captured live definition (functiondef md5 %). Rebuild this migration from pg_get_functiondef.', v_def;
  end if;

  select md5(pg_get_constraintdef(c.oid)) into v_chk
    from pg_constraint c
   where c.conrelid = 'private.platform_operator_capabilities'::regclass
     and c.conname  = 'platform_operator_capabilities_capability_chk';
  if v_chk is distinct from '668bd6725c0f7d844a454ccee75b5b87' then
    raise exception 'PRECONDITION_FAILED: platform_operator_capabilities_capability_chk drifted from the captured 10-key definition (md5 %).', v_chk;
  end if;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. Table CHECK: the 10 existing keys in their existing order, then the 8 new
--    keys. One ALTER drops and re-adds the constraint under the same name. It
--    is validated immediately; the table holds 1 row (expansion_launch_manager).
-- ---------------------------------------------------------------------------
alter table private.platform_operator_capabilities
  drop constraint platform_operator_capabilities_capability_chk,
  add  constraint platform_operator_capabilities_capability_chk
       check (capability in (
         'expansion_launch_manager', 'compliance_evidence_manager',
         'product_compliance_reviewer', 'pharmacy_support',
         'delivery_access', 'delivery_compliance', 'delivery_config',
         'delivery_dispatch', 'delivery_support', 'delivery_finance',
         -- ops capabilities, added by this migration
         'view_orders', 'dispatch_orders', 'handle_support',
         'issue_credits', 'review_onboarding', 'manage_catalog',
         'manage_finance', 'view_analytics'
       ));

-- ---------------------------------------------------------------------------
-- 2. grant_platform_capability. This is the live body with an identical
--    signature (house rule 1), so it stays one overload. The only change is in
--    the INVALID_CAPABILITY whitelist:
--      before: ...'delivery_dispatch','delivery_support','delivery_finance') then
--      after:  ...'delivery_dispatch','delivery_support','delivery_finance',
--                 'view_orders','dispatch_orders','handle_support',
--                 'issue_credits','review_onboarding','manage_catalog',
--                 'manage_finance','view_analytics') then
--    Expected after apply: md5(prosrc) = 467a5c7aac8dc6e6623ab53e44b1ea1d.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.grant_platform_capability(p_user_id uuid, p_capability text, p_reason text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare v_actor uuid := auth.uid(); v_id uuid; v_old uuid;
begin
  if v_actor is null then raise exception 'AUTH_REQUIRED' using errcode='check_violation'; end if;
  if not public.is_platform_owner(v_actor) then
    raise exception 'NOT_PLATFORM_OWNER' using errcode='check_violation';
  end if;
  -- CANONICAL LOCK ORDER (mig 162), and the order matters more than it looks.
  --
  -- A privileged action by user B takes cap:<B>:<cap> and THEN B's users row.
  -- So every path must take the cap advisory before ANY users row -- including
  -- the actor's. An owner SELF-granting (actor == target) is the case that
  -- exposes it: locking the owner row first and only then the cap advisory
  -- inverts the pair against B's own privileged action and deadlocks.
  --
  -- 1. TARGET cap advisory first, always.
  perform pg_advisory_xact_lock(
    hashtextextended('cap:' || p_user_id::text || ':' || p_capability, 0));

  -- 2. Then the users rows, in a stable id order so two concurrent grants
  --    involving the same two identities cannot deadlock either.
  -- OWNER ROW FIRST (mig 166): is_platform_owner() reads unlocked, so a
  -- concurrent offboard could commit between that read and this mutation.
  -- Locking the ownership row makes offboarding wait. Canonical order is
  -- owner row -> users rows, matching offboard_platform_owner().
  perform public.assert_platform_owner_locked(v_actor);
  perform 1 from public.users
   where id in (v_actor, p_user_id) order by id for update;

  -- 3. Re-check BOTH identities under the locks. platform_owner is not a
  --    capability, so the owner is verified by re-reading ownership here rather
  --    than via a cap advisory.
  if not exists (select 1 from public.users
                  where id = v_actor and not coalesce(is_blocked,false))
     or not public.is_platform_owner(v_actor) then
    raise exception 'NOT_PLATFORM_OWNER' using errcode='check_violation';
  end if;
  -- The TARGET must be a live, unblocked identity: granting operator authority
  -- to a blocked or non-existent uuid created a dormant row that would activate
  -- the moment that uuid became real. Locks are already held, so the helper is
  -- called WITHOUT a capability (it must not re-take the advisory out of order).
  perform public.assert_live_grant_target(p_user_id);
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'REASON_REQUIRED' using errcode='check_violation';
  end if;
  if p_capability not in ('expansion_launch_manager','compliance_evidence_manager',
                          'product_compliance_reviewer','pharmacy_support',
                          'delivery_access','delivery_compliance','delivery_config',
                          'delivery_dispatch','delivery_support','delivery_finance',
                          'view_orders','dispatch_orders','handle_support',
                          'issue_credits','review_onboarding','manage_catalog',
                          'manage_finance','view_analytics') then
    raise exception 'INVALID_CAPABILITY' using errcode='check_violation';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('cap:' || p_user_id::text || ':' || p_capability, 0));

  -- Close any live generation AND record it. The previous draft closed the row
  -- silently, so a regrant erased the fact that an earlier generation had been
  -- superseded.
  update private.platform_operator_capabilities
     set status='revoked', revoked_at=now()
   where user_id=p_user_id and capability=p_capability and status='active'
  returning id into v_old;

  if v_old is not null then
    insert into private.platform_operator_capability_events
      (capability_grant_id, action, actor_user_id, reason)
    values (v_old, 'revoked', v_actor, 'superseded by regrant: ' || btrim(p_reason));
  end if;

  insert into private.platform_operator_capabilities
    (user_id, capability, granted_by, expires_at, reason)
  values (p_user_id, p_capability, v_actor, p_expires_at, btrim(p_reason))
  returning id into v_id;

  insert into private.platform_operator_capability_events
    (capability_grant_id, action, actor_user_id, reason)
  values (v_id, 'granted', v_actor, btrim(p_reason));

  return v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. House rule 3, re-asserted. This is a no-op against the live ACL. No GRANT
--    is issued: CREATE OR REPLACE kept authenticated and service_role EXECUTE.
-- ---------------------------------------------------------------------------
revoke all on function public.grant_platform_capability(uuid, text, text, timestamptz) from public, anon;
