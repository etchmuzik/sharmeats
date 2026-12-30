# Currency estimates during a shift

The customer pays in EGP. Foreign amounts in checkout are display estimates.
The same observations also convert foreign [Menyo menu imports](MENYO-INTEGRATION.md)
into the actual EGP menu prices. Review both uses before changing a rate.

## Check the four observations

From the repository root, run `node scripts/check-fx-health.mjs` before opening
and after any approved update. It reads the public production RPC over HTTPS
using the landing site's public browser configuration. No login, service key,
write, alert or scheduled job is needed. Run
`node --test scripts/check-fx-health.test.mjs` to check the script offline.

| Result | Shift action |
| --- | --- |
| Fresh | Check that the observation times match the approved source and expiry policy. |
| Expires within 24h | Assign a renewal owner and time before expiry. This early warning does not change the actual deadline. |
| Missing, duplicate, invalid, expired or planning only | Expect EGP-only checkout for affected quotes. Confirm the issue with the duty lead. Hold affected foreign menu imports pending review. |
| Check unavailable | Verify the connection and browser configuration. A failed read cannot establish freshness. |

The command exits 0 for usable observations including early warnings, 1 for
unusable observations and 2 if the check could not run. Record times in UTC.
The existing server sweep reports new problems and full recovery. An unchanged
problem may generate no new alert.

## Update and verify

1. Record who owns the shift, the approved source and permitted uses, the
   refresh frequency and the expiry window. Confirm whether any linked menu
   uses EUR, GBP, RUB or USD. Keep this information in the private operations log.
2. For each quote, verify **EGP for one foreign unit** against the source.
   An authorized admin can use the existing `admin_set_fx_rate` process with
   a reason and the approved expiry in hours. Its effective time is the time
   of entry. Do not enter an old observation to make it look current. If a
   jump is rejected, recheck direction and amount before escalating it.
   Keep private details out of observation notes.
3. Run the check again. Compare effective and expiry times. Preview any
   affected import and confirm the EGP prices before applying it.
4. On a customer device, hold one basket and address fixed. Switch display
   currency through EUR, GBP, RUB, USD and EGP. Verify the EGP total stays
   identical. Repeat with a cached estimate offline and confirm it disappears
   at expiry, then reconnect and revisit checkout to verify recovery.
   Do not submit an order during this check.

An offline cache is accepted only until the earlier of the server deadline
and 48 hours since retrieval. Old cached data without a deadline is excluded.
Validation alone does not establish the source's commercial approval.
