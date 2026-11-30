# Order journey and acceptance record

Base checkout for this work was `origin/main` at `eff3416d` on 30 November 2026. The customer, restaurant and driver apps use Expo. The merchant and dispatch dashboards use Next.js. They all depend on the same order and assignment records in Postgres.

## A customized meal across five surfaces

| Step | Normal entry point | What to check |
|---|---|---|
| Customer builds a meal | Browse or search → restaurant → item → cart → checkout | Required size, paid cheese, omitted onion, customer note and quantity survive edits. Restaurant, address and fee rules yield the total on the confirmation button. |
| Restaurant accepts and prepares | Mobile order queue → ticket | The kitchen sees the group and choice together, the removal, allergies and ticket notes, even after reopening the app. Acceptance and preparation are distinct order events. |
| Merchant manages the queue | Web order queue and menu editor | A cook can mark an extra sold out. A manager can change its price and rules. Each edit must preserve the customer's previous receipt. |
| Driver receives the job | Offer → accept or decline → pickup → handoff | Declines and expired offers can go back to dispatch. Only an accepted rider is shown to the customer. Reconnecting must recheck assignment ownership. |
| Operations follows the same order | Admin dispatch board and support queue | Operations can distinguish a pending offer, an accepted rider, a late restaurant and a failed handoff. A queue needs the next action and a deadline; a healthy automatic retry should not create a duplicate assignment. |

## Ranked work and acceptance gaps

