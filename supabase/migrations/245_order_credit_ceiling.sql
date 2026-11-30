-- Limit compensation attributable to one order. Returned wallet redemptions and
-- direct account goodwill are independent of the purchase's compensation budget.
create index if not exists credit_ledger_order_compensation_idx on public.credit_ledger(ref_order_id)
  where ref_order_id is not null and delta_egp > 0
    and reason in ('refund','goodwill','adjustment','sla_late');

create or replace function public.issue_credit(
  p_user_id uuid, p_amount_egp integer, p_reason text,
  p_order_id uuid default null::uuid, p_note text default null::text
)
returns void
language plpgsql
security definer set search_path to 'public','pg_temp'
as $function$
declare
  v_actor uuid := auth.uid();
  v_base text;
  v_order_total integer;
  v_already_issued bigint;
begin
  if p_amount_egp is null or p_amount_egp <= 0 then raise exception 'INVALID_AMOUNT' using errcode='check_violation'; end if;
  if p_reason not in ('refund','goodwill','sla_late','redeem','adjustment') then raise exception 'INVALID_REASON' using errcode='check_violation'; end if;
  if p_reason <> 'sla_late' and coalesce(public.auth_role()::text,'') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode='check_violation';
  end if;
  if p_reason = 'sla_late' and p_order_id is null then
    raise exception 'SLA_CREDIT_REQUIRES_ORDER' using errcode='check_violation';
  end if;
  -- Serialize decisions for one order, including credits from the delivery trigger.
  -- A fresh statement after acquiring the lock sees the previous issuer's commit.
  if p_order_id is not null and p_reason in ('refund','goodwill','adjustment','sla_late') then
    select o.total_egp into v_order_total
      from public.orders o
     where o.id = p_order_id and o.user_id = p_user_id
     for no key update;
    if not found then
      raise exception 'ORDER_CREDIT_RECIPIENT_MISMATCH' using errcode = 'check_violation';
    end if;
    select coalesce(sum(c.delta_egp), 0) into v_already_issued
      from public.credit_ledger c
     where c.ref_order_id = p_order_id and c.delta_egp > 0
       and c.reason in ('refund','goodwill','adjustment','sla_late');
    if p_amount_egp > v_order_total - v_already_issued then
      if p_reason <> 'sla_late' then
        raise exception 'ORDER_CREDIT_LIMIT_EXCEEDED' using errcode = 'check_violation';
      end if;
      -- The delivery trigger awards the remaining entitlement without rejecting delivery.
      if v_already_issued >= v_order_total then return; end if;
      p_amount_egp := (v_order_total - v_already_issued)::integer;
    end if;
  end if;

  insert into public.credit_ledger (user_id, delta_egp, reason, ref_order_id, note, actor_id)
  values (p_user_id, p_amount_egp, p_reason, p_order_id, p_note, v_actor);
  insert into public.customer_credit_balance (user_id, balance_egp) values (p_user_id, p_amount_egp)
  on conflict (user_id) do update set balance_egp = public.customer_credit_balance.balance_egp + p_amount_egp, updated_at = now();
  if p_reason <> 'redeem' then
    begin
      select value #>> '{}' into v_base from public.platform_settings where key='functions_base_url';
      if v_base is not null and v_base <> '' then
        -- orderId is now ONLY a real order id (null when the credit has none --
        -- previously this sent p_user_id, so the tap opened /order/<userId>).
        -- The wallet lives on /rewards, which is what the copy promises.
        perform net.http_post(
          url := v_base || '/expo-push',
          body := jsonb_build_object(
                    'event','credit_issued',
                    'orderId', coalesce(p_order_id::text, ''),
                    'route','/rewards',
                    'recipientUserIds', jsonb_build_array(p_user_id::text)),
          headers := public.push_headers());
      end if;
    exception when others then null;
    end;
  end if;
end;
$function$;

revoke all on function public.issue_credit(uuid, integer, text, uuid, text) from public, anon, authenticated;

comment on function public.issue_credit(uuid, integer, text, uuid, text) is
  'Internal wallet writer. Order-linked compensation is serialized and capped at the order total. Direct account credit and wallet restorations retain their separate treatment. Mig 245.';
