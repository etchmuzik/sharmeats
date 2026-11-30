import { afterEach, expect, it, vi } from 'vitest';
import { getActiveOrders, getOrder } from './orders';
import { getSupabase } from './supabase';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
afterEach(() => vi.resetAllMocks());

function scopedReads() {
  const result = vi.fn();
  const eq = vi.fn(() => ({ maybeSingle: result }));
  const filter = vi.fn(() => ({ or: () => ({ order: result }) }));
  const select = vi.fn(() => ({ eq, in: filter }));
  vi.mocked(getSupabase).mockReturnValue({ from: () => ({ select }) } as unknown as ReturnType<typeof getSupabase>);
  return { result, select, eq, filter };
}

it.each(['list', 'detail'])('preserves %s ticket scope and saved SLA when the targets are absent', async kind => {
  const { result, select, eq, filter } = scopedReads();
  const ticket = { id: 'ticket', restaurant_id: 'kitchen', scheduled_for: '2026-12-02T05:00:00Z', sla_minutes: 30 };
  result.mockResolvedValueOnce({ data: null, error: { code: '42703', message: 'column orders.kitchen_start_at does not exist' } })
    .mockResolvedValueOnce({ data: kind === 'list' ? [ticket] : ticket, error: null });
  const read = kind === 'list' ? (await getActiveOrders(['kitchen']))[0] : await getOrder('ticket');
  expect(read).toMatchObject(ticket);
  expect(select).toHaveBeenNthCalledWith(1, expect.stringContaining('kitchen_start_at'));
  expect(select).toHaveBeenNthCalledWith(2, expect.stringContaining('sla_minutes'));
  expect(select).toHaveBeenNthCalledWith(2, expect.not.stringContaining('kitchen_start_at'));
  if (kind === 'list') {
    expect(filter.mock.calls).toEqual([['restaurant_id', ['kitchen']], ['restaurant_id', ['kitchen']]]);
  } else {
    expect(eq.mock.calls).toEqual([['id', 'ticket'], ['id', 'ticket']]);
  }
});

it('surfaces permission errors directly on the target-aware ticket read', async () => {
  const { result, select } = scopedReads();
  const error = { code: '42501', message: 'permission denied' };
  result.mockResolvedValue({ data: null, error });
  await expect(getOrder('ticket')).rejects.toEqual(error);
  expect(select).toHaveBeenCalledTimes(1);
});
