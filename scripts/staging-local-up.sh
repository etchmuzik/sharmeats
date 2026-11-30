#!/usr/bin/env bash
# staging-local-up.sh — bring up the LOCAL Supabase staging stack and prepare
# it for the Maestro customer cash-on-delivery E2E flow
# (.maestro/customer-order-cod.yaml; fixture contract in .maestro/README.md).
#
# What it does, in order:
#   1. checks docker + supabase CLI + psql are available
#   2. `supabase start` if the stack is not already running
#   3. applies supabase/migrations in PROD-LEDGER order (see below — this is
#      NOT plain filename order), stopping on the first error
#   4. applies supabase/seed.sql, then supabase/seed_menus_3restaurants.sql,
#      then supabase/staging-fixtures.sql (staging-only fixtures + hygiene)
#   5. prints the Maestro env-var exports and run command
#
# Re-runnable: completed migrations are skipped and new migrations applied
# before seeds and fixtures are re-applied. This is
# also the per-run hygiene pass (cancels the fixture user's open
# orders, empties the server cart). To rebuild from scratch:
#   supabase stop --no-backup && ./scripts/staging-local-up.sh

set -euo pipefail
LC_ALL=C
export LC_ALL

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG_DIR="$REPO_ROOT/supabase/migrations"
DB_HOST=127.0.0.1
DB_PORT=54322
DB_USER=postgres
DB_NAME=postgres
export PGPASSWORD=postgres

psql_stream() {
  psql -X -1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q
}
psql_file() {
  local file="$1"
  case "${file##*/}" in
    018_push_fanout.sql)
      # This historical migration seeded the hosted Functions URL. A disposable
      # database has no delivery provider. Its local outbox still runs, while
      # direct notification callers see that no transport is configured.
      { echo "insert into public.platform_settings(key,value) values ('functions_base_url',to_jsonb(''::text)) on conflict (key) do nothing;"
        cat "$file"; } | psql_stream
      return ;;
    187_e0_governance_repair.sql)
      # Use a credentialless fixture subject for the historical owner grant
      # and its audit records. A fresh staging database has no production users.
      local owner_id='e2e00000-0000-4000-8000-000000000187' release_id
      release_id=$(sed -nE "s/^values \\('([0-9a-f-]{36})', 'active', true,.*/\\1/p" "$file")
      [[ "$release_id" =~ ^[0-9a-f-]{36}$ ]] || die 'Unknown migration 187 bootstrap subject'
      { echo "insert into auth.users(id) values ('$owner_id') on conflict do nothing;"
        sed "s/$release_id/$owner_id/g" "$file"; } | psql_stream
      return ;;
    204_backfill_app_review_demo_financials.sql)
      # This repair targets three historical orders. Preserve its exact-set
      # assertions if this database actually has deliveries missing financials.
      if [ "$(psql_scalar "select exists(select from public.orders o where o.status='delivered' and not exists(select from public.order_financials f where f.order_id=o.id))")" = 'f' ]; then return; fi ;;
    206_dispatch_tuning.sql)
      # The stored 200 function's two comment lines differed from the production
      # definition that 206 matched. Adapt only those comments in the matcher.
      sed -e 's/ONCE PER ORDER. Assignment recycles on offer expiry, so the transition/ONCE PER ORDER. See the header: assignment recycles on offer expiry, so/' \
          -e 's/--    itself is not a reliable/--    the transition itself is not a reliable/' "$file" | psql_stream
      return ;;
    213_reconciliation_test_order_exclusions.sql)
      # The eleven historical order codes cannot be present before staging
      # seeds. Still execute the filter and both of its structural assertions.
      if [ "$(psql_scalar "select not exists(select from public.orders)")" = t ]; then
        sed 's/if v_seeded <> 11 then/if v_seeded <> 0 then/' "$file" | psql_stream
        return
      fi ;;
  esac
  psql -X -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q -f "$file"
}
psql_scalar() { # $1 = SQL returning a single value
  psql -X -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
       -v ON_ERROR_STOP=1 -qtA -c "$1"
}
die() { echo "ERROR: $*" >&2; exit 1; }

# --plan-only prints the migration plan and exits, without needing Docker, the
# Supabase CLI or a database. The plan is the part that silently rots — the
# interleave map encodes the PRODUCTION ledger order, which is not filename
# order — so it must be checkable on any machine, and in CI.
PLAN_ONLY=0
[ "${1:-}" = "--plan-only" ] && PLAN_ONLY=1

