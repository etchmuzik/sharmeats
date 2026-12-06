-- 267_menyo_integration.sql
--
-- Menyo Pro partner integration: restaurants that also run Menyo (menyo.pro)
-- get their SharmEats orders mirrored onto Menyo's Order Bell / KDS, can
-- accept / reject / prepare / ready those orders from Menyo, and can import
-- their Menyo menu into the SharmEats catalog.
--
-- Spec + contract: menyo-pro docs/sharmeats/INTEGRATION-PLAN.md and
-- docs/sharmeats/CONTRACT-v1.md (mirrored here as docs/MENYO-INTEGRATION.md).
--
-- ================= AUTHORITY (unchanged) =================
-- SharmEats stays the authority for every order: price, payment, status.
--   * Menyo never writes orders.status directly. Its kitchen steps arrive at
--     the `menyo-inbound` edge function (HMAC-verified) which calls
--     menyo_advance_order_status — a service_role-only RPC that permits ONLY
--     the merchant transitions of advance_order_status (placed→accepted|
--     rejected, accepted→preparing|rejected, preparing→ready), with the same
--     card-paid guard, and records a normal order_status_events row.
--   * Menu sync writes the catalog through apply_menyo_menu_sync, also
--     service_role-only. place_order keeps repricing from the DB, so nothing
--     Menyo sends can change what a customer is charged except through rows
--     that pass the catalog's own constraints and guards.
--
-- ================= WHAT IS NEW =================
--   menyo_links                one row per linked restaurant (consent + toggles)
--   catalog external refs      external_source/external_ref on sections, items,
--                              modifiers, options; client roles cannot write them
--   private.menyo_event_outbox durable, retried, signed delivery of order
--                              events to Menyo (drained by `menyo-dispatch`)
--   private.menyo_inbound_requests  replay guard for Menyo write-backs
--   trigger on order_status_events  enqueue (separate trigger, so
--                              notify_order_status_event is untouched: house rule 2)
--   cron                       outbox drain (30 s), auto-sync (15 min), prune
--
-- ================= SECURITY NOTES =================
--   * Every new table: revoke from public/anon/authenticated first (rule 5b).
--   * Every definer RPC: revoke from public/anon (rule 3), then grant the one
--     role that needs it. service_role RPCs additionally refuse any call that
--     carries a request JWT, so a future mis-grant still fails closed.
--   * Role checks use coalesce(..., '') (rule 4).
--   * No secret lives in the database. The Menyo API key and both HMAC secrets
--     are edge-function secrets; triggers only nudge functions with the
--     existing Vault `push_internal_secret` via public.push_headers().
--   * Order events carry no customer PII (no phone, address, name, geo).
--
-- ================= ROLLOUT =================
-- Inert until ops sets platform_settings.menyo_integration_enabled = true
-- (admin-web → Integrations → Menyo), after the edge functions and their
-- secrets are deployed. Non-destructive: additive columns/tables/functions.

-- ---------------------------------------------------------------------------
-- 0. Kill switch
-- ---------------------------------------------------------------------------
insert into public.platform_settings (key, value)
values ('menyo_integration_enabled', 'false'::jsonb)
on conflict (key) do nothing;

