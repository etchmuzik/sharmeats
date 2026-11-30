#!/usr/bin/env bash
#
# Off-site logical backup of the production Supabase database.
#
# WHY THIS EXISTS: the project is on the Supabase FREE plan, which provides no
# managed backups — no daily snapshots and no PITR (verified 2026-07-25:
# pitr_enabled=false, backups=[]). `walg_enabled` is internal infrastructure and
# is NOT an operator-restorable backup. Until the plan is upgraded, THIS SCRIPT
# IS THE ONLY THING STANDING BETWEEN YOU AND TOTAL DATA LOSS from a bad
# migration, a wrong DELETE, or an account incident.
#
# WHAT IT CAPTURES
#   1. roles    — cluster roles/grants (needed for a faithful restore)
#   2. schema   — DDL only: tables, RLS policies, functions, triggers, grants
#   3. data     — the actual rows
#   Storage OBJECTS (the KYC bucket's files) are NOT covered by a database dump.
#   See "STORAGE" below.
#
# USAGE
#   export SUPABASE_DB_PASSWORD='...'        # Dashboard → Settings → Database
#   ./scripts/backup-prod.sh                 # writes to ~/sharmeats-backups
#   BACKUP_DIR=/Volumes/ext ./scripts/backup-prod.sh
#
# RESTORE (rehearse this BEFORE you need it — an untested backup is a guess):
#   scripts/restore-backup.sh <stamp> resttest
#   On a dedicated, fresh local initdb cluster, add --restore-cluster-roles
#   to rehearse the password-free global role state as well as the database.
# The session_replication_role=replica is REQUIRED for the data step: the dump
# has circular FKs (users<->addresses, users<->payment_methods), so loading with
# triggers/FK checks active fails partway. Also expected: spatial_ref_sys data
# is absent from the dump — it is PostGIS-extension-owned and `CREATE EXTENSION
# postgis` regenerates it (verified 2026-07-27: all 79 other tables matched
# prod row-for-row).
#
# The dumps contain EVERY customer row — treat them as production secrets:
# they are written 0600 into a 0700 directory and must never enter git.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=scripts/lib/backup-paths.sh
source "${SCRIPT_DIR}/lib/backup-paths.sh"

PROJECT_REF="${SUPABASE_PROJECT_REF:-ilqpsebcfbaoaogimhud}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/sharmeats-backups}"
KEEP="${KEEP:-14}"                      # how many SUCCESSFUL backups to retain
KEEP_FAILED="${KEEP_FAILED:-5}"         # how many -FAILED quarantine dirs to retain
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${BACKUP_DIR}/${STAMP}"

[[ "${KEEP}" =~ ^[0-9]+$ && "${KEEP}" -ge 1 ]] || { echo "ERROR: KEEP must be a positive integer." >&2; exit 1; }
[[ "${KEEP_FAILED}" =~ ^[0-9]+$ ]] || { echo "ERROR: KEEP_FAILED must be a non-negative integer." >&2; exit 1; }
validate_backup_root "${BACKUP_DIR}" "${REPO_ROOT}" "${HOME}"

