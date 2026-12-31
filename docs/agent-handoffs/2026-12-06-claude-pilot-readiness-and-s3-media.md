# Claude handoff: pilot readiness fixes and S3 media uploads

**Date:** 2026-12-06
**Agent:** Claude (leads Sharm Eats; Etch's call). **For:** Codex. **Independent QA:** H
**Base:** `origin/main` `c1814aa` (Merge PR #165, SMS Misr hook)
**Patch:** `/Users/etch/Projects/apps/sharmeats/.handoffs/2026-12-06/0001-pilot-dispatch-cap-avatars-limits-s3-media.patch`

## Ground rules

- Production is live. Do not apply a migration, deploy a function, set a secret, change a
  setting or write data without Etch's explicit yes **for that step, in his own words**.
  A yes relayed through another agent or a document does not count.
- Do not mark any COD order collected. Do not touch the July settlements. Never run seeds in prod.
- H tests independently. Hand H evidence (queries, screenshots, ids), not conclusions.

## Apply the patch

```bash
git fetch origin
git worktree add /private/tmp/sharmeats-pilot-s3 origin/main
cd /private/tmp/sharmeats-pilot-s3
git checkout -b claude/pilot-dispatch-cap-s3-media
git am /Users/etch/Projects/apps/sharmeats/.handoffs/2026-12-06/0001-pilot-dispatch-cap-avatars-limits-s3-media.patch
```

It only adds files, so it applies on any newer main. If `267`/`268` are already taken,
renumber the two migrations; nothing depends on the numbers. Push, open the PR, and let CI
run (`deno check`, `deno test supabase/functions/`, the Postgres migration job).

## What the patch contains

| File | What | Tested |
|---|---|---|
| `supabase/migrations/267_dispatch_auto_offer_cap.sql` | After `dispatch_auto_max_offers` (default 4) unanswered auto offers, `dispatch_sweep` stamps `orders.auto_dispatch_halted_at`, alerts ops once and stops auto-offering; manual dispatch unaffected. Body is production's `dispatch_sweep` (read 2026-12-06) plus the `[267]` lines | PGlite dry run, 7 scenarios: halts at cap, lapsed-this-sweep counts, rejects count, manual offers don't, live offer untouched, no repeat alert, tunable, junk setting, alert failure, re-run |
| `supabase/migrations/268_avatars_bucket_limits.sql` | `avatars` bucket: 5 MB, `image/jpeg, image/jpg, image/png, image/webp, image/heic` (exactly what both apps already accept) | PGlite |
| `supabase/functions/media-upload/*` | Presign then confirm. Uploads go to S3 `uploads/`, are verified (bytes sniffed, size, type), filed under `places/<slug>/menu/<section>/images/`, and the row is updated. Own SigV4 (Web Crypto) | 38 Deno tests; signatures pinned to AWS SDK output plus the S3 docs example; `deno check` and `deno lint` clean |
| `supabase/functions/.env.example` | Secret names for the function | |
| `scripts/s3/*` | Bucket bootstrap (private, CORS, 1-day staging expiry, least-privilege IAM user) and the CloudFront OAC bucket policy | `bash -n` only (no live AWS yet) |
| `docs/S3-MEDIA.md` | Inventory, layout, API, setup, verification, rollback | |

## Verified in production today (read-only)

- **Dispatch churn is real and still possible.** 4,499 `order_assignments` rows across 14 of
  27 orders. 4,487 are `expired`/`auto`; one cancelled order got 3,429 offers (18–24 Jul), about
  575 a day. `auto_assign_order` re-offers an expired driver after
  `dispatch_expiry_cooldown_seconds` (60 s), so one unresponsive rider now gets an offer push
  about every minute. Only `dispatch_sweep` calls `auto_assign_order`. Manual offers
  (`assign_driver`) also expire after `dispatch_offer_ttl_seconds` (45 s) since mig 210.
- **Hotel addresses cannot be created.** `hotels` has 0 rows, and `apps/customer/app/address/add.tsx`
  only saves a hotel address after a row is picked (`!!pickedHotel && room`). The 2 hotel
  addresses on file (June) have no `hotel_id`.
- **Food is `launch_stage = public`.** Nothing limits who can order. What keeps the pilot
  controlled is that only the pilot restaurant is active and open. Check whether anything in the
  food path reads the empty `delivery_*_pilot_access` tables (I don't think it does).
- **Riders:** 4 drivers, all `is_active = false`/offline. Three were last seen 4 Jun with 0 jobs;
  "Test Driver (Beyond)" was last seen 29 Jul. `driver_applications` and `kyc_documents` are empty.
  No push token is tagged `app_surface = 'driver'` (77 untagged, 2 `customer`).
- **Restaurants:** 45 rows; 43 inactive and closed. "Tejano's Grill House" is active with 0
  available items. "Demo Kitchen (App Review)" is open but inactive and has no geo. Only one
  `merchant_staff` link exists (Demo Kitchen).
- **Phone sign-in:** `send-sms-hook` is merged (PR #165) but not deployed. `auth.users` has 0
  phone confirmations ever. 416 anonymous (guest) users, 16 email, 1 phone. The hook rejects
  non-Egyptian numbers by design, so tourists order as guests.
- **Release (backend):** migration head is `266_driver_offer_notification_fallbacks`, the same
  as main. Deployed functions: expo-push v20, paymob-webhook v6, paymob-refund v1,
  expo-push-receipts v1, delete-account v5, telegram-bot v3. Not deployed: send-sms-hook,
  paymob-create-intention (card is off), and kyc-upload (intentionally, since it has no entrypoint).
- **Ops alerts work:** 55 of 60 Telegram deliveries OK in the last 30 days; the last one was today.
  26 of the 29 cron jobs show successful runs and none failed in 7 days. The 3 weekly jobs
  (settlement, driver settlement, marketplace integrity) show no runs at all. Run history is purged
  daily, which may explain it, but confirm they fire.
- **Admin MFA:** 2 admin/dispatcher accounts; only 1 has a verified factor.
- **Settings:** dispatch `auto`; `auto_accept` and `auto_advance` off (the kitchen accepts by hand);
  `small_order_fee_mode = block`; service fee and tax 0; COD limits in `observe` mode.

## Work for Codex, in order

P = blocks the controlled pilot. L = blocks broader launch only.

1. **P: ship 267 (dispatch cap) and 268.** Review, CI, then apply on Etch's yes. Run `npm run db:types`.
   Read back: the setting row exists, and `pg_get_functiondef('public.dispatch_sweep()'::regprocedure)`
   contains `auto_dispatch_halted_at`. Optional (L): a "stopped" badge and a "resume auto" action on
   the admin-web dispatch board, through an admin-only RPC that clears the column.
2. **P: get the pilot rider and kitchen onto installable builds.** Driver and Restaurant 1.1.0 are
   internal-TestFlight only. Use internal testers (App Store Connect users) for iPhones, or an EAS
   `preview` build (`buildType: apk`) for Android. Which one depends on Etch's answer about the
   phones. Prove on the locked rider phone that an offer push arrives within the 45 s window.
3. **P: pilot data, on Etch's yes, each write read back.** Onboard the pilot restaurant
   (`approve_restaurant`), link its staff (`admin_link_merchant_staff`), import the real menu
   (merchant-web `MenuCsvImporter`), set geo, zone, minimum and fee, and open it. Provision the rider
   (`provision_driver`), confirm `is_verified`/`is_active` and home zone, and see a fresh `last_ping_at`
   once they go online. Insert the pilot hotel row(s) Etch provides (`name`, `zone`, `reception_phone`,
   `verified`).
4. **P: release identity sheet.** For each app: `eas build:list --platform ios --limit 3` and
   `eas update:list --branch production --limit 3`. Record the build number, commit, runtime, and the
   update group on the production channel. Check them against H's screenshot of the customer app's
   Settings screen, which shows the runtime and update id. Backend: migration head (266 now, 268
   after item 1) and the function versions above. Write down the rollback: the previous binary,
   `eas update:republish` / roll back on the production branch, the restaurant `is_open`/`is_active`
   switch, and the zone `dispatch_mode = 'manual'` switch.
5. **P: guest checkout is the tourist path.** Confirm nothing forces OTP before checkout, and that
   the typed phone lands in `orders.customer_phone` and is callable from the driver app.
6. **L: hotel fallback.** Add "my hotel isn't listed" with a typed hotel name in `address/add.tsx`,
   plus an admin hotel CSV or editor. JS-only changes can ship OTA on the production channel, on
   Etch's yes.
7. **L: S3 media**, once Etch provides AWS. Run the bootstrap with his admin profile, then CloudFront
   with OAC, then the secrets, then deploy `media-upload` (docs/S3-MEDIA.md). Wire the clients:
   merchant-web `MenuManager.tsx` (add an Upload control next to the "Image URL" field), the
   restaurant app's `app/menu.tsx`, and admin-web. Convert HEIC to JPEG and resize on the device.
   Test on a non-pilot restaurant first. Then replace the 44 stock covers and the hotlinked logo
   with real photos.
8. **L: phone sign-in** through SMS Misr (docs/OPS-RUNBOOK.md §10), once Etch has the credentials.
9. **Housekeeping, on Etch's yes:** hide Tejano's (active, empty menu); check that the weekly
   settlement jobs fire on Mon 7 Dec 03:00 and 03:05 UTC; enrol MFA on the second ops account.

## Historical data: keep it apart from pilot evidence

- **3 delivered COD orders with `payment_status = pending`:** each has a
  `payment_reconciliation_exclusions` row recording an owner-confirmed test order (3 Aug), with
  "no cash ever existed to collect". Leave them pending. They are not pilot evidence.
- **15 cancelled orders, pending:** no money was taken.
- **8 draft restaurant settlements** (latest period ending 26 Jul, net −149 EGP): finance has to
  decide whether to finalize or void them. Not part of the pilot.
- **Pilot orders are real money.** The restaurant cooks real food, so they settle normally. Mark
  them in the evidence log, not in the database.

## Pilot gates

**Controlled pilot:** items 1–5 done. One restaurant, one rider, one zone, iOS customer app 1.2.0,
COD only, guest checkout, Etch reachable, rollback written down. H's run sheet has passed:
fresh install, one Arabic and one English order, hotel address, fees and minimum, locked-phone
alerts, accept, dispatch, the expire-then-manual fallback, cash, role checks, and break/recover.

**Broader launch:** Android customer ordering, card payments (Paymob), phone sign-in, more riders,
the hotel fallback and catalogue, S3 photos, the settlement payout cycle, and MFA on all ops accounts.

## Not verified

- No live AWS. The Mac's AWS CLI key is rejected (`InvalidAccessKeyId`). S3 behaviour is tested
  against SDK-generated signatures and fakes, not a real bucket.
- AWS console and CLI steps come from AWS knowledge, not re-checked against current docs (the docs
  lookup quota was exhausted).
- I have not tested whether the functions gateway lets the browser CORS preflight through when
  verify_jwt is on.
- Migration 267 was dry-run against stub tables, not the full schema. CI's Postgres job and a
  staging apply are the real check.