create or replace function private.menyo_enabled()
returns boolean
language sql
stable
security definer set search_path = public, pg_temp
as $$
  select coalesce((select (value #>> '{}')::boolean
                     from public.platform_settings
                    where key = 'menyo_integration_enabled'), false);
$$;
revoke all on function private.menyo_enabled() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Links
-- ---------------------------------------------------------------------------
create table public.menyo_links (
  restaurant_id         uuid primary key references public.restaurants(id) on delete cascade,
  -- Menyo PartnerLink id (cuid). Opaque; useless without the Menyo API key.
  menyo_link_id         text not null unique check (menyo_link_id ~ '^[a-z0-9]{20,40}$'),
  menyo_place_name      text check (menyo_place_name is null or length(menyo_place_name) <= 200),
  menyo_place_currency  text check (menyo_place_currency is null or menyo_place_currency ~ '^[A-Z]{3}$'),
  status                text not null default 'active' check (status in ('active', 'paused', 'revoked')),
  -- Mirrors of the venue's Menyo toggles, refreshed on every link.updated.
  orders_enabled        boolean not null default true,
  menu_sharing_enabled  boolean not null default true,
  auto_sync             boolean not null default false,
  last_synced_at        timestamptz,
  last_sync_etag        text check (last_sync_etag is null or length(last_sync_etag) <= 100),
  last_sync_summary     jsonb,
  last_sync_error       text check (last_sync_error is null or length(last_sync_error) <= 500),
  connected_by          uuid,
  connected_at          timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
revoke all on table public.menyo_links from public, anon, authenticated;
alter table public.menyo_links enable row level security;
grant select on table public.menyo_links to authenticated;
grant select, insert, update, delete on table public.menyo_links to service_role;

create policy menyo_links_read on public.menyo_links
  for select to authenticated
  using (public.is_merchant_staff(restaurant_id)
         or coalesce(public.auth_role()::text, '') in ('admin', 'dispatcher'));

comment on table public.menyo_links is
  'One Menyo Pro connection per restaurant (consented via a Menyo pairing code or set up by Menyo admins). Written only by service_role RPCs/edge functions; staff of the restaurant and admins can read. Mig 267.';

-- ---------------------------------------------------------------------------
-- 2. Catalog external refs
-- ---------------------------------------------------------------------------
alter table public.menu_sections
  add column if not exists external_source text,
  add column if not exists external_ref    text;
alter table public.menu_items
  add column if not exists external_source text,
  add column if not exists external_ref    text;
alter table public.modifiers
  add column if not exists external_source text,
  add column if not exists external_ref    text;
alter table public.modifier_options
  add column if not exists external_source text,
  add column if not exists external_ref    text;

alter table public.menu_sections   add constraint menu_sections_external_ref_pair
  check ((external_source is null) = (external_ref is null) and (external_source is null or external_source = 'menyo'));
alter table public.menu_items      add constraint menu_items_external_ref_pair
  check ((external_source is null) = (external_ref is null) and (external_source is null or external_source = 'menyo'));
alter table public.modifiers       add constraint modifiers_external_ref_pair
  check ((external_source is null) = (external_ref is null) and (external_source is null or external_source = 'menyo'));
alter table public.modifier_options add constraint modifier_options_external_ref_pair
  check ((external_source is null) = (external_ref is null) and (external_source is null or external_source = 'menyo'));

create unique index if not exists menu_sections_external_ref_uniq
  on public.menu_sections (restaurant_id, external_source, external_ref) where external_ref is not null;
create unique index if not exists menu_items_external_ref_uniq
  on public.menu_items (restaurant_id, external_source, external_ref) where external_ref is not null;
create unique index if not exists modifiers_external_ref_uniq
  on public.modifiers (item_id, external_source, external_ref) where external_ref is not null;
create unique index if not exists modifier_options_external_ref_uniq
  on public.modifier_options (modifier_id, external_source, external_ref) where external_ref is not null;

-- Existing menu APIs carry table-level write privileges, so a column grant
-- cannot protect these columns. Same pattern as require_dish_stock_rpc: client
-- roles may not set or change a Menyo link; definer RPCs (the sync) may.
create function private.guard_menyo_catalog_refs()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') and (
       (tg_op = 'INSERT' and (new.external_ref is not null or new.external_source is not null))
    or (tg_op = 'UPDATE' and (new.external_ref is distinct from old.external_ref
                              or new.external_source is distinct from old.external_source))
  ) then
    raise exception 'EXTERNAL_REF_READONLY: links to Menyo are managed by the Menyo sync'
      using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function private.guard_menyo_catalog_refs() from public, anon, authenticated;

create trigger menu_sections_menyo_ref_guard before insert or update of external_source, external_ref
  on public.menu_sections for each row execute function private.guard_menyo_catalog_refs();
create trigger menu_items_menyo_ref_guard before insert or update of external_source, external_ref
  on public.menu_items for each row execute function private.guard_menyo_catalog_refs();
create trigger modifiers_menyo_ref_guard before insert or update of external_source, external_ref
  on public.modifiers for each row execute function private.guard_menyo_catalog_refs();
create trigger modifier_options_menyo_ref_guard before insert or update of external_source, external_ref
  on public.modifier_options for each row execute function private.guard_menyo_catalog_refs();

-- ---------------------------------------------------------------------------
-- 3. Outbox + replay guard
-- ---------------------------------------------------------------------------
create table private.menyo_event_outbox (
  -- Doubles as the Menyo event id: retries of one row are one logical event.
  id               uuid primary key default gen_random_uuid(),
  restaurant_id    uuid not null references public.restaurants(id) on delete cascade,
  order_id         uuid not null references public.orders(id) on delete cascade,
  event_type       text not null check (event_type in ('order.placed', 'order.status_changed', 'order.cancelled')),
  sequence         bigint not null,
  payload          jsonb not null,
  status           text not null default 'pending'
                     check (status in ('pending', 'sending', 'retrying', 'delivered', 'dead', 'discarded')),
  attempts         int not null default 0,
  next_attempt_at  timestamptz not null default now(),
  locked_at        timestamptz,
  last_http_status int,
  last_error       text check (last_error is null or length(last_error) <= 500),
  created_at       timestamptz not null default now(),
  delivered_at     timestamptz
);
create index menyo_event_outbox_due_idx
  on private.menyo_event_outbox (next_attempt_at)
  where status in ('pending', 'retrying', 'sending');
create index menyo_event_outbox_restaurant_idx
  on private.menyo_event_outbox (restaurant_id, created_at desc);
create index menyo_event_outbox_dead_idx
  on private.menyo_event_outbox (created_at desc) where status = 'dead';
revoke all on table private.menyo_event_outbox from public, anon, authenticated;

create table private.menyo_inbound_requests (
  request_id   uuid primary key,
  kind         text not null,
  received_at  timestamptz not null default now()
);
create index menyo_inbound_requests_received_idx on private.menyo_inbound_requests (received_at);
revoke all on table private.menyo_inbound_requests from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Building and enqueueing an order event
-- ---------------------------------------------------------------------------
-- The data a kitchen needs, nothing else: no customer name, phone, address or
-- geo. The rider is reduced to a first name. Money in integer minor units.
create function private.menyo_order_snapshot(p_order_id uuid, p_status public.order_status_type)
returns jsonb
language sql
stable
security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id',             o.id,
    'shortCode',      o.short_code,
    'status',         p_status,
    'placedAt',       o.placed_at,
    'kitchenReadyBy', o.kitchen_ready_by,
    'etaAt',          o.eta_at,
    'currency',       'EGP',
    'subtotalMinor',  greatest(o.subtotal_egp, 0)::bigint * 100,
    'payment',        jsonb_build_object('kind', o.payment_method_kind, 'collectedBy', 'sharmeats'),
    'kitchenNotes',   nullif(left(btrim(coalesce(o.kitchen_notes, '')), 1000), ''),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name',           left(oi.name_snapshot, 200),
               'quantity',       oi.quantity,
               'unitPriceMinor', greatest(oi.unit_price_snapshot, 0)::bigint * 100,
               'lineTotalMinor', greatest(oi.line_total, 0)::bigint * 100,
               'notes',          nullif(left(btrim(coalesce(oi.notes, '')), 500), ''),
               'menyoItemId',    mi.external_ref,
               'modifiers', coalesce((
                  select jsonb_agg(jsonb_build_object(
                           'group',      left(coalesce(m->>'modifierName', ''), 120),
                           'option',     left(coalesce(m->>'optionName', ''), 160),
                           'priceMinor', coalesce((m->>'priceDeltaEgp')::int, 0) * 100))
                    from jsonb_array_elements(
                           case when jsonb_typeof(oi.modifiers_snapshot) = 'array'
                                then oi.modifiers_snapshot else '[]'::jsonb end) m), '[]'::jsonb))
             order by oi.receipt_line_index nulls last, oi.created_at, oi.id)
        from public.order_items oi
        left join public.menu_items mi
          on mi.id = oi.catalog_item_id and mi.external_source = 'menyo'
       where oi.order_id = o.id), '[]'::jsonb),
    'rider', case
               when o.rider is null or coalesce(btrim(o.rider->>'name'), '') = '' then null
               else jsonb_build_object('firstName', left(split_part(btrim(o.rider->>'name'), ' ', 1), 60))
             end
  )
  from public.orders o
  where o.id = p_order_id;
