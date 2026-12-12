-- 268_cash_adjustments_admin_only.sql
--
-- Driver cash debt could be wiped out by any dispatcher: record_cash_handin
-- (and record_cash_entry_once, which calls it) accepted 'adjustment' and
-- 'write_off' entries of any size from role dispatcher, with no two-step
-- sign-in. A hand-in also had no upper bound, so a "hand-in" larger than the
-- driver's balance did the same job as a write-off.
--
-- Now:
--   * adjustment and write_off need private.require_delivery_admin()
--     (admin + verified factor + aal2 + manage_operations), the same bar
--     mig 265 set for recording a cash refund.
--   * hand_in stays open to dispatchers, but cannot exceed what the driver
--     currently holds.
--
-- Body: the live prod body (prosrc md5 cd8ec09f0efe2dee10ca3904f28d23cc,
-- identical to mig 225's copy, checked 2026-12-12) with only the two guards
-- added. Same signature, so no overload is created and the ACL is kept.

do $pre$
declare v_fp text;
begin
  select md5(prosrc) into v_fp from pg_proc
   where oid = 'public.record_cash_handin(uuid,integer,text,text)'::regprocedure;
  -- 225's live body, or 104's original (the isolated test harness loads 104).
  if v_fp not in ('cd8ec09f0efe2dee10ca3904f28d23cc', '8cf05bc4e7c29a00a1849e53b59e6487') then
    raise exception '268: record_cash_handin changed since drafting (fingerprint %); rebuild from pg_get_functiondef', v_fp;
  end if;
end
$pre$;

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

  -- Mig 268: changing what a driver owes, other than by cash actually handed
  -- in, is an admin decision taken with two-step sign-in.
  if p_reason <> 'hand_in' then
    begin
      perform private.require_delivery_admin();
    exception when others then
      raise exception 'NOT_AUTHORIZED: cash adjustments and write-offs need an admin with two-step sign-in'
        using errcode = 'insufficient_privilege';
    end;
  end if;

  -- Mig 268: serialize entries for one driver, then refuse a hand-in larger
  -- than the cash the driver holds.
  perform 1 from public.drivers where id = p_driver_id for no key update;
  if p_reason = 'hand_in' then
    select coalesce(sum(delta_egp),0)::int into v_balance
      from public.driver_cash_ledger where driver_id = p_driver_id;
    if abs(p_amount_egp) > v_balance then
      raise exception 'HANDIN_EXCEEDS_BALANCE: driver holds % EGP', v_balance
        using errcode = 'check_violation';
    end if;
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

revoke all on function public.record_cash_handin(uuid, integer, text, text) from public, anon;
grant execute on function public.record_cash_handin(uuid, integer, text, text) to authenticated, service_role;
