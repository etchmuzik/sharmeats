# Driver app application entry

The logged-out Driver screen now distinguishes an approved driver's sign-in
from a new rider's application. The second action opens the official HTTPS
application site in the phone's browser:

- Arabic: https://sharmeats.com/drive/?lang=ar
- English: https://sharmeats.com/drive/?lang=en

No login details, identity, phone, document or other data is included in the
link. Support remains separate. Application review and account provisioning
remain with Sharm Eats operations. This change does not alter authentication,
permissions, review-mode access, or store/production environment settings.

The previously tested private Driver APK 1.1.1 (24), EAS build
`4cc7a9df-3923-4bc8-9227-cb806b7ae5f2`, commit
`d793497d30bc55bbe13d3cbd8bb2955e5de22e9c` (#274), does not include this
button. It is retained unchanged. A future private candidate needs both
#274's isolated signing/runtime guard and this change on the approved source;
verify the actual signature, version, native browser handoff on Android/iOS,
and the rider account/locked-screen offer/background GPS separately.