$$;
revoke all on function private.menyo_order_snapshot(uuid, public.order_status_type) from public, anon, authenticated;

create function private.menyo_nudge(p_task text)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  v_base text;
begin
  select value #>> '{}' into v_base from public.platform_settings where key = 'functions_base_url';
  if v_base is null or v_base = '' then return; end if;
  perform net.http_post(
    url     := v_base || '/menyo-dispatch',
    body    := jsonb_build_object('task', p_task),
    headers := public.push_headers()
  );
exception when others then
  return;  -- a nudge is an optimisation; the cron drains regardless
end;
$$;
revoke all on function private.menyo_nudge(text) from public, anon, authenticated;

create function private.enqueue_menyo_event(
  p_order_id uuid,
  p_status public.order_status_type,
  p_occurred_at timestamptz
)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  v_order   public.orders;
  v_link    public.menyo_links;
  v_id      uuid := gen_random_uuid();
  v_seq     bigint := (extract(epoch from clock_timestamp()) * 1000000)::bigint;
  v_type    text;
  v_payload jsonb;
begin
  if not private.menyo_enabled() then return; end if;
  select * into v_order from public.orders where id = p_order_id;
  if not found then return; end if;
  select * into v_link from public.menyo_links
   where restaurant_id = v_order.restaurant_id and status = 'active' and orders_enabled;
  if not found then return; end if;
  -- An unpaid card order is not the kitchen's business yet; menyo_card_paid
  -- enqueues its 'placed' once the payment clears.
  if p_status = 'placed' and v_order.payment_method = 'card' and v_order.payment_status <> 'paid' then
    return;
  end if;
  v_type := case
              when p_status = 'placed' then 'order.placed'
              when p_status in ('cancelled', 'rejected') then 'order.cancelled'
              else 'order.status_changed'
            end;
  v_payload := jsonb_build_object(
    'id',         v_id,
    'type',       v_type,
    'occurredAt', p_occurred_at,
    'sequence',   v_seq,
    'data', jsonb_build_object(
      'linkId',     v_link.menyo_link_id,
      'merchantId', v_order.restaurant_id,
      'order',      private.menyo_order_snapshot(p_order_id, p_status)
    )
  );
  insert into private.menyo_event_outbox (id, restaurant_id, order_id, event_type, sequence, payload)
  values (v_id, v_order.restaurant_id, p_order_id, v_type, v_seq, v_payload);
  perform private.menyo_nudge('dispatch');
