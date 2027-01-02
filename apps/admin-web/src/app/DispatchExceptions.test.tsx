// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { OpsOrder } from '@/lib/types';
import { DispatchExceptions } from './DispatchExceptions';
import { ToastProvider } from './Toast';

const client = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => client }));

it.each([
  ['kitchen_start_overdue', false, 'Kitchen has not confirmed preparation started', 'Contact the kitchen.', 'Order and dispatch history', 'No offer has been sent.', 'Choose a driver'],
  ['kitchen_ready_overdue', true, 'لم يؤكد المطبخ أن الطلب جاهز للاستلام', 'تواصل مع المطبخ.', 'سجل الطلب والتوزيع', 'لم يُرسل أي عرض بعد.', 'اختيار سائق'],
] as const)('routes %s to the kitchen and retains the dispatch timeline', async (cause, arabic, label, step, historyLabel, noOffer, assign) => {
  const id = 'b34917a6-a7de-4174-a44c-346fc5742818';
  const order = { id, short_code: 'KITCHEN', status: cause === 'kitchen_start_overdue' ? 'accepted' : 'preparing',
    restaurant_name: 'Seaside', fulfillment_type: 'platform', payment_method: 'cash_on_delivery', assigned_driver_id: null } as OpsOrder;
  const now = new Date().toISOString();
  const issue = { order_id: id, episode: 1, opened_at: now, response_due_at: now, reasons: [cause, 'undispatched'],
    owner_id: null, ownership: 'team', short_code: order.short_code, restaurant_name: order.restaurant_name, status: order.status };
  client.rpc.mockImplementation(async (name: string) => ({ data: name === 'order_ops_exception_queue' ? [issue] : [], error: null }));
  const offers = { select: () => offers, eq: () => offers, order: () => offers, limit: async () => ({ data: [], error: null }) };
  client.from.mockReturnValue(offers);
  const view = render(<ToastProvider><DispatchExceptions orders={[order]} driverName={() => ''} select={vi.fn()} arabic={arabic} refreshKey={0} /></ToastProvider>);
  try {
    expect(await screen.findByText(label, { exact: false })).toBeTruthy();
    expect(screen.getByText(step, { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: historyLabel }));
    expect(await screen.findByText(noOffer)).toBeTruthy();
    expect(screen.queryByRole('button', { name: assign })).toBeNull();
  } finally { view.unmount(); }
});

it('focuses only the linked episode and shows the kitchen call after a confirmed claim', async () => {
  const id = 'd34917a6-a7de-4174-a44c-346fc5742818';
  const order = { id, restaurant_id: 'kitchen', short_code: 'LINKED', restaurant_name: 'Seaside', status: 'placed' } as OpsOrder;
  const now = new Date().toISOString();
  const issue = { order_id: id, episode: 2, opened_at: now, response_due_at: now,
    reasons: ['restaurant_confirmation'], ownership: 'team', short_code: order.short_code,
    restaurant_name: order.restaurant_name, status: order.status };
  client.rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
    if (name === 'manage_order_ops_exception' && args?.p_order_id === id && args?.p_episode === 2 && args?.p_action === 'claim') {
      issue.ownership = 'mine';
    }
    return { data: name === 'order_ops_exception_queue' ? [{ ...issue }] : [], error: null };
  });
  const contact = { select: () => contact, eq: () => contact, maybeSingle: async () => ({ data: { phone: '+20 100 000 0000' }, error: null }) };
  client.from.mockReturnValue(contact);
  history.replaceState(null, '', '#review-' + id + '-1');
  const view = render(<ToastProvider><DispatchExceptions orders={[order]} driverName={() => ''} select={vi.fn()} arabic={false} refreshKey={0} /></ToastProvider>);
  try {
    expect(await screen.findByText(/This review is no longer open/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Call kitchen/ })).toBeNull();
    history.replaceState(null, '', '#review-' + id + '-2');
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(document.activeElement?.id).toBe('review-' + id + '-2');
    fireEvent.click(screen.getByRole('button', { name: 'Claim review' }));
    expect((await screen.findByRole('link', { name: /Call kitchen/ })).getAttribute('href')).toBe('tel:+201000000000');
  } finally {
    view.unmount();
    history.replaceState(null, '', '/');
  }
});

it('keeps offers out of the exception history until the purchase has cleared', async () => {
  const order = { id: 'purchase', short_code: 'HELD', status: 'accepted', restaurant_name: 'Bay',
    fulfillment_type: 'platform', payment_method: 'cash_on_delivery', assigned_driver_id: null } as OpsOrder;
  const now = new Date().toISOString();
  const issue = { order_id: order.id, episode: 1, opened_at: now, response_due_at: now, reasons: ['undispatched'],
    ownership: 'team', short_code: order.short_code, restaurant_name: order.restaurant_name, status: order.status };
  client.rpc.mockImplementation(async (name: string) => ({ data: name === 'order_ops_exception_queue' ? [issue] : [], error: null }));
  const offers = { select: () => offers, eq: () => offers, order: () => offers, limit: async () => ({ data: [], error: null }) };
  client.from.mockReturnValue(offers);
  const panel = (confirmed: boolean) => <ToastProvider><DispatchExceptions
    purchases={{ can_open: true, orders: { purchase: confirmed ? 'purchased' : 'purchase_pending' } }}
    orders={[{ ...order, status: confirmed ? 'preparing' : 'accepted' }]} driverName={() => ''} select={vi.fn()}
    arabic={false} refreshKey={0} /></ToastProvider>;
  const view = render(panel(false));
  try {
    fireEvent.click(await screen.findByText('Order and dispatch history'));
    await screen.findByText('No offer has been sent.');
    expect(screen.getByText(/Waiting for purchase confirmation/)).toBeTruthy();
    expect(screen.getByText('Open purchase').getAttribute('href')).toBe('/purchase-desk/#order-purchase');
    expect(screen.queryByText('Choose a driver')).toBeNull();
    expect(screen.queryByText(/arrange pickup/)).toBeNull();
    view.rerender(panel(true));
    expect(screen.getByText('Choose a driver')).toBeTruthy();
  } finally { view.unmount(); }
});
