// Pure helpers for the admin-accounts function (no I/O, unit-tested).

export const VEHICLES = ['scooter', 'motorbike', 'bicycle', 'car'] as const;
export type Vehicle = (typeof VEHICLES)[number];

/** Riders sign in with an email. Many have none, so one is made from the phone
 *  number on a domain that receives no mail; the account is created confirmed,
 *  so nothing is ever sent there. */
export const RIDER_LOGIN_DOMAIN = 'riders.sharmeats.online';

export interface RiderInput {
  name: string;
  phone: string;
  email: string | null;
  vehicle: Vehicle;
  plate: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Matches private.partner_mobile in migration 295, including Egyptian and Persian digits.
// Reject arbitrary text and foreign prefixes instead of stripping invalid input.
export function egyptianMobile(phone: string): string | null {
  const compact = phone.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
    .replace(/[\s().-]/g, '');
  const match = compact.match(/^(?:\+20|0020|20|0)?(1[0125]\d{8})$/);
  return match ? `+20${match[1]}` : null;
}

export function parseRider(body: Record<string, unknown>): Parsed<RiderInput> {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const phone = typeof body.phone === 'string' ? egyptianMobile(body.phone) : null;
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const vehicle = typeof body.vehicle === 'string' ? body.vehicle : 'scooter';
  const plate = typeof body.plate === 'string' ? body.plate.trim() : '';
  if (name.length < 2 || name.length > 80) return { ok: false, error: 'invalid_name' };
  if (!phone) return { ok: false, error: 'invalid_phone' };
  if (rawEmail && (!EMAIL_RE.test(rawEmail) || rawEmail.endsWith('@' + RIDER_LOGIN_DOMAIN))) return { ok: false, error: 'invalid_email' };
  if (!(VEHICLES as readonly string[]).includes(vehicle)) return { ok: false, error: 'invalid_vehicle' };
  if (plate.length > 20) return { ok: false, error: 'invalid_plate' };
  return { ok: true, value: { name, phone, email: rawEmail || null, vehicle: vehicle as Vehicle, plate } };
}

export function riderLoginEmail(input: Pick<RiderInput, 'email' | 'phone'>): string {
  return input.email ?? `rider-${input.phone.slice(1)}@${RIDER_LOGIN_DOMAIN}`;
}

// No 0/O, 1/l/I: these passwords are handed to a rider.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A 12-character temporary password from a cryptographic source. */
export function temporaryPassword(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const out: string[] = [];
  while (out.length < 12) {
    for (const b of random(24)) {
      // Rejection sampling keeps every character equally likely.
      if (b < 256 - (256 % ALPHABET.length) && out.length < 12) out.push(ALPHABET[b % ALPHABET.length]);
    }
  }
  return out.join('');
}

/** Map a database refusal to a short code the dashboard shows in words. */
export function classifyRpcError(err: { message?: string } | null): { status: number; error: string } {
  const m = err?.message ?? '';
  if (m.includes('MFA_REQUIRED')) return { status: 403, error: 'mfa_required' };
  if (m.includes('NOT_AUTHORIZED') || m.includes('AUTH_REQUIRED')) return { status: 403, error: 'not_admin' };
  if (m.includes('RIDER_PHONE_EXISTS')) return { status: 409, error: 'rider_phone_exists' };
  if (m.includes('NOT_ELIGIBLE')) return { status: 409, error: 'not_eligible' };
  if (m.includes('INVALID_PHONE')) return { status: 400, error: 'invalid_phone' };
  return { status: 500, error: 'failed' };
}
