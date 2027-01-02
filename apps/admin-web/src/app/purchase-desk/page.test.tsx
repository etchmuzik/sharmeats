// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PurchaseDesk from './page';
import { receipt, type Branch, type Desk, type Ticket } from './desk';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn(), profile = vi.fn(), assurance = vi.fn();
  const router = { replace: vi.fn() };
  const client = {
    rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'admin' } } }, error: null }), mfa: { getAuthenticatorAssuranceLevel: assurance } },
    from: () => ({ select: () => ({ eq: () => ({ single: profile }) }) }),
  };
  return { rpc, router, client, profile, assurance };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.client }));

const now = '2027-01-01T18:30:00Z';
const branch: Branch = { id: 'b1', name: 'Market', address: '35 Road', zone: 'naama', open: false, staffed_until: null, driver_available: true, items: 104 };
const ticket: Ticket = {
  id: 'one', short_code: 'SE1234', status: 'placed', placed_at: now, restaurant_id: 'b1', restaurant_name: 'Market',
  subtotal_egp: 220, total_egp: 245, kitchen_notes: 'Extra napkins', items: [
    { name: 'Twister', quantity: 2, lineTotalEgp: 220, modifierChoices: [{ modifierName: 'Heat', optionName: 'Mild' }], notes: 'No pickle' },
  ],
  mine: false, claimed_at: null, purchased_at: null, cost_egp: null, receipt_ref: null, ready_at: null,
};
const claimed: Ticket = { ...ticket, status: 'accepted', claimed_at: now, mine: true };
const paid: Ticket = { ...claimed, status: 'preparing', purchased_at: now, cost_egp: 190.25, receipt_ref: 'Order 145' };
let desk: Desk;
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  mocks.profile.mockResolvedValue({ data: { role: 'admin', display_name: 'Boss' }, error: null });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
  desk = { branches: [branch], orders: [ticket] };
  mocks.rpc.mockImplementation(async (name: string, args) => {
    if (name === 'independent_purchase_desk') return { data: desk, error: null };
    if (name === 'set_purchase_shift') desk = { ...desk, branches: [{ ...desk.branches[0], open: args.p_open, staffed_until: args.p_open ? '2099-01-01T13:00:00Z' : null }] };
    if (name === 'advance_purchase') desk = { ...desk, orders: [
      args.p_action === 'claim' ? claimed : args.p_action === 'purchase' ? paid
        : args.p_action === 'reconcile' ? { ...paid, status: desk.orders[0].status } : { ...paid, status: 'ready', ready_at: now },
    ] };
    return { error: null };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('requires admin role and a confirmed second factor before fetching the board', async () => {
  mocks.profile.mockResolvedValueOnce({ data: { role: 'dispatcher', display_name: 'Dispatcher' }, error: null });
  render(<PurchaseDesk />);
  expect(await screen.findByText(/Only administrators/)).toBeTruthy();
  cleanup();
  mocks.assurance.mockResolvedValueOnce({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null });
  render(<PurchaseDesk />);
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/login'));
  cleanup();
  mocks.assurance.mockResolvedValueOnce({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null });
  render(<PurchaseDesk />);
  await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/security'));
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('requires the selected branch shift to have a rider and confirmation, and permits immediate closure', async () => {
  desk.branches = [{ ...branch, driver_available: false }];
  render(<PurchaseDesk />);
  expect((await screen.findByText('Open for 2 hours') as HTMLButtonElement).disabled).toBe(true);
  desk = { ...desk, branches: [branch] };
  fireEvent.click(screen.getByText('Refresh'));
  await waitFor(() => expect((screen.getByText('Open for 2 hours') as HTMLButtonElement).disabled).toBe(false));
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(screen.getByText('Open for 2 hours'));
  expect(mocks.rpc).not.toHaveBeenCalledWith('set_purchase_shift', expect.anything());
  fireEvent.click(screen.getByText('Open for 2 hours'));
  fireEvent.click(await screen.findByText('Close now'));
  await screen.findByText('Open for 2 hours');
  expect(mocks.rpc).toHaveBeenCalledWith('set_purchase_shift', { p_restaurant_id: 'b1', p_open: true });
  expect(mocks.rpc).toHaveBeenCalledWith('set_purchase_shift', { p_restaurant_id: 'b1', p_open: false });
});

it('separates claim, real company spend and physical readiness, preserving the original customer amount', async () => {
  render(<PurchaseDesk />);
  const claim = await screen.findByText('Accept and claim');
  expect(screen.getByText(/10% Sharm Eats markup/)).toBeTruthy();
  expect(screen.getByText('Extra napkins')).toBeTruthy();
  expect(screen.getByText('Heat · Mild')).toBeTruthy();
  expect(screen.getByText('No pickle')).toBeTruthy();
  expect(screen.getByText(/Open dispatch/).getAttribute('href')).toBe('/#order-one');
  expect(screen.queryByLabelText('Receipt amount (EGP)')).toBeNull();
  fireEvent.click(claim);
  fireEvent.change(await screen.findByLabelText('Receipt amount (EGP)'), { target: { value: '190.255' } });
  fireEvent.change(screen.getByLabelText('Branch order reference'), { target: { value: '  Order 145  ' } });
  expect((screen.getByText('Record purchase') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Receipt amount (EGP)'), { target: { value: '190.25' } });
  expect(screen.queryByText('Mark ready for rider')).toBeNull();
  fireEvent.click(screen.getByText('Record purchase'));
  const ready = await screen.findByText('Mark ready for rider');
  expect(screen.getByText(/assigned rider only the branch pickup number/)).toBeTruthy();
  expect(screen.getByText('190.25 EGP')).toBeTruthy();
  expect(screen.getByText('29.75 EGP')).toBeTruthy();
  expect(screen.getByText('245.00 EGP')).toBeTruthy();
  fireEvent.click(ready);
  await screen.findByText(/Ready for rider/);
  expect(mocks.rpc.mock.calls.filter(([name]) => name !== 'independent_purchase_desk')).toEqual([
    ['advance_purchase', { p_order_id: 'one', p_action: 'claim' }],
    ['advance_purchase', { p_order_id: 'one', p_action: 'purchase', p_cost_egp: 190.25, p_receipt_ref: 'Order 145' }],
    ['advance_purchase', { p_order_id: 'one', p_action: 'ready' }],
  ]);
});

it('disallows duplicate purchases after a lost claim response and keeps other operators read-only', async () => {
  render(<PurchaseDesk />);
  const claim = await screen.findByText('Accept and claim');
  desk = { ...desk, orders: [{ ...claimed, mine: false }] };
  mocks.rpc.mockRejectedValueOnce(new Error('private debug detail'));
  fireEvent.click(claim);
  fireEvent.click(claim);
  await screen.findByText(/Another operator/);
  expect(screen.queryByText(/private debug/)).toBeNull();
  expect(screen.queryByText('Record purchase')).toBeNull();
  expect(screen.queryByText('Mark ready for rider')).toBeNull();
  expect(mocks.rpc.mock.calls.filter(([name]) => name === 'advance_purchase')).toHaveLength(1);
});

it('surfaces spend on cancelled orders separately without offering additional actions', async () => {
  desk.orders = [{ ...paid, status: 'cancelled' }];
  render(<PurchaseDesk />);
  await screen.findByText(/Cancelled or rejected after claim/);
  expect(screen.getByText('Order 145')).toBeTruthy();
  expect(screen.getByText('190.25 EGP')).toBeTruthy();
  expect(screen.queryByText('Mark ready for rider')).toBeNull();
  expect(screen.queryByText(/Food subtotal less branch cost/)).toBeNull();
});

it('enforces decimal and printable reference bounds', () => {
  for (const amount of ['0', '-1', '1e3', '1.555', '1000000', 'Infinity', '0x10']) expect(receipt(amount, 'a')).toBeNull();
  for (const ref of [' ', 'x'.repeat(81), 'a\nb', 'a\u0000b']) expect(receipt('1.00', ref)).toBeNull();
  expect(receipt('٠٫٠١', ' ١ ')).toEqual({ cost: 0.01, reference: '١' });
  expect(receipt('999999.99', 'x'.repeat(80))?.cost).toBe(999999.99);
});

it('can end a staffed but unavailable shift without taking another order', async () => {
  desk.branches = [{ ...branch, driver_available: false, staffed_until: '2099-01-01T13:00:00Z' }];
  render(<PurchaseDesk />);
  fireEvent.click(await screen.findByText('End remaining shift'));
  await waitFor(() => expect(screen.queryByText('End remaining shift')).toBeNull());
  expect(screen.queryByText('Accept and claim')).toBeNull();
  expect(mocks.rpc).toHaveBeenCalledWith('set_purchase_shift', { p_restaurant_id: 'b1', p_open: false });
});

it('flags a cancelled claim even if no receipt reached the server', async () => {
  desk.orders = [{ ...claimed, status: 'cancelled' }];
  render(<PurchaseDesk />);
  await screen.findByText(/No receipt recorded/);
  expect(screen.queryByText('Record purchase')).toBeNull();
  expect(screen.queryByText('Mark ready for rider')).toBeNull();
});

it.each(['cancelled', 'rejected'])('records prior spend on my %s order only after an explicit attestation', async status => {
  desk.orders = [{ ...claimed, status }];
  render(<PurchaseDesk />);
  await screen.findByText(/Do not buy or pay now/);
  expect(screen.queryByText(/Buy once|Claim before buying|Record purchase|Mark ready|Open dispatch/)).toBeNull();
  const submit = screen.getByText('Record prior expense') as HTMLButtonElement;
  const check = screen.getByRole('checkbox') as HTMLInputElement;
  const reference = screen.getByLabelText('Branch order reference');
  fireEvent.change(screen.getByLabelText('Receipt amount (EGP)'), { target: { value: '190.25' } });
  fireEvent.change(reference, { target: { value: 'Order 144' } });
  expect(submit.disabled).toBe(true);
  fireEvent.click(check);
  fireEvent.change(reference, { target: { value: 'Order 145' } });
  expect(check.checked).toBe(false);
  fireEvent.submit(submit.form!);
  expect(mocks.rpc).not.toHaveBeenCalledWith('advance_purchase', expect.anything());
  fireEvent.click(check);
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  fireEvent.click(submit);
  expect(mocks.rpc).not.toHaveBeenCalledWith('advance_purchase', expect.anything());
  fireEvent.click(submit);
  await screen.findByText(/Expense recorded. The order remains closed/);
  expect(mocks.rpc.mock.calls.filter(([name]) => name !== 'independent_purchase_desk')).toEqual([
    ['advance_purchase', { p_order_id: 'one', p_action: 'reconcile', p_cost_egp: 190.25, p_receipt_ref: 'Order 145' }],
  ]);
  expect(screen.getByText('Order 145')).toBeTruthy();
  expect(screen.queryByText(/Record prior expense|Record purchase|Mark ready/)).toBeNull();
});

it('withholds expense entry on unclaimed orders, other operators’ claims and previously recorded payments', async () => {
  desk.orders = [
    { ...ticket, id: 'unclaimed', status: 'rejected' },
    { ...claimed, id: 'theirs', status: 'cancelled', mine: false },
    { ...paid, id: 'logged', status: 'rejected' },
  ];
  render(<PurchaseDesk />);
  await screen.findByText('Order 145');
  expect(screen.queryByText('Record prior expense')).toBeNull();
  expect(screen.queryByLabelText('Receipt amount (EGP)')).toBeNull();
});

it('opens the exact dispatch ticket after loading and leaves receipt focus alone on refresh', async () => {
  history.replaceState(null, '', '#order-two');
  desk.orders = [ticket, { ...claimed, id: 'two', short_code: 'SE5678' }];
  try {
    render(<PurchaseDesk />);
    const amount = await screen.findByLabelText('Receipt amount (EGP)');
    expect(document.activeElement).toBe(amount.closest('article'));
    amount.focus();
    fireEvent.change(amount, { target: { value: '110.50' } });
    desk = { ...desk };
    fireEvent.click(screen.getByText('Refresh'));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toBe(amount);
    expect((amount as HTMLInputElement).value).toBe('110.50');
    desk = { ...desk, orders: [] };
    fireEvent.click(screen.getByText('Refresh'));
    expect(await screen.findByText(/no longer on the desk/)).toBeTruthy();
  } finally { history.replaceState(null, '', '/'); }
});
