/**
 * Legal links for the driver app.
 *
 * The real pages live on the marketing site (Next.js) and are the single source
 * of truth. Drivers get the DRIVER-specific privacy variant. We open them with
 * react-native Linking (already the app's link pattern — see navigation.ts), so
 * no new native dependency is added.
 */
import { Linking } from 'react-native';

const LEGAL_BASE = 'https://sharmeats.online';

export const LEGAL_URLS = {
  terms: `${LEGAL_BASE}/terms`,
  privacy: `${LEGAL_BASE}/privacy-driver`,
  /** Store listings require an in-app path to account deletion. */
  deleteAccount: `${LEGAL_BASE}/delete-account-driver`,
  support: 'mailto:support@sharmeats.online?subject=Driver%20app%20help',
} as const;

/** Open a legal page in the system browser. Best-effort — never throws. */
export async function openLegal(url: (typeof LEGAL_URLS)[keyof typeof LEGAL_URLS]): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    /* opening the browser is best-effort; never crash a screen over it */
  }
}
