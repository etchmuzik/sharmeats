-- The owner confirms the dishes that were read from their menu files (Etch, Dec 31).
--
-- * The files are read on the owner's own phone or computer (packages/menu-read).
--   Until the owner has gone over the prices and confirmed, nothing is written
--   here: an unconfirmed menu has no dishes and does not count as a priced menu.
-- * One call saves everything or nothing: dishes through import_merchant_menu,
--   sizes as a choice group, and a note of who confirmed and from which files.
-- * The same confirmation sent twice, after a dropped connection, saves once.
--
-- Undo: scripts/rollback-336-confirm-read-menu.sql (keeps the dishes).
set local lock_timeout = '3s';

create table private.menu_confirmations (
  id uuid primary key,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  confirmed_by uuid references public.users(id) on delete set null,
  dishes integer not null check (dishes > 0),
  file_ids uuid[] not null,
  confirmed_at timestamptz not null default now()
);
create index menu_confirmations_restaurant_idx on private.menu_confirmations (restaurant_id);
create index menu_confirmations_person_idx on private.menu_confirmations (confirmed_by);
alter table private.menu_confirmations enable row level security;
revoke all on private.menu_confirmations from public, anon, authenticated;

-- p_dishes: [{section, name, description, price, sizes: [{name, price}, ...]}]
-- Whole pounds. With sizes the price is the lowest of them.
create function public.confirm_read_menu(p_request uuid, p_restaurant_id uuid, p_dishes jsonb, p_file_ids uuid[], p_size_name text default 'Size')
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
  v_rows jsonb;
  v_dish jsonb;
  v_base integer;
  v_item uuid;
begin
  if not public.is_merchant_manager(p_restaurant_id)
     or not exists (select from public.users u where u.id = auth.uid() and not u.is_blocked) then
    raise exception 'MANAGER_REQUIRED' using errcode = '42501';
  end if;
  if p_request is null or p_file_ids is null or coalesce(cardinality(p_file_ids), 0) not between 1 and 40
     or exists (select from unnest(p_file_ids) f where f is null)
     or jsonb_typeof(p_dishes) is distinct from 'array'
     -- Groceries and pharmacies have products with a review of their own.
     or not exists (select from public.restaurants r where r.id = p_restaurant_id and r.vertical_id = 'food') then
    raise exception 'INVALID_MENU' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('menu-confirm:' || p_restaurant_id::text, 0));
  select dishes into v_count from private.menu_confirmations where id = p_request and restaurant_id = p_restaurant_id;
  if found then return v_count; end if;

  -- Only from files this restaurant sent and nobody has made dishes from yet.
  if (select count(*) from private.menu_files m where m.id = any (p_file_ids) and m.restaurant_id = p_restaurant_id and m.used_at is null)
     <> (select count(distinct f) from unnest(p_file_ids) f) then
    raise exception 'MENU_FILE_USED' using errcode = '23514';
  end if;

  v_count := jsonb_array_length(p_dishes);
  if v_count not between 1 and 500 then raise exception 'INVALID_MENU' using errcode = '23514'; end if;
  for v_dish in select value from jsonb_array_elements(p_dishes) loop
    if jsonb_typeof(v_dish) is distinct from 'object' or jsonb_typeof(v_dish->'sizes') is distinct from 'array'
       or jsonb_array_length(v_dish->'sizes') = 1 or jsonb_array_length(v_dish->'sizes') > 12
       or exists (select from jsonb_array_elements(v_dish->'sizes') s
                  where jsonb_typeof(s) is distinct from 'object'
                     or length(btrim(coalesce(s->>'name', ''))) not between 1 and 40
                     or coalesce(s->>'price', '') !~ '^[1-9][0-9]{0,4}$')
       or (jsonb_array_length(v_dish->'sizes') > 0 and (v_dish->>'price') is distinct from
             (select min((s->>'price')::integer)::text from jsonb_array_elements(v_dish->'sizes') s)) then
      raise exception 'INVALID_MENU' using errcode = '23514';
    end if;
  end loop;

  select jsonb_agg(jsonb_build_object('section_name', d->'section', 'item_name', d->'name', 'description', d->'description',
           'price_egp', d->'price', 'image', '', 'flags', '[]'::jsonb, 'is_available', true) order by n)
    into v_rows from jsonb_array_elements(p_dishes) with ordinality x(d, n);
  -- Checks names, prices and repeats, and refuses the whole menu over one bad line.
  perform public.import_merchant_menu(p_restaurant_id, v_rows);

  for v_dish in select value from jsonb_array_elements(p_dishes) where jsonb_array_length(value->'sizes') > 0 loop
    select i.id into strict v_item
      from public.menu_items i join public.menu_sections s on s.id = i.section_id
     where i.restaurant_id = p_restaurant_id and lower(btrim(i.name)) = lower(btrim(v_dish->>'name'))
       and lower(btrim(s.name)) = lower(btrim(v_dish->>'section'));
    v_base := (v_dish->>'price')::integer;
    perform public.merchant_save_modifier_group(v_item, gen_random_uuid(), left(coalesce(nullif(btrim(p_size_name), ''), 'Size'), 40), 'size', true, 1, 1,
      (select jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'name', btrim(s->>'name'),
          'price_delta_egp', (s->>'price')::integer - v_base, 'is_default', false) order by n)
         from jsonb_array_elements(v_dish->'sizes') with ordinality y(s, n)));
  end loop;

  insert into private.menu_confirmations (id, restaurant_id, confirmed_by, dishes, file_ids)
    values (p_request, p_restaurant_id, auth.uid(), v_count, p_file_ids);
  update private.menu_files set used_at = now(), used_by = auth.uid() where id = any (p_file_ids);
  perform private.feed('🍽 ' || private.feed_shop(p_restaurant_id) || ': the owner checked and confirmed '
    || v_count || case when v_count = 1 then ' dish' else ' dishes' end || ' from the menu files', '/menu-files/');
  return v_count;
end $$;
revoke all on function public.confirm_read_menu(uuid, uuid, jsonb, uuid[], text) from public, anon;
grant execute on function public.confirm_read_menu(uuid, uuid, jsonb, uuid[], text) to authenticated;

-- The switch, in the settings every login can read. Off: the owner's page shows what it showed before.
insert into public.platform_settings (key, value) values ('menu_reading', 'false'::jsonb) on conflict (key) do nothing;
