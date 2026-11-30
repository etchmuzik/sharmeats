-- Old receipts lack a positional link. New checkout snapshots record the same
-- zero-based position on the JSON receipt and its normalized kitchen line.
alter table public.order_items add column receipt_line_index integer check (receipt_line_index >= 0);
create unique index order_items_receipt_line_idx on public.order_items(order_id, receipt_line_index)
  where receipt_line_index is not null;

create function private.item_recovery_order_item(o public.orders, p_line_index integer, p_line jsonb)
returns uuid language sql stable set search_path = '' as $$
  with matching as (
    select i.id, i.receipt_line_index
    from public.order_items i
    where p_line_index >= 0 and p_line = o.items->p_line_index and i.order_id = o.id
      and i.catalog_item_id::text = p_line->>'itemId' and i.name_snapshot = p_line->>'name'
      and i.quantity = (p_line->>'quantity')::integer and i.unit_price_snapshot = (p_line->>'basePriceEgp')::integer
      and i.line_total = (p_line->>'lineTotalEgp')::integer and i.modifiers_snapshot = coalesce(p_line->'modifierChoices','[]')
      and i.notes is not distinct from (p_line->>'notes')
      and (not (p_line ? 'sku') or i.sku_snapshot is not distinct from (p_line->>'sku'))
      and (not (p_line ? 'barcode') or i.barcode_snapshot is not distinct from (p_line->>'barcode'))
      and (not (p_line ? 'unit') or i.unit_snapshot is not distinct from (p_line->>'unit'))
      and (not (p_line ? 'requiresPrescription') or coalesce(i.requires_prescription_snapshot,false) = (p_line->>'requiresPrescription')::boolean)
  )
  select coalesce(
    (select id from matching where receipt_line_index = p_line_index),
    (select (array_agg(id))[1] from matching where receipt_line_index is null
      having count(*) = 1 and not exists(select from public.order_items i where i.order_id=o.id and i.receipt_line_index is not null)
      and (select count(*) from jsonb_array_elements(o.items) l where l = p_line) = 1)
  )
$$;
revoke all on function private.item_recovery_order_item(public.orders,integer,jsonb) from public,anon,authenticated;

do $migration$
declare
  writer text := pg_get_functiondef('private.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[])'::regprocedure);
  proposer text := pg_get_functiondef('public.propose_order_item_recovery(uuid,integer,jsonb,uuid,uuid)'::regprocedure);
  decision text := pg_get_functiondef('public.decide_order_item_recovery(uuid,text)'::regprocedure);
  changes record;
  old_match text;
  decision_guard text := 'if p.mode<>''replace'' or p.original_line is distinct from o.items->p.line_index';
begin
  for changes in select * from (values
    ('requires_prescription boolean) on commit drop',
      'requires_prescription boolean, receipt_line_index integer generated always as identity (minvalue 0 start with 0)) on commit drop'),
    ('for v_line in select * from jsonb_array_elements(p_cart) loop',
      'for v_line in select elem from jsonb_array_elements(p_cart) with ordinality as input(elem,pos) order by pos loop'),
    ('''requiresPrescription'', requires_prescription)) from _lines',
      '''requiresPrescription'', requires_prescription) order by receipt_line_index) from _lines'),
    ('unit_snapshot, requires_prescription_snapshot)', 'unit_snapshot, requires_prescription_snapshot, receipt_line_index)'),
    ('sku, barcode, unit, requires_prescription from _lines', 'sku, barcode, unit, requires_prescription, receipt_line_index from _lines')
  ) as replacements(before,after) loop
    if (length(writer) - length(replace(writer,changes.before,''))) / length(changes.before) <> 1 then
      raise exception 'Unknown checkout line writer for %',changes.before;
    end if;
    writer := replace(writer,changes.before,changes.after);
  end loop;
  execute writer;
  old_match := $match$select oi.id into item_row from public.order_items oi where oi.order_id=o.id and oi.catalog_item_id::text=line->>'itemId'
   and oi.name_snapshot=line->>'name' and oi.quantity=(line->>'quantity')::int and oi.unit_price_snapshot=(line->>'basePriceEgp')::int
   and oi.line_total=(line->>'lineTotalEgp')::int and oi.modifiers_snapshot=coalesce(line->'modifierChoices','[]')
   and oi.notes is not distinct from (line->>'notes') order by oi.id limit 1 for update;$match$;
  if strpos(proposer,old_match)=0 or strpos(decision,decision_guard)=0 then raise exception 'Unknown recovery line authority'; end if;
  execute replace(proposer,old_match,'select oi.id into item_row from public.order_items oi
    where oi.id=private.item_recovery_order_item(o,p_line_index,line) for update;');
  execute replace(decision,decision_guard,'if p.mode<>''replace'' or p.order_item_id is null
     or p.order_item_id is distinct from private.item_recovery_order_item(o,p.line_index,p.original_line)
     or p.original_line is distinct from o.items->p.line_index');
end $migration$;
-- An older pending proposal may already contain the UUID chosen from a tie.
-- Keep the customer hold and original receipt, but withhold unsafe approval.
update private.order_item_recoveries p set mode='cancel_reorder',order_item_id=null
from public.orders o where o.id=p.order_id and o.item_recovery_id=p.id and p.status='pending' and p.mode='replace'
  and (p.order_item_id is null or p.order_item_id is distinct from private.item_recovery_order_item(o,p.line_index,p.original_line));
notify pgrst,'reload schema';
