import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  session: vi.fn(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  in: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), order: vi.fn(),
}));
vi.mock('./client', () => ({
  getSupabase: () => ({ auth: { getSession: db.session }, from: () => db }),
}));
vi.mock('./mappers', async load => ({ ...await load<typeof import('./mappers')>(), rowToOrder: (row: unknown) => row }));
import { ordersRepoSupabase as orders } from './orders';

beforeEach(() => {
  vi.clearAllMocks();
  db.session.mockResolvedValue({ data: { session: { user: { id: 'buyer' } } } });
  db.order.mockResolvedValue({ data: [] });
});

it('limits every history read to the purchaser even when the session can also see merchant orders', async () => {
  await orders.list();
  await orders.listActive();
  await orders.listPast();
  expect(db.eq.mock.calls).toEqual(Array(3).fill(['user_id', 'buyer']));
  expect(db.not).toHaveBeenCalledWith('status', 'in', '(delivered,cancelled,rejected)');
  expect(db.in).toHaveBeenCalledWith('status', ['delivered', 'cancelled', 'rejected']);
  expect(db.order).toHaveBeenCalledWith('placed_at', { ascending: false });
});

it('does not read orders without a session and distinguishes auth failures from empty history', async () => {
  db.session.mockResolvedValueOnce({ data: { session: null } }).mockResolvedValueOnce({ error: new Error('offline') });
  await expect(orders.listActive()).resolves.toEqual([]);
  await expect(orders.listPast()).rejects.toThrow('offline');
  expect(db.select).not.toHaveBeenCalled();
});

it('surfaces query failures instead of claiming no orders exist', async () => {
  db.order.mockResolvedValueOnce({ error: new Error('unavailable') });
  await expect(orders.list()).rejects.toThrow('unavailable');
});
