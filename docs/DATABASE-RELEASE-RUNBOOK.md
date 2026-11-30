# Production database release runbook

## APPLIED 2026-11-29 — role capabilities, round 1 (migrations 225–228)

Round 1 of the approved role plan (role cards per side: restaurant
owner/manager/Kitchen, ops owner/admin/dispatcher/support/finance/onboarding,
driver, customer). This round is **non-breaking**: 225 only closes NULL-role
paths, and 226–228 are additive. No existing policy or client path reads the
new objects yet.

| Migration | What | Ledger md5 = file md5 |
|---|---|---|
| `225_role_checks_fail_closed` | `record_cash_handin` and `restaurant_scorecard` refuse a caller with no `public.users` row (the only two fail-open negated `auth_role()` guards in public+private, out of 1013 functions and 113 policies) | `cc7f6fd33fbcd551cc741fb4dd6f237d` |
| `226_capability_vocabulary_add` | 8 grantable ops keys (`view_orders`, `dispatch_orders`, `handle_support`, `issue_credits`, `review_onboarding`, `manage_catalog`, `manage_finance`, `view_analytics`) added to the capability CHECK and to `grant_platform_capability`'s whitelist. All 10 old keys kept, including the 5 never-granted ones | `7c1c3caf8bad868292a2d9f216dbe204` |
| `227_merchant_capability_foundation` | `merchant_capability_keys`, `merchant_role_has`, `merchant_can`, `private.merchant_staff_with`, `my_merchant_capabilities`, `my_restaurant_tiers`, plus audit tables `private.merchant_staff_events` and `private.merchant_payout_change_events` | `363afa84d402403576ae6bad0b062b11` |
| `228_ops_and_field_foundation` | `ops_can`, `my_ops_access`, `my_driver_state`, private helpers (`ops_mfa_satisfied`, `require_ops_capability`, `driver_can_work`, `driver_has_live_job`, vocabulary), `private.ops_role_presets` (dispatcher, support, finance, onboarding), and audit tables `ops_member_events`, `platform_setting_events`, `account_state_events` | `9a18c37547621a7348f0ddec9db5b4d2` |

Each file was applied through the Supabase MCP `apply_migration` under its
filename. Every ledger entry is byte-identical to the repo file.

**Rehearsal.** Each migration ran first against prod inside `BEGIN`, followed by
its rehearsal script. Each script's last statement always raises
`REHEARSAL_PASSED`, so nothing could survive. After each rehearsal, the
pre-change bodies and the absence of the new objects were confirmed before
applying. Highlights:
- **225:** 6 NULL-role probes were allowed before and refused after. 24
  admin/owner/customer/dispatcher probes were identical before and after.
- **226:** all 18 keys are accepted and unknown or virtual keys are rejected,
  in both the CHECK and the whitelist. A non-owner admin and anon are refused.
- **227:** 617 checks. Across 11 identities,
  `merchant_can(r,'manage_menu') = is_merchant_manager(r)` and
  `merchant_can(r,'view_orders') = is_merchant_staff(r)` at both venues.
  Blocked users get nothing. Kitchen gets no tier row, and commission is masked
  for managers.
- **228:**
  - `ops_can` is true only at aal2 with a verified factor. Every real admin or
    owner without a factor gets no ops key.
  - Admins never get the owner-only keys. Dispatchers get granted keys only.
  - `my_driver_state` matches the live rows.
  - Audit FKs SET NULL on account delete.

**Security advisors after apply:**
- No new ERROR. The two existing ERRORs are the `public_drivers` view and
  PostGIS `spatial_ref_sys`.
- None of the new functions is anon-executable.
- The 7 new client RPCs appear under
  `authenticated_security_definer_function_executable`, which is intended: the
  gate is inside each one.
- The 6 new private tables appear under `rls_enabled_no_policy`, which is also
  intended: they have no client access.

**Types.** `npm run db:types` was regenerated. The diff is additive only: the
new RPCs, plus 11 `kitchen_*` RPCs from 224 that had never been regenerated.

**Deferred file amended.**
- `20260815044226_enforce_admin_mfa_authority.sql` has never been applied to
  prod. Its guard aborted unless it found the legacy line exactly once, and 225
  rewrites that line.
- It now skips a function that already carries the fixed line exactly once, and
  still aborts on any other body.
- `scripts/test-security-migrations.sh` passes with the change.

