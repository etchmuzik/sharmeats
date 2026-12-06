-- 267_menyo_integration.test.sql
-- Self-contained: a stand-in for the parts of the schema migration 267 touches
-- (same shape as the real tables, guards and default privileges), then the
-- real migration via \ir, then behaviour checks. Run by
-- scripts/test-security-migrations.sh on an empty database.
\set ON_ERROR_STOP on
-- ── Stand-in schema ─────────────────────────────────────────────────────
do $r$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end
$r$;
create schema auth; create schema vault; create schema net; create schema private;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create view vault.decrypted_secrets as select 'push_internal_secret'::text as name, 'test-secret'::text as decrypted_secret;
create table net.calls(id serial, url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb, headers jsonb) returns bigint language sql as $$ insert into net.calls(url, body, headers) values (url, body, headers) returning id $$;
create type public.app_role as enum ('customer','driver','merchant_staff','dispatcher','admin');
create type public.order_status_type as enum ('placed','accepted','preparing','ready','picked_up','out_for_delivery','delivered','cancelled','rejected');
create type public.item_flag_type as enum ('halal','vegetarian','vegan','contains_pork','contains_alcohol','contains_nuts','spicy','glutenfree');
create type public.payment_kind_type as enum ('cash','card','fawry','vodafone_cash','instapay');
create table public.users(id uuid primary key, role public.app_role);
create function public.auth_role() returns public.app_role language sql stable security definer set search_path = public as $$ select role from public.users where id = auth.uid() $$;
create table public.platform_settings(key text primary key, value jsonb not null, updated_at timestamptz not null default now());
insert into public.platform_settings values ('functions_base_url', '"https://fn.example/functions/v1"');
create function public.push_headers() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_secret text; begin select decrypted_secret into v_secret from vault.decrypted_secrets where name='push_internal_secret';
return '{"Content-Type":"application/json"}'::jsonb || jsonb_build_object('x-internal-secret', v_secret); end $$;
create table public.restaurants(id uuid primary key default gen_random_uuid(), name text not null);
create table public.merchant_staff(profile_id uuid, restaurant_id uuid, staff_role text);
create function public.is_merchant_staff(p uuid) returns boolean language sql stable security definer set search_path = public as $$ select exists(select 1 from merchant_staff where profile_id = auth.uid() and restaurant_id = p) $$;
create function public.is_merchant_manager(p uuid) returns boolean language sql stable security definer set search_path = public as $$ select exists(select 1 from merchant_staff where profile_id = auth.uid() and restaurant_id = p and staff_role in ('owner','manager')) $$;
create table public.drivers(id uuid primary key default gen_random_uuid(), status text);
create table public.orders(
  id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id),
  status public.order_status_type not null default 'placed', short_code text not null default 'A7K2',
  placed_at timestamptz not null default now(), kitchen_ready_by timestamptz, eta_at timestamptz not null default now() + interval '40 min',
  subtotal_egp int not null default 0, payment_method text not null default 'cash_on_delivery', payment_status text not null default 'pending',
  payment_method_kind public.payment_kind_type not null default 'cash', kitchen_notes text, rider jsonb, assigned_driver_id uuid,
  accepted_at timestamptz, ready_at timestamptz, cancel_reason text);
create table public.order_status_events(id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id), status public.order_status_type not null, actor_role public.app_role, actor_id uuid, note text, created_at timestamptz not null default now());
create table public.menu_sections(id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id), name text not null, sort_order int not null default 0);
create table public.menu_items(id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id), section_id uuid not null references public.menu_sections(id) on delete cascade,
  name text not null, description text not null default '', price_egp int not null check (price_egp between 1 and 10000), image text not null default '', is_available boolean not null default true,
  flags public.item_flag_type[] not null default '{}', sort_order int not null default 0, restock_at timestamptz, created_at timestamptz default now(),
  constraint menu_items_restock_check check(restock_at is null or (not is_available and isfinite(restock_at))));
