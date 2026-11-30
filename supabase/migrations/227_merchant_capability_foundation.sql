-- C1_merchant_capability_foundation.sql   (draft; name it NNN_ at apply time)
--
-- Restaurant half of plan step 3 "role_capability_foundation".
-- STRICTLY ADDITIVE: this file only CREATEs new objects. It does not alter,
-- replace or re-grant any existing function, policy, trigger, table or
-- constraint. Nothing existing calls the new objects yet, so there is no
-- behaviour change for any shipped client.
--
-- New objects
--   public.merchant_capability_keys()                      IMMUTABLE, invoker
--   public.merchant_role_has(p_role, p_capability)          IMMUTABLE, invoker
--   public.merchant_can(p_restaurant_id, p_capability)      STABLE, SECURITY DEFINER
--   private.merchant_staff_with(p_restaurant_id, p_capability)  STABLE, SECURITY DEFINER (triggers only)
--   public.my_merchant_capabilities()                       STABLE, SECURITY DEFINER
--   public.my_restaurant_tiers()                            STABLE, SECURITY DEFINER
--   private.merchant_staff_events                           audit table (nothing writes it yet)
--   private.merchant_payout_change_events                   audit table (nothing writes it yet)
--
-- Role -> capability map (design-merchant.json + synthesize.json, approved
-- decisions 3 and 4; 'accountant' is deferred and therefore absent):
--   owner   : all 11 keys
--   manager : view_orders, update_order_status, toggle_availability,
--             manage_menu, manage_store, view_analytics, submit_kyc, manage_team
--             (no view_finance / manage_payouts / assign_roles; the "Kitchen
--             staff only" limit on manage_team is the later grant rule, not
--             this map)
--   staff   : view_orders, update_order_status, toggle_availability
-- Any other role, any unknown key, and any NULL input -> false (never NULL).
--
-- Blocked users (approved decision 14): merchant_can, merchant_staff_with,
-- my_merchant_capabilities and my_restaurant_tiers all ignore merchant_staff
-- rows whose users.is_blocked is true. is_merchant_staff/is_merchant_manager
-- are NOT changed and still ignore is_blocked.
--
-- Tier visibility (design-merchant.json, capability view_analytics):
-- my_restaurant_tiers returns a brand's row only when the caller's role there
-- holds view_analytics or view_finance, so Kitchen ('staff') gets no tier row.
-- commission_pct is NULL unless the caller holds view_finance at that brand.
-- The legacy zero-arg my_restaurant_tier() is untouched and still shows
-- tier and commission to every member.
--
-- Parameter names: p_capability, matching the live helpers
-- (has_platform_capability, assert_platform_capability) and C2's
-- ops_can(p_capability). Input parameter names cannot be changed by
-- CREATE OR REPLACE and PostgREST binds them by name, so this is final.
--
-- Plain CREATE (no OR REPLACE / IF NOT EXISTS) on purpose: if any of these
-- names already exists the migration fails loudly instead of silently
-- replacing someone else's object.
--
-- No transaction-control statements: apply_migration wraps the file itself.

-- The two FKs to public.users / public.restaurants take SHARE ROW EXCLUSIVE on
-- those tables until the transaction ends. Fail fast instead of queueing behind a long
-- transaction and blocking every write to users/restaurants meanwhile.
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Static capability vocabulary and role map (pure, no table access)
-- ---------------------------------------------------------------------------

create function public.merchant_capability_keys()
returns text[]
language sql
immutable
parallel safe
set search_path = pg_catalog, pg_temp
as $$
  -- Canonical order; clients and my_merchant_capabilities() use it as-is.
  -- Changing this list is a migration, never a client release.
  select array[
    'view_orders',
    'update_order_status',
    'toggle_availability',
    'manage_menu',
    'manage_store',
    'view_analytics',
    'view_finance',
    'manage_payouts',
    'submit_kyc',
    'manage_team',
    'assign_roles'
  ]::text[];
$$;

comment on function public.merchant_capability_keys() is
  'The 11 restaurant-side capability keys in canonical order. Static; changes only by migration.';