# ----------------------------------------------------------------------------
# 1) Tooling checks
# ----------------------------------------------------------------------------
if [ "$PLAN_ONLY" -eq 0 ]; then
  command -v docker >/dev/null 2>&1 \
    || die "docker not found. Install Docker Desktop and start it — the local Supabase stack runs in containers."
  docker info >/dev/null 2>&1 \
    || die "docker is installed but the daemon is not running. Start Docker Desktop and retry."
  command -v supabase >/dev/null 2>&1 \
    || die "supabase CLI not found. Install it (brew install supabase/tap/supabase) and retry."
  command -v psql >/dev/null 2>&1 \
    || die "psql not found. Install it (brew install libpq && brew link --force libpq) and retry."

  # The whole point of this environment: the fixed test OTP must be configured.
  grep -q '^201000000000 = "000000"' "$REPO_ROOT/supabase/config.toml" \
    || die "supabase/config.toml is missing the [auth.sms.test_otp] pair 201000000000 = \"000000\" — the Maestro sign-in cannot work without it."
fi

# ----------------------------------------------------------------------------
# 2) Start the stack without automatically replaying the CLI migration directory
# ----------------------------------------------------------------------------
cd "$REPO_ROOT"
if [ "$PLAN_ONLY" -eq 1 ]; then
  :
elif supabase status >/dev/null 2>&1; then
  echo "==> Local Supabase stack already running."
else
  echo "==> Starting local Supabase stack (supabase start)..."
  # The project has an ordered migration replay, including historical files
  # with the same numeric prefix. Start the same project ID from its config
  # alone so the CLI cannot run those files out of order during first boot.
  stack_dir=$(mktemp -d)
  trap 'rm -rf -- "$stack_dir"' EXIT
  mkdir -p "$stack_dir/supabase"
  cp "$REPO_ROOT/supabase/config.toml" "$stack_dir/supabase/"
  supabase start --workdir "$stack_dir"
fi

# ----------------------------------------------------------------------------
# 3) Build the migration list in PROD-LEDGER order (source: prod ledger,
#    verified 2026-08-07). Plain filename order is WRONG for this repo:
#      * lexicographic sort would put all five timestamped files between
#        201_* and 202_* — prod applied them at four different points
#      * two numbered files were never applied to prod at all
#    Rules encoded here:
#      SKIP 121_payment_integrity.sql
#        — prod never ran it; superseded by 180_payment_integrity_reapply.sql
#      SKIP 209_platform_settings_secret_keys_lockdown.sql
#        — duplicate of 20260731213852_* which prod applied earlier (after 201)
#      INTERLEAVE (prod-ledger positions):
#        20260724120946_kyc_upload_hardening.sql            AFTER 124, BEFORE 125
#        20260730162500_atomic_merchant_menu_import.sql     AFTER 195 \
#        20260730162600_p07_governance_hardening.sql        then, BEFORE 196
#        20260730223634_gen_random_bytes_search_path_fix.sql AFTER 197, BEFORE 198
#        20260731213852_platform_settings_secret_keys_lockdown.sql AFTER 201, BEFORE 202
# ----------------------------------------------------------------------------
declare -a ORDERED=()
NUMBERED_COUNT=0
for f in "$MIG_DIR"/[0-9][0-9][0-9]_*.sql; do
  base="$(basename "$f")"
  NUMBERED_COUNT=$((NUMBERED_COUNT + 1))
  case "$base" in
    121_payment_integrity.sql) continue ;;                       # skip: superseded by 180 (prod ledger)
    209_platform_settings_secret_keys_lockdown.sql) continue ;;  # skip: dup of 20260731213852_* (prod ledger)
  esac
  ORDERED+=("$base")
  case "$base" in
    124_signup_role_hint_lockdown.sql)
      ORDERED+=("20260724120946_kyc_upload_hardening.sql") ;;
    195_order_share_links.sql)
      ORDERED+=("20260730162500_atomic_merchant_menu_import.sql"
                "20260730162600_p07_governance_hardening.sql") ;;
    197_dev_analysis_extensions.sql)
      ORDERED+=("20260730223634_gen_random_bytes_search_path_fix.sql") ;;
    201_dispatch_requires_fresh_ping.sql)
      ORDERED+=("20260731213852_platform_settings_secret_keys_lockdown.sql") ;;
    # The 2026-08-15 hardening tranche. Production applied these AFTER 215 and
    # in THIS order, which is NOT their filename order — grants must precede
    # the modifier wrapper and the deletion guard, because it is the migration
    # that closes the default-privilege holes those two then rely on. Verified
    # against supabase_migrations.schema_migrations (versions 20260815113318 ..
    # 20260815120607) rather than inferred from the file names.
    215_driver_ping_no_status_downgrade.sql)
      ORDERED+=("20260815044240_explicit_data_api_grants.sql"
                "20260815044234_enforce_order_modifier_invariants.sql"
                "20260815050843_restrict_customer_account_deletion.sql"
                "20260815044230_repair_push_retry_state_machine.sql") ;;
  esac
done

