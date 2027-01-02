// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '../Toast';
import CashPage from '../cash/page';
import DriverFinancePage from '../driver-finance/page';
import FinancePage from './page';

const db = vi.hoisted(() => ({
  auth: { onAuthStateChange: vi.fn(), getSession: vi.fn() }, profile: vi.fn(), from: vi.fn(), rows: vi.fn(),
  rpc: vi.fn(), router: { replace: vi.fn() }, exportRows: vi.fn().mockReturnValue('csv'),
}));
vi.mock('next/navigation', () => ({ useRouter: () => db.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => db }));
vi.mock('@/lib/csv', () => ({ toCsv: db.exportRows }));

beforeEach(() => {
  db.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  db.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'operator' } } } });
  db.profile.mockResolvedValue({ data: { role: 'admin', display_name: 'Test operator' } });
  const query = { select: () => query, eq: () => query, single: db.profile, order: db.rows };
  db.from.mockReturnValue(query);
  db.rpc.mockResolvedValue({ data: [] });
  db.rows.mockResolvedValue({ data: [] });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([FinancePage, DriverFinancePage, CashPage])('offers retry for interrupted reads and only denies a confirmed non-admin on %s', async Page => {
  db.auth.getSession.mockRejectedValueOnce(new TypeError('offline'));
  db.profile.mockResolvedValueOnce({ error: { message: 'lost request' } })
    .mockResolvedValueOnce({ data: { role: 'dispatcher', display_name: 'Dispatcher' } });
  render(<ToastProvider><Page /></ToastProvider>);
  await screen.findByText(/Could not verify finance access/);
  await act(async () => { fireEvent.click(screen.getByText('Retry')); });
  expect(screen.getByText(/Could not verify finance access/)).toBeTruthy();
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText('Admin only');
  expect(db.rows).not.toHaveBeenCalled();
  expect(db.rpc).not.toHaveBeenCalled();
});

it('clears balances and inputs as soon as another operator signs in', async () => {
  db.rows.mockResolvedValue({ data: [{ driver_id: 'id', driver_name: 'Private driver', balance_egp: 40 }] });
  render(<ToastProvider><CashPage /></ToastProvider>);
  await screen.findByText('Private driver');
  db.profile.mockResolvedValue({ data: { role: 'dispatcher' } });
  await act(async () => db.auth.onAuthStateChange.mock.calls[0][0]('SIGNED_IN', { user: { id: 'other' } }));
  expect(screen.queryByText('Private driver')).toBeNull();
  await screen.findByText('Admin only');
});

it('shows partial receipts, collections and holds in the approved filter, summary, statement rows and CSV', async () => {
  const base = { accounting_version: 2, review_required: false, net_payable_egp: 120, paid_amount_egp: 45,
    status: 'finalized', order_count: 1, gross_sales_egp: 150, commission_egp: 30 };
  db.rows.mockResolvedValue({ data: [
    { ...base, id: 'a', restaurants: { name: 'Venue A' } },
    { ...base, id: 'b', restaurants: { name: 'Venue B' }, net_payable_egp: -65 },
    { ...base, id: 'c', restaurants: { name: 'Venue C' }, review_required: true },
    { ...base, id: 'd', restaurants: { name: 'Venue D' }, status: 'draft' },
  ] });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn().mockReturnValue('blob:csv') });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  render(<ToastProvider><FinancePage /></ToastProvider>);
  const approved = await screen.findByRole('button', { name: /Approved, balance due/ });
  fireEvent.click(approved);
  expect(approved.textContent).toContain('To pay · 75 EGP');
  expect(approved.textContent).toContain('To collect · 20 EGP');
  expect(approved.textContent).toContain('Held for review · 1');
  expect(screen.getByText('Approved to pay').parentElement?.textContent).toContain('75 EGP');
  expect(screen.queryByText('Venue D')).toBeNull();
  const table = within(screen.getByRole('table'));
  expect(table.getByText('Venue A').closest('tr')?.textContent).toContain('To pay · 75 EGP');
  expect(table.getByText('Venue B').closest('tr')?.textContent).toContain('To collect · 20 EGP');
  expect(table.getByText('Venue C').closest('tr')?.textContent).toContain('Held for review');
  fireEvent.click(screen.getByText('Export all statements'));
  const [header, rows] = db.exportRows.mock.calls[0];
  expect(rows.map((row: unknown[]) => row[header.indexOf('remaining_signed_egp')])).toEqual([75, -20, null, 75]);
  expect(rows[2][header.indexOf('balance_status')]).toBe('Held for review');
});
