import { captureError } from './lib/crash';
import { advanceStatus, canRejectKitchenOrder, getOrder, isVisible, nextKitchenStep, type OrderStatus, type RestaurantOrder } from './orders';

type Phase = 'saving' | 'checking' | 'unconfirmed';
type Outcome = 'confirmed' | 'changed' | 'unchanged' | 'unconfirmed' | 'busy';
type Reader = (id: string) => Promise<RestaurantOrder | null>;
type Writer = (id: string, target: OrderStatus, note?: string) => Promise<void>;

export function availableTicketAction(order: RestaurantOrder, target: OrderStatus): boolean {
  if (!isVisible(order)) return false;
  if (target === 'rejected') return canRejectKitchenOrder(order.status);
  if (order.status === 'placed') return target === 'accepted';
  return nextKitchenStep(order)?.next === target;
}

/** One in-flight physical action per ticket across the queue and the open detail.
 * After a lost response every automatic retry is a read of that same ticket. */
export function createTicketActions(read: Reader, write: Writer, report?: (error: unknown, ticketId: string) => void) {
  let snapshot = new Map<string, Phase>();
  const observers = new Set<() => void>();
  const receipts = new Set<(row: RestaurantOrder) => void>();
  function phase(id: string, next?: Phase) {
    snapshot = new Map(snapshot);
    if (next) snapshot.set(id, next);
    else snapshot.delete(id);
    observers.forEach(listener => listener());
  }
  async function readTicket(id: string) {
    const row = await read(id);
    if (!row || row.id !== id) throw new Error('Ticket unavailable');
    receipts.forEach(listener => listener(row));
    return row;
  }
  async function reconcile(id: string, target?: OrderStatus, from?: OrderStatus, checking = true): Promise<Outcome> {
    if (checking) phase(id, 'checking');
    try {
      const row = await readTicket(id);
      phase(id);
      if (row.status === target) return 'confirmed';
      return row.status === from ? 'unchanged' : 'changed';
    } catch {
      phase(id, 'unconfirmed');
      return 'unconfirmed';
    }
  }
  return {
    snapshot: () => snapshot as ReadonlyMap<string, Phase>,
    subscribe(listener: () => void) { observers.add(listener); return () => { observers.delete(listener); }; },
    onReceipt(listener: (order: RestaurantOrder) => void) { receipts.add(listener); return () => { receipts.delete(listener); }; },
    async advance(order: RestaurantOrder, target: OrderStatus, note?: string): Promise<Outcome> {
      if (snapshot.has(order.id)) return 'busy';
      phase(order.id, 'saving');
      let before;
      try {
        before = await readTicket(order.id);
      } catch (error) {
        report?.(error, order.id);
        phase(order.id, 'unconfirmed');
        return 'unconfirmed';
      }
      if (before.status !== order.status || !availableTicketAction(before, target)) {
        phase(order.id);
        return 'changed';
      }
      try { await write(order.id, target, note); }
      catch (error) {
        report?.(error, order.id);
        return reconcile(order.id, target, before.status);
      }
      return reconcile(order.id, target, before.status, false);
    },
    async check(id: string): Promise<Outcome> {
      return snapshot.get(id) === 'unconfirmed' ? reconcile(id) : 'busy';
    },
  };
}

export const ticketActions = createTicketActions(getOrder, advanceStatus,
  (error, orderId) => captureError(error, { where: 'restaurant.ticket.advance', orderId }));
