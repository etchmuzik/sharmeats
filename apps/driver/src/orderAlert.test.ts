import { expect, it } from 'vitest';
import { driverAlertDestination } from './orderAlert';

it('routes accepted pickup updates to the job and new or cancelled assignments to the work queue', () => {
  const orderId = 'e2e10000-0000-4000-8000-000000000002';
  for (const event of ['driver_handoff_update', 'driver_pickup_update', 'order_ready_pickup']) {
    expect(driverAlertDestination({ event, orderId, route: '/signin' })).toBe(`/job/${orderId}`);
    expect(driverAlertDestination({ event, orderId: '../somewhere' })).toBeNull();
  }
  expect(driverAlertDestination({ event: 'order_cancelled_driver', orderId })).toBe('/home');
  expect(driverAlertDestination({ event: 'new_offer', orderId })).toBe('/home');
  for (const event of ['courier_offer', 'courier_cancelled_driver']) {
    expect(driverAlertDestination({ event, route: '/courier/' + orderId })).toBe('/home');
  }
  expect(driverAlertDestination({ event: 'merchant_ticket_update', orderId })).toBeNull();
});

it('opens the driver account screen associated with its notification', () => {
  expect(driverAlertDestination({ event: 'tier_promoted', route: '/tier' })).toBe('/tier');
  expect(driverAlertDestination({ event: 'tier_promoted', route: '/rewards' })).toBeNull();
  expect(driverAlertDestination({ event: 'settlement_paid', route: '/history' })).toBe('/history');
  expect(driverAlertDestination({ event: 'kyc_rejected', route: '/signin' })).toBe('/kyc');
});


it('opens the conversation for the referenced job when a new order message arrives', () => {
  const orderId = 'e2e10000-0000-4000-8000-000000000002';
  expect(driverAlertDestination({ event: 'new_message', orderId, route: '/home' })).toBe(`/job/${orderId}/chat`);
  expect(driverAlertDestination({ event: 'new_message', orderId: undefined })).toBeNull();
});

it('does not open the offer queue or job screen for a notification test', () => {
  expect(driverAlertDestination({ event: 'notification_test', orderId: 'e2e10000-0000-4000-8000-000000000002', route: '/home' })).toBeNull();
});
