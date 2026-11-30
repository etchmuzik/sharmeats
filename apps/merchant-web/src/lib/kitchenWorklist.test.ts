import { kitchenReadyBy, kitchenStartAt, kitchenWorklist } from '@sharmeats/kitchen-queue';
import { expect, it } from 'vitest';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 29, 16, minute)).toISOString();
const placed = { status: 'accepted', placed_at: at(0) };

it('ranks recorded ready times, retains FIFO for unpriced historical targets and separates holds and future bookings', () => {
  const late = { ...placed, kitchen_ready_by: at(25) };
  const urgent = { ...placed, kitchen_ready_by: at(5) };
  const booking = { ...placed, scheduled_for: at(60), sla_minutes: 15 };
  const cooking = { ...booking, status: 'preparing', kitchen_start_at: at(30), kitchen_ready_by: at(50) };
  const hold = { ...booking, item_recovery_id: 'decision' };
  const handoff = { ...placed, handoff_issue_id: 'problem' };
  const rows = [late, cooking, hold, urgent, booking, placed, handoff, { ...placed, status: 'delivered' }];
  expect(kitchenWorklist(rows, Date.parse(at(10)))).toEqual({
    active: [placed, urgent, late, cooking], upcoming: [booking], held: [hold, handoff],
  });
  expect(kitchenWorklist(rows, Date.parse(at(45))).upcoming).toEqual([]);
});

it('uses a recorded start first and never fabricates a historical ready time', () => {
  expect(kitchenStartAt({ ...placed, scheduled_for: at(10), sla_minutes: 25 })).toEqual(Date.parse(at(0)));
  expect(kitchenStartAt({ ...placed, scheduled_for: at(40) })).toBeNull();
  expect(kitchenStartAt({ ...placed, scheduled_for: at(40), sla_minutes: -5 })).toBeNull();
  expect(kitchenStartAt({ ...placed, scheduled_for: at(40), sla_minutes: 25, kitchen_start_at: at(7) })).toBe(Date.parse(at(7)));
  expect(kitchenReadyBy({ ...placed, kitchen_ready_by: 'invalid' })).toBeNull();
});
