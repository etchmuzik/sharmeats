# Customer manual smoke pass

This is the focused release acceptance pass for the customer app. It covers
the journeys most likely to affect ordering, localization, and recovery; it is
not a substitute for the automated unit suite or the staging Maestro flow.

## Before starting

```sh
cd /Users/etch/Downloads/sharmeats-new/apps/customer
npm run typecheck
npm test
npx expo start --clear
```

- Use a fresh simulator or clear app state when checking first-run and
  persistence behaviour.
- In default mock mode, any six-digit OTP completes sign-in. In Supabase mode,
  use a dedicated staging test account and configured test OTP only.
- Never use a production customer account or place a production test order.

## 1. Boot, locale, and accessibility

1. Start fresh and tap Browse as guest. Open a restaurant without a phone
   number. Check that Profile offers sign-in and the guest basket survives it.
2. Change the language through the picker or Settings. Verify English, Arabic,
   Russian, Italian, and German copy loads rather than falling back to keys.
3. Select Arabic and verify the next screen uses RTL layout, readable Arabic
   labels, localized numeric/date formatting, and no clipped controls.
4. With a larger system text size, check that the primary sign-in, cart, and
   checkout actions remain reachable. Use VoiceOver/TalkBack to confirm action
   labels describe their purpose.
5. On supported iOS, scroll food photos behind the floating tabs. Check the
   selected pill, cart count, menu heart, back and ordering controls in light
   and dark mode. Increase Contrast or Reduce Transparency should make the
   controls solid. Reduce Motion should make the selected tab change instantly.
   Check Android and older iOS for legible solid controls.
6. On iOS at standard text size, scroll down Home and check that the five
   icons narrow into a single bar. Reverse direction and check the labels.
   Repeat with VoiceOver or Reduce Motion to verify labels remain visible.
   Enter Browse, type a dish and tap Cancel. The query and filters stay in
   place. Clear should remove the query and return focus to the field.
7. Check the last cart action with an active order at larger text sizes.
   Focus a dish note and checkout contact field with the software keyboard.
   Scroll to the action, dismiss the keyboard and confirm only one action is
   visible. Check the amount and minimum-order hint for long translations.

## 2. Address and discovery

1. Open the address picker and add each supported address type: hotel,
   apartment, and beach pin.
2. In the hotel form, search for a hotel, select it, enter a room number, and
   select a handoff option. Check that the search hint and verification badge
   use the active locale while actual hotel names remain recognizable.
3. In the apartment form, confirm street and landmark examples are appropriate
   to the active locale and that required fields gate Save correctly.
4. In beach-pin mode, drag or place a pin, provide a beach club name, save, and
   confirm the new address is selected at checkout.
5. Browse, search, filter, and open a restaurant. Confirm price, ETA, and
   distance formatting follows the selected locale.
6. Select another saved address and go back without confirming. The original
   destination should remain selected. Repeat with confirmation and verify
   delivery instructions from the old address are gone.
7. Search for pizza and بيتزا from Home. A slow response should show progress
   until all eligible results have been checked. Confirm that the menu search,
   pinned categories and rating link remain reachable.

## 3. Order journey

1. Open an item with required modifiers and verify it cannot be added until
   those choices are made.
2. Add a configured item, check the brief confirmation feedback, then open the
   cart from the restaurant and review the line, quantity controls, and total.
3. Go to checkout. Confirm a selected address, payment method, contact number,
   delivery availability, and quote are all present before Place order enables.
4. Check the inline cash-on-delivery amount and change. Verify the final total and
   payment copy, place the order, and confirm that order tracking opens.
5. Check the order timeline, rider/contact controls, and return path to Orders.
   In mock mode, allow the simulated status progression to advance; do not rely
   on mock-only debug controls in staging or production.

## 4. Group ordering and repeat visits

1. In staging with migrations 276 and 277, use three signed-in test accounts.
   Add a dish, create a group from Cart and join from the other two accounts.
   Send an Arabic note and two extras per portion. Guests should see only their
   own choices. Verify withdrawal and a changed guest selection block the
   host's old confirmation until refresh.
2. Check the host sees the current subtotal before collecting. A changed price,
   allergy conflict or unavailable option should require a fresh review. Confirm
   collection adds the meals once, preserves the original cart and needs allergy
   review at checkout. Collection alone must never place an order.
3. Redeem a test reward and dismiss the result. Verify that Rewards lists the
   unused code and Checkout rechecks it before applying. Check that reordering
   from Saved retains separate portions and asks before changing prices.
4. On a signed iPhone build with the widgets extension enabled, verify an active
   order shows generic status, without names or addresses. With no fresh data,
   the Live Activity should hide the stage and ETA by three minutes or the
   estimated arrival, whichever comes first. Reopen the app to refresh. Sign
   out and verify the activity ends.

## 5. Failure and recovery

1. Temporarily take the simulator offline during a safe, read-only refresh.
   The app should show a clear localized recovery message, not a backend error
   or stack detail.
2. Restore connectivity and use the presented retry action. Verify the screen
   recovers without losing the current cart or selected address.
3. Reopen the app and verify the cart, session preferences, locale, and selected
   address persistence appropriate to the active data mode.

Record the build, platform, data mode, locale, and any failed step with a
screenshot. Run the staging-only cash-on-delivery automation described in
[`.maestro/README.md`](../../.maestro/README.md) separately; it intentionally
creates a staging order and must not run against production.
