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

const { readFileSync } = require('node:fs');
const appJson = require('./app.json');

const directPackage = 'eg.sharmeats.customer.direct';

function firebaseConfig(path, variable) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // File paths and parser messages can include sensitive EAS material.
    throw new Error(`Invalid Firebase config in ${variable}`);
  }
}

function checkDirectRelease(servicesFile) {
  const env = process.env;
  if (
    env.EXPO_PUBLIC_USE_SUPABASE !== 'true' ||
    env.EXPO_PUBLIC_SUPABASE_URL !== 'https://ilqpsebcfbaoaogimhud.supabase.co' ||
    !env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    env.EXPO_PUBLIC_PAYMENTS_CARD_ENABLED !== 'false' ||
    env.EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED !== 'false'
  ) {
    throw new Error('Direct releases require the production backend and payment settings');
  }
  const direct = firebaseConfig(servicesFile, 'GOOGLE_SERVICES_JSON_DIRECT');
  const client = direct.client?.find(c => c.client_info?.android_client_info?.package_name === directPackage);
  if (!client?.client_info?.mobilesdk_app_id || !client.api_key?.some(key => key.current_key) ||
      !direct.project_info?.project_number || !direct.project_info?.project_id) {
    throw new Error('GOOGLE_SERVICES_JSON_DIRECT must contain the Direct Android Firebase client');
  }
  if (env.GOOGLE_SERVICES_JSON) {
    const play = firebaseConfig(env.GOOGLE_SERVICES_JSON, 'GOOGLE_SERVICES_JSON');
    if (direct.project_info.project_number !== play.project_info?.project_number ||
        direct.project_info.project_id !== play.project_info?.project_id) {
      throw new Error('Direct and Play must use the same production Firebase project');
    }
  }
}

module.exports = () => {
  const expo = { ...appJson.expo };
  // EAS sets this on the worker. Expo embeds extra in the manifest.
  const commit = process.env.EAS_BUILD_GIT_COMMIT_HASH || process.env.EXPO_PUBLIC_GIT_SHA;
  if (commit && /^[0-9a-f]{40}$/i.test(commit)) expo.extra = { ...expo.extra, releaseCommit: commit };
  // EAS CLI resolves the package locally using profile env, before it has
  // access to worker-only secret files. Use this marker for Direct OTA too.
  const profile = process.env.EAS_BUILD_PROFILE;
  const platform = process.env.EAS_BUILD_PLATFORM;
  const direct = process.env.SHARMEATS_DISTRIBUTION === 'direct' || profile === 'direct';
  // This isolated build branch produces an unsigned file for the Direct key owner.
  const handoff = process.env.SHARMEATS_UNSIGNED_HANDOFF === '1';
  if (handoff && (!direct || (profile && profile !== 'preview') || (platform && platform !== 'android'))) {
    throw new Error('The signing handoff requires the dedicated Direct Android job');
  }
  if (direct) {
    if ((profile && profile !== 'direct' && !handoff) || (platform && platform !== 'android')) {
      throw new Error('Direct distribution is only available for the direct Android profile');
    }
    expo.name = 'Sharm Eats Direct';
    expo.scheme = 'sharmeats-direct';
    expo.android = { ...expo.android, package: directPackage };
    if (handoff) {
      expo.android.versionCode = 4;
      expo.plugins = [...expo.plugins, './plugins/withUnsignedHandoff'];
    }
    expo.runtimeVersion = `${expo.version}-direct`;
    expo.updates = { ...expo.updates, requestHeaders: { 'expo-channel-name': 'direct' } };
  }
  const servicesVariable = direct ? 'GOOGLE_SERVICES_JSON_DIRECT' : 'GOOGLE_SERVICES_JSON';
  const googleServicesFile = process.env[servicesVariable];
  const mapsApiKey = process.env.GOOGLE_MAPS_API_KEY_ANDROID;
  // This opt-in is limited to disposable local/CI builds, never an EAS profile.
  const privateQaFixtures = process.env.SHARMEATS_PRIVATE_QA_FIXTURES === '1';
  if (privateQaFixtures && (profile || direct)) {
    throw new Error('Private QA fixtures cannot be enabled in an EAS build');
  }
  if (privateQaFixtures) {
    expo.updates = { ...expo.updates, enabled: false };
  }

  // Both values are consumed ONLY under expo.android below, so the gate is
  // scoped to an Android production build. Failing an iOS production build on
  // a missing Android key would break the release path (and burn a capped
  // build credit after upload) for a value that build never reads.
  if ((profile === 'production' || direct) && platform === 'android') {
    const missing = [
      !googleServicesFile?.trim() && servicesVariable,
      !mapsApiKey?.trim() && 'GOOGLE_MAPS_API_KEY_ANDROID',
    ].filter(Boolean);
    if (missing.length > 0) {
      throw new Error(
        `Customer production build is missing required EAS environment: ${missing.join(', ')}`,
      );
    }
    if (direct) checkDirectRelease(googleServicesFile);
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
