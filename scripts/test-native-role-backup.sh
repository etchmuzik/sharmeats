#!/usr/bin/env bash
# End-to-end native backup and recovery using synthetic records on Unix sockets.
set -euo pipefail
umask 077
project="$(cd "$(dirname "$0")/.." && pwd)"
# Keep socket path short enough for the PostgreSQL Unix-domain socket.
root="$(mktemp -d /tmp/sharm-roles.XXXXXX)"
export PATH="$(pg_config --bindir):${PATH}"
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGPASSWORD PGPASSFILE PGOPTIONS
export PGPORT=5432 PGUSER=postgres.fixture PGDATABASE=postgres
mkdir -p "${root}/bin" "${root}/src" "${root}/dst"
cleanup() {
  for cluster in source target; do
    if [[ -f "${root}/${cluster}/postmaster.pid" ]]; then
      pg_ctl -D "${root}/${cluster}" -m immediate -w stop >/dev/null
    fi
  done
  rm -rf -- "${root}"
}
trap cleanup EXIT
for pair in source:src target:dst; do
  cluster="${pair%:*}"
  socket="${root}/${pair#*:}"
  initdb --auth=trust --no-locale -E UTF8 -U "${PGUSER}" -D "${root}/${cluster}" >/dev/null
  pg_ctl -D "${root}/${cluster}" -l "${root}/${cluster}.log" \
    -o "-k ${socket} -c listen_addresses='' -p ${PGPORT}" -w start >/dev/null
done
# Force the production script's native branch, even on a CI host with Docker.
printf '#!/bin/sh\nexit 1\n' > "${root}/bin/docker"
chmod +x "${root}/bin/docker"
export PATH="${root}/bin:${PATH}" SUPABASE_PROJECT_REF=fixture SUPABASE_DB_PASSWORD=fixture
export BACKUP_DIR="${root}/backups" DRILL_REPORT_DIR="${root}/drills" POOLER_PORT="${PGPORT}"
export PGHOST="${root}/src"
POOLER_HOST="$(python3 -c 'from urllib.parse import quote; import os; print(quote(os.environ["PGHOST"], safe=""))')"
export POOLER_HOST
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE "fixture analyst" NOINHERIT LOGIN CONNECTION LIMIT 4 PASSWORD 'synthetic-only';
CREATE ROLE fixture_reader NOLOGIN;
ALTER ROLE "fixture analyst" SET statement_timeout='13s';
ALTER ROLE "fixture analyst" IN DATABASE postgres SET search_path=public,pg_catalog;
GRANT fixture_reader TO "fixture analyst" WITH ADMIN OPTION;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA private;
CREATE SCHEMA supabase_migrations;
CREATE TABLE auth.users (id integer);
CREATE SCHEMA extensions;
CREATE EXTENSION btree_gist WITH SCHEMA extensions;
CREATE TABLE public.fixture_settlement (
  restaurant_id uuid, period daterange,
  CONSTRAINT restaurant_settlements_nonoverlapping_periods EXCLUDE USING gist (restaurant_id WITH =, period WITH &&)
);
DO $fixture$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['addresses','drivers','hotels','kitchens','restaurants','users','order_items',
    'order_financials','order_status_events','merchant_staff','menu_items','menu_sections','restaurant_settlements',
    'driver_earnings','driver_cash_ledger','credit_ledger','kyc_documents','platform_settings']
    || ARRAY(SELECT 'fixture_' || g FROM generate_series(1,27) g)
  LOOP
    EXECUTE format('CREATE TABLE public.%I (id integer)',tab);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
  END LOOP;
  FOREACH tab IN ARRAY ARRAY['place_order','advance_order_status','snapshot_order_financials',
                             'is_merchant_staff','is_merchant_manager','auth_role']
  LOOP
    EXECUTE format('CREATE FUNCTION public.%I() RETURNS bool LANGUAGE sql AS %L',tab,'SELECT TRUE');
  END LOOP;
END
$fixture$;
CREATE TABLE public.orders(id integer, restaurant_id integer, customer_id integer);
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
INSERT INTO public.platform_settings VALUES (1);
GRANT SELECT ON public.orders TO fixture_reader;
CREATE FUNCTION public.fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;
CREATE TRIGGER trg_menu_items_privileged_columns BEFORE INSERT ON public.menu_items
 FOR EACH ROW EXECUTE FUNCTION public.fixture_trigger();
CREATE TRIGGER trg_restaurants_privileged_columns BEFORE INSERT ON public.restaurants
 FOR EACH ROW EXECUTE FUNCTION public.fixture_trigger();
SQL
bash "${project}/scripts/backup-prod.sh" >"${root}/backup.log"
snapshot="$(find "${BACKUP_DIR}" -mindepth 1 -maxdepth 1 -type d | head -1)"
grep -qx 'roles_captured: native-password-free-v1' "${snapshot}/MANIFEST.txt"
! grep -E 'synthetic-only|SCRAM-SHA-256\$|PASSWORD ' "${snapshot}/roles.sql" >/dev/null || exit 1