create table public.modifiers(id uuid primary key default gen_random_uuid(), item_id uuid not null references public.menu_items(id) on delete cascade, name text not null, required boolean not null default false, min_select int not null default 0, max_select int not null default 1, sort_order int not null default 0);
create table public.modifier_options(id uuid primary key default gen_random_uuid(), modifier_id uuid not null references public.modifiers(id) on delete cascade, name text not null, price_delta_egp int not null default 0 check (price_delta_egp between -2000 and 2000), is_default boolean not null default false, is_available boolean not null default true, sort_order int not null default 0, restock_at timestamptz,
  constraint modifier_options_restock_check check (restock_at is null or (not is_available and isfinite(restock_at))));
create table public.order_items(id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id), catalog_item_id uuid references public.menu_items(id) on delete restrict, name_snapshot text not null, unit_price_snapshot int not null, quantity int not null, modifiers_snapshot jsonb not null default '[]', line_total int not null, notes text, receipt_line_index int, created_at timestamptz default now());
-- The real lock helper and the duplicate-name part of the real guard.
create function private.acquire_merchant_menu_locks(p uuid[]) returns void language plpgsql as $$ begin perform 1 from public.restaurants where id = any(p) for update; end $$;
create function public.merchant_menu_mutation_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'menu_sections' then
    if exists (select 1 from menu_sections ms where ms.restaurant_id = new.restaurant_id and lower(btrim(ms.name)) = lower(btrim(new.name)) and ms.id is distinct from new.id) then
      raise exception 'CSV_IMPORT_INVALID: section name "%" already exists', new.name; end if;
  else
    if exists (select 1 from menu_items mi where mi.restaurant_id = new.restaurant_id and mi.section_id = new.section_id and lower(btrim(mi.name)) = lower(btrim(new.name)) and mi.id is distinct from new.id) then
      raise exception 'CSV_IMPORT_INVALID: item name "%" already exists in this section', new.name; end if;
  end if;
  return new; end $$;
create trigger aaa_guard before insert or update on public.menu_sections for each row execute function public.merchant_menu_mutation_guard();
create trigger aaa_guard before insert or update on public.menu_items for each row execute function public.merchant_menu_mutation_guard();
-- Supabase-like default privileges (house rule 5b exists because of these).
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;

-- ── Migration under test ────────────────────────────────────────────────
\ir ../migrations/267_menyo_integration.sql

-- ── Behaviour ───────────────────────────────────────────────────────────
create or replace function pg_temp.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm like p_like then return; end if;
    raise exception 'expected error like %, got: %', p_like, sqlerrm;
  end;
  raise exception 'expected error like % but statement succeeded: %', p_like, p_sql;
end $$;
create or replace function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin if not coalesce(p_ok, false) then raise exception 'FAILED: %', p_what; end if; raise notice 'ok: %', p_what; end $$;

insert into public.restaurants(id, name) values ('11111111-1111-4111-8111-111111111111', 'Fares Grill'), ('22222222-2222-4222-8222-222222222222', 'Other');
insert into public.users values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'merchant_staff'), ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'admin');
insert into public.merchant_staff values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'manager');

-- ── Inert until enabled ───────────────────────────────────────────────────
select public.menyo_link_upsert('11111111-1111-4111-8111-111111111111', 'clinkid0000000000000001', 'Fares', 'EGP', true, true, null);
insert into public.orders(id, restaurant_id, subtotal_egp, kitchen_notes, rider) values ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 840, 'Ring twice', null);
insert into public.order_items(order_id, name_snapshot, unit_price_snapshot, quantity, line_total, modifiers_snapshot, notes)
values ('33333333-3333-4333-8333-333333333333', 'Mixed grill', 420, 2, 940, '[{"modifierName":"Size","optionName":"Large","priceDeltaEgp":50}]', 'no onion');
insert into public.order_status_events(order_id, status) values ('33333333-3333-4333-8333-333333333333', 'placed');
select pg_temp.check((select count(*) = 0 from private.menyo_event_outbox), 'nothing is enqueued while the kill switch is off');

