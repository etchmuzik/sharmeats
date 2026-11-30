-- The active pointer is also visible on ordinary Realtime order updates. Only
-- the order-authority functions can write it (orders has column-scoped grants).
alter table public.orders add column item_recovery_id uuid;
create table private.order_item_recoveries (
 id uuid primary key default gen_random_uuid(),
 order_id uuid not null references public.orders(id) on delete cascade,
 previous_id uuid,
 line_index integer not null check (line_index>=0),
 order_item_id uuid,
 replacement_id uuid,
 original_line jsonb not null,
 replacement_line jsonb,
 order_total_egp integer not null,
 mode text not null check (mode in ('replace','cancel_reorder')),
 status text not null default 'pending' check (status in ('pending','superseded','approved','cancelled')),
 created_by uuid references public.users(id) on delete set null,
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null default clock_timestamp()+interval '10 minutes',
 decided_at timestamptz,
 decided_by uuid references public.users(id) on delete set null
);
create unique index item_recovery_one_pending on private.order_item_recoveries(order_id) where status='pending';
create index item_recovery_history_idx on private.order_item_recoveries(order_id,created_at desc,id desc);
revoke all on private.order_item_recoveries from public,anon,authenticated;
alter table private.order_item_recoveries enable row level security;

create function private.item_recovery_view(p private.order_item_recoveries,o public.orders) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',p.id,'order_id',p.order_id,'line_index',p.line_index,
   'status',case when p.status='pending' and p.expires_at<=statement_timestamp() then 'expired' else p.status end,
   'mode',p.mode,'original_line',p.original_line,'replacement_line',p.replacement_line,'order_total_egp',p.order_total_egp,
   'proposed_total_egp',case when p.mode='replace' then p.order_total_egp end,'expires_at',p.expires_at,'decided_at',p.decided_at,
   'refund_status',case when p.status='cancelled' and o.payment_method='card' and o.payment_status='refunded' then 'refunded'
      when p.status='cancelled' and o.payment_method='card' and o.payment_status='paid' then 'review_required' else 'not_needed' end);
$$;
revoke all on function private.item_recovery_view(private.order_item_recoveries,public.orders) from public,anon,authenticated;

