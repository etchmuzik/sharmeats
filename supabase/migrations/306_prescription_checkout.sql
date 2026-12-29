-- No prescription approval flow exists yet. Stock, merchant visibility and
-- prescription status are independent. Keep the catalogue and OTC items intact.
-- Patch the effective definitions as in 248 so the existing pricing, payment,
-- access, locking and receipt replay paths stay in place.
do $migration$
declare
  patch record;
  definition text;
  -- Existing clients understand ITEM_UNAVAILABLE. Never trust cart flags.
  refuse_rx text := $guard$
      if v_item.requires_prescription then
        raise exception 'ITEM_UNAVAILABLE' using errcode='23514', detail='PRESCRIPTION_REQUIRED';
      end if;
$guard$;
begin
  for patch in select * from (values
    -- Checkout has already recovered any committed idempotency key, checked
    -- venue visibility and locked the matching catalogue item at this point.
    ('public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer)',
      'if not found then continue; end if;',
      'if not found then continue; end if;' || refuse_rx),
    -- The writer must independently refuse the line before snapshot or charge.
    ('private.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[])',
      'if not public.item_in_stock(v_item) then',
      refuse_rx || '    if not public.item_in_stock(v_item) then'),
    -- Reorders and saved carts report the excluded line, preserving other items.
    ('public.prepare_cart(uuid,jsonb)',
      'if not public.item_in_stock(v_item) then',
      'if v_item.requires_prescription or not public.item_in_stock(v_item) then'),
    -- Keep preview consistent with the locked lookup shared by legacy and
    -- reviewed proposals and the customer approval of a pending proposal.
    ('public.preview_order_item_recovery(uuid,integer,jsonb,uuid)',
      'and public.item_in_stock(i);',
      'and public.item_in_stock(i) and not i.requires_prescription;'),
    ('private.item_replacement_snapshot(public.orders,jsonb,uuid)',
      'and public.item_in_stock(i) for update;',
      'and public.item_in_stock(i) and not i.requires_prescription for update;'),
    -- Send already excludes Rx (277). Recheck saved choices before consuming
    -- a group in case the catalogue changed since send. Checkout checks again.
    ('public.meal_group(text,uuid,uuid,jsonb,bigint,uuid)',
      'update private.meal_groups set collected_by=p_attempt where invite=room.invite;',
      $collect$if exists (
      select from private.meal_requests m
      cross join lateral jsonb_array_elements(m.choices) choice
      join public.menu_items i on i.id=(choice->>'item')::uuid
      where m.invite=room.invite and i.requires_prescription
    ) then raise exception 'GROUP_CHANGED'; end if;
    update private.meal_groups set collected_by=p_attempt where invite=room.invite;$collect$)
  ) as changes(signature, needle, replacement) loop
    definition := pg_get_functiondef(patch.signature::regprocedure);
    if (length(definition)-length(replace(definition,patch.needle,''))) / length(patch.needle) <> 1 then
      raise exception 'Unexpected prescription guard location in %', patch.signature;
    end if;
    execute replace(definition,patch.needle,patch.replacement);
  end loop;
end;
$migration$;
