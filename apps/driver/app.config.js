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
// app that cannot receive job offers. The privately distributed APK must fail\n// closed in the same way.
//
// Setup steps: docs/ANDROID-PUSH-FCM.md

const { readFileSync } = require('node:fs');
const appJson = require('./app.json');

module.exports = () => {
  const expo = { ...appJson.expo };
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;

  const isDriverRelease =
    ['production', 'rider-private'].includes(process.env.EAS_BUILD_PROFILE) &&
    process.env.EAS_BUILD_PLATFORM === 'android';
  if (isDriverRelease && !googleServicesFile) {
    throw new Error(
      `Driver ${process.env.EAS_BUILD_PROFILE} Android build is missing GOOGLE_SERVICES_JSON`,
    );
  }

  if (isDriverRelease && googleServicesFile) {
    let firebase;
    try {
      firebase = JSON.parse(readFileSync(googleServicesFile, 'utf8'));
    } catch {
      throw new Error('Driver Android build needs a readable Firebase configuration file');
    }
    const expectedPackage = expo.android.package;
    if (!Array.isArray(firebase?.client) || !firebase.client.some(
      (entry) => entry?.client_info?.android_client_info?.package_name === expectedPackage,
    )) {
      throw new Error('Firebase configuration does not include the driver Android package');
    }
  }

  if (googleServicesFile) {
    expo.android = { ...expo.android, googleServicesFile };
  }

  return { ...appJson, expo };
};
