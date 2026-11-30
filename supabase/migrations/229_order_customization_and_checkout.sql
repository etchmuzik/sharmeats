-- A merchant can take one add-on off sale. Preserve the option identity on old
-- receipts and saved carts. Existing options start in their current on-sale state.
alter table public.modifier_options add column is_available boolean not null default true;

create function public.merchant_set_modifier_option_available(p_option_id uuid, p_available boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.modifier_options opt set is_available = p_available
    from public.modifiers grp join public.menu_items item on item.id = grp.item_id
   where opt.id = p_option_id and opt.modifier_id = grp.id
     and public.is_merchant_staff(item.restaurant_id)
     and exists (select 1 from public.users u where u.id = auth.uid() and not u.is_blocked);
  if not found then raise exception 'OPTION_UNAVAILABLE_TO_STAFF' using errcode = '42501'; end if;
end;
$$;
revoke all on function public.merchant_set_modifier_option_available(uuid, boolean) from public, anon;
grant execute on function public.merchant_set_modifier_option_available(uuid, boolean) to authenticated;

-- Save group rules and options together. Upserts change only fields the editor
-- owns, so a service-time stock toggle or existing imagery survives a menu edit.
create function public.merchant_save_modifier_group(p_item_id uuid, p_group_id uuid, p_name text,
  p_style text, p_required boolean, p_min_select integer, p_max_select integer, p_options jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
  v_count integer;
  v_defaults integer;
begin
  perform 1 from public.menu_items item where item.id = p_item_id and public.is_merchant_manager(item.restaurant_id)
    and exists (select 1 from public.users u where u.id = auth.uid() and not u.is_blocked) for update;
  if not found then raise exception 'MANAGER_REQUIRED' using errcode = '42501'; end if;
  if p_group_id is null or nullif(btrim(p_name), '') is null or p_required is null
     or p_style is null or p_style not in ('list','ingredients','addons','builder','size')
     or jsonb_typeof(p_options) is distinct from 'array' then
    raise exception 'INVALID_MODIFIER_GROUP' using errcode = '23514';
  end if;
  v_count := jsonb_array_length(p_options);
  if v_count < 1 or v_count > 100 or p_min_select is null or p_max_select is null
     or p_min_select < 0 or p_max_select < greatest(1, p_min_select) or p_max_select > v_count then
    raise exception 'INVALID_MODIFIER_LIMITS' using errcode = '23514';
  end if;
  if exists (select 1 from jsonb_array_elements(p_options) o where nullif(btrim(o->>'name'), '') is null
     or jsonb_typeof(o->'id') is distinct from 'string' or jsonb_typeof(o->'price_delta_egp') is distinct from 'number'
     or jsonb_typeof(o->'is_default') is distinct from 'boolean')
     or (select count(distinct (o->>'id')::uuid) from jsonb_array_elements(p_options) o) <> v_count then
    raise exception 'INVALID_MODIFIER_OPTION' using errcode = '23514';
  end if;
  select count(*) into v_defaults from jsonb_array_elements(p_options) o where (o->>'is_default')::boolean;
  if v_defaults > p_max_select then raise exception 'TOO_MANY_DEFAULTS' using errcode = '23514'; end if;
  insert into public.modifiers as grp (id, item_id, name, style, required, min_select, max_select, sort_order)
    values (p_group_id, p_item_id, btrim(p_name), p_style, p_required, p_min_select, p_max_select,
      (select coalesce(max(sort_order),-1)+1 from public.modifiers where item_id = p_item_id))
    on conflict (id) do update set name = excluded.name, style = excluded.style, required = excluded.required,
      min_select = excluded.min_select, max_select = excluded.max_select where grp.item_id = p_item_id returning id into v_id;
  if v_id is null then raise exception 'INVALID_MODIFIER_GROUP' using errcode = '23514'; end if;
  insert into public.modifier_options as opt (id, modifier_id, name, price_delta_egp, is_default, sort_order)
    select (o->>'id')::uuid, p_group_id, btrim(o->>'name'), (o->>'price_delta_egp')::int,
      (o->>'is_default')::boolean, idx - 1 from jsonb_array_elements(p_options) with ordinality as x(o,idx)
    on conflict (id) do update set name = excluded.name, price_delta_egp = excluded.price_delta_egp,
      is_default = excluded.is_default, sort_order = excluded.sort_order where opt.modifier_id = p_group_id;
  get diagnostics v_count = row_count;
  if v_count <> jsonb_array_length(p_options) then raise exception 'INVALID_MODIFIER_OPTION' using errcode = '23514'; end if;
  delete from public.modifier_options opt where modifier_id = p_group_id and not exists
    (select 1 from jsonb_array_elements(p_options) o where (o->>'id')::uuid = opt.id);
  return v_id;
end;
$$;
revoke all on function public.merchant_save_modifier_group(uuid,uuid,text,text,boolean,integer,integer,jsonb) from public, anon;
grant execute on function public.merchant_save_modifier_group(uuid,uuid,text,text,boolean,integer,integer,jsonb) to authenticated;

-- Amounts shown by checkout use the merchant, delivery rule, current promo and
-- platform fee policy from the same database as the final order. An address
-- must be owned by the caller even though calculating the fee is privileged.
create function public.quote_checkout(p_restaurant_id uuid, p_address_id uuid, p_subtotal_egp integer,
  p_tip_egp integer default 0, p_promo_code text default null)
returns table(delivery_fee_egp integer, service_fee_egp integer, small_order_fee_egp integer, discount_egp integer,
  total_egp integer, minimum_order_egp integer, below_minimum boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_address public.addresses;
  v_mode text;
  v_pct integer;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode = '23514'; end if;
  if p_subtotal_egp is null or p_subtotal_egp < 0 then raise exception 'INVALID_SUBTOTAL' using errcode = '23514'; end if;
  select r.min_order_egp into minimum_order_egp from public.restaurants r where r.id = p_restaurant_id
    and r.is_active and public.user_can_view_vertical(auth.uid(), r.vertical_id);
  if not found then raise exception 'MERCHANT_NOT_FOUND' using errcode = '23514'; end if;
  select * into v_address from public.addresses a where a.id = p_address_id and a.user_id = auth.uid();
  if not found then raise exception 'ADDRESS_NOT_FOUND' using errcode = '23514'; end if;
  delivery_fee_egp := public.quote_delivery_fee(p_restaurant_id, v_address.geo, p_subtotal_egp);
  discount_egp := public.validate_promo(p_promo_code, p_subtotal_egp);
  select (s.value #>> '{}')::int into v_pct from public.platform_settings s where s.key = 'service_fee_pct';
  service_fee_egp := greatest(0, round(p_subtotal_egp::numeric * coalesce(v_pct,0) / 100))::int;
  small_order_fee_egp := 0;
  below_minimum := p_subtotal_egp < coalesce(minimum_order_egp,0);
  if below_minimum then
    select s.value #>> '{}' into v_mode from public.platform_settings s where s.key = 'small_order_fee_mode';
    if v_mode = 'fee' then
      select greatest(0,coalesce((select (s.value #>> '{}')::int from public.platform_settings s
        where s.key = 'small_order_fee_egp'),0)) into small_order_fee_egp;
      below_minimum := false;
    end if;
  end if;
  total_egp := greatest(0,p_subtotal_egp + delivery_fee_egp + service_fee_egp + small_order_fee_egp
    + greatest(0,p_tip_egp) - discount_egp);
  return next;
end;
$$;
revoke all on function public.quote_checkout(uuid,uuid,integer,integer,text) from public, anon;
grant execute on function public.quote_checkout(uuid,uuid,integer,integer,text) to authenticated;

-- Start with the deployed preparation function (including its visibility guards).
-- Unavailable options follow the existing removed-option review flow. Required
-- and optional minimums and maximums match the placement validator.
do $$
declare
  v_def text := pg_get_functiondef('public.prepare_cart(uuid,jsonb)'::regprocedure);
  v_join text := 'where mo.id = any(v_opt_ids) and m.item_id = v_item.id;';
  v_start integer;
  v_end integer;
begin
  if strpos(v_def,v_join) = 0 then raise exception 'Unknown prepare_cart option join'; end if;
  v_def := replace(v_def,v_join,'where mo.id = any(v_opt_ids) and m.item_id = v_item.id and mo.is_available;');
  v_start := strpos(v_def,'and m.required');
  v_end := strpos(v_def,'if array_length(v_missing_required, 1)');
  if v_start = 0 or v_end <= v_start then raise exception 'Unknown prepare_cart choice limits'; end if;
  v_def := overlay(v_def placing $limits$and exists (
         select count(*) from public.modifier_options o
          where o.modifier_id = m.id and o.id = any(v_kept_ids)
         having (m.required and count(*) < greatest(1,m.min_select))
             or (count(*) > 0 and count(*) < m.min_select) or count(*) > m.max_select);

    $limits$ from v_start for v_end-v_start);
  execute v_def;
end;
$$;

-- Replace only the thin wrapper. All pricing, payment gates and order writes
-- remain in the exact private.place_order body previously used by the wrapper.
drop function public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[]);
create function public.place_order(p_restaurant_id uuid, p_address_id uuid, p_cart jsonb, p_payment_method text,
  p_tip integer default 0, p_kitchen_notes text default null, p_promo_code text default null,
  p_scheduled_for timestamptz default null, p_customer_phone text default null, p_idempotency_key uuid default null,
  p_dropoff_preference public.dropoff_preference default null, p_dropoff_note text default null,
  p_aggregate_allergens public.allergy_key_type[] default null, p_expected_total_egp integer default null)
returns table(id uuid, short_code text, total_egp integer)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_line jsonb;
  v_item public.menu_items;
  v_prices jsonb;
  v_has_unavailable boolean;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = '23514'; end if;
  -- Serialize concurrent requests with the delegate's own lock. Recover a
  -- committed receipt even if menu/fees/availability changed after the response was lost.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text,0));
  if p_idempotency_key is not null then
    return query select o.id,o.short_code,o.total_egp from public.orders o
      where o.user_id = v_user and o.idempotency_key = p_idempotency_key;
    if found then return; end if;
  end if;
  if jsonb_typeof(p_cart) = 'array' and jsonb_array_length(p_cart) > 100 then
    raise exception 'CART_TOO_LARGE' using errcode = '23514';
  end if;
  -- Take the same restaurant lock first as the delegate. Item/group locks
  -- freeze rule changes and new child rows until the ticket is snapshotted.
  perform 1 from public.restaurants r where r.id = p_restaurant_id and r.is_active
    and public.user_can_view_vertical(v_user,r.vertical_id) for update;
  if found and jsonb_typeof(p_cart) = 'array' then
    for v_line in select value from jsonb_array_elements(p_cart) loop
      select * into v_item from public.menu_items i where i.id = (v_line->>'item_id')::uuid
        and i.restaurant_id = p_restaurant_id and i.is_available for update;
      if not found then continue; end if;
      perform 1 from public.modifiers m where m.item_id = v_item.id order by m.id for update;
      perform 1 from public.modifier_options o join public.modifiers m on m.id = o.modifier_id
        where m.item_id = v_item.id and o.id in (select value::uuid from jsonb_array_elements_text(v_line->'modifier_option_ids'))
        order by o.id for share of o;
      select coalesce(jsonb_object_agg(o.id::text,o.price_delta_egp),'{}'::jsonb), bool_or(not o.is_available)
        into v_prices,v_has_unavailable from public.modifier_options o join public.modifiers m on m.id = o.modifier_id
        where m.item_id = v_item.id and o.id in (select value::uuid from jsonb_array_elements_text(v_line->'modifier_option_ids'));
      if v_has_unavailable then raise exception 'MODIFIER_UNAVAILABLE' using errcode = '23514'; end if;
      if (v_line ? 'expected_base_price_egp' and v_line->'expected_base_price_egp' is distinct from to_jsonb(v_item.price_egp))
         or (v_line ? 'expected_modifier_prices' and v_line->'expected_modifier_prices' is distinct from v_prices) then
        raise exception 'ORDER_PRICE_CHANGED' using errcode = '23514';
      end if;
    end loop;
  end if;
  perform private.assert_order_modifier_invariants(p_restaurant_id,p_cart);
  select placed.id,placed.short_code,placed.total_egp into strict id,short_code,total_egp
    from private.place_order(p_restaurant_id,p_address_id,p_cart,p_payment_method,p_tip,p_kitchen_notes,p_promo_code,
      p_scheduled_for,p_customer_phone,p_idempotency_key,p_dropoff_preference,p_dropoff_note,p_aggregate_allergens) placed;
  if p_expected_total_egp is not null and total_egp is distinct from p_expected_total_egp then
    -- Raising rolls back the order, ticket, outbox and financial effects together.
    raise exception 'ORDER_PRICE_CHANGED' using errcode = '23514';
  end if;
  return next;
end;
$$;
revoke all on function public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer) from public,anon;
grant execute on function public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer) to authenticated,service_role;
