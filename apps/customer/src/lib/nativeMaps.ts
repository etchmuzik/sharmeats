import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

export function nativeMapUnconfigured(): boolean {
  // OTA environment variables can differ from the installed APK. Only trust
  // this build marker for the embedded configuration it describes.
  const embedded = !Updates.isEnabled || Updates.isEmbeddedLaunch;
  return Platform.OS === 'android' && embedded && Constants.expoConfig?.extra?.androidMapsConfigured === false;
}