create function public.merchant_role_has(p_role text, p_capability text)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog, pg_temp
as $$
  -- Fails closed: an unknown key, an unknown role, or a NULL in either
  -- argument yields false, never NULL (the outer coalesce absorbs the NULL
  -- that "NULL = any(...)" produces). Not STRICT for the same reason.
  select coalesce(
    p_capability = any (public.merchant_capability_keys())
    and case p_role
          when 'owner'   then true
          when 'manager' then p_capability = any (array[
                                'view_orders',
                                'update_order_status',
                                'toggle_availability',
                                'manage_menu',
                                'manage_store',
                                'view_analytics',
                                'submit_kyc',
                                'manage_team'
                              ]::text[])
          when 'staff'   then p_capability = any (array[
                                'view_orders',
                                'update_order_status',
                                'toggle_availability'
                              ]::text[])
          else false
        end,
    false);
$$;

comment on function public.merchant_role_has(text, text) is
  'Static restaurant role -> capability map. owner = every key; manager = all but view_finance, manage_payouts, assign_roles; staff (shown as Kitchen) = view_orders, update_order_status, toggle_availability. Unknown role/key or NULL -> false, never NULL.';

-- ---------------------------------------------------------------------------
-- 2. Caller-scoped check: does auth.uid() hold p_capability at this venue?
-- ---------------------------------------------------------------------------

