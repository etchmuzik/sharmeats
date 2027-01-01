# Sharm Eats pickup operations

Customers choose Sharm Eats Mart, Sharm Eats Grocery or Sharm Eats Pharmacy and a saved delivery pin. Operations manages one dedicated pickup slot per brand per zone. A warehouse or an authorized partner can run a slot. The operator's independent restaurant, menu, contracts and payout stay separate. Using a partner as a supplier requires a commercial arrangement outside the merchant settlement flow. Company sales remain classified as `own_brand`.

## Register a site

1. With an MFA admin account, open [Onboarding](https://admin.sharmeats.online/onboarding/) and select **Sharm Eats pickup sites**. Match the brand and zone to the actual loading entrance. Verify the operator against the signed site agreement.
2. Use the existing merchant operator's verified email or mobile. Confirm the exact profile, address, actual coordinates, Egyptian mobile and authorization reference. The reference points to the evidence on file. Keep secrets, bank details and document images out of this field. Submission grants that operator manager access for this site and leaves it hidden and closed.
3. The admin can enter the verified company account once for an empty, pending site. The operator cannot set it. This records the account for the existing readiness check and sends no payment. Stop and reconcile any mismatch with operations before proceeding.
4. In [Merchant](https://merchant.sharmeats.online/), the operator selects the application by brand and zone. Review and accept the terms, complete the requested papers and check prices and units for that site. A catalogue reference price does not establish available stock.
5. In Onboarding, review the actual products and service checklist. The operator marks only reviewed, physically available products on sale. Pharmacy requires document review and owner sign-off against the current licence. Its catalogue is limited to allowed personal care and hygiene items.
6. Check store alerts, delivery fees, staffed dispatch or automatic dispatch, and available drivers in range. Test the real pickup and delivery flow with the team under the [pilot procedure](PILOT-LIFECYCLE-TEST.md). Record actual device results separately from automated tests.
7. An authorized service launch and a branch approval are separate actions. Moving a private service to public clears private approvals. Review the submitted sites again for the public stage. Approval publishes closed. The authorized operator opens the site separately.

## Routing and recovery

The server chooses the eligible site closest to the saved pin by geographic distance. The delivery zone breaks a true tie, followed by the site ID. Range, fee coverage, hours, pause, cash acceptance, current operator, licence where applicable and at least one sellable product all matter. Range applies per address. One open site does not establish citywide coverage.

The selected menu, prices, cart, order and pickup stay with that site. A later stock change never moves a basket to another operator. If an operator is suspended, their site stops qualifying for new routes and orders. Handle any existing orders with dispatch. Close the affected site and escalate any changed registration details for verification.

For rollback, close affected sites and restore the previous dashboard versions. Run the 340 rollback before 339 in a transaction. Both preserve business records. Rolling back 339 restores the earlier area-first resolver and removes its registration checks, so keep the affected sites closed.
