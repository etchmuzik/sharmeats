import { beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  rpc: vi.fn(), getChannels: vi.fn(() => []), removeChannel: vi.fn(), channel: vi.fn(),
  realtime: { setAuth: vi.fn(async () => undefined) },
}));
vi.mock('./supabase', () => ({ getSupabase: () => client }));

import { mergeMessages, newestUnreadThread, sendMessage, subscribeMessages, type OrderMessage } from './messages';

const row = (id: string, created_at: string) => ({ id, created_at }) as OrderMessage;
beforeEach(() => { client.rpc.mockReset(); });

it('returns the stored message, and sends the retry id', async () => {
  client.rpc.mockResolvedValue({ data: row('m1', '2026-12-30T12:00:00+00:00'), error: null });
  expect((await sendMessage('o1', ' تمام ', 'key')).id).toBe('m1');
  expect(client.rpc).toHaveBeenCalledWith('send_order_message', { p_order_id: 'o1', p_body: 'تمام', p_client_id: 'key' });
});

it('merges each message once, oldest first', () => {
  const a = row('a', '2026-12-30T12:00:00+00:00');
  const b = row('b', '2026-12-30T12:00:00.5+00:00');
  expect(mergeMessages([b], [a, b]).map((m) => m.id)).toEqual(['a', 'b']);
});

it('reads the thread again when joined and when database changes really start', async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  let status!: (s: string) => void;
  const channel = {
    on: (type: string, _filter: unknown, cb: (event: unknown) => void) => { handlers[type] = cb; return channel; },
    subscribe: (cb: typeof status) => { status = cb; return channel; },
  };
  client.channel.mockReturnValue(channel);
  const resync = vi.fn();
  subscribeMessages('o1', vi.fn(), resync);
  expect(client.channel).not.toHaveBeenCalled(); // not before the saved sign-in is attached
  await vi.waitFor(() => expect(client.channel).toHaveBeenCalledTimes(1));
  status('SUBSCRIBED');
  expect(resync).toHaveBeenCalledTimes(1);
  handlers.system({ extension: 'postgres_changes', status: 'ok' });
  expect(resync).toHaveBeenCalledTimes(2);
  handlers.system({ extension: 'postgres_changes', status: 'error' });
  expect(resync).toHaveBeenCalledTimes(2);
});

it('opens the newest chat with something unread', async () => {
  client.rpc.mockResolvedValue({ data: [{ order_id: 'o1', unread: 0 }, { order_id: 'o2', unread: 2 }, { order_id: 'o3', unread: 1 }], error: null });
  expect(await newestUnreadThread()).toBe('o2');
});
