import { toLatinDigits } from '../lib/phoneInput';

export type CourierStatus =
  | 'requested' | 'offered' | 'accepted' | 'arrived_pickup' | 'pickup_verified' | 'picked_up' | 'out_for_delivery'
  | 'delivered' | 'pickup_failed' | 'delivery_failed' | 'returning' | 'returned' | 'delivery_recovery_required'
  | 'custody_exception' | 'handed_to_ops' | 'lost' | 'damaged' | 'disposed' | 'cancelled' | 'completed';

export type CourierStage =
  | 'finding' | 'coming' | 'arrived' | 'moving' | 'delivered' | 'returning' | 'returned' | 'team' | 'cancelled';

/** What the sender needs to know, not the server's own step names. A status
 * added later reads as "the team is on it" rather than as progress. */
export function courierStage(status: string): CourierStage {
  switch (status) {
    case 'requested': case 'offered': return 'finding';
    case 'accepted': return 'coming';
    case 'arrived_pickup': return 'arrived';
    case 'pickup_verified': case 'picked_up': case 'out_for_delivery': return 'moving';
    case 'delivered': case 'completed': return 'delivered';
    case 'delivery_failed': case 'returning': return 'returning';
    case 'returned': return 'returned';
    case 'cancelled': return 'cancelled';
    default: return 'team';
  }
}

export function courierIsOpen(status: string) {
  return !['delivered', 'completed', 'returned', 'cancelled', 'lost', 'damaged', 'disposed', 'handed_to_ops'].includes(status);
}

/** The server decides; this only hides a button that would be refused. */
export function courierCanCancel(status: string) {
  return ['requested', 'offered', 'accepted'].includes(status);
}

export type CourierErrorKey =
  | 'errUnavailable' | 'errArea' | 'errValue' | 'errPhone' | 'errOpen' | 'errMany' | 'errPrice' | 'errChanged' | 'errGeneral';

/** Never show the server's own text. */
export function courierError(error: unknown): CourierErrorKey {
  const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
  if (/DELIVERY_NOT_(AVAILABLE|CONFIGURED)|COURIER_UNAVAILABLE/.test(message)) return 'errUnavailable';
  if (/OUT_OF_SERVICE_AREA|INVALID_COORDINATES/.test(message)) return 'errArea';
  if (/DECLARED_VALUE/.test(message)) return 'errValue';
  if (/INVALID_CONTACT_PHONE/.test(message)) return 'errPhone';
  if (/TOO_MANY_OPEN_PARCELS/.test(message)) return 'errOpen';
  if (/TOO_MANY_QUOTES/.test(message)) return 'errMany';
  if (/QUOTE_/.test(message)) return 'errPrice';
  if (/STALE_JOB_STATE|TRANSITION_NOT_ALLOWED/.test(message)) return 'errChanged';
  return 'errGeneral';
}

/** Whole pounds typed with any digits the phone's keyboard gives. */
export function wholePounds(text: string): number | null {
  const digits = toLatinDigits(text).replace(/[,٬\s]/g, '');
  return /^\d{1,7}$/.test(digits) ? Number(digits) : null;
}
