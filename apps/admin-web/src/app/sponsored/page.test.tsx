// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cairoDay, shiftDay } from '@/lib/deliveryOperations';
import { actions, conflict, totals, type Placement } from './bookings';
import SponsoredPage from './page';

const mocks = vi.hoisted(() => {
  const router = { replace: vi.fn() };
  const profile = vi.fn(), assurance = vi.fn(), history = vi.fn(), save = vi.fn(), venues = vi.fn();
  const filters = { eq: vi.fn().mockReturnThis(), order: venues };
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'admin' } } } }),
      mfa: { getAuthenticatorAssuranceLevel: assurance },
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: (table: string) => ({ select: () => table === 'restaurants' ? filters : { eq: () => ({ single: profile }) } }),
    rpc: (name: string, args: unknown) => name === 'admin_sponsored_placements' ? history() : save(name, args),
  };
  return { client, router, filters, profile, assurance, venues, history, save, toast: vi.fn() };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.client }));
vi.mock('../Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const venue = { id: 'restaurant', name: 'Test Kitchen' };
const today = cairoDay(new Date()), tomorrow = shiftDay(today, 1);
const reserved: Placement = {
  id: 'booking', restaurant_id: venue.id, restaurant_name: venue.name, slot: 'home', starts_on: today,
  ends_on: tomorrow, fee_egp: 900, status: 'reserved', paid_at: null, cancelled_at: null, refunded_at: null,
  views: 0, taps: 0, eligible: true,
};
const paid: Placement = { ...reserved, status: 'active', paid_at: today, views: 40, taps: 3 };
const cancelled: Placement = { ...paid, status: 'cancelled', cancelled_at: today };
const refunded: Placement = { ...cancelled, refunded_at: today };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.profile.mockResolvedValue({ data: { role: 'admin' } });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' } });
  mocks.venues.mockResolvedValue({ data: [venue] });
  mocks.history.mockResolvedValue({ data: [] });
  mocks.save.mockResolvedValue({ data: 'booking' });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const edit = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function renderForm() {
  render(<SponsoredPage />);
  await screen.findByRole('option', { name: venue.name });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: venue.id } });
  edit('Total fee (EGP)', '900');
}

it('checks admin access and MFA before showing commerce data and clears it on revoked access', async () => {
  mocks.history.mockResolvedValue({ data: [paid] });
  await renderForm();
  expect(screen.getByText('7.5% tap rate')).toBeTruthy();
  mocks.assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' } });
  fireEvent.click(button('Refresh'));
  await screen.findByText(/verified admin/);
  expect(screen.queryByText('7.5% tap rate')).toBeNull();
  expect(mocks.router.replace).toHaveBeenCalledWith('/security');
  expect(mocks.history).toHaveBeenCalledOnce();
  expect(mocks.venues).toHaveBeenCalledOnce();
});

it('never queries bookings or eligible partners for dispatchers', async () => {
  mocks.profile.mockResolvedValue({ data: { role: 'dispatcher' } });
  render(<SponsoredPage />);
  await screen.findByText(/verified admin/);
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.venues).not.toHaveBeenCalled();
});

it('checks both inclusive dates and only offers the unoccupied screen, with no double submission', async () => {
  mocks.history.mockResolvedValue({ data: [reserved] });
  await renderForm();
  for (const pair of [['is_active', true], ['merchant_type', 'third_party'], ['vertical_id', 'food']]) {
    expect(mocks.filters.eq).toHaveBeenCalledWith(...pair);
  }
  edit('First day', tomorrow);
  expect(button('Reserve slot').disabled).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /Browse/ }));
  for (const value of ['0', '21.99', '2147483648']) {
    edit('Total fee (EGP)', value);
    expect(button('Reserve slot').disabled).toBe(true);
  }
  edit('Total fee (EGP)', '٩٠٠');
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(button('Reserve slot'));
  expect(mocks.save).not.toHaveBeenCalled();
  const result = Promise.withResolvers<{ data: string }>();
  mocks.save.mockReturnValueOnce(result.promise);
  fireEvent.click(button('Reserve slot'));
  fireEvent.click(button('Reserve slot'));
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.save).toHaveBeenCalledWith('admin_book_sponsored_placement', {
    p_restaurant_id: venue.id, p_slot: 'browse', p_starts_on: tomorrow, p_ends_on: tomorrow, p_fee_egp: 900,
  });
  await act(async () => result.resolve({ data: 'id' }));
  expect(mocks.history).toHaveBeenCalledTimes(2);
  expect(button('Reserve slot').disabled).toBe(true);
});

