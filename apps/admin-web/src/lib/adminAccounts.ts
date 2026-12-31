/**
 * Calls to the admin-accounts edge function, and the words the dashboard shows
 * for each refusal. Kept apart from the page so the wording is testable.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ShopService } from './onboardingQueue';

export type AccountResult =
  | { ok: true; email: string; linkToken?: string; password?: string; driverId?: string }
  | { ok: false; message: string };

const MESSAGES: Record<string, string> = {
  mfa_required: 'This needs your authenticator code. Sign out, sign in again with the code, then retry.',
  not_admin: 'Only an admin can create logins.',
  account_exists: 'A login with this email or phone number already exists.',
  invalid_name: 'Enter the full name (at least 2 letters).',
  invalid_phone: 'Enter an Egyptian mobile number starting with 010, 011, 012 or 015, or use +20.',
  rider_phone_exists: 'This mobile number is already linked to a rider. Check the existing rider, or Show deleted drivers, before issuing a new password.',
  not_eligible: 'This login can’t be changed here. Check that they are switched on and not deleted.',
  check_login: 'Could not confirm account creation. Refresh the rider list and verify the login before retrying.',
  invalid_email: 'That email address does not look right.',
  invalid_vehicle: 'Pick a vehicle type.',
  invalid_plate: 'The plate number is too long.',
  rider_not_found: 'That rider no longer exists.',
  not_a_rider_login: 'This rider shares a login with another role, so its password is not changed here.',
};

export function accountErrorMessage(code: string | undefined): string {
  return (code && MESSAGES[code]) || 'Something went wrong. Please try again.';
}

/** A link to send, or a password to show once. Nothing else counts as issued. */
function issuedSecret(data: { link_token?: unknown; password?: unknown } | null) {
  if (typeof data?.link_token === 'string' && data.link_token) return { linkToken: data.link_token };
  return typeof data?.password === 'string' && data.password ? { password: data.password } : null;
}

async function call(client: SupabaseClient, body: Record<string, unknown>): Promise<AccountResult> {
  const { data, error } = await client.functions.invoke('admin-accounts', { body });
  if (error) {
    let code: string | undefined;
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === 'function') {
      try {
        code = ((await ctx.json()) as { error?: string }).error;
      } catch {
        code = undefined;
      }
    }
    return { ok: false, message: accountErrorMessage(code ?? 'check_login') };
  }
  const secret = issuedSecret(data);
  if (!data?.email || !secret) return { ok: false, message: accountErrorMessage('check_login') };
  return { ok: true, email: data.email, ...secret, ...(typeof data.driver_id === 'string' ? { driverId: data.driver_id } : {}) };
}

export function createRider(
  client: SupabaseClient,
  rider: { name: string; phone: string; email: string; vehicle: string; plate: string },
) {
  return call(client, { action: 'create_rider', link: true, ...rider, email: rider.email.trim() || undefined });
}

/** A fresh login for someone who has one: a link to send, or shown here once. */
export function newLogin(client: SupabaseClient, target: { kind: 'driver' | 'restaurant'; recordId: string; profileId?: string }, how: 'link' | 'show') {
  return call(client, { action: 'new_login', link: how === 'link', kind: target.kind, record_id: target.recordId, profile_id: target.profileId });
}

export interface RiderReadiness {
  driver_id: string;
  login_ok: boolean;
  documents_ok: boolean;
  /** They may start now: papers checked, seen by hand, or allowed to follow later. */
  can_start?: boolean;
  documents: Partial<Record<'national_id' | 'driving_license' | 'vehicle_reg', 'approved' | 'pending' | 'rejected'>>;
}

export const RIDER_DOCUMENTS = {
  national_id: 'National ID',
  driving_license: 'Driving licence',
  vehicle_reg: 'Vehicle registration',
} as const;

export function readyForApproval(row?: RiderReadiness): boolean {
  if (row?.login_ok !== true) return false;
  if (row.can_start) return true;
  // A matching document status alone cannot prove the file still exists.
  return row.documents_ok === true &&
    Object.keys(RIDER_DOCUMENTS).every(key => row.documents?.[key as keyof typeof RIDER_DOCUMENTS] === 'approved');
}

const ONBOARD_MESSAGES: Record<string, string> = {
  invalid_service: 'Pick restaurant, grocery or pharmacy.',
  proof_required: 'Write how you checked the owner (6 to 160 characters), for example what document you saw.',
  invalid_role: 'Pick owner or manager.',
  invalid_restaurant_name: 'Enter the restaurant name.',
  zone_required: 'Pick the area.',
  location_required: 'Tap "Use my location", or write the street or a landmark.',
  payout_required: 'Check the payout details: holder name plus a valid wallet number, or bank name and Egyptian IBAN. Or leave payout empty for now.',
  restaurant_not_found: 'That listing could not be found. Search again.',
  hide_before_link: 'That listing is already visible or not available. Pick another, or ask an admin to hide it first.',
  already_claimed: 'Someone already manages this restaurant.',
  claim_pending: 'This restaurant has a claim waiting. Decide it on the Restaurant claims page first.',
  restaurant_exists: 'A restaurant with this name already exists. Search for it instead of creating a new one.',
  zone_not_served: 'We do not deliver in that area yet.',
  geo_out_of_area: 'That location is outside Sharm el-Sheikh. Try "Use my location" again inside the restaurant, or reload and write the address only.',
  invalid_phone: 'Enter an Egyptian mobile for the owner (010, 011, 012 or 015).',
  invalid_name: 'Enter the owner’s full name.',
  account_exists: 'This mobile already has a login. Use Riders & logins or ask the owner to sign in.',
};

export type OnboardResult =
  | { ok: true; email: string; linkToken?: string; password?: string; restaurantId: string; profileId: string }
  | { ok: false; message: string };

export interface OnboardRequest {
  /** Left out for a restaurant. */
  service?: ShopService;
  owner_name: string;
  owner_phone: string;
  owner_role: 'owner' | 'manager';
  proof: string;
  restaurant_id?: string;
  name?: string;
  phone?: string;
  zone?: string;
  lat?: number;
  lng?: number;
  address?: string;
  payout_method?: 'bank' | 'wallet';
  payout_holder?: string;
  payout_wallet?: string;
  payout_bank_name?: string;
  payout_iban?: string;
}

export function onboardErrorMessage(code: string | undefined): string {
  return (code && ONBOARD_MESSAGES[code]) || accountErrorMessage(code);
}

/** One call: makes the owner's login and links it to a hidden restaurant. */
export async function onboardRestaurant(client: SupabaseClient, request: OnboardRequest): Promise<OnboardResult> {
  const { data, error } = await client.functions.invoke('admin-accounts', { body: { action: 'onboard_restaurant', link: true, ...request } });
  if (error) {
    let code: string | undefined;
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === 'function') {
      try { code = ((await ctx.json()) as { error?: string }).error; } catch { code = undefined; }
    }
    return { ok: false, message: onboardErrorMessage(code ?? 'check_login') };
  }
  const secret = issuedSecret(data);
  if (!data?.email || !secret || !data?.restaurant_id || !data?.profile_id) return { ok: false, message: onboardErrorMessage('check_login') };
  return { ok: true, email: data.email, ...secret, restaurantId: data.restaurant_id, profileId: data.profile_id };
}