# Sanity: (numbered - 2 skips) + 9 placed timestamped files must equal the list
# length. There are 10 timestamped files on disk; 20260815044226 (admin MFA) is
# committed but NOT applied to production — it requires every admin to hold a
# verified TOTP factor first — so it is deliberately absent from the
# plan and excluded from this count rather than silently dropped.
TS_COUNT=$(find "$MIG_DIR" -maxdepth 1 -name '2026*_*.sql' | wc -l | tr -d ' ')
[ "$TS_COUNT" -eq 10 ] \
  || die "expected exactly 10 timestamped migrations, found $TS_COUNT — a new one landed; add its prod-ledger position to the interleave map above (or to the deliberate-skip list)."
[ -f "$MIG_DIR/20260815044226_enforce_admin_mfa_authority.sql" ] \
  || die "the admin-MFA migration is missing; it is excluded by name, so a rename would silently change the plan."
EXPECTED=$((NUMBERED_COUNT - 2 + 9))
[ "${#ORDERED[@]}" -eq "$EXPECTED" ] \
  || die "migration list length ${#ORDERED[@]} != expected $EXPECTED (numbered $NUMBERED_COUNT - 2 skips + 9 timestamped) — an interleave anchor file was probably renamed."
for m in "${ORDERED[@]}"; do
  [ -f "$MIG_DIR/$m" ] || die "migration listed but not on disk: $m"
done
echo "==> Migration plan: $EXPECTED files ($NUMBERED_COUNT numbered - 2 skipped + 9 timestamped, ledger order, including private driver location)."
if [ "$PLAN_ONLY" -eq 1 ]; then
  printf '%s\n' "${ORDERED[@]}"
  echo "==> --plan-only: plan validated, nothing applied."
  exit 0
fi

# ----------------------------------------------------------------------------
# 4) Apply migrations (skip if already fully migrated; refuse a half-migrated DB)
# ----------------------------------------------------------------------------
# Keyed to the LAST migration this script applies. `private.place_order` is the
# old hardening-tranche marker, but an existing local stack can have it while
# still missing 222. Seeds and staging fixtures now name featured_manual, so
# treating that old marker as complete makes the next replay fail before E2E.
#
# `orders_reject_non_cod_payment` is the immediately preceding ledger marker
# (221). That lets a normal 221-era local stack advance safely by applying only
# 222, while a genuinely half-migrated database still fails closed rather than
# replaying non-idempotent history.
HAS_221=$(psql_scalar "select exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'orders_reject_non_cod_payment')")
HAS_222_COLUMN=$(psql_scalar "select exists (
  select 1 from information_schema.columns
   where table_schema = 'public' and table_name = 'restaurants'
     and column_name = 'featured_manual')")
HAS_222_EDITOR_RPC=$(psql_scalar "select exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'admin_restaurant_editor_list'
     and p.pronargs = 0)")
HAS_OLD_MARKER=$(psql_scalar "select exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private' and p.proname = 'place_order')")
HAS_SCHEMA=$(psql_scalar "select exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'place_order')")

if [ "$HAS_222_COLUMN" = "t" ] && [ "$HAS_222_EDITOR_RPC" = "t" ]; then
  echo "==> Existing schema through migration 222."
elif [ "$HAS_221" = "t" ] && [ "$HAS_222_COLUMN" = "f" ] && [ "$HAS_222_EDITOR_RPC" = "f" ]; then
  echo "==> Advancing schema from 221 to 222 before replaying seeds."
  psql_file "$MIG_DIR/222_featured_merchandising_and_trigger_acl.sql"
elif [ "$HAS_OLD_MARKER" = "t" ] || [ "$HAS_SCHEMA" = "t" ] || [ "$HAS_222_COLUMN" = "t" ] || [ "$HAS_222_EDITOR_RPC" = "t" ]; then
  die "database has a PARTIAL schema (migration-222 markers are inconsistent). \
A previous run failed midway; migrations are not re-runnable. \
Wipe with: supabase stop --no-backup   then re-run this script."
else
  i=0
  for m in "${ORDERED[@]}"; do
    i=$((i + 1))
    printf '==> [%3d/%d] applying %s\n' "$i" "$EXPECTED" "$m"
    psql_file "$MIG_DIR/$m"
    [[ "$m" == 222_* ]] && break
  done
fi

# Earlier staging stacks advanced past 222 while skipping the private location policies.
if [ "$(psql_scalar "select count(*) = 2 from pg_policies where schemaname='realtime'
  and tablename='messages' and policyname in ('realtime_driver_location_customer_receive',
  'realtime_driver_location_assigned_driver_send')")" != t ]; then
  psql_file "$MIG_DIR/216_realtime_driver_location_authorization.sql"
fi

