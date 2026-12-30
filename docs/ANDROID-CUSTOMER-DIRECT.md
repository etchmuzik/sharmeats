# Sharm Eats Direct for Android

The official website and Google Play have independent Android update paths.
Both use the Customer production backend, the existing Firebase project and
the Customer Expo project. Neither build needs a tester invitation to compile.

| | Official website | Google Play |
|---|---|---|
| EAS profile | `direct` | `production` |
| Package | `eg.sharmeats.customer.direct` | `eg.sharmeats.customer` |
| Release artifact | Signed APK | Upload-signed AAB |
| Update channel | `direct` | `production` |
| Runtime | App version followed by `-direct` | App version |
| Example link | `sharmeats-direct:///orders` | `sharmeats:///orders` |

## Build a website update

1. Start from the intended clean release commit. Keep the same Direct signing
   identity for every update. Its public certificate SHA-256 is
   `86e2a4eea00acaca285fae3268cffbae314cf226df96eaca9d021d3b09cf5daa`.
   Stop if the certificate differs. Keep the keystore and its backup private.
2. Verify the Direct Firebase client in the production file variable
   `GOOGLE_SERVICES_JSON_DIRECT`, the matching FCM V1 assignment in EAS, and
   the Android package and SHA-1 restriction on the production Maps SDK key.
   Keep the existing Play client and its restrictions.
3. From `apps/customer`, run `npm ci`, `npm test` and `npm run typecheck`.
   Supply EAS local credentials in a temporary owner-only `credentials.json`
   referencing the Direct keystore. Use the EAS cloud builder with
   `eas build --platform android --profile direct --non-interactive`.
   Remove the temporary credential file when the submission finishes. Never
   put passwords or encoded keystores in shell arguments, logs or Git.
4. Check the resulting APK with `apksigner verify --verbose --print-certs`,
   `aapt2 dump badging` and `shasum -a 256`. Use the offline fail-closed gate
   from the repository root, with explicit intended version and build:

   ```bash
   node scripts/verify-direct-apk.mjs /private/path/candidate.apk 1.2.6 5 \
     "$ANDROID_HOME/build-tools/36.0.0"
   ```

   It rejects unsigned, mismatched signer/package/version, non-increasing
   builds, debug/test APKs and minimum SDK drift, and prints candidate
   manifest JSON without changing files or uploading anything. If a minimum
   OS or signing policy change is intended, review that change first. A PASS
   is not a release approval. Separately verify supported ABIs, Firebase app ID,
   production backend, Direct update runtime and channel. Reject debug,
   staging and fixture builds.
5. On a clean Android device without a tester account, check the installer,
   guest start, restaurant browsing, delivery location and deep links. Test
   installing the higher version over the previous Direct version and confirm
   local state survives. Keep Play Protect enabled.
6. Upload only the verified APK to a new versioned path under
   `https://sharmeats.online/app/`. Verify the complete public response
   against the local digest before enabling download links. Follow the
   website release steps in `landing/README.md`. Keep earlier files intact.
   A rollback of the website links does not downgrade installed applications.
   Supply a higher signed version code for an app fix.

For a compatible JavaScript update, set `SHARMEATS_DISTRIBUTION=direct` and use
the Android platform, Direct channel (`direct`) and production environment.
Check that the runtime matches the installed Direct version before publishing.
Changes to native modules or permissions require a new APK.

The Play track stays independent. Use the existing Play upload key and check
the target track before submission. The internal draft submit preset does
not publish a closed release. Never distribute a protected Play test download
as the website APK.
