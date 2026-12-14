/**
 * Driver jobs data layer. All status changes go through advance_order_status;
 * COD settlement through mark_cod_collected; offers via order_assignments.
 */
import { getSupabase } from './supabase';
import { watchDriverRows } from './watchDriverRows';

export type OrderStatus =
  | 'placed'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'picked_up'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'rejected';

export interface JobItem {
  name: string;
  quantity?: number;
  notes?: string | null;
  choices?: string[];
  /**
   * This line needs a valid prescription at handover.
   *
   * Snapshotted onto the order at placement (mig 160), so it reflects what was
   * true when the customer ordered — not what the catalog says today. The
   * driver is the last person between the pharmacy and the customer, so this
   * is the only place the requirement can still be acted on.
   *
   * Optional: orders placed before mig 160 have no such key, and must render
   * as "no special handling" rather than crash or falsely warn.
   */
  requiresPrescription?: boolean;
}

export interface Job {
  id: string;
  short_code: string;
  restaurant_name: string;
  status: OrderStatus;
  payment_method: 'card' | 'cash_on_delivery';
  payment_status: 'pending' | 'paid' | 'failed' | 'refunded';
  total_egp: number;
  subtotal_egp: number;
  delivery_fee_egp: number;
  tip_egp: number;
  /** The kitchen is waiting for a decision. No proposal contents are needed on the rider's device. */
  pickupOnHold?: boolean;
  handoffIssueId?: string | null;
  /** Line items in the bag — lets the driver verify pickup. */
  items: JobItem[];
  /** Drop-off point as PostGIS EWKB hex (decode with parseWkbPoint). */
  dropoff_geo: string | null;
  /** Pickup point (restaurant) EWKB hex, joined from restaurants.geo. */
  restaurant_geo: string | null;
  address_snapshot: {
    kind?: string;
    label?: string;
    hotelName?: string;
    roomNumber?: string;
    streetText?: string;
    building?: string;
    apartment?: string;
    landmark?: string;
    beachName?: string;
    handoff?: string;
  };
  /** Customer contact phone (mig 028) — the driver calls this to complete delivery. */
  customer_phone: string | null;
  /** Per-order delivery/prep note from the customer. */
  kitchen_notes: string | null;
  /** Driver-facing handoff instruction (mig 041) — e.g. 'no_bell', 'leave_at_door'. */
  dropoff_preference: string | null;
  /** Optional free-text elaboration on dropoff_preference. */
  dropoff_note: string | null;
  assigned_driver_id: string | null;
  /** Promised delivery time (ISO), set at place_order from honest ETA (mig 079). Drives the countdown. */
  eta_at: string | null;
}

/**
 * The order's address_snapshot is a verbatim copy of the snake_case `addresses`
 * row (place_order does to_jsonb), but the app reads camelCase. Without this the
 * driver's hotel name/room/street all render BLANK. Idempotent (reads camel first).
 */
export function normalizeAddressSnapshot(raw: unknown): Job['address_snapshot'] {
  if (!raw || typeof raw !== 'object') return {};
  const a = raw as Record<string, unknown>;
  const pick = (camel: string, snake: string) => (a[camel] ?? a[snake]) as string | undefined;
  return {
    kind: pick('kind', 'kind'),
    label: pick('label', 'label'),
    hotelName: pick('hotelName', 'hotel_name'),
    roomNumber: pick('roomNumber', 'room_number'),
    streetText: pick('streetText', 'street_text'),
    building: pick('building', 'building'),
    apartment: pick('apartment', 'apartment'),
    landmark: pick('landmark', 'landmark'),
    beachName: pick('beachName', 'beach_name'),
    handoff: pick('handoff', 'handoff'),
  };
}

// Columns selected for a job. restaurants(geo) is a foreign-table join — the
// driver has RLS read access to their assigned order's restaurant.
const JOB_SELECT =
  'id, short_code, restaurant_name, status, payment_method, payment_status, ' +
  'total_egp, subtotal_egp, delivery_fee_egp, tip_egp, items, dropoff_geo, ' +
  'address_snapshot, customer_phone, kitchen_notes, dropoff_preference, dropoff_note, ' +
  'assigned_driver_id, eta_at, item_recovery_id, handoff_issue_id, restaurants(geo)';

