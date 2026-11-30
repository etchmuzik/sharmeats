import { expect, it, vi } from 'vitest';
import { normalizeJob, subscribeJob, subscribeOffers } from './jobs';
import { getSupabase } from './supabase';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));

it.each(['approved', 'cancelled'])('refreshes Home and job detail on a hold, then %s while disconnected', async decision => {
  vi.useFakeTimers();
  const callbacks = new Map<string, () => void>();
  const connections: Array<(status: string) => void> = [];
  const client = {
    channel: () => {
      const channel = {
        on: (_event: string, source: { table: string; filter: string }, refresh: () => void) => {
          callbacks.set(source.table + '/' + source.filter, refresh);
          return channel;
        },
        subscribe: (callback: (status: string) => void) => connections.push(callback),
      };
      return channel;
    },
    removeChannel: vi.fn(),
  };
  vi.mocked(getSupabase).mockReturnValue(client as unknown as ReturnType<typeof getSupabase>);
  let row = { status: 'preparing', item_recovery_id: null as string | null, items: [{ name: 'Falafel', quantity: 1 }] };
  const snapshot = () => {
    const job = normalizeJob(row)!;
    return [job.status, job.pickupOnHold, job.items[0].name];
  };
  const home = vi.fn(async () => snapshot());
  const detail = vi.fn(async () => snapshot());
  const stopHome = subscribeOffers('rider', async () => { await home(); });
  const stopDetail = subscribeJob('order', async () => { await detail(); });
  try {
    connections.forEach(c => c('SUBSCRIBED'));
    await vi.advanceTimersByTimeAsync(0);
    row = { ...row, item_recovery_id: 'pending' };
    callbacks.get('orders/assigned_driver_id=eq.rider')!();
    callbacks.get('orders/id=eq.order')!();
    await vi.advanceTimersByTimeAsync(0);
    for (const view of [home, detail]) expect(await view.mock.results.at(-1)?.value).toEqual(['preparing', true, 'Falafel']);
    connections.forEach(c => c('CLOSED'));
    const approved = decision === 'approved';
    row = { status: approved ? 'preparing' : 'cancelled', item_recovery_id: null,
      items: [{ name: approved ? 'Grilled vegetables' : 'Falafel', quantity: 1 }] };
    connections.forEach(c => c('SUBSCRIBED'));
    await vi.advanceTimersByTimeAsync(0);
    for (const view of [home, detail]) {
      expect(await view.mock.results.at(-1)?.value).toEqual([row.status, false, row.items[0].name]);
    }
  } finally {
    stopHome(); stopDetail(); vi.useRealTimers();
  }
});
