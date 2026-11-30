import { expect, it } from 'vitest';
import { reconcileKitchenQueue } from './kitchenQueue';
import { normalizeRestaurantOrder } from './orders';

const base = normalizeRestaurantOrder({ id: 'one', restaurant_id: 'kitchen', status: 'accepted',
  payment_method: 'cash_on_delivery', payment_status: 'pending', placed_at: '2026-05-01T08:00:00Z' });

it('replays newer scoped updates over an older active-queue read', () => {
  const prepared = { ...base, status: 'preparing' as const };
  const result = reconcileKitchenQueue([base], [base], ['kitchen'], new Map(), [prepared]);
  expect(result).toEqual([prepared]);
});

it('keeps an uncertain terminal action visible until its own confirmed read arrives', () => {
  const pending = new Map([[base.id, 'unconfirmed']]);
  expect(reconcileKitchenQueue([], [base], ['kitchen'], pending, [])).toEqual([base]);
  expect(reconcileKitchenQueue([], [base], ['another-kitchen'], pending, [])).toEqual([]);
  expect(reconcileKitchenQueue([], [base], ['kitchen'], pending, [{ ...base, status: 'rejected' }])).toEqual([]);
  expect(reconcileKitchenQueue([], [base], ['kitchen'], new Map(), [])).toEqual([]);
});
