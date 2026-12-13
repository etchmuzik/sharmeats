// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { OpsOrder } from '@/lib/types';
import { kitchenPhone, reviewFragment } from '@/lib/dispatchReview';
import { OfferNotificationIssues } from './OfferNotificationIssues';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ rpc }) }));

it('uses the driver deadline without polling on each tick', async () => {
  vi.useFakeTimers();
  const onFind = vi.fn();
  const issue = { offer_id: '1', order_code: 'OFFER', driver_name: 'Driver', issue: 'no_token',
    deadline: new Date(Date.now() + 3000).toISOString() };
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'ops_can' ? true : name === 'dispatch_offer_notification_issues' ? [issue] : [],
  }));
  const view = render(<OfferNotificationIssues orders={[]} onFind={onFind} />);
  try {
    await act(async () => {});
    expect(screen.getByRole('timer').textContent).toContain('3 s');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByRole('timer').textContent).toContain('1 s');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByText(/Offer deadline reached/)).toBeTruthy();
    expect(screen.queryByText(/No registered device/)).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Find order' }));
    expect(onFind).toHaveBeenCalledWith('OFFER');
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

it('keeps resolved and expired requests in history only, with actionable copy for current work', async () => {
  const notices = [
    { message_id: 'a', order_code: 'DECIDE', event: 'order_item_decision', transport: 'no_token' },
    { message_id: 'b', order_code: 'DONE', event: 'customer_handoff_request', transport: 'expired' },
    { message_id: 'c', order_code: 'CLOSED', event: 'driver_handoff_update', transport: 'failed' },
    { message_id: 'd', order_code: 'STARTED', event: 'order_placed_merchant', transport: 'no_token' },
    { message_id: 'e', order_code: 'PICKUP', event: 'merchant_handoff_request', transport: 'failed' },
  ];
  const orders = ['DECIDE', 'DONE', 'STARTED', 'PICKUP'].map(short_code => ({ short_code, status: 'preparing' } as OpsOrder));
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'ops_can' ? true : name === 'dispatch_delivery_notice_status' ? notices : [],
  }));
  const view = render(<OfferNotificationIssues orders={orders} onFind={vi.fn()} />);
  try {
    expect(await screen.findByText(/Wait for their decision/)).toBeTruthy();
    expect(screen.getByText(/Ask kitchen staff/)).toBeTruthy();
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['DECIDE', 'PICKUP']);
    expect(screen.getByText(/Recent notification activity/).closest('details')?.textContent).toContain('Handoff update for driver');
  } finally { view.unmount(); }
});

it('limits review redirects and dial links to validated values', () => {
  const fragment = '#review-d34917a6-a7de-4174-a44c-346fc5742818-2';
  expect(reviewFragment(fragment)).toBe(fragment);
  expect(reviewFragment(fragment + '?next=/elsewhere')).toBe('');
  expect(reviewFragment('https://example.org')).toBe('');
  expect(kitchenPhone('*100#')).toBeNull();
  expect(kitchenPhone('tel:1234567;ext=1')).toBeNull();
});

