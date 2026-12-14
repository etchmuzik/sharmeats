import { cairoDay, shiftDay } from './deliveryOperations';

export function lastSettlementWeek(now = new Date()) {
  const today = cairoDay(now);
  const weekday = new Date(today + 'T12:00:00Z').getUTCDay();
  return { start: shiftDay(today, -weekday - 7), end: shiftDay(today, -weekday - 1) };
}

export function completeWeek(start: string, end: string, now = new Date()) {
  return start >= '2026-12-13' && end < cairoDay(now)
    && new Date(start + 'T12:00:00Z').getUTCDay() === 0 && shiftDay(start, 6) === end;
}

export interface PaymentState {
  accounting_version: number | null;
  paid_amount_egp: number | null;
  net_payable_egp: number;
  review_required: boolean | null;
}

export function outstanding(row: PaymentState) {
  if (row.accounting_version !== 2 || row.review_required !== false || row.paid_amount_egp == null
      || row.paid_amount_egp < 0 || row.paid_amount_egp > Math.abs(row.net_payable_egp)) return null;
  return Math.sign(row.net_payable_egp) * (Math.abs(row.net_payable_egp) - row.paid_amount_egp);
}
