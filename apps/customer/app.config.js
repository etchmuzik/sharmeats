// Expo reads this in preference to app.json when both exist. app.json remains
// the single source of truth for everything static; this file adds only what
// cannot be expressed there.
//
// WHY IT EXISTS: Android push needs google-services.json present at build time.
// That file is not in this repository and should not be — the repo is public,
// and while Google does not class google-services.json as a secret, publishing
// the project number and API key invites nuisance abuse of the FCM quota for no
// benefit. It is supplied instead as a file-type EAS environment variable,
// GOOGLE_SERVICES_JSON, which EAS materialises on the build worker and exposes
// to the build as a path.
//
// WHY IT IS CONDITIONAL, and this is the important part: setting
// googleServicesFile to a path that does not exist fails the Android build
// outright. Until the file is uploaded, omitting the key entirely is the only
// safe state for local/preview work — it leaves the resolved config
// byte-identical to what app.json alone produced. A production build fails
// below when either Android integration is absent; silently publishing a build
// with no push or blank map tiles is not a safe fallback.
//
// Setup steps: docs/ANDROID-PUSH-FCM.md

const appJson = require('./app.json');

module.exports = () => {
  const expo = { ...appJson.expo };
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  const mapsApiKey = process.env.GOOGLE_MAPS_API_KEY_ANDROID;
  // This opt-in is limited to disposable local/CI builds, never an EAS profile.
  const privateQaFixtures = process.env.SHARMEATS_PRIVATE_QA_FIXTURES === '1';
  if (privateQaFixtures && process.env.EAS_BUILD_PROFILE) {
    throw new Error('Private QA fixtures cannot be enabled in an EAS build');
  }
  if (privateQaFixtures) {
    expo.updates = { ...expo.updates, enabled: false };
  }

  // Both values are consumed ONLY under expo.android below, so the gate is
  // scoped to an Android production build. Failing an iOS production build on
  // a missing Android key would break the release path (and burn a capped
  // build credit after upload) for a value that build never reads.
  if (
    process.env.EAS_BUILD_PROFILE === 'production' &&
    process.env.EAS_BUILD_PLATFORM === 'android'
  ) {
    const missing = [
      !googleServicesFile && 'GOOGLE_SERVICES_JSON',
      !mapsApiKey && 'GOOGLE_MAPS_API_KEY_ANDROID',
    ].filter(Boolean);
    if (missing.length > 0) {
      throw new Error(
        `Customer production build is missing required EAS environment: ${missing.join(', ')}`,
      );
    }
  }

  if (googleServicesFile) {
    expo.android = { ...expo.android, googleServicesFile };
  }

  // Google Maps on Android. react-native-maps needs an API key baked into the
  // Android manifest; without it every MapView renders a blank grey tile —
  // which is exactly what the first Play internal tester hit on 2026-08-03 in
  // the address pin picker and the live order-tracking map. iOS is unaffected
  // (Apple Maps, no key), which is why this shipped unnoticed: MapPinPicker's
  // own comment said "Android would need a Google Maps key" and nothing
  // enforced it. Same conditional pattern as the FCM file above, and for the
  // same reason: absent env var stays optional for local/preview config, while
  // the production profile is rejected above.
  //
  // The key is restricted (Android apps, this package + SHA-1) in the Google
  // console; a Maps key ships inside every APK by design, so restriction, not
  // secrecy, is what protects it.
  // The embedded Android app can render delivery details without constructing
  // the native Google map when a local or preview build omits its credential.
  expo.extra = { ...expo.extra, androidMapsConfigured: Boolean(mapsApiKey), privateQaFixtures };
  if (mapsApiKey) {
    expo.android = {
      ...expo.android,
      config: {
        ...(expo.android || {}).config,
        googleMaps: { apiKey: mapsApiKey },
      },
    };
  }

  return { ...appJson, expo };
};