# A failed run must never leave a directory that reads as a backup: tonight's
# launchd history was full of dirs holding a single 0-byte roles.sql. On any
# error, rename the output dir to *-FAILED — kept for inspection, impossible
# to mistake for a restore point. Disarmed after the manifest is written.
mark_failed() {
  local code=$?
  if [[ "${code}" -ne 0 ]]; then
    case "${OUT}" in
      "${BACKUP_DIR}"/*)
        [[ -d "${OUT}" ]] && mv -- "${OUT}" "${OUT}-FAILED" \
          && echo "  · incomplete output moved to ${OUT}-FAILED" >&2
        ;;
    esac
  fi
}

# Password resolution, in order:
#   1. SUPABASE_DB_PASSWORD in the environment (ad-hoc runs)
#   2. macOS Keychain item "sharmeats-db-password" (how the scheduled run gets it)
# The Keychain is used so the password never sits in a plaintext env file or in
# the LaunchAgent plist, and never appears in `ps` output.
if [[ -z "${SUPABASE_DB_PASSWORD:-}" ]]; then
  SUPABASE_DB_PASSWORD="$(security find-generic-password -s 'sharmeats-db-password' -w 2>/dev/null || true)"
fi

if [[ -z "${SUPABASE_DB_PASSWORD:-}" ]]; then
  cat >&2 <<'EOF'
ERROR: no database password available.

Get it from: Supabase Dashboard → Project Settings → Database → Database password
(resetting it there is safe — it does not affect the anon or service-role API
keys the apps use).

Store it once in the Keychain so scheduled backups can run unattended:

  security add-generic-password -a "$USER" -s 'sharmeats-db-password' -w 'YOUR-DB-PASSWORD'

...or set it just for this run:

  export SUPABASE_DB_PASSWORD='YOUR-DB-PASSWORD'
EOF
  exit 1
fi

command -v supabase >/dev/null 2>&1 || SUPABASE_CMD="npx --yes supabase"
SUPABASE_CMD="${SUPABASE_CMD:-supabase}"

umask 077
mkdir -p "${BACKUP_DIR}"
# Reserve the timestamp before arming quarantine: a concurrent run that loses
# this race must never rename or overwrite the first run's restore point.
mkdir "${OUT}" || { echo "ERROR: could not reserve a new backup directory" >&2; exit 1; }
trap mark_failed EXIT
chmod 700 "${BACKUP_DIR}" "${OUT}"

echo "→ backing up ${PROJECT_REF} to ${OUT}"

# --linked uses the repo's supabase/config.toml link; --db-url keeps the password
# out of the process list of other users on shared machines.
# Pooler region MUST match the project's region: eu-west-1, verified against
# the Management API (get_project 2026-07-27) -- NOT eu-central-1 as README.md
# used to claim. The two failure modes are distinct and diagnostic:
#   wrong region  -> FATAL: (ENOTFOUND) tenant/user postgres.<ref> not found
#   wrong password-> FATAL: password authentication failed for user "postgres"
# (the bare "postgres" in the second is normal -- the ref suffix is routing
# info consumed by the pooler, so it is NOT evidence of a region problem).
# Override with POOLER_HOST if the project ever actually moves.
POOLER_HOST="${POOLER_HOST:-aws-0-eu-west-1.pooler.supabase.com}"
# Port 6543 (transaction pooler) is the default; BOTH pooler ports accept a
# valid password for this project (tested 2026-07-27 with a known-good
# credential: 5432 and 6543 each authenticated). Every "password
# authentication failed" that night was a genuinely wrong stored password --
# proven independently by the DIRECT host db.<ref>.supabase.co:5432 rejecting
# the same values with no pooler in the path. If auth fails here, test the
# direct host first:
#   psql "postgresql://postgres@db.<ref>.supabase.co:5432/postgres" -c 'select 1'
# Only if the direct host ACCEPTS while the pooler rejects is the pooler (or
# this host/port choice) the suspect.
POOLER_PORT="${POOLER_PORT:-6543}"
DB_URL="postgresql://postgres.${PROJECT_REF}:${SUPABASE_DB_PASSWORD}@${POOLER_HOST}:${POOLER_PORT}/postgres"

# Dump engine selection.
#
# `supabase db dump` shells out to Docker for its pinned pg_dump. On a machine
# without Docker Desktop that fails with "failed to run docker" AFTER the
# password has already been accepted -- which reads like an auth problem but is
# not (observed 2026-07-27). A native Homebrew pg_dump does the same job, so
# prefer the CLI when Docker is actually usable and fall back to pg_dump when it
# is not. Never silently skip: a backup that reports success without writing
# rows is worse than a loud failure.
USE_NATIVE=0
if ! docker info >/dev/null 2>&1; then
  if command -v pg_dump >/dev/null 2>&1; then
    USE_NATIVE=1
    echo "  · (no Docker daemon — using native pg_dump $(pg_dump --version | awk '{print $3}'))"
  else
    cat >&2 <<'EOF'
ERROR: neither a running Docker daemon nor a native pg_dump is available.

`supabase db dump` needs Docker. Either start Docker Desktop, or install the
Postgres client tools so this script can dump directly:

  brew install libpq && brew link --force libpq
  # or: brew install postgresql@17
EOF
    exit 1
  fi
fi

if [[ "${USE_NATIVE}" -eq 1 ]]; then
  # PGPASSWORD via the environment of this process only -- not on the pg_dump
  # command line, so it stays out of `ps` for other users.
  export PGPASSWORD="${SUPABASE_DB_PASSWORD}"
  PG_CONN="postgresql://postgres.${PROJECT_REF}@${POOLER_HOST}:${POOLER_PORT}/postgres"

  echo "  · roles (password-free definitions, settings and memberships)"
  ROLE_DIGEST="$(python3 "${SCRIPT_DIR}/lib/cluster-roles.py" capture "${OUT}/roles.sql" "${PG_CONN}")"

  echo "  · schema (DDL, RLS policies, functions)"
  pg_dump "${PG_CONN}" --schema-only --no-owner \
    --schema=public --schema=storage --schema=auth --schema=private --schema=supabase_migrations \
    -f "${OUT}/schema.sql"

  echo "  · data (rows)"
  pg_dump "${PG_CONN}" --data-only --no-owner --no-privileges \
    --schema=public --schema=storage --schema=auth --schema=private --schema=supabase_migrations \
    -f "${OUT}/data.sql"

  unset PGPASSWORD
else
  echo "  · roles"
  ${SUPABASE_CMD} db dump --db-url "${DB_URL}" --role-only -f "${OUT}/roles.sql"

  echo "  · schema (DDL, RLS policies, functions)"
  ${SUPABASE_CMD} db dump --db-url "${DB_URL}" --schema public,auth,storage,private,supabase_migrations -f "${OUT}/schema.sql"

  echo "  · data (rows)"
  ${SUPABASE_CMD} db dump --db-url "${DB_URL}" --schema public,auth,storage,private,supabase_migrations --data-only -f "${OUT}/data.sql"
fi

# Fail loudly if a dump produced nothing usable. A 0-byte or header-only file
# means the backup did not happen, regardless of exit codes upstream.
for f in schema.sql data.sql; do
  if [[ ! -s "${OUT}/${f}" ]] || [[ "$(wc -l < "${OUT}/${f}")" -lt 10 ]]; then
    echo "ERROR: ${OUT}/${f} is empty or truncated — backup FAILED, not retained." >&2
    exit 1
  fi
done

# Manifest: what was captured, so a restore can be sanity-checked later.
{
  echo "project_ref: ${PROJECT_REF}"
  echo "taken_at_utc: ${STAMP}"
  echo "taken_by: $(whoami)@$(hostname)"
  if [[ "${USE_NATIVE}" -eq 1 ]]; then
    echo "dump_engine: native pg_dump $(pg_dump --version 2>/dev/null | awk '{print $3}')"
    echo "roles_captured: native-password-free-v1"
    echo "roles_sha256: ${ROLE_DIGEST}"
  else
    echo "dump_engine: supabase cli $(${SUPABASE_CMD} --version 2>/dev/null | head -1)"
    echo "roles_captured: yes"
  fi
  echo "git_head: $(git -C "$(dirname "$0")/.." rev-parse --short HEAD 2>/dev/null || echo n/a)"
  echo "files:"
  for f in roles.sql schema.sql data.sql; do
    if [[ -f "${OUT}/${f}" ]]; then
      echo "  ${f}: $(wc -c < "${OUT}/${f}" | tr -d ' ') bytes"
    fi
  done
} > "${OUT}/MANIFEST.txt"

chmod 600 "${OUT}"/*.sql "${OUT}/MANIFEST.txt"

# Fail loudly if a dump came back suspiciously small — a truncated backup that
# looks successful is worse than an obvious failure.
for f in schema.sql data.sql; do
  size=$(wc -c < "${OUT}/${f}" | tr -d ' ')
  if [[ "${size}" -lt 1024 ]]; then
    echo "ERROR: ${f} is only ${size} bytes — dump likely failed. Keeping for inspection." >&2
    exit 1
  fi
done

# ---------------------------------------------------------------------------
# OFF-SITE MIRROR (optional, opt-in via MIRROR_DIR)
#
# The script has always ended by telling the operator to "copy this directory
# off this machine". It never happened, because a manual step at the end of an
# automated job is a step that does not exist. This does it.
#
# MIRROR, NOT RELOCATE. Pointing BACKUP_DIR at the external drive was already
# possible and is the wrong shape: unplug the drive and there is no backup at
# all. Here the laptop copy stays authoritative and the drive gets a verified
# duplicate, so either one alone is a complete restore point.
#
# ONLY AFTER VERIFICATION. This runs below the size checks deliberately — a
# truncated dump must never be propagated to the one place you would reach for
# when the laptop is gone.
#
# AN ABSENT DRIVE IS NOT A DUMP FAILURE. If the mirror is unreachable the
# primary backup still stands and this does not exit non-zero: conflating
# "the SSD is unplugged" with "the dump failed" would train you to ignore the
# exit code that catches a real dump failure. It is recorded in the manifest
# and in the log, and check-backup-freshness.sh treats a configured-but-stale
# mirror as unhealthy — which is where a persistent problem surfaces.
# ---------------------------------------------------------------------------
mirror_note="not configured (set MIRROR_DIR to enable)"
if [[ -n "${MIRROR_DIR:-}" ]]; then
  if [[ ! -d "${MIRROR_DIR}" ]]; then
    mirror_note="FAILED — ${MIRROR_DIR} is not mounted"
    echo "  ⚠ off-site mirror SKIPPED: ${MIRROR_DIR} is not mounted." >&2
    echo "    The laptop copy is complete; this backup exists in ONE place." >&2
  elif ! validate_backup_root "${MIRROR_DIR}" "${REPO_ROOT}" "${HOME}"; then
    mirror_note="FAILED — ${MIRROR_DIR} is an unsafe retention root"
    echo "  ⚠ off-site mirror SKIPPED: unsafe retention root ${MIRROR_DIR}." >&2
  elif ! mkdir -p "${MIRROR_DIR}/${STAMP}" 2>/dev/null; then
    mirror_note="FAILED — ${MIRROR_DIR} is not writable"
    echo "  ⚠ off-site mirror SKIPPED: ${MIRROR_DIR} is not writable (full? read-only?)." >&2
  else
    chmod 700 "${MIRROR_DIR}/${STAMP}" 2>/dev/null || true
    if cp -pR "${OUT}/." "${MIRROR_DIR}/${STAMP}/" 2>/dev/null; then
      # Verify the copy rather than trusting cp's exit code. A drive that is
      # failing or full can accept a write and return 0 with short files.
      mirror_ok=1
      for f in roles.sql schema.sql data.sql; do
        [[ -f "${OUT}/${f}" ]] || continue
        a=$(wc -c < "${OUT}/${f}" | tr -d ' ')
        b=$(wc -c < "${MIRROR_DIR}/${STAMP}/${f}" 2>/dev/null | tr -d ' ' || echo 0)
        if [[ "${a}" != "${b}" ]]; then
          mirror_ok=0
          echo "  ⚠ mirror verify FAILED on ${f}: ${a} bytes here, ${b} bytes there" >&2
        fi
      done
      if [[ "${USE_NATIVE}" -eq 1 ]] && ! cmp -s "${OUT}/roles.sql" "${MIRROR_DIR}/${STAMP}/roles.sql"; then
        mirror_ok=0
        echo "  ⚠ mirror verify FAILED on password-free role archive" >&2
      fi
      if [[ "${mirror_ok}" -eq 1 ]]; then
        mirror_note="ok — ${MIRROR_DIR}/${STAMP}"
        echo "  · mirrored to ${MIRROR_DIR}/${STAMP} (byte-verified)"
        # Same retention on the mirror, or the drive fills and starts failing
        # silently — which is how the mirror becomes the stale copy you trust.
        while read -r old; do
          echo "  · pruning mirror $(basename "${old}")"
          safe_remove_backup_dir "${MIRROR_DIR}" "${old}" database-success 2>/dev/null || true
        done < <(list_backup_dirs "${MIRROR_DIR}" database-success | sort -r | tail -n +$((KEEP + 1)))
      else
        mirror_note="FAILED — copy did not verify"
        # `|| true` matches the copy-errored branch below: the EXIT trap that
        # renames the PRIMARY backup to *-FAILED is still armed here, and unlike
        # the old `rm -rf` this helper returns non-zero when the mirror path has
        # vanished (drive unplugged / went read-only). Under `set -e` that would
        # quarantine a good, byte-verified local backup because the MIRROR
        # failed.
        safe_remove_backup_dir "${MIRROR_DIR}" "${MIRROR_DIR}/${STAMP}" database-success 2>/dev/null || true
      fi
    else
      mirror_note="FAILED — copy errored"
      echo "  ⚠ off-site mirror SKIPPED: copy to ${MIRROR_DIR} failed." >&2
      safe_remove_backup_dir "${MIRROR_DIR}" "${MIRROR_DIR}/${STAMP}" database-success 2>/dev/null || true
    fi
  fi
fi
printf 'off-site mirror: %s\n' "${mirror_note}" >> "${OUT}/MANIFEST.txt"

# Retention: keep the newest ${KEEP} SUCCESSFUL timestamped directories.
#
# The earlier version globbed every directory, so `-FAILED` quarantine dirs
# counted against KEEP. Four consecutive failures on 2026-07-27 therefore
# evicted four good backups: with 14 slots and 8 failure dirs present, the
# effective retention was 6 real backups, not 14 — retention silently shrank
# in exactly the circumstance where history matters most. Failures are now
# counted and pruned separately.
while read -r old; do
  echo "  · pruning $(basename "${old}")"
  safe_remove_backup_dir "${BACKUP_DIR}" "${old}" database-success
done < <(list_backup_dirs "${BACKUP_DIR}" database-success | sort -r | tail -n +$((KEEP + 1)))

# Quarantined failures are kept for diagnosis but must not accumulate forever.
while read -r old; do
  echo "  · pruning failed run $(basename "${old}")"
  safe_remove_backup_dir "${BACKUP_DIR}" "${old}" database-failed
done < <(list_backup_dirs "${BACKUP_DIR}" database-failed | sort -r | tail -n +$((KEEP_FAILED + 1)))

trap - EXIT
echo "✓ backup complete: ${OUT}"
cat "${OUT}/MANIFEST.txt"
cat <<'EOF'

NEXT (do not skip):
  · Copy this directory OFF this machine (external drive / encrypted cloud).
    A backup that lives only on the laptop that could die with it is not a backup.
  · STORAGE IS NOT INCLUDED. The 'kyc' bucket holds merchant/driver identity
    documents and a DB dump does not contain them. Back those up separately from
    the Dashboard (Storage → kyc → download) or with the Storage API.
  · Rehearse a restore into a scratch database at least once. Until you have
    restored successfully, you have an untested assumption, not a backup.
EOF
