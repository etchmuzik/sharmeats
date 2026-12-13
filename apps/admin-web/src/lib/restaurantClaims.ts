/**
 * Restaurant claim queue (mig 273).
 *
 * An owner asks to take over an existing listing from the restaurant
 * dashboard's sign-up. Approving links their account as owner/manager; it
 * never makes the restaurant visible to customers. The RPCs are the authority;
 * these helpers only shape what the page shows.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type ClaimStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

export interface RestaurantClaimRow {
  claim_id: string;
  status: ClaimStatus;
  created_at: string;
  decided_at: string | null;
  decision_reason: string | null;
  claimant_email: string | null;
  contact_name: string;
  contact_phone: string;
  claimant_role: 'owner' | 'manager';
  note: string | null;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_zone: string;
  restaurant_address: string | null;
  listing_phone: string | null;
  listing_place_id: string | null;
  restaurant_is_active: boolean;
  restaurant_has_staff: boolean;
}

export async function loadRestaurantClaims(
  supabase: SupabaseClient,
  status: ClaimStatus,
): Promise<RestaurantClaimRow[]> {
  const { data, error } = await supabase.rpc('admin_list_restaurant_claims', { p_status: status });
  if (error) throw error;
  return (data as RestaurantClaimRow[] | null) ?? [];
}

/**
 * Google Maps page for the listing, built only from the stored place id so the
 * admin can check the venue's own number before approving. Null when the
 * listing has no Google place id (older imports stored other links there).
 */
export function googleMapsLink(name: string, placeId: string | null): string | null {
  if (!placeId || !/^[A-Za-z0-9_-]{10,}$/.test(placeId)) return null;
  const q = encodeURIComponent(name);
  return `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=${placeId}`;
}

/** Same digits, ignoring spaces, dashes and a leading +20 / 0. */
export function samePhone(a: string | null, b: string | null): boolean {
  const norm = (p: string | null) => {
    const d = (p ?? '').replace(/\D/g, '');
    return d.startsWith('20') ? d.slice(2) : d.replace(/^0/, '');
  };
  const x = norm(a);
  return x.length >= 6 && x === norm(b);
}

const DECIDE_COPY: Record<string, string> = {
  ALREADY_CLAIMED: 'This restaurant already has an owner account.',
  ALREADY_A_MERCHANT: 'This account is already linked to another restaurant.',
  NOT_ELIGIBLE: 'This account cannot become a restaurant login (it is not a customer account).',
  CLAIM_NOT_PENDING: 'This claim was already decided or withdrawn.',
  REASON_REQUIRED: 'A reason is required to reject a claim.',
  MFA_REQUIRED: 'Sign in again with your authenticator code to decide claims.',
  NOT_AUTHORIZED: 'Only admins can decide claims.',
};

export function decideErrorCopy(message: string): string {
  for (const code of Object.keys(DECIDE_COPY)) {
    if (message.includes(code)) return DECIDE_COPY[code];
  }
  return 'Could not update this claim. Please try again.';
}