/** Normalize a raw order row (with nested restaurants) into a Job. */
export function normalizeJob(row: Record<string, unknown> | null): Job | null {
  if (!row) return null;
  const rest = row.restaurants as { geo?: string } | { geo?: string }[] | null;
  const restaurant_geo = Array.isArray(rest) ? (rest[0]?.geo ?? null) : (rest?.geo ?? null);
  const rawItems = Array.isArray(row.items) ? row.items : [];
  const items: JobItem[] = rawItems.map((it: Record<string, unknown>) => ({
    name: String(it.name ?? 'Item'),
    quantity: typeof it.quantity === 'number' ? it.quantity : (it.qty as number | undefined),
    notes: (it.notes as string | null) ?? null,
    choices: Array.isArray(it.modifierChoices) ? it.modifierChoices.flatMap((choice) => {
      if (!choice || typeof choice.optionName !== 'string') return [];
      const prefix = typeof choice.modifierName === 'string' ? choice.modifierName + ' · ' : '';
      return [prefix + choice.optionName];
    }) : [],
    // `=== true` rather than a truthy cast: a missing key on a pre-mig-160
    // order must read as false, never as "maybe".
    requiresPrescription: it.requiresPrescription === true,
  }));
  return {
    id: row.id as string,
    short_code: row.short_code as string,
    restaurant_name: row.restaurant_name as string,
    status: row.status as OrderStatus,
    handoffIssueId: typeof row.handoff_issue_id === 'string' ? row.handoff_issue_id : null,
    pickupOnHold: typeof row.item_recovery_id === 'string' && ['accepted', 'preparing', 'ready'].includes(String(row.status)),
    payment_method: row.payment_method as Job['payment_method'],
    payment_status: row.payment_status as Job['payment_status'],
    total_egp: (row.total_egp as number) ?? 0,
    subtotal_egp: (row.subtotal_egp as number) ?? 0,
    delivery_fee_egp: (row.delivery_fee_egp as number) ?? 0,
    tip_egp: (row.tip_egp as number) ?? 0,
    items,
    dropoff_geo: (row.dropoff_geo as string | null) ?? null,
    restaurant_geo,
    address_snapshot: normalizeAddressSnapshot(row.address_snapshot),
    customer_phone: (row.customer_phone as string | null) ?? null,
    kitchen_notes: (row.kitchen_notes as string | null) ?? null,
    dropoff_preference: (row.dropoff_preference as string | null) ?? null,
    dropoff_note: (row.dropoff_note as string | null) ?? null,
    assigned_driver_id: (row.assigned_driver_id as string | null) ?? null,
    eta_at: (row.eta_at as string | null) ?? null,
  };
}

export interface Assignment {
  id: string;
  order_id: string;
  status: 'offered' | 'accepted' | 'rejected' | 'completed' | 'reassigned';
  /**
   * When this offer lapses (mig 025/060). Drives the live countdown on the offer
   * card; dispatch_sweep expires the row server-side at this instant. Null only
   * for legacy rows created before the column existed.
   */
  offer_expires_at: string | null;
  /**
   * Pre-accept preview of the pickup + payout — restaurant name and driver
   * earnings only. RLS (orders_select) lets an OFFERED driver read these order
   * columns via the order_assignments embed, so no migration is needed.
   * [H-DRV2] Deliberately does NOT include the customer address or phone: those
   * stay hidden until the driver accepts.
   */
  restaurant_name: string;
  /** Broad service zone only, safe to show before accept without exposing an address. */
  dropoff_zone: string | null;
  delivery_fee_egp: number;
  tip_egp: number;
}

/** Known transport failures can retain the last assignment in memory while the screen reconnects. */
export function canShowLastJob(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, code, message } = error as { status?: number; code?: string; message?: string };
  if (status === 502 || status === 503 || status === 504) return true;
  if ((status && status >= 400) || (code && code !== 'NETWORK_ERROR')) return false;
  return status === 0 || code === 'NETWORK_ERROR' || /failed to fetch|fetch failed|network request failed|networkerror|load failed/i.test(message ?? '');
}

