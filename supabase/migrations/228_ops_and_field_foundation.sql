-- C2_ops_and_field_foundation.sql   (draft; name it NNN_ at apply time)
--
-- Ops + field half of plan step 3 "role_capability_foundation".
-- REQUIRES migration B (B_capability_vocabulary_add) to be applied first; the
-- guard in section 1 aborts this file otherwise.
--
-- STRICTLY ADDITIVE: this file only CREATEs new objects. It does not alter,
-- replace or re-grant any existing function, policy, trigger, table or
-- constraint. Nothing existing calls the new objects yet, so no shipped client
-- (admin-web, driver, customer, restaurant, merchant-web) changes behaviour.
--
-- New objects
--   private.ops_grantable_capabilities()       IMMUTABLE  the 8 grantable ops keys (single source)
--   private.ops_capability_keys()              IMMUTABLE  8 grantable + manage_operations + 2 owner-only keys
--   private.ops_capability_tier(p_capability)         IMMUTABLE  'grantable' | 'admin' | 'owner' | NULL
--   private.ops_role_presets                   table, seeded: dispatcher, support, finance, onboarding
--   private.ops_mfa_satisfied(p_uid)           STABLE, SECURITY DEFINER, never NULL
--   public.ops_can(p_capability)                      STABLE, SECURITY DEFINER, never NULL   -> authenticated
--   private.require_ops_capability(p_capability)      VOLATILE, SECURITY DEFINER, raises     -> nobody (definer callers only)
--   public.my_ops_access()                     STABLE, SECURITY DEFINER, jsonb        -> authenticated
--   private.driver_can_work(p_uid)             STABLE, SECURITY DEFINER  (p_uid = users.id, NOT drivers.id)
--   private.driver_has_live_job(p_driver_id)   STABLE, SECURITY DEFINER  (p_driver_id = drivers.id;
--                                              POSITIVE list of live order statuses, fails closed
--                                              on any order_status_type label added later)
--   public.my_driver_state()                   STABLE, SECURITY DEFINER, table(state, has_live_job) -> authenticated
--   private.ops_member_events                  audit table (nothing writes it yet)
--   private.platform_setting_events            audit table (nothing writes it yet)
--   private.account_state_events               audit table (nothing writes it yet)
--
-- ops_can semantics (design-platform.json "CENTRAL HELPERS", task adjustments):
--   false for: no auth.uid(), unknown key (incl. the 10 legacy keys such as
--   delivery_* / expansion_launch_manager), missing users row, blocked user,
--   a caller who is neither admin, dispatcher nor platform owner, and any
--   caller without ops_mfa_satisfied (verified factor AND aal2).
--   platform owner -> true for every ops key.
--   role admin     -> true for grantable keys and manage_operations; false for the
--                     owner-only keys manage_team, manage_money_settings.
--   role dispatcher-> grantable keys only, via has_platform_capability().
--
-- Presets (approved decision 7: the four only):
--   dispatcher : view_orders, dispatch_orders
--   support    : view_orders, handle_support, issue_credits
--   finance    : view_orders, manage_finance, issue_credits, view_analytics
--   onboarding : review_onboarding, manage_catalog
--
-- Driver state (final plan: "pending, verified or suspended"; canonical
-- driver predicate users.role='driver' AND drivers.profile_id = uid):
--   not_a_driver : no users row, role <> 'driver', or no drivers row
--   suspended    : drivers row inactive, or users.is_blocked
--   pending      : active, not verified
--   verified     : active, verified, not blocked  (== driver_can_work(uid))
--
-- Plain CREATE (no OR REPLACE / IF NOT EXISTS) on purpose: if any name already
-- exists the migration fails loudly instead of replacing another object.
-- No BEGIN/COMMIT: apply_migration wraps the file in a transaction.

-- The FKs to public.users / public.drivers take SHARE ROW EXCLUSIVE on those
-- tables until commit. Fail fast rather than queue behind a long transaction.
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Ops capability vocabulary (pure constants; the ONLY copy in this file),
--    then the dependency guard on migration B.
-- ---------------------------------------------------------------------------
create function private.ops_grantable_capabilities()
returns text[]
language sql
immutable
parallel safe
set search_path = ''
as $$
  select array[
    'view_orders', 'dispatch_orders', 'handle_support', 'issue_credits',
    'review_onboarding', 'manage_catalog', 'manage_finance', 'view_analytics'
  ]::text[];
