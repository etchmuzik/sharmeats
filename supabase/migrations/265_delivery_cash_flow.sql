-- Driver custody moves only on a signed cash-ledger entry. Card sales, restaurant
-- commissions and bank settlements have their own sources and never alter custody.
alter table public.driver_cash_ledger
  drop constraint driver_cash_ledger_reason_check,
  add constraint driver_cash_ledger_reason_check
    check (reason in ('cod_collected','hand_in','cash_refund','adjustment','write_off')),
  add column cash_refund_reference text,
  add constraint driver_cash_refund_receipt_check check (
    reason <> 'cash_refund' or
    (delta_egp < 0 and cash_refund_reference is not null and length(cash_refund_reference) between 1 and 120)
  );
create unique index driver_cash_refund_receipt_idx
  on public.driver_cash_ledger (ref_order_id, cash_refund_reference) where reason = 'cash_refund';

-- Documents a physical return from driver-held cash. Credit grants, provider
-- card refunds and proposed refunds must never create a cash movement.
create function public.record_driver_cash_refund(p_order_id uuid, p_amount_egp integer, p_receipt text)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  collection public.driver_cash_ledger;
  previous public.driver_cash_ledger;
  remaining bigint;
  receipt text := nullif(btrim(p_receipt), '');
  entry_id uuid;
begin
  perform private.require_delivery_admin();
  if receipt is null or length(receipt) > 120 or p_amount_egp is null or p_amount_egp <= 0 then
    raise exception 'POSITIVE_AMOUNT_AND_RECEIPT_REQUIRED' using errcode = '22023';
  end if;
  -- All returns for this order serialize on its unique original collection.
  select * into collection from public.driver_cash_ledger
    where ref_order_id = p_order_id and reason = 'cod_collected' for update;
  if not found then raise exception 'NO_CASH_COLLECTION' using errcode = '22023'; end if;
  select * into previous from public.driver_cash_ledger where ref_order_id = p_order_id
    and reason = 'cash_refund' and cash_refund_reference = receipt;
  if found then
    if previous.delta_egp <> -p_amount_egp then
      raise exception 'CASH_REFUND_RECEIPT_MISMATCH' using errcode = '22023';
    end if;
    return previous.id;
  end if;
  select collection.delta_egp + coalesce(sum(delta_egp),0) into remaining
    from public.driver_cash_ledger where ref_order_id = p_order_id and reason = 'cash_refund';
  if p_amount_egp > remaining then raise exception 'EXCEEDS_CASH_COLLECTED' using errcode = '22023'; end if;
  insert into public.driver_cash_ledger(driver_id, ref_order_id, reason, delta_egp, cash_refund_reference, actor_id)
    values (collection.driver_id, p_order_id, 'cash_refund', -p_amount_egp, receipt, auth.uid())
    returning id into entry_id;
  return entry_id;
