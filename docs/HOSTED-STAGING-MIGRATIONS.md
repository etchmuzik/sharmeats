# Hosted staging migrations

Use `scripts/hosted_staging.py` for reviewed SQL on the hosted Sharm Eats staging
project `pyrncwbdavitwbmnnfds`. It accepts an explicit, ordered list of filenames
after migration 301. It cannot target production or bootstrap an empty database.

## Plan a release

Run from the repository root with Python 3.10+ and an authenticated Supabase CLI.
The CLI project directory must already be linked to staging. Point
`--migrations-dir` at the complete migration directory from the release checkout.
Omit this option when the release files are in the runner's own checkout.

This example uses Bash or Zsh. Replace the two paths with your own. Include
only filenames you have reviewed. You can repeat already-applied names.

```bash
release=(
  python3 scripts/hosted_staging.py
  --linked-dir ../stage
  --migrations-dir ../combined/supabase/migrations
  --files
  302_kitchen_booking_alerts.sql
  303_kitchen_meal_limits_and_contact.sql
  304_blocked_kitchen_workspace.sql
  305_chef_availability.sql
  306_prescription_checkout.sql
)
"${release[@]}"
```

The default plan reads the hosted ledger and prints each selected file's SHA-256
and `PENDING` or `SKIP`. Review the pending SQL and hashes. For the next release,
replace the five filenames above with the next pending filename, for example
`307_chef_hours.sql` when that file is present.

## Rehearse, apply and verify

Run the pending SQL in a transaction that rolls back.

```bash
"${release[@]}" --rehearse
```

Check the preserved table and row counts. Set `TOKEN` to the exact digest from
that rehearsal. To commit the reviewed transaction and then read back the ledger,
run these commands separately.

```bash
"${release[@]}" --apply "$TOKEN"
"${release[@]}"
```

Expect only `SKIP` for that list after success. No token is needed for a read-only
plan. A changed pending file, runner SQL or ledger invalidates the previous token.
After a timeout or ambiguous result, run the plan first. Investigate any
discrepancy before another rehearsal. Never mark files applied by hand.

## What the runner protects

- Before each CLI call it checks the project ref, linked metadata and pooler.
  It also checks staging's function endpoint and expected database objects.
- The 300 historical ledger entries are pinned by sorted full filename. Staging
  has both `268_cash_adjustments_admin_only.sql` and its own
  `268_customer_ai_support.sql`. Four source files remain outside this ledger.
  They are `121_payment_integrity.sql`,
  `20260815044226_enforce_admin_mfa_authority.sql`,
  `204_backfill_app_review_demo_financials.sql` and
  `209_platform_settings_secret_keys_lockdown.sql`.
- The runner never replays historical SQL. It rejects duplicate new numbers,
  missing steps, renamed files, symlinks and changed or missing recorded hashes.
  The transaction locks and rechecks `qa_bootstrap.applied`, then records each
  new filename and file SHA-256 in `source_sha256`. Historical hashes stay null.
- The transaction compares counts and row fingerprints for the original columns
  of tables in `public`, `private`, `auth` and `storage`, excluding
  `spatial_ref_sys`. New tables and new columns may be populated. Changes to
  original data abort the transaction. Use a quiet staging window.
- Use trusted, transaction-safe migration SQL only. The runner rejects embedded
  transaction control during execution. Rollback cannot undo external effects
  such as calls to other services or sequence increments.

## Local verification

```bash
python3 scripts/test_hosted_staging.py -v
```

The tests mock the CLI. The optional integration test starts a disposable
PostgreSQL cluster with a private Unix socket and no TCP listener. It runs when
`initdb`, `pg_ctl` and `psql` are available under a non-root account.
