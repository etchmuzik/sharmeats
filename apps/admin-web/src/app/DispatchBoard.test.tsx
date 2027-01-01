// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { OpsOrder } from '@/lib/types';
import { DispatchBoard } from './DispatchBoard';
import { ToastProvider } from './Toast';

const client = vi.hoisted(() => ({ channel: vi.fn(), removeChannel: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));
vi.mock('./DispatchExceptions', () => ({ DispatchExceptions: () => null }));

it('keeps a linked code visible as alerts load and respects scrolling and subsequent keyboard focus', async () => {
  const id = 'd0ef99d0-aee1-4a5e-96eb-ab10416d24c9';
  const order = { id, short_code: 'FOCUS', status: 'ready', restaurant_name: 'Focus kitchen',
    fulfillment_type: 'platform', assigned_driver_id: null, payment_method: 'cash_on_delivery', total_egp: 90,
    placed_at: '2026-11-29T13:00:00Z' } as OpsOrder;
  type Update = (event: { eventType: 'UPDATE'; new: OpsOrder }) => void;
  let updateOrder: Update | undefined;
  const channel = { on(_event: string, filter: { table: string }, update: Update) {
    if (filter.table === 'orders') updateOrder = update;
    return channel;
  }, subscribe: () => channel };
  client.channel.mockReturnValue(channel);
  client.from.mockImplementation((table: string) => {
    const query = { select: () => query, not: () => query, eq: () => query, abortSignal: () => query,
      order: async () => ({ data: table === 'orders' ? [order] : [], error: null }) };
    return query;
  });
  history.replaceState(null, '', '#order-' + id);
  const view = render(<ToastProvider><DispatchBoard operatorId="operator-test" initialOrders={[order]} initialDrivers={[]} /></ToastProvider>);
  try {
    await act(async () => {});
    const ticket = () => document.getElementById('order-' + id);
    expect(document.activeElement).toBe(ticket());
    const column = ticket()!.closest('.dispatch-orders')!;
    const code = ticket()!.querySelector<HTMLElement>('.ticket-code')!;
    code.scrollIntoView = vi.fn();
    const alerts = document.createElement('section');
    await act(async () => { column.prepend(alerts); });
    expect(code.scrollIntoView).not.toHaveBeenCalled();
    // The asynchronously loaded review queue pushes the code below the fold.
    code.getBoundingClientRect = () => new DOMRect(0, window.innerHeight + 50, 100, 24);
    await act(async () => { alerts.append('Review needed'); });
    expect(code.scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
    window.dispatchEvent(new WheelEvent('wheel'));
    await act(async () => { alerts.remove(); });
    expect(code.scrollIntoView).toHaveBeenCalledOnce();
    expect(updateOrder).toBeTypeOf('function');
    const assigned = { ...order, assigned_driver_id: 'another-driver' };
    await act(async () => updateOrder?.({ eventType: 'UPDATE', new: assigned }));
    expect(ticket()?.className).toContain('assigned-ticket');
    expect(document.activeElement).toBe(ticket());
    const language = screen.getByRole('button', { name: 'العربية' });
    language.focus();
    await act(async () => updateOrder?.({ eventType: 'UPDATE', new: order }));
    expect(document.activeElement).toBe(language);
  } finally {
    view.unmount();
    history.replaceState(null, '', '/');
  }
});

it('reads again after a subscription joins mid-snapshot and recovers a closed channel automatically', async () => {
  const order = { id: 'dispatch-7', short_code: 'DISP7', status: 'ready', restaurant_name: 'Test kitchen',
    fulfillment_type: 'platform', assigned_driver_id: null, payment_method: 'cash_on_delivery', total_egp: 90,
    placed_at: '2026-11-29T13:00:00Z' } as OpsOrder;
  const subscribers: Array<(status: string) => void> = [];
  client.channel.mockImplementation(() => {
    const ch = { on: () => ch, subscribe: (callback: (status: string) => void) => {
      subscribers.push(callback);
      return ch;
    } };
    return ch;
  });
  let finish!: (value: { data: OpsOrder[]; error: null }) => void;
  const orderRead = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ data: [order], error: null });
  client.from.mockImplementation((table: string) => {
    const query = { select: () => query, not: () => query, eq: () => query, abortSignal: () => query,
      order: table === 'orders' ? orderRead : () => Promise.resolve({ data: [], error: null }) };
    return query;
  });
  vi.useFakeTimers();
  const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  try {
    render(<ToastProvider><DispatchBoard operatorId="operator-test" initialOrders={[]} initialDrivers={[]} /></ToastProvider>);
    await act(async () => {
      subscribers[0]('SUBSCRIBED');
      finish({ data: [], error: null });
    });
    expect(orderRead).toHaveBeenCalledTimes(2);
    expect(screen.getByText('DISP7')).toBeTruthy();
    expect(screen.getByText('Live updates')).toBeTruthy();
    await act(async () => subscribers[0]('CLOSED'));
    expect(screen.getByText(/Checking every 15 seconds/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(subscribers).toHaveLength(2);
    await act(async () => subscribers[1]('SUBSCRIBED'));
    expect(screen.getByText('Live updates')).toBeTruthy();
    network.mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByText(/Offline. Showing the last orders and drivers/)).toBeTruthy();
    expect(screen.getByText('DISP7')).toBeTruthy();
    network.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(subscribers).toHaveLength(3);
    await act(async () => subscribers[2]('SUBSCRIBED'));
    expect(screen.getByText('Live updates')).toBeTruthy();
  } finally {
    network.mockRestore();
    vi.useRealTimers();
  }
});

it('keeps a future order out of dispatch until its quoted window opens and preserves the linked ticket', async () => {
  vi.useFakeTimers();
  const start = Date.parse('2026-11-30T22:30:00Z');
  vi.setSystemTime(start);
  const order = { id: '5a126feb-5bae-43e7-87cb-f523e5635f42', short_code: 'LATER', status: 'accepted', restaurant_name: 'Cafe',
    payment_method: 'cash_on_delivery', fulfillment_type: 'platform', assigned_driver_id: null,
    placed_at: new Date(start - 3600_000).toISOString(), scheduled_for: new Date(start + 31 * 60_000).toISOString(), sla_minutes: 30 } as OpsOrder;
  const channel = { on: () => channel, subscribe: () => channel };
  client.from.mockImplementation((table: string) => {
    const query = { select: () => query, not: () => query, eq: () => query, abortSignal: () => query, order: async () => ({ data: table === 'orders' ? [order] : [], error: null }) };
    return query;
  });
  client.channel.mockReturnValue(channel);
  history.replaceState(null, '', '#order-' + order.id);
  const view = render(<ToastProvider><DispatchBoard operatorId="operator-test" initialOrders={[order]} initialDrivers={[]} /></ToastProvider>);
  try {
    await act(async () => {});
    const ticket = () => document.getElementById('order-' + order.id)!;
    expect(view.getByTestId('scheduled-dispatch').contains(ticket())).toBe(true);
    expect(ticket().querySelectorAll('time')[0].dateTime).toBe(order.scheduled_for);
    expect(ticket().querySelectorAll('time')[1].dateTime).toBe(new Date(start + 60_000).toISOString());
    expect(document.activeElement).toBe(ticket());
    expect(ticket().querySelector('.assign-button')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(59_999); });
    expect(view.getByTestId('scheduled-dispatch').contains(ticket())).toBe(true);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(view.queryByTestId('scheduled-dispatch')).toBeNull();
    expect(ticket().querySelector('.assign-button')).toBeTruthy();
    expect(document.activeElement).toBe(ticket());
  } finally { view.unmount(); history.replaceState(null, '', '/'); vi.useRealTimers(); }
});

