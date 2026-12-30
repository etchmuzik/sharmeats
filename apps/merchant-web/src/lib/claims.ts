/**
 * Claiming an existing restaurant listing (mig 273).
 *
 * Most restaurants in Sharm Eats were added by the team, with no owner login.
 * An owner who signs up finds their listing here and asks to claim it; an
 * admin checks with the venue and approves in the ops dashboard. A claim grants
 * nothing by itself, so these wrappers never touch merchant_staff.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { MERCHANT_TERMS_VERSION } from './onboarding';

export interface ClaimableRestaurant {
  restaurant_id: string;
  name: string;
  zone: string;
  zone_name: string | null;
  address: string | null;
  cuisine_label: string | null;
  /** Added by migration 317. */
  zone_name_ar?: string | null;
}

export type ClaimStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

export interface MyClaim {
  claim_id: string;
  status: ClaimStatus;
  restaurant_id: string;
  restaurant_name: string;
  decision_reason: string | null;
  created_at: string;
}

export interface ClaimForm {
  contactName: string;
  contactPhone: string;
  role: 'owner' | 'manager';
  note: string;
  termsAccepted: boolean;
}

export const emptyClaimForm: ClaimForm = {
  contactName: '',
  contactPhone: '',
  role: 'owner',
  note: '',
  termsAccepted: false,
};

/** First problem with the form, or null. Mirrors the RPC's own checks. */
export function validateClaimForm(form: ClaimForm): string | null {
  const name = form.contactName.trim();
  if (name.length < 2 || name.length > 120) return 'Please enter your full name.';
  const phone = form.contactPhone.trim();
  if (phone.length < 6 || phone.length > 20) return 'Please enter a phone number we can reach you on.';
  if (form.note.length > 500) return 'Please keep the note under 500 characters.';
  if (!form.termsAccepted) return 'You need to accept the partner terms to send your claim.';
  return null;
}

/** What the claimant sees, by status. Pending and approved need no reason. */
export type ClaimView = 'choose' | 'pending' | 'rejected';

export function claimView(claim: MyClaim | null): ClaimView {
  if (!claim) return 'choose';
  if (claim.status === 'pending') return 'pending';
  if (claim.status === 'rejected') return 'rejected';
  // withdrawn → start again; approved → the root page shows the dashboard.
  return 'choose';
}

const ERROR_COPY: Record<string, string> = {
  ALREADY_CLAIMED: 'This restaurant already has an owner account. Contact us if you think that is a mistake.',
  ALREADY_A_MERCHANT: 'Your account is already linked to a restaurant.',
  CLAIM_PENDING: 'You already have a claim waiting for review. Withdraw it first to claim a different restaurant.',
  TOO_MANY_CLAIMS: 'Too many claims from this account today. Please try again tomorrow.',
  NOT_ELIGIBLE: "This account can't claim a restaurant. Sign up with your business email instead.",
  RESTAURANT_NOT_FOUND: "We couldn't find that restaurant. Search again.",
  INVALID_NAME: 'Please enter your full name.',
  INVALID_PHONE: 'Please enter a phone number we can reach you on.',
  TERMS_REQUIRED: 'You need to accept the partner terms to send your claim.',
  CLAIM_NOT_PENDING: 'This claim is no longer waiting for review.',
  AUTH_REQUIRED: 'Your session expired. Please log in again.',
};

export function claimErrorToCopy(message: string): string {
  for (const code of Object.keys(ERROR_COPY)) {
    if (message.includes(code)) return ERROR_COPY[code];
  }
  return 'Something went wrong. Please try again.';
}

export async function listClaimableRestaurants(
  supabase: SupabaseClient,
  search: string,
): Promise<ClaimableRestaurant[]> {
  const { data, error } = await supabase.rpc('list_claimable_restaurants', {
    p_search: search.trim() || null,
  });
  if (error) throw new Error(error.message);
  return (data as ClaimableRestaurant[] | null) ?? [];
}

export async function loadMyClaim(supabase: SupabaseClient): Promise<MyClaim | null> {
  const { data, error } = await supabase.rpc('my_restaurant_claim');
  if (error) throw new Error(error.message);
  const rows = (data as MyClaim[] | null) ?? [];
  return rows[0] ?? null;
}

export async function requestRestaurantClaim(
  supabase: SupabaseClient,
  restaurantId: string,
  form: ClaimForm,
): Promise<string> {
  const { data, error } = await supabase.rpc('request_restaurant_claim', {
    p_restaurant_id: restaurantId,
    p_contact_name: form.contactName.trim(),
    p_contact_phone: form.contactPhone.trim(),
    p_claimant_role: form.role,
    p_note: form.note.trim() || null,
    p_terms_version: MERCHANT_TERMS_VERSION,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export async function withdrawRestaurantClaim(
  supabase: SupabaseClient,
  claimId: string,
): Promise<void> {
  const { error } = await supabase.rpc('withdraw_restaurant_claim', { p_claim_id: claimId });
  if (error) throw new Error(error.message);
}