# Hosted dumps may quote identifiers, regardless of local
# pg_dump defaults. Exercise that spelling in the full restore.
sed 's/ADD CONSTRAINT restaurant_settlements_nonoverlapping_periods EXCLUDE USING gist/ADD CONSTRAINT "restaurant_settlements_nonoverlapping_periods" EXCLUDE USING "gist"/'  "${snapshot}/schema.sql" >"${root}/quoted-schema.sql"
mv "${root}/quoted-schema.sql" "${snapshot}/schema.sql"

# A misleading zero exit and complete footer must not hide a missing grant.
real_dump="$(command -v pg_dumpall)"
cat > "${root}/bin/pg_dumpall" <<SHIM
#!/usr/bin/env bash
set -euo pipefail
"${real_dump}" "\$@" | sed '/^GRANT /d'
SHIM
chmod +x "${root}/bin/pg_dumpall"
if BACKUP_DIR="${root}/incomplete" bash "${project}/scripts/backup-prod.sh" >"${root}/failed.log" 2>&1; then
  echo "incomplete native role capture was accepted" >&2; exit 1
fi
grep -q 'roles.*incomplete' "${root}/failed.log"
[[ -n "$(find "${root}/incomplete" -name '*-FAILED' -type d -print -quit)" ]]
rm "${root}/bin/pg_dumpall"

export PGHOST="${root}/dst"
cp -R "${snapshot}" "${root}/damaged"
printf '\n' >> "${root}/damaged/roles.sql"
if bash "${project}/scripts/restore-backup.sh" "${root}/damaged" damaged_drill >"${root}/damaged.log" 2>&1; then
  echo "modified role archive was accepted" >&2; exit 1
fi
grep -q 'does not match the backup manifest' "${root}/damaged.log"
bash "${project}/scripts/restore-backup.sh" "${snapshot}" role_drill --restore-cluster-roles >"${root}/full.log" ||
  { cat "${root}/full.log"; exit 1; }
grep -q '^RESULT: PASSED' "${root}/full.log"
grep -q '^roles: restored and verified' "${root}/full.log"
[[ "$(psql -XAt -d role_drill -c "SELECT count(*) FROM pg_constraint WHERE conrelid='public.fixture_settlement'::regclass AND contype='x'")" == 1 ]]
[[ "$(psql -XAt -d role_drill -c "SELECT rolpassword IS NULL FROM pg_authid WHERE rolname='fixture analyst'")" == t ]]
[[ "$(psql -XAt -d role_drill -c "SELECT has_table_privilege('fixture_reader','public.orders','SELECT')")" == t ]]
[[ "$(psql -XAt -d role_drill -U 'fixture analyst' -c 'SHOW statement_timeout')" == 13s ]]
[[ "$(psql -XAt -d role_drill -U 'fixture analyst' -c 'SHOW search_path')" == 'public, pg_catalog' ]]

# A provisioned provider baseline may differ. Default rehearsals must preserve it.
psql -Xq -c 'ALTER ROLE fixture_reader CONNECTION LIMIT 9'
bash "${project}/scripts/restore-backup.sh" "${snapshot}" baseline_drill >"${root}/baseline.log"
grep -q '^RESULT: PASSED' "${root}/baseline.log"
grep -q '^roles: existing cluster role state differs' "${root}/baseline.log"
[[ "$(psql -XAt -c "SELECT rolconnlimit FROM pg_roles WHERE rolname='fixture_reader'")" == 9 ]]
if bash "${project}/scripts/restore-backup.sh" "${snapshot}" unsafe_drill --restore-cluster-roles \
  >"${root}/unsafe.log" 2>&1; then echo "provisioned role baseline was accepted for global replay" >&2; exit 1; fi
grep -q 'fresh local initdb' "${root}/unsafe.log"
[[ "$(psql -XAt -c "SELECT count(*) FROM pg_database WHERE datname IN ('damaged_drill','unsafe_drill')")" == 0 ]]

# Existing native snapshots had a comment-only roles.sql and no checksum.
cp -R "${snapshot}" "${root}/legacy"
sed '/^roles_captured:/d; /^roles_sha256:/d' "${snapshot}/MANIFEST.txt" > "${root}/legacy/MANIFEST.txt"
printf 'roles_captured: NO — legacy note\n' >> "${root}/legacy/MANIFEST.txt"
printf '%s\n' '-- Roles were omitted by the old native engine.' > "${root}/legacy/roles.sql"
bash "${project}/scripts/restore-backup.sh" "${root}/legacy" legacy_drill >"${root}/legacy.log"
grep -q '^RESULT: PASSED' "${root}/legacy.log"
grep -q '^roles: unavailable in this legacy snapshot' "${root}/legacy.log"
echo 'Native snapshot passed clean role recovery, baseline preservation, historical recovery and incomplete archive checks.'