create function public.get_order_item_recovery(p_order_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select private.item_recovery_view(p,o) from private.order_item_recoveries p join public.orders o on o.id=p.order_id
 where p.order_id=p_order_id and (o.user_id=auth.uid() or public.is_merchant_staff(o.restaurant_id)
      or public.auth_role()::text in ('admin','dispatcher'))
 order by p.created_at desc,p.id desc limit 1;
$$;
revoke all on function public.get_order_item_recovery(uuid) from public,anon;
grant execute on function public.get_order_item_recovery(uuid) to authenticated;

-- Only plain, uncustomized, equal-priced food can be exchanged on the original
-- bill. Untyped dietary instructions and every amount-changing choice require
-- a new checkout where current fees, promos, COD caps and payment consent run.
create function private.item_replacement_snapshot(o public.orders,line jsonb,replacement uuid)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare candidate public.menu_items;
begin
 if replacement is null then return null; end if;
 select * into candidate from public.menu_items where id=replacement and restaurant_id=o.restaurant_id and is_available for update;
 if not found or candidate.id::text=line->>'itemId' then raise exception 'REPLACEMENT_UNAVAILABLE' using errcode='23514'; end if;
 return jsonb_build_object('itemId',candidate.id,'name',candidate.name,'quantity',(line->>'quantity')::int,
  'basePriceEgp',candidate.price_egp,'lineTotalEgp',candidate.price_egp*(line->>'quantity')::int,
  'modifierChoices','[]'::jsonb,'notes',line->'notes','sku',candidate.sku,'barcode',candidate.barcode,
  'unit',candidate.unit,'requiresPrescription',candidate.requires_prescription,
  'flags',to_jsonb(candidate.flags),'description',candidate.description);
end $$;
revoke all on function private.item_replacement_snapshot(public.orders,jsonb,uuid) from public,anon,authenticated;

create function private.simple_item_replacement(o public.orders,line jsonb,replacement jsonb) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select coalesce(replacement is not null and line->'lineTotalEgp'=replacement->'lineTotalEgp'
   and jsonb_array_length(coalesce(line->'modifierChoices','[]'))=0
   and nullif(btrim(line->>'notes'),'') is null and nullif(btrim(o.kitchen_notes),'') is null
   and coalesce(cardinality(o.aggregate_allergens),0)=0
   and not exists(select from public.users u where u.id=o.user_id and cardinality(u.allergy_profile)>0)
   and coalesce((line->>'requiresPrescription')::boolean,false)=false
   and coalesce((replacement->>'requiresPrescription')::boolean,false)=false
   and exists(select from public.restaurants r where r.id=o.restaurant_id and r.vertical_id='food' and r.is_active
      and public.user_can_view_vertical(o.user_id,r.vertical_id))
   and not exists(select from public.modifiers m where m.item_id=(replacement->>'itemId')::uuid),false);
$$;
revoke all on function private.simple_item_replacement(public.orders,jsonb,jsonb) from public,anon,authenticated;

create function public.propose_order_item_recovery(p_order_id uuid,p_line_index int,p_expected_line jsonb,
 p_replacement_id uuid default null,p_previous_id uuid default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.orders; prev private.order_item_recoveries; proposal private.order_item_recoveries;
 line jsonb; candidate jsonb; item_row uuid; mode_value text;
begin
 select * into o from public.orders where id=p_order_id for update;
 if not found or auth.uid() is null or not coalesce(public.is_merchant_staff(o.restaurant_id),false)
    or not exists(select from public.users where id=auth.uid() and not is_blocked) then
   raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 select * into prev from private.order_item_recoveries where order_id=o.id order by created_at desc,id desc limit 1;
 if prev.id is not null and prev.previous_id is not distinct from p_previous_id and prev.line_index=p_line_index
    and prev.original_line=p_expected_line and prev.replacement_id is not distinct from p_replacement_id then
    return private.item_recovery_view(prev,o); end if;
 if prev.id is distinct from p_previous_id then raise exception 'PROPOSAL_CHANGED' using errcode='23514'; end if;
 if o.status not in ('accepted','preparing') or not (o.payment_method='cash_on_delivery' and o.payment_status='pending'
   or o.payment_method='card' and o.payment_status='paid') then raise exception 'ORDER_CHANGED' using errcode='23514'; end if;
 line := o.items->p_line_index;
 if p_line_index is null or p_line_index<0 or line is null or jsonb_typeof(line)<>'object'
   or line is distinct from p_expected_line then raise exception 'ORDER_LINE_CHANGED' using errcode='23514'; end if;
 -- Never switch which original line is unfulfillable while a decision is pending.
 if o.item_recovery_id is not null and prev.line_index<>p_line_index then raise exception 'ANOTHER_LINE_PENDING' using errcode='23514'; end if;
 select oi.id into item_row from public.order_items oi where oi.order_id=o.id and oi.catalog_item_id::text=line->>'itemId'
   and oi.name_snapshot=line->>'name' and oi.quantity=(line->>'quantity')::int and oi.unit_price_snapshot=(line->>'basePriceEgp')::int
   and oi.line_total=(line->>'lineTotalEgp')::int and oi.modifiers_snapshot=coalesce(line->'modifierChoices','[]')
   and oi.notes is not distinct from (line->>'notes') order by oi.id limit 1 for update;
 candidate := private.item_replacement_snapshot(o,line,p_replacement_id);
 mode_value := case when item_row is not null and private.simple_item_replacement(o,line,candidate) then 'replace' else 'cancel_reorder' end;
 update private.order_item_recoveries set status='superseded',decided_at=clock_timestamp(),decided_by=auth.uid() where id=o.item_recovery_id and status='pending';
 insert into private.order_item_recoveries(order_id,previous_id,line_index,order_item_id,replacement_id,original_line,
   replacement_line,order_total_egp,mode,created_by) values(o.id,prev.id,p_line_index,item_row,p_replacement_id,line,candidate,
   o.total_egp,mode_value,auth.uid()) returning * into proposal;
 -- An offer is not a rider acceptance. Release any pending offer, preserving
 -- an already accepted rider's assignment until explicit cancellation or approval.
 update public.order_assignments set status='reassigned',responded_at=clock_timestamp() where order_id=o.id and status='offered';
 if found then update public.orders set assigned_driver_id=null,rider=null where id=o.id and not exists
   (select from public.order_assignments where order_id=o.id and driver_id=o.assigned_driver_id and status='accepted'); end if;
 update public.orders set item_recovery_id=proposal.id where id=o.id;
 perform public.enqueue_push(p_event=>'order_item_decision',p_order_id=>o.id,p_recipient_user_ids=>array[o.user_id],
   p_idempotency_key=>'order_item_decision:'||proposal.id,p_route=>'/order/'||o.id,p_expires_in=>interval '10 minutes');
 return private.item_recovery_view(proposal,o);
end $$;
revoke all on function public.propose_order_item_recovery(uuid,int,jsonb,uuid,uuid) from public,anon;
grant execute on function public.propose_order_item_recovery(uuid,int,jsonb,uuid,uuid) to authenticated;

-- COD cancellation closes the existing incident with an audit trail. A paid
-- cancellation stays assigned to operations until full refund verification.
create function private.record_item_decline(order_id_arg uuid,requires_refund boolean) returns void
language plpgsql set search_path=public,pg_temp as $$
declare issue text := case when requires_refund then 'item_refund_review' else 'item_cancelled' end;
begin
 insert into private.order_ops_exceptions as e(order_id,reasons,opened_at,response_due_at)
 values(order_id_arg,array[issue],clock_timestamp(),clock_timestamp())
 on conflict(order_id) do update set
   episode=case when e.resolved_at is null then e.episode else e.episode+1 end,
   opened_at=case when e.resolved_at is null then e.opened_at else clock_timestamp() end,
   owner_id=case when e.resolved_at is null then e.owner_id end,
   reasons=excluded.reasons,response_due_at=least(e.response_due_at,clock_timestamp()),resolved_at=null;
 if not requires_refund then update private.order_ops_exceptions set resolved_at=clock_timestamp() where order_id=order_id_arg; end if;
end $$;
revoke all on function private.record_item_decline(uuid,boolean) from public,anon,authenticated;

create function public.decide_order_item_recovery(p_proposal_id uuid,p_decision text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.orders; p private.order_item_recoveries; candidate jsonb;
begin
 select ord.* into o from public.orders ord join private.order_item_recoveries prop on prop.order_id=ord.id
 where prop.id=p_proposal_id and ord.user_id=auth.uid() for update of ord;
 if not found then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 select * into strict p from private.order_item_recoveries where id=p_proposal_id for update;
 if p_decision is null or p_decision not in ('approve','cancel_order') then raise exception 'INVALID_DECISION' using errcode='23514'; end if;
 if p.decided_by=auth.uid() and ((p.status='approved' and p_decision='approve') or (p.status='cancelled' and p_decision='cancel_order')) then
   return private.item_recovery_view(p,o); end if;
 if o.item_recovery_id is distinct from p.id or p.status<>'pending' or o.status not in ('accepted','preparing') then
   raise exception 'PROPOSAL_CHANGED' using errcode='23514'; end if;
 if p_decision='approve' then
   if p.expires_at<=clock_timestamp() then raise exception 'PROPOSAL_EXPIRED' using errcode='23514'; end if;
   if p.mode<>'replace' or p.original_line is distinct from o.items->p.line_index or o.total_egp<>p.order_total_egp
     or not (o.payment_method='cash_on_delivery' and o.payment_status='pending' or o.payment_method='card' and o.payment_status='paid')
     then raise exception 'PROPOSAL_CHANGED' using errcode='23514'; end if;
   candidate := private.item_replacement_snapshot(o,p.original_line,p.replacement_id);
   if candidate is distinct from p.replacement_line or not private.simple_item_replacement(o,p.original_line,candidate)
      then raise exception 'REPLACEMENT_CHANGED' using errcode='23514'; end if;
   -- The catalog row lock may have waited behind a kitchen edit.
   if p.expires_at<=clock_timestamp() then raise exception 'PROPOSAL_EXPIRED' using errcode='23514'; end if;
   update public.order_items set catalog_item_id=p.replacement_id,name_snapshot=candidate->>'name',
     unit_price_snapshot=(candidate->>'basePriceEgp')::int,modifiers_snapshot=candidate->'modifierChoices',
     sku_snapshot=candidate->>'sku',barcode_snapshot=candidate->>'barcode',unit_snapshot=candidate->>'unit',
     requires_prescription_snapshot=coalesce((candidate->>'requiresPrescription')::boolean,false)
     where id=p.order_item_id and order_id=o.id and catalog_item_id::text=p.original_line->>'itemId'
       and quantity=(p.original_line->>'quantity')::int and line_total=(p.original_line->>'lineTotalEgp')::int
       and name_snapshot=p.original_line->>'name' and unit_price_snapshot=(p.original_line->>'basePriceEgp')::int
       and modifiers_snapshot=coalesce(p.original_line->'modifierChoices','[]') and notes is not distinct from (p.original_line->>'notes');
   if not found then raise exception 'ORDER_LINE_CHANGED' using errcode='23514'; end if;
   update public.orders set items=jsonb_set(items,array[p.line_index::text],candidate,false),item_recovery_id=null where id=o.id;
   update private.order_item_recoveries set status='approved',decided_at=clock_timestamp(),decided_by=auth.uid() where id=p.id returning * into p;
 else
   update private.order_item_recoveries set status='cancelled',decided_at=clock_timestamp(),decided_by=auth.uid() where id=p.id returning * into p;
   perform public.advance_order_status(o.id,'cancelled','Unavailable order item');
   perform private.record_item_decline(o.id,o.payment_method='card' and o.payment_status='paid');
 end if;
 return private.item_recovery_view(p,o);
end $$;
revoke all on function public.decide_order_item_recovery(uuid,text) from public,anon;
grant execute on function public.decide_order_item_recovery(uuid,text) to authenticated;

create function private.hold_unconfirmed_item() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if old.item_recovery_id is null or new.status=old.status then return new; end if;
 if new.status not in ('rejected','cancelled') then raise exception 'CUSTOMER_ITEM_DECISION_PENDING' using errcode='23514'; end if;
 update private.order_item_recoveries set status='cancelled',decided_at=clock_timestamp(),decided_by=auth.uid()
 where id=old.item_recovery_id and status='pending';
 new.item_recovery_id:=null;
 return new;
end $$;
revoke all on function private.hold_unconfirmed_item() from public,anon,authenticated;
create trigger orders_hold_unconfirmed_item before update of status on public.orders
for each row execute function private.hold_unconfirmed_item();

-- Manual assigns and actual driver responses also serialize on the same order.
-- The sweep skips held orders before scanning available drivers.
create function private.hold_item_assignment() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform 1 from public.orders where id=new.order_id for update;
 if exists(select from public.orders where id=new.order_id and item_recovery_id is not null)
 then raise exception 'CUSTOMER_ITEM_DECISION_PENDING' using errcode='23514'; end if;
 return new;
end $$;
revoke all on function private.hold_item_assignment() from public,anon,authenticated;
create trigger order_assignments_hold_unconfirmed_item before insert or update of status on public.order_assignments
 for each row when (new.status in ('offered','accepted')) execute function private.hold_item_assignment();

do $$
declare def text; anchor text;
begin
 def:=pg_get_functiondef('public.auto_assign_order(uuid)'::regprocedure);
 anchor:='if not found then return null; end if;';
 if strpos(def,anchor)=0 then raise exception 'Unknown auto_assign_order'; end if;
 execute replace(def,anchor,anchor||' if v_order.item_recovery_id is not null then return null; end if;');
 def:=pg_get_functiondef('public.dispatch_sweep()'::regprocedure);
 anchor:='select o.id from public.orders o left join public.zones z on z.id=o.zone';
 if strpos(def,anchor)=0 then raise exception 'Unknown dispatch_sweep'; end if;
 execute replace(def,anchor||E'\n     where o.status',anchor||E'\n     where o.item_recovery_id is null and o.status');
 def:=pg_get_functiondef('public.advance_order_status(uuid,public.order_status_type,text)'::regprocedure);
 anchor:='when v_order.status = ''placed''           and p_new_status = ''cancelled''';
 if strpos(def,anchor)=0 then raise exception 'Unknown order cancellation guard'; end if;
 execute replace(def,anchor,$branch$when p_new_status='cancelled' and v_actor='customer' and v_order.status in ('accepted','preparing')
        and exists(select from private.order_item_recoveries p where p.id=v_order.item_recovery_id
          and p.status='cancelled' and p.decided_by=v_user) then true
    $branch$||anchor);
end $$;

-- Per-order recovery symptoms share the dispatcher's existing auditable incident
-- queue. Paid cancellations remain owned until the payment authority records the refund.
create function private.item_recovery_issue(o public.orders) returns text
language sql stable set search_path='' as $$
 select case when p.status='pending' and p.id=o.item_recovery_id and p.expires_at<=statement_timestamp()
   then 'item_recovery_expired'
   when p.status='cancelled' and o.status in ('cancelled','rejected') and o.payment_method='card' and o.payment_status='paid'
   then 'item_refund_review' end
 from private.order_item_recoveries p where p.order_id=o.id order by p.created_at desc,p.id desc limit 1;
$$;
revoke all on function private.item_recovery_issue(public.orders) from public,anon,authenticated;
do $$
declare def text; anchor text;
begin
 def:=pg_get_functiondef('private.sync_order_ops_exceptions()'::regprocedure);
 anchor:='  ), candidates as (';
 if strpos(def,anchor)=0 then raise exception 'Unknown incident candidate list'; end if;
 execute replace(def,anchor,$stock$    union all
    select o.id,case when p.status='pending' then 'item_recovery_expired' else 'item_refund_review' end,
      coalesce(p.decided_at,p.expires_at)
    from private.order_item_recoveries p join public.orders o on o.id=p.order_id
    where (p.status='pending' and o.item_recovery_id=p.id and p.expires_at<=now())
      or (p.status='cancelled' and o.status in ('cancelled','rejected') and o.payment_method='card' and o.payment_status='paid')
$stock$||anchor);
 def:=pg_get_functiondef('public.get_my_order_recovery(uuid)'::regprocedure);
 anchor:='and e.resolved_at is null';
 if strpos(def,anchor)=0 then raise exception 'Unknown customer delivery recovery filter'; end if;
 execute replace(def,anchor,anchor||' and exists(select from unnest(e.reasons) r where r not in (''item_recovery_expired'',''item_refund_review''))');
end $$;

-- Keep independent stock, restaurant acknowledgement and rider symptoms from
-- masking each other, even when a single incident has several reason codes.
create or replace function private.order_ops_recovered(p_order uuid,p_reasons text[]) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select private.item_recovery_issue(o) is null and (
   o.status in ('picked_up','out_for_delivery','delivered','cancelled','rejected') or (
     (not ('restaurant_confirmation'=any(p_reasons)) or not private.restaurant_ack_pending(o.id,o.status::text))
     and (not exists(select from unnest(p_reasons) r where r not in
        ('restaurant_confirmation','item_recovery_expired','item_refund_review','item_cancelled'))
        or exists(select from public.order_assignments a where a.order_id=o.id and a.driver_id=o.assigned_driver_id and a.status='accepted'))
   )) from public.orders o where o.id=p_order;
$$;
revoke all on function private.order_ops_recovered(uuid,text[]) from public,anon,authenticated;
