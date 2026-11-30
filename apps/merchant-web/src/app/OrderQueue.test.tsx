import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { MerchantOrder } from '@/lib/types';
import { OrderQueue } from './OrderQueue';
import { ToastProvider } from './Toast';

const client = vi.hoisted(() => ({ channel: vi.fn(), removeChannel: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));
vi.mock('./notify', () => ({
  notificationPermission: () => 'denied', notifyNewOrder: notify, registerNotificationWorker: vi.fn(),
  requestNotificationPermission: vi.fn(),
}));

it('recovers an unseen ticket with push denied, preserves concurrent live events, and refetches an ambiguous submission', async () => {
  const order = { id: 'r1', short_code: 'T123', status: 'placed', fulfillment_type: 'platform', restaurant_id: 'm1',
    payment_method: 'cash_on_delivery', payment_status: 'pending', total_egp: 20, items: [], placed_at: '2026-11-29T13:00:00Z',
  } as unknown as MerchantOrder;
  let event!: (p: { new: MerchantOrder }) => void;
  let status!: (s: string) => void;
  const channel = {
    on: (_type: string, _filter: unknown, callback: typeof event) => { event = callback; return channel; },
    subscribe: (callback: typeof status) => { status = callback; return channel; },
  };
  client.channel.mockReturnValue(channel);
  let finish!: (r: { data: MerchantOrder[]; error: null }) => void;
  const query = { select: () => query, eq: () => query, not: () => query, or: () => query,
    order: () => new Promise(resolve => { finish = resolve; }) };
  client.from.mockReturnValue(query);
  client.rpc.mockResolvedValue({ error: { message: 'Failed to fetch' } });
  render(<ToastProvider><OrderQueue context={{ restaurantId: 'm1', restaurantName: 'Cafe', staffRole: 'manager', isOpen: true }} initialOrders={[]} /></ToastProvider>);
  await act(async () => { status('SUBSCRIBED'); event({ new: { ...order, id: 'r2', short_code: 'T345' } }); finish({ data: [order], error: null }); });
  expect(screen.getByRole('article', { name: 'Order T123' })).toBeInTheDocument();
  expect(screen.getByRole('article', { name: 'Order T345' })).toBeInTheDocument();
  expect(notify).toHaveBeenCalledTimes(2);
  await act(async () => { event({ new: order }); });
  expect(notify).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getAllByRole('button', { name: 'Accept' })[0]);
  await waitFor(() => expect(client.from).toHaveBeenCalledTimes(2));
  await act(async () => finish({ data: [{ ...order, status: 'accepted' }], error: null }));
  expect(screen.getByRole('button', { name: 'Start preparing' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Accept' })).not.toBeInTheDocument();
});
