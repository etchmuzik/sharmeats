-- Reflect only a verified full provider refund in the customer's order and inbox.
create or replace function private.item_recovery_view(p private.order_item_recoveries,o public.orders) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',p.id,'order_id',p.order_id,'line_index',p.line_index,
   'status',case when p.status='pending' and p.expires_at<=statement_timestamp() then 'expired' else p.status end,
   'mode',p.mode,'original_line',p.original_line,'replacement_line',p.replacement_line,'order_total_egp',p.order_total_egp,
   'proposed_total_egp',case when p.mode='replace' then p.order_total_egp end,'expires_at',p.expires_at,'decided_at',p.decided_at,
   'refund_status',case when p.status='cancelled' and o.payment_method='card' and o.payment_status='refunded' then 'refunded'
      when p.status='cancelled' and o.payment_method='card' and o.payment_status='paid' then
        case when exists(select from public.order_refunds r where r.order_id=o.id and r.status='requested')
          then 'processing' else 'review_required' end
      else 'not_needed' end);
$$;

-- A refund needs an MFA-authenticated admin. Route newly opened paid-item cases
-- to an enabled admin who can actually act, preserving an existing admin owner.
create function private.assign_item_refund_reviewer() returns trigger
language plpgsql security definer set search_path='' as $$
declare reviewer uuid;
begin
 if new.resolved_at is not null or not ('item_refund_review'=any(new.reasons)) or exists(
   select from public.users u where u.id=new.owner_id and u.role='admin' and not u.is_blocked) then
   return new;
 end if;
 select u.id into reviewer from public.users u where u.role='admin' and not u.is_blocked
 order by (select count(*) from private.order_ops_exceptions e where e.owner_id=u.id and e.resolved_at is null),u.id limit 1;
 if reviewer is not null then new.owner_id:=reviewer; end if;
 return new;
end $$;
revoke all on function private.assign_item_refund_reviewer() from public,anon,authenticated;
create trigger assign_item_refund_reviewer before insert or update of reasons,episode on private.order_ops_exceptions
 for each row execute function private.assign_item_refund_reviewer();

create function private.notify_verified_card_refund() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.order_refunds r where r.order_id=new.id and r.status='succeeded'
    and r.amount_egp=new.total_egp and nullif(btrim(r.provider_ref),'') is not null) then
   perform public.enqueue_push(p_event=>'order_refunded',p_order_id=>new.id,p_recipient_user_ids=>array[new.user_id],
     p_idempotency_key=>'evt:order_refunded|order:'||new.id||'|to:'||new.user_id,
     p_route=>'/order/'||new.id,p_expires_in=>interval '7 days');
 end if;
 return null;
end $$;
revoke all on function private.notify_verified_card_refund() from public,anon,authenticated;
create trigger notify_verified_card_refund after update of payment_status on public.orders
 for each row when (old.payment_status is distinct from new.payment_status and new.payment_status='refunded' and new.payment_method='card')
 execute function private.notify_verified_card_refund();

-- Match the customer's current order ownership on each fresh delivery and retry.
do $$
declare definition text:=pg_get_functiondef('private.push_surface_matches(text,uuid,text,uuid,text)'::regprocedure);
  anchor text:='if ev in (''customer_handoff_request'',''order_item_decision'',''order_paid''';
begin
 if strpos(definition,anchor)=0 then raise exception 'Unknown push role mapping'; end if;
 execute replace(definition,anchor,'if ev in (''order_refunded'',''customer_handoff_request'',''order_item_decision'',''order_paid''');
end $$;
