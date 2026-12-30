import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BookingStatus, KitchenBooking } from '../data/kitchens/types';
import { BOOKING_REFRESH_MS, submissionFeedback, watchBookings } from './bookingUpdates';

const row = (status: BookingStatus, future = true) => ({
  id: 'booking', status, service_at: new Date(Date.now() + (future ? 3_600_000 : -1)).toISOString(),
}) as KitchenBooking;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('redirects only a current form and preserves a new draft after a delayed response', () => {
  expect(submissionFeedback('submitted', true, false)).toEqual({ action: 'open', notice: 'submitted' });
  expect(submissionFeedback('submitted', false, false)).toEqual({ action: 'stay', notice: 'sentElsewhere' });
  expect(submissionFeedback('recovered', false, false)).toEqual({ action: 'stay', notice: 'recovered' });
  expect(submissionFeedback('submitted', false, true).action).toBe('refresh');
});

it('refreshes a request and its quote automatically, then stops for a confirmed booking', async () => {
  const read = vi.fn().mockResolvedValueOnce([row('requested')])
    .mockResolvedValueOnce([row('quoted')]).mockResolvedValue([row('confirmed')]);
  const render = vi.fn();
  const watch = watchBookings(read, render, vi.fn());
  watch.setActive(true);
  watch.setActive(true);
  await vi.advanceTimersByTimeAsync(BOOKING_REFRESH_MS);
  expect(render).toHaveBeenLastCalledWith([expect.objectContaining({ status: 'quoted' })], Date.now());
  await vi.advanceTimersByTimeAsync(600_000);
  expect(read).toHaveBeenCalledTimes(3);
  watch.stop();
});

it('pauses while hidden, retries a transient failure and stops when the view unmounts', async () => {
  const read = vi.fn().mockResolvedValueOnce([row('requested')])
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValue([row('quoted')]);
  const failed = vi.fn();
  const watch = watchBookings(read, vi.fn(), failed);
  watch.setActive(true);
  await vi.advanceTimersByTimeAsync(0);
  watch.setActive(false);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(read).toHaveBeenCalledTimes(1);
  watch.setActive(true);
  await vi.advanceTimersByTimeAsync(BOOKING_REFRESH_MS);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(3);
  watch.stop();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(read).toHaveBeenCalledTimes(3);
});

it('ignores a slow previous visit and expired requests without scheduling more reads', async () => {
  let resolve!: (rows: KitchenBooking[]) => void;
  const slow = new Promise<KitchenBooking[]>(done => { resolve = done; });
  const read = vi.fn().mockReturnValueOnce(slow).mockResolvedValue([row('requested', false)]);
  const render = vi.fn();
  const watch = watchBookings(read, render, vi.fn());
  watch.setActive(true);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(read).toHaveBeenCalledTimes(1);
  watch.setActive(false);
  watch.setActive(true);
  resolve([row('quoted')]);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(render).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
  watch.stop();
});
