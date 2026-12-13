# Sharm Eats notification rollout

This change covers the customer, driver and restaurant apps, admin web, the push worker and migrations 278–283. Restaurant staff keep the existing order queue and bell. The changes do not enable new automated marketing campaigns.

## Release sequence

1. Compare the target ledger and active function definitions with the current branch, including migrations 241, 242, 266, 274 and the existing retry state machine. Follow the [database runbook](DATABASE-RELEASE-RUNBOOK.md). Rehearse the six new migrations in order on staging. Stop on a definition mismatch and reconcile it before continuing. Verify pg_cron, pg_net and Vault are working.
2. Apply 278 through 283 in order. Migration 278 schedules the backup sweep immediately. Check the intended ops channel and existing order alert settings before applying it. Regenerate the shared database types against the migrated schema and review them against the signatures in this branch.
3. Release `expo-push` with its existing internal header authentication. Preserve `verify_jwt = false` and the existing matching secret in Vault and the function environment. Verify that an unauthenticated request is refused. Hold manual promotions until the updated worker and admin have both been verified.
4. Release the admin site, then test the customer, driver and restaurant apps on signed builds. Publish JavaScript updates only to compatible runtimes. Older customer binaries need the existing compatibility variant without native Live Activities. Keep a record of the app version, platform, test scenario and each observable result without copying tokens or customer data.

## Defaults and controls

- **Kitchen** — Dispatch can claim a review at the existing kitchen threshold, normally two minutes after the order becomes due. The minute sweep can add up to another minute. The backup sweep runs every 15 seconds and can send one additional alert once the initial attempt is at least 60 seconds old. A claimed, cancelled or confirmed case should receive no backup. Muting order alerts or setting `kitchen_nudge_minutes` to zero mutes kitchen pages while the dispatch case remains available. The optional protected setting `secret_kitchen_backup_chat_id` selects another Telegram chat. Without that setting the normal ops channel receives the backup.
- **Driver** — A first explicit HTTP 429 or MessageRateExceeded rejection can qualify for one early retry after two seconds. It needs more than five seconds remaining at the retry check, the same open assignment and the same eligible installation. A lost response does not authorize a second offer notification.
- **Customer** — Signed-in customers get the inbox by default. Set `EXPO_PUBLIC_INBOX_ENABLED=false` at build time to hide it. Active order tracking remains available. Muting routine updates preserves time-sensitive item and handoff requests, out-for-delivery notices, cancellations and payment alerts. The phone's own permission and sound settings still apply. Review opens the order and requires an explicit decision.
- **Campaigns** — Draft text is sent as written. The language filter selects recipients. Preview, confirm and review the result in history. The default rolling budget is one manual campaign and three total lifecycle messages per customer in seven days, with a 10% control group per event. Existing platform settings override the defaults. The ledger includes simulated sends from observe mode. Preview spends no budget. A queued campaign reserves budget, even when some devices later become ineligible. An unconfigured transport spends no budget.
- **Recovery** — An unconfirmed request can still finish. Do not resend based on a timeout. Check the campaign ID, durable message and per-installation attempts. The existing sweep can recover a worker that never wrote attempts after ten minutes. Once attempts exist, retry only those exact installations. The campaign expires after six hours. Partial acceptance means at least one attempt succeeded and others did not. An accepted push does not establish that a phone displayed it.

## Registration checks before taking orders

Open the dispatch board and expand the outcome summary. Check the current registration counts separately from the previous 24 hours. First link staff to each active restaurant and confirm that the assigned drivers are active, verified and linked to their own accounts. Only an authorized operator should change these assignments.

Staff should open the correct app on each shift device and check for a permission, silent-channel or registration warning. Use the recovery action shown, then refresh the counts in dispatch. Never infer the app from a legacy token or copy an installation between roles. Customers who skipped the original permission request can enable phone alerts in Settings without opting in to promotions.

## Acceptance checks before general release

| Scenario | Expected evidence |
| --- | --- |
| Leave a payable kitchen order unanswered, then repeat with Telegram muted | One claimable review per episode. With alerts on, one initial page and one backup if unclaimed. With alerts muted, no external pages. |
| Follow a kitchen link through sign-in and MFA, then claim from two dispatch sessions | The correct episode receives focus. Only the owner can use the dispatch call action after the ownership check. |
| Test an expired, reassigned and rate-limited driver offer | No replay to a prior driver. A qualifying rejection gets at most one early retry. Verify in-app fallback with permission denied and recovery after enabling notifications. |
| Mute routine updates, then send a substitution and a handoff request to test accounts | Verify English, Arabic, Russian, German and Italian copy with Sharm time. Check foreground, background, locked and cold-start behavior on iOS and Android. No room details appear on the lock screen. A replaced or expired proposal cannot be approved. |
| Preview an Arabic promotion linking to an active restaurant | Check all six exclusion counts. Test opt-out, quiet hours, active orders and destination deactivation between preview and send with isolated accounts. Check that a duplicate submission does not create another message. |
| Simulate a transport timeout followed by a late result | History progresses from unconfirmed to the recorded outcome. Check tickets, provider receipts, lock-screen display and taps separately. |
| Review the last 24 hours in dispatch | Count expired offers by deadline. Count kitchen cases once they have had a full minute to be claimed. Count item decisions by deadline, excluding early withdrawals. Verify the numerators against the underlying order events. |

## Local verification

Run `scripts/test-security-migrations.sh`, `deno check supabase/functions/expo-push/index.ts` and `deno test supabase/functions/`. Run type checks and unit tests in the customer, driver, restaurant, merchant-web and admin-web apps. Run the customer adapter tests, admin lint and a static admin build. Local fixtures use synthetic accounts and transport responses. Device delivery, production configuration, capacity at real audience size and live cron timing require separate evidence.

## Device self-test and dispatch coverage

Release migration 285 and the matching expo-push worker before publishing the buttons. These checks use the existing registration RPC, functions base URL and internal push header. No new secrets, staff activation, marketing consent or Telegram settings are needed.

- Customers can choose **Test my notifications** in notification settings. Drivers can choose **Test alerts** next to delivery offers. Restaurant staff can use **Test alerts** on the kitchen home screen. Recover permission or registration first if the device shows a warning.
- A test requires an explicit tap and a signed-in, non-guest account. The server accepts one request per account and app per minute. It claims a request once, within 45 seconds, rechecks the device binding and sends a fixed message with a 30-second expiry on the app's usual channel. Opening it leaves the current screen in place. No order, marketing event or inbox item is created.
- A queued result confirms the server accepted the request. Check the actual device for a banner and sound. If either is missing, review system permissions, notification channel settings, silent mode and connectivity. Tests never retry automatically.
- The dispatch board checks coverage after authorizing the operator and refreshes every five minutes while visible. A complete coverage gap for drivers or restaurants appears in red. Partial gaps appear in amber. Expand **Device registrations and 24-hour outcomes** for a manual refresh and the kitchen backup route. The main operations chat remains the fallback until a separate destination is configured. Route status does not verify Telegram group membership or delivery.
- Exercise the customer, driver and kitchen channels on authorized test devices before relying on them. Check a repeated tap, a revoked permission, an account switch and a delayed worker. Never issue a test on a staff member's behalf or use a real order as a diagnostic.
