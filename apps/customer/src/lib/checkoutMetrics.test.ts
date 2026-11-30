import { beforeEach, expect, it, vi } from 'vitest';
import { createCheckoutMetrics } from './checkoutMetrics';
import { track } from './analytics';

vi.mock('./analytics', () => ({ track: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

it('starts once at submission, deduplicates retries and reports only bounded reasons', () => {
  const makeId = vi.fn(() => 'independent-attempt-id');
  const metrics = createCheckoutMetrics(makeId);
  metrics.rejected(new Error('MODIFIER_MIN_SELECTION'));
  expect(track).not.toHaveBeenCalled();
  expect(metrics.begin()).toBe('independent-attempt-id');
  expect(metrics.begin()).toBe('independent-attempt-id');
  metrics.rejected({ message: 'MODIFIER_UNAVAILABLE', details: 'allergy or free text' });
  metrics.rejected(new Error('MODIFIER_UNAVAILABLE'));
  metrics.rejected(new Error('NOT_MODIFIER_MAX_SELECTION'));
  metrics.rejected(new Error('unrecognized sensitive detail'));
  metrics.rejected({ message: 'MODIFIER_MIN_SELECTION' });
  expect(makeId).toHaveBeenCalledTimes(1);
  expect(vi.mocked(track).mock.calls).toEqual([
    ['checkout_attempted', { attempt_id: 'independent-attempt-id' }],
    ['customization_failed', { attempt_id: 'independent-attempt-id', reason: 'option_unavailable' }],
    ['customization_failed', { attempt_id: 'independent-attempt-id', reason: 'below_minimum' }],
  ]);
});