/** Distinguishes a genuinely-unlinked account from a transient fetch failure. */
export class DriverFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DriverFetchError';
  }
}

/**
 * The driver row for the current user.
 *   - returns the row when linked,
 *   - returns null when the account genuinely has no driver profile,
 *   - THROWS DriverFetchError on a query/network failure.
 * [H-BIZ1] Previously the query error was discarded and any failure looked like
 * "not a registered driver" — a dead-zone blip stranded a real driver on the
 * terminal "contact ops" screen. The caller now shows a retry state instead.
 */
export async function getMyDriver() {
  const sb = getSupabase();
  const {
    data: { user }, error: authError,
  } = await sb.auth.getUser();
  if (authError) throw new DriverFetchError(authError.message);
  if (!user) return null;
  const { data: access, error: stateError } = await sb.rpc('my_driver_state');
  if (stateError) throw new DriverFetchError(stateError.message);
  const current = access?.[0];
  if (current?.state === 'not_a_driver') return null;
  if (!['pending', 'verified', 'suspended'].includes(current?.state)) {
    throw new DriverFetchError('Driver access could not be verified');
  }
  const { data, error } = await sb
    .from('drivers')
    .select('id, name, status, vehicle, rating, is_verified, is_active')
    .eq('profile_id', user.id)
    .maybeSingle();
  if (error) throw new DriverFetchError(error.message);
  if (!data) return null;
  // A legacy approval flag alone cannot authorize new work. The RPC checks
  // account restrictions and the latest reviewed documents on the server.
  return {
    ...data,
    suspended: current.state === 'suspended' || !data.is_active,
    is_verified: current.state === 'verified' && data.is_verified && data.is_active,
    hasLiveJob: current.has_live_job === true,
  };
}

/** Set the driver's availability (online/offline). */
export async function setOnline(online: boolean): Promise<void> {
  const sb = getSupabase();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) throw new Error('Not authenticated');
  const status = online ? 'online' : 'offline';
  const { data, error } = await sb
    .from('drivers')
    .update({ status })
    .eq('profile_id', user.id)
    .select('status')
    .single();
  if (error) throw error;
  if (data?.status !== status) throw new Error('Driver availability could not be confirmed');
}

/**
 * Pending offers for this driver (status='offered'), each with a lightweight
 * pickup + payout preview so the driver can decide before accepting. The order
 * columns come from a PostgREST embed on order_assignments.order_id -> orders
 * (many-to-one, so `orders` is a single object). RLS permits it for an OFFERED
 * driver. The broad service zone helps the driver judge the route while the
 * customer address and phone stay hidden until accept ([H-DRV2]).
 */
export async function getOffers(driverId: string): Promise<Assignment[]> {
  const { data, error } = await getSupabase()
    .from('order_assignments')
    .select('id, order_id, status, offer_expires_at, orders!inner(restaurant_name, zone, delivery_fee_egp, tip_egp)')
    .eq('driver_id', driverId)
    .eq('status', 'offered')
    .is('orders.item_recovery_id', null)
    .not('orders.status', 'in', '(cancelled,rejected,delivered)')
    .gt('offer_expires_at', new Date().toISOString());
  if (error) throw error;
  return (data ?? []).map(toAssignment);
}

/** Normalize a raw assignment row (with nested orders embed) into an Assignment. */
function toAssignment(row: Record<string, unknown>): Assignment {
  // The embed is many-to-one, so supabase-js should return a single object, but
  // its generated typing sometimes widens the shape to an array — handle both.
  const embed = row.orders as
    | { restaurant_name?: string; zone?: string | null; delivery_fee_egp?: number; tip_egp?: number }
    | { restaurant_name?: string; zone?: string | null; delivery_fee_egp?: number; tip_egp?: number }[]
    | null;
  const ord = Array.isArray(embed) ? embed[0] : embed;
  return {
    id: row.id as string,
    order_id: row.order_id as string,
    status: row.status as Assignment['status'],
    offer_expires_at: (row.offer_expires_at as string | null) ?? null,
    restaurant_name: ord?.restaurant_name ?? 'Restaurant',
    dropoff_zone: ord?.zone ?? null,
    delivery_fee_egp: ord?.delivery_fee_egp ?? 0,
    tip_egp: ord?.tip_egp ?? 0,
  };
}

