import { expect, it, vi } from 'vitest';
import { confirmHandoffResponse, readHandoffContact } from './handoffContact';
vi.mock('./supabase/client', () => ({ getSupabase: vi.fn() }));

const raw = {
  id: 'issue',
  order_id: 'order',
  kind: 'customer_unreachable',
  status: 'awaiting_response',
  response: null,
  deadline_at: '2026-11-30T12:00:00Z',
  actions: ['available', 'need_help', 'mark_delivered'],
};
const request = readHandoffContact(raw, 'order')!;

it('uses only recognized customer actions explicitly offered for this order', () => {
  expect(request.actions).toEqual(['available', 'need_help']);
  expect(readHandoffContact({ ...raw, kind: 'restaurant_closed', response: 'need_help' }, 'order'))
    .toMatchObject({
      kind: 'restaurant_closed',
      actions: [],
      response: null,
    });
  expect(readHandoffContact({ ...raw, kind: 'restaurant_closed', status: 'resolved' }, 'order')).toBeNull();
  expect(() => readHandoffContact(raw, 'different')).toThrow('INVALID_HANDOFF_ORDER');
  expect(readHandoffContact({ ...raw, status: 'resolved' }, 'order')?.actions).toEqual([]);
  expect(readHandoffContact({ ...raw, status: 'escalated', actions: ['available'] }, 'order')?.actions)
    .toEqual(['available']);
});

it('confirms a written response after network loss by reading the same escalation again', async () => {
  const confirmed = readHandoffContact(
    { ...raw, status: 'escalated', response: 'available', actions: [] },
    'order',
  );
  const send = vi.fn().mockRejectedValue(new Error('Lost response'));
  const read = vi.fn().mockResolvedValue(confirmed);
  await expect(confirmHandoffResponse(request, 'available', send, read)).resolves.toEqual({
    current: confirmed,
    confirmed: true,
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith('order');
});

it('leaves a replaced issue, failed read or unchanged response unconfirmed', async () => {
  const send = vi.fn().mockResolvedValue(undefined);
  for (const current of [null, request, { ...request, id: 'later', response: 'available' }]) {
    const result = await confirmHandoffResponse(
      request,
      'available',
      send,
      async () => current as typeof request | null,
    );
    expect(result.confirmed).toBe(false);
  }
  await expect(confirmHandoffResponse(request, 'available', send, async () => {
    throw new Error('Offline');
  })).rejects.toThrow('Offline');
  const denied = vi.fn();
  await expect(confirmHandoffResponse({ ...request, actions: [] }, 'need_help', denied)).rejects.toThrow(
    'HANDOFF_ACTION_UNAVAILABLE',
  );
  expect(denied).not.toHaveBeenCalled();
});