end;
$$;
revoke all on function private.enqueue_menyo_event(uuid, public.order_status_type, timestamptz) from public, anon, authenticated;

create function private.menyo_order_status_event()
returns trigger
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  perform private.enqueue_menyo_event(new.order_id, new.status, new.created_at);
  return new;
exception when others then
  raise warning '[menyo] enqueue failed for order %: %', new.order_id, sqlerrm;
  return new;  -- never block the order flow
end;
$$;
revoke all on function private.menyo_order_status_event() from public, anon, authenticated;

create trigger order_status_events_menyo
  after insert on public.order_status_events
  for each row execute function private.menyo_order_status_event();

create function private.menyo_card_paid()
returns trigger
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  perform private.enqueue_menyo_event(new.id, 'placed', now());
  return new;
exception when others then
  raise warning '[menyo] card-paid enqueue failed for order %: %', new.id, sqlerrm;
  return new;
end;
$$;
revoke all on function private.menyo_card_paid() from public, anon, authenticated;

create trigger orders_menyo_card_paid
  after update of payment_status on public.orders
  for each row
  when (new.payment_status = 'paid' and old.payment_status is distinct from 'paid' and new.status = 'placed')
  execute function private.menyo_card_paid();

-- ---------------------------------------------------------------------------
-- 5. Outbox drain (service_role: the menyo-dispatch edge function)
-- ---------------------------------------------------------------------------
create function public.menyo_outbox_claim(p_limit int default 25)
returns table (id uuid, payload jsonb, attempts int)
language plpgsql
security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  return query
  update private.menyo_event_outbox o
     set status = 'sending', locked_at = now(), attempts = o.attempts + 1
   where o.id in (
           select c.id from private.menyo_event_outbox c
            where (c.status in ('pending', 'retrying') and c.next_attempt_at <= now())
               -- a worker that died mid-send must not strand its rows
               or (c.status = 'sending' and c.locked_at < now() - interval '2 minutes')
            order by c.created_at
            limit least(greatest(coalesce(p_limit, 25), 1), 100)
            for update skip locked)
  returning o.id, o.payload, o.attempts;
end;
$$;
revoke all on function public.menyo_outbox_claim(int) from public, anon, authenticated;
grant execute on function public.menyo_outbox_claim(int) to service_role;

-- p_outcome: 'delivered' (2xx), 'retry' (5xx / 429 / network), 'dead' (other 4xx)
create function public.menyo_outbox_complete(
  p_id uuid,
  p_outcome text,
  p_http_status int default null,
  p_error text default null
)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  v_attempts int;
  -- 10 s, 30 s, 2 min, 10 min, 30 min, then hourly: about 24 h in total.
  c_max_attempts constant int := 30;
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if p_outcome not in ('delivered', 'retry', 'dead') then
    raise exception 'INVALID_OUTCOME' using errcode = 'check_violation';
  end if;
  select attempts into v_attempts from private.menyo_event_outbox where id = p_id and status = 'sending' for update;
  if not found then return; end if;
  if p_outcome = 'delivered' then
    update private.menyo_event_outbox
       set status = 'delivered', delivered_at = now(), locked_at = null,
           last_http_status = p_http_status, last_error = null
     where id = p_id;
  elsif p_outcome = 'dead' or v_attempts >= c_max_attempts then
    update private.menyo_event_outbox
       set status = 'dead', locked_at = null, last_http_status = p_http_status, last_error = left(p_error, 500)
     where id = p_id;
  else
    update private.menyo_event_outbox
       set status = 'retrying', locked_at = null, last_http_status = p_http_status, last_error = left(p_error, 500),
           next_attempt_at = now() + case v_attempts
                                        when 1 then interval '10 seconds'
                                        when 2 then interval '30 seconds'
                                        when 3 then interval '2 minutes'
                                        when 4 then interval '10 minutes'
                                        when 5 then interval '30 minutes'
                                        else interval '1 hour'
                                      end
     where id = p_id;
  end if;
