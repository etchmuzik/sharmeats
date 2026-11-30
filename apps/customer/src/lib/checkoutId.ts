// The order RPC uses a UUID for deduplication. Keep the JS fallback for devices
// where the native crypto module cannot initialize.
export function newCheckoutId(): string {
  try {
    // Lazy require so the native module is only touched here, never at module-eval.
    const crypto = require('expo-crypto') as { randomUUID?: () => string };
    const id = crypto?.randomUUID?.();
    if (id) return id;
  } catch {
    // fall through to JS fallback
  }
  // RFC4122-ish v4 from Math.random — fine for a request-dedup token.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
