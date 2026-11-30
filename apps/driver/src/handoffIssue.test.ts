import { afterEach, expect, it, vi } from 'vitest';
const { rpc, storage } = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    rpc: vi.fn(),
    storage: {
      getItem: async (k: string) => values.get(k) ?? null,
      setItem: async (k: string, v: string) => { values.set(k, v); },
      removeItem: async (k: string) => { values.delete(k); }, values,
    },
  };
});
vi.mock('./supabase', () => ({ getSupabase: () => ({ rpc }) }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage }));
import { reportKind, readIssue, reportHandoffIssue, respondToHandoffIssue, type HandoffIssue } from './handoffIssue';

const issue: HandoffIssue = {
  id: 'incident', order_id: 'order', kind: 'customer_unreachable', status: 'awaiting_response',
  deadline_at: '2026-11-30T12:00:00Z', response: null, actions: ['still_blocked', 'contact_restored'],
};
afterEach(() => { rpc.mockReset(); storage.values.clear(); });

it('offers reporting only for the stage where the driver can observe the problem', () => {
  expect(reportKind('preparing')).toBe('restaurant_closed');
  expect(reportKind('ready')).toBe('restaurant_closed');
  expect(reportKind('out_for_delivery')).toBe('customer_unreachable');
  for (const stage of ['placed', 'picked_up', 'delivered', 'cancelled'] as const) expect(reportKind(stage)).toBeNull();
});
it('validates the scoped order and deadline before exposing any actions', () => {
  expect(readIssue(null, 'order')).toBeNull();
  expect(() => readIssue(issue, 'another-order')).toThrow();
  expect(() => readIssue({ ...issue, deadline_at: 'unknown' }, 'order')).toThrow();
  expect(() => readIssue({ ...issue, kind: 'other' }, 'order')).toThrow();
  expect(readIssue(issue, 'order')).toEqual(issue);
});
it('coalesces double taps and uses the same deduplication token after a lost confirmation', async () => {
  rpc.mockResolvedValueOnce({ error: new Error('connection lost') });
  const first = reportHandoffIssue('rider', 'order', 'customer_unreachable', null);
  expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', null)).toBe(first);
  await expect(first).rejects.toThrow('connection lost');
  const firstRequest = rpc.mock.calls[0][1];
  rpc.mockResolvedValueOnce({ data: issue });
  await expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', null)).resolves.toEqual(issue);
  expect(rpc.mock.calls[1][1]).toEqual(firstRequest);
  expect(storage.values.size).toBe(0);
});
it('starts a fresh incident after readback shows that the missing response belonged to a resolved issue', async () => {
  rpc.mockResolvedValueOnce({ error: new Error('connection lost') });
  await expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', null)).rejects.toThrow();
  rpc.mockResolvedValueOnce({ data: { ...issue, id: 'second' } });
  await reportHandoffIssue('rider', 'order', 'customer_unreachable', 'resolved-first');
  expect(rpc.mock.calls[0][1].p_request_id).not.toEqual(rpc.mock.calls[1][1].p_request_id);
});
it('only submits an available response and verifies the same incident in the response', async () => {
  await expect(respondToHandoffIssue({ ...issue, actions: [] }, 'contact_restored')).rejects.toThrow();
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: { ...issue, id: 'some-other-incident' } });
  await expect(respondToHandoffIssue(issue, 'still_blocked')).rejects.toThrow();
  expect(rpc).toHaveBeenCalledWith('respond_order_handoff_issue', { p_issue_id: issue.id, p_action: 'still_blocked' });
});

const handoffKey = 'sharmeats.driver.handoff/rider/order/customer_unreachable';
it.each(['{', 'null', '{}', '{"id":"broken","previousIssueId":null}',
  '{"id":"12345678-0000-4000-8000-123456789012","previousIssueId":7}'])(
  'recovers the active server incident when its cached deduplication token is malformed (%s)', async corrupted => {
    storage.values.set(handoffKey, corrupted);
    rpc.mockResolvedValueOnce({ data: issue });
    await expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', null)).resolves.toEqual(issue);
    expect(rpc.mock.calls).toEqual([['get_order_handoff_issue', { p_order_id: 'order' }]]);
    expect(storage.values.has(handoffKey)).toBe(false);
  },
);

it('keeps the corrupt entry until readback works and adopts a newly resolved incident', async () => {
  storage.values.set(handoffKey, '{');
  rpc.mockResolvedValueOnce({ error: new Error('offline') });
  await expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', null)).rejects.toThrow('offline');
  expect(storage.values.get(handoffKey)).toBe('{');
  const resolved = { ...issue, status: 'resolved' };
  rpc.mockResolvedValueOnce({ data: resolved });
  await expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', null)).resolves.toEqual(resolved);
  expect(rpc.mock.calls.every(([name]) => name === 'get_order_handoff_issue')).toBe(true);
});

it('replaces a damaged token when the server only knows the previously acknowledged incident', async () => {
  storage.values.set(handoffKey, '{');
  rpc.mockResolvedValueOnce({ data: { ...issue, status: 'resolved' } });
  rpc.mockResolvedValueOnce({ error: new Error('response lost') });
  await expect(reportHandoffIssue('rider', 'order', 'customer_unreachable', issue.id)).rejects.toThrow('response lost');
  const request = rpc.mock.calls[1][1];
  expect(request.p_request_id).toMatch(/^[a-f0-9-]{36}$/i);
  rpc.mockResolvedValueOnce({ data: { ...issue, id: 'second' } });
  await reportHandoffIssue('rider', 'order', 'customer_unreachable', issue.id);
  expect(rpc.mock.calls[2]).toEqual(['report_order_handoff_issue', request]);
});
