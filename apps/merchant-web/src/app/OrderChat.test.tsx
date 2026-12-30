import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatThread } from '@/lib/orderChat';
import { newlyUnread } from '@/lib/orderChat';
import { OrderChat } from './OrderChat';
import { useOrderChats } from './useOrderChats';

const server = vi.hoisted(() => ({ rows: [] as unknown[], readError: null as unknown }));
const client = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), channel: vi.fn(), removeChannel: vi.fn(),
  realtime: { setAuth: vi.fn(async () => undefined) } }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));

const message = (id: string, sender_role: string, body: string, second: number): ChatMessage =>
  ({ id, order_id: 'o1', sender_id: sender_role, sender_role, body, created_at: `2026-12-30T12:00:0${second}+00:00` });
const calls = (name: string) => client.rpc.mock.calls.filter(call => call[0] === name);

beforeEach(() => {
  server.rows = []; server.readError = null;
  client.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  const query = { select: () => query, eq: () => query,
    order: async () => ({ data: server.readError ? null : [...server.rows], error: server.readError }) };
  client.from.mockReturnValue(query);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('shows both sides, marks new messages read once, and picks up later ones', async () => {
  server.rows = [message('a', 'customer', 'بدون بصل', 1), message('b', 'driver', 'Outside', 2)];
  const onRead = vi.fn();
  const props = { orderId: 'o1', shortCode: 'A1', onRead, onClose: () => {} };
  const { rerender } = render(<OrderChat {...props} changed={0} />);
  expect(await screen.findByText('بدون بصل')).toHaveAttribute('dir', 'auto');
  expect(screen.getByText(/^Rider/)).toBeInTheDocument();
  await waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
  rerender(<OrderChat {...props} changed={1} />);
  await act(async () => {});
  expect(calls('mark_order_thread_read')).toHaveLength(1);
  server.rows.push(message('c', 'customer', 'Thanks', 3));
  rerender(<OrderChat {...props} changed={2} />);
  expect(await screen.findByText('Thanks')).toBeInTheDocument();
  await waitFor(() => expect(calls('mark_order_thread_read')).toHaveLength(2));
});

it('does not mark messages read while the page is out of view', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  server.rows = [message('a', 'customer', 'Hello', 1)];
  render(<OrderChat orderId="o1" shortCode="A1" changed={0} onRead={() => {}} onClose={() => {}} />);
  await screen.findByText('Hello');
  expect(calls('mark_order_thread_read')).toHaveLength(0);
});

it('keeps the text and the same id after a lost answer, then shows the message once', async () => {
  render(<OrderChat orderId="o1" shortCode="A1" changed={0} onRead={() => {}} onClose={() => {}} />);
  await screen.findByText('No messages yet.');
  fireEvent.change(screen.getByLabelText('Write a message'), { target: { value: ' Ready in 5 ' } });
  client.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByRole('alert');
  expect(screen.getByLabelText('Write a message')).toHaveValue(' Ready in 5 ');
  client.rpc.mockResolvedValueOnce({ data: message('s', 'merchant_staff', 'Ready in 5', 4), error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(screen.getByLabelText('Write a message')).toHaveValue(''));
  const [first, second] = calls('send_order_message').map(call => call[1]);
  expect(first).toMatchObject({ p_order_id: 'o1', p_body: 'Ready in 5' });
  expect(second.p_client_id).toBe(first.p_client_id);
  expect(screen.getAllByText('Ready in 5')).toHaveLength(1);
});

it('says when the chat could not be read, and reads it on request', async () => {
  server.readError = { message: 'offline' };
  render(<OrderChat orderId="o1" shortCode="A1" changed={0} onRead={() => {}} onClose={() => {}} />);
  await screen.findByRole('alert');
  expect(screen.queryByText('No messages yet.')).not.toBeInTheDocument();
  server.readError = null; server.rows = [message('a', 'customer', 'Hello', 1)];
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Hello')).toBeInTheDocument();
});

const thread = (order_id: string, unread: number, last_message_at = '2026-12-30T12:00:00+00:00'): ChatThread =>
  ({ order_id, unread, last_message_at, restaurant_id: 'm1', short_code: order_id, order_status: 'preparing' });

it('alerts once for each arrival, and never for the first load or a read chat', () => {
  expect(newlyUnread(null, [thread('a', 2)])).toEqual([]);
  expect(newlyUnread([thread('a', 1)], [thread('a', 1)])).toEqual([]);
  expect(newlyUnread([thread('a', 1)], [thread('a', 0)])).toEqual([]);
  expect(newlyUnread([thread('a', 0)], [thread('a', 1), thread('b', 1)]).map(row => row.order_id)).toEqual(['a', 'b']);
});

it('checks again on a live message, once database changes start, and every 30 seconds', async () => {
  vi.useFakeTimers();
  let rows = [thread('a', 0)];
  client.rpc.mockImplementation(async () => ({ data: rows, error: null }));
  const handlers: Record<string, (event: unknown) => void> = {};
  let status!: (s: string) => void;
  const channel = {
    on: (type: string, _filter: unknown, cb: (event: unknown) => void) => { handlers[type] = cb; return channel; },
    subscribe: (cb: typeof status) => { status = cb; return channel; },
  };
  client.channel.mockReturnValue(channel);
  const arrived = vi.fn();
  const { result, unmount } = renderHook(() => useOrderChats(client as unknown as SupabaseClient, arrived));
  expect(client.channel).not.toHaveBeenCalled(); // not before the saved sign-in is attached
  await act(async () => {});
  await act(async () => { status('SUBSCRIBED'); });
  expect(client.rpc).toHaveBeenCalledTimes(1);
  await act(async () => { handlers.system({ extension: 'postgres_changes', status: 'ok' }); });
  expect(client.rpc).toHaveBeenCalledTimes(2);
  expect(arrived).not.toHaveBeenCalled();
  rows = [thread('a', 1)];
  await act(async () => { handlers.postgres_changes({ new: { order_id: 'a' } }); });
  expect(arrived).toHaveBeenCalledTimes(1);
  expect(result.current.threads[0].unread).toBe(1);
  rows = [thread('a', 2)];
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(arrived).toHaveBeenCalledTimes(2);
  client.rpc.mockResolvedValue({ data: null, error: { message: 'offline' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(result.current.threads[0].unread).toBe(2);
  unmount();
  expect(client.removeChannel).toHaveBeenCalledWith(channel);
});
