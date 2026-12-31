\set ON_ERROR_STOP on
begin;
\ir 136_staff_role_fixture.sql
\ir ../migrations/136_merchant_staff_role_enforcement.sql
\ir ../migrations/20260730162500_atomic_merchant_menu_import.sql
-- What 336 uses from later migrations.
alter table public.users add column if not exists is_blocked boolean not null default false;
alter table public.restaurants add column if not exists vertical_id text not null default 'food';
alter table public.modifiers add column if not exists style text, add column if not exists required boolean default false,
  add column if not exists min_select int default 0, add column if not exists max_select int default 1, add column if not exists sort_order int default 0;
alter table public.modifier_options add column if not exists is_default boolean default false, add column if not exists sort_order int default 0;
create table public.platform_settings(key text primary key, value jsonb not null);
create table private.menu_files(id uuid primary key default gen_random_uuid(), restaurant_id uuid, uploaded_by uuid, used_at timestamptz, used_by uuid);
create table private.feed_lines(line text, page text);
create function private.feed(p_line text, p_page text default '', p_urgent boolean default false) returns void language sql as
  $$insert into private.feed_lines values(p_line, p_page)$$;
create function private.feed_shop(p uuid) returns text language sql as $$select name from public.restaurants where id = p$$;
-- The checks of the real one (migrations 229 and 237) run in the full-stack test.
create function public.merchant_save_modifier_group(p_item_id uuid, p_group_id uuid, p_name text, p_style text, p_required boolean,
  p_min_select integer, p_max_select integer, p_options jsonb) returns uuid language plpgsql security definer as $$
begin
  insert into public.modifiers(id, item_id, name, style, required, min_select, max_select) values (p_group_id, p_item_id, p_name, p_style, p_required, p_min_select, p_max_select);
  insert into public.modifier_options(id, modifier_id, name, price_delta_egp, is_default, sort_order)
    select (o->>'id')::uuid, p_group_id, o->>'name', (o->>'price_delta_egp')::int, (o->>'is_default')::boolean, n - 1 from jsonb_array_elements(p_options) with ordinality x(o, n);
  return p_group_id;
end $$;
\ir ../migrations/336_confirm_read_menu.sql
set local plpgsql.check_asserts = on;

create function pg_temp.refused(p_sql text, p_like text) returns void language plpgsql as $f$
begin
  execute p_sql;
  raise exception 'accepted: %', p_sql using errcode = 'P0002';
exception when check_violation or insufficient_privilege or invalid_parameter_value then
  if sqlerrm not like p_like then raise; end if;
end $f$;

do $$
declare
  owner uuid := 'aaaaaaaa-0000-0000-0000-000000000001'; cook uuid := 'aaaaaaaa-0000-0000-0000-000000000002';
  other uuid := 'aaaaaaaa-0000-0000-0000-000000000005'; r uuid := 'bbbbbbbb-0000-0000-0000-000000000001'; r3 uuid := 'bbbbbbbb-0000-0000-0000-000000000003';
  f1 uuid := gen_random_uuid(); f2 uuid := gen_random_uuid(); f3 uuid := gen_random_uuid(); req uuid := gen_random_uuid(); n int; before int;
  dishes jsonb := '[{"section":"المشويات","name":"كفتة","description":"","price":215,"sizes":[]},
    {"section":"Pizza","name":"Margherita","description":"Tomato, basil","price":120,"sizes":[{"name":"S","price":120},{"name":"M","price":160},{"name":"L","price":200}]}]';
  call text;
