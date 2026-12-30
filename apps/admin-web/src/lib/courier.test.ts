import { describe, expect, it } from 'vitest';
import { courierErrors, courierStatus, serviceState, stepsFor, wholeAmount, type CourierService } from './courier';
import { safeDisplayError } from './displayError';

describe('stepsFor', () => {
  it('never offers cancelling once the rider holds the parcel', () => {
    for (const status of ['out_for_delivery', 'returning']) expect(stepsFor(status)).not.toContain('cancel');
    for (const status of ['requested', 'offered', 'accepted', 'arrived_pickup', 'pickup_failed']) expect(stepsFor(status)).toContain('cancel');
  });

  it('offers nothing on a closed or unknown parcel', () => {
    for (const status of ['delivered', 'returned', 'cancelled', 'lost', 'something_new']) expect(stepsFor(status)).toEqual([]);
  });
});

it('says plainly who can book', () => {
  const service = { stage: 'public', intake: 'open', testers: 2, terms_version: 'delivery-terms-v1-provisional' } as CourierService;
  expect(serviceState(null)).toMatch(/^Off/);
  expect(serviceState({ ...service, stage: 'disabled' })).toMatch(/^Off/);
  expect(serviceState({ ...service, intake: 'closed' })).toBe('Closed to new parcels.');
  expect(serviceState(service)).toContain('2 invited testers');
  expect(serviceState({ ...service, terms_version: 'delivery-terms-v2' })).toBe('Open to every signed-in customer.');
});

it('reads amounts strictly and unknown statuses literally', () => {
  expect([' 30 ', '0', '', '3.5', '-1'].map(wholeAmount)).toEqual([30, 0, null, null, null]);
  expect(courierStatus('custody_exception')).toBe('custody exception');
});

it('turns server codes into something the team can act on', () => {
  expect(safeDisplayError({ message: 'DRIVER_NOT_ELIGIBLE' }, { known: courierErrors })).toMatch(/offline, busy/);
  expect(safeDisplayError({ message: 'MFA_ENROLLMENT_REQUIRED' }, { known: courierErrors })).toMatch(/authenticator/);
});
