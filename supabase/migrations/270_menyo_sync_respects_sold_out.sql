-- 270_menyo_sync_respects_sold_out.sql
--
-- Menyo menu sync (mig 267) wrote Menyo's `available` flag onto every linked
-- dish and add-on on every run. A dish or add-on the restaurant marked sold
-- out in SharmEats was therefore back on sale within 15 minutes whenever
-- Menyo still listed it as available, and customers could order it.
-- Separately, a payload with no items retired every linked dish at once.
--
-- Now SharmEats remembers the last availability Menyo reported for each
-- linked dish and add-on, and the sync only follows Menyo when Menyo's own
-- answer changes. Otherwise SharmEats' current value stands. An empty
-- payload is refused while linked dishes are on sale.
--
-- Body: the live prod body (prosrc md5 bac65641bbce678742c76d75a30f59c6,
-- identical to mig 267's copy, checked 2026-12-12) with only the mig-270
-- blocks added. Same signature, so no overload; ACL re-asserted below.

do $pre$
declare v_fp text;
begin
  select md5(prosrc) into v_fp from pg_proc
   where oid = 'public.apply_menyo_menu_sync(uuid,jsonb)'::regprocedure;
  if v_fp is distinct from 'bac65641bbce678742c76d75a30f59c6' then
    raise exception '270: apply_menyo_menu_sync changed since drafting (fingerprint %); rebuild from pg_get_functiondef', v_fp;
  end if;
end
$pre$;

create table private.menyo_item_availability (
  menu_item_id    uuid primary key references public.menu_items(id) on delete cascade,
  menyo_available boolean not null,
  seen_at         timestamptz not null default now()
);
create table private.menyo_option_availability (
  option_id       uuid primary key references public.modifier_options(id) on delete cascade,
  menyo_available boolean not null,
  seen_at         timestamptz not null default now()
);
-- House rule 5b: default privileges would otherwise grant these to clients.
revoke all on table private.menyo_item_availability from public, anon, authenticated;
revoke all on table private.menyo_option_availability from public, anon, authenticated;
comment on table private.menyo_item_availability is
  'Last availability Menyo reported per linked dish. Lets apply_menyo_menu_sync tell a change made on Menyo from a sold-out toggle made in SharmEats. Mig 270.';
comment on table private.menyo_option_availability is
  'Last availability Menyo reported per linked add-on option. See private.menyo_item_availability. Mig 270.';

create function private.menyo_merged_availability(p_menyo boolean, p_seen boolean, p_current boolean)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when p_current is null then p_menyo                -- row did not exist
    when p_seen is null then p_menyo and p_current     -- first sync since mig 270: may switch off, never back on
    when p_menyo is distinct from p_seen then p_menyo  -- Menyo changed its answer: follow it
    else p_current                                     -- unchanged on Menyo: SharmEats' own toggle stands
  end
$$;
revoke all on function private.menyo_merged_availability(boolean, boolean, boolean) from public, anon, authenticated;

create or replace function public.apply_menyo_menu_sync(p_restaurant_id uuid, p_menu jsonb)
returns jsonb
language plpgsql
security definer set search_path = public, pg_temp
as $fn$
declare
  v_link        public.menyo_links;
  v_section     jsonb;
  v_item        jsonb;
  v_mod         jsonb;
  v_opt         jsonb;
  v_si          int := 0;
  v_ii          int;
  v_mi          int;
  v_oi          int;
  v_path        text;
  v_ref         text;
  v_name        text;
  v_desc        text;
  v_image       text;
  v_price       int;
  v_avail       boolean;
  v_required    boolean;
  v_min         int;
  v_max         int;
  v_delta       int;
  v_default     boolean;
  v_sort        int;
  v_flags       public.item_flag_type[];
  v_section_id  uuid;
  v_item_id     uuid;
  v_mod_id      uuid;
  v_opt_id      uuid;
  v_seen_items  text[] := '{}';
  v_seen_mods   text[];
  v_seen_opts   text[];
  -- Every Menyo id in this payload, per level. A row still linked to an id
  -- that is NOT here belongs to something deleted on Menyo, so it may be
  -- adopted by name like an unlinked row (a category deleted and recreated
  -- under the same name must not break the sync forever).
  v_in_sections text[];
  v_in_items    text[];
  v_in_mods     text[];
  v_in_opts     text[];
  v_total_items int := 0;
  n_sections_created int := 0;
  n_sections_updated int := 0;
  n_items_created    int := 0;
  n_items_updated    int := 0;
  n_items_adopted    int := 0;
  n_items_retired    int := 0;
  n_mods_written     int := 0;
  n_mods_removed     int := 0;
  n_opts_written     int := 0;
  n_opts_removed     int := 0;
  v_rows             int;
  v_summary          jsonb;
  -- Mig 270: availability merge (see private.menyo_merged_availability).
  v_cur              boolean;
  v_seen             boolean;
  v_new_avail        boolean;
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if not private.menyo_enabled() then
    raise exception 'INTEGRATION_DISABLED' using errcode = 'check_violation';
  end if;
  select * into v_link from public.menyo_links where restaurant_id = p_restaurant_id;
  if not found or v_link.status <> 'active' then
    raise exception 'MENYO_LINK_NOT_ACTIVE' using errcode = 'check_violation';
  end if;
  if p_menu is null or jsonb_typeof(p_menu -> 'sections') is distinct from 'array' then
    raise exception 'MENYO_SYNC_INVALID: sections must be an array' using errcode = 'invalid_parameter_value';
  end if;
  if octet_length(p_menu::text) > 4194304 then
    raise exception 'MENYO_SYNC_INVALID: menu exceeds 4 MB' using errcode = 'invalid_parameter_value';
  end if;
  if jsonb_array_length(p_menu -> 'sections') > 300 then
    raise exception 'MENYO_SYNC_INVALID: at most 300 sections' using errcode = 'invalid_parameter_value';
  end if;

  v_in_sections := array(select s ->> 'ref' from jsonb_array_elements(p_menu -> 'sections') s);
  v_in_items := array(
    select i ->> 'ref'
      from jsonb_array_elements(p_menu -> 'sections') s,
           jsonb_array_elements(case when jsonb_typeof(s -> 'items') = 'array' then s -> 'items' else '[]'::jsonb end) i);

  -- Mig 270: an empty menu would take every linked dish off sale. Refuse it
  -- while any linked dish is still on sale; nothing is changed.
  if coalesce(cardinality(v_in_items), 0) = 0
     and exists (select 1 from public.menu_items
                  where restaurant_id = p_restaurant_id and external_source = 'menyo' and is_available) then
    raise exception 'MENYO_SYNC_EMPTY: Menyo sent no items while linked dishes are on sale; nothing changed'
      using errcode = 'invalid_parameter_value';
  end if;

  perform private.acquire_merchant_menu_locks(array[p_restaurant_id]);
  -- Availability changes from this function are audited as an import.
  perform set_config('sharmeats.availability_source', 'import', true);

  for v_section in select value from jsonb_array_elements(p_menu -> 'sections') loop
    v_path := format('sections[%s]', v_si);
    v_si := v_si + 1;
    if jsonb_typeof(v_section) is distinct from 'object' then
      raise exception 'MENYO_SYNC_INVALID: % must be an object', v_path using errcode = 'invalid_parameter_value';
    end if;
    v_ref  := private.menyo_req_ref(v_section, v_path);
    v_name := private.menyo_req_text(v_section, 'name', 1, 120, v_path);
    v_sort := private.menyo_req_int(v_section, 'sort', 0, 100000, v_path);

    v_section_id := null;
    select id into v_section_id from public.menu_sections
     where restaurant_id = p_restaurant_id and external_source = 'menyo' and external_ref = v_ref;
    if v_section_id is null then
      select id into v_section_id from public.menu_sections
       where restaurant_id = p_restaurant_id
         and (external_ref is null or not (external_ref = any (v_in_sections)))
         and lower(btrim(name)) = lower(v_name)
       order by (external_ref is null) desc, sort_order, id limit 1;
      if v_section_id is not null then
        update public.menu_sections
           set external_source = 'menyo', external_ref = v_ref, name = v_name, sort_order = v_sort
         where id = v_section_id;
        n_sections_updated := n_sections_updated + 1;
      else
        insert into public.menu_sections (restaurant_id, name, sort_order, external_source, external_ref)
        values (p_restaurant_id, v_name, v_sort, 'menyo', v_ref)
        returning id into v_section_id;
        n_sections_created := n_sections_created + 1;
      end if;
    else
      update public.menu_sections set name = v_name, sort_order = v_sort
       where id = v_section_id and (name is distinct from v_name or sort_order is distinct from v_sort);
      get diagnostics v_rows = row_count;
      n_sections_updated := n_sections_updated + v_rows;
    end if;

    if jsonb_typeof(v_section -> 'items') is distinct from 'array' then
      raise exception 'MENYO_SYNC_INVALID: %.items must be an array', v_path using errcode = 'invalid_parameter_value';
    end if;
    v_ii := 0;
    for v_item in select value from jsonb_array_elements(v_section -> 'items') loop
      v_path := format('sections[%s].items[%s]', v_si - 1, v_ii);
      v_ii := v_ii + 1;
      v_total_items := v_total_items + 1;
      if v_total_items > 2000 then
        raise exception 'MENYO_SYNC_INVALID: at most 2000 items' using errcode = 'invalid_parameter_value';
      end if;
      v_ref   := private.menyo_req_ref(v_item, v_path);
      v_name  := private.menyo_req_text(v_item, 'name', 1, 160, v_path);
      v_desc  := private.menyo_req_text(v_item, 'description', 0, 1000, v_path);
      v_image := private.menyo_req_text(v_item, 'image', 0, 2048, v_path);
      if v_image <> '' and v_image !~* '^https://[^[:space:]]+$' then
        raise exception 'MENYO_SYNC_INVALID: %.image must be an https URL', v_path using errcode = 'invalid_parameter_value';
      end if;
      v_price := private.menyo_req_int(v_item, 'priceEgp', 1, 10000, v_path);
      v_avail := private.menyo_req_bool(v_item, 'available', v_path);
      v_sort  := private.menyo_req_int(v_item, 'sort', 0, 100000, v_path);
      if jsonb_typeof(v_item -> 'flags') is distinct from 'array'
         or exists (select 1 from jsonb_array_elements(v_item -> 'flags') f
                     where jsonb_typeof(f) <> 'string' or f #>> '{}' not in ('vegan', 'spicy')) then
        raise exception 'MENYO_SYNC_INVALID: %.flags may only contain vegan or spicy', v_path using errcode = 'invalid_parameter_value';
      end if;
      if v_ref = any (v_seen_items) then
        raise exception 'MENYO_SYNC_INVALID: item % appears twice', v_ref using errcode = 'invalid_parameter_value';
      end if;
      v_seen_items := v_seen_items || v_ref;

      v_item_id := null;
      select id into v_item_id from public.menu_items
       where restaurant_id = p_restaurant_id and external_source = 'menyo' and external_ref = v_ref;
      if v_item_id is null then
        select id into v_item_id from public.menu_items
         where restaurant_id = p_restaurant_id and section_id = v_section_id
           and (external_ref is null or not (external_ref = any (v_in_items)))
           and lower(btrim(name)) = lower(v_name)
         order by (external_ref is null) desc, sort_order, id limit 1;
        if v_item_id is not null then
          update public.menu_items set external_source = 'menyo', external_ref = v_ref where id = v_item_id;
          n_items_adopted := n_items_adopted + 1;
        end if;
      end if;

      if v_item_id is null then
        insert into public.menu_items
          (restaurant_id, section_id, name, description, price_egp, image, is_available, flags, sort_order,
           external_source, external_ref)
        values
          (p_restaurant_id, v_section_id, v_name, v_desc, v_price, v_image, v_avail,
           array(select (f #>> '{}')::public.item_flag_type from jsonb_array_elements(v_item -> 'flags') f),
           v_sort, 'menyo', v_ref)
        returning id into v_item_id;
        n_items_created := n_items_created + 1;
      else
        -- Mig 270: an item SharmEats switched off stays off until Menyo itself
        -- changes its answer (or SharmEats switches it back on).
        select mi.is_available into v_cur from public.menu_items mi where mi.id = v_item_id;
        select s.menyo_available into v_seen from private.menyo_item_availability s where s.menu_item_id = v_item_id;
        v_new_avail := private.menyo_merged_availability(v_avail, v_seen, v_cur);
        -- Flags: Menyo owns vegan/spicy only; every other flag SharmEats holds
        -- (halal, allergens, alcohol) is a safety statement and stays.
        select array(
                 select f from (
                   select unnest(coalesce(mi.flags, '{}'::public.item_flag_type[])) as f
                     from public.menu_items mi where mi.id = v_item_id
                 ) existing
                  where f::text not in ('vegan', 'spicy')
                 union
                 select (x #>> '{}')::public.item_flag_type from jsonb_array_elements(v_item -> 'flags') x
                 order by 1)
          into v_flags;
        update public.menu_items
           set section_id   = v_section_id,
               name         = v_name,
               description  = v_desc,
               price_egp    = v_price,
               image        = case when v_image = '' then image else v_image end,
               is_available = v_new_avail,
               flags        = v_flags,
               sort_order   = v_sort
         where id = v_item_id
           and (section_id, name, description, price_egp, image, is_available, flags, sort_order)
               is distinct from
               (v_section_id, v_name, v_desc, v_price, case when v_image = '' then image else v_image end,
                v_new_avail, v_flags, v_sort);
        get diagnostics v_rows = row_count;
        n_items_updated := n_items_updated + v_rows;
      end if;
      -- Mig 270: remember what Menyo said, to tell its changes from SharmEats'.
      insert into private.menyo_item_availability (menu_item_id, menyo_available)
      values (v_item_id, v_avail)
      on conflict (menu_item_id) do update
        set menyo_available = excluded.menyo_available, seen_at = now();

      -- Modifier groups
      if jsonb_typeof(v_item -> 'modifiers') is distinct from 'array' then
        raise exception 'MENYO_SYNC_INVALID: %.modifiers must be an array', v_path using errcode = 'invalid_parameter_value';
      end if;
      if jsonb_array_length(v_item -> 'modifiers') > 30 then
        raise exception 'MENYO_SYNC_INVALID: %.modifiers has more than 30 groups', v_path using errcode = 'invalid_parameter_value';
      end if;
      v_seen_mods := '{}';
      v_in_mods := array(select m ->> 'ref' from jsonb_array_elements(v_item -> 'modifiers') m);
      v_mi := 0;
      for v_mod in select value from jsonb_array_elements(v_item -> 'modifiers') loop
        v_path := format('sections[%s].items[%s].modifiers[%s]', v_si - 1, v_ii - 1, v_mi);
        v_mi := v_mi + 1;
        v_ref      := private.menyo_req_ref(v_mod, v_path);
        v_name     := private.menyo_req_text(v_mod, 'name', 1, 120, v_path);
        v_required := private.menyo_req_bool(v_mod, 'required', v_path);
        v_min      := private.menyo_req_int(v_mod, 'min', 0, 50, v_path);
        v_max      := private.menyo_req_int(v_mod, 'max', 1, 50, v_path);
        v_sort     := private.menyo_req_int(v_mod, 'sort', 0, 100000, v_path);
        if v_max < v_min then
          raise exception 'MENYO_SYNC_INVALID: %.max is below min', v_path using errcode = 'invalid_parameter_value';
        end if;
        if v_ref = any (v_seen_mods) then
          raise exception 'MENYO_SYNC_INVALID: % repeats a modifier group', v_path using errcode = 'invalid_parameter_value';
        end if;
        v_seen_mods := v_seen_mods || v_ref;

        v_mod_id := null;
        select id into v_mod_id from public.modifiers
         where item_id = v_item_id and external_source = 'menyo' and external_ref = v_ref;
        if v_mod_id is null then
          select id into v_mod_id from public.modifiers
           where item_id = v_item_id
             and (external_ref is null or not (external_ref = any (v_in_mods)))
             and lower(btrim(name)) = lower(v_name)
           order by (external_ref is null) desc, sort_order, id limit 1;
          if v_mod_id is not null then
            update public.modifiers set external_source = 'menyo', external_ref = v_ref where id = v_mod_id;
          end if;
        end if;
        if v_mod_id is null then
          insert into public.modifiers (item_id, name, required, min_select, max_select, sort_order, external_source, external_ref)
          values (v_item_id, v_name, v_required, v_min, v_max, v_sort, 'menyo', v_ref)
          returning id into v_mod_id;
          n_mods_written := n_mods_written + 1;
        else
          update public.modifiers
             set name = v_name, required = v_required, min_select = v_min, max_select = v_max, sort_order = v_sort
           where id = v_mod_id
             and (name, required, min_select, max_select, sort_order)
                 is distinct from (v_name, v_required, v_min, v_max, v_sort);
          get diagnostics v_rows = row_count;
          n_mods_written := n_mods_written + v_rows;
        end if;

        if jsonb_typeof(v_mod -> 'options') is distinct from 'array'
           or jsonb_array_length(v_mod -> 'options') > 60 then
          raise exception 'MENYO_SYNC_INVALID: %.options must be an array of at most 60', v_path using errcode = 'invalid_parameter_value';
        end if;
        v_seen_opts := '{}';
        v_in_opts := array(select o ->> 'ref' from jsonb_array_elements(v_mod -> 'options') o);
        v_oi := 0;
        for v_opt in select value from jsonb_array_elements(v_mod -> 'options') loop
          v_path := format('sections[%s].items[%s].modifiers[%s].options[%s]', v_si - 1, v_ii - 1, v_mi - 1, v_oi);
          v_oi := v_oi + 1;
          v_ref     := private.menyo_req_ref(v_opt, v_path);
          v_name    := private.menyo_req_text(v_opt, 'name', 1, 160, v_path);
          v_delta   := private.menyo_req_int(v_opt, 'priceDeltaEgp', -2000, 2000, v_path);
          v_avail   := private.menyo_req_bool(v_opt, 'available', v_path);
          v_default := private.menyo_req_bool(v_opt, 'isDefault', v_path);
          v_sort    := private.menyo_req_int(v_opt, 'sort', 0, 100000, v_path);
          if v_ref = any (v_seen_opts) then
            raise exception 'MENYO_SYNC_INVALID: % repeats an option', v_path using errcode = 'invalid_parameter_value';
          end if;
          v_seen_opts := v_seen_opts || v_ref;

          v_opt_id := null;
          select id into v_opt_id from public.modifier_options
           where modifier_id = v_mod_id and external_source = 'menyo' and external_ref = v_ref;
          if v_opt_id is null then
            select id into v_opt_id from public.modifier_options
             where modifier_id = v_mod_id
               and (external_ref is null or not (external_ref = any (v_in_opts)))
               and lower(btrim(name)) = lower(v_name)
             order by (external_ref is null) desc, sort_order, id limit 1;
            if v_opt_id is not null then
              update public.modifier_options set external_source = 'menyo', external_ref = v_ref where id = v_opt_id;
            end if;
          end if;
          if v_opt_id is null then
            insert into public.modifier_options
              (modifier_id, name, price_delta_egp, is_available, is_default, sort_order, external_source, external_ref)
            values (v_mod_id, v_name, v_delta, v_avail, v_default, v_sort, 'menyo', v_ref)
            returning id into v_opt_id;
            n_opts_written := n_opts_written + 1;
          else
            -- Mig 270: same rule as items for add-ons SharmEats switched off.
            select mo.is_available into v_cur from public.modifier_options mo where mo.id = v_opt_id;
            select s.menyo_available into v_seen from private.menyo_option_availability s where s.option_id = v_opt_id;
            v_new_avail := private.menyo_merged_availability(v_avail, v_seen, v_cur);
            update public.modifier_options
               set name = v_name, price_delta_egp = v_delta, is_available = v_new_avail,
                   -- the restock deadline only exists while unavailable
                   restock_at = case when v_new_avail then null else restock_at end,
                   is_default = v_default, sort_order = v_sort
             where id = v_opt_id
               and (name, price_delta_egp, is_available, is_default, sort_order)
                   is distinct from (v_name, v_delta, v_new_avail, v_default, v_sort);
            get diagnostics v_rows = row_count;
            n_opts_written := n_opts_written + v_rows;
          end if;
          insert into private.menyo_option_availability (option_id, menyo_available)
          values (v_opt_id, v_avail)
          on conflict (option_id) do update
            set menyo_available = excluded.menyo_available, seen_at = now();
        end loop;
        delete from public.modifier_options
         where modifier_id = v_mod_id and external_source = 'menyo' and not (external_ref = any (v_seen_opts));
        get diagnostics v_rows = row_count;
        n_opts_removed := n_opts_removed + v_rows;
      end loop;
      delete from public.modifiers
       where item_id = v_item_id and external_source = 'menyo' and not (external_ref = any (v_seen_mods));
      get diagnostics v_rows = row_count;
      n_mods_removed := n_mods_removed + v_rows;
    end loop;
  end loop;

  update public.menu_items
     set is_available = false
   where restaurant_id = p_restaurant_id
     and external_source = 'menyo'
     and not (external_ref = any (v_seen_items))
     and is_available;
  get diagnostics n_items_retired = row_count;
  -- Mig 270: a dish gone from Menyo counts as "off on Menyo", so it comes
  -- back on sale if Menyo lists it again as available.
  insert into private.menyo_item_availability (menu_item_id, menyo_available)
  select id, false from public.menu_items
   where restaurant_id = p_restaurant_id
     and external_source = 'menyo'
     and not (external_ref = any (v_seen_items))
  on conflict (menu_item_id) do update set menyo_available = false, seen_at = now();

  v_summary := jsonb_build_object(
    'sectionsCreated', n_sections_created,
    'sectionsUpdated', n_sections_updated,
    'itemsCreated',    n_items_created,
    'itemsUpdated',    n_items_updated,
    'itemsAdopted',    n_items_adopted,
    'itemsRetired',    n_items_retired,
    'modifiersWritten', n_mods_written,
    'modifiersRemoved', n_mods_removed,
    'optionsWritten',  n_opts_written,
    'optionsRemoved',  n_opts_removed,
    'itemCount',       v_total_items
  );
  return v_summary;
end;
$fn$;

revoke all on function public.apply_menyo_menu_sync(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_menyo_menu_sync(uuid, jsonb) to service_role;
