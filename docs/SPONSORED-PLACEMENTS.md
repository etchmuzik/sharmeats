# Selling sponsored restaurant placements

**Pilot proposal · 13 December 2026**

Release the database changes, admin dashboard and customer app before taking a paid booking. The prices below are examples for a first sales conversation. The software has no preset rates.

## What a restaurant can buy

| Placement | What customers see | Suggested seven-day test fee |
|---|---|---:|
| Home | A Sponsored card below the cuisine shortcuts, above reorders and Explore | EGP 1,500 |
| Browse | The first matching restaurant under Recommended, below any dish results | EGP 1,000 |

Each screen has one position per Cairo calendar day. A restaurant can book both with two reservations. Selling both every week for four weeks at these example prices would bring in **EGP 10,000 in gross fees** before refunds and costs. This assumes eight paid bookings. Compare renewals and actual collections with the available weeks before changing prices.

The card uses the restaurant’s existing image, name, menu link and service information. Restaurants must be active third-party food partners. Their card only appears while they are open. Browse respects searches, cuisine and dietary filters. Sorting by rating, speed or delivery fee removes the paid position. A booking does not change ratings, Gold benefits, editorial Featured eligibility or the price the customer pays.

## Booking and collection

1. With a verified admin account, open **Catalogue → Sponsored placements** (`/sponsored`). Check the partner’s photo, opening hours and menu before quoting.
2. Choose the restaurant, first day, last day and position. Both days count. Enter the **total** agreed fee in whole EGP for the entire period. Reserve the slot. An unpaid reservation holds those dates and stays hidden. Cancel unused holds promptly.
3. Collect the fee separately. Select **Record payment** once the full amount arrives. A future booking starts on its first day. A late payment leaves the original end date unchanged. Refresh after any interrupted action before trying again.
4. To stop an unexpired booking or correct its terms, cancel it. This releases the dates. For a paid cancellation, return the full fee separately and select **Record refund**. These buttons record completed transactions. They do not move money. Make a new booking for revised terms.
5. Review the partner’s own totals after the period. Share the slot, dates, estimated views and menu taps. Avoid sending the full dashboard to a merchant because it includes other restaurants’ prices.

## Reading the report

- **Booked fees** include current unpaid holds and paid bookings. Cancelled bookings and expired unpaid holds are excluded.
- **Received less refunds** counts manually recorded collections less recorded refunds. **Awaiting refund** is the portion still due back to partners. Keep sponsorship receipts separate from order revenue, driver cash and restaurant statements.
- A **view** is reported once per focused screen visit when at least half the card is visible after scrolling settles for half a second, or on a direct tap. A **tap** opens the restaurant. Tap rate is taps divided by views. These are best-effort client reports, unsuitable for per-click billing, unique reach or order attribution.
- The app sends the slot for selection and the booking ID and event type for counts. The counters contain no customer identity, search text, order history or coordinates. No advertising SDK is involved.

## Before releasing

- Verify migration **288** and its dependencies on staging. Check the target database ledger against the [database release runbook](DATABASE-RELEASE-RUNBOOK.md) before applying the reviewed migration. A fresh install has no bookings.
- Review the customer privacy copy and the actual store advertising and data declarations for the submission build. Ship the admin and customer changes. Earlier customer builds do not show the placements.
- Test a reservation, payment, closure, reopening, cancellation and refund with fixtures on staging. Verify both screens on the intended devices in English and Arabic. A focused screen normally refreshes every minute. Old placement responses are dropped on expiry and after at most two minutes without a successful refresh.
