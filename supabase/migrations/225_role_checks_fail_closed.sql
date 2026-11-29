-- A_role_checks_fail_closed.sql  (DRAFT — the migration number is assigned at
-- apply time from the highest NNN_ on disk; see CLAUDE.md. No BEGIN/COMMIT:
-- apply_migration wraps this file in its own transaction.)
--
-- House rule 4: role checks must fail CLOSED. public.auth_role() is
--   select role from public.users where id = auth.uid()
-- so it returns NULL for any JWT whose subject has no public.users row (and
-- for any context with no JWT subject at all). PL/pgSQL treats a NULL IF
-- condition as false, so a NEGATED role guard (`<>`, `not in`, `not (...)`)
-- silently skips its RAISE when the role is NULL.
--
-- Scan of the live database (2026-11-29, read-only): every function in
-- schemas public + private (1013 functions, 0 BEGIN ATOMIC bodies) and every
-- row of pg_policies (113) was checked for auth_role() / users.role /
-- v_role comparisons. Exactly TWO fail open, and this migration fixes only
-- those two lines:
--
--   public.record_cash_handin(uuid, integer, text, text)
--     live:  if (select public.auth_role()) not in ('admin','dispatcher') then
--     fixed: if coalesce((select public.auth_role())::text, '') not in ('admin','dispatcher') then
--
--   public.restaurant_scorecard(uuid, integer)
--     live:  if not (public.auth_role() = 'admin' or public.is_merchant_staff(p_restaurant_id)) then
--     fixed: if not (coalesce(public.auth_role()::text, '') = 'admin' or public.is_merchant_staff(p_restaurant_id)) then
--
-- Everything else already fails closed: it either coalesces, uses IS DISTINCT
-- FROM, or is a POSITIVE grant (`= 'admin'`, `in (...)`, `= ANY(...)`, a
-- positive IF/ELSIF chain whose ELSE raises, or an RLS OR-branch, where NULL
-- means "row not visible"). No policy fails open, so no policy is altered.
--
-- Both bodies below are the LIVE prod bodies (pg_get_functiondef, 2026-11-29)
-- with exactly one line changed each (house rule 2). Argument lists, defaults,
-- return types, volatility, SECURITY DEFINER and the pinned search_path are
-- identical (house rule 1), so CREATE OR REPLACE keeps the same OID, ACL and
-- COMMENT, and there is still exactly ONE overload of each.
--   live prosrc md5:   record_cash_handin   dc0764693cd24a97655b77eca71958e9
--                      restaurant_scorecard 6eb83255002937fec2e0a186c6686405
--   fixed prosrc md5:  record_cash_handin   cd8ec09f0efe2dee10ca3904f28d23cc
--                      restaurant_scorecard e873f21acd78f445670a40c980b71dcc
--
-- Behaviour change (intended, fail closed): a caller whose auth_role() is NULL
-- is now refused by both functions. For record_cash_handin that is only a JWT
-- subject with no public.users row (a NULL auth.uid() was already refused with
-- AUTH_REQUIRED). For restaurant_scorecard it ALSO includes a context with no
-- JWT subject (service_role / postgres), which previously passed through the
-- NULL. No such caller exists: the only clients are merchant-web
-- ScorecardCard.tsx (signed-in merchant) and all_restaurant_scorecards (admin,
-- already coalesced); no edge function, cron job, policy or other SQL calls it.
-- Admin, dispatcher, merchant-staff and customer results are unchanged.
--
-- Interaction with the DEFERRED 20260815044226_enforce_admin_mfa_authority
-- (on disk, not applied in prod): its DO block rewrites these same two lines
-- with the identical replacement text and RAISES if it cannot find the legacy
-- line exactly once. So:
--   * a run of 20260815044226 AFTER this migration used to abort. That block
--     was amended in the same change to skip a body that already carries the
--     fixed line exactly once (and still aborts on any other body).
--   * a replay that runs 20260815044226 BEFORE this file (plain lexical order
--     puts 2026... ahead of 202_..224_) patches first; the precondition below
--     accepts that body, and this file then rewrites the identical logic.

