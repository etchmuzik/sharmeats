import { afterEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { watchDriverRows } from './watchDriverRows';

function network() {
  let status!: (value: string) => void;
  let change!: () => void;
  const channel = {
    on: (_event: string, _filter: unknown, callback: () => void) => {
      change = callback;
      return channel;
    },
    subscribe: (callback: typeof status) => {
      status = callback;
    },
  };
  const client = { channel: vi.fn(() => channel), removeChannel: vi.fn() };
  return {
    client: client as unknown as SupabaseClient,
    status: (value: string) => status(value),
    change: () => change(),
  };
}
afterEach(() => vi.useRealTimers());

it('receives the next offer without push while the socket is closed and resyncs on reconnect', async () => {
  vi.useFakeTimers();
  const net = network();
  let server = 'offered';
  const seen: string[] = [];
  const stop = watchDriverRows(
    net.client,
    [{ table: 'order_assignments', filter: 'driver_id=eq.me' }],
    async () => {
      seen.push(server);
    },
  );
  net.status('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(0);
  net.status('CLOSED');
  server = 'declined';
  await vi.advanceTimersByTimeAsync(12_000);
  server = 'new offer';
  net.status('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual(['offered', 'declined', 'new offer']);
  stop();
  net.change();
  await vi.advanceTimersByTimeAsync(24_000);
  expect(seen).toHaveLength(3);
});
it('recovers a failed initial HTTP read on a healthy socket without an additional event', async () => {
  vi.useFakeTimers();
  const net = network();
  const read = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(undefined);
  const stop = watchDriverRows(net.client, [{ table: 'orders', filter: 'id=eq.order' }], read);
  net.status('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(24_000);
  expect(read).toHaveBeenCalledTimes(2);
  stop();
});

it('reconciles an accepted pickup whose hold changed without a socket event', async () => {
  vi.useFakeTimers();
  const net = network();
  let held = true;
  const seen: boolean[] = [];
  const stop = watchDriverRows(net.client, [{ table: 'orders', filter: 'id=eq.assigned' }], async () => { seen.push(held); });
  net.status('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(0);
  held = false;
  await vi.advanceTimersByTimeAsync(36_000);
  expect(seen).toEqual([true, false]);
  stop();
});
