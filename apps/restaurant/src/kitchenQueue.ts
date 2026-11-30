import { isActive, isVisible, needsCashConfirmation, type RestaurantOrder } from './orders';

export function mergeOrder(current: RestaurantOrder[], row: RestaurantOrder): RestaurantOrder[] {
  if (!(isVisible(row) && isActive(row.status)) && !needsCashConfirmation(row)) {
    return current.filter(ticket => ticket.id !== row.id);
  }
  return current.some(ticket => ticket.id === row.id)
    ? current.map(ticket => ticket.id === row.id ? { ...ticket, ...row } : ticket)
    : [...current, row].sort((a, b) => a.placed_at.localeCompare(b.placed_at));
}

export function reconcileKitchenQueue(
  fetched: RestaurantOrder[], previous: RestaurantOrder[], venueIds: readonly string[],
  pending: ReadonlyMap<string, unknown>, changes: Iterable<RestaurantOrder>,
): RestaurantOrder[] {
  const incoming = new Set(fetched.map(row => row.id));
  // A terminal mutation may disappear from the active list before the
  // exact-ticket read arrives. Retain its read-only recovery control.
  let rows = [...fetched, ...previous.filter(row => venueIds.includes(row.restaurant_id) && !incoming.has(row.id) && pending.has(row.id))];
  for (const row of changes) rows = mergeOrder(rows, row);
  return rows;
}
