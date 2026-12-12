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
const STAGING_PROJECT = 'pyrncwbdavitwbmnnfds';
const STAGING_URL = `https://${STAGING_PROJECT}.supabase.co`;
const STAGING_PACKAGE = 'eg.sharmeats.driver.staging';

function assertStagingBackend() {
  if (process.env.EXPO_PUBLIC_SUPABASE_URL !== STAGING_URL) {
    throw new Error('Rider staging requires its exact Supabase staging URL');
  }
  let claims;
  try {
    const key = process.env.RIDER_STAGING_SUPABASE_ANON_KEY || '';
    const parts = key.split('.');
    if (parts.length !== 3 || parts.some((part) => !part)) throw new Error();
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('Rider staging requires the staging Supabase legacy anon JWT');
  }
  if (claims?.ref !== STAGING_PROJECT || claims.role !== 'anon') {
    throw new Error('Rider staging requires an anon key for the staging project; privileged and other-project keys are not allowed');
  }
  return process.env.RIDER_STAGING_SUPABASE_ANON_KEY;
}

function assertStagingFirebase(file) {
  if (!file || !process.env.RIDER_STAGING_FIREBASE_PROJECT_ID) {
    throw new Error('Rider staging requires configured Firebase project and google-services.json EAS file');
  }
  let firebase;
  try {
    firebase = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Rider staging Firebase config is unreadable or invalid JSON');
  }
  if (firebase?.project_info?.project_id !== process.env.RIDER_STAGING_FIREBASE_PROJECT_ID) {
    throw new Error('Rider staging Firebase config belongs to the wrong project');
  }
  if (!Array.isArray(firebase?.client) || !firebase.client.some(
    (client) => client?.client_info?.android_client_info?.package_name === STAGING_PACKAGE &&
      client.client_info.mobilesdk_app_id,
  )) {
    throw new Error('Rider staging Firebase config has no client for the staging Android package');
  }
}


module.exports = () => {
  const expo = { ...appJson.expo };
  const remoteProfile = process.env.EAS_BUILD_PROFILE;
  const stageFlag = process.env.EXPO_PUBLIC_SHARMEATS_RIDER_STAGING === '1';
  if (remoteProfile && stageFlag !== (remoteProfile === 'rider-staging')) {
    throw new Error('Rider staging build profile and variant flag do not match');
  }
  if (stageFlag) {
    const stagingAnonKey = assertStagingBackend();
    if (process.env.EAS_BUILD_PLATFORM && process.env.EAS_BUILD_PLATFORM !== 'android') {
      throw new Error('Rider staging is Android-only');
    }
    const file = process.env.RIDER_STAGING_GOOGLE_SERVICES_JSON;
    // Secret file variables are only available on the EAS worker, not when
    // the CLI resolves the app identifier to select signing credentials.
    if (process.env.EAS_BUILD === 'true' || remoteProfile === 'rider-staging' || file) {
      assertStagingFirebase(file);
    }
    expo.name = 'Sharm Eats Driver Staging';
    expo.scheme = 'sharmeatsdriver-staging';
    expo.updates = { enabled: false };
    // This is the public, RLS-protected anon JWT, intentionally in the bundle.
    expo.extra = { ...expo.extra, riderStaging: { url: STAGING_URL, anonKey: stagingAnonKey } };
    expo.android = {
      ...expo.android,
      package: STAGING_PACKAGE,
      ...(file ? { googleServicesFile: file } : {}),
    };
    return { ...appJson, expo };
  }
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;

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
