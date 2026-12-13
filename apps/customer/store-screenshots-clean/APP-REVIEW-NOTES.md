# Sharm Eats — App Review response (Guideline 2.1, Information Needed)

This file holds the text to paste into **App Store Connect → App Review
Information → Notes** when resubmitting, plus a checklist of the binary/asset
fixes that accompany it. Drafted 2026-06-05 and updated for the cash-only
launch on 2026-08-29. Resubmit is on hold until two user-supplied items are
ready (see "Still needed from you").

> **Release-state warning:** the version/build and App Store status details in
> later historical sections must be checked in App Store Connect before use.
> The payment wording in section A reflects the current cash-only release and
> must not be replaced with claims about unavailable card or wallet payments.

---

## A. Paste into the "Notes" field (answers Apple's 7 questions)

> Thank you for the review. Below is the information requested.
>
> **1. App purpose & target audience.** Sharm Eats is a local food-delivery app
> for Sharm el-Sheikh, Egypt. It lets visitors (hotel guests, tourists) and
> residents browse nearby restaurants and shops, customize dishes, and order
> delivery to a hotel room, an apartment, or a beach spot. The audience is
> general (rating 4+): tourists staying in Sharm and local residents.
>
> **2. Demo account / how to access all features.** No account is required.
> The app is guest-first: on launch, tap **"Start as guest"** on the onboarding
> screen to access the entire app — browse restaurants, open a restaurant menu,
> customize an item, add to cart, and reach checkout — with no login, no
> credentials, and no paywall. (An optional phone sign-in exists for saving
> addresses across devices, but it is never required to use or evaluate the
> app.) Therefore no demo username/password is needed.
>
> **3. Which features require the listed permissions.** Location is optional.
> The permission prompt appears when the customer chooses “Use my current
> location”. With permission, the app can get a single location fix on Home
> when no address is selected or when the customer sets a delivery address.
> This helps suggest nearby restaurants, hotels in the area and saved addresses.
> The customer can move or remove the suggested pin before confirming the
> address. Only a confirmed pin is saved with the address. We never collect
> location in the background or use it for tracking or advertising.
>
> **4. External / backend services.** The app uses:
> • **Supabase** — our hosted backend for the restaurant catalog, menus, and
>   order records (anonymous, RLS-protected sessions; the customer never logs
>   into Supabase directly).
> • **Payments:** this release is **cash on delivery only**. It does not offer
>   card payments, Fawry, Vodafone Cash, or other wallets, and it does not
>   collect or store card data.
> • **Unsplash** — source of placeholder food imagery only.
> • **Maps** — map providers may receive requests for the area displayed.
>
> **5. Differences across regions.** There are none functionally. The app is
> available in five languages (English, Arabic, Russian, Italian, and German),
> with full RTL for Arabic. The same features are available everywhere it is
> offered. The content (restaurants in Sharm el-Sheikh) is identical regardless
> of the user's country; only the UI language follows the device/user setting.
>
> **6. Regulated content / industries.** Sharm Eats is not part of a regulated
> industry. It is a standard food-and-shop delivery marketplace. It does not
> provide alcohol, tobacco, pharmaceuticals as a regulated dispensary,
> gambling, or any other regulated category requiring special documentation.
> (One listing is a convenience/parapharmacy storefront for everyday items; it
> does not dispense prescription medication through the app.)
>
> **7. In-app purchases / subscriptions.** The app has **no in-app purchases
> and no subscriptions** (no Apple IAP). Payment for food orders in this
> release is cash on delivery, which is permitted for physical goods/services
> delivered in the real world.
>
> A screen recording demonstrating guest access and the full order flow on a
> physical device is attached to this submission. Please let us know if any
> further detail would help. Thank you.

---

> **Submission guard:** do not paste the final paragraph above until the real
> physical-device recording in section C.1 has been attached to the App Review
> submission. It must never claim an attachment that is not present.

## B. Accompanying binary / asset fixes (so Apple's auto-flags clear)

- [x] **Guideline 5.1.1 (purpose strings):** Added
  `NSLocationWhenInUseUsageDescription` to `app.json`
  (`expo.ios.infoPlist`). Committed `54c7795`. **Requires a new build** (#9)
  since Info.plist is compiled into the binary — the live build (#8) lacks it.
  Audited: location is the ONLY permission-gated API the app uses (no camera,
  photos, notifications, contacts, or tracking), so this is the only string
  required.
- [ ] **Guideline 2.3.3 (screenshots show app in use):** Replacing the
  marketing-poster screenshots with clean native in-app captures (home, browse,
  restaurant menu, item customization, cart, checkout, tracking, orders) taken
  from the running app on simulator. Swap these into App Store Connect before
  resubmitting.
- [ ] **Guideline 3.1.2 (subscriptions):** Not applicable — no IAP/subscriptions
  in the app (covered in Notes item 7). No action needed unless Apple's metadata
  scan flagged a stray "subscription" keyword; if so, remove it from the
  description/keywords.

## C. Still needed from you before resubmit
1. **Screen recording on a physical device** — short clip showing: launch →
   "Start as guest" → browse a restaurant → customize an item → add to cart →
   checkout. Upload it as an App Review attachment (or host + link in Notes).
   Apple explicitly asked for this (their item 1) and it must be a real device,
   not the simulator. (Install build #9 from TestFlight on your iPhone, record
   the flow there.)
2. **App Review contact phone number** — `+971581232600` (provided). Enter it
   in App Store Connect → App Review Information.

## D. Exact resubmit steps (App Store Connect web UI)
The version is currently in state **REJECTED** (confirmed via ASC API on
2026-06-05). A rejected version is edited and resubmitted IN PLACE — no new
version number, v1.0 stays. Steps:
1. App Store Connect → Apps → Sharm Eats → the **1.0** version (it's editable
   because it's Rejected).
2. **Build:** select **build #9** (replaces #8) once it finishes EAS + Apple
   processing and appears under the version's Build section.
3. **Screenshots:** in the 6.9" and 6.5" iPhone slots, delete the marketing
   posters and drag in the clean set from
   `store-screenshots-clean/iphone69/` and `.../iphone65/`
   (the `file_upload` tool can't do this — manual drag).
4. **App Review Information:** paste the Notes text from section A; add the
   phone number `+971581232600`; attach the real-device screen recording.
5. Re-confirm **"Sign-in required" is UNCHECKED** (guest-first; it re-checks
   itself on dialog reopen — verify before submitting).
6. **Submit for Review.** (No "Remove from Review" needed — Rejected versions
   submit directly.)
