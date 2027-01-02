// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DeliveryOperationsPage from './page';

const db = vi.hoisted(() => ({
  auth: { onAuthStateChange: vi.fn() }, rpc: vi.fn(), access: vi.fn(), unsubscribe: vi.fn(), router: { replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useRouter: () => db.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => db }));
vi.mock('@/components/DeliveryCashFlow', () => ({ default: () => <p>Private cash</p> }));
vi.mock('./ReportTables', () => ({ ReportTables: () => <p>Private report</p>, CompletedDeliveries: () => null }));
vi.mock('./Activity', () => ({ Activity: () => null }));
const access = { data: { role: 'admin', capabilities: ['view_analytics','manage_operations'], mfa_satisfied: true } };
const session = (actor: string, token = 't') => ({ user: { id: actor }, access_token: token });
const report = { buckets: [], driver_options: [], company_options: [] };
beforeEach(() => {
  db.auth.onAuthStateChange.mockImplementation(callback => {
    callback('INITIAL_SESSION', session('operator-1'));
    return { data: { subscription: { unsubscribe: db.unsubscribe } } };
  });
  db.access.mockResolvedValue(access);
  db.rpc.mockImplementation(name => {
    if (name === 'my_ops_access') return db.access();
    if (name === 'save_delivery_company') return Promise.resolve({ data: 'company-id' });
    return { abortSignal: async () => ({ data: name === 'delivery_operations_report' ? report : [] }) };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

it('keeps the open draft and focus on resume, minute refresh and token renewal, then clears it for a different operator', async () => {
  vi.useFakeTimers();
  await act(async () => { render(<DeliveryOperationsPage />); });
  const toggle = screen.getByText('Manage delivery companies');
  fireEvent.click(toggle);
  const field = screen.getByLabelText('Company name') as HTMLInputElement;
  field.focus();
  fireEvent.change(field, { target: { value: 'Keep my draft' } });
  await act(async () => { fireEvent.focus(window); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  const auth = db.auth.onAuthStateChange.mock.calls[0][0];
  await act(async () => auth('TOKEN_REFRESHED', session('operator-1','rotated')));
  expect(db.auth.onAuthStateChange).toHaveBeenCalledTimes(1);
  expect(db.rpc.mock.calls.filter(([name]) => name === 'delivery_operations_report').length).toBeGreaterThanOrEqual(4);
  expect(toggle.closest('details')?.open).toBe(true);
  expect(document.activeElement).toBe(field);
  expect(screen.getByDisplayValue('Keep my draft')).toBe(field);
  await act(async () => { fireEvent.click(screen.getByText('Save company')); });
  expect(screen.getByText('Delivery company saved.')).toBeTruthy();
  await act(async () => auth('SIGNED_IN', session('operator-2','different')));
  expect(screen.queryByDisplayValue('Keep my draft')).toBeNull();
  expect(screen.queryByText('Delivery company saved.')).toBeNull();
  expect(screen.getByText('Manage delivery companies').closest('details')?.open).toBe(false);
});

it('shows a retry after an interruption and separates verification from a denied capability', async () => {
  db.access.mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce({ error: { message: 'network' } })
    .mockResolvedValueOnce({ data: { role: 'dispatcher', mfa_satisfied: false, capabilities: [] } })
    .mockResolvedValueOnce({ data: { role: 'dispatcher', mfa_satisfied: true, capabilities: [] } });
  render(<DeliveryOperationsPage />);
  await screen.findByText(/Could not verify/);
  await act(async () => { fireEvent.click(screen.getByText('Retry')); });
  expect(screen.getByText(/Could not verify/)).toBeTruthy();
  fireEvent.click(screen.getByText('Retry'));
  expect((await screen.findByText('Verify account')).getAttribute('href')).toBe('/security');
  fireEvent.click(screen.getByText('Retry'));
  await screen.findByText('Staff access required');
  expect(db.rpc.mock.calls.every(([name]) => name === 'my_ops_access')).toBe(true);
});

it('clears privileged settings when management rights change on a refresh', async () => {
  render(<DeliveryOperationsPage />);
  await screen.findByText('Private cash');
  db.access.mockResolvedValue({ data: { role: 'dispatcher', capabilities: ['dispatch_orders'], mfa_satisfied: true } });
  await act(async () => { fireEvent.focus(window); });
  expect(screen.getByText('Private report')).toBeTruthy();
  expect(screen.queryByText('Private cash')).toBeNull();
  expect(screen.queryByText('Manage delivery companies')).toBeNull();
  db.access.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { fireEvent.focus(window); });
  expect(screen.getByText(/Could not verify/)).toBeTruthy();
  expect(screen.queryByText('Private report')).toBeNull();
});

it('hides protected controls during an interruption but restores the same authorized draft on retry', async () => {
  render(<DeliveryOperationsPage />);
  fireEvent.click(await screen.findByText('Manage delivery companies'));
  fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Draft survives' } });
  db.access.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { fireEvent.focus(window); });
  expect(screen.queryByDisplayValue('Draft survives')).toBeNull();
  expect(screen.queryByText('Private cash')).toBeNull();
  fireEvent.click(screen.getByText('Retry'));
  expect((await screen.findByDisplayValue('Draft survives')).closest('details')?.open).toBe(true);
});
