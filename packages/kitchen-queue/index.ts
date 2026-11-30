export interface KitchenTicket {
  status: string;
  placed_at?: string | null;
  scheduled_for?: string | null;
  sla_minutes?: number | null;
  kitchen_start_at?: string | null;
  kitchen_ready_by?: string | null;
  item_recovery_id?: string | null;
  handoff_issue_id?: string | null;
}

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function kitchenStartAt(order: KitchenTicket): number | null {
  const saved = timestamp(order.kitchen_start_at);
  if (saved !== null) return saved;
  const scheduled = timestamp(order.scheduled_for);
  const placed = timestamp(order.placed_at);
  const sla = order.sla_minutes;
  if (scheduled === null || placed === null || typeof sla !== 'number' || !Number.isFinite(sla) || sla < 0) return null;
  return Math.max(placed, scheduled - sla * 60_000);
}

export function kitchenReadyBy(order: KitchenTicket): number | null {
  return timestamp(order.kitchen_ready_by);
}

export function isKitchenHeld(order: KitchenTicket): boolean {
  return Boolean(order.item_recovery_id || order.handoff_issue_id);
}

export function kitchenWorklist<T extends KitchenTicket>(orders: readonly T[], nowMs: number) {
  const active: T[] = [];
  const upcoming: T[] = [];
  const held: T[] = [];
  for (const order of orders) {
    if (order.status !== 'accepted' && order.status !== 'preparing') continue;
    if (isKitchenHeld(order)) held.push(order);
    else if (order.status === 'accepted' && (kitchenStartAt(order) ?? -Infinity) > nowMs) upcoming.push(order);
    else active.push(order);
  }
  const placed = (order: T) => timestamp(order.placed_at) ?? Infinity;
  const priority = (order: T) => kitchenReadyBy(order) ?? placed(order);
  active.sort((a, b) => priority(a) - priority(b) || placed(a) - placed(b));
  upcoming.sort((a, b) => (kitchenStartAt(a) ?? Infinity) - (kitchenStartAt(b) ?? Infinity) || placed(a) - placed(b));
  held.sort((a, b) => placed(a) - placed(b));
  return { active, upcoming, held };
}