end;
$$;
revoke all on function public.record_driver_cash_refund(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.record_driver_cash_refund(uuid,integer,text) to authenticated;

-- A write-off lowers the balance but proves no physical hand-in.
create or replace view public.driver_cash_balance with (security_invoker = true) as
  select d.id as driver_id, d.name as driver_name, coalesce(sum(l.delta_egp),0)::int as balance_egp,
    coalesce(sum(l.delta_egp) filter (where l.reason = 'cod_collected'),0)::int as lifetime_collected_egp,
    coalesce(-sum(l.delta_egp) filter (where l.reason = 'hand_in'),0)::int as lifetime_handed_in_egp,
    max(l.created_at) filter (where l.reason = 'hand_in') as last_handin_at
  from public.drivers d left join public.driver_cash_ledger l on l.driver_id = d.id
  group by d.id, d.name;

-- NULL filters mean all; zero UUID selects the unattributed bucket. A company
-- change transfers the driver's existing custody at that instant. Both legs
-- identify the effective membership record and cancel in the overall balance.
-- Commercial events use the company at delivery or at the actual payout.
create function public.delivery_cash_report(
  p_start timestamptz, p_end timestamptz, p_company_id uuid default null, p_driver_id uuid default null,
  p_entries text default 'period', p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  result jsonb;
  no_id constant uuid := '00000000-0000-0000-0000-000000000000';
begin
  perform private.require_delivery_admin();
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_start >= p_end or p_entries is null or p_entries not in ('period','opening')
    or p_offset is null or p_offset < 0 then
    raise exception 'INVALID_CASH_REPORT_RANGE' using errcode = '22023';
  end if;
  with memberships as (
    select h.*, lag(h.company_id) over (partition by h.driver_id order by h.effective_at) as old_company
    from public.driver_company_history h where h.effective_at < p_end
      and (p_driver_id is null or h.driver_id = p_driver_id)
  ), transfers as (
    select m.*, (select sum(l.delta_egp) from public.driver_cash_ledger l where l.driver_id = m.driver_id
      and l.created_at < m.effective_at) as balance from memberships m where m.old_company is distinct from m.company_id
  ), events(source_id, occurred_at, kind, amount_egp, custody, order_id, driver_id, company_id, reference) as (
    select l.id, l.created_at, l.reason, l.delta_egp, true, l.ref_order_id, l.driver_id,
      private.driver_company_at(l.driver_id,l.created_at), coalesce(l.cash_refund_reference,l.note)
    from public.driver_cash_ledger l where l.created_at < p_end and (p_driver_id is null or l.driver_id = p_driver_id)
    union all
    select t.driver_id, t.effective_at, leg.kind, leg.delta, true, null, t.driver_id, leg.company_id, null
    from transfers t cross join lateral (values
      ('company_transfer_out',t.old_company,-t.balance),('company_transfer_in',t.company_id,t.balance)
    ) leg(kind,company_id,delta) where t.balance <> 0
    union all
    select o.id,t.occurred_at,'prepaid_sale',o.total_egp,false,o.id,t.driver_id,t.company_id,null
    from private.delivery_order_outcomes t join public.orders o on o.id = t.order_id
    where t.terminal_status = 'delivered' and t.occurred_at >= p_start and t.occurred_at < p_end
      and o.payment_method = 'card' and o.payment_status in ('paid','refunded')
      and not exists (select 1 from public.payment_reconciliation_exclusions x where x.order_id = o.id)
    union all
    select f.order_id,f.delivered_at,'commission',f.commission_egp,false,f.order_id,t.driver_id,t.company_id,null
    from public.order_financials f left join private.delivery_order_outcomes t on t.order_id = f.order_id
    where f.delivered_at >= p_start and f.delivered_at < p_end
      and not exists (select 1 from public.payment_reconciliation_exclusions x where x.order_id = f.order_id)
    union all
    select s.id, s.paid_at, 'driver_payout', s.net_payable_egp, false, null, s.driver_id,
      private.driver_company_at(s.driver_id,s.paid_at), s.paid_reference
    from public.driver_settlements s where s.status = 'paid' and s.net_payable_egp > 0
      and s.paid_at >= p_start and s.paid_at < p_end
    union all
    select s.id, s.paid_at, 'merchant_payout', s.net_payable_egp, false, null, null, null, s.paid_reference
    from public.restaurant_settlements s where s.status = 'paid' and s.net_payable_egp > 0
      and s.paid_at >= p_start and s.paid_at < p_end
  ), selected as materialized (
    select * from events
    where (p_company_id is null or coalesce(company_id,no_id) = p_company_id)
      and (p_driver_id is null or coalesce(driver_id,no_id) = p_driver_id)
  ), grouped as (
    select grouping(company_id,driver_id) as level, company_id, driver_id,
      coalesce(sum(amount_egp) filter (where custody and occurred_at < p_start),0) as opening,
      coalesce(sum(amount_egp) filter (where kind='cod_collected' and occurred_at >= p_start),0) as collected,
      coalesce(-sum(amount_egp) filter (where kind='hand_in' and occurred_at >= p_start),0) as handed_in,
      coalesce(-sum(amount_egp) filter (where kind='cash_refund' and occurred_at >= p_start),0) as refunded,
      coalesce(sum(amount_egp) filter (where kind in ('adjustment','write_off') and occurred_at >= p_start),0) as adjusted,
      coalesce(sum(amount_egp) filter (where kind in ('company_transfer_in','company_transfer_out') and occurred_at >= p_start),0) as transferred,
      coalesce(sum(amount_egp) filter (where custody),0) as closing,
      coalesce(sum(amount_egp) filter (where kind='prepaid_sale'),0) as prepaid,
      coalesce(sum(amount_egp) filter (where kind='commission'),0) as commission,
      coalesce(sum(amount_egp) filter (where kind='driver_payout'),0) as driver_payout,
      coalesce(sum(amount_egp) filter (where kind='merchant_payout'),0) as merchant_payout
    from selected group by grouping sets ((),(company_id),(company_id,driver_id))
  ), summaries as (
    select g.*, c.name as company_name, d.name as driver_name from grouped g
    left join public.delivery_companies c on c.id = g.company_id left join public.drivers d on d.id = g.driver_id
  ), page as materialized (
    select * from selected where case when p_entries = 'opening' then occurred_at < p_start else occurred_at >= p_start end
    order by occurred_at desc, kind, source_id limit 51 offset p_offset
  ), detail as (
    select e.*, o.short_code as order_code, o.total_egp as order_total, o.status as order_status,
      d.name as driver_name, c.name as company_name,
      case when e.kind='cod_collected' then e.amount_egp + coalesce((
        select sum(r.delta_egp) from public.driver_cash_ledger r
        where r.ref_order_id=e.order_id and r.reason='cash_refund'),0) end as refundable_now
    from page e left join public.orders o on o.id=e.order_id
    left join public.drivers d on d.id=e.driver_id left join public.delivery_companies c on c.id=e.company_id
    order by e.occurred_at desc, e.kind, e.source_id limit 50
  )
  select jsonb_build_object(
    'total',(select to_jsonb(s)-'level' from summaries s where level=3),
    'companies',coalesce((select jsonb_agg(to_jsonb(s)-'level' order by company_name nulls last,company_id) from summaries s where level=1),'[]'::jsonb),
    'drivers',coalesce((select jsonb_agg(to_jsonb(s)-'level' order by company_name nulls last,driver_name nulls last,company_id,driver_id) from summaries s where level=0),'[]'::jsonb),
    'entries',coalesce((select jsonb_agg(to_jsonb(d) order by occurred_at desc,kind,source_id) from detail d),'[]'::jsonb),
    'has_more',(select count(*)>50 from page)
  ) into result;
  return result;
end;
$$;
revoke all on function public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer) to authenticated;