/** Refresh both offers and accepted work after an assignment changes. */
export function subscribeOffers(driverId: string, refresh: () => Promise<void>, shouldPoll?: () => boolean): () => void {
  return watchDriverRows(getSupabase(), [
    { table: 'order_assignments', filter: `driver_id=eq.${driverId}` },
    // A kitchen hold, replacement or cancellation can update only the order.
    { table: 'orders', filter: `assigned_driver_id=eq.${driverId}` },
  ], refresh, shouldPoll);
}

export function subscribeJob(orderId: string, refresh: () => Promise<void>): () => void {
  return watchDriverRows(getSupabase(), [
    { table: 'orders', filter: `id=eq.${orderId}` },
    // After reassignment the previous driver can no longer see the order UPDATE.
    // Their own withdrawn assignment still signals that the detail must be cleared.
    { table: 'order_assignments', filter: `order_id=eq.${orderId}` },
  ], refresh);
}

/**
 * The driver's current active order — one they have ACCEPTED and not finished.
 *
 * [H-DRV2] auto_assign_order/assign_driver set orders.assigned_driver_id at OFFER
 * time (before the driver accepts). Keying the active job off assigned_driver_id
 * alone made a merely-offered order show up as the black "Active delivery" card
 * (exposing the full address/phone pre-accept, letting the driver run the job
 * without accepting, and colliding with the sweep re-offering it to someone else
 * at TTL). We now require an ACCEPTED assignment: fetch the driver's accepted
 * order ids first, then load the newest non-terminal order among them.
 */
