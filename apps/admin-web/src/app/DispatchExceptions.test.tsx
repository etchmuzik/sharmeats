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
