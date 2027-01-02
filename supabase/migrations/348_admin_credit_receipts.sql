-- A committed request UUID is its receipt. The claim, ledger, wallet and
-- notification all commit together. Keep the note and recipient out of the
-- receipt table. Never reuse the same request for a different operator or input.
set local lock_timeout = '3s';

create table if not exists private.admin_credit_receipts (
  request_id uuid primary key,
  operator_id uuid not null,
  fingerprint bytea not null,
  issued_at timestamptz not null default clock_timestamp()
);
alter table private.admin_credit_receipts enable row level security;
revoke all on private.admin_credit_receipts from public, anon, authenticated;

create or replace function public.admin_issue_credit_once(
  p_request_id uuid, p_operator_id uuid, p_user_id uuid, p_amount_egp integer,
  p_reason text, p_order_id uuid, p_note text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  receipt private.admin_credit_receipts;
  details bytea;
begin
  if actor is null or p_operator_id is distinct from actor or public.auth_role()::text is distinct from 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514';
  end if;
  if p_request_id is null then raise exception 'REQUEST_REQUIRED' using errcode = '23514'; end if;
  details := sha256(convert_to(jsonb_build_array(p_user_id, p_amount_egp, p_reason, p_order_id, p_note)::text, 'UTF8'));
  -- A concurrent submit waits here for the first transaction to commit or roll back.
  insert into private.admin_credit_receipts(request_id, operator_id, fingerprint)
    values (p_request_id, actor, details) on conflict (request_id) do nothing;
  if not found then
    select * into strict receipt from private.admin_credit_receipts where request_id = p_request_id;
    if receipt.operator_id <> actor or receipt.fingerprint <> details then
      raise exception 'REQUEST_CHANGED' using errcode = '23514';
    end if;
    return receipt.request_id;
  end if;
  if p_reason is null then raise exception 'INVALID_REASON' using errcode = '23514'; end if;
  -- Reuse all checks in 130, including the 5,000 EGP cap, and the locked
  -- recipient and order ceiling in 261. A rejection also rolls back the claim.
  perform public.admin_issue_credit(p_user_id, p_amount_egp, p_reason, p_order_id, p_note);
  return p_request_id;
end $$;

revoke all on function public.admin_issue_credit(uuid,integer,text,uuid,text) from public, anon, authenticated;
revoke all on function public.admin_issue_credit_once(uuid,uuid,uuid,integer,text,uuid,text) from public, anon;
grant execute on function public.admin_issue_credit_once(uuid,uuid,uuid,integer,text,uuid,text) to authenticated;
notify pgrst, 'reload schema';