export async function getActiveJob(driverId: string): Promise<Job | null> {
  const sb = getSupabase();
  // Accepted assignments accumulate forever (one per delivered order), so
  // bound the scan to the newest few — an assignment whose order is still
  // non-terminal is always recent (a driver holds at most 1-2 active jobs).
  const { data: accepted, error: aErr } = await sb
    .from('order_assignments')
    .select('order_id')
    .eq('driver_id', driverId)
    .eq('status', 'accepted')
    .order('assigned_at', { ascending: false })
    .limit(20);
  if (aErr) throw aErr;
  const acceptedIds = (accepted ?? []).map((r) => (r as { order_id: string }).order_id);
  if (acceptedIds.length === 0) return null;

  const { data, error } = await sb
    .from('orders')
    .select(JOB_SELECT)
    .in('id', acceptedIds)
    .eq('assigned_driver_id', driverId)
    .not('status', 'in', '(delivered,cancelled,rejected)')
    .order('placed_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return normalizeJob(data as Record<string, unknown> | null);
}

export interface UnsettledDelivery {
  id: string;
  short_code: string;
  total_egp: number;
}

/** A lost connection after handoff can leave confirmed cash pending across restarts. */
export async function getUnsettledDeliveries(driverId: string): Promise<UnsettledDelivery[]> {
  const { data, error } = await getSupabase().from('orders')
    .select('id,short_code,total_egp').eq('assigned_driver_id',driverId)
    .eq('status','delivered').eq('payment_method','cash_on_delivery').eq('payment_status','pending')
    .order('delivered_at',{ascending:true});
  if (error) throw error;
  return data ?? [];
}

export async function fetchJob(orderId: string, profileId: string): Promise<Job | null> {
  // Offered drivers may read the offer preview. Open the full job only for
  // the current driver's accepted assignment, including delivered COD retries.
  const { data, error } = await getSupabase()
    .from('order_assignments')
    .select(`driver_id, drivers!inner(profile_id), orders!inner(${JOB_SELECT})`)
    .eq('order_id', orderId)
    .eq('drivers.profile_id', profileId)
    .in('status', ['accepted', 'completed'])
    .order('assigned_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const embedded = Array.isArray(data?.orders) ? data.orders[0] : data?.orders;
  const job = normalizeJob(embedded ?? null);
  return job && job.assigned_driver_id === data?.driver_id ? job : null;
}

export async function respondToOffer(assignmentId: string, accept: boolean): Promise<void> {
  const { error } = await getSupabase().rpc('driver_respond', {
    p_assignment_id: assignmentId,
    p_accept: accept,
  });
  if (error) throw error;
}

export async function advance(orderId: string, next: OrderStatus): Promise<void> {
  const { error } = await getSupabase().rpc('advance_order_status', {
    p_order_id: orderId,
    p_new_status: next,
    p_note: null,
  });
  if (error) throw error;
}

export async function collectCod(orderId: string, amount: number): Promise<void> {
  const { error } = await getSupabase().rpc('mark_cod_collected', {
    p_order_id: orderId,
    p_amount: amount,
  });
  if (error) throw error;
}

/**
 * Complete a cash-on-delivery order in the ONE order the server accepts:
 * advance to 'delivered' first, then settle the cash. mark_cod_collected
 * (mig 202 F-06) rejects collection on any non-delivered order, so collecting
 * first — as an earlier build did — makes every COD delivery fail. Kept as a
 * pure two-step so the ordering is unit-tested and cannot silently invert
 * again. Deliberately does NOT swallow errors: a throw after the advance means
 * the order is delivered but unsettled, and the caller must offer a cash retry.
 */
export async function completeCodDelivery(
  orderId: string,
  amount: number,
  deps: {
    advance: (orderId: string, next: OrderStatus) => Promise<void>;
    collectCod: (orderId: string, amount: number) => Promise<void>;
  } = { advance, collectCod },
): Promise<void> {
  await deps.advance(orderId, 'delivered');
  await deps.collectCod(orderId, amount);
}

export interface EarningsSummary {
  todayTotal: number;
  todayCount: number;
  todayTips: number;
  codOwed: number | null;
}

// A phone can use a different timezone. Cairo can also skip midnight at DST.
export function cairoDayStart(now: Date): Date {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric' });
  const day = clock.format(now);
  let end = now.getTime();
  let start = end - 26 * 3600000;
  while (end - start > 1) {
    const mid = Math.floor((start + end) / 2);
    if (clock.format(new Date(mid)) === day) end = mid;
    else start = mid;
  }
  return new Date(end);
}

export async function getEarnings(driverId: string): Promise<EarningsSummary> {
  const since = cairoDayStart(new Date());
  const sb = getSupabase();
  const { data, error } = await sb
    .from('driver_earnings')
    .select('total, tip, created_at')
    .eq('driver_id', driverId)
    .gte('created_at', since.toISOString());
  if (error) throw error;
  const rows = data ?? [];

  // Today's collections omit past balances and cash hand-ins. Only the
  // same ledger used by the cashier can verify what the driver owes.
  const { data: balance, error: balanceError } = await sb.rpc('my_cash_balance');
  const codOwed = !balanceError && typeof balance === 'number' ? balance : null;

  return {
    todayTotal: rows.reduce((s, r) => s + (r.total ?? 0), 0),
    todayCount: rows.length,
    todayTips: rows.reduce((s, r) => s + (r.tip ?? 0), 0),
    codOwed,
  };
}

/** One past delivery, joined with its order for display. */
export interface DeliveryHistoryItem {
  id: string;
  order_id: string;
  short_code: string;
  restaurant_name: string;
  total: number;
  tip: number;
  created_at: string;
}

/**
 * The driver's completed deliveries, newest first. Reads driver_earnings (one
 * row per delivery) joined to the order for its short_code/restaurant. RLS
 * scopes driver_earnings to the owning driver.
 */
export async function getHistory(driverId: string, limit = 50): Promise<DeliveryHistoryItem[]> {
  const { data, error } = await getSupabase()
    .from('driver_earnings')
    .select('id, order_id, total, tip, created_at, orders(short_code, restaurant_name)')
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    const ord = r.orders as { short_code?: string; restaurant_name?: string } | { short_code?: string; restaurant_name?: string }[] | null;
    const order = Array.isArray(ord) ? ord[0] : ord;
    return {
      id: r.id as string,
      order_id: r.order_id as string,
      short_code: order?.short_code ?? '—',
      restaurant_name: order?.restaurant_name ?? 'Restaurant',
      total: (r.total as number) ?? 0,
      tip: (r.tip as number) ?? 0,
      created_at: r.created_at as string,
    };
  });
}
