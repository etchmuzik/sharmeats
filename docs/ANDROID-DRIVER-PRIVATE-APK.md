# Private Android driver APK — production pilot only

This is **not** an open public download, customer APK, a development client,
review fixture, or the isolated staging rider. The dedicated `rider-private`
EAS profile uses the production driver package, backend, Firebase project and
existing remote EAS Android key, with a private Android APK and OTA disabled.
It does not change the Play or iOS release profiles.

Build only from a reviewed clean commit after checking included build capacity,
existing signing and production EAS environment. Do not generate/replace keys,
change Firebase/project settings, or submit anything to a store. Check that
`GOOGLE_SERVICES_JSON` includes the production driver package and Firebase
project, and that the production environment contains the matching public
Supabase anon JWT. The worker configuration refuses an incorrect file, backend,
privileged key, platform, or review-enabled build.

```sh
cd apps/driver
npm ci
npm test
npm run typecheck
eas build --platform android --profile rider-private --non-interactive --no-wait
```

Before distributing, download the APK privately and verify:

- `aapt2 dump badging`: `eg.sharmeats.driver`, expected version, new increasing
  version code and no debug/test flags. Ensure the artifact is an APK.
- `apksigner verify --verbose --print-certs`: exactly one existing EAS
  signer (SHA-256 `5b7dc7c266c60994920b600a5c558211e858ddfa2caecfef2887179ebe09a8c2`)
  and a verified modern APK signing scheme. If mismatched, stop.
- Verify full file checksum and record immutable artifact ID, source commit,
  signing fingerprint, and test handset/OS. Verify the private runtime is
  isolated and OTA disabled. Do not publish the artifact as the public app.
- On an approved rider account and physical Android device, confirm genuine
  sign-in, the real rider screen (review accounts cannot open sample shifts in
  this variant), permission prompts, notification test and actual locked-screen
  offer, background GPS while online and stopped when offline, and no real
  dispatch until operations approves a controlled delivery.
- This APK uses the same package as Play; Play may sign its delivered APK with
  a different certificate from the upload/EAS key. Use a clean, authorized
  device without that package initially. Any upgrade over an installed build
  requires both signer and version compatibility. If Android refuses an
  install, stop; do not uninstall or clear rider data to make it fit, and keep
  Play Protect enabled. A later migration to Play requires its own verified
  signing/upgrade test.

The install link is private until the signer, backend and device checks pass.
