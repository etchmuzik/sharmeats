-- 270_menyo_sync_respects_sold_out.test.sql (stand-in schema copied from the 267 test)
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
select public.menyo_link_upsert('11111111-1111-4111-8111-111111111111', 'clinkid0000000000000001', 'Fares', 'EGP', true, true, null);
update public.platform_settings set value = 'true' where key = 'menyo_integration_enabled';

-- ── Migration under test ────────────────────────────────────────────────
\ir ../migrations/270_menyo_sync_respects_sold_out.sql

create or replace function pg_temp.sync(p_item_avail boolean, p_opt_avail boolean) returns jsonb language sql as $s$
  select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', jsonb_build_object('sections', jsonb_build_array(
    jsonb_build_object('ref','cat_grill','name','Grill','sort',0,'items', jsonb_build_array(
      jsonb_build_object('ref','item_mixed','name','Mixed grill','description','','priceEgp',420,'image','','available',p_item_avail,'flags','[]'::jsonb,'sort',0,
        'modifiers', jsonb_build_array(jsonb_build_object('ref','mod_size','name','Size','required',true,'min',1,'max',1,'sort',0,'options', jsonb_build_array(
          jsonb_build_object('ref','opt_l','name','Large','priceDeltaEgp',50,'available',p_opt_avail,'isDefault',false,'sort',0),
          jsonb_build_object('ref','opt_r','name','Regular','priceDeltaEgp',0,'available',true,'isDefault',true,'sort',1))))))))));
$s$;
create or replace function pg_temp.item_on() returns boolean language sql as $s$
  select is_available from public.menu_items where external_ref = 'item_mixed' $s$;
create or replace function pg_temp.opt_on() returns boolean language sql as $s$
  select is_available from public.modifier_options where external_ref = 'opt_l' $s$;

-- First sync creates the dish and records what Menyo said.
select pg_temp.sync(true, true);
select pg_temp.check(pg_temp.item_on() and pg_temp.opt_on(), 'first sync puts the dish and add-on on sale');
select pg_temp.check((select menyo_available from private.menyo_item_availability a join public.menu_items i on i.id = a.menu_item_id where i.external_ref = 'item_mixed'), 'Menyo''s answer is remembered');

-- The restaurant sells out in SharmEats; Menyo still says available.
update public.menu_items set is_available = false where external_ref = 'item_mixed';
update public.modifier_options set is_available = false where external_ref = 'opt_l';
select pg_temp.sync(true, true);
select pg_temp.check(not pg_temp.item_on(), 'a dish sold out in SharmEats stays sold out while Menyo''s answer is unchanged');
select pg_temp.check(not pg_temp.opt_on(), 'an add-on sold out in SharmEats stays sold out while Menyo''s answer is unchanged');

-- Menyo changes its own answer: off, then on again. SharmEats follows each change.
select pg_temp.sync(false, false);
select pg_temp.check(not pg_temp.item_on() and not pg_temp.opt_on(), 'Menyo marking it sold out is followed');
select pg_temp.sync(true, true);
select pg_temp.check(pg_temp.item_on() and pg_temp.opt_on(), 'Menyo putting it back on sale is followed');

-- Restocked in SharmEats while Menyo still reports sold out: SharmEats stands.
select pg_temp.sync(false, false);
update public.menu_items set is_available = true where external_ref = 'item_mixed';
select pg_temp.sync(false, false);
select pg_temp.check(pg_temp.item_on(), 'a dish put back on sale in SharmEats is not switched off again by an unchanged Menyo answer');

-- An empty payload is refused while linked dishes are on sale, and changes nothing.
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[]}')$$, 'MENYO_SYNC_EMPTY%');
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[{"ref":"cat_grill","name":"Grill","sort":0,"items":[]}]}')$$, 'MENYO_SYNC_EMPTY%');
select pg_temp.check(pg_temp.item_on(), 'a refused empty sync leaves the dish on sale');

-- With every linked dish already off, an empty payload is allowed (the menu is genuinely gone).
update public.menu_items set is_available = false where external_ref = 'item_mixed';
select pg_temp.check((public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[]}'))->>'itemsRetired' is not null, 'an empty sync goes through once nothing linked is on sale');

-- A retired dish that Menyo lists again comes back as Menyo says.
select pg_temp.sync(true, true);
select pg_temp.check(pg_temp.item_on(), 'a dish Menyo lists again after retirement comes back on sale');

-- Clients still cannot call the sync or read the new tables.
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);
select pg_temp.expect_error($$select public.apply_menyo_menu_sync('11111111-1111-4111-8111-111111111111', '{"sections":[]}')$$, 'permission denied%');
select pg_temp.expect_error($$select * from private.menyo_item_availability$$, 'permission denied%');
select pg_temp.expect_error($$select * from private.menyo_option_availability$$, 'permission denied%');
reset role;
select set_config('request.jwt.claim.sub', '', false);
\echo ALL_270_CHECKS_PASSED
