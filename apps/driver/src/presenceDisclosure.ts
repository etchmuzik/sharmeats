import AsyncStorage from '@react-native-async-storage/async-storage';

const PRESENCE_DISCLOSURE_KEY = '@sharmeats/driver/presence-disclosure-v1';

/** Show the prominent background-location disclosure once, before permission. */
export async function ensurePresenceDisclosure(
  show: () => Promise<boolean>,
  web = false,
): Promise<boolean> {
  const key = web ? '@sharmeats/driver/foreground-disclosure-v1' : PRESENCE_DISCLOSURE_KEY;
  if ((await AsyncStorage.getItem(key).catch(() => null)) === 'accepted') {
    return true;
  }
  if (!(await show())) return false;
  await AsyncStorage.setItem(key, 'accepted').catch(() => undefined);
  return true;
}