it.each(['orders', 'drivers'])('reads the board again by itself after a read that never answers (%s), and ignores its late answer', async stuck => {
  vi.useFakeTimers();
  const order = { id: 'hang-1', short_code: 'HANG1', status: 'ready', restaurant_name: 'Test kitchen', fulfillment_type: 'platform',
    assigned_driver_id: null, payment_method: 'cash_on_delivery', total_egp: 90, placed_at: '2026-11-29T13:00:00Z' } as OpsOrder;
  let subscribed!: (status: string) => void;
  const channel = { on: () => channel, subscribe: (listener: typeof subscribed) => { subscribed = listener; return channel; } };
  client.channel.mockReset().mockReturnValue(channel);
  let late: ((value: unknown) => void) | undefined;
  client.from.mockImplementation((table: string) => {
    const query = { select: () => query, not: () => query, eq: () => query, abortSignal: () => query,
      order: () => table === stuck && !late ? new Promise(resolve => { late = resolve; })
        : Promise.resolve({ data: table === 'orders' ? [order] : [], error: null }) };
    return query;
  });
  const view = render(<ToastProvider><DispatchBoard operatorId="operator-test" initialOrders={[]} initialDrivers={[]} /></ToastProvider>);
  try {
    await act(async () => subscribed('SUBSCRIBED'));
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(within(view.container).getByText('HANG1')).toBeTruthy();
    expect(within(view.container).getByText('Live updates')).toBeTruthy();
    await act(async () => late!({ data: [], error: null }));
    expect(within(view.container).getByText('HANG1')).toBeTruthy();
  } finally { view.unmount(); vi.useRealTimers(); }
});