begin
  assert not has_function_privilege('anon', 'public.confirm_read_menu(uuid,uuid,jsonb,uuid[],text)', 'execute');
  assert not has_table_privilege('authenticated', 'private.menu_confirmations', 'select,insert,update,delete');
  assert (select value = 'false'::jsonb from public.platform_settings where key = 'menu_reading'), 'starts switched off';
  insert into private.menu_files(id, restaurant_id) values (f1, r), (f2, r), (f3, r3);
  select count(*) into before from public.menu_items;
  call := 'select public.confirm_read_menu(%L, %L, %L::jsonb, array[%L]::uuid[])';

  -- Only the restaurant's own owner or manager.
  perform set_config('request.jwt.claim.sub', cook::text, true), set_config('test.actor', cook::text, true);
  perform pg_temp.refused(format(call, req, r, dishes, f1), 'MANAGER_REQUIRED');
  perform set_config('request.jwt.claim.sub', other::text, true), set_config('test.actor', other::text, true);
  perform pg_temp.refused(format(call, req, r, dishes, f1), 'MANAGER_REQUIRED');
  perform set_config('request.jwt.claim.sub', owner::text, true), set_config('test.actor', owner::text, true);

  -- Only from their own files, and nothing half done after a bad line.
  perform pg_temp.refused(format(call, req, r, dishes, f3), 'MENU_FILE_USED');
  perform pg_temp.refused(format(call, req, r, dishes, null), 'INVALID_MENU');
  perform pg_temp.refused(format('select public.confirm_read_menu(%L, %L, %L::jsonb, array[%L, null]::uuid[])', req, r, dishes, f1), 'INVALID_MENU');
  perform pg_temp.refused(format('select public.confirm_read_menu(%L, %L, %L::jsonb, %L)', req, r, dishes, '{}'), 'INVALID_MENU');
  perform pg_temp.refused(format(call, req, r, '[]', f1), 'INVALID_MENU');
  perform pg_temp.refused(format(call, req, r, jsonb_set(dishes, '{0,price}', 'null'), f1), 'CSV_IMPORT_INVALID%');
  perform pg_temp.refused(format(call, req, r, jsonb_set(dishes, '{0,price}', '0'), f1), 'CSV_IMPORT_INVALID%');
  perform pg_temp.refused(format(call, req, r, jsonb_set(dishes, '{1,price}', '100'), f1), 'INVALID_MENU');
  perform pg_temp.refused(format(call, req, r, jsonb_set(dishes, '{1,sizes,1,price}', '"free"'), f1), 'INVALID_MENU');
  perform pg_temp.refused(format(call, req, r, jsonb_set(dishes, '{1,sizes,1,name}', '" "'), f1), 'INVALID_MENU');
  perform pg_temp.refused(format(call, req, r, dishes || dishes, f1), 'CSV_IMPORT_INVALID%duplicates%');
  assert (select count(*) from public.menu_items) = before and not exists (select from private.menu_confirmations)
    and not exists (select from private.menu_files where used_at is not null), 'nothing half done';

  update public.restaurants set vertical_id = 'grocery' where id = r;
  perform pg_temp.refused(format(call, req, r, dishes, f1), 'INVALID_MENU');
  update public.restaurants set vertical_id = 'food' where id = r;

  -- Confirmed: dishes, sizes, files and the note, all at once.
  assert public.confirm_read_menu(req, r, dishes, array[f1, f2], 'الحجم') = 2;
  assert (select price_egp = 215 and is_available from public.menu_items where name = 'كفتة' and restaurant_id = r);
  assert (select price_egp = 120 and description = 'Tomato, basil' from public.menu_items where name = 'Margherita');
  assert (select array_agg(o.name || o.price_delta_egp order by o.sort_order) = array['S0', 'M40', 'L80'] and bool_and(m.required and m.name = 'الحجم' and m.style = 'size' and m.max_select = 1)
    from public.modifier_options o join public.modifiers m on m.id = o.modifier_id join public.menu_items i on i.id = m.item_id where i.name = 'Margherita');
  assert (select count(*) = 2 and bool_and(used_by = owner) from private.menu_files where used_at is not null);
  assert (select c.confirmed_by = owner and c.dishes = 2 from private.menu_confirmations c where id = req);
  assert (select count(*) from private.feed_lines where line = '🍽 R1: the owner checked and confirmed 2 dishes from the menu files') = 1;

  -- Sent again after a dropped connection: the same answer, nothing twice.
  select count(*) into n from public.menu_items;
  assert public.confirm_read_menu(req, r, dishes, array[f1, f2]) = 2;
  assert (select count(*) from public.menu_items) = n and (select count(*) from private.feed_lines) = 1;
  perform pg_temp.refused(format(call, gen_random_uuid(), r, dishes, f1), 'MENU_FILE_USED');

  -- A blocked owner confirms nothing.
  update public.users set is_blocked = true where id = owner;
  perform pg_temp.refused(format(call, req, r, dishes, f1), 'MANAGER_REQUIRED');
  raise notice 'PASS 336 confirm read menu';
end $$;
rollback;
