-- A merchant can rename an existing option while preserving its ID and price.
-- Compare the names a customer last approved under the checkout's item, group,
-- and option locks. An already committed receipt still wins on a retry.
do $migration$
declare
  definition text := pg_get_functiondef('public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer)'::regprocedure);
  anchor text := '      if (v_line ? ''expected_base_price_egp''';
  consent_check text := $check$      if (v_line ? 'expected_item_name' and v_line->>'expected_item_name' is distinct from v_item.name)
         or (v_line ? 'expected_modifier_labels' and exists (
           select from public.modifier_options o join public.modifiers m on m.id = o.modifier_id
            where m.item_id = v_item.id
              and o.id in (select value::uuid from jsonb_array_elements_text(v_line->'modifier_option_ids'))
              and (v_line->'expected_modifier_labels'->(o.id::text)) is distinct from jsonb_build_array(m.name,o.name)
         )) then
        raise exception 'ORDER_SELECTION_CHANGED' using errcode = '23514';
      end if;
$check$;
begin
  if strpos(definition,anchor) = 0 then raise exception 'Unknown checkout price comparison'; end if;
  execute replace(definition,anchor,consent_check || anchor);
end;
$migration$;
