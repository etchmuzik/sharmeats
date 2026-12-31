import { Linking } from 'react-native';
import type { Locale } from './i18n';

// Only an explicit locale is sent. No email, phone, auth state, document,
// session identifier, or extra query parameter travels out of the app.
export function driverApplicationUrl(locale: Locale): string {
  return locale === 'ar'
    ? 'https://sharmeats.com/drive/?lang=ar'
    : 'https://sharmeats.com/drive/?lang=en';
}

/** Use the OS HTTPS handler directly on Android and iOS. No custom scheme or
 * canOpenURL manifest query is required. Return a localized UI-friendly result. */
export async function openDriverApplication(locale: Locale): Promise<boolean> {
  try {
    await Linking.openURL(driverApplicationUrl(locale));
    return true;
  } catch {
    return false;
  }
}
