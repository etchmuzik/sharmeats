/**
 * Calls to the admin-accounts edge function, and the words the dashboard shows
 * for each refusal. Kept apart from the page so the wording is testable.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type AccountResult =
  | { ok: true; email: string; password: string }
  | { ok: false; message: string };

const MESSAGES: Record<string, string> = {
  mfa_required: 'This needs your second factor. Sign out, sign in again with your authenticator code, then retry.',
  not_admin: 'Only an admin can create logins.',
  account_exists: 'A login with this email or phone number already exists.',
  invalid_name: 'Enter the full name (at least 2 letters).',
  invalid_phone: 'Enter an Egyptian mobile number starting with 010, 011, 012 or 015, or use +20.',
  rider_phone_exists: 'This mobile number is already linked to a rider. Check the existing rider before issuing a new password.',
  not_eligible: 'Check that the rider has an active, confirmed rider login.',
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
  if (!data?.email || !data?.password) return { ok: false, message: accountErrorMessage('check_login') };
  return { ok: true, email: data.email, password: data.password };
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

export interface RiderReadiness {
  driver_id: string;
  login_ok: boolean;
  documents_ok: boolean;
  documents: Partial<Record<'national_id' | 'driving_license' | 'vehicle_reg', 'approved' | 'pending' | 'rejected'>>;
}

export const RIDER_DOCUMENTS = {
  national_id: 'National ID',
  driving_license: 'Driving licence',
  vehicle_reg: 'Vehicle registration',
} as const;

export function readyForApproval(row?: RiderReadiness): boolean {
  // A matching document status alone cannot prove the file still exists.
  return row?.login_ok === true && row.documents_ok === true &&
    Object.keys(RIDER_DOCUMENTS).every(key => row.documents?.[key as keyof typeof RIDER_DOCUMENTS] === 'approved');
}
