// Pure helpers for the admin-accounts function (no I/O, unit-tested).

export const VEHICLES = ['scooter', 'motorbike', 'bicycle', 'car'] as const;
export type Vehicle = (typeof VEHICLES)[number];

/** Riders sign in with an email. Many have none, so one is made from the phone
 *  number they already know: 01001234567@sharmeats.com. It is a user name, not
 *  a mailbox; the account is created confirmed, so nothing is sent there. */
export const RIDER_LOGIN_DOMAIN = 'sharmeats.com';
/** Logins made before that. They keep working. */
const OLD_RIDER_LOGIN_DOMAIN = 'riders.sharmeats.online';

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
  if (rawEmail && (!EMAIL_RE.test(rawEmail) || [RIDER_LOGIN_DOMAIN, OLD_RIDER_LOGIN_DOMAIN].some((d) => rawEmail.endsWith('@' + d)))) return { ok: false, error: 'invalid_email' };
  if (!(VEHICLES as readonly string[]).includes(vehicle)) return { ok: false, error: 'invalid_vehicle' };
  if (plate.length > 20) return { ok: false, error: 'invalid_plate' };
  return { ok: true, value: { name, phone, email: rawEmail || null, vehicle: vehicle as Vehicle, plate } };
}

export function riderLoginEmail(input: Pick<RiderInput, 'email' | 'phone'>): string {
  return input.email ?? `0${input.phone.slice(3)}@${RIDER_LOGIN_DOMAIN}`;
}

// Small letters without vowels or l, and digits without 0 and 1: nothing to
// mistake for something else, no capitals to switch to, and no words by accident.
const LETTERS = 'bcdfghjkmnpqrstvwxyz';
const DIGITS = '23456789';

/** A password someone can read off a screen, like "hkmp-4827-wxyz". Random
 *  letters and digits from a cryptographic source, about 46 bits. */
export function temporaryPassword(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const pick = (from: string, count: number) => {
    let out = '';
    while (out.length < count) {
      for (const b of random(count * 2)) {
        // Rejection sampling keeps every character equally likely.
        if (b < 256 - (256 % from.length) && out.length < count) out += from[b % from.length];
      }
    }
    return out;
  };
  return [pick(LETTERS, 4), pick(DIGITS, 4), pick(LETTERS, 4)].join('-');
}

/** The secret in a private link: 160 random bits, in characters a chat app
 *  never cuts off the end of a link. */
export function linkToken(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(random(20), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What the database keeps in place of the secret. */
export async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface LoginTarget { kind: 'driver' | 'restaurant'; recordId: string; profileId: string | null }

/** Which login a request is about. The database decides whether it may be changed. */
export function parseLoginTarget(body: Record<string, unknown>): LoginTarget | null {
  const recordId = str(body.record_id);
  const profileId = str(body.profile_id) || null;
  if ((body.kind !== 'driver' && body.kind !== 'restaurant') || !UUID_RE.test(recordId)) return null;
  if (profileId ? !UUID_RE.test(profileId) : body.kind === 'restaurant') return null;
  return { kind: body.kind, recordId, profileId };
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

/** Restaurant owners onboarded in person get a login made from their mobile on
 *  a domain that receives no mail; it is created confirmed, so nothing is sent. */
export const OWNER_LOGIN_DOMAIN = 'owners.sharmeats.online';

export interface OnboardInput {
  ownerName: string;
  ownerPhone: string;
  ownerRole: 'owner' | 'manager';
  proof: string;
  restaurantId: string | null;
  name: string | null;
  phone: string | null;
  zone: string | null;
  lat: number | null;
  lng: number | null;
  address: string | null;
  payout: {
    method: 'bank' | 'wallet';
    holder: string;
    wallet: string | null;
    bankName: string | null;
    iban: string | null;
  } | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function parseOnboard(body: Record<string, unknown>): Parsed<OnboardInput> {
  const ownerName = str(body.owner_name);
  const ownerPhone = egyptianMobile(str(body.owner_phone));
  const ownerRole = body.owner_role === 'manager' ? 'manager' : body.owner_role === 'owner' || body.owner_role === undefined ? 'owner' : null;
  const proof = str(body.proof);
  const restaurantId = str(body.restaurant_id) || null;
  if (ownerName.length < 2 || ownerName.length > 80) return { ok: false, error: 'invalid_name' };
  if (!ownerPhone) return { ok: false, error: 'invalid_phone' };
  if (!ownerRole) return { ok: false, error: 'invalid_role' };
  if (proof.length < 6 || proof.length > 160) return { ok: false, error: 'proof_required' };
  if (restaurantId && !UUID_RE.test(restaurantId)) return { ok: false, error: 'restaurant_not_found' };

  let name: string | null = null, phone: string | null = null, zone: string | null = null;
  let lat: number | null = null, lng: number | null = null;
  if (!restaurantId) {
    name = str(body.name);
    phone = str(body.phone) || ownerPhone;
    zone = str(body.zone);
    lat = num(body.lat);
    lng = num(body.lng);
    if (name.length < 2 || name.length > 120) return { ok: false, error: 'invalid_restaurant_name' };
    if (!zone) return { ok: false, error: 'zone_required' };
    // No map fix is fine with a written address; the owner adds the pin later.
    if ((lat === null) !== (lng === null) || (lat === null && str(body.address).length < 5)) {
      return { ok: false, error: 'location_required' };
    }
  } else if (str(body.phone)) {
    phone = str(body.phone);
  }

  let payout: OnboardInput['payout'] = null;
  const method = str(body.payout_method);
  if (method) {
    if (method !== 'bank' && method !== 'wallet') return { ok: false, error: 'payout_required' };
    const holder = str(body.payout_holder);
    const wallet = method === 'wallet' ? egyptianMobile(str(body.payout_wallet)) : null;
    const iban = method === 'bank' ? str(body.payout_iban).replace(/\s/g, '').toUpperCase() : null;
    const bankName = method === 'bank' ? str(body.payout_bank_name) : null;
    if (holder.length < 2 || (method === 'wallet' && !wallet)
      || (method === 'bank' && (!/^EG\d{27}$/.test(iban ?? '') || (bankName ?? '').length < 2))) {
      return { ok: false, error: 'payout_required' };
    }
    payout = { method, holder, wallet, bankName, iban };
  }

  return {
    ok: true,
    value: {
      ownerName, ownerPhone, ownerRole, proof, restaurantId, name, phone, zone, lat, lng,
      address: str(body.address) || null, payout,
    },
  };
}

export function ownerLoginEmail(phone: string): string {
  return `owner-${phone.slice(1)}@${OWNER_LOGIN_DOMAIN}`;
}

/** Refusals from admin_onboard_restaurant_on_the_spot, as codes the dashboard words. */
export function classifyOnboardError(err: { message?: string } | null): { status: number; error: string } {
  const m = err?.message ?? '';
  for (const code of ['HIDE_BEFORE_LINK', 'ALREADY_CLAIMED', 'CLAIM_PENDING', 'RESTAURANT_EXISTS', 'ZONE_NOT_SERVED',
    'GEO_OUT_OF_AREA', 'LOCATION_REQUIRED', 'PAYOUT_REQUIRED', 'PROOF_REQUIRED', 'INVALID_PHONE', 'INVALID_NAME', 'INVALID_ROLE']) {
    if (m.includes(code)) return { status: 409, error: code.toLowerCase() };
  }
  return classifyRpcError(err);
}
