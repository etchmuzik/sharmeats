export interface Branch {
  id: string;
  name: string;
  address: string;
  zone: string;
  open: boolean;
  staffed_until: string | null;
  driver_available: boolean;
  items: number;
}

interface Item {
  name: string;
  quantity: number;
  lineTotalEgp?: number;
  modifierChoices?: { modifierName?: string; optionName?: string }[];
  notes?: string;
}

export interface Ticket {
  id: string;
  short_code: string;
  restaurant_id: string;
  restaurant_name: string;
  status: string;
  placed_at: string;
  subtotal_egp: number;
  total_egp: number;
  kitchen_notes: string | null;
  items: Item[];
  mine: boolean;
  claimed_at: string | null;
  cost_egp: number | null;
  receipt_ref: string | null;
  purchased_at: string | null;
  ready_at: string | null;
}

export interface Desk { branches: Branch[]; orders: Ticket[] }
export type Action =
  | { kind: 'shift'; id: string; open: boolean }
  | { kind: 'claim' | 'ready'; id: string }
  | { kind: 'purchase' | 'reconcile'; id: string; cost: number; reference: string };

export const cancelled = (o: Ticket) => o.status === 'cancelled' || o.status === 'rejected';
export const terminal = (o: Ticket) => cancelled(o) || o.status === 'delivered';
export const branchName = (branch: Branch) =>
  branch.name + ' · ' + branch.zone.replaceAll('_', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());

// Parse the text first. Number() on its own also accepts exponents and hexadecimal.
export function receipt(amount: string, rawReference: string) {
  const digits = amount.trim().replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace('٫', '.');
  const reference = rawReference.trim();
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(digits) || Number(digits) < 0.01 ||
      !reference || Array.from(reference).length > 80 || /\p{C}/u.test(reference)) return null;
  return { cost: Number(digits), reference };
}

export function nextAction(o: Ticket): 'claim' | 'purchase' | 'reconcile' | 'ready' | null {
  if (o.ready_at || !Array.isArray(o.items) || !o.items.length) return null;
  const unrecorded = o.purchased_at === null && o.cost_egp === null && o.receipt_ref === null;
  if (o.status === 'placed' && o.claimed_at === null && unrecorded) return 'claim';
  if (!o.mine || !o.claimed_at) return null;
  if (cancelled(o) && unrecorded) return 'reconcile';
  if (o.status === 'accepted' && unrecorded) return 'purchase';
  if (o.status === 'preparing' && o.purchased_at && o.receipt_ref && o.cost_egp !== null && o.cost_egp > 0) return 'ready';
  return null;
}

// Never infer a successful claim from the write alone. The read identifies the
// actual owner after a concurrent claim or a lost reply.
export function confirmed(desk: Desk, action: Action): boolean {
  if (action.kind === 'shift') return desk.branches.some(b => b.id === action.id && b.open === action.open &&
    (action.open ? !!b.staffed_until : b.staffed_until === null));
  const o = desk.orders.find(row => row.id === action.id);
  if (!o?.mine || !o.claimed_at || cancelled(o) !== (action.kind === 'reconcile')) return false;
  if (action.kind === 'claim') return o.status === 'accepted';
  if (action.kind === 'purchase' || action.kind === 'reconcile') {
    return !!o.purchased_at && o.cost_egp === action.cost && o.receipt_ref === action.reference;
  }
  return !!o.ready_at;
}