# Record subsequent migrations on the same transaction as their DDL. Adopt
# complete migrations from local stacks bootstrapped before this ledger.
psql_scalar "create table if not exists private.local_staging_migrations
  (filename text primary key, applied_at timestamptz not null default now())" >/dev/null
after_222=false
for m in "${ORDERED[@]}"; do
  if ! $after_222; then
    if [[ "$m" == 222_* ]]; then after_222=true; fi
    continue
  fi
  [[ "$m" =~ ^[0-9]+_[a-z0-9_]+\.sql$ ]] || die "Invalid migration filename: $m"
  if [ "$(psql_scalar "select exists(select from private.local_staging_migrations where filename='$m')")" = t ]; then
    continue
  fi
  marker=''
  case "$m" in
    223_*) marker="to_regprocedure('public.admin_link_merchant_staff(text,uuid,text)') is not null" ;;
    224_*) marker="to_regprocedure('public.kitchen_admin_review(uuid,boolean)') is not null" ;;
    229_*) marker="to_regprocedure('public.quote_checkout(uuid,uuid,integer,integer,text)') is not null and exists(select from pg_proc where pronamespace='public'::regnamespace and proname='place_order' and 'p_expected_total_egp'=any(proargnames))" ;;
    230_*) marker="to_regprocedure('public.dispatch_offer_driver(uuid,uuid,uuid)') is not null and pg_get_functiondef('public.driver_respond(uuid,boolean)'::regprocedure) like '%OFFER_EXPIRED%'" ;;
    231_*) marker="to_regprocedure('public.get_my_order_recovery(uuid)') is not null" ;;
    # Adopt receipt, credit and settlement DDL previously applied under a draft number.
    261_order_credit_ceiling.sql) marker="position('ORDER_CREDIT_LIMIT_EXCEEDED' in pg_get_functiondef(to_regprocedure('public.issue_credit(uuid,integer,text,uuid,text)'))) > 0 and exists(select 1 from private.local_staging_migrations where filename in ('238_order_credit_ceiling.sql', '241_order_credit_ceiling.sql', '245_order_credit_ceiling.sql'))" ;;
    262_cash_entry_receipts.sql) marker="to_regclass('public.driver_cash_entry_receipts') is not null and to_regprocedure('public.record_cash_entry_once(uuid,uuid,integer,text)') is not null and exists(select 1 from private.local_staging_migrations where filename in ('237_cash_entry_receipts.sql', '239_cash_entry_receipts.sql', '242_cash_entry_receipts.sql', '246_cash_entry_receipts.sql'))" ;;
    263_settlement_period_exclusivity.sql) marker="exists(select 1 from pg_constraint where conrelid=to_regclass('public.restaurant_settlements') and contype='x' and conname='restaurant_settlements_nonoverlapping_periods') and exists(select 1 from private.local_staging_migrations where filename in ('240_settlement_period_exclusivity.sql', '243_settlement_period_exclusivity.sql', '247_settlement_period_exclusivity.sql'))" ;;
  esac
  record="insert into private.local_staging_migrations(filename) values ('$m')"
  if [ -n "$marker" ] && [ "$(psql_scalar "select $marker")" = t ]; then
    psql_scalar "$record" >/dev/null
  else
    echo "==> applying $m"
    psql -X -1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" \
      -v ON_ERROR_STOP=1 -q -f "$MIG_DIR/$m" -c "$record"
  fi
done

# ----------------------------------------------------------------------------
# 5) Seeds, then the staging fixtures (idempotent — also the per-run hygiene)
# ----------------------------------------------------------------------------
for s in seed.sql seed_menus_3restaurants.sql staging-fixtures.sql; do
  echo "==> applying supabase/$s"
  psql_file "$REPO_ROOT/supabase/$s"
done

# ----------------------------------------------------------------------------
# 6) How to run the Maestro COD flow (values match supabase/staging-fixtures.sql)
# ----------------------------------------------------------------------------
cat <<'EOF'

============================================================================
Staging stack is ready for the Maestro COD flow.

API:      http://127.0.0.1:54321        Postgres: 127.0.0.1:54322
Point the customer app build at this stack (EXPO_PUBLIC_USE_SUPABASE=true,
EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321, anon key from
`supabase status`), install it on a booted simulator/emulator, then:

export CUSTOMER_E2E_PHONE='+201000000000'
export CUSTOMER_E2E_OTP='000000'
export CUSTOMER_E2E_RESTAURANT_NAME='Fixture Restaurant'
export CUSTOMER_E2E_MENU_ITEM_NAME='Fixture Item'
export CUSTOMER_E2E_ADDRESS_ID='e2e00000-0000-4000-8000-000000000003'

maestro test .maestro/customer-order-cod.yaml

Re-run this script before every Maestro run: it re-applies the fixtures,
cancels the fixture account's open orders and empties its server cart
(the README's clean-slate contract).
============================================================================
EOF
