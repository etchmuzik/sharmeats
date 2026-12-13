const EGYPTIAN_LOCAL_MOBILE = /^01[0125]\d{8}$/;
/** +20 followed by an Egyptian mobile written with its trunk 0 (+20 0100…). */
const EGYPTIAN_TRUNK_MOBILE = /^2001[0125]\d{8}$/;

/** Arabic-Indic (٠–٩, U+0660–0669) and Eastern Arabic / Persian (۰–۹, U+06F0–06F9) digits. */
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

/**
 * Rewrite Arabic-Indic and Eastern Arabic digits as Latin 0–9. An Arabic keyboard types
 * ٠١٠… rather than 010…, and `\D` treats those as non-digits, so without this step a
 * number typed in Arabic was silently erased.
 */
export function toLatinDigits(input: string): string {
  return input.replace(ARABIC_DIGITS, (d) => {
    const code = d.charCodeAt(0);
    return String(code - (code >= 0x06f0 ? 0x06f0 : 0x0660));
  });
}

/** Only the digits of a typed value, with Arabic digits kept as Latin ones. */
export function phoneDigits(input: string): string {
  return toLatinDigits(input).replace(/\D/g, '');
}

/**
 * Normalize a typed phone number to E.164 (+ and digits) before asking for a sign-in
 * code. The sign-in field starts with "+", so a leading + says nothing about intent:
 * "00" is read as the international prefix and a full Egyptian mobile typed locally
 * (010…) gets +20, with or without the +. Any other leading 0 is left in place, so the
 * server refuses it instead of sending a tourist's code to an Egyptian number.
 */
export function toE164(input: string): string {
  const digits = phoneDigits(input);
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (EGYPTIAN_LOCAL_MOBILE.test(digits)) return `+20${digits.slice(1)}`;
  if (EGYPTIAN_TRUNK_MOBILE.test(digits)) return `+20${digits.slice(3)}`;
  return `+${digits}`;
}