it('rechecks the schedule after a conflict or an ambiguous response without replaying a write', async () => {
  await renderForm();
  mocks.save.mockResolvedValueOnce({ error: { message: 'SLOT_TAKEN sensitive' } });
  mocks.history.mockResolvedValue({ data: [reserved] });
  fireEvent.click(button('Reserve slot'));
  await screen.findByText('Reserved');
  expect(mocks.toast).toHaveBeenCalledWith('Those dates were just booked. Check availability again.', 'error');
  expect(button('Reserve slot').disabled).toBe(true);
  mocks.save.mockRejectedValueOnce(new Error('sensitive'));
  mocks.history.mockResolvedValue({ data: [paid] });
  fireEvent.click(button('Record payment'));
  await screen.findByText('Paid');
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('Update unconfirmed'), 'error');
  expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
});

it('requires explicit confirmation for off-platform payment, cancellation and refund', async () => {
  mocks.history.mockResolvedValue({ data: [reserved] });
  await renderForm();
  for (const [name, action, next, status] of [
    ['Record payment', 'pay', paid, 'Paid'], ['Cancel booking', 'cancel_paid', cancelled, 'Refund due'],
    ['Record refund', 'refund', refunded, 'Refunded'],
  ] as const) {
    mocks.history.mockResolvedValue({ data: [next] });
    fireEvent.click(button(name));
    expect(mocks.save).toHaveBeenLastCalledWith('admin_update_sponsored_placement', { p_id: 'booking', p_action: action });
    await screen.findByText(status);
  }
  expect(window.confirm).toHaveBeenCalledTimes(3);
  expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('900 EGP'));
  expect(screen.queryByRole('button', { name: 'Record refund' })).toBeNull();
  fireEvent.click(button('العربية'));
  expect(screen.getByRole('main').getAttribute('dir')).toBe('rtl');
  expect(screen.getByText('تم ردّ المبلغ')).toBeTruthy();
});

it('never treats a failed or incomplete history as available space', async () => {
  mocks.history.mockResolvedValueOnce({ error: { message: 'sensitive' } })
    .mockResolvedValueOnce({ data: [reserved], count: 2 })
    .mockReturnValueOnce({ range: async () => ({ data: [{ ...paid, id: 'second', slot: 'browse' }] }) });
  render(<SponsoredPage />);
  await screen.findByText(/Could not load bookings/);
  expect(screen.queryByText('Available')).toBeNull();
  fireEvent.click(button('Refresh'));
  await waitFor(() => expect(screen.getByText('1,800 EGP')).toBeTruthy());
  expect(screen.queryByText('Available')).toBeNull();
});

it('separates holds, actual collections, cancellations and past unpaid dates', () => {
  const expired: Placement = { ...reserved, status: 'ended' };
  expect(actions(expired)).toEqual([]);
  expect(actions({ ...reserved, eligible: false })).toEqual(['cancel']);
  expect(actions({ ...cancelled, eligible: false })).toEqual(['refund']);
  expect(totals([expired, paid, reserved, cancelled, refunded])).toEqual({
    booked: 1800, collected: 1800, pendingRefund: 900,
  });
  expect(conflict([reserved], 'home', shiftDay(tomorrow, 1), shiftDay(tomorrow, 1))).toBeUndefined();
  expect(conflict([cancelled], 'home', today, tomorrow)).toBeUndefined();
});
