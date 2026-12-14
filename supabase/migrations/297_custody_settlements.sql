-- 297. One Cairo Sunday–Saturday calendar for both UI and cron. No order,
-- ledger entry, balance or existing statement is rewritten by this migration.
-- NULL accounting_version identifies pre-cutover statements, which are read-only.
-- Never combine with the unshipped driver-to-restaurant cash handover proposal.
do $$
begin
  if to_regclass('public.restaurant_cash_payments') is not null
     or exists(select from public.driver_cash_ledger where reason not in
       ('cod_collected','hand_in','cash_refund','adjustment','write_off')) then
    raise exception 'UNREVIEWED_CUSTODY_MODEL';
  end if;
end $$;

alter table public.driver_settlements
  add column accounting_version smallint,
  add column review_required boolean,
  add column paid_amount_egp integer,
  add column opening_cash_egp integer,
  add column handed_in_egp integer,
  add column cash_refunded_egp integer,
  add column cash_adjusted_egp integer,
  add column closing_cash_egp integer,
  add constraint driver_custody_identity check (accounting_version is null or (
    accounting_version = 2 and net_payable_egp = gross_earnings_egp
    and num_nulls(review_required,paid_amount_egp,opening_cash_egp,handed_in_egp,
      cash_refunded_egp,cash_adjusted_egp,closing_cash_egp)=0
    and opening_cash_egp + cod_collected_egp - handed_in_egp - cash_refunded_egp
      + cash_adjusted_egp = closing_cash_egp
    and paid_amount_egp between 0 and abs(net_payable_egp))) not valid;
alter table public.restaurant_settlements
  add column accounting_version smallint,
  add column review_required boolean,
  add column paid_amount_egp integer,
  add column driver_cod_sales_egp integer,
  add column self_cod_sales_egp integer,
  add constraint merchant_receipt_limit check (accounting_version is null or (
    accounting_version = 2 and num_nulls(review_required,paid_amount_egp,driver_cod_sales_egp,self_cod_sales_egp)=0
    and paid_amount_egp between 0 and abs(net_payable_egp))) not valid;
comment on table public.driver_settlements is
  'V2 pays verified fees + tips + bonuses. Separately, opening + collections - receipts - refunds + adjustments = closing cash in driver custody.';
comment on table public.restaurant_settlements is
  'V2 driver-collected and card food sales accrue in full less frozen commission. Self-collected cash accrues only the funded discount less commission. Held orders require review.';

