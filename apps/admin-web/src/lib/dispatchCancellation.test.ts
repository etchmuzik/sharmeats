import { createClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import { cancelDispatchOrder } from './dispatchCancellation';

const order = { id: 'de3bdd52-1b0f-4fab-bcb7-f0ef214e6319', status: 'ready' } as const;
const snapshot = (status: string) => Response.json([{ id: order.id, status }]);
const offline = () => Response.json({ message: 'Could not confirm request' }, { status: 400 });
const clientFor = (fetcher: typeof fetch) => createClient('http://127.0.0.1:54321', 'test-public-key', {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: fetcher },
});

it('recovers a lost cancellation response and a repeated confirmation without a second write', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(snapshot('ready')).mockRejectedValueOnce(new TypeError('connection lost'))
    .mockResolvedValueOnce(snapshot('cancelled')).mockResolvedValueOnce(snapshot('cancelled'));
  const client = clientFor(fetcher);
  expect(await cancelDispatchOrder(client, order, 'Restaurant closed')).toBe('cancelled');
  expect(await cancelDispatchOrder(client, order, 'Restaurant closed')).toBe('cancelled');
  expect(fetcher.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'POST', 'GET', 'GET']);
  const [url, post] = fetcher.mock.calls[1];
  expect(String(url)).toContain('/rest/v1/rpc/cancel_dispatch_order');
  expect(JSON.parse(String(post?.body))).toEqual({ p_order_id: order.id, p_expected_status: 'ready', p_note: 'Restaurant closed' });
});

it('returns a pickup under the server lock and waits for a new confirmation', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(snapshot('ready')).mockResolvedValueOnce(Response.json('picked_up'))
    .mockResolvedValueOnce(snapshot('picked_up')).mockResolvedValueOnce(Response.json('cancelled'));
  const client = clientFor(fetcher);
  expect(await cancelDispatchOrder(client, order, 'Closed')).toBe('picked_up');
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await cancelDispatchOrder(client, { ...order, status: 'picked_up' }, 'Closed')).toBe('cancelled');
  expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body)).p_expected_status).toBe('picked_up');
});

it('never falls back to an unguarded write when the migration is missing', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(snapshot('ready'))
    .mockResolvedValueOnce(Response.json({ code: 'PGRST202' }, { status: 404 })).mockResolvedValueOnce(snapshot('ready'));
  await expect(cancelDispatchOrder(clientFor(fetcher), order, 'Closed')).rejects.toBeDefined();
  expect(fetcher.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'POST', 'GET']);
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('advance_order_status'))).toBe(false);
});

it('shows a changed or terminal stage for review before sending a cancellation', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(snapshot('picked_up')).mockResolvedValueOnce(snapshot('delivered'));
  const client = clientFor(fetcher);
  expect(await cancelDispatchOrder(client, order, 'Customer request')).toBe('picked_up');
  expect(await cancelDispatchOrder(client, order, 'Customer request')).toBe('delivered');
  expect(fetcher.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
});

it('requires a readable server state on every retry after an ambiguous write', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(snapshot('ready')).mockResolvedValueOnce(offline()).mockResolvedValueOnce(offline())
    .mockResolvedValueOnce(offline()).mockResolvedValueOnce(snapshot('ready')).mockResolvedValueOnce(Response.json('cancelled'));
  const client = clientFor(fetcher);
  await expect(cancelDispatchOrder(client, order, 'Other')).rejects.toBeDefined();
  await expect(cancelDispatchOrder(client, order, 'Other')).rejects.toBeDefined();
  expect(await cancelDispatchOrder(client, order, 'Other')).toBe('cancelled');
  expect(fetcher.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'POST', 'GET', 'GET', 'GET', 'POST']);
});
