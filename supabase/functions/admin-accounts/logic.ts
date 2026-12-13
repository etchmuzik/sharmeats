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

export function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function parseRider(body: Record<string, unknown>): Parsed<RiderInput> {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const vehicle = typeof body.vehicle === 'string' ? body.vehicle : 'scooter';
  const plate = typeof body.plate === 'string' ? body.plate.trim() : '';
  if (name.length < 2 || name.length > 80) return { ok: false, error: 'invalid_name' };
  const digits = phoneDigits(phone);
  if (digits.length < 10 || digits.length > 15) return { ok: false, error: 'invalid_phone' };
  if (rawEmail && !EMAIL_RE.test(rawEmail)) return { ok: false, error: 'invalid_email' };
  if (!(VEHICLES as readonly string[]).includes(vehicle)) return { ok: false, error: 'invalid_vehicle' };
  if (plate.length > 20) return { ok: false, error: 'invalid_plate' };
  return { ok: true, value: { name, phone, email: rawEmail || null, vehicle: vehicle as Vehicle, plate } };
}

export function riderLoginEmail(input: Pick<RiderInput, 'email' | 'phone'>): string {
  return input.email ?? `rider-${phoneDigits(input.phone)}@${RIDER_LOGIN_DOMAIN}`;
}

export function parseOwner(body: Record<string, unknown>): Parsed<{ email: string; restaurantId: string }> {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const restaurantId = typeof body.restaurant_id === 'string' ? body.restaurant_id.trim() : '';
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'invalid_email' };
  if (!/^[0-9a-f-]{36}$/i.test(restaurantId)) return { ok: false, error: 'invalid_restaurant' };
  return { ok: true, value: { email, restaurantId } };
}

// No 0/O, 1/l/I: these passwords are read out to a rider or owner.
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
  if (m.includes('REFUSING_TO_DEMOTE_OPERATOR')) return { status: 409, error: 'operator_account' };
  if (m.includes('RESTAURANT_NOT_FOUND')) return { status: 404, error: 'restaurant_not_found' };
  return { status: 500, error: 'failed' };
}
