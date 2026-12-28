# Sharm Eats Customer 1.2.5

**Release candidate · 26 December 2026 · Reel update 29 December 2026**

The three artifacts below predate the reel update. The new source requires fresh builds for store and Direct distribution. Merging this change does not change merchant hours, publish a store release or enable a service in production.

| Release record | What to check |
| --- | --- |
| [Audit tracker](audit.md) | All 27 findings from the 1.2.4 review, including nine quick wins. Twenty have an app implementation. Seven require further work. |
| [Launch and acceptance](launch.md) | The seven GitHub issues, operational checks, safe release sequence and recovery steps. |
| [Store copy](store-copy.md) | Draft notes for English, Arabic, German, Italian and Russian. |
| [Service analytics](../../ANALYTICS-DICTIONARY.md) | What a play, navigation, order and request measure. |

## Build record

| Destination | Version and build | Source and workflow | Evidence |
| --- | --- | --- | --- |
| iOS | 1.2.5 (74) IPA | [Customer source](https://github.com/etchmuzik/sharmeats/commit/c1e79627cc5e1fef514519c4db35ff2dde018e70) · [Store run](https://github.com/etchmuzik/sharmeats/actions/runs/51848089550) | Distribution profile matched the bundle and was current at inspection. The archive contains signing metadata. Apple validation and installation remain open. |
| Google Play | 1.2.5 (44) AAB | [Customer source](https://github.com/etchmuzik/sharmeats/commit/c1e79627cc5e1fef514519c4db35ff2dde018e70) · [Store run](https://github.com/etchmuzik/sharmeats/actions/runs/51848089550) | JAR signature verified. Upload certificate matched the previous build. The verifier reported a self-signed chain and no external timestamp. Play distribution remains open. |
| Android Direct | 1.2.5 (4) APK | [Isolated build configuration](https://github.com/etchmuzik/sharmeats/commit/e5b861c54172d925397c121f9be6c701184a58e4) · [Direct run](https://github.com/etchmuzik/sharmeats/actions/runs/51848245921) | **Unsigned. Do not install or distribute.** The Direct key holder must sign the file, verify the certificate and test an upgrade. |

The two store packages use `eg.sharmeats.customer`. Direct uses `eg.sharmeats.customer.direct`, the `direct` channel and runtime `1.2.5-direct`. Its one-off build used local version numbering. Check the last issued code before the next Direct build and use a value above 4. Keep that branch's unsigned preview configuration out of the store release. See the [Direct Android runbook](../../ANDROID-CUSTOMER-DIRECT.md) and [EAS build runbook](../../EAS-BUILD-RUNBOOK.md).

The downloaded candidates passed archive integrity, package, version, build number, production configuration and embedded source checks. Each includes the original eight service videos with byte-for-byte matches to the committed files. **These binaries predate the 18 new films and updated website links below.** Build new candidates from the updated source before testing the additional reels on devices. Compare Settings → Build with the source links above.

## What ships in the app

- Checkout checks for a prior receipt after an uncertain submission. It preserves later basket edits when the receipt belongs to a different draft. Guest allergy selections reach the basket and checkout.
- Service browsing includes grocery pack-size search, category-specific recovery, store status refresh and grocery wording throughout tracking. The server still decides which shops each customer can see and which addresses they can serve.
- Kitchen requests survive a timeout and reopening the form. Requests refresh while visible and pending. Delayed completions no longer take over a different form.
- Account screens distinguish failed reads from empty preferences, support intentionally clearing an email and route Back to the originating screen.
- Ten menu items can display localized captions and labeled illustrations where a merchant photo is missing. Five hotel spelling suggestions still require a customer-supplied meeting pin. Stale currency estimates are hidden at checkout. These fallbacks do not verify merchant content, hotel access or exchange rates.

### Service reels

Tap **30s tour** beside Our services on Home to watch the [English](../../../apps/customer/assets/services/tour-en.mp4) or [Arabic](../../../apps/customer/assets/services/tour-ar.mp4) tour. The film shows the customer interface with demonstration listings, orders, prices and timings. The new films invite viewers to download Sharm Eats at [sharmeats.com](https://sharmeats.com/). Customer invitations, shared tracking and legal pages use the same domain.

The [playlist](../../../apps/customer/src/lib/serviceReels.ts) now covers 13 films in two languages, for 26 bundled MP4s. The [branded folder](../../../apps/customer/assets/services/branded) contains the following 12-second reels in both languages.

| Channel | Playback order |
| --- | --- |
| Grocery | Match night, Ice cold, Breakfast in Sharm, Fruit break, Market run, then the original Grocery video |
| Pharmacy | Beach bag, After the swim, Travel essentials |

The Home player has Tour, Grocery and Pharmacy tabs. Grocery and authorized Pharmacy listings also have a play button. The Home player offers shopping only for services already on the current shelf. Watching a film grants no store access. Product examples do not establish stock or delivery coverage.

The four original service films remain available.

| Home service | English | Arabic | Destination |
| --- | --- | --- | --- |
| Food | [Video](../../../apps/customer/assets/services/food-en.mp4) | [Video](../../../apps/customer/assets/services/food-ar.mp4) | Restaurant browsing |
| Grocery | [Video](../../../apps/customer/assets/services/grocery-en.mp4) | [Video](../../../apps/customer/assets/services/grocery-ar.mp4) | Grocery shops |
| Homemade meals | [Video](../../../apps/customer/assets/services/meals-en.mp4) | [Video](../../../apps/customer/assets/services/meals-ar.mp4) | Meal batches |
| Private chefs | [Video](../../../apps/customer/assets/services/chef-en.mp4) | [Video](../../../apps/customer/assets/services/chef-ar.mp4) | Chef requests |

Playback starts on request, muted, and pauses in the background. Playlists advance automatically and wrap. Check previous and next, pause, resume, sound and language switching. An Arabic interface starts in Arabic. Other interface languages start in English. Switching the film language leaves the interface unchanged. Confirm that closing the player stops audio, that clips remain usable offline, and that a guest viewing Pharmacy cannot open a restricted store.

The [1.2.4 service work](https://github.com/etchmuzik/sharmeats/commit/0501ec4b6fb7d3cca3a71b0f3944dffefb71a0bf) introduced native video playback. Install a compatible native build before testing. Do not send this bundle as an update to an older runtime.

## Verification

From [apps/customer](../../../apps/customer) with the repository's Node version and a clean dependency install, run

```sh
npm ci
npm run typecheck
npm test -- --maxWorkers=3
npm run test:adapters
```

| Check | Observed result | Limits |
| --- | --- | --- |
| TypeScript and unit tests | Type checking passed. 1,265 tests passed across 140 suites. | No production requests. |
| Native exports | Both iOS and Android Expo exports contained all 26 MP4s. Every file matched the source by SHA-256. The additional videos total 31.6 MB before packaging. | Local Hermes bundles with a mock backend. Store binaries and Direct APK require new builds. |
| Reel player | Seven mobile browser scenarios passed 71 playback and access checks, including Arabic layout, language switching, guest and pilot permissions, a lost permission and a broken clip. All 26 web video files matched the source files. | Local browser fixtures. Native device playback is pending. |
| Supabase adapter contracts | 44 assertions passed after adding inclusive range support to the test client. A 251-shop fixture crosses a page boundary. | Canned responses. No live database writes. |
| Mobile web preview | Guest allergy handling, account recovery, store refresh, pack search, short last section, four players, hotel pin requirement, booking recovery and quote refresh passed the exercised scenarios. | Browser fixtures. Narrow kitchen forms were checked across all five locales. |
| Operator checks | 18 simulated grocery cases covered access, changed stock and prices, route failures, missing pins, minimum spend and quote mismatches. Twelve offline signing wrapper tests used simulated tools. | Private operator utilities. No live order or signing key was used. |

Use the [device acceptance matrix](../../DEVICE-ACCEPTANCE-MATRIX.md) and [UI checklist](../../design/DESIGN-TASTE-CHECKLIST.md) before release. Verify physical-device upgrades, assistive technology, Arabic layout, larger text, production notification handling, maps, event delivery and a coordinated order. Check the small illustration caption for overlap with the navigation arrow.

## Public and private records

Public documentation contains build references, aggregate test results and acceptance criteria. The restricted handoff contains the operator tools, merchant worksheets, hotel contact review, FX review, signing instructions, checksums and raw verification evidence. The signing key stays with its owner. Keep credentials, account identifiers, order details, private addresses, customer or partner contact information, raw logs and private file links out of GitHub issues, comments, screenshots and attachments.
