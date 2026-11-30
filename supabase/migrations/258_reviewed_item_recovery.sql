-- Use the same catalogue snapshot when staff preview a replacement, send it
-- under a row lock, and the customer later approves it.
create function private.item_replacement_line(candidate public.menu_items, line jsonb)
returns jsonb language sql immutable strict set search_path='' as $$
 select jsonb_build_object(
   'itemId',candidate.id,'name',candidate.name,'quantity',(line->>'quantity')::int,
   'basePriceEgp',candidate.price_egp,'lineTotalEgp',candidate.price_egp*(line->>'quantity')::int,
   'modifierChoices','[]'::jsonb,'notes',line->'notes','sku',candidate.sku,'barcode',candidate.barcode,
   'unit',candidate.unit,'requiresPrescription',candidate.requires_prescription,
   'flags',to_jsonb(candidate.flags),'description',candidate.description);
$$;
revoke all on function private.item_replacement_line(public.menu_items,jsonb) from public,anon,authenticated;

create or replace function private.item_replacement_snapshot(o public.orders,line jsonb,replacement uuid)
returns jsonb language plpgsql set search_path='' as $$
declare candidate public.menu_items;
begin
 if replacement is null then return null; end if;
 select * into candidate from public.menu_items i where i.id=replacement and i.restaurant_id=o.restaurant_id
   and public.item_in_stock(i) for update;
 if not found or candidate.id::text=line->>'itemId' then raise exception 'REPLACEMENT_UNAVAILABLE' using errcode='23514'; end if;
 return private.item_replacement_line(candidate,line);
end $$;

create function public.preview_order_item_recovery(p_order_id uuid,p_line_index integer,p_expected_line jsonb,p_replacement_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 o public.orders; latest private.order_item_recoveries; line jsonb; candidate jsonb;
 selected_mode text := 'cancel_reorder'; reason text;
begin
 select * into o from public.orders where id=p_order_id;
 if not found or auth.uid() is null or not coalesce(public.is_merchant_staff(o.restaurant_id),false)
    or not exists(select from public.users where id=auth.uid() and not is_blocked) then
   raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 if o.status not in ('accepted','preparing') or not (o.payment_method='cash_on_delivery' and o.payment_status='pending'
    or o.payment_method='card' and o.payment_status='paid') then raise exception 'ORDER_CHANGED' using errcode='23514'; end if;
 line:=o.items->p_line_index;
 if p_line_index is null or p_line_index<0 or line is null or jsonb_typeof(line)<>'object' or line is distinct from p_expected_line then
   raise exception 'ORDER_LINE_CHANGED' using errcode='23514'; end if;
 select * into latest from private.order_item_recoveries where order_id=o.id order by created_at desc,id desc limit 1;
 if o.item_recovery_id is not null and (latest.id is distinct from o.item_recovery_id or latest.line_index<>p_line_index
     or latest.status<>'pending' or latest.expires_at>statement_timestamp()) then
   raise exception 'PROPOSAL_CHANGED' using errcode='23514'; end if;
 if p_replacement_id is null then
   reason:='cancel_requested';
 else
   select private.item_replacement_line(i,line) into candidate from public.menu_items i
    where i.id=p_replacement_id and i.restaurant_id=o.restaurant_id and i.id::text<>line->>'itemId' and public.item_in_stock(i);
   if candidate is null then reason:='unavailable';
   elsif candidate->'lineTotalEgp' is distinct from line->'lineTotalEgp' then reason:='different_price';
   elsif private.item_recovery_order_item(o,p_line_index,line) is not null and private.simple_item_replacement(o,line,candidate) then
     reason:='can_replace'; selected_mode:='replace';
   else reason:='requires_new_checkout'; end if;
 end if;
 return jsonb_build_object('order_id',o.id,'line_index',p_line_index,'original_line',line,'replacement_id',p_replacement_id,
   'replacement_line',candidate,'order_total_egp',o.total_egp,'previous_id',latest.id,'mode',selected_mode,'reason',reason);
end $$;
revoke all on function public.preview_order_item_recovery(uuid,integer,jsonb,uuid) from public,anon;
grant execute on function public.preview_order_item_recovery(uuid,integer,jsonb,uuid) to authenticated;

create function public.propose_reviewed_order_item_recovery(p_order_id uuid,p_line_index integer,p_expected_line jsonb,
 p_replacement_id uuid,p_previous_id uuid,p_expected_preview jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders; latest private.order_item_recoveries; verified jsonb; receipt jsonb; expected_mode text;
begin
 -- The established order lock serializes parallel submissions and staff changes.
 select * into o from public.orders where id=p_order_id and public.is_merchant_staff(restaurant_id)
    and exists(select from public.users where id=auth.uid() and not is_blocked) for update;
 if not found then
   raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 expected_mode:=case when p_replacement_id is null then 'cancel_reorder' else 'replace' end;
 if p_expected_preview is null or (p_expected_preview->>'mode') is distinct from expected_mode
    or (p_expected_preview->>'reason') is distinct from (case when p_replacement_id is null then 'cancel_requested' else 'can_replace' end)
    or p_expected_preview->>'order_id' is distinct from p_order_id::text
    or p_expected_preview->>'line_index' is distinct from p_line_index::text
    or p_expected_preview->'original_line' is distinct from p_expected_line
    or p_expected_preview->>'replacement_id' is distinct from p_replacement_id::text
    or p_expected_preview->>'previous_id' is distinct from p_previous_id::text then
   raise exception 'RECOVERY_PREVIEW_CHANGED' using errcode='23514'; end if;
 select * into latest from private.order_item_recoveries where order_id=o.id order by created_at desc,id desc limit 1;
 if latest.id is not null and latest.previous_id is not distinct from p_previous_id and latest.line_index=p_line_index
    and latest.original_line=p_expected_line and latest.replacement_id is not distinct from p_replacement_id
    and latest.mode=expected_mode and latest.order_total_egp::text=p_expected_preview->>'order_total_egp'
    and to_jsonb(latest.replacement_line) is not distinct from nullif(p_expected_preview->'replacement_line','null'::jsonb) then
   return private.item_recovery_view(latest,o);
 end if;
 verified:=public.preview_order_item_recovery(p_order_id,p_line_index,p_expected_line,p_replacement_id);
 if verified is distinct from p_expected_preview then raise exception 'RECOVERY_PREVIEW_CHANGED' using errcode='23514'; end if;
 receipt:=public.propose_order_item_recovery(p_order_id,p_line_index,p_expected_line,p_replacement_id,p_previous_id);
 -- Recheck the locked write: concurrent stock, recipe or price changes roll
 -- back the request, its order hold, and any notification queued by the writer.
 if receipt->>'mode' is distinct from expected_mode or receipt->'replacement_line' is distinct from verified->'replacement_line'
    or receipt->'order_total_egp' is distinct from verified->'order_total_egp' then
   raise exception 'RECOVERY_PREVIEW_CHANGED' using errcode='23514'; end if;
 return receipt;
end $$;
revoke all on function public.propose_reviewed_order_item_recovery(uuid,integer,jsonb,uuid,uuid,jsonb) from public,anon;
grant execute on function public.propose_reviewed_order_item_recovery(uuid,integer,jsonb,uuid,uuid,jsonb) to authenticated;
