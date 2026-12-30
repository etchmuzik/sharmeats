import { expect, it } from 'vitest';
import { cartCheckoutAction } from './cartCheckoutAction';
const normal = { pending: false, hasPrescription: false, cashUnavailable: false, invalidQuantity: false };
it('always offers recovery of a pending receipt before checking current basket eligibility', () => {
  expect(cartCheckoutAction({ pending: true, hasPrescription: true, cashUnavailable: true, invalidQuantity: true })).toBe('recover');
});
it('blocks new prescription orders even when the basket also has cash or quantity restrictions', () => {
  expect(cartCheckoutAction({ ...normal, hasPrescription: true })).toBe('removePrescription');
  expect(cartCheckoutAction({ ...normal, hasPrescription: true, cashUnavailable: true, invalidQuantity: true })).toBe('removePrescription');
});
it('allows cash-ineligible customers to browse elsewhere, but not start checkout on an invalid quantity', () => {
  expect(cartCheckoutAction({ ...normal, cashUnavailable: true, invalidQuantity: true })).toBe('chooseNearby');
  expect(cartCheckoutAction({ ...normal, invalidQuantity: true })).toBe('invalidQuantity');
  expect(cartCheckoutAction(normal)).toBe('checkout');
});
