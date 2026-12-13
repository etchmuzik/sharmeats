import type { Address, Order } from '../data/types';
import type { HandoffContact } from '../data/handoffContact';
import type { ItemRecovery } from '../data/orderItemRecovery';

export interface OrderReply {
  kind: 'kitchen' | 'driver';
  /** A handoff may remain answerable after escalation, with no new deadline. */
  deadline: number | null;
}

export interface OrderUpdate {
  order: Order;
  reply: OrderReply | null;
  unavailable?: boolean;
}

type Snapshot = Pick<Order, 'id' | 'itemRecoveryId' | 'status'>;

/** A push is only history. Ask the live order whether there is still a decision.
 * This is a read-only shortcut. The receipt revalidates before any response. */
export async function readOrderReply(
  order: Snapshot,
  kitchen: (id: string) => Promise<Pick<ItemRecovery, 'order_id' | 'id' | 'status' | 'expires_at'> | null>,
  handoff: (id: string) => Promise<HandoffContact | null>,
  now = Date.now,
): Promise<OrderReply | null> {
  if (order.itemRecoveryId && (order.status === 'accepted' || order.status === 'preparing')) {
    const request = await kitchen(order.id);
    if (request?.order_id !== order.id || request.id !== order.itemRecoveryId || request.status !== 'pending') return null;
    const deadline = Date.parse(request.expires_at);
    return deadline > now() ? { kind: 'kitchen', deadline } : null;
  }
  if (order.status !== 'out_for_delivery') return null;
  const contact = await handoff(order.id);
  if (!contact || contact.order_id !== order.id || contact.kind !== 'customer_unreachable' ||
    contact.response || !contact.actions.length ||
    (contact.status !== 'awaiting_response' && contact.status !== 'escalated')) return null;
  const deadline = Date.parse(contact.deadline_at);
  return { kind: 'driver', deadline: contact.status === 'awaiting_response' && deadline > now() ? deadline : null };
}

/** Preserve newest-first order among ordinary updates. Earlier reply deadlines
 * come first. Never keep showing an expired kitchen decision. */
export function prioritizeUpdates(updates: OrderUpdate[], now: number): OrderUpdate[] {
  return updates.map(entry => {
    const reply = entry.reply;
    if (!reply || reply.deadline === null || reply.deadline > now) return entry;
    return { ...entry, reply: reply.kind === 'kitchen' ? null : { ...reply, deadline: null } };
  }).sort((a, b) => {
    if (!a.reply || !b.reply) return Number(!!b.reply) - Number(!!a.reply);
    return (a.reply.deadline ?? 0) - (b.reply.deadline ?? 0);
  });
}

/** Only show the customer's saved selection in-app. Never guess a meeting
 * point from free text or include room numbers or access instructions. */
export function meetingPointKey(address?: Pick<Address, 'kind' | 'handoff'>) {
  if (address?.kind !== 'hotel') return null;
  switch (address.handoff) {
    case 'lobby': return 'address.lobby';
    case 'reception': return 'address.reception';
    case 'poolside': return 'address.poolside';
    default: return null;
  }
}