update public.platform_settings set value = 'true' where key = 'menyo_integration_enabled';
insert into public.order_status_events(order_id, status) values ('33333333-3333-4333-8333-333333333333', 'placed');
select pg_temp.check((select count(*) = 1 from private.menyo_event_outbox), 'a placed event is enqueued once enabled');
select pg_temp.check((select payload #>> '{data,order,shortCode}' = 'A7K2' and payload->>'type' = 'order.placed'
                             and payload #>> '{data,linkId}' = 'clinkid0000000000000001'
                             and (payload #>> '{data,order,subtotalMinor}')::int = 84000
                             and (payload #>> '{data,order,items,0,lineTotalMinor}')::int = 94000
                             and (payload #>> '{data,order,items,0,modifiers,0,priceMinor}')::int = 5000
                             and payload #>> '{data,order,payment,collectedBy}' = 'sharmeats'
                        from private.menyo_event_outbox), 'payload carries the kitchen data in minor units');
select pg_temp.check((select not (payload::text ~* '(phone|address|dropoff|lat|lng|email)') from private.menyo_event_outbox),
                     'payload has no customer contact or location fields');
select pg_temp.check((select count(*) = 1 from net.calls where url like '%/menyo-dispatch' and headers->>'x-internal-secret' = 'test-secret'),
                     'dispatch is nudged with the internal secret');

-- ── Unpaid card orders wait for payment ──────────────────────────────────
insert into public.orders(id, restaurant_id, subtotal_egp, payment_method, payment_status) values ('44444444-4444-4444-8444-444444444444', '11111111-1111-4111-8111-111111111111', 100, 'card', 'pending');
insert into public.order_items(order_id, name_snapshot, unit_price_snapshot, quantity, line_total) values ('44444444-4444-4444-8444-444444444444', 'Soup', 100, 1, 100);
insert into public.order_status_events(order_id, status) values ('44444444-4444-4444-8444-444444444444', 'placed');
select pg_temp.check((select count(*) = 0 from private.menyo_event_outbox where order_id = '44444444-4444-4444-8444-444444444444'), 'unpaid card order is held back');
update public.orders set payment_status = 'paid' where id = '44444444-4444-4444-8444-444444444444';
select pg_temp.check((select count(*) = 1 from private.menyo_event_outbox where order_id = '44444444-4444-4444-8444-444444444444' and event_type = 'order.placed'), 'paid card order is enqueued');

-- ── Unlinked restaurants never leak ──────────────────────────────────────
insert into public.orders(id, restaurant_id) values ('55555555-5555-4555-8555-555555555555', '22222222-2222-4222-8222-222222222222');
insert into public.order_status_events(order_id, status) values ('55555555-5555-4555-8555-555555555555', 'placed');
select pg_temp.check((select count(*) = 0 from private.menyo_event_outbox where restaurant_id = '22222222-2222-4222-8222-222222222222'), 'unlinked restaurant produces no events');

-- ── Claim / complete with backoff ────────────────────────────────────────
select pg_temp.check((select count(*) = 2 from public.menyo_outbox_claim(10)), 'claim returns due rows');
select pg_temp.check((select count(*) = 0 from public.menyo_outbox_claim(10)), 'claimed rows are not handed out twice');
select public.menyo_outbox_complete(id, 'retry', 503, 'down') from private.menyo_event_outbox where order_id = '33333333-3333-4333-8333-333333333333';
select pg_temp.check((select status = 'retrying' and next_attempt_at > now() + interval '5 seconds' from private.menyo_event_outbox where order_id = '33333333-3333-4333-8333-333333333333'), 'retry backs off');
select public.menyo_outbox_complete(id, 'delivered', 200, null) from private.menyo_event_outbox where order_id = '44444444-4444-4444-8444-444444444444';
select pg_temp.check((select status = 'delivered' from private.menyo_event_outbox where order_id = '44444444-4444-4444-8444-444444444444'), 'delivery is recorded');

-- ── Kitchen steps from Menyo ─────────────────────────────────────────────
select pg_temp.check((public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000001', 'clinkid0000000000000001', '33333333-3333-4333-8333-333333333333', 'accepted', null))->>'result' = 'applied', 'Menyo can accept a placed order');
select pg_temp.check((select status = 'accepted' and accepted_at is not null from public.orders where id = '33333333-3333-4333-8333-333333333333'), 'order is accepted with a timestamp');
select pg_temp.check((select actor_role = 'merchant_staff' and note = 'via Menyo' from public.order_status_events where order_id = '33333333-3333-4333-8333-333333333333' and status = 'accepted'), 'the step is a normal merchant status event');
select pg_temp.check((select count(*) = 1 from private.menyo_event_outbox where order_id = '33333333-3333-4333-8333-333333333333' and payload #>> '{data,order,status}' = 'accepted'), 'the accept flows back to Menyo as an event');
select pg_temp.check((public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000001', 'clinkid0000000000000001', '33333333-3333-4333-8333-333333333333', 'accepted', null))->>'result' = 'duplicate', 'a replayed request id is a no-op');
select pg_temp.expect_error($$select public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000002', 'clinkid0000000000000001', '33333333-3333-4333-8333-333333333333', 'delivered', null)$$, 'ILLEGAL_TRANSITION%');
select pg_temp.expect_error($$select public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000003', 'clinkid0000000000000001', '33333333-3333-4333-8333-333333333333', 'ready', null)$$, 'ILLEGAL_TRANSITION%');
select pg_temp.expect_error($$select public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000004', 'clinkidXXXXXXXXXXXXXXXX1', '33333333-3333-4333-8333-333333333333', 'preparing', null)$$, 'LINK_NOT_FOUND%');
select pg_temp.expect_error($$select public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000005', 'clinkid0000000000000001', '55555555-5555-4555-8555-555555555555', 'accepted', null)$$, 'LINK_NOT_FOUND%');
select pg_temp.check((select count(*) = 0 from private.menyo_inbound_requests where request_id = '9a1b2c3d-0000-4000-8000-000000000002'), 'a refused request leaves no replay record');
select pg_temp.check((public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000006', 'clinkid0000000000000001', '33333333-3333-4333-8333-333333333333', 'preparing', null))->>'result' = 'applied', 'accepted → preparing');
select pg_temp.check((public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000007', 'clinkid0000000000000001', '33333333-3333-4333-8333-333333333333', 'ready', null))->>'result' = 'applied', 'preparing → ready');
update public.menyo_links set status = 'paused' where restaurant_id = '11111111-1111-4111-8111-111111111111';
insert into public.orders(id, restaurant_id) values ('66666666-6666-4666-8666-666666666666', '11111111-1111-4111-8111-111111111111');
select pg_temp.expect_error($$select public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000008', 'clinkid0000000000000001', '66666666-6666-4666-8666-666666666666', 'accepted', null)$$, 'LINK_NOT_ACTIVE%');
update public.menyo_links set status = 'active' where restaurant_id = '11111111-1111-4111-8111-111111111111';

-- ── Menu sync ────────────────────────────────────────────────────────────
insert into public.menu_sections(id, restaurant_id, name, sort_order) values ('77777777-7777-4777-8777-777777777777', '11111111-1111-4111-8111-111111111111', 'Grill', 5);
insert into public.menu_items(id, restaurant_id, section_id, name, price_egp, flags, image) values ('88888888-8888-4888-8888-888888888888', '11111111-1111-4111-8111-111111111111', '77777777-7777-4777-8777-777777777777', 'Mixed Grill', 300, '{halal}', 'https://cdn/se.jpg');
insert into public.menu_items(id, restaurant_id, section_id, name, price_egp) values ('99999999-9999-4999-8999-999999999999', '11111111-1111-4111-8111-111111111111', '77777777-7777-4777-8777-777777777777', 'Local special', 150);
select pg_temp.check((public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', $j${"sections":[
  {"ref":"cat_grill","name":"grill","sort":0,"items":[
    {"ref":"item_mixed","name":"Mixed grill","description":"Lamb & chicken","priceEgp":420,"image":"","available":true,"flags":["spicy"],"sort":0,
     "modifiers":[{"ref":"mod_size","name":"Size","required":true,"min":1,"max":1,"sort":0,"options":[
        {"ref":"opt_l","name":"Large","priceDeltaEgp":50,"available":true,"isDefault":false,"sort":0},
        {"ref":"opt_r","name":"Regular","priceDeltaEgp":0,"available":true,"isDefault":true,"sort":1}]}]},
    {"ref":"item_kofta","name":"Kofta","description":"","priceEgp":200,"image":"https://cdn/kofta.jpg","available":false,"flags":["vegan"],"sort":1,"modifiers":[]}]}]}$j$::jsonb))->>'itemsAdopted' = '1',
  'first sync adopts the hand-built section and item by name');
select pg_temp.check((select count(*) = 1 from public.menu_sections where restaurant_id = '11111111-1111-4111-8111-111111111111'), 'no duplicate section was created');
select pg_temp.check((select name = 'Mixed grill' and price_egp = 420 and description = 'Lamb & chicken' and image = 'https://cdn/se.jpg'
                             and flags @> '{halal,spicy}' and external_ref = 'item_mixed'
                        from public.menu_items where id = '88888888-8888-4888-8888-888888888888'),
                     'Menyo wins on name/price/description, SharmEats keeps its photo and the halal flag');
select pg_temp.check((select count(*) = 2 from public.modifier_options o join public.modifiers m on m.id = o.modifier_id where m.item_id = '88888888-8888-4888-8888-888888888888'), 'modifier group and options are created');
select pg_temp.check((select not is_available and flags = '{vegan}' from public.menu_items where external_ref = 'item_kofta'), 'a sold-out Menyo item arrives unavailable');
select pg_temp.check((select external_ref is null and is_available from public.menu_items where id = '99999999-9999-4999-8999-999999999999'), 'a SharmEats-only item is never touched');

-- second sync: kofta removed, Large option removed, Mixed grill no longer spicy
select pg_temp.check((public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', $j${"sections":[
  {"ref":"cat_grill","name":"Grill","sort":0,"items":[
    {"ref":"item_mixed","name":"Mixed grill","description":"Lamb & chicken","priceEgp":450,"image":"","available":true,"flags":[],"sort":0,
     "modifiers":[{"ref":"mod_size","name":"Size","required":true,"min":1,"max":1,"sort":0,"options":[
        {"ref":"opt_r","name":"Regular","priceDeltaEgp":0,"available":true,"isDefault":true,"sort":0}]}]}]}]}$j$::jsonb))->>'itemsRetired' = '0',
  'second sync applies');
select pg_temp.check((select price_egp = 450 and flags = '{halal}' from public.menu_items where id = '88888888-8888-4888-8888-888888888888'), 'price change applied, Menyo-owned spicy flag dropped, halal kept');
select pg_temp.check((select count(*) = 1 from public.modifier_options o join public.modifiers m on m.id = o.modifier_id where m.item_id = '88888888-8888-4888-8888-888888888888'), 'removed Menyo option is deleted');
select pg_temp.check((select count(*) = 1 from public.menu_items where external_ref = 'item_kofta'), 'removed Menyo item is kept (order history), not deleted');

select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[{"ref":"c","name":"X","sort":0,"items":[{"ref":"i","name":"Free","description":"","priceEgp":0,"image":"","available":true,"flags":[],"sort":0,"modifiers":[]}]}]}')$$, 'MENYO_SYNC_INVALID%priceEgp%');
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[{"ref":"c","name":"X","sort":0,"items":[{"ref":"i","name":"A","description":"","priceEgp":5,"image":"http://x/y.jpg","available":true,"flags":[],"sort":0,"modifiers":[]}]}]}')$$, 'MENYO_SYNC_INVALID%https%');
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[{"ref":"c","name":"X","sort":0,"items":[{"ref":"i","name":"A","description":"","priceEgp":5,"image":"","available":true,"flags":["halal"],"sort":0,"modifiers":[]}]}]}')$$, 'MENYO_SYNC_INVALID%flags%');
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[{"ref":"bad ref!","name":"X","sort":0,"items":[]}]}')$$, 'MENYO_SYNC_INVALID%ref%');
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('22222222-2222-4222-8222-222222222222', '{"sections":[]}')$$, 'MENYO_LINK_NOT_ACTIVE%');
select pg_temp.check((select price_egp = 450 from public.menu_items where id = '88888888-8888-4888-8888-888888888888'), 'a rejected sync changes nothing');

-- ── Client roles ─────────────────────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[]}')$$, 'permission denied%');
select pg_temp.expect_error($$select public.menyo_advance_order_status('9a1b2c3d-0000-4000-8000-000000000009', 'clinkid0000000000000001', '66666666-6666-4666-8666-666666666666', 'accepted', null)$$, 'permission denied%');
select pg_temp.expect_error($$select * from public.menyo_outbox_claim(1)$$, 'permission denied%');
select pg_temp.expect_error($$select * from private.menyo_event_outbox$$, 'permission denied%');
select pg_temp.expect_error($$update public.menyo_links set status = 'active'$$, 'permission denied%');
select pg_temp.expect_error($$update public.menu_items set external_ref = 'hijack' where id = '99999999-9999-4999-8999-999999999999'$$, 'EXTERNAL_REF_READONLY%');
select pg_temp.expect_error($$insert into public.menu_items(restaurant_id, section_id, name, price_egp, external_source, external_ref) values ('11111111-1111-4111-8111-111111111111', '77777777-7777-4777-8777-777777777777', 'Fake', 10, 'menyo', 'x')$$, 'EXTERNAL_REF_READONLY%');
select public.set_menyo_auto_sync('11111111-1111-4111-8111-111111111111', true);
select pg_temp.expect_error($$select public.set_menyo_auto_sync('22222222-2222-4222-8222-222222222222', true)$$, 'MANAGER_REQUIRED%');
select pg_temp.expect_error($$select public.admin_menyo_overview()$$, 'NOT_AUTHORIZED%');
select set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false);
select pg_temp.check((select (public.admin_menyo_overview()->'outbox'->>'retrying')::int >= 1), 'admin overview reports the retrying event');
-- a service-role RPC invoked with a request JWT fails closed even if mis-granted
reset role;
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[]}')$$, 'NOT_AUTHORIZED%');
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.check((select auto_sync from public.menyo_links where restaurant_id = '11111111-1111-4111-8111-111111111111'), 'manager turned on auto-sync');
\echo ALL_BEHAVIOUR_CHECKS_PASSED
-- ── Category deleted and recreated on Menyo under the same name ─────────
select pg_temp.check((public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', $j${"sections":[
  {"ref":"cat_grill_v2","name":"Grill","sort":0,"items":[
    {"ref":"item_mixed_v2","name":"Mixed grill","description":"Lamb & chicken","priceEgp":460,"image":"","available":true,"flags":[],"sort":0,"modifiers":[]}]}]}$j$::jsonb))->>'sectionsCreated' = '0',
  'a recreated Menyo category re-links to the existing section instead of failing on its name');
select pg_temp.check((select external_ref = 'item_mixed_v2' and price_egp = 460 from public.menu_items where id = '88888888-8888-4888-8888-888888888888'), 'the recreated item re-links too, keeping its SharmEats id');
\echo ALL_BEHAVIOUR_CHECKS_PASSED_2