it('loads outcome cohorts only on expansion and manual refresh', async () => {
  const read = vi.fn().mockResolvedValueOnce({ data: [{
    as_of: new Date().toISOString(), unanswered_offers: 3, kitchen_claimed_60s: 1, kitchen_cases: 4,
    item_decisions_on_time: 0, item_requests: 0,
    registered_drivers: 2, eligible_drivers: 3, registered_restaurants: 0, active_restaurants: 5, restaurants_missing_staff: 0,
  }] }).mockResolvedValueOnce({ data: null, error: { code: '42501' } })
    .mockResolvedValueOnce({ data: [{ as_of: new Date().toISOString(), unanswered_offers: 0,
      kitchen_claimed_60s: 0, kitchen_cases: 0, item_decisions_on_time: 0, item_requests: 0 }] });
  rpc.mockReset().mockImplementation(async (name: string) =>
    name === 'dispatch_notification_outcomes' ? read() : { data: name === 'ops_can' ? true : [] });
  const view = render(<OfferNotificationIssues orders={[]} onFind={vi.fn()} />);
  try {
    const summary = await screen.findByText('Device registrations and 24-hour outcomes');
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(summary);
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    expect(screen.getByText('No eligible cases')).toBeTruthy();
    expect(screen.getByText('Current push registrations')).toBeTruthy();
    expect(screen.getByText('Outcomes in the last 24 hours')).toBeTruthy();
    expect(screen.getByText('2 of 3')).toBeTruthy();
    expect(screen.getByText('0 of 5')).toBeTruthy();
    expect(screen.getByText(/Registration does not confirm delivery/)).toBeTruthy();
    expect(screen.getByText(/Ask linked staff to sign in/)).toBeTruthy();
    expect(screen.queryByText(/Ask drivers to sign in/)).toBeNull();
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh outcomes' }));
    expect(await screen.findByText('Outcomes unavailable.')).toBeTruthy();
    expect(screen.queryByText('1 of 4')).toBeNull();
    expect(screen.queryByText('2 of 3')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh outcomes' }));
    expect(await screen.findByText('Outcomes unavailable.')).toBeTruthy();
    expect(screen.queryByText('No active verified drivers with a linked account')).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
  } finally { view.unmount(); }
});

it('shows Arabic guidance for zero registration only when the roster is eligible', async () => {
  const row = {
    as_of: new Date().toISOString(), unanswered_offers: 0, kitchen_claimed_60s: 0, kitchen_cases: 0,
    item_decisions_on_time: 0, item_requests: 0,
    registered_drivers: 0, eligible_drivers: 3, registered_restaurants: 0, active_restaurants: 0, restaurants_missing_staff: 0,
  };
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'ops_can' ? true : name === 'dispatch_notification_outcomes' ? [row] : [],
  }));
  window.localStorage.setItem('dispatch-language', 'ar');
  const view = render(<OfferNotificationIssues orders={[]} onFind={vi.fn()} />);
  try {
    fireEvent.click(await screen.findByText('تسجيل الأجهزة ونتائج آخر ٢٤ ساعة'));
    expect(await screen.findByText('٠ من ٣')).toBeTruthy();
    expect(screen.getByText(/اطلب من السائقين تسجيل الدخول/)).toBeTruthy();
    expect(screen.getByText('لا توجد مطاعم نشطة')).toBeTruthy();
    expect(screen.queryByText(/اطلب من الموظفين المرتبطين/)).toBeNull();
    expect(screen.getByText(/التسجيل لا يؤكد وصول التنبيه/)).toBeTruthy();
  } finally {
    view.unmount();
    window.localStorage.removeItem('dispatch-language');
  }
});

it('asks for a staff link before device registration and explains an empty driver roster', async () => {
  const row = {
    as_of: new Date().toISOString(), unanswered_offers: 0, kitchen_claimed_60s: 0, kitchen_cases: 0,
    item_decisions_on_time: 0, item_requests: 0, registered_drivers: 0, eligible_drivers: 0,
    registered_restaurants: 0, active_restaurants: 1, restaurants_missing_staff: 1,
  };
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'ops_can' ? true : name === 'dispatch_notification_outcomes' ? [row] : [],
  }));
  const view = render(<OfferNotificationIssues orders={[]} onFind={vi.fn()} />);
  try {
    fireEvent.click(await screen.findByText('Device registrations and 24-hour outcomes'));
    expect(await screen.findByText('No active verified drivers with a linked account')).toBeTruthy();
    expect(screen.getByText('0 of 1')).toBeTruthy();
    expect(screen.getByText('Active restaurants without linked, unblocked staff').nextElementSibling?.textContent).toBe('1');
    expect(screen.getByText(/Link an unblocked staff account/)).toBeTruthy();
    expect(screen.queryByText(/allow notifications/)).toBeNull();
    expect(screen.queryByText('0 of 0')).toBeNull();
  } finally { view.unmount(); }
});
