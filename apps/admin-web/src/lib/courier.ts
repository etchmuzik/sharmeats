export interface CourierPlace { name: string | null; phone: string | null; address: string | null; notes: string | null; lat: number | null; lng: number | null }
export interface CourierJob {
  id: string; reference: string; status: string; version: number; created_at: string; kind: string;
  category: string; band: string; fragile: boolean; value_egp: number; fee_egp: number; earn_egp: number;
  cash_paid: boolean; paid_back: boolean; rider: string | null; pickup: CourierPlace | null; dropoff: CourierPlace | null; closed: boolean;
  events: { status: string; by: string; reason: string | null; at: string }[] | null;
}
export interface CourierRider { id: string; name: string; status: string; allowed: boolean; free: boolean }
export interface CourierService {
  area_id: string; stage: string; intake: string; auto_offer: boolean; terms_version: string | null; testers: number;
  base_fee_egp: number; included_distance_m: number; per_started_km_egp: number; min_fee_egp: number; max_fee_egp: number;
  driver_base_earning_egp: number; driver_per_started_km_egp: number;
}
export interface CourierBoard { service: CourierService | null; riders: CourierRider[]; jobs: CourierJob[] }

const statusLabels: Record<string, string> = {
  requested: 'Waiting for a rider', offered: 'Offered to a rider', accepted: 'Rider going to the pickup',
  arrived_pickup: 'Rider at the pickup', out_for_delivery: 'On the way', delivered: 'Delivered',
  pickup_failed: 'Not collected, needs you', returning: 'Going back to the sender', returned: 'Back with the sender',
  cancelled: 'Cancelled', lost: 'Lost', damaged: 'Damaged', handed_to_ops: 'With the team',
};
export const courierStatus = (status: string) => statusLabels[status] ?? status.replaceAll('_', ' ');

export const courierSteps = {
  withdraw: 'Take the offer back',
  reopen: 'Find another rider',
  cancel: 'Cancel the parcel',
  reset_code: 'Allow new code tries',
  confirm_delivered: 'Mark delivered without a code',
  send_back: 'Send back to the sender',
  confirm_returned: 'Mark returned without a code',
  lost: 'Mark lost',
  damaged: 'Mark damaged',
  handed_to_ops: 'We have the parcel',
  paid_back: 'Record that the sender was paid back',
} as const;
export type CourierStep = keyof typeof courierSteps;

/** Mirrors admin_courier_step, which decides. A step missing here is only a missing button. */
export function stepsFor(status: string, paidBack = false): CourierStep[] {
  switch (status) {
    case 'requested': return ['cancel'];
    case 'offered': return ['withdraw', 'cancel'];
    case 'accepted': return ['reopen', 'cancel'];
    case 'arrived_pickup': return ['reset_code', 'reopen', 'cancel'];
    case 'pickup_failed': return ['reopen', 'cancel'];
    case 'out_for_delivery': return ['reset_code', 'confirm_delivered', 'send_back', 'lost', 'damaged', 'handed_to_ops'];
    case 'returning': return ['reset_code', 'confirm_returned', 'lost', 'damaged', 'handed_to_ops'];
    case 'lost': case 'damaged': case 'delivered': case 'returned': return paidBack ? [] : ['paid_back'];
    default: return [];
  }
}

/** What a lost or damaged parcel means in money, or null. */
export function payBack(job: Pick<CourierJob, 'status' | 'value_egp' | 'paid_back'>): string | null {
  if (job.paid_back) return `EGP ${job.value_egp} paid back to the sender.`;
  return job.status === 'lost' || job.status === 'damaged' ? `Pay the sender back EGP ${job.value_egp}, the value they entered.` : null;
}

export function serviceState(service: CourierService | null): string {
  if (!service || service.stage === 'disabled') return 'Off. Customers cannot see it.';
  if (service.intake !== 'open') return 'Closed to new parcels.';
  if (service.stage === 'public') {
    return service.terms_version?.includes('provisional')
      ? `Open to ${service.testers} invited testers. The parcel terms are still a draft.` : 'Open to every signed-in customer.';
  }
  if (service.stage === 'customer_private') return `Open to ${service.testers} invited testers.`;
  return 'Open to the team only.';
}

/** Whole pounds or metres, or null. */
export function wholeAmount(text: string): number | null {
  return /^\d{1,6}$/.test(text.trim()) ? Number(text.trim()) : null;
}

export const courierErrors = {
  COURIER_ACCESS_REQUIRED: 'Your account does not have parcel access yet.',
  DRIVER_NOT_ELIGIBLE: 'That rider is offline, busy, or not allowed to carry parcels.',
  JOB_NOT_WAITING: 'This parcel already has a rider or was closed.',
  STALE_JOB_STATE: 'This parcel changed while you were looking. Check it again.',
  STEP_NOT_AVAILABLE: 'That step does not fit where the parcel is now.',
  MFA_: 'Sign in with your authenticator code to manage parcels.',
};