create function public.merchant_can(p_restaurant_id uuid, p_capability text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- exists() is never NULL: no session (auth.uid() NULL), NULL arguments,
  -- non-members, blocked users and unknown keys all return false.
  select exists (
    select 1
      from public.merchant_staff ms
      join public.users u on u.id = ms.profile_id        -- live identity (mig 159 pattern)
     where ms.profile_id = auth.uid()
       and ms.restaurant_id = p_restaurant_id
       and coalesce(u.is_blocked, false) = false          -- decision 14
       and public.merchant_role_has(ms.staff_role, p_capability)
  );
$$;

comment on function public.merchant_can(uuid, text) is
  'True when the calling user is attached to the restaurant, is not blocked, and their staff_role grants the capability per merchant_role_has(). Never NULL. Not for use in anon-readable policies (anon has no EXECUTE).';

-- ---------------------------------------------------------------------------
-- 3. Recipient lookup for triggers/notifications (no caller identity).
--    Lives in private: no client role has USAGE on that schema, and EXECUTE is
--    revoked from every client role as well. Callers must be SECURITY DEFINER.
-- ---------------------------------------------------------------------------

create function private.merchant_staff_with(p_restaurant_id uuid, p_capability text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select ms.profile_id
    from public.merchant_staff ms
    join public.users u on u.id = ms.profile_id
   where ms.restaurant_id = p_restaurant_id
     and coalesce(u.is_blocked, false) = false
     and public.merchant_role_has(ms.staff_role, p_capability)
   order by ms.profile_id;
$$;

comment on function private.merchant_staff_with(uuid, text) is
  'Profile ids of non-blocked staff at the restaurant whose role grants the capability. For SECURITY DEFINER triggers and notification fan-out only; never granted to a client role.';

-- ---------------------------------------------------------------------------
-- 4. Client reads
-- ---------------------------------------------------------------------------

create function public.my_merchant_capabilities()
returns table (
  restaurant_id   uuid,
  restaurant_name text,
  staff_role      text,
  capabilities    text[]
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- One row per brand the caller staffs, ordered by restaurant_id.
  -- No rows for anonymous callers, non-members and blocked users.
  -- capabilities is in canonical key order and equals exactly the keys for
  -- which merchant_can(restaurant_id, key) is true.
  select ms.restaurant_id,
         r.name,
         ms.staff_role,
         array(
           select k.cap
             from unnest(public.merchant_capability_keys()) with ordinality as k(cap, ord)
            where public.merchant_role_has(ms.staff_role, k.cap)
            order by k.ord
         )
    from public.merchant_staff ms
    join public.users u       on u.id = ms.profile_id
    join public.restaurants r on r.id = ms.restaurant_id
   where ms.profile_id = auth.uid()
     and coalesce(u.is_blocked, false) = false
   order by ms.restaurant_id;
$$;

comment on function public.my_merchant_capabilities() is
  'One row per brand the caller staffs: restaurant_id, restaurant_name, staff_role, capabilities[] (canonical order). Empty for anonymous, non-member and blocked callers.';

create function public.my_restaurant_tiers()
returns table (
  restaurant_id      uuid,
  tier               text,
  orders_rolling_90d integer,
  commission_pct     numeric,
  featured           boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- Per-brand successor of the zero-arg my_restaurant_tier() (which is kept,
  -- unchanged, for shipped clients). Same columns, plus restaurant_id,
  -- deterministic order instead of LIMIT 1, and blocked users excluded.
  -- Rows are gated per brand on view_analytics or view_finance
  -- (design-merchant.json): Kitchen ('staff') gets no row. commission_pct is
  -- masked (NULL) unless the caller holds view_finance at that brand.
  select rl.restaurant_id,
         rl.tier,
         rl.orders_rolling_90d,
         case when public.merchant_can(r.id, 'view_finance') then r.commission_pct end,
         coalesce(r.featured, false)
    from public.restaurant_loyalty rl
    join public.restaurants r     on r.id = rl.restaurant_id
    join public.merchant_staff ms on ms.restaurant_id = r.id
    join public.users u           on u.id = ms.profile_id
   where ms.profile_id = auth.uid()
     and coalesce(u.is_blocked, false) = false
     and (public.merchant_role_has(ms.staff_role, 'view_analytics')
          or public.merchant_role_has(ms.staff_role, 'view_finance'))
   order by rl.restaurant_id;
$$;

comment on function public.my_restaurant_tiers() is
  'One row per brand where the caller''s role holds view_analytics or view_finance (and the brand has a restaurant_loyalty row): tier, orders_rolling_90d, featured, and commission_pct only with view_finance (else NULL). Kitchen (staff) and blocked users get no rows.';

-- ---------------------------------------------------------------------------
-- 5. Grants (house rule 3). REVOKE first: granting authenticated does not
--    remove the default PUBLIC/anon EXECUTE.
--    merchant_capability_keys / merchant_role_has are pure static data with no
--    table access (the same map my_merchant_capabilities() exposes), so they
--    are granted to authenticated as design STEP 1 specifies; never to anon.
-- ---------------------------------------------------------------------------

revoke all on function public.merchant_capability_keys() from public, anon;
grant execute on function public.merchant_capability_keys() to authenticated;

revoke all on function public.merchant_role_has(text, text) from public, anon;
grant execute on function public.merchant_role_has(text, text) to authenticated;

revoke all on function public.merchant_can(uuid, text) from public, anon;
grant execute on function public.merchant_can(uuid, text) to authenticated;

revoke all on function private.merchant_staff_with(uuid, text) from public, anon, authenticated;

revoke all on function public.my_merchant_capabilities() from public, anon;
grant execute on function public.my_merchant_capabilities() to authenticated;

revoke all on function public.my_restaurant_tiers() from public, anon;
grant execute on function public.my_restaurant_tiers() to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Audit tables (created now, written by later steps only).
--    Every FK is ON DELETE SET NULL with a plain uuid *_snapshot copy, so
--    deleting a user or a restaurant never fails and never erases history.
--    The *_snapshot_chk constraints keep FK and copy consistent while the FK
--    is still set. They use IS NOT DISTINCT FROM so a set FK with a NULL copy
--    is rejected: with plain "=", "false OR NULL" is NULL and a CHECK passes
--    on NULL (house rule 4 pattern). No append-only trigger on purpose: SET NULL is an UPDATE,
--    and a blanket no-mutate trigger would break account deletion.
--    No client grants of any kind (house rule 5b), RLS on with no policies.
-- ---------------------------------------------------------------------------

create table private.merchant_staff_events (
  id                     uuid        primary key default gen_random_uuid(),
  restaurant_id          uuid,
  restaurant_id_snapshot uuid        not null,
  profile_id             uuid,
  profile_id_snapshot    uuid        not null,
  action                 text        not null,
  old_role               text,
  new_role               text,
  actor_id               uuid,
  actor_id_snapshot      uuid,
  reason                 text,
  created_at             timestamptz not null default now(),
  constraint merchant_staff_events_restaurant_fk
    foreign key (restaurant_id) references public.restaurants(id) on delete set null,
  constraint merchant_staff_events_profile_fk
    foreign key (profile_id) references public.users(id) on delete set null,
  constraint merchant_staff_events_actor_fk
    foreign key (actor_id) references public.users(id) on delete set null,
  constraint merchant_staff_events_action_chk
    check (length(btrim(action)) > 0),
  constraint merchant_staff_events_restaurant_snapshot_chk
    check (restaurant_id is null or restaurant_id is not distinct from restaurant_id_snapshot),
  constraint merchant_staff_events_profile_snapshot_chk
    check (profile_id is null or profile_id is not distinct from profile_id_snapshot),
  constraint merchant_staff_events_actor_snapshot_chk
    check (actor_id is null or actor_id is not distinct from actor_id_snapshot)
);

revoke all on table private.merchant_staff_events from public, anon, authenticated;
alter table private.merchant_staff_events enable row level security;

create index merchant_staff_events_restaurant_time_idx
  on private.merchant_staff_events (restaurant_id_snapshot, created_at desc);
create index merchant_staff_events_restaurant_fk_idx
  on private.merchant_staff_events (restaurant_id);
create index merchant_staff_events_profile_fk_idx
  on private.merchant_staff_events (profile_id);
create index merchant_staff_events_actor_fk_idx
  on private.merchant_staff_events (actor_id);

comment on table private.merchant_staff_events is
  'Audit of merchant_staff membership/role changes (restaurant team management). Written only by later SECURITY DEFINER triggers/RPCs with a pinned search_path. A writer that fires during a cascaded user/restaurant delete must store NULL in the FK column for a row that no longer exists and rely on the *_snapshot copy.';

create table private.merchant_payout_change_events (
  id                     uuid        primary key default gen_random_uuid(),
  restaurant_id          uuid,
  restaurant_id_snapshot uuid        not null,
  actor_id               uuid,
  actor_id_snapshot      uuid,
  changed_columns        text[]      not null,
  created_at             timestamptz not null default now(),
  constraint merchant_payout_change_events_restaurant_fk
    foreign key (restaurant_id) references public.restaurants(id) on delete set null,
  constraint merchant_payout_change_events_actor_fk
    foreign key (actor_id) references public.users(id) on delete set null,
  -- Column NAMES only, never values: the array may hold nothing but payout_*
  -- column names (mig 218 keeps payout values unreadable).
  constraint merchant_payout_change_events_columns_chk
    check (
      cardinality(changed_columns) > 0
      and changed_columns <@ array[
        'payout_method', 'payout_bank_name', 'payout_iban', 'payout_wallet', 'payout_holder'
      ]::text[]
    ),
  constraint merchant_payout_change_events_restaurant_snapshot_chk
    check (restaurant_id is null or restaurant_id is not distinct from restaurant_id_snapshot),
  constraint merchant_payout_change_events_actor_snapshot_chk
    check (actor_id is null or actor_id is not distinct from actor_id_snapshot)
);

revoke all on table private.merchant_payout_change_events from public, anon, authenticated;
alter table private.merchant_payout_change_events enable row level security;

create index merchant_payout_change_events_restaurant_time_idx
  on private.merchant_payout_change_events (restaurant_id_snapshot, created_at desc);
create index merchant_payout_change_events_restaurant_fk_idx
  on private.merchant_payout_change_events (restaurant_id);
create index merchant_payout_change_events_actor_fk_idx
  on private.merchant_payout_change_events (actor_id);

comment on table private.merchant_payout_change_events is
  'Audit of restaurant payout_* changes: which column names changed, by whom, when. Never stores values. Written only by a later SECURITY DEFINER AFTER UPDATE trigger on restaurants. merchant_payout_change_events_columns_chk lists the 5 payout_* columns of restaurants as of 2026-11-29; a migration that adds a payout_* column must widen that CHECK in the same migration, or the audit trigger will reject the owner''s restaurants UPDATE.';