-- The existing replay-safe writer (262) delegates to the unkeyed writer (268)
-- as its owner. Require a request UUID at the client boundary.
revoke execute on function public.record_cash_handin(uuid,integer,text,text) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.record_cash_entry_once(p_request_id uuid, p_driver_id uuid, p_amount_egp integer, p_reason text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  actor uuid := auth.uid();
  receipt public.driver_cash_entry_receipts%rowtype;
  balance integer;
begin
  if actor is null or coalesce(public.auth_role()::text, '') not in ('admin', 'dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;

  if public.auth_role()='admin' then
    perform private.require_delivery_admin();
  elsif not coalesce(public.ops_can('dispatch_orders'),false) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  if p_request_id is null or p_amount_egp is null or (p_reason<>'adjustment' and p_amount_egp<=0) then
    raise exception 'INVALID_AMOUNT_OR_REQUEST' using errcode='22023';
  end if;
  insert into public.driver_cash_entry_receipts(request_id, actor_id, driver_id, amount_egp, reason)
  values (p_request_id, actor, p_driver_id, p_amount_egp, p_reason)
  on conflict (request_id) do nothing;
  if found then
    -- Concurrent entries for one driver must observe one another's balances.
    perform 1 from public.drivers where id = p_driver_id for no key update;
    balance := public.record_cash_handin(p_driver_id, p_amount_egp, p_reason, p_request_id::text);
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
$function$;

-- Keep the 202 delivery and amount checks, validate the actor on replays and
-- require an unambiguous custodian. An admin cannot turn unassigned platform
-- COD into a paid order with no ledger entry. Never revive refunded orders.
create or replace function public.mark_cod_collected(p_order_id uuid,p_amount integer)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  o public.orders;
  bonus_egp integer;
begin
  if actor is null then raise exception 'AUTH_REQUIRED' using errcode='23514'; end if;
  select * into o from public.orders where id=p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode='23514'; end if;
  if o.payment_method is distinct from 'cash_on_delivery' then raise exception 'NOT_A_COD_ORDER' using errcode='23514'; end if;
  if o.status is distinct from 'delivered' then raise exception 'COD_NOT_COLLECTABLE' using errcode='23514'; end if;
  if public.auth_role()='admin' then
    perform private.require_delivery_admin();
  elsif not exists(select from public.users u where u.id=actor and not u.is_blocked and (
    (u.role='driver' and exists(select from public.drivers where id=o.assigned_driver_id and profile_id=actor))
    or (u.role='merchant_staff' and o.fulfillment_type='self_delivery' and public.is_merchant_staff(o.restaurant_id))
  )) then
    raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
  if p_amount is not null and p_amount<>o.total_egp then
    raise exception 'COD_AMOUNT_MISMATCH' using errcode='23514'; end if;
  if o.payment_status='paid' then return; end if;
  if o.payment_status is distinct from 'pending'
    or (o.fulfillment_type='platform') is distinct from (o.assigned_driver_id is not null)
    or not exists(select from private.delivery_order_outcomes t where t.order_id=o.id
      and t.terminal_status='delivered' and t.driver_id is not distinct from o.assigned_driver_id)
    or exists(select from public.driver_cash_ledger where ref_order_id=o.id and reason='cod_collected')
    or exists(select from public.driver_earnings where order_id=o.id)
    then raise exception 'COD_CUSTODY_REVIEW_REQUIRED' using errcode='23514'; end if;
  update public.orders set payment_status='paid' where id=o.id;
  if o.assigned_driver_id is not null then
    select bonus_per_delivery_egp into bonus_egp from public.driver_loyalty where driver_id=o.assigned_driver_id;
    bonus_egp:=coalesce(bonus_egp,0);
    insert into public.driver_earnings(driver_id,order_id,delivery_fee_share,tip,bonus,cod_collected,total)
      values(o.assigned_driver_id,o.id,o.delivery_fee_egp,o.tip_egp,bonus_egp,o.total_egp,
        o.delivery_fee_egp+o.tip_egp+bonus_egp);
    insert into public.driver_cash_ledger(driver_id,delta_egp,reason,ref_order_id,actor_id)
      values(o.assigned_driver_id,o.total_egp,'cod_collected',o.id,actor);
  end if;
end $$;

-- A physical refund cannot spend cash that was already handed in. Serialize
-- with hand-ins/adjustments on the same driver, not only on the order receipt.
-- Replays check the original receipt BEFORE checking today's available balance.
create or replace function public.record_driver_cash_refund(p_order_id uuid, p_amount_egp integer, p_receipt text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  collection public.driver_cash_ledger;
  previous public.driver_cash_ledger;
  remaining bigint;
  receipt text := nullif(btrim(p_receipt), '');
  entry_id uuid;
begin
  perform private.require_delivery_admin();
  if receipt is null or receipt !~ '[^[:space:]]' or length(receipt) > 120
     or p_amount_egp is null or p_amount_egp <= 0 then
    raise exception 'POSITIVE_AMOUNT_AND_RECEIPT_REQUIRED' using errcode = '22023';
  end if;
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
  perform 1 from public.drivers where id = collection.driver_id for no key update;
  select collection.delta_egp + coalesce(sum(delta_egp),0) into remaining
    from public.driver_cash_ledger where ref_order_id = p_order_id and reason = 'cash_refund';
  if p_amount_egp > remaining then raise exception 'EXCEEDS_CASH_COLLECTED' using errcode = '22023'; end if;
  if p_amount_egp > (select sum(delta_egp) from public.driver_cash_ledger where driver_id=collection.driver_id)
    then raise exception 'EXCEEDS_DRIVER_CASH' using errcode = '22023'; end if;
  insert into public.driver_cash_ledger(driver_id, ref_order_id, reason, delta_egp, cash_refund_reference, actor_id)
    values (collection.driver_id, p_order_id, 'cash_refund', -p_amount_egp, receipt, auth.uid())
    returning id into entry_id;
  return entry_id;
end;
$$;

-- Private read model. Never multiply an order by the number of its receipts.
-- Ambiguous refund economics require review. A physical cash return alone
-- does not authorize clawing back earned wages or charging a particular party.
create view private.settlement_orders with (security_invoker=true) as
with evidence as (
  select o.id order_id, o.restaurant_id, r.merchant_type='own_brand' as own_brand,
    coalesce(t.occurred_at,o.delivered_at,f.delivered_at) delivered_at,
    case when t.order_id is not null then t.driver_id else o.assigned_driver_id end driver_id,
    t.company_id, o.fulfillment_type, o.payment_method::text payment_method,
    f.subtotal_egp, f.discount_egp, f.commission_egp, e.total earnings,
    (
      t.terminal_status='delivered' and t.occurred_at is not null
      and t.driver_id is not distinct from o.assigned_driver_id
      and o.payment_status='paid'
      and case
        when o.payment_method='cash_on_delivery' and o.fulfillment_type='platform'
          then t.driver_id is not null and c.driver_id=t.driver_id and c.delta_egp=o.total_egp
        when o.payment_method='cash_on_delivery' and o.fulfillment_type='self_delivery'
          then t.driver_id is null and c.id is null
        when o.payment_method='card'
          then c.id is null and exists (
            select from public.payment_attempts a where a.order_id=o.id and a.status='paid'
              and a.provider_txn_id=o.paymob_txn_id and a.amount_egp=o.total_egp
          )
        else false end
    ) is true as payment_verified,
    (
      f.restaurant_id=o.restaurant_id and f.payment_method=o.payment_method::text
      and f.subtotal_egp=o.subtotal_egp and f.discount_egp=coalesce(o.discount_egp,0)
      and f.commission_egp=floor(f.subtotal_egp*f.commission_pct/100)
      and (o.commission_pct_snapshot is null or f.commission_pct=o.commission_pct_snapshot)
      and not exists(select from public.driver_cash_ledger l where l.ref_order_id=o.id and l.reason='cash_refund')
      and not exists(select from public.order_refunds u where u.order_id=o.id and u.status in ('requested','succeeded'))
    ) is true as merchant_verified,
    (
      e.driver_id=t.driver_id and e.total=e.delivery_fee_share+e.tip+e.bonus
      and e.total>=0 and e.delivery_fee_share=o.delivery_fee_egp and e.tip=o.tip_egp
      and e.cod_collected=case when o.payment_method='cash_on_delivery' then o.total_egp else 0 end
    ) is true as earning_verified
  from public.orders o
    join public.restaurants r on r.id=o.restaurant_id
    left join private.delivery_order_outcomes t on t.order_id=o.id
    left join public.order_financials f on f.order_id=o.id
    left join public.driver_earnings e on e.order_id=o.id
    left join public.driver_cash_ledger c on c.ref_order_id=o.id and c.reason='cod_collected'
  where o.status='delivered'
    and not exists(select from public.payment_reconciliation_exclusions x where x.order_id=o.id)
)
select *,
  payment_verified and earning_verified as driver_ready,
  payment_verified and merchant_verified as merchant_ready,
  case when not own_brand and payment_verified and merchant_verified then
    (case when payment_method='cash_on_delivery' and fulfillment_type='self_delivery'
           then discount_egp else subtotal_egp end) - commission_egp end as merchant_due
from evidence;
revoke all on private.settlement_orders from public,anon,authenticated,service_role;

create function private.cairo_sunday(p_at timestamptz) returns date language sql stable set search_path='' as $$
  select d - extract(dow from d)::integer from (select (p_at at time zone 'Africa/Cairo')::date d) t
$$;

-- Set once at install. There were no delivered orders in the preceding week
-- or overlapping statements at cutover. Never implicitly regenerate history.
create table private.settlement_cutover (
  singleton boolean primary key default true check (singleton), first_sunday date not null
);
alter table private.settlement_cutover enable row level security;
revoke all on private.settlement_cutover from public,anon,authenticated,service_role;
insert into private.settlement_cutover(first_sunday) values (private.cairo_sunday(now()));

create function private.merchant_period(p_start date,p_end date) returns table (
  restaurant_id uuid, order_count integer, gross_sales_egp integer, cod_sales_egp integer,
  card_sales_egp integer, commission_egp integer, driver_cod_sales_egp integer, self_cod_sales_egp integer,
  net_payable_egp integer, review_required boolean
) language sql stable set search_path='' as $$
  select s.restaurant_id, count(*)::int, coalesce(sum(s.subtotal_egp),0)::int,
    coalesce(sum(s.subtotal_egp) filter(where s.payment_method='cash_on_delivery'),0)::int,
    coalesce(sum(s.subtotal_egp) filter(where s.payment_method='card'),0)::int,
    coalesce(sum(s.commission_egp) filter(where s.merchant_ready),0)::int,
    coalesce(sum(s.subtotal_egp) filter(where s.payment_method='cash_on_delivery'
      and s.fulfillment_type='platform' and s.payment_verified),0)::int,
    coalesce(sum(s.subtotal_egp) filter(where s.payment_method='cash_on_delivery'
      and s.fulfillment_type='self_delivery' and s.payment_verified),0)::int,
    coalesce(sum(s.merchant_due),0)::int, bool_or(not s.merchant_ready)
  from private.settlement_orders s
  where not s.own_brand
    and s.delivered_at >= (p_start::timestamp at time zone 'Africa/Cairo')
    and s.delivered_at < ((p_end+1)::timestamp at time zone 'Africa/Cairo')
  group by s.restaurant_id
$$;

create function private.driver_period(p_start date,p_end date) returns table (
  driver_id uuid, delivery_count integer, gross_earnings_egp integer, cod_collected_egp integer,
  opening_cash_egp integer, handed_in_egp integer, cash_refunded_egp integer, cash_adjusted_egp integer,
  closing_cash_egp integer, review_required boolean
) language sql stable set search_path='' as $$
  with bounds as (
    select (p_start::timestamp at time zone 'Africa/Cairo') a,
           ((p_end+1)::timestamp at time zone 'Africa/Cairo') b
  ), deliveries as (
    select s.driver_id, count(*)::int n,
      coalesce(sum(s.earnings) filter(where s.driver_ready),0)::int earned,
      bool_or(not s.driver_ready) as held
    from private.settlement_orders s cross join bounds
    where s.driver_id is not null and s.delivered_at>=a and s.delivered_at<b
    group by s.driver_id
  ), custody as (
    select l.driver_id,
      coalesce(sum(delta_egp) filter(where created_at<a),0)::int opening,
      coalesce(sum(delta_egp) filter(where created_at>=a and reason='cod_collected'),0)::int collected,
      coalesce(-sum(delta_egp) filter(where created_at>=a and reason='hand_in'),0)::int handed,
      coalesce(-sum(delta_egp) filter(where created_at>=a and reason='cash_refund'),0)::int refunded,
      coalesce(sum(delta_egp) filter(where created_at>=a and reason in ('adjustment','write_off')),0)::int adjusted,
      sum(delta_egp)::int closing, bool_or(created_at>=a) moved
    from public.driver_cash_ledger l cross join bounds where created_at<b group by l.driver_id
  )
  select coalesce(d.driver_id,c.driver_id),coalesce(d.n,0),coalesce(d.earned,0),coalesce(c.collected,0),
    coalesce(c.opening,0),coalesce(c.handed,0),coalesce(c.refunded,0),coalesce(c.adjusted,0),coalesce(c.closing,0),
    coalesce(d.held,false) or coalesce(c.closing,0)<0
  from deliveries d full join custody c on d.driver_id=c.driver_id where d.driver_id is not null or c.moved
$$;

create function private.build_statements(p_kind text,p_start date,p_end date) returns integer
language plpgsql set search_path='' as $$
declare affected integer;
begin
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or extract(dow from p_start)<>0 or p_end<>p_start+6 or p_end>=private.cairo_sunday(now())
    then raise exception 'COMPLETED_CAIRO_WEEK_REQUIRED' using errcode='22023'; end if;
  if not exists(select from private.settlement_cutover where p_start>=first_sunday)
    then raise exception 'LEGACY_PERIOD_REQUIRES_REVIEW' using errcode='22023'; end if;
  if p_kind='merchant' then
    insert into public.restaurant_settlements as r(restaurant_id,period_start,period_end,order_count,
      gross_sales_egp,cod_sales_egp,card_sales_egp,commission_egp,driver_cod_sales_egp,self_cod_sales_egp,
      net_payable_egp,review_required,accounting_version,paid_amount_egp)
    select restaurant_id,p_start,p_end,order_count,gross_sales_egp,cod_sales_egp,card_sales_egp,
      commission_egp,driver_cod_sales_egp,self_cod_sales_egp,net_payable_egp,review_required,2,0
    from private.merchant_period(p_start,p_end)
    on conflict (restaurant_id,period_start,period_end) do update set
      order_count=excluded.order_count,gross_sales_egp=excluded.gross_sales_egp,
      cod_sales_egp=excluded.cod_sales_egp,card_sales_egp=excluded.card_sales_egp,
      commission_egp=excluded.commission_egp,driver_cod_sales_egp=excluded.driver_cod_sales_egp,
      self_cod_sales_egp=excluded.self_cod_sales_egp,net_payable_egp=excluded.net_payable_egp,
      review_required=excluded.review_required,updated_at=now()
    where r.accounting_version=2 and r.status='draft';
  elsif p_kind='driver' then
    insert into public.driver_settlements as d(driver_id,period_start,period_end,delivery_count,
      gross_earnings_egp,cod_collected_egp,opening_cash_egp,handed_in_egp,cash_refunded_egp,
      cash_adjusted_egp,closing_cash_egp,net_payable_egp,review_required,accounting_version,paid_amount_egp)
    select driver_id,p_start,p_end,delivery_count,gross_earnings_egp,cod_collected_egp,opening_cash_egp,
      handed_in_egp,cash_refunded_egp,cash_adjusted_egp,closing_cash_egp,gross_earnings_egp,review_required,2,0
    from private.driver_period(p_start,p_end)
    on conflict (driver_id,period_start,period_end) do update set
      delivery_count=excluded.delivery_count,gross_earnings_egp=excluded.gross_earnings_egp,
      cod_collected_egp=excluded.cod_collected_egp,opening_cash_egp=excluded.opening_cash_egp,
      handed_in_egp=excluded.handed_in_egp,cash_refunded_egp=excluded.cash_refunded_egp,
      cash_adjusted_egp=excluded.cash_adjusted_egp,closing_cash_egp=excluded.closing_cash_egp,
      net_payable_egp=excluded.net_payable_egp,review_required=excluded.review_required,updated_at=now()
    where d.accounting_version=2 and d.status='draft';
  else raise exception 'INVALID_STATEMENT_KIND'; end if;
  get diagnostics affected=row_count;
  return affected;
end $$;
revoke all on function private.cairo_sunday(timestamptz),private.build_statements(text,date,date),
  private.merchant_period(date,date),private.driver_period(date,date) from public,anon,authenticated,service_role;

create or replace function public.generate_settlements(p_period_start date,p_period_end date) returns integer
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  return private.build_statements('merchant',p_period_start,p_period_end);
end $$;
create or replace function public.generate_driver_settlements(p_period_start date,p_period_end date) returns integer
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  return private.build_statements('driver',p_period_start,p_period_end);
end $$;
create or replace function public.settlement_sweep() returns integer
language plpgsql security definer set search_path='' as $$
declare sunday date:=private.cairo_sunday(now());
begin
  if sunday-7 < (select first_sunday from private.settlement_cutover) then return 0; end if;
  return private.build_statements('merchant',sunday-7,sunday-1);
end $$;
create or replace function public.driver_settlement_sweep() returns integer
language plpgsql security definer set search_path='' as $$
declare sunday date:=private.cairo_sunday(now());
begin
  if sunday-7 < (select first_sunday from private.settlement_cutover) then return 0; end if;
  return private.build_statements('driver',sunday-7,sunday-1);
end $$;
revoke all on function public.settlement_sweep(), public.driver_settlement_sweep() from public,anon,authenticated;
comment on function public.settlement_sweep() is 'Drafts the completed Sunday through Saturday Cairo week. No transfers.';
comment on function public.driver_settlement_sweep() is 'Drafts the completed Sunday through Saturday Cairo week. No transfers.';

-- Each entry is an administrator's receipt for an external transfer that
-- already took place. There is no bank or payment-provider call here.
create table private.settlement_receipts (
  id uuid primary key default gen_random_uuid(),
  driver_statement uuid references public.driver_settlements(id) on delete restrict,
  merchant_statement uuid references public.restaurant_settlements(id) on delete restrict,
  amount_egp integer not null check (amount_egp>0),
  direction text not null check(direction in ('incoming','outgoing')),
  reference text not null check(length(reference) between 1 and 120 and reference ~ '[^[:space:]]'),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  check(num_nonnulls(driver_statement,merchant_statement)=1),
  check(driver_statement is null or direction='outgoing')
);
create unique index settlement_receipt_reference on private.settlement_receipts(lower(reference));
create index settlement_receipt_driver on private.settlement_receipts(driver_statement);
create index settlement_receipt_merchant on private.settlement_receipts(merchant_statement);
alter table private.settlement_receipts enable row level security;
revoke all on private.settlement_receipts from public,anon,authenticated,service_role;

-- Recalculate before finalization and before each recorded receipt. Any
-- intervening refund, snapshot repair or other mismatch requires review.
-- Joining a row's actual totals by name lets both writers reuse exactly the
-- same calculation as the sweep. Never mutate a historical balance to fit.
create function private.guard_settlement_change() returns trigger
language plpgsql set search_path='' as $$
declare
  expected jsonb;
  receipts bigint;
begin
  if old.accounting_version is distinct from 2 or old.review_required is distinct from false
     or old.net_payable_egp=0 then
    raise exception 'STATEMENT_REVIEW_REQUIRED' using errcode='23514';
  end if;
  if tg_table_name='driver_settlements' then
    select to_jsonb(p) into expected from private.driver_period(old.period_start,old.period_end) p
      where p.driver_id=old.driver_id;
    select coalesce(sum(r.amount_egp),0) into receipts from private.settlement_receipts r
      where r.driver_statement=old.id;
  else
    select to_jsonb(p) into expected from private.merchant_period(old.period_start,old.period_end) p
      where p.restaurant_id=old.restaurant_id;
    select coalesce(sum(r.amount_egp),0) into receipts from private.settlement_receipts r
      where r.merchant_statement=old.id;
  end if;
  if expected is null or not (to_jsonb(old) @> expected) then
    raise exception 'STATEMENT_EVIDENCE_CHANGED' using errcode='23514';
  end if;
  if new.paid_amount_egp is distinct from receipts
      or (new.status='paid') is distinct from (receipts=abs(old.net_payable_egp)) then
    raise exception 'STATEMENT_RECEIPT_MISMATCH' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_settlement_change() from public,anon,authenticated,service_role;
create trigger guard_driver_statement before update of status,paid_amount_egp on public.driver_settlements
  for each row execute function private.guard_settlement_change();
create trigger guard_merchant_statement before update of status,paid_amount_egp on public.restaurant_settlements
  for each row execute function private.guard_settlement_change();

create or replace function public.finalize_driver_settlement(p_settlement_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  update public.driver_settlements set status='finalized',updated_at=now()
    where id=p_settlement_id and status='draft';
  if not found then raise exception 'NOT_DRAFT_OR_MISSING' using errcode='23514'; end if;
end $$;
create or replace function public.finalize_settlement(p_settlement_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  update public.restaurant_settlements set status='finalized',updated_at=now()
    where id=p_settlement_id and status='draft';
  if not found then raise exception 'NOT_DRAFT_OR_MISSING' using errcode='23514'; end if;
end $$;

create function public.record_settlement_payment(p_kind text,p_settlement_id uuid,p_amount_egp integer,
  p_direction text,p_reference text) returns integer
language plpgsql security definer set search_path='' as $$
declare
  s record;
  prior private.settlement_receipts;
  ref text:=regexp_replace(p_reference,'^[[:space:]]+|[[:space:]]+$','','g');
  driver_key uuid;
  merchant_key uuid;
  remaining integer;
begin
  perform private.require_delivery_admin();
  if coalesce(length(ref),0) not between 1 and 120 or ref ~ '[[:cntrl:]]' then
    raise exception 'REFERENCE_REQUIRED' using errcode='22023'; end if;
  if p_amount_egp is null or p_amount_egp<=0 then
    raise exception 'INVALID_AMOUNT' using errcode='22023'; end if;
  if p_kind='driver' then
    driver_key:=p_settlement_id;
    select * into s from public.driver_settlements where id=driver_key for update;
  elsif p_kind='merchant' then
    merchant_key:=p_settlement_id;
    select * into s from public.restaurant_settlements where id=merchant_key for update;
  else raise exception 'INVALID_STATEMENT_KIND' using errcode='22023'; end if;
  if s.id is null or s.accounting_version is distinct from 2 or s.review_required is distinct from false then
    raise exception 'STATEMENT_REVIEW_REQUIRED' using errcode='23514'; end if;
  if p_direction is distinct from (case when s.net_payable_egp>0 then 'outgoing' else 'incoming' end) then
    raise exception 'WRONG_PAYMENT_DIRECTION' using errcode='23514'; end if;
  remaining:=abs(s.net_payable_egp)-s.paid_amount_egp;
  select * into prior from private.settlement_receipts where lower(reference)=lower(ref);
  if found then
    if (prior.driver_statement,prior.merchant_statement,prior.amount_egp,prior.direction,prior.recorded_by)
      is distinct from (driver_key,merchant_key,p_amount_egp,p_direction,auth.uid()) then
      raise exception 'REFERENCE_ALREADY_USED' using errcode='23505'; end if;
    return remaining;
  end if;
  if s.status<>'finalized' or remaining is null or remaining<=0 then
    raise exception 'NOT_FINALIZED_OR_MISSING' using errcode='23514'; end if;
  if p_amount_egp>remaining then raise exception 'EXCEEDS_OUTSTANDING' using errcode='23514'; end if;
  if exists(select from public.driver_settlements where accounting_version is null and lower(btrim(paid_reference))=lower(ref))
    or exists(select from public.restaurant_settlements where accounting_version is null and lower(btrim(paid_reference))=lower(ref))
    then raise exception 'REFERENCE_ALREADY_USED' using errcode='23505'; end if;
  insert into private.settlement_receipts(driver_statement,merchant_statement,amount_egp,direction,reference,recorded_by)
    values(driver_key,merchant_key,p_amount_egp,p_direction,ref,auth.uid());
  remaining:=remaining-p_amount_egp;
  if p_kind='driver' then
    update public.driver_settlements set paid_amount_egp=paid_amount_egp+p_amount_egp,
      paid_at=case when remaining=0 then now() end,paid_reference=case when remaining=0 then ref end,
      status=case when remaining=0 then 'paid' else 'finalized' end,updated_at=now()
    where id=driver_key;
  else
    update public.restaurant_settlements set paid_amount_egp=paid_amount_egp+p_amount_egp,
      paid_at=case when remaining=0 then now() end,paid_reference=case when remaining=0 then ref end,
      status=case when remaining=0 then 'paid' else 'finalized' end,updated_at=now()
    where id=merchant_key;
  end if;
  return remaining;
end $$;
revoke all on function public.record_settlement_payment(text,uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.record_settlement_payment(text,uuid,integer,text,text) to authenticated;
comment on function public.record_settlement_payment(text,uuid,integer,text,text) is
  'Records evidence only. No transfer. Reference is unique across payees. Returns outstanding amount in EGP.';

-- Old dashboards can only record a single full outgoing payment. A receipt for
-- less, a merchant collection or any legacy statement needs explicit review.
create or replace function public.mark_driver_settlement_paid(p_settlement_id uuid,p_reference text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  perform public.record_settlement_payment('driver',p_settlement_id,
    (select net_payable_egp from public.driver_settlements where id=p_settlement_id),'outgoing',p_reference);
end $$;
create or replace function public.mark_settlement_paid(p_settlement_id uuid,p_reference text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  perform public.record_settlement_payment('merchant',p_settlement_id,
    (select net_payable_egp from public.restaurant_settlements where id=p_settlement_id),'outgoing',p_reference);
end $$;

-- Production 265 with verified accruals, separate receipt events and the current custody cap.
CREATE OR REPLACE FUNCTION public.delivery_cash_report(p_start timestamp with time zone, p_end timestamp with time zone, p_company_id uuid DEFAULT NULL::uuid, p_driver_id uuid DEFAULT NULL::uuid, p_entries text DEFAULT 'period'::text, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    select u.id,u.updated_at,'prepaid_refunded',u.amount_egp,false,u.order_id,t.driver_id,t.company_id,u.provider_ref
    from public.order_refunds u join public.orders o on o.id=u.order_id
      left join private.delivery_order_outcomes t on t.order_id=o.id
    where u.status='succeeded' and nullif(btrim(u.provider_ref),'') is not null
      and o.payment_method='card' and o.payment_status='refunded' and u.amount_egp=o.total_egp
      and u.updated_at>=p_start and u.updated_at<p_end
      and not exists(select from public.payment_reconciliation_exclusions x where x.order_id=o.id)
    union all
    select s.order_id,s.delivered_at,m.kind,m.amount,false,s.order_id,s.driver_id,s.company_id,null
    from private.settlement_orders s
      cross join lateral (values
        ('earnings',case when s.driver_ready then s.earnings end),
        ('merchant_due',s.merchant_due),
        ('commission',case when s.merchant_ready and not s.own_brand then s.commission_egp end),
        ('held_order',case when (not s.merchant_ready and not s.own_brand)
          or (s.driver_id is not null and not s.driver_ready) then 0 end)
      ) m(kind,amount)
    where s.delivered_at>=p_start and s.delivered_at<p_end and m.amount is not null
    union all
    select r.id,r.recorded_at,
      case when r.driver_statement is not null then 'driver_payout'
           when r.direction='incoming' then 'merchant_receipt' else 'merchant_payout' end,
      r.amount_egp,false,null,s.driver_id,private.driver_company_at(s.driver_id,r.recorded_at),r.reference
    from private.settlement_receipts r left join public.driver_settlements s on s.id=r.driver_statement
    where r.recorded_at>=p_start and r.recorded_at<p_end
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
      coalesce(sum(amount_egp) filter (where kind='earnings'),0) as earnings,
      coalesce(sum(amount_egp) filter (where kind='merchant_due'),0) as merchant_due,
      coalesce(sum(amount_egp) filter (where kind='merchant_receipt'),0) as merchant_receipt,
      coalesce(sum(amount_egp) filter (where kind='prepaid_refunded'),0) as prepaid_refunded,
      count(*) filter(where kind='held_order') as held_orders,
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
      case when e.kind='cod_collected' then greatest(0,least((select sum(l.delta_egp) from public.driver_cash_ledger l where l.driver_id=e.driver_id),
        e.amount_egp + coalesce((
        select sum(r.delta_egp) from public.driver_cash_ledger r
        where r.ref_order_id=e.order_id and r.reason='cash_refund'),0))) end as refundable_now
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
$function$;

-- Keep the original third-party/own-brand distinction and the same period evidence.
create or replace function public.platform_revenue_report(
  p_period_start date,
  p_period_end   date
)
returns table (
  gmv_egp                    bigint,
  third_party_gmv_egp        bigint,
  own_brand_gmv_egp          bigint,
  third_party_commission_egp bigint,
  own_brand_revenue_egp      bigint,
  net_revenue_egp            bigint,
  blended_take_rate_pct      numeric,
  marketplace_take_rate_pct  numeric,
  third_party_orders         bigint,
  own_brand_orders           bigint
)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if auth.uid() is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;
  if coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'INVALID_PERIOD' using errcode = 'check_violation';
  end if;

  return query
  with f as (
    select s.subtotal_egp,s.commission_egp,s.own_brand as is_own
    from private.settlement_orders s
    where s.delivered_at >= (p_period_start::timestamp at time zone 'Africa/Cairo')
      and s.delivered_at < ((p_period_end+1)::timestamp at time zone 'Africa/Cairo')
      and s.merchant_ready
  ),
  t as (
    select
      coalesce(sum(fx.subtotal_egp), 0)::bigint                             as gmv,
      coalesce(sum(fx.subtotal_egp) filter (where not fx.is_own), 0)::bigint as tp_gmv,
      coalesce(sum(fx.subtotal_egp) filter (where fx.is_own), 0)::bigint     as ob_gmv,
      -- Third-party commission ONLY. Own-brand commission_egp is an internal
      -- transfer and is intentionally never read here.
      coalesce(sum(fx.commission_egp) filter (where not fx.is_own), 0)::bigint as tp_comm,
      count(*) filter (where not fx.is_own)::bigint                          as tp_orders,
      count(*) filter (where fx.is_own)::bigint                              as ob_orders
    from f fx
  )
  select
    t.gmv, t.tp_gmv, t.ob_gmv, t.tp_comm,
    t.ob_gmv               as own_brand_revenue_egp,
    (t.tp_comm + t.ob_gmv) as net_revenue_egp,
    case when t.gmv    > 0 then round(100.0 * (t.tp_comm + t.ob_gmv) / t.gmv, 2) else null end,
    case when t.tp_gmv > 0 then round(100.0 * t.tp_comm / t.tp_gmv, 2)           else null end,
    t.tp_orders, t.ob_orders
  from t;
end;
$function$;


-- Preserve the deployed RPC allow-list even on installations with broad
-- default function grants. All interactive writers enforce caller authority.
revoke all on function public.generate_driver_settlements(date,date),public.generate_settlements(date,date),
  public.finalize_driver_settlement(uuid),public.finalize_settlement(uuid),
  public.mark_driver_settlement_paid(uuid,text),public.mark_settlement_paid(uuid,text),
  public.platform_revenue_report(date,date),public.mark_cod_collected(uuid,integer),
  public.record_cash_entry_once(uuid,uuid,integer,text),public.record_driver_cash_refund(uuid,integer,text),
  public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)
  from public,anon;
grant execute on function public.generate_driver_settlements(date,date),public.generate_settlements(date,date),
  public.finalize_driver_settlement(uuid),public.finalize_settlement(uuid),
  public.mark_driver_settlement_paid(uuid,text),public.mark_settlement_paid(uuid,text),
  public.platform_revenue_report(date,date),public.mark_cod_collected(uuid,integer),
  public.record_cash_entry_once(uuid,uuid,integer,text),public.record_driver_cash_refund(uuid,integer,text),
  public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)
  to authenticated;

-- The production jobs are named, run in UTC at 03:00 and 03:05 and are
-- currently active. Do not create, enable or change any unrecognized job.
do $$
declare j record;
begin
  if to_regclass('cron.job') is null then return; end if;
  for j in select jobid,jobname,command,schedule from cron.job
    where jobname in ('sharmeats-weekly-settlement','sharmeats-weekly-driver-settlement') and active
  loop
    if j.jobname='sharmeats-weekly-settlement' and j.command='select public.settlement_sweep();'
       and j.schedule='0 3 * * 1' then
      perform cron.alter_job(j.jobid,schedule:='0 3 * * 0');
    elsif j.jobname='sharmeats-weekly-driver-settlement' and j.command='select public.driver_settlement_sweep();'
       and j.schedule='5 3 * * 1' then
      perform cron.alter_job(j.jobid,schedule:='5 3 * * 0');
    else raise exception 'UNREVIEWED_SETTLEMENT_CRON %',j.jobname; end if;
  end loop;
end $$;
notify pgrst,'reload schema';
