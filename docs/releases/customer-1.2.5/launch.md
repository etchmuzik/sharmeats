# Customer 1.2.5 · launch checks

[Release overview](README.md) · [Audit tracker](audit.md) · [Store notes](store-copy.md)

Use each linked issue for its owner, detailed acceptance checks and current status. Keep the seven issues open until their respective outcomes are verified. A successful build or a merged PR is not launch evidence.

## Grocery · [#242](https://github.com/etchmuzik/sharmeats/issues/242)

| Stage | What must be checked | What the result means |
| --- | --- | --- |
| Home | A guest and a signed-in customer can open Grocery. Retry refreshes the list. | The app route works. A private or empty catalog may still return no shops. |
| Merchant review | Review every active listing with its operator. Confirm real stock, pack sizes, prices, cash acceptance, minimums, hours, order receiver, pickup pin and delivery area. | The catalog describes real goods that can be fulfilled. Do not use seeded inventory as proof. |
| Route and quote | Check a pinned destination against delivery feasibility and obtain an authenticated checkout quote. Reconcile subtotal, fees, discount and EGP total. | One destination and basket were checked. A fee alone does not establish delivery coverage. |
| Publication | The authorized launch manager changes only Grocery using the audited control. Check the live guest result again. | Fresh sessions can discover the catalog without a private grant. |
| Acceptance | From both fresh account states, search, add, review stock and quote. Verify an out-of-range address cannot proceed. Coordinate a real order, packing, delivery and receipt with the merchant. | Only real fulfillment verifies the service end to end. Record the UTC date, channel and outcome without order or address details. |

The private launch tool lists active shops, checks for original pilot prices and prompts another review if the catalog changes. It can check a saved pin and a sample basket without placing an order. A launch manager may have different catalog access from a pilot customer. If hours or delivery range cannot be established, use an authorized test route and verify again after publication. A quote is specific to the tested address. The tool cannot confirm staffing or fulfillment.

If the wrong inventory becomes visible or checkout fails, pause affected ordering using the approved merchant or service controls. Preserve existing orders and coordinate their fulfillment. Recheck visibility as a guest before reopening. Leave unrelated categories unchanged.

## Food, meals and chefs

- [#241 · Restaurant availability](https://github.com/etchmuzik/sharmeats/issues/241) covers merchant acceptance, service hours, manual closure, staffing and a real cash delivery. Recheck the same shop on Home, menu and item screens.
- [#243 · Kitchen supply](https://github.com/etchmuzik/sharmeats/issues/243) covers provider applications and approval. Verify a meal with portions and a future local cutoff, then separately check a chef quote. Keep unavailable states visible when supply ends.

## Content and estimates

- [#245 · Menu](https://github.com/etchmuzik/sharmeats/issues/245). Reconcile the private bilingual review sheet with current merchant records. Review the first ten items, then the full catalog. Obtain approved media, descriptions and allergen information before editing. Update existing entries to avoid duplicate items.
- [#246 · Hotels](https://github.com/etchmuzik/sharmeats/issues/246). Public spelling suggestions are separate from a verified directory. Confirm reception details and permitted handoff points privately. Check search, room, meeting pin, delivery coverage and an unknown hotel.
- [#247 · Currency](https://github.com/etchmuzik/sharmeats/issues/247). The offline worksheet previews a proposed refresh. It makes no live changes. Confirm source rights, currency direction, effective time, expiry and import effects. An authorized operator must save approved values and check a fresh snapshot. On expiry, confirm checkout falls back to EGP.

## Distribution · [#244](https://github.com/etchmuzik/sharmeats/issues/244)

1. Compare the [build record](README.md#build-record) with the artifact under review. Use the actual channel and embedded revision. Verify the correct service backend, runtime, native package and release identity.
2. Run a clean install and upgrade on physical devices. Check saved state, service playback, large text, screen readers, offline recovery, maps, notifications, tracking and guest checkout. Keep test accounts and screenshots private.
3. Validate and distribute the iOS and Play candidates through their respective consoles. Verify the intended regions and tracks independently. A link to an old public listing cannot establish approval of the candidate.
4. Keep the unsigned Direct build off the download site. The key holder uses the offline signing kit, checks the pinned certificate in the [Direct runbook](../../ANDROID-CUSTOMER-DIRECT.md) and verifies an upgrade over the existing Direct installation. The Play bundle cannot update the Direct package.
5. After a successful upgrade, verify the new signed APK at its versioned download path, then update the public manifest and all localized order pages. Verify the downloaded file against the **signed** checksum. Keep the previous verified release available for recovery. Never use the unsigned checksum in the website manifest.

## What belongs outside the repository

The private handoff groups the Grocery operator launcher and review tools, merchant and hotel worksheets, exchange-rate worksheet, release archives, verification reports and signing kit. Keep the signing credentials with the key owner, separate from the kit. Do not attach these files to a public issue or PR. Record a short result and any remaining action instead.
