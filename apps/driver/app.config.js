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
// outright. For local and preview work, omitting the key leaves the resolved
// config byte-identical to app.json. A production Android driver build is
// different: it must refuse to build without FCM rather than ship a courier
// app that cannot receive job offers.
//
// Setup steps: docs/ANDROID-PUSH-FCM.md

const appJson = require('./app.json');
const { readFileSync } = require('node:fs');
const prodRef = 'ilqpsebcfbaoaogimhud';
const prodUrl = 'https://' + prodRef + '.supabase.co';
const driverPackage = 'eg.sharmeats.driver';

function checkPrivateRelease(expo, file) {
  if (process.env.EXPO_PUBLIC_RIDER_PRIVATE_BUILD !== '1') throw new Error('Private rider release must disable review shifts');
  if (!file?.trim()) throw new Error('Private rider Android release is missing GOOGLE_SERVICES_JSON');
  let firebase;
  try { firebase = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('Private rider Android release needs a readable Firebase configuration file'); }
  if (expo.android.package !== driverPackage || firebase?.project_info?.project_id !== 'sharm-eats' ||
      !firebase?.project_info?.project_number || !Array.isArray(firebase?.client) ||
      !firebase.client.some(entry => entry?.client_info?.android_client_info?.package_name === driverPackage &&
        entry.client_info?.mobilesdk_app_id && entry.api_key?.some(key => key.current_key))) {
    throw new Error('Private rider Firebase configuration must match the production driver Android client and project');
  }
  if (process.env.EXPO_PUBLIC_SUPABASE_URL !== prodUrl || process.env.EXPO_PUBLIC_USE_SUPABASE !== 'true') {
    throw new Error('Private rider release must target the production backend');
  }
  let claims;
  try { claims = JSON.parse(Buffer.from(process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY.split('.')[1], 'base64url').toString('utf8')); }
  catch { throw new Error('Private rider release needs the existing public Supabase anon JWT'); }
  if (claims?.ref !== prodRef || claims?.role !== 'anon') {
    throw new Error('Private rider release must use the production public anon key, never a privileged or staging key');
  }
}

module.exports = () => {
  const expo = { ...appJson.expo };
  const commit = process.env.EAS_BUILD_GIT_COMMIT_HASH || process.env.EXPO_PUBLIC_GIT_SHA;
  if (commit && /^[0-9a-f]{40}$/i.test(commit)) expo.extra = { ...expo.extra, releaseCommit: commit };
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  const profile = process.env.EAS_BUILD_PROFILE;
  const platform = process.env.EAS_BUILD_PLATFORM;
  const privateRider = profile === 'rider-private' || process.env.SHARMEATS_RIDER_PRIVATE === '1';

  if (privateRider) {
    if ((profile && profile !== 'rider-private') || (platform && platform !== 'android')) {
      throw new Error('The private rider APK is only for the dedicated Android profile');
    }
    // Keep the production iOS and Play OTA paths independent. Private riders
    // receive an explicitly reviewed, signed replacement APK only.
    expo.runtimeVersion = expo.version + '-rider-private';
    expo.updates = { ...expo.updates, enabled: false, requestHeaders: { 'expo-channel-name': 'rider-private' } };
    if (platform === 'android') checkPrivateRelease(expo, googleServicesFile);
  }

  if (
    process.env.EAS_BUILD_PROFILE === 'production' &&
    process.env.EAS_BUILD_PLATFORM === 'android' &&
    !googleServicesFile
  ) {
    throw new Error(
      'Driver production Android build is missing required EAS environment: GOOGLE_SERVICES_JSON',
    );
  }

  if (googleServicesFile) {
    expo.android = { ...expo.android, googleServicesFile };
  }

  return { ...appJson, expo };
};
