-- Apply atomically with 341 before enabling independent purchases. The order
-- marker is permanent. A later merchant agreement cannot change earlier sales.
set local lock_timeout = '4s';

-- Preserve 297's payment, refund, driver and cash verification unchanged.
-- The chain has already been paid at the counter. Its order must remain in
-- the driver's books but cannot earn a second payment through a statement.
alter view private.settlement_orders rename to settlement_evidence_297;
create view private.settlement_orders with (security_invoker=true) as
  select s.order_id,s.restaurant_id,s.own_brand,s.delivered_at,s.driver_id,s.company_id,
    s.fulfillment_type,s.payment_method,s.subtotal_egp,s.discount_egp,s.commission_egp,
    s.earnings,s.payment_verified,s.merchant_verified,s.earning_verified,s.driver_ready,
    s.merchant_ready and p.order_id is null as merchant_ready,
    case when p.order_id is null then s.merchant_due end as merchant_due,
    p.order_id is not null as independent_purchase
  from private.settlement_evidence_297 s
  left join private.independent_purchases p on p.order_id=s.order_id;
revoke all on private.settlement_orders,private.settlement_evidence_297 from public,anon,authenticated,service_role;

-- Manual statements, the scheduled sweep and final payment validation all
-- use merchant_period. Keep purchased orders out of the marketplace GMV
-- denominator and the merchant review queue as well as out of payables.
do $patch$
declare step record; src text;
begin
  for step in select * from (values
    ('private.merchant_period(date,date)',
     'where not s.own_brand','where not s.own_brand and not s.independent_purchase'),
    ('public.platform_revenue_report(date,date)',
     'and s.merchant_ready','and s.merchant_ready and not s.independent_purchase'),
    ('public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)',
     '(not s.merchant_ready and not s.own_brand)','(not s.merchant_ready and not s.own_brand and not s.independent_purchase)')
  ) as changes(signature,was,becomes) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.was,''))<>length(step.was) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $patch$;

-- Separate reconciliation for platform-funded purchases. Customer totals
-- already reflect promotions. Rider earnings include fee, tip and bonus.
-- Never assume that the catalogue markup was realized at the counter.
create function public.independent_purchase_report(p_period_start date,p_period_end date)
returns table(
  completed_orders bigint, food_sales_egp numeric, receipt_cost_egp numeric,
  food_margin_egp numeric, customer_paid_egp numeric, driver_earnings_egp numeric,
  tax_egp numeric, contribution_egp numeric, review_orders bigint, review_cost_egp numeric
)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_delivery_admin();
  if p_period_start is null or p_period_end is null or not isfinite(p_period_start)
     or not isfinite(p_period_end) or p_period_end<p_period_start then
    raise exception 'INVALID_PERIOD' using errcode='22023';
  end if;
  return query
  with purchases as (
    select o.subtotal_egp,o.total_egp,o.tax_egp,s.earnings,
      case when p.cost_egp>0 and p.cost_egp<'Infinity'::numeric then p.cost_egp end as cost,
      (s.driver_ready and s.merchant_verified and s.commission_egp=0
        and o.commission_pct_snapshot=0 and o.fulfillment_type='platform'
        and p.restaurant_id=o.restaurant_id and p.operator_id is not null
        and p.purchased_at is not null and p.purchased_at<=s.delivered_at
        and nullif(btrim(p.receipt_ref),'') is not null
        and p.cost_egp>0 and p.cost_egp<'Infinity'::numeric and o.tax_egp is not null
      ) is true as verified
    from private.independent_purchases p join public.orders o on o.id=p.order_id
    left join private.settlement_orders s on s.order_id=p.order_id
    where coalesce(s.delivered_at,p.purchased_at) >= (p_period_start::timestamp at time zone 'Africa/Cairo')
      and coalesce(s.delivered_at,p.purchased_at) < ((p_period_end+1)::timestamp at time zone 'Africa/Cairo')
      and not exists(select from public.payment_reconciliation_exclusions x where x.order_id=o.id)
  )
  select count(*) filter(where verified),
    coalesce(sum(q.subtotal_egp) filter(where verified),0)::numeric,
    coalesce(sum(cost) filter(where verified),0),
    coalesce(sum(q.subtotal_egp-cost) filter(where verified),0),
    coalesce(sum(q.total_egp) filter(where verified),0)::numeric,
    coalesce(sum(earnings) filter(where verified),0)::numeric,
    coalesce(sum(q.tax_egp) filter(where verified),0)::numeric,
    coalesce(sum(q.total_egp-cost-earnings-q.tax_egp) filter(where verified),0),
    count(*) filter(where not verified),coalesce(sum(cost) filter(where not verified),0)
  from purchases q;
end $$;
revoke all on function public.independent_purchase_report(date,date) from public,anon,authenticated,service_role;
grant execute on function public.independent_purchase_report(date,date) to authenticated;
notify pgrst,'reload schema';
