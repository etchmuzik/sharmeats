import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { MerchantOrder } from '@/lib/types';
import type { ChatThread } from '@/lib/orderChat';
import { OrderQueue } from './OrderQueue';
import { ToastProvider } from './Toast';

const client = vi.hoisted(() => ({ channel: vi.fn(), removeChannel: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
const notify = vi.hoisted(() => vi.fn());
const chats = vi.hoisted(() => ({ threads: [] as ChatThread[], changed: 0, refresh: vi.fn(), arrive: (_thread: ChatThread) => {} }));
const notifyMessage = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));
// The board's own live feed is tested here; the chat feed has its own tests.
vi.mock('./useOrderChats', () => ({ useOrderChats: (_client: unknown, onArrival: typeof chats.arrive) => { chats.arrive = onArrival; return chats; } }));
vi.mock('./notify', () => ({
  notifyNewMessage: notifyMessage,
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
  const query = { select: () => query, eq: () => query, not: () => query, or: () => query, abortSignal: () => query,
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

it('keeps verified orders available while polling, then restores live updates without operator input', async () => {
  const mockNetwork = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
  vi.useFakeTimers();
  try {
    const order = { id: 'poll-7', short_code: 'POLL7', status: 'placed', fulfillment_type: 'platform',
      restaurant_id: 'm1', payment_method: 'cash_on_delivery', payment_status: 'pending', total_egp: 90,
      items: [], placed_at: '2026-11-29T13:00:00Z' } as unknown as MerchantOrder;
    const statuses: Array<(status: string) => void> = [];
    const query = { select: () => query, eq: () => query, or: () => query, abortSignal: () => query,
      order: vi.fn().mockResolvedValue({ data: [order], error: null }) };
    client.from.mockReturnValue(query);
    client.channel.mockImplementation(() => {
      const channel = { on: () => channel, subscribe: (listener: (status: string) => void) => {
        statuses.push(listener);
        return channel;
      } };
      return channel;
    });
    render(<ToastProvider><OrderQueue context={{ restaurantId: 'm1', restaurantName: 'Cafe', staffRole: 'manager', isOpen: true }} initialOrders={[]} /></ToastProvider>);
    await act(async () => statuses[0]('CLOSED'));
    expect(screen.getByText(/Checking for orders every 30 seconds/)).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Order POLL7' })).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(statuses).toHaveLength(2);
    await act(async () => statuses[1]('SUBSCRIBED'));
    expect(screen.getByText('Live updates')).toBeInTheDocument();

    mockNetwork.mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByText(/Offline. Showing the last orders/)).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Order POLL7' })).toBeInTheDocument();
    mockNetwork.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(statuses).toHaveLength(3);
    await act(async () => statuses[2]('SUBSCRIBED'));
    expect(screen.getByText('Live updates')).toBeInTheDocument();
  } finally {
    mockNetwork.mockRestore();
    vi.useRealTimers();
  }
});

it('locks cash confirmation across a lost reply and a failed read, then settles the ticket with one payment request', async () => {
  const order = { id: 'cash-recover', short_code: 'CASH8', restaurant_id: 'm1', status: 'delivered',
    fulfillment_type: 'self_delivery', payment_method: 'cash_on_delivery', payment_status: 'pending',
    total_egp: 90, items: [], placed_at: '2026-11-29T13:00:00Z' } as unknown as MerchantOrder;
  client.rpc.mockReset().mockRejectedValue(new Error('Response lost after receipt'));
  const channel = { on: () => channel, subscribe: () => channel };
  client.channel.mockReturnValue(channel);
  let finishOld!: (value: { data: MerchantOrder[]; error: null }) => void;
  const query = { select: () => query, eq: () => query, or: () => query, abortSignal: () => query,
    order: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValueOnce({ data: null, error: { message: 'Offline' } })
      .mockResolvedValue({ data: [], error: null }) };
  client.from.mockReturnValue(query);
  render(<ToastProvider><OrderQueue context={{ restaurantId: 'm1', restaurantName: 'Cafe', staffRole: 'manager', isOpen: true }} initialOrders={[order]} /></ToastProvider>);
  fireEvent(window, new Event('online'));
  await waitFor(() => expect(query.order).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'Record cash collection' }));
  const confirm = screen.getByRole('button', { name: 'Yes, cash received' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText('Checking the last change before another action.');
  await act(async () => finishOld({ data: [order], error: null }));
  const status = await screen.findByRole('button', { name: 'Check ticket status' });
  await waitFor(() => expect(status).toBeEnabled());
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  expect(client.rpc).toHaveBeenCalledExactlyOnceWith('mark_cod_collected', { p_order_id: 'cash-recover', p_amount: 90 });
  fireEvent.click(status);
  await waitFor(() => expect(screen.queryByRole('article', { name: 'Order CASH8' })).toBeNull());
  expect(query.order).toHaveBeenCalledTimes(3);
  expect(client.rpc).toHaveBeenCalledTimes(1);
});

it('promotes a linked scheduled ticket exactly when preparation opens without recording a kitchen event', async () => {
  const base = Date.parse('2026-11-29T18:00:00Z');
  vi.useFakeTimers();
  vi.setSystemTime(base);
  try {
    const future = { id: 'future-7', short_code: 'F7', status: 'accepted', items: [], total_egp: 100,
      kitchen_start_at: new Date(base + 5_000).toISOString(), kitchen_ready_by: new Date(base + 905_000).toISOString(),
      placed_at: new Date(base).toISOString(), scheduled_for: new Date(base + 1_805_000).toISOString(),
    } as unknown as MerchantOrder;
    const channel = { on: () => channel, subscribe: () => channel };
    client.channel.mockReturnValue(channel);
    client.rpc.mockClear();
    history.replaceState(null, '', '#order-future-7');
    const { container } = render(<ToastProvider><OrderQueue context={{ restaurantId: 'm1', restaurantName: 'Cafe', staffRole: 'manager', isOpen: true }} initialOrders={[future]} /></ToastProvider>);
    const initial = container.querySelector('#queue-scheduled #order-future-7');
    expect(initial).toHaveFocus();
    expect(initial?.querySelector('time[data-testid="kitchen-ready-by"]')).toHaveAttribute('datetime', future.kitchen_ready_by);
    expect(screen.queryByRole('button', { name: 'Start preparing' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(initial).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(container.querySelector('#queue-kitchen #order-future-7')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Start preparing' })).toBeEnabled();
    expect(client.rpc).not.toHaveBeenCalled();
  } finally {
    history.replaceState(null, '', '/');
    vi.useRealTimers();
  }
});

it('shows a new order from another linked kitchen while filtered and ignores unrelated live events', async () => {
  const brands = [{ restaurantId:'one', restaurantName:'One', staffRole:'owner', isOpen:true },
    { restaurantId:'two', restaurantName:'Two', staffRole:'staff', isOpen:true }];
  let update!: (event: { new: MerchantOrder }) => void;
  const channel = { on: (_: string, filter: { filter: string }, callback: typeof update) => {
    expect(filter.filter).toBe('restaurant_id=in.(one,two)');
    update = callback;
    return channel;
  }, subscribe: () => channel };
  client.channel.mockReturnValue(channel);
  const order = { id:'first', short_code:'ONE', restaurant_id:'one', status:'placed', items:[],
    total_egp:25, payment_method:'cash_on_delivery', placed_at:'2026-12-12T12:00:00Z' } as unknown as MerchantOrder;
  render(<ToastProvider><OrderQueue brands={brands} context={brands[0]} initialOrders={[order]} /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name:/One · 1/ }));
  await act(async () => update({ new: { ...order, id:'other', short_code:'OTHER', restaurant_id:'unknown' } }));
  expect(screen.queryByText('OTHER')).toBeNull();
  await act(async () => update({ new: { ...order, id:'second', short_code:'TWO', restaurant_id:'two' } }));
  expect(screen.getByRole('button', { name:/All · 2/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('article', { name:'Order TWO' })).toHaveTextContent('Two');
  expect(screen.getByRole('article', { name:'Order ONE' })).toHaveTextContent('One');
});

it('shows unread chats on their ticket, lists finished orders apart, and alerts without the message text', async () => {
  const order = { id: 'live', short_code: 'LIVE1', status: 'preparing', fulfillment_type: 'platform', restaurant_id: 'm1',
    payment_method: 'cash_on_delivery', payment_status: 'pending', total_egp: 20, items: [], placed_at: '2026-12-30T13:00:00Z',
  } as unknown as MerchantOrder;
  const channel = { on: () => channel, subscribe: () => channel };
  client.channel.mockReturnValue(channel);
  const query = { select: () => query, eq: () => query, or: () => query, abortSignal: () => query, order: () => new Promise(() => {}) };
  client.from.mockReturnValue(query);
  const thread = (order_id: string, restaurant_id: string, short_code: string, unread: number): ChatThread =>
    ({ order_id, restaurant_id, short_code, unread, order_status: 'preparing', last_message_at: '2026-12-30T13:05:00Z' });
  chats.threads = [thread('live', 'm1', 'LIVE1', 2), thread('done', 'm1', 'DONE1', 1), thread('read', 'm1', 'READ1', 0), thread('else', 'm9', 'ELSE1', 4)];
  render(<ToastProvider><OrderQueue context={{ restaurantId: 'm1', restaurantName: 'Cafe', staffRole: 'staff', isOpen: true }} initialOrders={[order]} /></ToastProvider>);
  expect(screen.getByRole('article', { name: 'Order LIVE1' })).toHaveTextContent('Messages2 new');
  const finished = screen.getByRole('region', { name: 'Messages about finished orders' });
  expect(finished).toHaveTextContent('DONE1 1 new');
  expect(finished).not.toHaveTextContent(/READ1|ELSE1|LIVE1/);
  chats.arrive(chats.threads[0]);
  chats.arrive(chats.threads[3]);
  expect(notifyMessage).toHaveBeenCalledTimes(1);
  expect(notifyMessage).toHaveBeenCalledWith('live', 'LIVE1', 'en');
  chats.threads = [];
});

it('reads the queue again by itself after a read that never answers, and ignores its late answer', async () => {
  vi.useFakeTimers();
  const view = { unmount: () => {} };
  try {
    const order = { id: 'hang-1', short_code: 'HANG1', status: 'placed', fulfillment_type: 'platform', restaurant_id: 'm1',
      payment_method: 'cash_on_delivery', payment_status: 'pending', total_egp: 90, items: [], placed_at: '2026-11-29T13:00:00Z' } as unknown as MerchantOrder;
    let status!: (value: string) => void;
    const channel = { on: () => channel, subscribe: (listener: typeof status) => { status = listener; return channel; } };
    client.channel.mockReturnValue(channel);
    let late!: (value: unknown) => void;
    const query = { select: () => query, eq: () => query, or: () => query, abortSignal: () => query,
      order: vi.fn().mockImplementationOnce(() => new Promise(resolve => { late = resolve; })).mockResolvedValue({ data: [order], error: null }) };
    client.from.mockReturnValue(query);
    Object.assign(view, render(<ToastProvider><OrderQueue context={{ restaurantId: 'm1', restaurantName: 'Cafe', staffRole: 'manager', isOpen: true }} initialOrders={[]} /></ToastProvider>));
    await act(async () => status('SUBSCRIBED'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(screen.getByRole('article', { name: 'Order HANG1' })).toBeInTheDocument();
    expect(screen.getByText('Live updates')).toBeInTheDocument();
    await act(async () => late({ data: [], error: null }));
    expect(screen.getByRole('article', { name: 'Order HANG1' })).toBeInTheDocument();
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});
