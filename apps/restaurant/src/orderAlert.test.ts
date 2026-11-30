import { expect, it } from 'vitest';
import { merchantAlertOrderId } from './orderAlert';

it('opens the ticket referenced by a kitchen notification only', () => {
  const orderId = 'f55215ec-456e-4ed4-851d-91044885f854';
  expect(merchantAlertOrderId({ event: 'order_placed_merchant', orderId })).toBe(orderId);
  expect(merchantAlertOrderId({ event: 'order_placed_merchant', orderId: '/signin' })).toBeNull();
  expect(merchantAlertOrderId({ event: 'order_placed_merchant' })).toBeNull();
  expect(merchantAlertOrderId({ event: 'order_delivered', orderId })).toBeNull();
});
