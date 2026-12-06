// Destination numbers for WhatsApp sign-in codes, and the country allowlist that keeps
// codes (and their per-message cost) to the markets Sharm Eats actually serves.

/**
 * Calling codes allowed by default: Egypt, Sharm's main tourist markets and the Gulf.
 * Override with the WHATSAPP_OTP_COUNTRIES function secret.
 */
export const DEFAULT_ALLOWED_COUNTRIES: readonly string[] = [
  "20", // Egypt
  "44", // United Kingdom
  "49", // Germany
  "39", // Italy
  "7", // Russia, Kazakhstan
  "48", // Poland
  "380", // Ukraine
  "420", // Czechia
  "40", // Romania
  "36", // Hungary
  "33", // France
  "31", // Netherlands
  "32", // Belgium
  "34", // Spain
  "41", // Switzerland
  "43", // Austria
  "966", // Saudi Arabia
  "971", // United Arab Emirates
  "965", // Kuwait
  "974", // Qatar
  "962", // Jordan
];

const EGYPTIAN_MOBILE = /^201[0125]\d{8}$/;
/** E.164 without the plus: a non-zero first digit, 8–15 digits in all. */
const INTERNATIONAL = /^[1-9]\d{7,14}$/;

/**
 * Convert the destination Supabase Auth sends (international digits, no +) to
 * WhatsApp's format, or null when it is malformed. Local forms (010…) and a trunk 0
 * after the country code (+20 0100…) are refused, not repaired: Supabase keys the
 * account on the number as stored, so repairing it here would text a number that
 * differs from the account's. The app normalizes them before sign-in.
 */
export function toWhatsAppNumber(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  // Egypt (+20): only full mobiles (010/011/012/015); landlines can't receive WhatsApp codes.
  if (digits.startsWith("20")) return EGYPTIAN_MOBILE.test(digits) ? digits : null;
  return INTERNATIONAL.test(digits) ? digits : null;
}

export function isAllowedCountry(number: string, allowed: readonly string[]): boolean {
  return allowed.some((code) => number.startsWith(code));
}

/**
 * Parse "20, 44,+49" into calling codes. Unset or blank means the default list; any
 * malformed entry returns null so a typo fails closed instead of widening the list.
 */
export function parseCountryList(raw: string | undefined): readonly string[] | null {
  if (!raw?.trim()) return DEFAULT_ALLOWED_COUNTRIES;
  const codes = raw.split(",").map((entry) => entry.trim().replace(/^\+/, ""));
  // One-digit calling codes exist only for +1 and +7; "2" would match +20…+299.
  return codes.every((code) => /^(?:[17]|[2-9]\d{1,2})$/.test(code)) ? codes : null;
}
