# Customer 1.2.5 · audit tracker

[Release overview](README.md) · [Launch checks](launch.md)

The 1.2.4 audit found 27 items. **20 are implemented in the customer app. Seven remain open in GitHub.** “Implemented” describes code and fixture coverage. Final device and production acceptance is tracked separately. The original severity is retained so the team can compare the two versions.

## Open findings

| ID | Priority | Issue and owner | What the app can do now | Evidence needed to finish |
| --- | --- | --- | --- | --- |
| SE-02 | Blocker | [#241 Restaurant availability](https://github.com/etchmuzik/sharmeats/issues/241) · Merchant operations | Display a closed state and keep menus browsable. | Confirm real hours, staffing, an in-range quote, acceptance and fulfilled delivery. |
| SE-03 | High | [#242 Grocery ordering](https://github.com/etchmuzik/sharmeats/issues/242) · Grocery operations | Show Grocery to guests and customers, reload on return and retry an empty catalog. | Replace test stock, verify every active shop, launch with the authorized role, test both account states and fulfil an order. |
| SE-04 | High | [#243 Meals and chefs](https://github.com/etchmuzik/sharmeats/issues/243) · Provider operations | Show supply status, refresh listings and provide an application route. | Verify a real meal reservation before cutoff and a separate chef request and quote. |
| SE-08 | High | [#244 Distribution](https://github.com/etchmuzik/sharmeats/issues/244) · Release engineering | Provide three 1.2.5 build candidates. | Complete signing, device upgrades, store validation, distribution and public link checks for each channel. |
| SE-09 | Medium | [#245 Menu content](https://github.com/etchmuzik/sharmeats/issues/245) · Merchant content | Show ten labeled illustration and caption fallbacks. Merchant photos take priority. | Approve real assets and bilingual descriptions, verify portions and allergens, and review the full catalog. |
| SE-10 | Medium | [#246 Hotel handoffs](https://github.com/etchmuzik/sharmeats/issues/246) · Local operations | Offer five spelling shortcuts. Manual entry requires a room and meeting pin. | Verify five properties, service zones and permitted entrances. Check an unknown hotel too. |
| SE-11 | Medium | [#247 Currency estimates](https://github.com/etchmuzik/sharmeats/issues/247) · Pricing operations | Hide expired and undated checkout estimates. Payment stays in EGP. | Approve sources, refresh all four rates, review menu import effects and monitor expiry. |

## Implemented findings

**Quick win** marks the nine smaller changes identified in the original audit. The last column describes how to check the behavior again.

| ID | Priority | Finding and change | Regression check |
| --- | --- | --- | --- |
| SE-01 | Blocker | Guest allergy selections now carry through item, cart and checkout. Failed reads offer a retry. | Select an allergy, add an item, then toggle another order-wide selection. The item warning must remain visible. |
| SE-05 | High | A recovered receipt only retires the matching basket. A pending checkout retains its retry key. | Simulate a lost reply, change the basket and recover the original receipt. Keep edits and avoid duplicate submission. |
| SE-06 | High | An account-scoped pending meal or chef request survives leaving the form. | Save the request on the simulated server, time out, reopen and retry. Verify a single booking. |
| SE-07 | High | Personal history and recommendations filter by purchasing customer. | Give the same account a purchase and a work assignment. Only the purchase belongs in personal history. |
| SE-12 | Medium · Quick win | Out-of-range recovery now respects the basket’s service. | From Grocery, browse other shops without losing the basket. From Food, return to restaurants. |
| SE-13 | Medium · Quick win | Store search normalizes Arabic, Persian and Latin digits and looks at units, SKUs and barcodes. | Find the same pack with 30, ٣٠ and ۳۰, including a pack size stored separately from the title. |
| SE-14 | Medium · Quick win | Focus and foreground refresh shop availability alongside stock. | Close and reopen a simulated shop while viewing an item. Compare the item and menu on return. |
| SE-15 | Medium | The general cart ceiling applies to merged lines, edits, restores and checkout. Stricter service rules still apply. | Exercise 98, 99, 100 and 120 units. Check that oversized lines require correction and are never silently truncated. |
| SE-16 | Medium · Quick win | Visible pending requests refresh every 30 seconds and on foreground. The last check is shown. | Send a simulated quote, watch it become actionable, then leave the screen and verify polling stops. |
| SE-17 | Medium | A delayed booking response respects the current form. | Switch to a chef draft while a meal request completes. Keep the second draft and show a confirmation. |
| SE-18 | Medium | Failed account reads are distinct from loaded preferences. | Fail and retry allergy and notification reads. Prevent premature saves and restore the saved choices. |
| SE-19 | Medium · Quick win | Clearing an email sends an explicit null and checks the returned profile. | Clear, save and reopen the profile. A failed save must leave a recoverable edit. |
| SE-20 | Medium | Cash eligibility is checked before purchase. The checkout quote supplies minimum and surcharge messaging. | Exercise a cash-disabled shop and a small basket with fee mode both on and off. |
| SE-21 | Medium | The shelf filters unsupported categories before offering playback. | Add an unknown service and verify that the shelf and all four supported players still work. |
| SE-22 | Medium | Catalog queries filter by service, apply stable paging and bound modifier reads. | Verify 999, 1,000 and 1,001 entries, tied ranks, a shop beyond page one and a failed later page. |
| SE-23 | Low · Quick win | Chef actions identify the provider. Larger dates, selected tabs and focused field errors improve accessibility. | Check narrow screens, large type, both reading directions, localized guidance and assistive technology. |
| SE-24 | Low · Quick win | Grocery tracking uses store and packing terms in the timeline, alerts, live delivery, chat, help and reviews. | Compare grocery and food orders in all five locales. Retain food-specific wording on food orders. |
| SE-25 | Low · Quick win | Back from sign-in returns to the starting screen. Support email offers mail and copy actions. | Test Profile, onboarding and cook routes. Try copying the address without sending a message. |
| SE-26 | Low · Quick win | A short final section keeps its selected tab when the list reaches its scroll limit. | Tap the last tab and check the visible selection. Scroll manually to restore automatic selection. |
| SE-27 | Low | Service playback, navigation, orders and kitchen requests have event definitions. The customer build exposes its source revision. | Compare the embedded commit to the build source. Verify event delivery in staging. A recovered request must not be counted as a unique new booking. |

## Evidence and scope

The 26 December guest check returned Food only, no public grocery shops, no open restaurant, no public kitchen providers or batches, no verified hotels and four stale currency estimates. It found that guest sign-in was enabled in the server settings. No guest session was created for that read. The Egypt App Store listing and five localized website links still showed 1.2.2 at the time of review. Play rollout was not established.

The public menu snapshot contained 69 items without photos or descriptions. The private review workbook contains draft Arabic titles for the merchant to check. Exact-title illustration matches can stop working when item names change. Verify replacement media as part of any title update.

The [release evidence table](README.md#verification) separates automated tests, browser simulations and archive inspection. None of these confirms live fulfillment. Record only aggregate outcomes here or in the linked issues.
