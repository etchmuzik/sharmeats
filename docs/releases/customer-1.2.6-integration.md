# Customer 1.2.6 integration candidate — not released

This branch reconciles the customer-only release changes from PR #248
(`5ecdba1`) with the current main baseline (`a38a61d`). It retains the
subsequent prescription cart/checkout restriction, kitchen scheduling fixes,
and the current database, website and merchant changes on main. No production
migrations, store submissions or OTA updates are part of the integration.

The app version is aligned with the earlier 1.2.6 binary candidate. **Those
binaries are not builds of this integrated source.** The December 30 EAS
inventory contains iOS 75 and Play 45 at `1bc30de`, and an unsigned Direct 5 at
`33f523b`. Do not submit or distribute those files as this release. Review
the installed runtime/update policy before selecting any new build or runtime
identifier; build from the ultimately approved, clean commit.

Retained safety behavior:

- Prescription products remain non-orderable; any pending checkout must
  reconcile its existing receipt before a new order or cart replacement.
- Cash-ineligible venues cannot accept a new item while card payments are off;
  valid quantity limits and changed stock/allergy confirmations remain enforced.
- Meal and chef submissions use a durable retry identity and the confirmed
  account. Existing callback phone and portion caps are tested alongside
  recovery, including the original-contact behavior on a recovered booking.
- No new service is activated by these user-interface changes.

Release gates remain independent in #241–#247. A fresh signed build, actual
clean installation and in-place upgrade, device notifications/maps,
Arabic/English order handoff and store validation are still required.
