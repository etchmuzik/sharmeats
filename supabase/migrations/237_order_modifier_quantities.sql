-- Every existing option is a single choice. Kitchen-owned repeats are available
-- on non-negative extras only; grouped sizes and removals stay mutually distinct.
alter table public.modifier_options add column max_quantity integer not null default 1
 check (max_quantity between 1 and 99);

do $$
declare def text := pg_get_functiondef('public.merchant_save_modifier_group(uuid,uuid,text,text,boolean,integer,integer,jsonb)'::regprocedure);
 anchor text := '  return v_id;';
begin
 if strpos(def,anchor)=0 then raise exception 'Unknown group editor return'; end if;
 execute replace(def,anchor,$caps$  -- Old editors omit the cap on ordinary edits. A change away from repeatable extras resets it.
  if exists(select from jsonb_array_elements(p_options) entry where entry ? 'max_quantity' and
     case when jsonb_typeof(entry->'max_quantity')='number' then
       (entry->>'max_quantity')::numeric not between 1 and 99 or trunc((entry->>'max_quantity')::numeric)<>(entry->>'max_quantity')::numeric
       or ((entry->>'max_quantity')::numeric>1 and (p_style<>'addons' or (entry->>'price_delta_egp')::int<0))
     else true end) then raise exception 'INVALID_MODIFIER_QUANTITY_LIMIT' using errcode='23514'; end if;
  update public.modifier_options opt set max_quantity=case when p_style<>'addons' or opt.price_delta_egp<0 then 1
     else coalesce((entry->>'max_quantity')::numeric::int,opt.max_quantity) end
    from jsonb_array_elements(p_options) entry where opt.modifier_id=p_group_id and opt.id=(entry->>'id')::uuid;
$caps$||anchor);
end $$;

-- The same projection prices the review, checks the final choice-level quote
-- and writes both historical ticket formats. Clipping is for cart review only:
-- the final wrapper rejects any changed count before any order can be created.
create function private.cart_modifier_amounts(p_item uuid, p_ids uuid[], p_quantities jsonb)
returns table(delta int, snapshots jsonb, kept_ids uuid[], prices jsonb, adjusted boolean, unavailable boolean)
language sql stable security invoker set search_path = '' as $$
  with input as (
    select case when jsonb_typeof(p_quantities) = 'object' then p_quantities else '{}'::jsonb end as counts
  ), requested as (
    select opt.id, opt.name, opt.price_delta_egp, opt.sort_order, grp.id as group_id, grp.name as group_name,
      grp.sort_order as group_sort, public.option_in_stock(opt) as available,
      case when grp.style = 'addons' and opt.price_delta_egp >= 0 then opt.max_quantity else 1 end as cap,
      case when not (input.counts ? opt.id::text) then 1
           when jsonb_typeof(input.counts->opt.id::text) = 'number' then (input.counts->>opt.id::text)::numeric
      end as requested_qty
    from public.modifier_options opt
    join public.modifiers grp on grp.id = opt.modifier_id
    cross join input
    where grp.item_id = p_item and opt.id = any(p_ids)
  ), quantities as (
    select requested.*, least(cap, greatest(1, coalesce(trunc(requested_qty), 1)))::int as qty
      from requested
  ), choices as (
    select quantities.*, price_delta_egp * qty as extended_price,
      jsonb_build_object(
        'optionId', id, 'modifierId', group_id, 'modifierName', group_name,
        'optionName', case when qty = 1 then name else qty::text || ' × ' || name end,
        'priceDeltaEgp', price_delta_egp * qty
      ) || case when qty = 1 then '{}'::jsonb else jsonb_build_object(
        'quantity', qty, 'catalogOptionName', name, 'unitPriceDeltaEgp', price_delta_egp
      ) end as snapshot
    from quantities
  )
  select coalesce(sum(extended_price) filter (where available), 0)::int,
         coalesce(jsonb_agg(snapshot order by group_sort, group_id, sort_order, id) filter (where available), '[]'::jsonb),
         coalesce(array_agg(id) filter (where available), '{}'::uuid[]),
         coalesce(jsonb_object_agg(id::text, extended_price) filter (where available), '{}'::jsonb),
         coalesce(bool_or(qty is distinct from requested_qty), false)
           or coalesce(jsonb_typeof(p_quantities) <> 'object', false)
           or exists(select from input, jsonb_object_keys(input.counts) key where not (key = any(coalesce(p_ids, '{}')::text[]))),
         coalesce(bool_or(not available), false)
    from choices;
