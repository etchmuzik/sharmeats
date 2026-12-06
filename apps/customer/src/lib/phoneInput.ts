const EGYPTIAN_LOCAL_MOBILE = /^01[0125]\d{8}$/;
/** +20 followed by an Egyptian mobile written with its trunk 0 (+20 0100…). */
const EGYPTIAN_TRUNK_MOBILE = /^2001[0125]\d{8}$/;

/**
 * Normalize a typed phone number to E.164 (+ and digits) before asking for a sign-in
 * code. The sign-in field starts with "+", so a leading + says nothing about intent:
 * "00" is read as the international prefix and a full Egyptian mobile typed locally
 * (010…) gets +20, with or without the +. Any other leading 0 is left in place, so the
 * server refuses it instead of sending a tourist's code to an Egyptian number.
 */
export function toE164(input: string): string {
  const digits = input.replace(/\D/g, '');
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (EGYPTIAN_LOCAL_MOBILE.test(digits)) return `+20${digits.slice(1)}`;
  if (EGYPTIAN_TRUNK_MOBILE.test(digits)) return `+20${digits.slice(3)}`;
  return `+${digits}`;
}
