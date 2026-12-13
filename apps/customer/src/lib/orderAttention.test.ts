import { describe, expect, it, vi } from 'vitest';
import type { HandoffContact } from '../data/handoffContact';
import type { Order } from '../data/types';
import { meetingPointKey, prioritizeUpdates, readOrderReply, type OrderUpdate } from './orderAttention';

const now = Date.parse('2026-12-13T12:00:00Z');
const future = new Date(now + 60_000).toISOString();
const kitchen = { id: 'a', status: 'preparing', itemRecoveryId: 'p' } as const;
const proposal = { id: 'p', order_id: 'a', status: 'pending' as const, expires_at: future };
const delivery = { id: 'b', status: 'out_for_delivery' } as const;
const contact: HandoffContact = {
  id: 'request', order_id: 'b', kind: 'customer_unreachable', status: 'awaiting_response',
  actions: ['available', 'need_help'], deadline_at: future, response: null,
};
const skip = async () => null;

describe('active order replies independent of notification history', () => {
  it('uses the exact current proposal and deadline and never approves by tapping', async () => {
    const read = vi.fn(async () => proposal);
    expect(await readOrderReply(kitchen, read, skip, () => now)).toEqual({ kind: 'kitchen', deadline: now + 60_000 });
    expect(read).toHaveBeenCalledWith(kitchen.id);
    expect(await readOrderReply(kitchen, read, skip, () => now + 60_000)).toBeNull();
    for (const patch of [{ id: 'other' }, { order_id: 'other' }, { status: 'approved' as const },
      { status: 'cancelled' as const }, { status: 'expired' as const }, { expires_at: '' }]) {
      expect(await readOrderReply(kitchen, async () => ({ ...proposal, ...patch }), skip, () => now)).toBeNull();
    }
  });

  it('shows only unanswered customer handoffs with an action permitted by the server', async () => {
    expect(await readOrderReply(delivery, skip, async () => contact, () => now))
      .toEqual({ kind: 'driver', deadline: now + 60_000 });
    const invalid: Partial<HandoffContact>[] = [
      { order_id: 'other' }, { response: 'available' }, { response: 'need_help' }, { actions: [] },
      { kind: 'restaurant_closed' }, { status: 'resolved' }, { status: 'contact_available' },
    ];
    for (const patch of invalid) {
      expect(await readOrderReply(delivery, skip, async () => ({ ...contact, ...patch }), () => now)).toBeNull();
    }
    expect(await readOrderReply(delivery, skip, async () => ({ ...contact, status: 'escalated' }), () => now))
      .toEqual({ kind: 'driver', deadline: null });
  });

  it('skips network reads for normal and terminal stages', async () => {
    const check = vi.fn(skip);
    for (const status of ['placed', 'accepted', 'preparing', 'picked_up', 'ready', 'delivered', 'cancelled', 'rejected'] as const) {
      expect(await readOrderReply({ id: 'a', status }, check, check)).toBeNull();
    }
    expect(check).not.toHaveBeenCalled();
  });

  it('surfaces a failed check instead of treating it as a resolved request', async () => {
    await expect(readOrderReply(delivery, skip, async () => { throw Error('offline'); })).rejects.toThrow('offline');
  });

  it('prioritizes earlier deadlines across concurrent orders and retires expired decisions', () => {
    const updates: OrderUpdate[] = [
      { order: { id: 'newest' } as Order, reply: null },
      { order: delivery as Order, reply: { kind: 'driver', deadline: now + 120_000 } },
      { order: kitchen as Order, reply: { kind: 'kitchen', deadline: now + 60_000 } },
    ];
    expect(prioritizeUpdates(updates, now).map(row => row.order.id)).toEqual(['a', 'b', 'newest']);
    const later = prioritizeUpdates(updates, now + 120_000);
    expect(later.map(row => row.order.id)).toEqual(['b', 'newest', 'a']);
    expect(later[0].reply).toEqual({ kind: 'driver', deadline: null });
    expect(later[2].reply).toBeNull();
  });

  it('only shows a saved hotel meeting point, never a default or free text', () => {
    for (const handoff of ['lobby', 'reception', 'poolside'] as const) {
      expect(meetingPointKey({ kind: 'hotel', handoff })).toBe('address.' + handoff);
    }
    expect(meetingPointKey({ kind: 'hotel' })).toBeNull();
    expect(meetingPointKey({ kind: 'street', handoff: 'reception' })).toBeNull();
    expect(meetingPointKey(undefined)).toBeNull();
  });
});