**Same-day data changes (approved by the owner, not migrations):**
- Driver-role test accounts were demoted to customer, and their `drivers` rows
  (plus the owner's own test `drivers` row) were deactivated. Prod now has
  **0 active drivers**: provision a real rider before relying on driver
  dispatch.
- The platform-owner account was given role `admin`. It must enrol TOTP before
  the ops-MFA step.
- A never-used admin was demoted to customer.
- Unlinked `.test` restaurant-staff accounts were reverted to customer.
- The `.test` owner link on Koshary Zaman was removed. Re-link it with
  `admin_link_merchant_staff` when a real owner exists.

**Rollback** (only if needed; nothing reads 226–228 yet):
- **227 / 228:** drop the new functions and tables.
- **226:** restore the 10-key CHECK and whitelist, but only while no row holds
  a new key.
- **225:** do not roll back, because it would re-open the NULL-role path.

**Next (gated, not started):** `order_and_thread_authority`. It needs the
owner's TOTP, a real rider account, and one live smoke-test order.

## APPLIED 2026-09-03 — editorial "featured" split from Gold tier (migration 222)

`222_featured_merchandising_and_trigger_acl.sql` was applied via the Supabase
MCP `apply_migration` at ~04:40 EEST and is stamped in the ledger. Source
SHA-256: `15a918da29b3f9db8b333fc06a5ca6e6d3a6104ae153abeb1a73fb962cdbfc4e`.
Repo commit carrying the file: `584bf0c`.

**It is backward compatible with the DEPLOYED admin dashboard (98ab36a), and
the earlier "must ship together" warning was one-directional.** The
`drop function ... admin_update_restaurant(... cuisine_type[] ...)` targets a
pre-P07 overload that does not exist in production (confirmed before applying:
prod already carried the `food_cuisine_type[]` identity), so it is a defensive
no-op, and `create or replace` keeps the exact signature the live editor calls.
Migration-first is therefore safe. **Dashboard-first is NOT**: the dashboard in
`584bf0c` calls three RPCs that only exist after this migration. Redeploy
admin.sharmeats.online from `584bf0c` or later whenever convenient; nothing
breaks in the meantime.

Pre-apply state (the backfill touched zero rows): featured=true on 0 rows,
own_brand on 0 rows, Gold tier on 0 rows (bronze only), so both backfill
UPDATEs were no-ops and the NOT VALID → VALIDATE constraint passed trivially.

Transaction-wrapped rehearsal against prod (BEGIN … ROLLBACK), then the same
checks after commit, all passed:

- exactly ONE `admin_update_restaurant` overload (the PGRST202 trap);
- `admin_update_restaurant_details`, `admin_set_restaurant_featured_manual`,
  `admin_restaurant_editor_list` present; both sync triggers present;
- `restaurants_own_brand_never_featured_chk` validated;
- `featured_manual` unreadable by `anon`, `authenticated` and PUBLIC; the six
  trigger-only definer functions unexecutable by every client role;
- non-admin callers of the new RPCs get `NOT_AUTHORIZED`; an admin setting
  `featured_manual=true` materializes `featured=true` and clearing it clears
  `featured`; the editor list returns 45 rows for an admin;
- rollback proof: after the rehearsal the column, RPCs and triggers were absent.

Live-client smoke, as the roles the clients actually use: the deployed admin
menu page's 22-column pinned read → 45 rows; a no-op save through the legacy
`admin_update_restaurant` → ok; the 1.1.0 storefront's pinned read as `anon` →
42 rows; `select *` on restaurants as `anon` → still `permission denied`
(unchanged posture — `authenticated` could already read only 39 of 49 columns
after migs 218/220, so no client that works today does `select *`). All four
deployed `select('*')` sites are on `orders`, `driver_cash_balance` and
`kyc_documents`, not `restaurants`.

Security advisors after apply: 251 → 246 lints. `anon_security_definer_function_executable`
21 → 17 and `authenticated_security_definer_function_executable` 135 → 134,
from revoking the four historic trigger-only helpers; the three new admin RPCs
appear as authenticated-executable, which is their intended shape (gate is
inside via `auth_role()`). No ERROR-level change.

**Immediate payoff, no redeploy needed:** the currently deployed editor's
"featured" toggle now routes through the compatibility path — a deliberate
change on a non-Gold row sets `featured_manual=true` and the trigger
materializes `featured=true` — so the empty home carousel can be fixed from
admin.sharmeats.online today.

Not yet verified: no restaurant has actually been featured through either
path yet; the 222 test file (`supabase/tests/222_…test.sql`) is a self-contained
fixture for the empty local scratch DB and was NOT run — it cannot run against
prod (it creates its own `restaurants` table and enum types).

Rollback (only if the deployed editor misbehaves; the column can stay):

```sql
drop trigger if exists restaurants_sync_featured_trg on public.restaurants;
drop trigger if exists restaurant_loyalty_sync_featured_trg on public.restaurant_loyalty;
drop function if exists public.restaurants_sync_featured();
drop function if exists public.restaurant_loyalty_sync_featured();
drop function if exists public.admin_restaurant_editor_list();
drop function if exists public.admin_set_restaurant_featured_manual(uuid, boolean);
drop function if exists public.admin_update_restaurant_details(uuid, text, text, public.food_cuisine_type[], text, text, text, public.zone_type, integer, integer, integer, integer, boolean, boolean, boolean, text, boolean);
```
`admin_update_restaurant` must NOT be dropped in a rollback — the live dashboard calls it.

## APPLIED 2026-08-30 — cash-only payment persistence guard (migration 221)

`221_enforce_server_payment_gate.sql` was applied directly over the production
pooler in one transaction (not through `db push`; the migration histories remain
intentionally divergent). Source SHA-256:
`d380b15c2e0f24404d1eefdb363852e10d637ae67a624cf0f6906457060520b7`.

Before commit, a fresh local schema/data backup completed and a live
`BEGIN ... ROLLBACK` rehearsal proved all of the following without leaving a
row change:

- all 27 production orders were `cash_on_delivery`;
- the new trigger rejected an attempted `payment_method = 'card'` update with
  `CARD_PAYMENTS_DISABLED`;
- the trigger function was `SECURITY DEFINER`, had
  `search_path=public, pg_temp`, and had no `PUBLIC`, `anon`,
  `authenticated`, or `service_role` EXECUTE grant.

The same structural and behavioural checks passed after commit. This guard is
the production cash-only authority: do not remove it merely to re-enable a UI
option. A future card rollout needs its own reviewed migration after gateway
intentions, webhook validation, settlement, and paid-order acceptance are live.

Rollback only as part of that reviewed rollout:

```sql
drop trigger if exists orders_reject_non_cod_payment_trg on public.orders;
drop function if exists public.orders_reject_non_cod_payment();
```

## APPLIED 2026-08-30 — negotiated commission-rate read boundary (migration 220)

`220_restrict_restaurant_commission_read.sql` was applied directly over the
production pooler in one transaction, followed by `NOTIFY pgrst, 'reload
schema'`. Source SHA-256:
`10e4769a1fb8671255744f9e7ff5a48dd4e0d108f52dab92afda3e7a16cd0389`.

The matching static admin dashboard was built from clean Git commit
`98ab36aa9a8c856ad2ea3076c98987f15d327984` and deployed to
`admin.sharmeats.online`. Verify that exact commit and `dirty: false` through
`/version.json`; an accepted Hostinger upload is not sufficient evidence on its
own.

The release changes the authority boundary, not just the dashboard query:

- `PUBLIC`, `anon`, and `authenticated` can no longer directly select
  `restaurants.commission_pct`;
- the exact `admin_onboarding_queue(text)` projection is the only client-facing
  path for onboarding rates, and is `SECURITY DEFINER` with
  `search_path=public, pg_temp`;
- the queue requires stored admin role, a live verified MFA factor, and an
  `aal2` JWT even while global migration `20260815044226` remains safely
  deferred;
- `founding_rate_report()` remains a separate `SECURITY DEFINER` pathway for
  its existing dashboard, so the rate expiry report is not broken by the column
  ACL.

The pre-commit `BEGIN ... ROLLBACK` rehearsal and post-commit proof both
confirmed the ACL/function shape, preserved authenticated access to
`onboarding_status`, and proved that a real existing admin simulated at `aal1`
is denied by `MFA_ENROLLMENT_REQUIRED`. PostgREST resolves the new RPC (an
anonymous request correctly returns 401 rather than a missing-function error).

**Operations gate:** production still has two admins and zero verified MFA
factors. They must enrol through `/security` before using `/onboarding`; do not
apply global migration `20260815044226_enforce_admin_mfa_authority.sql` until
both are enrolled and the documented lockout check passes.

Emergency compatibility rollback (only if the matching admin artifact cannot
be served):

```sql
drop function if exists public.admin_onboarding_queue(text);
grant select (commission_pct) on public.restaurants to authenticated;
notify pgrst, 'reload schema';
```

## APPLIED 2026-08-15 — the 2026-08-15 hardening tranche (6 migrations)

Applied individually via the Supabase MCP `apply_migration` tool (NOT `db push`,
which remains blocked — see below), each verified immediately after:

| Repo file | Ledger version | What it does |
|---|---|---|
| `20260815044240_explicit_data_api_grants.sql` | `20260815113318` | explicit Data API relation/verb allow-list |
| `20260815044234_enforce_order_modifier_invariants.sql` | `20260815113412` | `place_order` wrapper enforcing modifier rules |
| `20260815050843_restrict_customer_account_deletion.sql` | `20260815113512` | customer-only `anonymize_my_account` |
| `167_driver_photo_merchant_logo.sql` | `20260815114639` | **long-unapplied**; adds photo_url/logo_url + `avatars` bucket |
| `217_grant_avatar_upload_columns_after_167.sql` | `20260815114739` | repoints the avatar column grants after 167 |
| `20260815044230_repair_push_retry_state_machine.sql` | `20260815120607` | append-only push retry attempts |

Edge Functions deployed the same day: **`delete-account` v5**, **`expo-push` v18**
(with `--no-verify-jwt`; see `docs/DEPLOY-EXPO-PUSH.md` — a bare deploy resets it
to `true` and every DB→function push then 401s silently).

**Ordering that was load-bearing, and must be repeated on any other project:**
`expo-push` v18 had to be deployed BEFORE the push-retry migration. The
dispatcher posts `{mode:'retry'}`, which v17 rejected with `400 event required`;
applying first would have stalled every retry for 10 minutes per cron cycle.

**⚠️ The ledger versions above do NOT match the repo filenames.** `apply_migration`
stamps its own timestamp, so a later `db push` or a reconciliation script will
see these six files as unapplied and may try to replay them. Reconcile by NAME,
not version. All six are idempotent, but replaying the modifier/deletion ones
would attempt a second `ALTER FUNCTION ... SET SCHEMA` against an already-moved
function and fail.

**How to reconcile (when you choose to).** The safe repair is to tell the ledger
that the repo filenames are already applied, without re-running their SQL:

```bash
# One per file. --status applied ONLY stamps the ledger; it executes nothing.
supabase migration repair --status applied 20260815044240 --project-ref ilqpsebcfbaoaogimhud
supabase migration repair --status applied 20260815044234 --project-ref ilqpsebcfbaoaogimhud
supabase migration repair --status applied 20260815050843 --project-ref ilqpsebcfbaoaogimhud
supabase migration repair --status applied 20260815044230 --project-ref ilqpsebcfbaoaogimhud
supabase migration repair --status applied 167             --project-ref ilqpsebcfbaoaogimhud
supabase migration repair --status applied 217             --project-ref ilqpsebcfbaoaogimhud
```

Do NOT do this while the wider 122-vs-81 history mismatch below is unresolved:
stamping these six makes the tail look reconciled and makes `db push` feel safe
when it still is not. It is recorded here so the option is understood, not
because it is the next step. `scripts/staging-local-up.sh --plan-only` prints
the order production actually used, which is the practical substitute.

**NOT APPLIED — `20260815044226_enforce_admin_mfa_authority.sql`.** Production
has **zero verified MFA factors across two admin accounts**, and the migration
makes `auth_role()` return `admin` only with a verified factor AND `aal2`.
Applying it now locks both admins out with no in-app path back, because
enrolment sits behind the authority it enforces. Gate: enrol TOTP for both, con-
firm `select count(*) from auth.mfa_factors where status='verified'` returns 2,
apply, then rotate the admin password `docs/GO-LIVE.md` still marks as burned.

---

## Current release status

Database deployment is intentionally blocked.

On 2026-07-24, `scripts/check-linked-migration-history.mjs` found:

- 122 repository migrations absent from the linked migration ledger;
- 81 linked migrations absent from the repository ledger;
- no aligned migration entries.

Running `supabase db push` in this state could replay years of local SQL against
the live database. Do not use `db push`, `db reset`, or bulk `migration repair`
until the history is reconciled and rehearsed on a disposable staging restore.

The additive payment and KYC changes are ready in source and are exercised by:

```sh
./scripts/test-security-migrations.sh
```

**Exception — `122_referral_reward_crypto_fix.sql` is a standalone runtime
hotfix** with zero coupling to unshipped binaries: it repairs the four broken
SECURITY DEFINER functions (redeem_credit, redeem_points, review_kyc_document —
carried forward verbatim from 120 — plus reward_referrer_on_delivery, whose
swallowed gen_random_bytes failure had silently stopped referral-reward minting
since 2026-07-03). It may be applied to production ahead of the reconciliation
below; re-applying 120 later over it is a no-op. After applying, count referrals
stranded in `pending` with a delivered order (see the comment in 122) and decide
an owner-approved backfill.

**APPLIED — migration 144 went to production on 2026-07-27.** Adds
`admin_test_ops_alert()` (Package 01 §5): an admin-only, argument-less,
rate-limited RPC that fires one `[TEST]`-prefixed ops alert, so the Telegram
path can be proven without waiting for a real incident. `ops_alert` itself is
unchanged and still has no `authenticated` grant — this is a narrow doorway
beside it, not a widening of it.

Applied by direct `psql --single-transaction` over the pooler, **not**
`db push` (see the ledger divergence above). Validated first with a
`BEGIN … ROLLBACK` dry run against the real production schema running
`supabase/tests/144_admin_test_ops_alert.test.sql`; all six assertions passed
and rollback left zero residue (verified: 0 matching functions afterwards).

Post-apply verification: exactly 1 overload, `SECURITY DEFINER`,
`search_path=public, pg_temp`, `anon`/`PUBLIC` EXECUTE **false**,
`authenticated` **true**, and an unauthenticated call raises `AUTH_REQUIRED`
(SQLSTATE 23514). Types regenerated (one added line). Advisors went 157 → 158;
the single new finding is the expected
`authenticated_security_definer_function_executable` for this function, which
is the intended design — the in-body admin check is the gate, matching the 74
existing functions with the same shape.

Rollback: `drop function public.admin_test_ops_alert();` — nothing depends on
it and it writes no business state.

**APPLIED — migration 142 went to production on 2026-07-27.** Pins
`search_path` on `in_quiet_hours` (flagged `function_search_path_mutable` by
the advisor) and corrects it from IMMUTABLE to STABLE — it reads `now()`, so
IMMUTABLE would have licensed the planner to cache a stale hour, i.e. a
marketing push at 3am. It is called from `marketing_allowed()`, which is
SECURITY DEFINER, so an unpinned search_path there is a real class of hazard
even though no exploitable path existed (the body calls only built-ins).

**APPLIED — migration 141 went to production on 2026-07-27. CRITICAL.**
The public **anon key could TRUNCATE most of the database.** TRUNCATE ignores
row-level security, so the control this entire schema depends on gave no
protection, and the anon key ships inside every app binary. Verified against
production as the `anon` role in a rolled-back transaction — all of these
succeeded: `platform_settings` (60→0: COD caps, fee rules, ops webhook),
`order_status_events` (90→0), `push_tokens` (40→0), `loyalty_points_ledger`
(30→0), `order_financials` (9→0 — every commission record), `driver_earnings`
(9→0), `credit_ledger` (8→0 — customer wallets), `kyc_documents`.

`orders`, `users` and `addresses` resisted only because Postgres refuses to
truncate a table referenced by a foreign key — incidental, not a control
(`TRUNCATE … CASCADE` is the documented way around it, and leaf tables have no
such luck). Root cause is the same `ALTER DEFAULT PRIVILEGES` behind house
rule 5b. Fixed by revoking TRUNCATE/TRIGGER/REFERENCES from `anon` and
`authenticated` on every `public` table and from the `postgres` default
privileges. SELECT/INSERT/UPDATE/DELETE untouched — those are what RLS governs.
Post-apply: 12 probed tables all `BLOCKED 42501` with row counts intact, 5/5
apps typecheck, 195 tests green, harness 100% pass.

Two limits, both documented in the migration: the `supabase_admin`
default-ACL entry cannot be altered (`postgres` is not a superuser here and is
not a member of that role), and `spatial_ref_sys` is not ownable. **So house
rule 5b still applies to every new table** — the default alone is not enough.

Related check performed at the same time: client-writable "authority" columns
(`kyc_documents.status`, `order_refunds.status`, `zones.is_active`, …) were
probed as a real customer and all affected **0 rows** — RLS blocks them, so
those grants are inert. That is the distinction that made TRUNCATE dangerous
and these harmless: TRUNCATE bypasses RLS, UPDATE does not.

**APPLIED — migrations 139 + 140 went to production on 2026-07-27.** Saved
dishes. `favorite_items` (owner-RLS, composite FK to `menu_items(id,
restaurant_id)` so the denormalised restaurant id cannot drift, cascading on
both user and item delete so account deletion needs no new code) plus
`my_favorite_items()` and a Saved screen.

⚠️ **Two security findings surfaced while building it, both fixed here.**

1. **Every new `public` table is created with full client privileges.**
   `pg_default_acl` shows `ALTER DEFAULT PRIVILEGES` granting `arwdDxtm` to
   `anon` and `authenticated` on every new table, from both the `postgres` and
   `supabase_admin` grantors. *Not granting* a privilege is therefore a no-op —
   it must be explicitly REVOKED. This is house rule 3's function trap applied
   to tables, and it is now a house rule in its own right: **every
   `create table` in `public` must be followed by `revoke all ... from public,
   anon, authenticated` before its real grants.**
2. **TRUNCATE bypasses RLS**, so "RLS enabled, no policies" does NOT protect a
   table from being emptied. Two existing tables were reachable this way and
   were verified exploitable with the anon role against production (rolled
   back): `order_financials_failures` (mig 135 — the unbilled-revenue repair
   queue, i.e. the evidence that an order was delivered but never billed) and
   `push_campaigns` (mig 078). Both are now revoked from all client roles; the
   admin campaign history still works because `recent_push_campaigns` is
   SECURITY DEFINER (asserted, not assumed).

**140 fixes a defect in 139 caught by end-to-end testing.** `my_favorite_items`
was SECURITY INVOKER, but it joins `menu_items` and `restaurants`, whose RLS
(`menu_items_read`: `is_available = true OR …`) hides unavailable items from
customers. So a saved dish VANISHED from the Saved screen the moment it sold
out — the exact behaviour 139's header promised would never happen. It is now
SECURITY DEFINER with the scope pinned to `auth.uid()` inside the body and no
arguments, so it cannot return another user's saves (asserted). Verified in
production: sold-out saved dish returns 1 row where it returned 0 before.

**APPLIED — migration 138 went to production on 2026-07-27.** Notification
consent. The customer settings screen showed two toggles that were static
`<View>`s — no handler, no persistence, and no table to persist into — while
`send_push_campaign` pushed to every customer with a token. The UI rendered
"Promotions" in the OFF style, so it read as a working opt-out that did
nothing. `notification_prefs` (owner-RLS, written only through
`set_notification_prefs()`) now holds transactional/marketing switches, quiet
hours, and consent provenance. **Marketing is opt-IN**: the 40 pre-existing
token holders never consented, and defaulting them ON would manufacture
consent. Enforcement is server-side — every segment in `send_push_campaign`
is filtered through `marketing_allowed()`, and `push_campaigns.suppressed_count`
records how many the gate removed so a shrinking audience reads as consent
working rather than a broken segment. Quiet hours suppress marketing only; a
transactional push is never delayed.

Verified end-to-end against production (rolled back): with one customer opted
in and one explicitly opted out, a real `send_push_campaign('all')` targeted
**1 recipient and suppressed 38** — reconciling exactly against the 39
customer token-holders (the 40th token belongs to a non-customer role).

⚠️ **Process lesson — assertions that write are not free.** The apply run's
assert block called the real `set_notification_prefs(p_marketing := true)`,
and because the apply commits (unlike the dry run), it left a genuine consent
row in production for a real user who never opted in. It was caught by an
end-to-end count that did not match, then deleted (`prefs_rows_left = 0`
confirmed). **Assertions that mutate consent, money, or any audited state must
run in the dry-run transaction ONLY, never in the committed apply** — assert
structure and ACLs at apply time, behaviour at dry-run time.

**APPLIED — migration 137 + expo-push v14 went to production on 2026-07-27.**
Marketing campaigns had never delivered a single push: `send_push_campaign`
sent `orderId: ''` and the edge function rejected every such request with 400,
while the campaign row — inserted *before* the fire-and-forget `net.http_post`
— displayed as "sent". The same required-`orderId` check made two other
senders smuggle non-order ids into the field, so `credit_issued` (no order)
deep-linked to `/order/<userId>` and `referral_rewarded` to the referred
friend's order. Fix: `orderId` is now optional and an explicit `route` carries
the destination (`/rewards` for both), with orderId-based routing retained as
the fallback so **already-installed binaries and old senders are unaffected**.
`push_campaigns` gained `delivery_status`/`delivery_detail`/`net_request_id`,
settled from `net._http_response` by `reconcile_push_campaigns()` on a
5-minute cron — a campaign can no longer read as successful when it failed,
and unconfirmable sends (pg_net prunes responses after ~6h) settle to `failed`
rather than sitting on "dispatched" forever. The one historical campaign was
reclassified to `failed` with an explanatory detail.

Verified against production, not inferred: the exact payload that returned
`400 event + orderId required` now returns **`200 ok (no tokens)`**
(`net._http_response` id 9154), and a dispatched campaign bound to that
request settled to `delivered` when the reconciler ran. Deploy order matters
— the migration is inert until the function is deployed; deploy the function
first or in the same window. **Ordering note:** this was authored as `136`
and renumbered to `137` because the parallel session had already taken `136`.

**APPLIED — migration 136 went to production on 2026-07-27.** The existing
single `merchant_staff` row remained `owner`; no production roles required
normalization or backfill. The role is now load-bearing: `owner` and `manager`
can change prices, menu structure and storefront state, while `staff` can only
change `menu_items.is_available` and `sort_order`. A column allow-list protects
SKU, barcode, unit, prescription gating, timestamps and future columns from
staff writes; restaurant payout and `is_open` changes fail loudly rather than
optimistically appearing to succeed. Pre-apply checks found no invalid roles or
restaurants lacking a manager-tier member. Verified by a live BEGIN/ROLLBACK,
then committed with post-apply function/trigger checks; the 40-case Postgres
privilege matrix is included in `scripts/test-security-migrations.sh`.
Pre-apply backup: `~/sharmeats-backups/20260727T015446Z`.

**APPLIED — migration 135 went to production on 2026-07-27** (numbering gap:
134 intentionally skipped, like the 064 precedent). Validated with a
BEGIN…ROLLBACK dry run on the live schema whose functional assert proved the
placement stamp (a test order picked up the live 12.00 rate, then rolled
back), then applied with COMMIT via psql over the pooler; the pre-apply
`snapshot_order_financials` body was preserved in `__pre_mig126_129_snapshot`
(now 13 rows). Fixes three billing defects in the delivered-transition
trigger: commission is now frozen at placement
(`orders.commission_pct_snapshot`; pre-135/in-flight orders fall back to the
live rate — old behaviour, no restatement), a NULL rate now falls back to the
standard 15% (was the founding 12%), and the blanket exception swallow is
replaced by per-path handlers, the `order_financials_failures` repair queue,
and `ops_alert`. Any unresolved row in `order_financials_failures` is
unbilled revenue — check it in the weekly digest. Advisors post-apply: no new
findings (`order_financials_failures` INFO rls_enabled_no_policy is by
design — deny-all, definer-written).

**APPLIED — migrations 130–133 went to production on 2026-07-27** (same
md5-guarded protocol as 126–129 below; dry-run asserts exercised the real
`admin_issue_credit`, the whitespace-reference guard, the price bounds and the
watchdog on the live schema before commit; pre-apply bodies of the two
replaced functions added to `__pre_mig126_129_snapshot`, now 12 rows).

**APPLIED — migrations 126–129 went to production on 2026-07-27** via the
same standalone route as 122 (each additive, idempotent, no binary coupling),
executed over the Supabase MCP with an md5-guarded protocol: each migration's
bytes were dollar-quoted into a DO block that verified `md5(src)` against the
repo file's hash server-side BEFORE `EXECUTE`, dry-run first
(BEGIN…ROLLBACK with asserts calling the real functions), then applied
(…COMMIT). The dry run caught one real ordering bug pre-apply (the kitchens
RLS policy referenced `restaurants.kitchen_id` before the column existed —
invisible to the shim suite). Post-apply: 15 functions with zero duplicate
overloads, all 11 crons active, zone guard live (Cairo pin → no zone),
ranking_integrity_audit clean, security advisors show no new findings (one
missed trigger-function EXECUTE revoke was caught by the advisor and fixed
in-place + in the file).

**Rollback artifact:** `public.__pre_mig126_129_snapshot` (12 rows) holds the
exact pre-apply `pg_get_functiondef` + ACL of every replaced function —
created in the same transaction as the apply, because the off-site backup
script was blocked at the time. Drop the table after the ledger
reconciliation.

**RESOLVED 2026-07-27 — first verified off-site backup taken**
(`~/sharmeats-backups/20260727T010726Z`, git 32b54f3): all 79 tables across
public/auth/storage matched live prod row-for-row (6,855 rows, incl.
`kitchens`; the only delta is `spatial_ref_sys`, extension-owned and
intentionally excluded by pg_dump). Schema dump carries 81 policies, 126
functions, 31 triggers. The Keychain item `sharmeats-db-password` is live and
the launchd daily run can now succeed. Restore note: the data step needs
`psql -c 'set session_replication_role = replica' -f data.sql` — circular FKs
(users↔addresses, users↔payment_methods) fail a naive load. Connection facts
that cost five failed attempts: the project region is **eu-west-1** (the
Management API is authoritative; README used to claim eu-central-1) and the
pooler port is **6543** — see the comments in `scripts/backup-prod.sh`.
Still on the owner: copy the backup off this machine, and export the `kyc`
Storage bucket separately once documents exist (currently zero objects).

Re-verification at any time: paste `supabase/tests/126_129_dryrun_prod.sql`
into the Dashboard SQL editor and Run — it BEGINs, re-applies (no-op),
asserts, ROLLBACKs; success = the `DRY RUN COMPLETE` row.

Seeding the kitchen (owner, when brand data is real):
`admin_upsert_kitchen(...)` then
`admin_set_merchant_type(id, 'own_brand', kitchen_id)` per brand. Zone id for
Mercato: confirm against `select id from zones` (likely `hadaba`;
`naama_bay` does not exist).

The shim harness (`scripts/test-security-migrations.sh`) validates the logic in
CI; step 2 validates the actual SQL against the actual schema. Keep both — the
shim suite alone demonstrably missed a real crash (2026-07-27 review).

## Old-binary compatibility windows (accepted, close as binaries roll out)

Applying 120 + `20260724120946` before the SDK-57 binaries reach devices opens
three bounded windows for OLD field binaries: (1) KYC re-submission via
`upsert: true` fails once `kyc_update_own` is dropped (fresh first uploads still
work if they match the typed-path regex; legacy-format paths are rejected by the
new insert policy); (2) KYC uploads over 5 MiB or non-JPEG/PNG/WebP are rejected
by the new bucket constraints; (3) on shared devices, the old direct push-token
upsert can hit the new unique(token) index and fail silently. All are
onboarding/edge flows, acceptable during the release window — do not widen
policies to avoid them.

## Backups (there are none from Supabase — read this)

Verified against the Management API on 2026-07-25: the project is on the
**Free plan**, so it has **no managed backups at all** — `pitr_enabled: false`
and zero daily snapshots. `walg_enabled: true` is internal infrastructure and is
**not** an operator-restorable backup. Nothing automatic protects this database.

Until the plan is upgraded, off-site logical dumps are the only protection:

**One-time setup** (store the password in the Keychain so backups can run
unattended — it never touches a plaintext file, the plist, or `ps` output):

```sh
security add-generic-password -a "$USER" -s 'sharmeats-db-password' -w 'YOUR-DB-PASSWORD'
./scripts/backup-prod.sh                     # verify it works → ~/sharmeats-backups/<UTC stamp>/
```

**Schedule it daily** (03:00; catches up after sleep rather than skipping):

```sh
cp scripts/com.sharmeats.backup.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.sharmeats.backup.plist
launchctl start com.sharmeats.backup     # run once now, don't wait for 03:00
tail -20 ~/sharmeats-backups/backup.log  # confirm it succeeded
```

**Get it off the laptop** (the step this runbook used to leave as prose, which
is why it never happened). Attach the external drive, find its mount point with
`ls /Volumes`, then add `MIRROR_DIR` to the plist's `EnvironmentVariables` —
the commented block in `scripts/com.sharmeats.backup.plist` shows exactly where:

```xml
<key>MIRROR_DIR</key>
<string>/Volumes/YOUR_DRIVE_NAME/sharmeats-backups</string>
```

Then reload the agent. Every backup is copied there after it verifies, and the
copy is byte-compared against the original — a failing or full drive can accept
a write and still return success, so `cp`'s exit code is not evidence.

It MIRRORS rather than relocates: the laptop copy stays authoritative and
either copy alone is a complete restore point. Pointing `BACKUP_DIR` at the
drive instead would mean an unplugged drive is no backup at all.

An unplugged drive warns and does **not** fail the dump — conflating "the SSD
is out" with "the dump failed" would devalue the exit code that catches a real
failure. Persistent absence surfaces through the freshness check instead:

```sh
MIRROR_DIR=/Volumes/YOUR_DRIVE_NAME/sharmeats-backups ./scripts/check-backup-freshness.sh
```

An ad-hoc run without the Keychain item still works via
`export SUPABASE_DB_PASSWORD='...'`.

The script dumps roles + schema + data, writes a MANIFEST, refuses to silently
produce a truncated dump, keeps the newest 14 runs, and writes 0600 into a 0700
directory. Output is gitignored — the dumps contain every customer row.

Two things the script cannot do for you:

- **Copy the backup off this machine.** A backup stored only on the laptop that
  could die with it is not a backup.
- **Back up Storage.** The `kyc` bucket holds merchant/driver identity documents
  and a database dump does not contain the files. Export it separately.

**A backup you have never restored is an assumption, not a backup.** Rehearse a
restore with `scripts/restore-backup.sh <backup-dir>` and confirm row counts.
Follow the [cluster role recovery procedure](RESTORE-DRILL.md#cluster-role-recovery)
for a password-free rehearsal on a fresh local cluster.

> **First drill PASSED 2026-07-27** — backup `20260727T030334Z` restored into a
> local scratch database and verified: 43 restaurants, 1,038 menu items, 109
> users, 23 orders. Report: `~/sharmeats-drills/drill-20260727T194820Z.txt`.
> Procedure, cadence and what the first drill exposed (three bugs in the
> *verifier*, none in the backup) are in [`RESTORE-DRILL.md`](RESTORE-DRILL.md).
>
> Still open: the drill used a laptop-local backup, so recovery from an
> independent off-machine copy remains unproven.

Upgrading to Pro is what actually fixes this: it turns on daily backups and
makes PITR available, and it is the prerequisite for the "enable a recoverable
backup/PITR plan" gate below.

## Mandatory gates

1. Freeze production DDL and keep `CARD_PAYMENTS_ENABLED=false`.
2. Enable a recoverable database backup/PITR plan and test a restore. A schema
   dump alone is not a customer-data backup. **Status: NOT satisfied — free plan,
   no managed backups. `scripts/backup-prod.sh` is the interim mitigation.**
3. Save a schema-only production snapshot outside the public repository:

   ```sh
   umask 077
   supabase db dump --linked --schema public,storage \
     --file /secure/location/sharmeats-production-schema.sql
   ```

4. Capture the mismatch report:

   ```sh
   supabase migration list --linked --output-format json \
     > /secure/location/sharmeats-production-migrations.json
   ./scripts/check-linked-migration-history.mjs
   ```

5. Restore production into an isolated staging project. Map every remote ledger
   version to the exact SQL that produced the current schema. Do not mark a
   migration applied merely because its filename looks similar.
6. Rehearse the reconciled history and both new security migrations on the
   staging restore. Run app tests, Edge Function tests, and the Maestro smoke
   suite against staging.
7. Schedule a maintenance window. Re-run the read-only preflight queries below,
   review locks/table size, take a fresh backup, and apply only the reviewed SQL.
8. Deploy in this order:

   - database security migrations (120, 121, `20260724120946`; the 122 hotfix
     may already be live — re-applying 120 over it is a no-op);
   - Paymob Edge Functions with secrets configured;
   - native driver/restaurant/customer store builds;
   - compatible OTA JavaScript only after the matching runtime is installed.

9. Keep card payments disabled until a sandbox order proves intention creation,
   signed webhook settlement, replay handling, and full-refund reconciliation.
10. Monitor database errors, Edge Function errors, payment attempts, refund
    attempts, and crash-free sessions. Prepare an explicit rollback/disable
    decision before starting.

## Read-only production preflight

Run these queries before applying `121_payment_integrity.sql`. Every query must
return zero rows:

```sql
select paymob_txn_id, count(*)
from public.orders
where paymob_txn_id is not null
group by paymob_txn_id
having count(*) > 1;

select order_id, count(*)
from public.order_refunds
where status in ('requested', 'succeeded')
group by order_id
having count(*) > 1;

select provider_ref, count(*)
from public.order_refunds
where provider_ref is not null and provider_ref <> ''
group by provider_ref
having count(*) > 1;
```

After applying `20260724120946_kyc_upload_hardening.sql`, audit the legacy rows
left intentionally unvalidated:

```sql
select id, subject_type, doc_type, storage_path
from public.kyc_documents
where not (
  (
    subject_type = 'driver'
    and doc_type in ('national_id', 'driving_license', 'vehicle_reg')
    and storage_path ~
      ('/driver-' || doc_type || '-[0-9]+\.(jpg|png|webp)$')
  )
  or
  (
    subject_type = 'restaurant'
    and doc_type in ('commercial_reg', 'tax_card', 'food_license')
    and storage_path ~
      ('/restaurant-' || doc_type || '-[0-9]+\.(jpg|png|webp)$')
  )
);
```

Review and remediate every result before a later migration runs:

```sql
alter table public.kyc_documents
  validate constraint kyc_documents_subject_doc_type_check;
```

## Mobile release gate

The driver background-location implementation adds native permissions and a
foreground service. It cannot be delivered safely as JavaScript-only OTA to an
older store binary. Build, review, and install a new binary first. Confirm:

- the location disclosure is visible before pickup;
- foreground and background permissions behave correctly after denial;
- tracking resumes after app backgrounding and device restart scenarios;
- tracking stops on delivery, offline, and sign-out;
- iOS and Android store privacy declarations match actual collection;
- the authenticated Maestro flows pass against staging on both platforms.
