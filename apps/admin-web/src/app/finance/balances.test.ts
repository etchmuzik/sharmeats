import { expect, it } from 'vitest';
import { balances, balanceLabel } from './balances';

it('splits partial amounts in both directions without adding held or unverified statements', () => {
  const row = { status: 'finalized' as const, accounting_version: 2, review_required: false, net_payable_egp: 120, paid_amount_egp: 45 };
  const collection = { ...row, net_payable_egp: -65 };
  const held = { ...row, review_required: true };
  expect(balances([row, collection, held, { ...row, paid_amount_egp: null },
    { ...row, status: 'paid', paid_amount_egp: 120 }])).toEqual({ pay: 75, collect: 20, held: 2 });
  expect(balanceLabel(row)).toBe('To pay · 75 EGP');
  expect(balanceLabel(collection)).toBe('To collect · 20 EGP');
  expect(balanceLabel(held)).toBe('Held for review');
});
