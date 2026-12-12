# Private Android rider APK

The `rider-private` EAS profile builds a signed, installable APK for staff. It does not submit to Google Play. It intentionally uses the configured live driver backend and production Firebase configuration, but a separate EAS Update channel. Do not use it for staging tests or enter synthetic accounts into it. Never share a review fixture, store AAB, or unrestricted build URL with the public. Check who can access the link before giving it to approved riders. Do not disable Play Protect to install it.

Before distributing: verify the APK’s package, version and signing compatibility with any existing installs. Confirm that the project has the correct Android Firebase app and Expo FCM V1 credential. Verify the end-to-end offer path on one representative rider phone using approved test conditions: permissions, go online and offline, locked-screen notification, tap and accept, background location while on duty, and pickup/delivery state. Also verify location stops when going offline. Record the build and one provider receipt; a receipt is not handset proof. Use a separately verified staging build and synthetic data for first validation. Never install a staging build over a rider’s working production app.

## iPhone listing copy to align with the privacy page

Replace “Location sharing only runs during an active delivery” with: “While you’re online, the app shares your location with dispatch to find nearby offers. During an active delivery, your location is also shared with the customer so they can track their order.” Keep the [driver privacy notice](https://sharmeats.online/privacy-driver/) as the detailed disclosure. This is listing copy only; it does not change location behavior.
