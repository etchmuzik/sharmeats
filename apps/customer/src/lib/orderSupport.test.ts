/// <reference types="node" />
import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import ar from '../i18n/locales/ar.json';
import en from '../i18n/locales/en.json';
import { interpolateTranslation } from '../i18n/interpolation';
import { isOrderSupportReason, orderSupportReasons, submitOrderReport, type OrderReport, type ReportReceipt } from './orderSupport';
import { supportRepoSupabase } from '../data/supabase/support';

const { persisted, rpc, single } = vi.hoisted(() => ({
  persisted: new Map<string, string>(), rpc: vi.fn(), single: vi.fn(),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => persisted.get(key) ?? null,
  setItem: async (key: string, value: string) => { persisted.set(key, value); },
  removeItem: async (key: string) => { persisted.delete(key); },
} }));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' }, randomUUID: () => randomUUID(),
  digestStringAsync: async (algo: string, input: string) => createHash(algo).update(input).digest('hex'),
}));
vi.mock('../data/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));

const report: OrderReport = { orderId: 'order-a', reason: 'food_safety', body: 'Please check the seal' };
const receipt: ReportReceipt = { caseId: 'case-a', message: {
  id: 'msg-a', orderId: 'me', senderId: 'me', senderRole: 'customer', body: '#QA\nPlease check the seal', createdAt: 0, readAt: null,
} };

beforeEach(() => { persisted.clear(); vi.clearAllMocks(); rpc.mockReturnValue({ single }); });

it('retains only opaque identifiers after a lost acknowledgement, then reuses the same request', async () => {
  const post = vi.fn().mockRejectedValueOnce(new Error('Lost response')).mockResolvedValue(receipt);
  await expect(submitOrderReport('me', report, post)).rejects.toThrow('Lost response');
  expect([...persisted.keys()]).toEqual([expect.stringMatching(/^support-report:[a-f0-9]{64}$/)]);
  expect([...persisted.values()]).toEqual([post.mock.calls[0][1]]);
  await expect(submitOrderReport('me', report, post)).resolves.toEqual(receipt);
  expect(post.mock.calls[1][1]).toBe(post.mock.calls[0][1]);
  expect(persisted.size).toBe(0);
});

it('shares an in-flight submission, and gives a different account, order, case or detail a separate key', async () => {
  const post = vi.fn().mockRejectedValue(new Error('offline'));
  const submissions = [
    submitOrderReport('a', report, post), submitOrderReport('a', report, post),
    submitOrderReport('b', report, post), submitOrderReport('a', { ...report, orderId: 'b' }, post),
    submitOrderReport('a', { ...report, caseId: 'case-a' }, post), submitOrderReport('a', { ...report, body: 'Different issue' }, post),
  ];
  await Promise.allSettled(submissions);
  expect(post).toHaveBeenCalledTimes(5);
  expect(new Set(post.mock.calls.map(([, key]) => key)).size).toBe(5);
  await expect(submitOrderReport(null, report, post)).rejects.toThrow('AUTH_REQUIRED');
});

it('maps a single confirmed server receipt and rejects a missing case id', async () => {
  single.mockResolvedValueOnce({ data: { id: 'msg-a', user_id: 'me', case_id: 'case-a', author_id: 'me', from_support: false,
    body: receipt.message.body, created_at: new Date(0).toISOString(), read_at: null }, error: null });
  await expect(supportRepoSupabase.postOrderReport(report, 'key')).resolves.toEqual(receipt);
  expect(rpc).toHaveBeenCalledWith('post_order_support_report', {
    p_order_id: 'order-a', p_reason_code: 'food_safety', p_message: report.body, p_request_id: 'key', p_case_id: null,
  });
  single.mockResolvedValueOnce({ data: { id: 'msg-a', case_id: null }, error: null });
  await expect(supportRepoSupabase.postOrderReport(report, 'key')).rejects.toThrow('MISSING_RECEIPT');
});

it('labels every order reason in Arabic and English and keeps each order code legible', () => {
  for (const reason of orderSupportReasons) {
    const key = ('orderHelp.' + reason) as keyof typeof en;
    expect(en[key]).toBeTruthy();
    expect(ar[key]).toMatch(/[\u0600-\u06ff]/);
    expect(isOrderSupportReason(reason)).toBe(true);
  }
  expect(isOrderSupportReason('account')).toBe(false);
  expect(interpolateTranslation(en['orderHelp.title'], 'en', { code: 'AX23' })).toContain('AX23');
  expect(interpolateTranslation(ar['orderHelp.title'], 'ar', { code: 'AX23' })).toContain('AX23');
});

it('loads and acknowledges only the selected conversation and its visible messages', async () => {
  const range = vi.fn().mockResolvedValue({ data: [], error: null });
  const order = vi.fn().mockReturnThis();
  rpc.mockReturnValueOnce({ order, range });
  await expect(supportRepoSupabase.list('me', 'case-a', 100)).resolves.toEqual([]);
  expect(rpc).toHaveBeenCalledWith('my_support_conversation', { p_case_id: 'case-a' });
  expect(range).toHaveBeenCalledWith(100, 199);
  rpc.mockResolvedValueOnce({ data: null, error: null });
  await supportRepoSupabase.markRead('case-a', ['visible']);
  expect(rpc).toHaveBeenCalledWith('mark_my_support_messages_read', { p_case_id: 'case-a', p_message_ids: ['visible'] });
  await supportRepoSupabase.markRead(null, []);
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('retains older case history alongside its order code and unread count', async () => {
  rpc.mockResolvedValueOnce({ data: [{ id: 'case1', order_id: 'order1', order_code: 'AB', status: 'resolved',
    reason_code: 'account', unread: 2, last_message_at: '2026-01-01T12:00:00Z' }], error: null });
  const [entry] = await supportRepoSupabase.cases('me', { orderId: 'order1' });
  expect(rpc).toHaveBeenCalledWith('my_order_support_cases', { p_case_id: null, p_order_id: 'order1', p_offset: 0 });
  expect(entry).toMatchObject({ id: 'case1', orderCode: 'AB', reason: null, unread: 2, status: 'resolved' });
});
