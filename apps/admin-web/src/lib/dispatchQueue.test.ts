import { expect, it } from 'vitest';
import { dispatchLane } from './dispatchQueue';
import type { OpsOrder } from './types';

const now = Date.parse('2026-12-12T12:00:00Z');
const order = { fulfillment_type: 'platform', status: 'ready', payment_method: 'cash_on_delivery',
  payment_status: 'pending', assigned_driver_id: null } as OpsOrder;

it('counts only actionable offers and keeps every other active ticket in a visible lane', () => {
  const classify = (values: Partial<OpsOrder>) => dispatchLane({ ...order, ...values }, now, false);
  expect(classify({})).toBe('needs');
  expect(classify({ payment_method:'card', payment_status:'paid' })).toBe('needs');
  for (const payment_status of ['pending', 'failed', 'refunded'] as const) {
    expect(classify({ payment_method:'card', payment_status })).toBe('payment');
  }
  expect(classify({ fulfillment_type:'self_delivery' })).toBe('self');
  expect(classify({ assigned_driver_id:'one' })).toBe('waiting');
  expect(classify({ assigned_driver_id:'one', rider:{ name:'Courier' } })).toBe('accepted');
  expect(classify({ status:'picked_up' })).toBe('review');
  expect(dispatchLane(order, now, true)).toBe('review');
});

it('keeps future and malformed schedules out of dispatch and checks payment as the window opens', () => {
  const scheduled = { ...order, scheduled_for: new Date(now + 1800000).toISOString(), sla_minutes:30 };
  expect(dispatchLane(scheduled, now - 1, false)).toBe('scheduled');
  expect(dispatchLane(scheduled, now, false)).toBe('needs');
  expect(dispatchLane({ ...scheduled, payment_method:'card' }, now, false)).toBe('payment');
  expect(dispatchLane({ ...scheduled, scheduled_for:'invalid' }, now, false)).toBe('scheduled');
});

it('checks purchase identity independently of payment and requires both the receipt and eligible stage', () => {
  for (const status of ['placed','accepted','preparing','ready'] as const) {
    expect(dispatchLane({ ...order, status }, now, false, 'purchase_pending')).toBe('purchase');
    expect(dispatchLane({ ...order, status }, now, false, 'unverified')).toBe('review');
    expect(dispatchLane({ ...order, status }, now, false, 'purchased')).toBe(
      status === 'ready' || status === 'preparing' ? 'needs' : 'purchase');
    expect(dispatchLane({ ...order, status }, now, false, 'standard')).toBe('needs');
  }
});
