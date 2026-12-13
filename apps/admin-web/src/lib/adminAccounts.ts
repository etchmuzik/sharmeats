/**
 * Calls to the admin-accounts edge function, and the words the dashboard shows
 * for each refusal. Kept apart from the page so the wording is testable.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type AccountResult =
  | { ok: true; email: string; password: string | null; restaurantName?: string | null }
  | { ok: false; message: string };

const MESSAGES: Record<string, string> = {
  mfa_required: 'This needs your second factor. Sign out, sign in again with your authenticator code, then retry.',
  not_admin: 'Only an admin can create logins.',
  account_exists: 'A login with this email or phone number already exists.',
  invalid_name: 'Enter the full name (at least 2 letters).',
  invalid_phone: 'Enter a phone number with 10 to 15 digits.',
  invalid_email: 'That email address does not look right.',
  invalid_vehicle: 'Pick a vehicle type.',
  invalid_plate: 'The plate number is too long.',
  invalid_restaurant: 'Pick a restaurant.',
  restaurant_not_found: 'That restaurant no longer exists.',
  operator_account: 'That email belongs to an admin or dispatcher. Use a separate email for the restaurant.',
  rider_not_found: 'That rider no longer exists.',
  not_a_rider_login: 'This rider shares a login with another role, so its password is not changed here.',
};

export function accountErrorMessage(code: string | undefined): string {
  return (code && MESSAGES[code]) || 'Something went wrong. Please try again.';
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
    return { ok: false, message: accountErrorMessage(code) };
  }
  const d = data as { email: string; password: string | null; restaurant_name?: string | null };
  return { ok: true, email: d.email, password: d.password ?? null, restaurantName: d.restaurant_name };
}

export function createRider(
  client: SupabaseClient,
  rider: { name: string; phone: string; email: string; vehicle: string; plate: string },
) {
  return call(client, { action: 'create_rider', ...rider, email: rider.email.trim() || undefined });
}

export function resetRiderPassword(client: SupabaseClient, driverId: string) {
  return call(client, { action: 'reset_rider_password', driver_id: driverId });
}

export function linkRestaurantOwner(client: SupabaseClient, email: string, restaurantId: string) {
  return call(client, { action: 'link_restaurant_owner', email, restaurant_id: restaurantId });
}
