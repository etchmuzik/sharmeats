import { beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  rpc: vi.fn(), getChannels: vi.fn(() => []), removeChannel: vi.fn(), channel: vi.fn(),
  realtime: { setAuth: vi.fn(async () => undefined) },
}));
vi.mock('./supabase', () => ({ getSupabase: () => client }));

import { mergeMessages, send, subscribe, type OrderMessage } from './messages';

const row = (id: string, created_at: string): OrderMessage => ({
  id, order_id: 'o1', sender_id: 's', sender_role: 'customer', body: id, created_at, read_at: null,
});

beforeEach(() => { vi.clearAllMocks(); });

it('sends with one id per message and returns the stored row', async () => {
  client.rpc.mockResolvedValue({ data: row('m1', '2026-12-30T12:00:00+00:00'), error: null });
  expect((await send('o1', ' On my way ', 'c1'))?.id).toBe('m1');
  expect(client.rpc).toHaveBeenCalledWith('send_order_message', { p_order_id: 'o1', p_body: 'On my way', p_client_id: 'c1' });
});

it('keeps each message once, oldest first', () => {
  const a = row('a', '2026-12-30T12:00:00+00:00');
  const b = row('b', '2026-12-30T12:00:00.5+00:00');
  expect(mergeMessages([b], [a, b]).map((m) => m.id)).toEqual(['a', 'b']);
});

it('goes live only with the sign-in attached, and reads again when changes really start', async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  let status!: (s: string) => void;
  const channel = {
    on: (type: string, _filter: unknown, cb: (event: unknown) => void) => { handlers[type] = cb; return channel; },
    subscribe: (cb: typeof status) => { status = cb; return channel; },
  };
  client.channel.mockReturnValue(channel);
  const changed = vi.fn();
  const stop = subscribe('o1', changed);
  expect(client.channel).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(client.channel).toHaveBeenCalledTimes(1));
  status('SUBSCRIBED');
  handlers.system({ extension: 'postgres_changes', status: 'ok' });
  handlers.postgres_changes({});
  expect(changed).toHaveBeenCalledTimes(3);
  handlers.system({ extension: 'postgres_changes', status: 'error' });
  expect(changed).toHaveBeenCalledTimes(3);
  stop();
  expect(client.removeChannel).toHaveBeenCalledWith(channel);
});
