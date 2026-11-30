import { afterEach, expect, it, vi } from 'vitest';
import { getOffers, subscribeOffers } from './jobs';
import { getSupabase } from './supabase';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('recovers offers in the foreground while the socket is down, then resumes realtime and cleans up', async () => {
  vi.useFakeTimers();
  let socketStatus: ((status: string) => void) | undefined;
  const channel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn(function (this: unknown, handler: (status: string) => void) {
      socketStatus = handler;
      return this;
    }),
  };
  const removeChannel = vi.fn();
  const gt = vi.fn().mockResolvedValue({ data: [{ id: 'active-offer', status: 'offered' }], error: null });
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), gt };
  vi.mocked(getSupabase).mockReturnValue({
    getChannels: () => [], channel: () => channel, removeChannel, from: () => query,
  } as unknown as ReturnType<typeof getSupabase>);
  let foreground = false;
  const received = vi.fn();
  const unsubscribe = subscribeOffers('driver', async () => { received(await getOffers('driver')); }, () => foreground);
  socketStatus?.('TIMED_OUT');
  await vi.advanceTimersByTimeAsync(12_000);
  expect(gt).not.toHaveBeenCalled();
  foreground = true;
  await vi.advanceTimersByTimeAsync(12_000);
  expect(gt).toHaveBeenCalledWith('offer_expires_at', expect.any(String));
  expect(received.mock.lastCall?.[0][0].id).toBe('active-offer');
  socketStatus?.('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(gt).toHaveBeenCalledTimes(2);
  unsubscribe();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(removeChannel).toHaveBeenCalledWith(channel);
  expect(gt).toHaveBeenCalledTimes(2);
});