-- ---------------------------------------------------------------------------
-- Precondition: one overload each, and the deployed LOGIC is the logic this
-- file was drafted from (house rule 2: never overwrite later hardening).
--
-- The check is a fingerprint of the body with the guard line normalised to the
-- legacy form, `--` comments removed and all whitespace removed. It is equal
-- for the live prod body (md5 dc0764.. / 6eb832..), the fixed body below, the
-- more verbosely commented bodies a fresh replay of 077 / 104 produces, and
-- those bodies after 20260815044226 has patched them. So it is replay-safe,
-- and still aborts on ANY change to the logic since drafting. If it fires,
-- rebuild this file from pg_get_functiondef instead of overwriting.
--   fingerprint record_cash_handin   cf8100f4109d207dfbc40e6ca73337b8
--   fingerprint restaurant_scorecard b0a4fc21efacc05d517b561acab156a4
-- ---------------------------------------------------------------------------
do $pre$
declare
  r     record;
  v_n   int;
  v_fp  text;
begin
  for r in
    select * from (values
      ('record_cash_handin',
       'public.record_cash_handin(uuid, integer, text, text)',
       $o$if (select public.auth_role()) not in ('admin','dispatcher') then$o$,
       $n$if coalesce((select public.auth_role())::text, '') not in ('admin','dispatcher') then$n$,
       'cf8100f4109d207dfbc40e6ca73337b8'),
      ('restaurant_scorecard',
       'public.restaurant_scorecard(uuid, integer)',
       $o$if not (public.auth_role() = 'admin' or public.is_merchant_staff(p_restaurant_id)) then$o$,
       $n$if not (coalesce(public.auth_role()::text, '') = 'admin' or public.is_merchant_staff(p_restaurant_id)) then$n$,
       'b0a4fc21efacc05d517b561acab156a4')
    ) as t(name, sig, old_line, new_line, fingerprint)
  loop
    select count(*) into v_n
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = r.name;
    if v_n <> 1 then
      raise exception 'A_role_checks_fail_closed: expected 1 overload of public.%, found %', r.name, v_n;
    end if;

    select md5(regexp_replace(regexp_replace(
             replace(prosrc, r.new_line, r.old_line),
             '--[^' || chr(10) || ']*', '', 'g'),
             '[[:space:]]+', '', 'g'))
      into v_fp
      from pg_proc where oid = r.sig::regprocedure;
    if v_fp is distinct from r.fingerprint then
      raise exception 'A_role_checks_fail_closed: deployed logic of public.% changed since drafting (fingerprint %); rebuild from pg_get_functiondef', r.name, v_fp;
    end if;
  end loop;
end
$pre$;