$$;

create function private.ops_capability_keys()
returns text[]
language sql
immutable
parallel safe
set search_path = ''
as $$
  -- Stable order: grantable keys, then the admin-implied key, then owner-only.
  -- manage_operations / manage_team / manage_money_settings are virtual: they are
  -- never stored in private.platform_operator_capabilities.
  select private.ops_grantable_capabilities()
         || array['manage_operations', 'manage_team', 'manage_money_settings']::text[];
$$;

create function private.ops_capability_tier(p_capability text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when p_capability is null then null
    when p_capability = any (private.ops_grantable_capabilities()) then 'grantable'
    when p_capability = 'manage_operations' then 'admin'
    when p_capability in ('manage_team', 'manage_money_settings') then 'owner'
    else null
  end;
$$;

-- Guard: every grantable key must already be accepted by the platform
-- capability CHECK, i.e. migration B is applied. Otherwise abort.
-- Exact substring match on the quoted literal (strpos, not LIKE: '_' is a LIKE
-- wildcard). The rehearsal additionally inserts a row for every key.
do $guard$
declare
  v_missing text[];
begin
  select array_agg(k order by k) into v_missing
    from unnest(private.ops_grantable_capabilities()) as k
   where not exists (
     select 1
       from pg_constraint c
      where c.conrelid = 'private.platform_operator_capabilities'::regclass
        and c.contype  = 'c'
        and strpos(pg_get_constraintdef(c.oid), quote_literal(k)) > 0
   );
  if v_missing is not null then
    raise exception 'PRECONDITION_FAILED: apply migration B first; private.platform_operator_capabilities does not accept %', v_missing;
  end if;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 2. Ops role presets. Data only: nothing reads it yet. A preset may hold only
--    grantable ops keys (a subset of migration B's vocabulary); legacy keys
--    (delivery_*, expansion_launch_manager, ...) and unknown keys are rejected.
-- ---------------------------------------------------------------------------
create table private.ops_role_presets (
  preset       text        primary key,
  label        text        not null,
  capabilities text[]      not null,
  created_at   timestamptz not null default now(),
  constraint ops_role_presets_preset_chk
    check (preset ~ '^[a-z][a-z0-9_]{1,39}$'),
  constraint ops_role_presets_label_chk
    check (length(btrim(label)) between 1 and 80),
  constraint ops_role_presets_capabilities_chk
    check (
      cardinality(capabilities) between 1 and 16
      and capabilities <@ private.ops_grantable_capabilities()
    )
);

revoke all on table private.ops_role_presets from public, anon, authenticated;
alter table private.ops_role_presets enable row level security;

insert into private.ops_role_presets (preset, label, capabilities) values
  ('dispatcher', 'Dispatcher',
     array['view_orders', 'dispatch_orders']),
  ('support',    'Support agent',
     array['view_orders', 'handle_support', 'issue_credits']),
  ('finance',    'Finance',
     array['view_orders', 'manage_finance', 'issue_credits', 'view_analytics']),
  ('onboarding', 'Onboarding & KYC reviewer',
     array['review_onboarding', 'manage_catalog']);

comment on table private.ops_role_presets is
  'Ops staff role cards (approved decision 7). A member''s grantable ops capability rows are meant to equal the union of their presets. Admin is implied by users.role=''admin'' and has no preset. No client access; read through future SECURITY DEFINER RPCs only.';

comment on constraint ops_role_presets_capabilities_chk on private.ops_role_presets is
  'Calls private.ops_grantable_capabilities(). Postgres never re-validates existing rows when that function is redefined: a migration that NARROWS the list must first UPDATE/DELETE every preset row holding a removed key, in the same migration, or the table will hold rows that violate this CHECK (and a dump/restore of it fails).';

comment on function private.ops_grantable_capabilities() is
  'The 8 grantable ops capability keys (single source for ops_can, the preset CHECK and my_ops_access). Narrowing it: see the comment on ops_role_presets_capabilities_chk.';

-- ---------------------------------------------------------------------------
-- 3. MFA predicate. True only for the CURRENT caller, with a verified factor,
--    in an aal2 session. Never NULL, never raises.
--    CASE (not an AND chain) fixes the evaluation order: AND only stops early
--    on FALSE, so with p_uid set and auth.uid() NULL a plain chain would still
--    evaluate auth_aal(), whose live body casts the claims GUC to jsonb and
--    raises 22P02 when a pooled session holds '' in request.jwt.claims.
-- ---------------------------------------------------------------------------
create function private.ops_mfa_satisfied(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_uid is null or p_uid is distinct from auth.uid() then false
    else coalesce(public.auth_aal(), '') = 'aal2'
         and coalesce(public.has_verified_mfa_factor(p_uid), false)
  end;
$$;

comment on function private.ops_mfa_satisfied(uuid) is
  'True only when p_uid is auth.uid(), the session is aal2 and the account has a verified MFA factor. Never NULL; returns false (does not raise) without a JWT. Generalises admin_mfa_satisfied from the unapplied 20260815044226 file.';

-- ---------------------------------------------------------------------------
-- 4. ops_can(cap): the read-side ops gate for RLS (wrap as
--    (select public.ops_can('cap'))) and STABLE read RPCs. Never NULL.
-- ---------------------------------------------------------------------------
create function public.ops_can(p_capability text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_tier    text := private.ops_capability_tier(p_capability);
  v_role    text;
  v_blocked boolean;
  v_owner   boolean;
begin
  -- No identity, or a key outside the ops vocabulary (this includes the 10
  -- legacy platform keys): never an ops capability.
  if v_uid is null or v_tier is null then
    return false;
  end if;

  select u.role::text, u.is_blocked
    into v_role, v_blocked
    from public.users u
   where u.id = v_uid;
  if not found or coalesce(v_blocked, true) then
    return false;
  end if;

  -- Cheap short-circuit for customers, drivers and merchant staff: they are
  -- never ops, and the MFA lookup below is skipped for them.
  v_owner := coalesce(public.is_platform_owner(v_uid), false);
  if not v_owner and coalesce(v_role, '') not in ('admin', 'dispatcher') then
    return false;
  end if;

  -- MFA is mandatory for ALL ops authority: owner, admin and staff.
  if not coalesce(private.ops_mfa_satisfied(v_uid), false) then
    return false;
  end if;

  if v_owner then
    return true;
  end if;

  if v_tier = 'owner' then
    return false;
  end if;

  if v_role = 'admin' then
    return true;                                  -- grantable keys and manage_operations
  end if;

  if v_role = 'dispatcher' and v_tier = 'grantable' then
    return coalesce(public.has_platform_capability(v_uid, p_capability), false);
  end if;

  return false;
end;
$$;

comment on function public.ops_can(text) is
  'Ops capability check for auth.uid(). Keys: the 8 grantable ops keys, manage_operations (admin-implied), manage_team and manage_money_settings (owner-only). Unknown or legacy keys, blocked users and sessions without verified-factor aal2 get false. Never NULL. Not for anon-readable policies (not granted to anon).';

-- ---------------------------------------------------------------------------
-- 5. require_ops_capability(cap): for FUTURE SECURITY DEFINER mutators only.
--    Kept in private and granted to nobody: it takes row locks and raises, so a
--    client endpoint would add a lock-taking surface with no read value
--    (clients use ops_can / my_ops_access). Definer callers run as the owner.
--    It checks MFA itself and does NOT delegate admins to require_admin(),
--    whose live body only demands aal2 when a factor is enrolled.
-- ---------------------------------------------------------------------------
create function private.require_ops_capability(p_capability text)
returns void
language plpgsql
volatile
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_tier    text := private.ops_capability_tier(p_capability);
  v_role    text;
  v_blocked boolean;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;
  if v_tier is null then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;

  -- Canonical lock order (mig 162 / 166): cap advisory, then the ownership
  -- row, then the caller's users row. The advisory key matches
  -- assert_platform_capability(), so a concurrent revoke serialises.
  if v_tier = 'grantable' then
    perform pg_advisory_xact_lock(
      hashtextextended('cap:' || v_uid::text || ':' || p_capability, 0));
  end if;
  perform 1 from private.platform_owners o where o.user_id = v_uid for update;
  select u.role::text, u.is_blocked
    into v_role, v_blocked
    from public.users u
   where u.id = v_uid
     for update;
  if not found or coalesce(v_blocked, true) then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;

  -- Re-check under the locks.
  if coalesce(v_role, '') not in ('admin', 'dispatcher')
     and not coalesce(public.is_platform_owner(v_uid), false) then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  if not coalesce(private.ops_mfa_satisfied(v_uid), false) then
    raise exception 'MFA_REQUIRED: this action needs a second factor; sign in again and enter your authenticator code'
      using errcode = 'check_violation';
  end if;
  if not public.ops_can(p_capability) then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
end;
$$;

comment on function private.require_ops_capability(text) is
  'Raises AUTH_REQUIRED / NOT_AUTHORIZED / MFA_REQUIRED (check_violation) unless ops_can(p_capability) holds under row locks. For SECURITY DEFINER mutators only; granted to no client role. Callers MUST schema-qualify it as private.require_ops_capability(...): most RPCs pin search_path to public, pg_temp and plpgsql resolves names at first call, so an unqualified call applies cleanly and then fails at runtime.';

-- ---------------------------------------------------------------------------
-- 6. my_ops_access(): the admin-web nav/session descriptor. capabilities is
--    derived by filtering the vocabulary through ops_can, so the two cannot
--    drift. Empty array for everyone who is not ops (or not MFA-satisfied).
-- ---------------------------------------------------------------------------
create function public.my_ops_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_role  text;
  v_owner boolean := false;
  v_mfa   boolean := false;
  v_caps  text[]  := '{}'::text[];
begin
  if v_uid is not null then
    select u.role::text into v_role from public.users u where u.id = v_uid;
    v_owner := coalesce(public.is_platform_owner(v_uid), false);
    v_mfa   := coalesce(private.ops_mfa_satisfied(v_uid), false);
    select coalesce(array_agg(k.cap order by k.ord), '{}'::text[])
      into v_caps
      from unnest(private.ops_capability_keys()) with ordinality as k(cap, ord)
     where public.ops_can(k.cap);
  end if;

  return jsonb_build_object(
    'role',          v_role,
    'is_owner',      v_owner,
    'mfa_satisfied', v_mfa,
    'capabilities',  to_jsonb(v_caps)
  );
end;
$$;

comment on function public.my_ops_access() is
  'Caller''s ops access: {role, is_owner, mfa_satisfied, capabilities[]}. capabilities = every ops key for which ops_can() is true (empty for non-ops). Clients must fail closed on unknown keys.';

-- ---------------------------------------------------------------------------
-- 7. Field helpers.
-- ---------------------------------------------------------------------------
create function private.driver_can_work(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select u.role = 'driver'
           and not u.is_blocked
           and d.is_verified
           and d.is_active
      from public.users u
      join public.drivers d on d.profile_id = u.id
     where u.id = p_uid
  ), false);
$$;

comment on function private.driver_can_work(uuid) is
  'p_uid is a USER id (users.id = drivers.profile_id), NOT drivers.id; passing a drivers.id returns false. True when the user has role driver, is not blocked, and owns a drivers row that is verified and active. Never NULL. The gate for taking on NEW work.';

create function private.driver_has_live_job(p_driver_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.order_assignments oa
      join public.orders o on o.id = oa.order_id
     where oa.driver_id = p_driver_id
       and oa.status = 'accepted'
       -- POSITIVE list (design-field step 1(3)). A live job extends a driver's
       -- authority (keep on_job, finish, chat, collect cash), so any
       -- order_status_type label added later must NOT count until this list
       -- is revisited on purpose.
       and o.status in ('placed', 'accepted', 'preparing', 'ready',
                        'picked_up', 'out_for_delivery')
  );
$$;

comment on function private.driver_has_live_job(uuid) is
  'p_driver_id is a drivers.id. True when that driver holds an accepted order_assignments row on an order whose status is in the positive live list (placed, accepted, preparing, ready, picked_up, out_for_delivery). A status added to order_status_type later is NOT live until this list is changed. Never NULL.';

create function public.my_driver_state()
returns table (state text, has_live_job boolean)
language plpgsql
stable
security definer
set search_path = public, private, pg_temp
as $$
declare
  v_uid       uuid := auth.uid();
  v_role      text;
  v_blocked   boolean;
  v_driver_id uuid;
  v_active    boolean;
  v_verified  boolean;
begin
  if v_uid is null then
    return query select 'not_a_driver'::text, false;
    return;
  end if;

  select u.role::text, u.is_blocked, d.id, d.is_active, d.is_verified
    into v_role, v_blocked, v_driver_id, v_active, v_verified
    from public.users u
    left join public.drivers d on d.profile_id = u.id
   where u.id = v_uid;

  if not found or v_role is distinct from 'driver' or v_driver_id is null then
    return query select 'not_a_driver'::text, false;
    return;
  end if;

  return query
    select case
             when coalesce(v_blocked, true) or not coalesce(v_active, false) then 'suspended'
             when not coalesce(v_verified, false) then 'pending'
             else 'verified'
           end::text,
           coalesce(private.driver_has_live_job(v_driver_id), false);
end;
$$;

comment on function public.my_driver_state() is
  'Caller''s driver account state: not_a_driver | pending | verified | suspended, plus has_live_job. A drivers row owned by a non-driver-role user reads as not_a_driver. verified is equivalent to private.driver_can_work(auth.uid()).';

-- ---------------------------------------------------------------------------
-- 8. Audit tables (created now, written by later steps only).
--    Every user/driver FK is ON DELETE SET NULL with a plain uuid *_snapshot
--    copy, so deleting an account or a drivers row never fails and never
--    erases history (verify-stage finding). The *_snapshot_chk constraints
--    keep FK and copy consistent while the FK is set. No append-only trigger
--    yet, on purpose: SET NULL is an UPDATE and a blanket no-mutate trigger
--    would block account deletion. A SELECTIVE guard (reject every UPDATE
--    except FK columns going to NULL; reject DELETE/TRUNCATE) is deferred to
--    the first migration that writes these tables, shared with C1's tables.
--    No client grants of any kind (house rule 5b); RLS on with no policies.
--    Effect on existing objects: the 6 FKs add internal RI action triggers on
--    public.users (5) and public.drivers (1), and take SHARE ROW EXCLUSIVE on
--    both tables until commit (hence lock_timeout above).
-- ---------------------------------------------------------------------------
create table private.ops_member_events (
  id               uuid        primary key default gen_random_uuid(),
  user_id          uuid,
  user_id_snapshot uuid        not null,
  action           text        not null,
  from_role        public.app_role,
  to_role          public.app_role,
  roles            text[]      not null default '{}'::text[],
  actor_id         uuid,
  actor_id_snapshot uuid,
  reason           text        not null,
  created_at       timestamptz not null default now(),
  constraint ops_member_events_user_fk
    foreign key (user_id) references public.users(id) on delete set null,
  constraint ops_member_events_actor_fk
    foreign key (actor_id) references public.users(id) on delete set null,
  constraint ops_member_events_action_chk
    check (action in ('member_added', 'roles_changed', 'member_removed')),
  constraint ops_member_events_reason_chk
    check (length(btrim(reason)) between 3 and 1000),
  constraint ops_member_events_user_snapshot_chk
    check (user_id is null or user_id is not distinct from user_id_snapshot),
  constraint ops_member_events_actor_snapshot_chk
    check (actor_id is null or actor_id is not distinct from actor_id_snapshot)
);

revoke all on table private.ops_member_events from public, anon, authenticated;
alter table private.ops_member_events enable row level security;

create index ops_member_events_user_time_idx
  on private.ops_member_events (user_id_snapshot, created_at desc);
create index ops_member_events_user_fk_idx
  on private.ops_member_events (user_id);
create index ops_member_events_actor_fk_idx
  on private.ops_member_events (actor_id);

comment on table private.ops_member_events is
  'Audit of ops team membership/role changes (owner-only ops_assign_role / ops_remove_member, later step). roles = preset keys after the change. Capability row changes keep going to private.platform_operator_capability_events.';

create table private.platform_setting_events (
  id                uuid        primary key default gen_random_uuid(),
  setting_key       text        not null,
  tier              text        not null,
  old_value         jsonb,
  new_value         jsonb,
  actor_id          uuid,
  actor_id_snapshot uuid,
  reason            text        not null,
  created_at        timestamptz not null default now(),
  constraint platform_setting_events_actor_fk
    foreign key (actor_id) references public.users(id) on delete set null,
  constraint platform_setting_events_key_chk
    check (length(btrim(setting_key)) between 1 and 120),
  constraint platform_setting_events_tier_chk
    check (tier in ('ops', 'money')),
  constraint platform_setting_events_reason_chk
    check (length(btrim(reason)) between 3 and 1000),
  constraint platform_setting_events_actor_snapshot_chk
    check (actor_id is null or actor_id is not distinct from actor_id_snapshot)
);

revoke all on table private.platform_setting_events from public, anon, authenticated;
alter table private.platform_setting_events enable row level security;

create index platform_setting_events_key_time_idx
  on private.platform_setting_events (setting_key, created_at desc);
create index platform_setting_events_actor_fk_idx
  on private.platform_setting_events (actor_id);

comment on table private.platform_setting_events is
  'Audit of platform_settings changes (ops_set_platform_setting, later step). The writer must NOT store values of secret keys in old_value/new_value (store NULL or a marker).';

create table private.account_state_events (
  id                       uuid        primary key default gen_random_uuid(),
  subject_user_id          uuid,
  subject_user_id_snapshot uuid        not null,
  driver_id                uuid,
  driver_id_snapshot       uuid,
  action                   text        not null,
  reason                   text        not null,
  actor_id                 uuid,
  actor_id_snapshot        uuid,
  created_at               timestamptz not null default now(),
  constraint account_state_events_subject_fk
    foreign key (subject_user_id) references public.users(id) on delete set null,
  constraint account_state_events_driver_fk
    foreign key (driver_id) references public.drivers(id) on delete set null,
  constraint account_state_events_actor_fk
    foreign key (actor_id) references public.users(id) on delete set null,
  constraint account_state_events_action_chk
    check (action in ('driver_verified', 'driver_unverified', 'driver_suspended',
                      'driver_reinstated', 'user_blocked', 'user_unblocked')),
  constraint account_state_events_driver_action_chk
    check (action not like 'driver\_%' or driver_id_snapshot is not null),
  constraint account_state_events_reason_chk
    check (length(btrim(reason)) between 3 and 1000),
  constraint account_state_events_subject_snapshot_chk
    check (subject_user_id is null or subject_user_id is not distinct from subject_user_id_snapshot),
  constraint account_state_events_driver_snapshot_chk
    check (driver_id is null or driver_id is not distinct from driver_id_snapshot),
  constraint account_state_events_actor_snapshot_chk
    check (actor_id is null or actor_id is not distinct from actor_id_snapshot)
);

revoke all on table private.account_state_events from public, anon, authenticated;
alter table private.account_state_events enable row level security;

create index account_state_events_subject_time_idx
  on private.account_state_events (subject_user_id_snapshot, created_at desc);
create index account_state_events_subject_fk_idx
  on private.account_state_events (subject_user_id);
create index account_state_events_driver_fk_idx
  on private.account_state_events (driver_id);
create index account_state_events_actor_fk_idx
  on private.account_state_events (actor_id);

comment on table private.account_state_events is
  'Audit of driver verify/suspend and user block/unblock (later admin RPCs). driver_* actions must carry driver_id_snapshot.';

-- ---------------------------------------------------------------------------
-- 9. Function privileges (house rule 3). Private helpers: no client role at
--    all (authenticated also lacks USAGE on schema private). Client RPCs:
--    authenticated only.
-- ---------------------------------------------------------------------------
revoke all on function private.ops_grantable_capabilities()     from public, anon, authenticated;
revoke all on function private.ops_capability_keys()            from public, anon, authenticated;
revoke all on function private.ops_capability_tier(text)        from public, anon, authenticated;
revoke all on function private.ops_mfa_satisfied(uuid)          from public, anon, authenticated;
revoke all on function private.require_ops_capability(text)     from public, anon, authenticated;
revoke all on function private.driver_can_work(uuid)            from public, anon, authenticated;
revoke all on function private.driver_has_live_job(uuid)        from public, anon, authenticated;

revoke all on function public.ops_can(text)        from public, anon;
grant execute on function public.ops_can(text)        to authenticated;

revoke all on function public.my_ops_access()      from public, anon;
grant execute on function public.my_ops_access()      to authenticated;

revoke all on function public.my_driver_state()    from public, anon;
grant execute on function public.my_driver_state()    to authenticated;
