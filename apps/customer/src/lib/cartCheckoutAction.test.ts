import { afterEach, expect, it, vi } from 'vitest';
import { RESTAURANTS } from '../data/mock/restaurants';
import { basketTiming, cartCheckoutAction } from './cartCheckoutAction';
const normal = { timing: 'open' as const, pending: false, hasPrescription: false, cashUnavailable: false, invalidQuantity: false };
it('always offers recovery of a pending receipt before checking current basket eligibility', () => {
  expect(cartCheckoutAction({ ...normal, pending: true, hasPrescription: true, cashUnavailable: true, invalidQuantity: true })).toBe('recover');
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

const venue = { ...RESTAURANTS[0], id: 'partner', isOpen: true };
const paused = {
  ...venue,
  availability: { isOpen: false, reason: 'paused' as const, evaluatedAt: 1, nextOpenAt: 500, scheduleConfigured: true },
};
afterEach(() => vi.unstubAllEnvs());

it('keeps receipt lookup available even for a closed, missing or unreachable venue', () => {
  for (const timing of ['checking', 'unavailable', 'closed', 'schedule'] as const) {
    expect(cartCheckoutAction({ ...normal, timing, pending: true })).toBe('recover');
  }
});

it('waits for a fresh read, retries unknown hours, and trusts server closure over a saved open flag', () => {
  vi.stubEnv('EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED', 'false');
  expect(cartCheckoutAction({ ...normal, timing: basketTiming(venue, false) })).toBe('checking');
  for (const unread of [null, { ...venue, availability: null }]) {
    expect(cartCheckoutAction({ ...normal, timing: basketTiming(unread, true) })).toBe('retry');
  }
  expect(cartCheckoutAction({ ...normal, timing: basketTiming(paused, true) })).toBe('chooseNearby');
  expect(cartCheckoutAction({ ...normal, timing: basketTiming(venue, true) })).toBe('checkout');
});

it('routes an eligible closed kitchen to scheduling, never an independent purchase or a public guide', () => {
  vi.stubEnv('EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED', 'true');
  expect(cartCheckoutAction({ ...normal, timing: basketTiming(paused, true) })).toBe('schedule');
  expect(basketTiming({ ...paused, id: '783ea071-1baa-511e-877b-0ab3f66b448b' }, true)).toBe('closed');
  expect(basketTiming({ ...venue, menuOnly: true }, true)).toBe('closed');
  expect(cartCheckoutAction({ ...normal, timing: 'schedule', hasPrescription: true })).toBe('removePrescription');
});
