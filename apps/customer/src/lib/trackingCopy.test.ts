import { expect, it } from 'vitest';
import { trackingCopy } from './trackingCopy';
import { liveDelivery } from './liveDelivery';

const t = (key: string, vars?: Record<string, string | number>) => key + (vars?.rider ?? '');

it('uses store language only for grocery orders and passes through shared messages and variables', () => {
  const grocery = trackingCopy(t, 'grocery');
  for (const key of ['order.statusAccepted', 'order.statusPreparing', 'inbox.kitchenReply',
    'chat.restaurant', 'review.food', 'orderHelp.food_quality', 'push.primerOrderTitle']) {
    expect(grocery(key)).toBe('grocery.' + key);
    expect(trackingCopy(t, 'food')(key)).toBe(key);
    expect(trackingCopy(t)(key)).toBe(key);
  }
  expect(grocery('order.statusOnTheWay', { rider: 'Sam' })).toBe('order.statusOnTheWaySam');
});

it('keeps the lock screen aligned with each order’s packing or preparation stage', () => {
  const order = { status: 'preparing' as const, etaAt: 1000 };
  expect(liveDelivery({ ...order, verticalId: 'grocery' }, 'en', t, 2000)?.props.stage).toBe('grocery.status.preparing');
  expect(liveDelivery({ ...order, verticalId: 'food' }, 'en', t, 2000)?.props.stage).toBe('status.preparing');
});
