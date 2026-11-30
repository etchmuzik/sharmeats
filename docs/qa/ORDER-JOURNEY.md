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

1. **Changed charge or changed meal.** Checkout calculated fees separately from placement. Retrying a committed order after an option changed could fail before the database checked the original order key. Migration 229 compares the quoted total and item/option prices, blocks sold-out selections and checks for an existing receipt first.
2. **Ambiguous kitchen instructions.** Rendering just the option name loses the difference between “Remove → Onion” and “Add → Onion.” Test both kitchen interfaces with duplicate dish variants, different notes and an allergy briefing. Also check the customer's cart, reorder and receipt against the same snapshot.
3. **Unaccepted driver shown to a customer.** Manual offers exposed the rider at offer time and could still be accepted just after expiry. Verify the first driver's decline, replacement offer, real acceptance, offline/reconnect and customer tracking with push disabled.
4. **Manual intervention during exceptions.** Verify missed restaurant acknowledgment, refusal/substitution after payment, no available driver, a closed restaurant, an unreachable guest and self-delivery cash collection. Check who owns each case, its retry budget and deadline, and whether changing the order requires customer consent.
5. **Usability and measurement.** Exercise the Arabic resident cash journey and English hotel journey, screen-reader labels, RTL, dashboard controls, stale data, failed updates and notification links. Measure before claiming an improvement in real operations.

## Comparable flows

- Talabat Egypt directs customers from order tracking to help for late or incorrect orders. SharmEats needs a route from the affected order with its context already attached. [Talabat Egypt order terms](https://www.talabat.com/en/egypt/terms)
- Elmenus offers restaurant discovery for Sharm el-Sheikh. A visitor should be able to start from a local restaurant or address and understand whether delivery is possible. [Elmenus Sharm](https://www.elmenus.com/%D8%B4%D8%B1%D9%85)
- Uber Eats lets merchants price options and configure selection rules. Individual stock controls in SharmEats let a cook take one extra off sale while keeping a dish available. [Uber Eats Menu Maker](https://help.uber.com/merchants-and-restaurants/article/editing-your-uber-eats-menu/?nodeId=156909ff-4025-44c7-a200-20b339f9fa93)
- DoorDash connects unavailable-item reporting at pickup with a customer update and menu availability. The kitchen can now propose a change after acceptance. The customer can review it from the order. [DoorDash unavailable items](https://help.doordash.com/en-us/dashers/article/item-has-run-out-is-unavailable)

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

**Customer support.** Help from the order opens the right order context and offers localized reasons. Database regressions replay the same request after a lost response and verify urgent food-safety escalation independently of an unrelated case. The next browser check exercises the order-linked discussion in both languages.

Native Arabic/English rendering, physical handoff, provider notification receipts and client telemetry after release have separate acceptance checks. Run migrations before releasing apps that use the new RPC signatures. The public feature branch is a code checkpoint; production release has its own verification.

## Handoff and notification checks

The driver can report a closed restaurant before pickup or an unreachable customer during delivery. An authenticated restaurant or customer can confirm availability or ask for help. The driver must confirm that contact resumed before the affected pickup or delivery can continue. A missed deadline sends the issue to operations. The local PostgreSQL suite exercised simultaneous reports, late replies, and recovery without advancing the order or collecting cash. English and Arabic Chromium component checks exercised reporting, escalation and recovery at a 390-pixel viewport.

Separate kitchen proposals on the same order previously collapsed into one push during dispatch. The PostgreSQL transport fixture now captures two envelopes for two distinct proposals and one authoritative edge claim per envelope. It also checks recipient, order, deep link, expired claims, and token-specific retry ownership. The test uses a local transport capture. Expo, APNs, FCM, and device presentation require separate evidence.

The acceptance workflow records merchant and dispatch time from navigation to a visible order, and from the merchant starting preparation to the status appearing on each board. Each sample includes the role and locale. Development-server measurements from disposable staging include compilation and network time. Production performance needs its own samples.

Both signed staging journeys have now exercised a restaurant-closed pickup and an unreachable-customer dropoff. The Arabic resident requested help and the English-speaking hotel guest confirmed availability. Those responses held delivery until the driver confirmed contact. Each order contained two meals with two portions of cheese per meal, had an EGP 300 subtotal and EGP 330 receipt, and posted one cash entry. The native-app web routes showed both restaurant tickets and restored both driver jobs after a real browser disconnect. The customer-map and dashboard steps in this run still required follow-up. [Order evidence and per-surface results](https://github.com/etchmuzik/sharmeats/actions/runs/46337314726)


## Five-surface staging checkpoint

The 30 November staging run passed both language journeys through customer, kitchen, driver, merchant and dispatch. The signed API journeys each delivered two meals with two cheese portions per meal for EGP 330 and one cash entry. Both drivers uploaded a synthetic image to private staging storage and recovered the same proof receipt after a lost response. A separate pair of customers actually placed their orders in Chromium, checked the customizations and receipt, and opened order-specific support with push disabled. The merchant and dispatch dashboards followed those browser-placed orders into preparation. Two authenticated MFA support replies reached the correct conversations. The driver browser routes recovered from a real network interruption. [Signed staging run and artifacts](https://github.com/etchmuzik/sharmeats/actions/runs/46339539169)

| Visible desktop staging update | Arabic | English |
|---|---:|---:|
| Merchant action to the preparation status on the merchant board | 190 ms | 76 ms |
| Same action to the preparation status on dispatch | 396 ms | 331 ms |
| Navigation to a visible merchant order | 12,881 ms | 1,703 ms |
| Navigation to a visible dispatch order | 12,478 ms | 1,744 ms |

Each cell contains one observation from a development server. Arabic ran first and includes cold startup. The opt-in queue timing metric in the dashboards measures the foreground database read and reconciliation. Production dashboard response times and any change in support workload require observation after release.
