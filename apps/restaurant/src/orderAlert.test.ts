import { expect, it } from 'vitest';
import { merchantAlertOrderId, merchantAlertDestination } from './orderAlert';

it('opens the ticket referenced by a kitchen notification only', () => {
  const orderId = 'f55215ec-456e-4ed4-851d-91044885f854';
  for (const event of ['order_placed_merchant', 'order_cancelled_merchant', 'merchant_ticket_update', 'merchant_handoff_request', 'new_message', 'low_rating']) {
    expect(merchantAlertOrderId({ event, orderId })).toBe(orderId);
  }
  expect(merchantAlertOrderId({ event: 'order_placed_merchant', orderId: '/signin' })).toBeNull();
  expect(merchantAlertOrderId({ event: 'order_placed_merchant' })).toBeNull();
  for (const event of ['order_delivered', 'customer_handoff_request', 'driver_handoff_update']) {
    expect(merchantAlertOrderId({ event, orderId })).toBeNull();
  }
});

it('opens the verification screen from a scoped document review', () => {
  expect(merchantAlertDestination({ event: 'kyc_approved', route: '/signin' })).toBe('/kyc');
  expect(merchantAlertDestination({ event: 'driver_handoff_update' })).toBeNull();
});


it('opens the conversation for a new message and the ticket for a kitchen task', () => {
  const orderId = 'f55215ec-456e-4ed4-851d-91044885f854';
  expect(merchantAlertDestination({ event: 'new_message', orderId, route: '/home' })).toBe(`/order/${orderId}/chat`);
  expect(merchantAlertDestination({ event: 'merchant_ticket_update', orderId })).toBe(`/order/${orderId}`);
  expect(merchantAlertDestination({ event: 'new_message', orderId: null })).toBeNull();
});

it('does not refresh the queue or open a ticket for a notification test', () => {
  const data = { event: 'notification_test', orderId: 'f55215ec-456e-4ed4-851d-91044885f854', route: '/home' };
  expect(merchantAlertOrderId(data)).toBeNull();
  expect(merchantAlertDestination(data)).toBeNull();
});
