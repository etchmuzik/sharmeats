-- Give a physical cash hand-in or adjustment one replayable request identity.
-- The four-argument RPC remains available to older dashboards.
create table public.driver_cash_entry_receipts (
  request_id uuid primary key,
  actor_id uuid not null,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  amount_egp integer not null,
  reason text not null,
  balance_after integer
);
alter table public.driver_cash_entry_receipts enable row level security;
revoke all on table public.driver_cash_entry_receipts from public, anon, authenticated;

create function public.record_cash_entry_once(
  p_request_id uuid, p_driver_id uuid, p_amount_egp integer, p_reason text
) returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := auth.uid();
  receipt public.driver_cash_entry_receipts%rowtype;
  balance integer;
begin
  if actor is null or coalesce(public.auth_role()::text, '') not in ('admin', 'dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;

  insert into public.driver_cash_entry_receipts(request_id, actor_id, driver_id, amount_egp, reason)
  values (p_request_id, actor, p_driver_id, p_amount_egp, p_reason)
  on conflict (request_id) do nothing;
  if found then
    -- Concurrent entries for one driver must observe one another's balances.
    perform 1 from public.drivers where id = p_driver_id for no key update;
    balance := public.record_cash_handin(p_driver_id, p_amount_egp, p_reason, null);
    update public.driver_cash_entry_receipts set balance_after = balance where request_id = p_request_id;
    return balance;
  end if;

  select * into strict receipt from public.driver_cash_entry_receipts where request_id = p_request_id;
  if (receipt.actor_id, receipt.driver_id, receipt.amount_egp, receipt.reason)
     is distinct from (actor, p_driver_id, p_amount_egp, p_reason) then
    raise exception 'CASH_REQUEST_MISMATCH' using errcode = '22023';
  end if;
  return receipt.balance_after;
end;
$$;
revoke all on function public.record_cash_entry_once(uuid, uuid, integer, text) from public, anon;
grant execute on function public.record_cash_entry_once(uuid, uuid, integer, text) to authenticated;