$$;
revoke all on function private.cart_modifier_amounts(uuid,uuid[],jsonb) from public,anon,authenticated;

do $$
declare
 prep text:=pg_get_functiondef('public.prepare_cart(uuid,jsonb)'::regprocedure);
 place text:=pg_get_functiondef('public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer)'::regprocedure);
 writer text:=pg_get_functiondef('private.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[])'::regprocedure);
 start_at int; end_at int; declaration text;
begin
 declaration:='  v_mod_delta int;';
 if strpos(prep,declaration)=0 then raise exception 'Unknown prepare_cart declarations'; end if;
 prep:=replace(prep,declaration,declaration||E'\n  v_qty_changed boolean;');
 start_at:=strpos(prep,'    select coalesce(sum(mo.price_delta_egp), 0),');
 end_at:=strpos(prep,'    if array_length(v_opt_ids, 1)');
 if start_at=0 or end_at<=start_at then raise exception 'Unknown prepare_cart option projection'; end if;
 execute overlay(prep placing $review$    select c.delta,c.snapshots,c.kept_ids,c.adjusted into v_mod_delta,v_mods_snap,v_kept_ids,v_qty_changed
      from private.cart_modifier_amounts(v_item.id,v_opt_ids,v_line->'modifier_quantities') c;
    if v_qty_changed then v_issues:=v_issues||jsonb_build_object('code','MODIFIER_QUANTITY_CHANGED','index',v_idx,'itemId',v_item.id,'name',v_item.name); end if;
$review$ from start_at for end_at-start_at);

 declaration:='  v_has_unavailable boolean;';
 if strpos(place,declaration)=0 then raise exception 'Unknown place_order declarations'; end if;
 place:=replace(place,declaration,declaration||E'\n  v_qty_changed boolean;');
 start_at:=strpos(place,'      select coalesce(jsonb_object_agg(o.id::text,o.price_delta_egp)');
 end_at:=strpos(place,'      if v_has_unavailable then');
 if start_at=0 or end_at<=start_at then raise exception 'Unknown checkout option projection'; end if;
 execute overlay(place placing $verify$      select c.prices,c.unavailable,c.adjusted into v_prices,v_has_unavailable,v_qty_changed
        from private.cart_modifier_amounts(v_item.id,array(select value::uuid from jsonb_array_elements_text(v_line->'modifier_option_ids')),
           v_line->'modifier_quantities') c;
      if v_qty_changed then raise exception 'MODIFIER_QUANTITY_INVALID' using errcode='23514'; end if;
$verify$ from start_at for end_at-start_at);

 start_at:=strpos(writer,'    select coalesce(sum(mo.price_delta_egp), 0),');
 end_at:=strpos(writer,'    v_line_total :=');
 if start_at=0 or end_at<=start_at then raise exception 'Unknown private order writer projection'; end if;
 execute overlay(writer placing $ticket$    select c.delta,c.snapshots into v_mod_delta,v_mods_snap from
      private.cart_modifier_amounts(v_item.id,v_opt_ids,v_line->'modifier_quantities') c;
$ticket$ from start_at for end_at-start_at);
end $$;

-- Cross-device carts keep identity and requested counts only. Actual catalog
-- limits are checked on restore, since a manager may change them between visits.
do $migration$
declare
  definition text := pg_get_functiondef('public.upsert_my_cart(uuid,jsonb,text,bigint)'::regprocedure);
  anchor text := '    -- Bound the per-line note';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Unknown saved cart line validator'; end if;
  execute replace(definition, anchor, $validate$
    if v_line ? 'modifier_quantities' then
      if jsonb_typeof(v_line->'modifier_quantities') <> 'object' then
        raise exception 'INVALID_CART' using errcode = '23514';
      end if;
      if exists (
        select from jsonb_each(v_line->'modifier_quantities') as counts(option_id, quantity)
         where not coalesce(v_line->'modifier_option_ids' ? option_id, false)
            or case when jsonb_typeof(quantity) = 'number'
                    then quantity::numeric not between 1 and 99 or quantity::numeric <> trunc(quantity::numeric)
                    else true end
      ) then raise exception 'INVALID_CART' using errcode = '23514'; end if;
    end if;
$validate$ || anchor);
end;
$migration$;
comment on column public.customer_carts.items is
  'Identity-only cart lines can carry item_id, quantity, modifier_option_ids, optional per-option modifier_quantities and notes. The current catalog determines all prices on restore and checkout.';
