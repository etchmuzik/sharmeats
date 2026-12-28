const { withAppBuildGradle } = require('expo/config-plugins');

// Expo templates otherwise sign a release with the debug key. The signing
// kit checks that this APK is unsigned before using the original Direct key.
module.exports = config => withAppBuildGradle(config, result => {
  if (result.modResults.language !== 'groovy') throw new Error('Expected Groovy app build configuration');
  if (result.android?.package !== 'eg.sharmeats.customer.direct' ||
      process.env.SHARMEATS_UNSIGNED_HANDOFF !== '1' || process.env.SHARMEATS_DISTRIBUTION !== 'direct') {
    throw new Error('This handoff is only for Sharm Eats Direct');
  }
  const line = 'android.buildTypes.release.signingConfig = null';
  if (!result.modResults.contents.includes(line)) result.modResults.contents += '\n' + line + '\n';
  return result;
});
