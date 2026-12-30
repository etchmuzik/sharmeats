/**
 * The onboarding queue includes negotiated commission rates. It must be read
 * through migration 220's MFA-gated exact-projection RPC, never directly from
 * `restaurants`: anonymous Supabase sessions have the authenticated database
 * role and therefore cannot be treated as administrator transport authority.
 */
export type OnboardingQueueStatus = 'submitted' | 'rejected';

export interface OnboardingQueueRow {
  id: string;
  name: string;
  zone: string;
  phone: string | null;
  created_at: string;
  onboarding_status: OnboardingQueueStatus;
  onboarding_rejection_reason: string | null;
  commission_pct: number;
}

interface OnboardingQueueResponse {
  data: OnboardingQueueRow[] | null;
  error: unknown | null;
}

export interface OnboardingQueueLoadResult {
  data: OnboardingQueueRow[];
  error: unknown | null;
}

/** The narrow part of SupabaseClient used here, keeping the sensitive RPC explicit. */
export interface OnboardingQueueClient {
  rpc(
    functionName: 'admin_onboarding_queue',
    args: { p_status: OnboardingQueueStatus },
  ): PromiseLike<OnboardingQueueResponse>;
}

export async function loadOnboardingQueue(
  client: OnboardingQueueClient,
  status: OnboardingQueueStatus,
): Promise<OnboardingQueueLoadResult> {
  const { data, error } = await client.rpc('admin_onboarding_queue', { p_status: status });

  // A real RPC failure must remain distinguishable from an empty queue; callers
  // use `error` to show an operator-visible failure instead of a false all-clear.
  return { data: data ?? [], error };
}

/** What partner_onboarding_checklist (migration 312) returns. */
export interface PartnerChecklist {
  terms_accepted: boolean;
  payout_ready: boolean;
  login_ready: boolean;
  docs_approved: number;
  /** Added by migration 329; an older database always needs the papers. */
  docs_required?: boolean;
  priced_items: number;
  visible: boolean;
  /** Added by migration 316; absent on an older database. */
  location_set?: boolean;
}

/** Everything approve_restaurant would refuse for, all at once and in plain words. */
export function missingForApproval(checklist: PartnerChecklist): string[] {
  const missing: string[] = [];
  if (!checklist.login_ready) missing.push('an owner or manager login with a confirmed email');
  if (!checklist.terms_accepted) missing.push('accepted partner terms');
  if (!checklist.payout_ready) missing.push('payout details from the owner');
  if (checklist.docs_required !== false && checklist.docs_approved < 3) missing.push(`approved documents (${checklist.docs_approved} of 3)`);
  if (checklist.priced_items < 1) missing.push('at least one available dish with a price');
  if (checklist.location_set === false) missing.push('the pin on the map');
  return missing;
}
