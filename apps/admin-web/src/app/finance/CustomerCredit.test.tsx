// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CustomerCredit } from './CustomerCredit';

const db = vi.hoisted(() => ({ rpc: vi.fn(), maybeSingle: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({
  rpc: db.rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: db.maybeSingle }) }) }),
}) }));
const operatorId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const orderId = '00000000-0000-4000-8000-000000000003';

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (_key: string, _options: unknown, send: (lock: object) => Promise<void>) => send({}),
  } });
  db.maybeSingle.mockResolvedValue({ data: { id: orderId, user_id: userId } });
  db.rpc.mockImplementation(async (_name, args) => ({ data: args.p_request_id }));
});
afterEach(() => {
  cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetAllMocks();
});

function issue() {
  fireEvent.change(screen.getByLabelText('Order code or user ID'), { target: { value: 'se-4f2k' } });
  fireEvent.change(screen.getByLabelText('Amount (EGP)'), { target: { value: '50' } });
  fireEvent.change(screen.getByLabelText('Note (internal)'), { target: { value: ' Cold dinner ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Issue credit' }));
}

it('restores the exact request after a lost response and only a new confirmation creates another credit', async () => {
  db.rpc.mockRejectedValueOnce(new TypeError('lost reply'));
  const first = render(<CustomerCredit operatorId={operatorId} />);
  issue();
  await screen.findByText(/Credit unconfirmed/);
  const [name, args] = db.rpc.mock.calls[0];
  expect(name).toBe('admin_issue_credit_once');
  expect(args).toEqual({ p_request_id: expect.any(String), p_operator_id: operatorId, p_user_id: userId,
    p_order_id: orderId, p_amount_egp: 50, p_reason: 'goodwill', p_note: 'Cold dinner' });
  expect(JSON.stringify(localStorage)).not.toContain('Cold dinner');
  first.unmount();
  render(<CustomerCredit operatorId={operatorId} />);
  expect((screen.getByLabelText('Amount (EGP)') as HTMLInputElement).matches(':disabled')).toBe(true);
  fireEvent.click(screen.getByText('Retry same credit'));
  await screen.findByText(/Confirmed 50 EGP/);
  expect(db.rpc.mock.calls[1]).toEqual([name, args]);
  expect(db.maybeSingle).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  issue();
  await waitFor(() => expect(db.rpc).toHaveBeenCalledTimes(3));
  expect(db.rpc.mock.calls[2][1].p_request_id).not.toBe(args.p_request_id);
  expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('new credit'));
});

it('a missing RPC or missing receipt keeps the same ID and cannot fall back to the old writer', async () => {
  db.rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce({ data: null });
  render(<CustomerCredit operatorId={operatorId} />);
  issue();
  await screen.findByText(/Credit unconfirmed/);
  fireEvent.click(screen.getByText('Retry same credit'));
  await screen.findByText(/Credit unconfirmed/);
  expect(db.rpc).toHaveBeenCalledTimes(2);
  expect(db.rpc.mock.calls[1]).toEqual(db.rpc.mock.calls[0]);
  expect(db.rpc.mock.calls[1][0]).toBe('admin_issue_credit_once');
});

it('blocks writes without durable storage', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  render(<CustomerCredit operatorId={operatorId} />);
  issue();
  await screen.findByText(/Could not prepare/);
  expect(db.rpc).not.toHaveBeenCalled();
});

it('releases a rejected decision for correction without leaking the internal error', async () => {
  db.rpc.mockResolvedValueOnce({ error: { code: '23514', message: 'ORDER_CREDIT_LIMIT_EXCEEDED sensitive' } });
  render(<CustomerCredit operatorId={operatorId} />);
  issue();
  await screen.findByText(/exceeds the remaining order credit/);
  expect(screen.queryByText(/sensitive/)).toBeNull();
  expect(localStorage.length + sessionStorage.length).toBe(0);
});