-- ---------------------------------------------------------------------------
-- record_cash_handin: live body, one line changed (the NOT_AUTHORIZED guard).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_cash_handin(p_driver_id uuid, p_amount_egp integer, p_reason text DEFAULT 'hand_in'::text, p_note text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_actor uuid := auth.uid(); v_balance int;
begin
  if v_actor is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if coalesce((select public.auth_role())::text, '') not in ('admin','dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if p_reason not in ('hand_in','adjustment','write_off') then
    raise exception 'INVALID_REASON' using errcode = 'check_violation';
  end if;
  if p_amount_egp is null or p_amount_egp = 0 then
    raise exception 'INVALID_AMOUNT' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.drivers where id = p_driver_id) then
    raise exception 'DRIVER_NOT_FOUND' using errcode = 'check_violation';
  end if;

  insert into public.driver_cash_ledger (driver_id, delta_egp, reason, note, actor_id)
  values (
    p_driver_id,
    case when p_reason = 'adjustment' then p_amount_egp else -abs(p_amount_egp) end,
    p_reason, nullif(btrim(coalesce(p_note,'')), ''), v_actor
  );

  select coalesce(sum(delta_egp),0)::int into v_balance
    from public.driver_cash_ledger where driver_id = p_driver_id;
  return v_balance;
end;
$function$;

-- ---------------------------------------------------------------------------
-- restaurant_scorecard: live body, one line changed (the NOT_AUTHORIZED guard).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restaurant_scorecard(p_restaurant_id uuid, p_days integer DEFAULT 30)
 RETURNS TABLE(restaurant_id uuid, window_days integer, orders integer, accepted integer, rejected integer, cancelled integer, delivered integer, acceptance_rate numeric, reject_rate numeric, cancel_rate numeric, on_time_rate numeric, avg_prep_minutes numeric, avg_food_rating numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_since timestamptz := now() - make_interval(days => greatest(1, coalesce(p_days,30)));
begin
  if not (coalesce(public.auth_role()::text, '') = 'admin' or public.is_merchant_staff(p_restaurant_id)) then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;

  return query
  with o as (
    select * from public.orders
     where orders.restaurant_id = p_restaurant_id and placed_at >= v_since
  ),
  ev as (
    select e.order_id,
           min(e.created_at) filter (where e.status = 'accepted') as accepted_at,
           min(e.created_at) filter (where e.status = 'ready')    as ready_at
      from public.order_status_events e
      join o on o.id = e.order_id
     group by e.order_id
  )
  select
    p_restaurant_id,
    greatest(1, coalesce(p_days,30)),
    count(*)::int,
    count(*) filter (where o.status not in ('placed','rejected'))::int,
    count(*) filter (where o.status = 'rejected')::int,
    count(*) filter (where o.status = 'cancelled')::int,
    count(*) filter (where o.status = 'delivered')::int,
    round(
      count(*) filter (where o.status not in ('placed','rejected'))::numeric
      / nullif(count(*) filter (where o.status not in ('placed','rejected'))
               + count(*) filter (where o.status = 'rejected'), 0), 3),
    round(count(*) filter (where o.status = 'rejected')::numeric / nullif(count(*),0), 3),
    round(count(*) filter (where o.status = 'cancelled')::numeric / nullif(count(*),0), 3),
    round(
      count(*) filter (where o.status = 'delivered' and o.delivered_at is not null and o.delivered_at <= o.eta_at)::numeric
      / nullif(count(*) filter (where o.status = 'delivered'),0), 3),
    round(avg(extract(epoch from (ev.ready_at - ev.accepted_at)) / 60.0)
          filter (where ev.ready_at is not null and ev.accepted_at is not null), 1),
    round(avg(o.rating_food) filter (where o.rating_food is not null), 2)
  from o
  left join ev on ev.order_id = o.id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- House rule 3: re-assert the grant surface. CREATE OR REPLACE already keeps
-- the ACL; this restates the live grantees exactly (postgres owner,
-- authenticated, service_role) and makes sure PUBLIC and anon cannot execute.
-- ---------------------------------------------------------------------------
revoke all on function public.record_cash_handin(uuid, integer, text, text) from public, anon;
grant execute on function public.record_cash_handin(uuid, integer, text, text) to authenticated, service_role;

revoke all on function public.restaurant_scorecard(uuid, integer) from public, anon;
grant execute on function public.restaurant_scorecard(uuid, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Postcondition, inside the same apply transaction: one overload each, the
-- fixed body is in place, and neither PUBLIC nor anon can execute.
-- ---------------------------------------------------------------------------
do $post$
declare
  v_fn  regprocedure;
  v_md5 text;
  v_n   int;
begin
  foreach v_fn in array array[
    'public.record_cash_handin(uuid, integer, text, text)'::regprocedure,
    'public.restaurant_scorecard(uuid, integer)'::regprocedure
  ] loop
    select count(*) into v_n
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = (select proname from pg_proc where oid = v_fn);
    if v_n <> 1 then
      raise exception 'A_role_checks_fail_closed: % now has % overloads (house rule 1)', v_fn, v_n;
    end if;
    if has_function_privilege('public', v_fn, 'execute')
       or has_function_privilege('anon', v_fn, 'execute') then
      raise exception 'A_role_checks_fail_closed: PUBLIC or anon can execute % (house rule 3)', v_fn;
    end if;
    if not has_function_privilege('authenticated', v_fn, 'execute')
       or not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception 'A_role_checks_fail_closed: lost a live grantee on %', v_fn;
    end if;
  end loop;

  select md5(prosrc) into v_md5
    from pg_proc where oid = 'public.record_cash_handin(uuid, integer, text, text)'::regprocedure;
  if v_md5 <> 'cd8ec09f0efe2dee10ca3904f28d23cc' then
    raise exception 'A_role_checks_fail_closed: record_cash_handin body is not the fixed body (md5 %)', v_md5;
  end if;
  select md5(prosrc) into v_md5
    from pg_proc where oid = 'public.restaurant_scorecard(uuid, integer)'::regprocedure;
  if v_md5 <> 'e873f21acd78f445670a40c980b71dcc' then
    raise exception 'A_role_checks_fail_closed: restaurant_scorecard body is not the fixed body (md5 %)', v_md5;
  end if;
end
$post$;
