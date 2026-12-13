import { expect, it } from 'vitest';
import { isReviewAccount, liveDriverProfileId } from './driverAccess';

it('allows an isolated review session only for a signed-in administrator-flagged user', () => {
  const reviewer = { id: 'review', app_metadata: { sharmeats_driver_demo: true } };
  expect(isReviewAccount(reviewer)).toBe(true);
  expect(liveDriverProfileId(reviewer)).toBeUndefined();
  expect(isReviewAccount({ ...reviewer, id: '' })).toBe(false);
  expect(isReviewAccount(null)).toBe(false);
  expect(liveDriverProfileId(null)).toBeUndefined();
});

it('ignores user-editable flags, text, numbers and ordinary driver accounts', () => {
  for (const value of [undefined, false, 'true', '1', 1, {}]) {
    const account = {
      id: 'driver', user_metadata: { sharmeats_driver_demo: true },
      app_metadata: { sharmeats_driver_demo: value },
    };
    expect(isReviewAccount(account)).toBe(false);
    expect(liveDriverProfileId(account)).toBe('driver');
  }
});
