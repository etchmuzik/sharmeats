import { cairoDay } from '@/lib/deliveryOperations';

export type Slot = 'home' | 'browse';
export type Action = 'pay' | 'cancel' | 'refund';
export type Venue = { id: string; name: string };
export type Placement = {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  slot: Slot;
  starts_on: string;
  ends_on: string;
  fee_egp: number;
  status: 'reserved' | 'scheduled' | 'active' | 'ended' | 'cancelled';
  paid_at: string | null;
  cancelled_at: string | null;
  refunded_at: string | null;
  views: number;
  taps: number;
  eligible: boolean;
};

export function validWindow(start: string, end: string) {
  const day = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v;
  return day(start) && day(end) && start >= cairoDay(new Date()) && start <= end;
}

export function conflict(rows: Placement[], slot: Slot, start: string, end: string) {
  return rows.find(r => r.slot === slot && !r.cancelled_at && r.starts_on <= end && r.ends_on >= start);
}

export function actions(row: Placement): Action[] {
  if (row.cancelled_at) return row.paid_at && !row.refunded_at ? ['refund'] : [];
  if (row.status === 'ended') return [];
  return row.eligible && !row.paid_at ? ['pay', 'cancel'] : ['cancel'];
}

export function totals(rows: Placement[]) {
  let booked = 0, collected = 0, pendingRefund = 0;
  for (const row of rows) {
    // An unpaid hold expires without producing a sale.
    if (!row.cancelled_at && (row.paid_at || row.status !== 'ended')) booked += row.fee_egp;
    if (row.paid_at && !row.refunded_at) {
      collected += row.fee_egp;
      if (row.cancelled_at) pendingRefund += row.fee_egp;
    }
  }
  return { booked, collected, pendingRefund };
}
