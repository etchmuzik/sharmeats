# Database tests

Two different kinds of file live here. Telling them apart matters, because for a
long time ten of them looked like forgotten work when they were not.

## 1. Self-contained harness tests — run in CI

Recognisable by a real include of their own migration:

```sql
\ir ../migrations/194_proof_of_delivery.sql
```

They stub the small slice of the Supabase surface they need (the `anon` /
`authenticated` / `service_role` roles, `auth.uid()`, the `storage` schema, the
handful of `public` tables the migration references), load the migration, assert,
and `rollback`. They run against an empty PostgreSQL instance that
`scripts/test-security-migrations.sh` spins up per file, and they are listed in
that script's `test_files` array.

**These must be listed.** The harness refuses to pass if a file contains an
`\ir ../migrations/` line but is absent from `test_files` — otherwise a test can
sit here for months without ever executing, which is exactly what happened.

Write new migration tests in this style.

## 2. Manual verification scripts — not runnable in the harness

These name their migration only inside a **comment**, as a recipe for a human:

```sql
--   BEGIN; \i supabase/migrations/151_support_cases.sql
--          \i supabase/tests/151_support_cases.test.sql
--   ROLLBACK;
```

They assume the migration is already applied *and* that a full production schema
exists around it — `public.users`, `restaurants`, `push_campaigns`,
`notification_prefs`, `platform_settings`, `auth.users`, a `private` schema. Run
against the harness's empty database they fail immediately on a missing relation,
which is why they are not listed.

Currently in this category:

| File | First blocking dependency |
|---|---|
| `145_prepare_cart.test.sql` | `public.restaurants` (row type) |
| `146_campaign_provider_accepted.test.sql` | `public.push_campaigns` |
| `147_notification_consent_events.test.sql` | `public.users` |
| `148_campaign_operator_truth.test.sql` | `public.notification_prefs` |
| `149_150_cod_ceiling.test.sql` | `public.platform_settings` |
| `151_support_cases.test.sql` | `public.users` |
| `152_153_vertical_authority.test.sql` | migrations 152→166 applied in order |
| `164_campaign_blocked.test.sql` | `auth.users` |
| `166_platform_owner_lock.test.sql` | `private` schema |

To run one, apply the migration stack to a database that has the production
schema (a Supabase branch is the cheapest way) and follow the recipe in the
file's header.

Converting one to category 1 means stubbing its dependencies and switching the
commented `\i` to a real `\ir`. That is worth doing per file when someone touches
the migration, rather than as a bulk change — the stubs have to be faithful to
production types or the test proves the wrong thing. `144_admin_test_ops_alert`
was converted this way: its migration applies standalone, so it needed only the
roles and an `auth.uid()` stub.

## Neither category

- `126_129_dryrun_prod.sql` — transaction-wrapped dry run against the **real
  production schema**. Generated; do not hand-edit.
- `pilot_lifecycle_assertions.sql` — read-only postconditions for a lifecycle
  driven through the real RPCs and apps. Contains no DDL or DML by design, and a
  "pass" manufactured by inserting rows would certify nothing.
- `136_staff_role_fixture.sql` / `136_staff_role_assertions.sql` — a fixture and
  assertion pair the harness runs together as a special case, after the loop.

## Round-one role capabilities on staging

The PostgreSQL security test harness loads migrations 077, 104 and 225 and checks the cash and scorecard role guards. The order-handoff CI job runs `role_foundation_staging.sql` after it applies the full ledger. This fixture creates temporary merchant, operations and rider identities, checks the capabilities introduced by migrations 226–228, and rolls back every grant and profile. To repeat it after `bash scripts/staging-local-up.sh`:

```bash
PGPASSWORD=postgres psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 54322 -U postgres -d postgres -f supabase/tests/role_foundation_staging.sql
```

## Scorecards and the staged admin MFA rollout

The standard disposable Supabase ledger follows the explicit exclusion in
`scripts/staging-local-up.sh`. The dashboard acceptance signs in a synthetic
admin through GoTrue, enrolls TOTP, verifies the challenge, and reads both a
single restaurant and the fleet using that AAL2 session. Its
`scorecard-authority.json` records the signed counts against order events,
merchant access to the assigned restaurant, and denied foreign or customer
reads. It does not attest that every admin RPC on the standard ledger requires MFA.

The isolated PostgreSQL tests for 254 and 256 also install the optional global
MFA authority migration, in each supported order relative to 254. They check
first-factor denial, verified admin access, merchant scope and retention of the
existing access rules. The late-rollout fixture also checks an AAL2 token after
factor removal. Running these tests does not alter the standard migration plan.

## Running locally

```bash
./scripts/test-security-migrations.sh
```

Needs `pg_config` on `PATH` and a PostgreSQL server binary. It refuses to run as
root (so does `initdb`), so run it as an unprivileged user.

## Delivery operations in Chromium

Run the standard order journey and compare its database results with the rendered admin dashboard using one entry point. Start a disposable seeded stack with `bash scripts/staging-local-up.sh`, then run the admin app locally with `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` and a nonempty synthetic `NEXT_PUBLIC_SUPABASE_ANON_KEY`. The delivery-operations workflow installs `playwright-core@1.62.1` plus Chromium and starts the admin app on port 31386.

```bash
bash scripts/test-delivery-operations.sh --browser http://127.0.0.1:31386
```

Use `NODE_PATH` when Playwright is installed in a separate tooling directory. `CHROMIUM_EXECUTABLE` can point to an installed Chromium binary. If the app uses a different local API origin, pass it in `DELIVERY_QA_API_URL`. The database connection accepts the same local `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE` as the SQL-only journey.

The SQL transaction returns the admin and dispatcher RPC responses before it rolls back. Chromium replays those responses against the real page, selects a company, driver and weekly grouping, verifies the displayed counts, and opens cash source records to compare their IDs, order links and amounts. A second browser session checks dispatcher access. Both sessions use synthetic authentication and block requests outside the local app and fixture transport.