end;
$$;
revoke all on function public.menyo_outbox_complete(uuid, text, int, text) from public, anon, authenticated;
grant execute on function public.menyo_outbox_complete(uuid, text, int, text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Link lifecycle (service_role: menyo-merchant / menyo-inbound)
-- ---------------------------------------------------------------------------
create function public.menyo_link_upsert(
  p_restaurant_id uuid,
  p_menyo_link_id text,
  p_place_name text,
  p_place_currency text,
  p_orders_enabled boolean,
  p_menu_sharing_enabled boolean,
  p_actor uuid
)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  insert into public.menyo_links as l
    (restaurant_id, menyo_link_id, menyo_place_name, menyo_place_currency, status,
     orders_enabled, menu_sharing_enabled, connected_by, connected_at, updated_at)
  values
    (p_restaurant_id, p_menyo_link_id, left(p_place_name, 200), upper(p_place_currency), 'active',
     coalesce(p_orders_enabled, true), coalesce(p_menu_sharing_enabled, true), p_actor, now(), now())
  on conflict (restaurant_id) do update
     set menyo_link_id        = excluded.menyo_link_id,
         menyo_place_name     = excluded.menyo_place_name,
         menyo_place_currency = excluded.menyo_place_currency,
         status               = 'active',
         orders_enabled       = excluded.orders_enabled,
         menu_sharing_enabled = excluded.menu_sharing_enabled,
         connected_by         = excluded.connected_by,
         -- a re-pair of a revoked link is a fresh connection
         connected_at         = case when l.status = 'revoked' then now() else l.connected_at end,
         last_sync_etag       = case when l.menyo_link_id <> excluded.menyo_link_id then null else l.last_sync_etag end,
         updated_at           = now();
end;
$$;
revoke all on function public.menyo_link_upsert(uuid, text, text, text, boolean, boolean, uuid) from public, anon, authenticated;
grant execute on function public.menyo_link_upsert(uuid, text, text, text, boolean, boolean, uuid) to service_role;

create function public.menyo_link_apply_update(
  p_menyo_link_id text,
  p_restaurant_id uuid,
  p_status text,
  p_orders_enabled boolean default null,
  p_menu_sharing_enabled boolean default null
)
returns boolean
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if p_status not in ('active', 'paused', 'revoked') then
    raise exception 'INVALID_STATUS' using errcode = 'check_violation';
  end if;
  update public.menyo_links
     set status = p_status,
         orders_enabled = coalesce(p_orders_enabled, orders_enabled),
         menu_sharing_enabled = coalesce(p_menu_sharing_enabled, menu_sharing_enabled),
         auto_sync = case when p_status = 'revoked' then false else auto_sync end,
         updated_at = now()
   where menyo_link_id = p_menyo_link_id
     and restaurant_id = p_restaurant_id;
  return found;
end;
$$;
revoke all on function public.menyo_link_apply_update(text, uuid, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.menyo_link_apply_update(text, uuid, text, boolean, boolean) to service_role;

create function public.menyo_record_sync(
  p_restaurant_id uuid,
  p_etag text,
  p_summary jsonb,
  p_error text
)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  update public.menyo_links
     set last_synced_at    = case when p_error is null then now() else last_synced_at end,
         last_sync_etag    = case when p_error is null then coalesce(left(p_etag, 100), last_sync_etag) else last_sync_etag end,
         last_sync_summary = case when p_error is null then coalesce(p_summary, last_sync_summary) else last_sync_summary end,
         last_sync_error   = left(p_error, 500),
         updated_at        = now()
   where restaurant_id = p_restaurant_id;
end;
$$;
revoke all on function public.menyo_record_sync(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.menyo_record_sync(uuid, text, jsonb, text) to service_role;

-- Owners/managers choose whether the menu re-syncs on its own.
create function public.set_menyo_auto_sync(p_restaurant_id uuid, p_enabled boolean)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null
     or not (public.is_merchant_manager(p_restaurant_id)
             or coalesce(public.auth_role()::text, '') = 'admin') then
    raise exception 'MANAGER_REQUIRED' using errcode = 'insufficient_privilege';
  end if;
  update public.menyo_links
     set auto_sync = coalesce(p_enabled, false), updated_at = now()
   where restaurant_id = p_restaurant_id and status <> 'revoked';
  if not found then
    raise exception 'MENYO_NOT_CONNECTED' using errcode = 'check_violation';
  end if;
end;
$$;
revoke all on function public.set_menyo_auto_sync(uuid, boolean) from public, anon;
grant execute on function public.set_menyo_auto_sync(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Menu sync (service_role: menyo-merchant / menyo-dispatch autosync)
-- ---------------------------------------------------------------------------
-- Validation helpers. Each raises MENYO_SYNC_INVALID with the path it failed
-- on, so a bad payload is rejected whole (the RPC is one transaction).
create function private.menyo_req_text(p_obj jsonb, p_key text, p_min int, p_max int, p_path text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare v text;
begin
  if jsonb_typeof(p_obj -> p_key) is distinct from 'string' then
    raise exception 'MENYO_SYNC_INVALID: %.% must be a string', p_path, p_key using errcode = 'invalid_parameter_value';
  end if;
  v := btrim(p_obj ->> p_key);
  if length(v) < p_min or length(v) > p_max then
    raise exception 'MENYO_SYNC_INVALID: %.% must be % to % characters', p_path, p_key, p_min, p_max using errcode = 'invalid_parameter_value';
  end if;
  return v;
end;
$$;
revoke all on function private.menyo_req_text(jsonb, text, int, int, text) from public, anon, authenticated;

create function private.menyo_req_int(p_obj jsonb, p_key text, p_min int, p_max int, p_path text)
returns int
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if jsonb_typeof(p_obj -> p_key) is distinct from 'number' or (p_obj ->> p_key) !~ '^-?[0-9]{1,9}$' then
    raise exception 'MENYO_SYNC_INVALID: %.% must be an integer', p_path, p_key using errcode = 'invalid_parameter_value';
  end if;
  if (p_obj ->> p_key)::int < p_min or (p_obj ->> p_key)::int > p_max then
    raise exception 'MENYO_SYNC_INVALID: %.% must be between % and %', p_path, p_key, p_min, p_max using errcode = 'invalid_parameter_value';
  end if;
  return (p_obj ->> p_key)::int;
end;
$$;
revoke all on function private.menyo_req_int(jsonb, text, int, int, text) from public, anon, authenticated;

create function private.menyo_req_bool(p_obj jsonb, p_key text, p_path text)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if jsonb_typeof(p_obj -> p_key) is distinct from 'boolean' then
    raise exception 'MENYO_SYNC_INVALID: %.% must be a boolean', p_path, p_key using errcode = 'invalid_parameter_value';
  end if;
  return (p_obj ->> p_key)::boolean;
end;
$$;
revoke all on function private.menyo_req_bool(jsonb, text, text) from public, anon, authenticated;

create function private.menyo_req_ref(p_obj jsonb, p_path text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
begin
  if jsonb_typeof(p_obj -> 'ref') is distinct from 'string' or (p_obj ->> 'ref') !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'MENYO_SYNC_INVALID: %.ref is not a valid Menyo id', p_path using errcode = 'invalid_parameter_value';
  end if;
  return p_obj ->> 'ref';
end;
$$;
revoke all on function private.menyo_req_ref(jsonb, text) from public, anon, authenticated;

-- Applies an already-converted (EGP, English) menu. The edge function owns the
-- Menyo-shaped parsing and FX conversion; this function owns the catalog
-- invariants and is the authority on what gets written.
--
-- Matching, in order: a row already linked to the same Menyo id; else an
-- UNLINKED row with the same name in the same place (adopted, so a first sync
-- over a hand-built menu does not duplicate it); else a new row.
-- Menyo wins on synced fields. Not synced, so left alone: extra SharmEats
-- flags (halal, allergens...), a photo when Menyo has none, rows SharmEats
-- created itself. Menyo items that disappear are made unavailable, never
-- deleted (order history references them); Menyo modifier groups and options
-- that disappear are deleted (nothing references them).
create function public.apply_menyo_menu_sync(p_restaurant_id uuid, p_menu jsonb)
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
               is_available = v_avail,
               flags        = v_flags,
               sort_order   = v_sort
         where id = v_item_id
           and (section_id, name, description, price_egp, image, is_available, flags, sort_order)
               is distinct from
               (v_section_id, v_name, v_desc, v_price, case when v_image = '' then image else v_image end,
                v_avail, v_flags, v_sort);
        get diagnostics v_rows = row_count;
        n_items_updated := n_items_updated + v_rows;
      end if;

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
            values (v_mod_id, v_name, v_delta, v_avail, v_default, v_sort, 'menyo', v_ref);
            n_opts_written := n_opts_written + 1;
          else
            update public.modifier_options
               set name = v_name, price_delta_egp = v_delta, is_available = v_avail,
                   -- the restock deadline only exists while unavailable
                   restock_at = case when v_avail then null else restock_at end,
                   is_default = v_default, sort_order = v_sort
             where id = v_opt_id
               and (name, price_delta_egp, is_available, is_default, sort_order)
                   is distinct from (v_name, v_delta, v_avail, v_default, v_sort);
            get diagnostics v_rows = row_count;
            n_opts_written := n_opts_written + v_rows;
          end if;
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

-- ---------------------------------------------------------------------------
-- 8. Kitchen steps taken in Menyo (service_role: menyo-inbound)
-- ---------------------------------------------------------------------------
-- The merchant subset of advance_order_status, for an actor with no SharmEats
-- session: the signed request from Menyo IS the authentication, and the link
-- binds it to exactly one restaurant. Kept deliberately narrow — no courier
-- steps, no cancellation, no driver, no money.
create function public.menyo_advance_order_status(
  p_request_id uuid,
  p_menyo_link_id text,
  p_order_id uuid,
  p_new_status public.order_status_type,
  p_note text default null
)
returns jsonb
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  v_order public.orders;
  v_link  public.menyo_links;
  v_note  text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
  v_ok    boolean;
begin
  if auth.uid() is not null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if not private.menyo_enabled() then
    raise exception 'INTEGRATION_DISABLED' using errcode = 'check_violation';
  end if;
  -- Replay guard. Rolled back with everything else if anything below fails,
  -- so a refused request may be retried with the same id.
  insert into private.menyo_inbound_requests (request_id, kind) values (p_request_id, 'order.status')
  on conflict (request_id) do nothing;
  if not found then
    return jsonb_build_object('result', 'duplicate');
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'ORDER_NOT_FOUND' using errcode = 'check_violation';
  end if;
  select * into v_link from public.menyo_links where restaurant_id = v_order.restaurant_id;
  -- The order must belong to the restaurant this link is for.
  if not found or v_link.menyo_link_id <> p_menyo_link_id then
    raise exception 'LINK_NOT_FOUND' using errcode = 'check_violation';
  end if;
  if v_link.status <> 'active' or not v_link.orders_enabled then
    raise exception 'LINK_NOT_ACTIVE' using errcode = 'check_violation';
  end if;
  if v_order.status = p_new_status then
    return jsonb_build_object('result', 'noop', 'status', v_order.status);
  end if;
  if v_order.payment_method = 'card' and v_order.payment_status <> 'paid' and p_new_status <> 'rejected' then
    raise exception 'CARD_NOT_PAID' using errcode = 'check_violation';
  end if;
  v_ok := (v_order.status = 'placed'    and p_new_status in ('accepted', 'rejected'))
       or (v_order.status = 'accepted'  and p_new_status in ('preparing', 'rejected'))
       or (v_order.status = 'preparing' and p_new_status = 'ready');
  if not v_ok then
    raise exception 'ILLEGAL_TRANSITION: % -> %', v_order.status, p_new_status using errcode = 'check_violation';
  end if;

  update public.orders
     set status        = p_new_status,
         accepted_at   = case when p_new_status = 'accepted' then now() else accepted_at end,
         ready_at      = case when p_new_status = 'ready'    then now() else ready_at end,
         cancel_reason = case when p_new_status = 'rejected'
                              then coalesce(v_note, 'Rejected by the restaurant') else cancel_reason end
   where id = p_order_id;
  -- Same release as advance_order_status [054] for a terminal status.
  if p_new_status = 'rejected' and v_order.assigned_driver_id is not null then
    update public.drivers set status = 'online'
     where id = v_order.assigned_driver_id and status = 'on_job';
  end if;
  insert into public.order_status_events (order_id, status, actor_role, actor_id, note)
  values (p_order_id, p_new_status, 'merchant_staff', null, coalesce(v_note, 'via Menyo'));
  return jsonb_build_object('result', 'applied', 'status', p_new_status);
end;
$$;
revoke all on function public.menyo_advance_order_status(uuid, text, uuid, public.order_status_type, text) from public, anon, authenticated;
grant execute on function public.menyo_advance_order_status(uuid, text, uuid, public.order_status_type, text) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Ops (admin-web → Integrations)
-- ---------------------------------------------------------------------------
create function public.admin_menyo_overview()
returns jsonb
language plpgsql
stable
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  return jsonb_build_object(
    'enabled', private.menyo_enabled(),
    'links', coalesce((
      select jsonb_agg(jsonb_build_object(
               'restaurantId',       l.restaurant_id,
               'restaurantName',     r.name,
               'menyoLinkId',        l.menyo_link_id,
               'menyoPlaceName',     l.menyo_place_name,
               'menyoPlaceCurrency', l.menyo_place_currency,
               'status',             l.status,
               'ordersEnabled',      l.orders_enabled,
               'menuSharingEnabled', l.menu_sharing_enabled,
               'autoSync',           l.auto_sync,
               'lastSyncedAt',       l.last_synced_at,
               'lastSyncError',      l.last_sync_error,
               'connectedAt',        l.connected_at,
               'events24h', (select count(*) from private.menyo_event_outbox o
                              where o.restaurant_id = l.restaurant_id and o.created_at > now() - interval '24 hours'),
               'dead',      (select count(*) from private.menyo_event_outbox o
                              where o.restaurant_id = l.restaurant_id and o.status = 'dead'))
             order by l.updated_at desc)
        from public.menyo_links l join public.restaurants r on r.id = l.restaurant_id), '[]'::jsonb),
    'outbox', (
      select jsonb_build_object(
               'pending',      count(*) filter (where status = 'pending'),
               'retrying',     count(*) filter (where status in ('retrying', 'sending')),
               'dead',         count(*) filter (where status = 'dead'),
               'delivered24h', count(*) filter (where status = 'delivered' and delivered_at > now() - interval '24 hours'),
               'oldestDueAt',  min(next_attempt_at) filter (where status in ('pending', 'retrying')))
        from private.menyo_event_outbox),
    'deadLetters', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'restaurantName', d.name, 'eventType', d.event_type, 'shortCode', d.short_code,
               'attempts', d.attempts, 'lastHttpStatus', d.last_http_status, 'lastError', d.last_error,
               'createdAt', d.created_at) order by d.created_at desc)
        from (select o.*, r.name, ord.short_code
                from private.menyo_event_outbox o
                join public.restaurants r on r.id = o.restaurant_id
                join public.orders ord on ord.id = o.order_id
               where o.status = 'dead'
               order by o.created_at desc limit 50) d), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.admin_menyo_overview() from public, anon;
grant execute on function public.admin_menyo_overview() to authenticated;

create function public.admin_set_menyo_integration(p_enabled boolean)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  insert into public.platform_settings (key, value, updated_at)
  values ('menyo_integration_enabled', to_jsonb(coalesce(p_enabled, false)), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  if coalesce(p_enabled, false) then
    perform private.menyo_nudge('dispatch');
  end if;
end;
$$;
revoke all on function public.admin_set_menyo_integration(boolean) from public, anon;
grant execute on function public.admin_set_menyo_integration(boolean) to authenticated;

-- p_action: 'retry' (dead → pending, attempts reset) | 'discard'
create function public.admin_menyo_dead_letter(p_id uuid, p_action text)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if p_action = 'retry' then
    update private.menyo_event_outbox
       set status = 'pending', attempts = 0, next_attempt_at = now(), last_error = null
     where id = p_id and status = 'dead';
    if found then perform private.menyo_nudge('dispatch'); end if;
  elsif p_action = 'discard' then
    update private.menyo_event_outbox set status = 'discarded'
     where id = p_id and status in ('dead', 'retrying', 'pending');
  else
    raise exception 'INVALID_ACTION' using errcode = 'check_violation';
  end if;
end;
$$;
revoke all on function public.admin_menyo_dead_letter(uuid, text) from public, anon;
grant execute on function public.admin_menyo_dead_letter(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. Cron
-- ---------------------------------------------------------------------------
create function private.menyo_outbox_tick()
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if private.menyo_enabled() and exists (
    select 1 from private.menyo_event_outbox
     where (status in ('pending', 'retrying') and next_attempt_at <= now())
        or (status = 'sending' and locked_at < now() - interval '2 minutes')
  ) then
    perform private.menyo_nudge('dispatch');
  end if;
end;
$$;
revoke all on function private.menyo_outbox_tick() from public, anon, authenticated;

create function private.menyo_autosync_tick()
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
begin
  if private.menyo_enabled() and exists (
    select 1 from public.menyo_links where status = 'active' and auto_sync and menu_sharing_enabled
  ) then
    perform private.menyo_nudge('autosync');
  end if;
end;
$$;
revoke all on function private.menyo_autosync_tick() from public, anon, authenticated;

create function private.menyo_prune()
returns void
language sql
security definer set search_path = public, pg_temp
as $$
  delete from private.menyo_event_outbox
   where status in ('delivered', 'discarded') and created_at < now() - interval '30 days';
  delete from private.menyo_inbound_requests where received_at < now() - interval '7 days';
$$;
revoke all on function private.menyo_prune() from public, anon, authenticated;

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('sharmeats-menyo-outbox', '30 seconds', 'select private.menyo_outbox_tick();');
    perform cron.schedule('sharmeats-menyo-autosync', '*/15 * * * *', 'select private.menyo_autosync_tick();');
    perform cron.schedule('sharmeats-menyo-prune', '40 3 * * *', 'select private.menyo_prune();');
  end if;
end;
$cron$;

-- ---------------------------------------------------------------------------
-- 11. Self-checks (house rules 3 and 5b), fail the migration if violated
-- ---------------------------------------------------------------------------
do $assert$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.menyo_outbox_claim(integer)',
    'public.menyo_outbox_complete(uuid,text,integer,text)',
    'public.menyo_link_upsert(uuid,text,text,text,boolean,boolean,uuid)',
    'public.menyo_link_apply_update(text,uuid,text,boolean,boolean)',
    'public.menyo_record_sync(uuid,text,jsonb,text)',
    'public.apply_menyo_menu_sync(uuid,jsonb)',
    'public.menyo_advance_order_status(uuid,text,uuid,public.order_status_type,text)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute')
       or has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception '[267] service-role RPC % is executable by a client role', v_fn;
    end if;
  end loop;
  if has_table_privilege('anon', 'public.menyo_links', 'select')
     or has_table_privilege('authenticated', 'public.menyo_links', 'insert,update,delete,truncate') then
    raise exception '[267] menyo_links has a client write/anon grant';
  end if;
  if has_table_privilege('anon', 'private.menyo_event_outbox', 'select,insert,update,delete,truncate')
     or has_table_privilege('authenticated', 'private.menyo_event_outbox', 'select,insert,update,delete,truncate') then
    raise exception '[267] the Menyo outbox is reachable by a client role';
  end if;
end;
$assert$;