1. **Overdue kitchen work and future dispatch.** A legacy timer can set a ticket to preparing or ready without anyone in the kitchen confirming. Migration 249 now turns those timer expirations into owned exceptions. Migration 250 gates instant offers on the recorded delivery window. Verify both in managed staging, including a driver who is already online and a dashboard left open when an order becomes eligible. Both routine customized orders now have signed staging proof of automatic assignment. [Automatic offers and receipts](https://github.com/etchmuzik/sharmeats/actions/runs/46349682605/artifacts/15345489523)
2. **Reliable opening hours and stock.** Confirm closed kitchens across search, mood picks, checkout and reorder. Exercise timed whole-dish and add-on stock, manual overrides and recovery after a missed update. A manager's saved hours and the database clock determine availability.
3. **Missed notifications and interrupted driver handoffs.** Exercise closed and background native apps, disabled push, a private photo upload with a lost reply, and disconnection between pickup and delivery. Record device type, transport, visible recovery and the number of financial entries.
4. **Accessible daily operations.** Verify English and Arabic RTL at large text sizes and with keyboard or screen-reader navigation. A cook must see when the queue is stale and recover a ticket before repeating a status or cash action.
5. **Operational impact.** Establish release cohorts for checkout completion, customization rejections, kitchen acknowledgment, driver assignment, linked support contacts and eligible unassisted completions. Record sample sizes and missing instrumentation.

The signed customer decision check passed in both languages. After the server committed a replacement decision and the browser lost the response, the customer app recovered the recorded outcome with one write. [Signed customer decision evidence](https://github.com/etchmuzik/sharmeats/actions/runs/46344857379)

The signed staging results below cover changed prices, two add-on portions per meal, explicit replacement consent, declined offers and a lost handoff response. Repeat those journeys after changes to shared order state.

## Comparable flows

- Talabat Egypt directs customers from order tracking to help for late or incorrect orders. SharmEats needs a route from the affected order with its context already attached. [Talabat Egypt order terms](https://www.talabat.com/en/egypt/terms)
- Elmenus offers restaurant discovery for Sharm el-Sheikh. A visitor should be able to start from a local restaurant or address and understand whether delivery is possible. [Elmenus Sharm](https://www.elmenus.com/%D8%B4%D8%B1%D9%85)
- Uber Eats lets merchants price options and configure selection rules. Individual stock controls in SharmEats let a cook take one extra off sale while keeping a dish available. [Uber Eats Menu Maker](https://help.uber.com/merchants-and-restaurants/article/editing-your-uber-eats-menu/?nodeId=156909ff-4025-44c7-a200-20b339f9fa93)
- DoorDash connects unavailable-item reporting at pickup with a customer update and menu availability. The kitchen can now propose a change after acceptance. The customer can review it from the order. [DoorDash unavailable items](https://help.doordash.com/en-us/dashers/article/item-has-run-out-is-unavailable)
- Uber Eats documents temporary kitchen delays, busy mode and pausing new orders. In SharmEats, test whether a short-lived prep extension reaches checkout, existing tickets and an assigned driver, then expires on time. [Uber Eats merchant order guide](https://help.uber.com/en-GB/merchants-and-restaurants/article/uber-eats-orders-user-guide?nodeId=cf66954d-a1c7-4148-a011-3c2bee00a6ad)
- Uber Eats documents asking grocery shoppers for unavailable-item preferences at checkout. A possible restaurant-specific improvement is to let a customer preselect an exact acceptable replacement. Compare the item, size, removals, allergens, extra portions and price before applying such consent. [Uber Eats replacement preferences](https://help.uber.com/en-GB/ubereats/stores/article/replacements?nodeId=0743f065-4f39-48dd-b771-cbb77c88f0df)

- Uber Eats keeps accepted future orders in a scheduled queue and brings them forward when preparation is due. DoorDash also distinguishes future orders and uses pickup time and preparation time to activate them. For SharmEats, use the chosen service time and recorded estimate to determine when a driver offer becomes actionable. [Uber Eats scheduled orders](https://help.uber.com/merchants-and-restaurants/article/what-are-scheduled-orders?nodeId=e8995860-3492-4ab4-95a1-38879ac71449) · [DoorDash scheduled-order handling](https://merchants.doordash.com/en-us/learning-center/receive-orders-on-your-doordash-tablet)

## Verification record

The isolated PostgreSQL regression uses the repository's real `place_order` writer, real validator, real `prepare_cart` calculation and cash-only trigger. Fixtures supply identity, delivery geography, the delivery tariff and promo response. The meal costs 135 EGP before fees. Delivery is 20, service is 14, the small-order fee is 7 and the tip is 5. A displayed total of 180 is rejected with no order, kitchen line or status event. A total of 181 creates one receipt with the size, cheese and bilingual removal note. Replaying the order key after the cheese sells out returns that same receipt. A cook can change stock, while only a manager can save group rules or prices. The database regression suite passed locally.

`scripts/order-journey-metrics.sql` reports the last 30 days and recorded history for platform deliveries. The acknowledgment clock stops at the first authenticated kitchen acceptance, preparation or ready event. The assignment clock stops when a driver accepts. The report counts linked support cases per 100 placed orders.

The unassisted completion denominator includes delivered, cancelled and rejected platform orders after the known test exclusions. The numerator requires a delivered order, settled payment or zero balance, kitchen acknowledgment, driver acceptance, no linked support case, no open operations exception or pending required photo, and no recorded manual dispatch, operations action or staff photo review. A system-opened exception can recover automatically and still qualify. The report lists open exceptions, unsettled payments and operator interventions separately. Use a reporting connection with access to the migration 231 and 244 audit tables. Historical records that lack evidence cannot enter the numerator. Unrecorded calls and untagged pilot orders limit interpretation. Empty cohorts have null rates. Checkout attempts and customization rejections use the client events in the analytics dictionary.


## Verified recovery paths on the feature branch

| Condition | Recovery and evidence |
|---|---|
| The app closes while checkout is in flight | The customer app persists its order key before sending the request. A storage failure stops submission. Restart and disk failure are covered by cart regressions. PostgreSQL checks the original receipt before verifying current stock. |
| The customer or driver misses a status notification | Customer tracking retries over HTTP every 20 seconds when the live connection fails. Driver work retries every 12 seconds after a lost subscription or failed read. Regression tests cover reconnect, stale responses, and cleanup. |
| The kitchen loses its connection | The merchant board reloads outstanding tickets every 30 seconds. English and Arabic Chromium checks against HTTP fixtures exercised acceptance, grouped options, removals, hotel instructions, and a cash collection that can be recovered after delivery. The Arabic board fit a 393-pixel viewport. |
| A kitchen is overloaded | A manager can add 15 or 30 minutes to prep estimates for one hour or clear the extension immediately. Readback confirms which setting took effect. The restaurant and merchant suites exercise these actions. |
| The restaurant fails to acknowledge an order or a delivery cannot be assigned | Migration 231 records one case per order with a response deadline and an ownership claim. A two-connection PostgreSQL regression verified that only one operator can claim it. Chromium fixtures exercised claim, history, release, and verified resolution in English and Arabic. Customer tracking exposes the recovery stage without staff details. |

**Authenticated staging deliveries.** The disposable stack placed and delivered two synthetic cash orders, one for an Arabic-speaking resident at a street address and one for an English-speaking hotel guest. For each order, the selected meal cost EGP 270 before fees and EGP 300 in total. The first driver declined, the second accepted, the customer had push disabled, and the order ended as delivered and paid with exactly one cash ledger entry. The harness discarded a response and signed the driver back in before retrying. These checks exercise Auth, PostgREST, PostgreSQL, and scheduled dispatch. [Test run and JSON evidence](https://github.com/etchmuzik/sharmeats/actions/runs/46330894580)

**Menu consent.** A same-price edit from cheese to another topping, a renamed group, or a renamed dish now requires customer review. Local PostgreSQL tests confirm each case creates no order or kitchen row before consent. The customer can compare the two names in the reorder and checkout interfaces. A restaurant can also choose an explicit restock deadline. Database tests exercised simultaneous checkout, expiry and newer manual stock overrides. A real PostgREST query confirmed the customer and kitchen menus used effective availability before the legacy stock column caught up.

**After kitchen acceptance.** An authenticated customer approved an equal-price replacement on the disposable Supabase stack. Preparation was blocked while the decision was open. Replaying approval produced the same ticket and total. A pricier alternative required cancellation and a fresh checkout. [Authenticated order recovery run](https://github.com/etchmuzik/sharmeats/actions/runs/46333679733)

**Add-on servings.** Two meals with three portions of EGP 12 cheese on an EGP 100 base yielded an EGP 272 subtotal. The PostgreSQL regression verified the same quantity and price in both ticket formats. A simultaneous checkout waited for a manager’s reduced limit, then required review. Narrow-screen Chromium checks in English and Arabic exercised the customer controls, the maximum, resetting a deselected extra, and updating its displayed total.

**Assigned rider and kitchen.** A two-session PostgreSQL test checked the outbox as the kitchen proposed and the buyer approved a replacement. The assigned rider got one order-linked update per change. The kitchen got one updated ticket after approval. The driver could not read the customer’s proposal. Delivery to a physical device still needs provider evidence.

**Customer support.** Help from the order opens the right order context and offers localized reasons. Database regressions replay the same request after a lost response and verify urgent food-safety escalation independently of an unrelated case. Fresh, authenticated customer pages opened the exact support case with both messages visible. Arabic took 1.26 s and English took 1.34 s, one Expo Metro development observation per language. [Direct conversation run](https://github.com/etchmuzik/sharmeats/actions/runs/46342370767)

Native Arabic/English rendering, physical handoff, provider notification receipts and client telemetry after release have separate acceptance checks. Run migrations before releasing apps that use the new RPC signatures. The public feature branch is a code checkpoint; production release has its own verification.

## Handoff and notification checks

The driver can report a closed restaurant before pickup or an unreachable customer during delivery. An authenticated restaurant or customer can confirm availability or ask for help. The driver must confirm that contact resumed before the affected pickup or delivery can continue. A missed deadline sends the issue to operations. The local PostgreSQL suite exercised simultaneous reports, late replies, and recovery without advancing the order or collecting cash. English and Arabic Chromium component checks exercised reporting, escalation and recovery at a 390-pixel viewport.

Separate kitchen proposals on the same order previously collapsed into one push during dispatch. The PostgreSQL transport fixture now captures two envelopes for two distinct proposals and one authoritative edge claim per envelope. It also checks recipient, order, deep link, expired claims, and token-specific retry ownership. The test uses a local transport capture. Expo, APNs, FCM, and device presentation require separate evidence.

The acceptance workflow records merchant and dispatch time from navigation to a visible order, and from the merchant starting preparation to the status appearing on each board. Each sample includes the role and locale. The production-build measurements below use static exports, fresh browser contexts and a disposable backend. Deployed dashboard performance needs its own samples.

Both signed staging journeys have now exercised a restaurant-closed pickup and an unreachable-customer dropoff. The Arabic resident requested help and the English-speaking hotel guest confirmed availability. Those responses held delivery until the driver confirmed contact. Each order contained two meals with two portions of cheese per meal, had an EGP 300 subtotal and EGP 330 receipt, and posted one cash entry. The native-app web routes showed both restaurant tickets and restored both driver jobs after a real browser disconnect. The staff apps used their default display language in this run. The customer-map and dashboard steps in this run still required follow-up. [Order evidence and per-surface results](https://github.com/etchmuzik/sharmeats/actions/runs/46337314726)


## Five-surface staging checkpoint

The 30 November staging run passed both language journeys through customer, kitchen, driver, merchant and dispatch. The signed API journeys each delivered two meals with two cheese portions per meal for EGP 330 and one cash entry. Both drivers uploaded a synthetic image to private staging storage and recovered the same proof receipt after a lost response. A separate pair of customers actually placed their orders in Chromium, checked the customizations and receipt, and opened order-specific support with push disabled. The merchant and dispatch dashboards followed those browser-placed orders into preparation. Two authenticated MFA support replies reached the correct conversations. The driver browser routes recovered from a real network interruption. [Signed staging run and artifacts](https://github.com/etchmuzik/sharmeats/actions/runs/46339539169)

### Dashboard usability and response time

Both production-build dashboards opened the requested order on a 390 × 844 viewport at a 24 px minimum font size. The Arabic and English checks found no horizontal overflow. The main kitchen and dispatch actions measured 50 px and 48 px tall, and the secondary recovery control measured 44 px. The kitchen note used a 36 px line height with clearance before the next control. [Screenshots and layout measurements](https://github.com/etchmuzik/sharmeats/actions/runs/46341761378)

| Action to visible result | Arabic merchant | Arabic dispatch | English merchant | English dispatch |
|---|---:|---:|---:|---:|
| Desktop navigation to a visible order | 443 ms | 443 ms | 347 ms | 336 ms |
| Phone order link to the requested ticket | 385 ms | 342 ms | 372 ms | 370 ms |
| Kitchen marks ready on phone to status visible on each dashboard | 73 ms | 329 ms | 122 ms | 829 ms |

A subsequent signed run also verified that an ingredient removal and a separate preparation instruction occupy separate rendered lines on both localized merchant tickets. [Kitchen layout evidence](https://github.com/etchmuzik/sharmeats/actions/runs/46342937140)

Each cell represents one observation. These static exports ran against a loopback staging backend with browser caching disabled. The opt-in foreground queue metric measures the database read and reconciliation. Production latency and changes in support workload require observations after release.

### Card-paid cancellation and refund recovery

The checkout launch setting allows new cash orders. For an existing card-paid order, the signed staging journey exercised cancellation after an item became unavailable, concurrent refund requests, lost replies and delayed payment callbacks. The order remained cancelled. The test recorded one provider-stub call, one settled refund claim and one customer notification. English and Arabic browser checks at 375 px distinguished a refund under review, processing and issued. Bank posting, live gateway processing and physical-device notification delivery remain open acceptance items. [Signed refund evidence](https://github.com/etchmuzik/sharmeats/actions/runs/46341794429/artifacts/15342846160)

### Editing one meal on iOS and Android

The same revision, `493c4663ac`, exercised a one-meal cart edit with both English and Arabic controls. On an iPhone 17 Pro simulator with Expo Go and a Pixel 6 API 35 emulator with the installed release APK, adding a second mozzarella portion changed EGP 225 to EGP 250. Editing back to one portion restored EGP 225 and kept the crust choice. The change also keeps the Android bottom action bar clear of the portion control. Both runs used the fixture menu. [iOS fixture bundle](https://github.com/etchmuzik/sharmeats/actions/runs/46344129056) · [Android emulator screenshots and workflow](https://github.com/etchmuzik/sharmeats/actions/runs/46344182931)

Customers decided two kitchen proposals through authenticated browser sessions. The English customer approved the replacement and the Arabic customer cancelled the affected order. In each case the database committed the decision and the test dropped the HTTP response. Each client recovered by rereading the order and proposal and issued only one decision request. Freshly opened order conversations also showed both messages for the customer, restaurant and driver in both languages. [Signed customer decisions](https://github.com/etchmuzik/sharmeats/actions/runs/46344857379) · [Six order conversation checks](https://github.com/etchmuzik/sharmeats/actions/runs/46343611273)

### Restaurant service hours

Managers can save split and overnight shifts in Cairo time, set a timed pause and check the effective opening status. An interrupted settings change triggers a read of the saved revision before the dashboard allows another write. Local merchant checks covered missed responses, concurrent manager edits, manual intake and read-only staff. Chromium exercised the controls at 390 px with 24 px text in English and Arabic using a fixture service. The signed merchant scenario records public availability before and after both a timed pause and an all-week closure.

### Same-order delivery and merchant hours

Both customers placed orders in Chromium. The one-meal line included two cheese portions, no onion and a separate prep note for EGP 150. The two-meal line kept the onion and one cheese portion per meal for EGP 270. The merchant and dispatch boards followed those same order IDs. Both assigned drivers confirmed pickup, synthetic photo handoff and EGP 450 cash delivery. Each signed customer receipt retained both lines and showed paid, with one cash entry, one earnings entry and one private photo receipt per order. The resident's order used a dispatcher-selected rider and the visitor's order received an automatic offer. Chromium supplied the rider GPS and photo. [Signed delivery evidence and receipts](https://github.com/etchmuzik/sharmeats/actions/runs/46347126951/artifacts/15345251507)

The signed merchant board in both languages set a timed pause, recovered a committed response that the browser lost, ended the pause, closed the whole week, reloaded that state and reopened the venue. Public reads agreed after every change. The same run exposed a cold-checkout contact-field issue and a dependent support-case check failed. [Merchant screens and public state evidence](https://github.com/etchmuzik/sharmeats/actions/runs/46347126951/artifacts/15345251507)

## Reordering and scheduled kitchen tickets

Order history and saved meals share the same cart review. An exact reorder still opens an empty cart in one tap. An occupied cart identifies both kitchens and offers to keep the current meals. Confirming reads the menu and service hours again. A changed recipe or price requires fresh consent. A previous checkout key sends the customer to receipt recovery. The English and Arabic local Chromium fixtures changed the price from EGP 100 to EGP 130 while the review was open, retained an edited cart on cancellation, and preserved the original attempt during recovery. The customer TypeScript check and 807 tests passed. Signed checks for both entry points run against the staged paid receipts. [Customer implementation and signed scenario](https://github.com/etchmuzik/sharmeats/commit/22cdd92d56c415963a800fa0b8428b88e4990652)

The kitchen app queue, full ticket, and merchant web card show a scheduled order's Cairo service date and time. The bilingual date regression crosses midnight from 30 November UTC to 1 December in Cairo. The dispatch dashboard identifies overdue kitchen start and pickup readiness separately, shows the appropriate kitchen instructions alongside other outstanding causes, and keeps the claim, due time and history visible. Backend migration 249 and signed staging acceptance are tracked separately.

In disposable staging on 1f6dfed7, the Arabic and English checkout orders each received an automatic offer from the normal dispatch sweep. Both signed buyers saw the correct EGP 450 paid receipt, and readback found one cash entry, one earnings entry and one private photo record per order. The assigned-driver lookup found the Arabic offer after 3.0 seconds of polling and the English offer on its first read. The merchant and kitchen stock controls passed their signed checks, including a real one-minute expiry. The role suite still failed a map-label assertion, which prevented its dependent support case from being created. [Screens, financial readback and timer evidence](https://github.com/etchmuzik/sharmeats/actions/runs/46349682605/artifacts/15345489523)

Both signed customers subsequently kept their edited one-line cart in order history, replaced it with the saved EGP 420 meal selections after two menu checks, and recovered the original EGP 450 receipt. There were zero new order placement requests. This run also covered both ordinary automatic driver offers. Its independent address-picker label and subsequent support-fixture check still failed. [Signed reorder screenshots and receipt readback](https://github.com/etchmuzik/sharmeats/actions/runs/46349853819/artifacts/15346103060)

The late-kitchen migration passed a PostgreSQL regression with the timer enabled. An overdue accepted or preparing ticket retained its actual kitchen status, sent one reminder, and kept an unrelated dispatch issue through recovery. A signed kitchen action advanced the ticket. Managed-stack and notification-provider evidence are recorded separately. [Kitchen timer migration and regression](https://github.com/etchmuzik/sharmeats/commit/d21865454cd2f0c30bfe6861a0b599a8a1443d2e)

The scheduled dispatch window opens at the requested time minus the estimate saved with the order. For example, a 19:00 delivery with a 30-minute estimate enters dispatch at 18:30. The PostgreSQL regression verifies that 60 future tickets ahead of a due order cannot starve it and a concurrent schedule change cannot produce an early offer. The board shows upcoming tickets with both Cairo times and moves each ticket into the active queue at its boundary. A linked ticket retains keyboard focus. Bilingual signed dashboard checks are pending. [Dispatch database rules](https://github.com/etchmuzik/sharmeats/commit/d71f16efa9bf749963172e2c7d23481b256fb5b8) · [Dashboard and signed test](https://github.com/etchmuzik/sharmeats/commit/bbb7409f853c32e824da90c6e04bf5de2567f979)
