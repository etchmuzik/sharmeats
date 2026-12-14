import { expect, it } from 'vitest';
import { completeWeek, lastSettlementWeek, outstanding } from './settlement';

it('closes the Cairo week at local Sunday midnight in winter and summer', () => {
  expect(lastSettlementWeek(new Date('2026-12-19T21:59:59Z'))).toEqual({ start: '2026-12-06', end: '2026-12-12' });
  expect(lastSettlementWeek(new Date('2026-12-19T22:00:00Z'))).toEqual({ start: '2026-12-13', end: '2026-12-19' });
  expect(lastSettlementWeek(new Date('2027-07-03T21:00:00Z'))).toEqual({ start: '2027-06-27', end: '2027-07-03' });
  const sunday = new Date('2026-12-19T22:00:00Z');
  expect(completeWeek('2026-12-13', '2026-12-19', sunday)).toBe(true);
  expect(completeWeek('2026-12-14', '2026-12-20', sunday)).toBe(false);
  expect(completeWeek('2026-12-06', '2026-12-12', sunday)).toBe(false);
});

it('separates receipts from accrued amounts and excludes held or legacy statements', () => {
  const row = { accounting_version: 2, review_required: false, net_payable_egp: 120, paid_amount_egp: 45 };
  expect(outstanding(row)).toBe(75);
  expect(outstanding({ ...row, net_payable_egp: -120 })).toBe(-75);
  expect(outstanding({ ...row, paid_amount_egp: 120 })).toBe(0);
  expect(outstanding({ ...row, paid_amount_egp: 125 })).toBeNull();
  expect(outstanding({ ...row, review_required: true })).toBeNull();
  expect(outstanding({ ...row, accounting_version: null })).toBeNull();
});
