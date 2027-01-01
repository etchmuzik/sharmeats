import { createClient } from '@supabase/supabase-js';
import { afterEach, expect, it, vi } from 'vitest';
import { fetchWithRenewalLimit, readLimit, readWithin, retryDelay } from '../../../../packages/dashboard-reads';

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it('cancels a read that never answers and gives the next one longer', async () => {
  let cancelled = false;
  await expect(readWithin(20, signal => new Promise(() => { signal.addEventListener('abort', () => { cancelled = true; }); })))
    .rejects.toThrow('READ_TIMED_OUT');
  expect(cancelled).toBe(true);
  await expect(readWithin(1_000, async () => 'rows')).resolves.toBe('rows');
  expect([0, 1, 2, 9].map(readLimit)).toEqual([15_000, 30_000, 60_000, 60_000]);
  expect([1, 2, 50].map(retryDelay)).toEqual([3_000, 10_000, 10_000]);
});

it('renews an expired session again when the first renewal never answers, and keeps the sign-in', async () => {
  const requests: string[] = [];
  const abort = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Too slow', 'TimeoutError')), 20);
    return controller.signal;
  });
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    requests.push(url);
    if (requests.length === 1) return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    });
    return Promise.resolve(new Response(JSON.stringify({ access_token: 'new', refresh_token: 'next', token_type: 'bearer',
      expires_in: 3600, user: { id: 'cook' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }));
  const store = new Map([['kitchen', JSON.stringify({ access_token: 'old', refresh_token: 'first', token_type: 'bearer',
    expires_in: 3600, expires_at: 1, user: { id: 'cook' } })]]);
  const client = createClient('https://kitchen.example', 'public-key', {
    auth: { storageKey: 'kitchen', autoRefreshToken: false, storage: { getItem: key => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, value); }, removeItem: key => { store.delete(key); } } },
    global: { fetch: fetchWithRenewalLimit },
  });
  const { data, error } = await client.auth.getSession();
  expect(error).toBeNull();
  expect(data.session?.access_token).toBe('new');
  expect(requests).toHaveLength(2);
  abort.mockRestore();
});

it('leaves every other request without a new limit', async () => {
  const send = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', send);
  const init = { method: 'POST' };
  await fetchWithRenewalLimit('https://kitchen.example/auth/v1/token?grant_type=password', init);
  await fetchWithRenewalLimit('https://kitchen.example/rest/v1/rpc/advance_order_status', init);
  expect(send.mock.calls.map(call => call[1])).toEqual([init, init]);
});
