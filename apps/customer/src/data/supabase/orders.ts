import type { ItemDecision, ItemRecovery } from '../orderItemRecovery';
import type { OrderRecoveryStage, OrderSyncStatus } from '../types';
/**
 * Supabase orders adapter — RPC-backed (server authority).
 *
 * Order creation goes through the `place_order` RPC, NOT a direct insert. The
 * server recomputes every price from DB values, validates the merchant/address/
 * items, writes orders + order_items + the first status event atomically, and
 * returns the authoritative total. The client total is never trusted.
 *
 * Payment:
 *   - cash_on_delivery: place_order is the whole flow (settles on delivery).
 *   - card: after place_order, call the paymob-create-intention edge function
 *     and open the hosted checkout (caller uses startCardPayment + web browser).
 *
 * Live tracking:
 *   - order status: Realtime postgres_changes on `orders` (subscribe()).
 *   - driver GPS: Realtime BROADCAST on `order:{id}:driver_loc`
 *     (subscribeDriverLocation()) — ephemeral, no DB writes.
 */
import { modifierQuantities } from '../../lib/itemCustomization';
import { getSupabase } from './client';
import { checkoutDeliverySlots } from './availability';
import { rowToOrder } from './mappers';
import { isTrustedPaymobCheckoutUrl, toOrderPaymentMethod } from '../../lib/payments';
import type {
  CartItem,
  CheckoutQuote,
  Order,
  PreparedCart,
  PreparedCartIssue,
  PreparedCartLine,
} from '../types';
import type { CreateOrderInput } from '../repositories/orders';

// Wait for saved auth before joining order status and private driver channels.
function whenSignedIn(
  realtime: { setAuth: () => Promise<void> },
  open: () => () => void,
): () => void {
  let close: (() => void) | null = null;
  let ended = false;
  const start = () => { if (!ended) close = open(); };
  realtime.setAuth().then(start, start);
  return () => { ended = true; close?.(); };
}

function modifierSelection(choices: CartItem['modifierChoices']) {
  const quantities = modifierQuantities(choices);
  return {
    modifier_option_ids: choices.map(c => c.optionId),
    ...(quantities ? { modifier_quantities: quantities } : {}),
  };
}

/** Build the RPC p_cart jsonb from the app's CartItem[]. */
function toCartPayload(items: CreateOrderInput['items']) {
  return items.map((ci) => ({
    item_id: ci.itemId,
    quantity: ci.quantity,
    expected_item_name: ci.name,
    expected_modifier_labels: Object.fromEntries(ci.modifierChoices.map(c => [c.optionId, [c.modifierName, c.catalogOptionName ?? c.optionName]])),
    expected_base_price_egp: ci.basePriceEgp,
    expected_modifier_prices: Object.fromEntries(ci.modifierChoices.map(c => [c.optionId, c.priceDeltaEgp])),
    ...modifierSelection(ci.modifierChoices),
    notes: ci.notes ?? null,
  }));
}

export interface DriverLocation {
  lat: number;
  lng: number;
  heading?: number;
  at: number;
}

// RLS also lets drivers and staff read fulfillment jobs. Those are never
// personal purchases, including in Home's recommendations and reorder list.
async function customerOrders(scope: 'all' | 'active' | 'past'): Promise<Order[]> {
  const sb = getSupabase();
  const { data: auth, error: sessionError } = await sb.auth.getSession();
  if (sessionError) throw sessionError;
  if (!auth.session) return [];
  let query = sb.from('orders').select('*').eq('user_id', auth.session.user.id);
  const terminal = ['delivered', 'cancelled', 'rejected'];
  if (scope === 'past') query = query.in('status', terminal);
  if (scope === 'active') query = query.not('status', 'in', '(' + terminal.join(',') + ')');
  const { data, error } = await query.order('placed_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(rowToOrder);
}

export const ordersRepoSupabase = {
  checkoutDeliverySlots,
  async findCheckoutReceipt(checkoutKey: string): Promise<string | null> {
    const client = getSupabase();
    const { data: { user }, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!user) throw new Error('Not authenticated');
    const { data, error } = await client.from('orders').select('id')
      .eq('user_id', user.id).eq('idempotency_key', checkoutKey).maybeSingle();
    if (error) throw error;
    // Only a clean, empty result may allow a retry. A malformed read leaves
    // the previous submission unresolved, just like a transport failure.
    if (data === null) return null;
    if (typeof data?.id !== 'string' || !data.id.trim()) throw new Error('Invalid checkout receipt');
    return data.id;
  },
  async submitCheckout(input: CreateOrderInput): Promise<Pick<Order, 'id' | 'totalEgp'>> {
    const sb = getSupabase();
    const {
      data: { user }, error: authError,
    } = await sb.auth.getUser();
    if (authError) throw authError;
    if (!user) throw new Error('Not authenticated');

    // Server-authoritative creation. Client total/fee are IGNORED by the RPC.
    const { data, error } = await sb.rpc('place_order', {
      p_restaurant_id: input.restaurantId,
      p_address_id: input.address.id,
      p_cart: toCartPayload(input.items),
      p_expected_total_egp: input.expectedTotalEgp ?? null,
      p_payment_method: toOrderPaymentMethod(input.payment.kind),
      p_tip: input.tipEgp ?? 0,
      p_kitchen_notes: input.kitchenNotes ?? null,
      p_promo_code: input.promoCode?.trim() || null,
      p_scheduled_for: input.scheduledFor ? new Date(input.scheduledFor).toISOString() : null,
      p_customer_phone: input.customerPhone?.trim() || null,
      // [031] Idempotency: a retried/duplicated checkout with the same key
      // returns the existing order instead of creating a second one.
      p_idempotency_key: input.idempotencyKey ?? null,
      p_dropoff_preference: input.dropoffPreference ?? null,
      p_dropoff_note: input.dropoffNote?.trim() || null,
      // [214] The kitchen allergy briefing. REQUIRES mig 214 on prod — an
      // older place_order has no such parameter and PostgREST answers
      // PGRST202 to the whole call (the mig 212 failure mode). Do not ship
      // a binary with this line before 214 is prod-applied.
      p_aggregate_allergens: input.aggregateAllergens?.length ? input.aggregateAllergens : null,
    });
    if (error) throw error;

    // The RPC already committed. Checkout needs only this authoritative receipt.
    // A subsequent order-details read could stall or fail after the merchant
    // received the order. Leave that read to the tracking screen.
    const row = Array.isArray(data) ? (data.length === 1 ? data[0] : null) : data;
    if (typeof row?.id !== 'string' || !row.id.trim() || !Number.isFinite(row.total_egp)) {
      throw new Error('Invalid place_order receipt');
    }
    return { id: row.id, totalEgp: row.total_egp };
  },
  async create(input: CreateOrderInput): Promise<Order> {
    const receipt = await this.submitCheckout(input);
    const order = await this.get(receipt.id);
    if (!order) throw new Error('Order created but could not be read back');
    return order;
  },

  /**
   * For card orders: create a Paymob intention and return the hosted checkout
   * URL. The caller opens it with expo-web-browser. The paymob-webhook flips
   * payment_status to 'paid' server-side. Returns null for COD orders.
   */
  async startCardPayment(orderId: string): Promise<{ checkoutUrl: string } | null> {
    const sb = getSupabase();
    const {
      data: { session },
    } = await sb.auth.getSession();
    if (!session) throw new Error('Not authenticated');

    const { data, error } = await sb.functions.invoke('paymob-create-intention', {
      body: { orderId },
    });
    if (error) throw error;
    if (!data?.checkoutUrl) return null;
    if (!isTrustedPaymobCheckoutUrl(data.checkoutUrl)) {
      throw new Error('Payment checkout URL was not trusted');
    }
    return { checkoutUrl: data.checkoutUrl };
  },

  async quoteCheckout(restaurantId: string, addressId: string, subtotal: number, tip: number, promo?: string): Promise<CheckoutQuote> {
    const { data, error } = await getSupabase().rpc('quote_checkout', {
      p_restaurant_id: restaurantId, p_address_id: addressId,
      p_subtotal_egp: subtotal, p_tip_egp: tip, p_promo_code: promo ?? null,
    });
    if (error) throw error;
    const quote = Array.isArray(data) ? data[0] : data;
    if (!quote || ![quote.delivery_fee_egp, quote.service_fee_egp, quote.small_order_fee_egp,
      quote.discount_egp, quote.total_egp, quote.minimum_order_egp].every(Number.isFinite)
      || typeof quote.below_minimum !== 'boolean') throw new Error('CHECKOUT_QUOTE_UNAVAILABLE');
    return {
      deliveryFeeEgp: quote.delivery_fee_egp, serviceFeeEgp: quote.service_fee_egp,
      smallOrderFeeEgp: quote.small_order_fee_egp, discountEgp: quote.discount_egp,
      totalEgp: quote.total_egp, minimumOrderEgp: quote.minimum_order_egp, belowMinimum: quote.below_minimum,
    };
  },

  /**
   * Authoritative delivery-fee quote for the checkout display. Mirrors exactly
   * what place_order will charge (zone rule + free-over threshold), so the
   * "Place order · X" button never disagrees with the server total.
   */
  async quoteDeliveryFee(
    restaurantId: string,
    addressId: string,
    subtotalEgp: number,
  ): Promise<number> {
    const sb = getSupabase();
    // The RPC wants the dropoff geography; read it off the caller's address row
    // (RLS scopes addresses to the owner). PostGIS accepts the WKB/EWKT string back.
    const { data: addr, error: addrErr } = await sb
      .from('addresses')
      .select('geo')
      .eq('id', addressId)
      .maybeSingle();
    if (addrErr) throw addrErr;
    const { data, error } = await sb.rpc('quote_delivery_fee', {
      p_restaurant_id: restaurantId,
      p_dropoff: addr?.geo ?? null,
      p_subtotal: subtotalEgp,
    });
    if (error) throw error;
    return typeof data === 'number' ? data : 30;
  },

  /**
   * Is this restaurant actually willing to deliver to this address?
   *
   * This exists because `quoteDeliveryFee` CANNOT answer that question, despite
   * checkout having assumed it could. `quote_delivery_fee` resolves a zone and
   * returns a flat rule price — it never reads distance, `max_delivery_radius_m`
   * or `in_range`, and falls back to a flat 30 when no rule matches. So an
   * out-of-range address quoted successfully, the Place button unlocked, and the
   * rejection only arrived as OUT_OF_RANGE after the customer committed.
   *
   * `delivery_feasibility` is the only RPC that returns `in_range`, and it is the
   * same one `place_order` gates on, so asking it here means the button agrees
   * with the server instead of guessing.
   *
   * Note it FAILS OPEN by design (mig 186): a restaurant or address with no geo
   * yields `in_range = true` rather than blocking a real order on missing data.
   * We mirror that — an unreadable answer must never strand a deliverable order.
   */
  async checkDeliveryFeasibility(
    restaurantId: string,
    addressId: string,
  ): Promise<{ inRange: boolean; etaMinutes: number | null }> {
    const sb = getSupabase();
    const { data: addr, error: addrErr } = await sb
      .from('addresses')
      .select('geo')
      .eq('id', addressId)
      .maybeSingle();
    if (addrErr) throw addrErr;
    const { data, error } = await sb.rpc('delivery_feasibility', {
      p_restaurant_id: restaurantId,
      p_dropoff: addr?.geo ?? null,
    });
    if (error) throw error;
    // setof-returning RPC: PostgREST hands back an array of rows.
    const row = Array.isArray(data) ? data[0] : data;
    return {
      // Fail open, matching the SQL: only an explicit `false` blocks checkout.
      inRange: row?.in_range !== false,
      etaMinutes: typeof row?.eta_minutes === 'number' ? row.eta_minutes : null,
    };
  },

  /**
   * Reconcile a proposed cart against the CURRENT menu, server-side (mig 145).
   *
   * Sends identity only — item id, quantity, chosen option ids, notes — exactly
   * the shape `place_order` takes. Prices are deliberately NOT sent: the server
   * reads them, so a stale or tampered client price cannot influence anything.
   */
  async prepareCart(restaurantId: string, items: CartItem[]): Promise<PreparedCart> {
    const { data, error } = await getSupabase().rpc('prepare_cart', {
      p_restaurant_id: restaurantId,
      p_cart: items.map((i) => ({
        item_id: i.itemId,
        quantity: i.quantity,
        ...modifierSelection(i.modifierChoices),
        notes: i.notes ?? null,
      })),
    });
    if (error) throw error;
    // The RPC RETURNS TABLE, so PostgREST delivers an array of one row.
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error('prepare_cart returned no row');
    return {
      restaurantId: row.restaurant_id,
      restaurantOpen: row.restaurant_open,
      minimumOrderEgp: row.minimum_order_egp ?? 0,
      lines: (row.prepared_items ?? []) as PreparedCartLine[],
      issues: (row.issues ?? []) as PreparedCartIssue[],
      subtotalEgp: row.subtotal_egp ?? 0,
    };
  },

  /** Live promo validation (server authority). Returns the discount in EGP; 0 = invalid. */
  async validatePromo(code: string, subtotalEgp: number): Promise<number> {
    const { data, error } = await getSupabase().rpc('validate_promo', {
      p_code: code.trim(),
      p_subtotal: subtotalEgp,
    });
    if (error) throw error;
    return typeof data === 'number' ? data : 0;
  },

  async itemRecovery(orderId: string): Promise<ItemRecovery | null> {
    const { data, error } = await getSupabase().rpc('get_order_item_recovery', { p_order_id: orderId });
    if (error) throw error;
    if (data === null) return null;
    const proposal = data as ItemRecovery;
    if (proposal.order_id !== orderId || !proposal.id) throw new Error('Unexpected kitchen request');
    return proposal;
  },

  async decideItemRecovery(id: string, decision: ItemDecision): Promise<ItemRecovery> {
    const { data, error } = await getSupabase().rpc('decide_order_item_recovery', { p_proposal_id: id, p_decision: decision });
    if (error) throw error;
    const proposal = data as ItemRecovery | null;
    if (proposal?.id !== id) throw new Error('Kitchen decision unconfirmed');
    return proposal;
  },

  async getRecovery(orderId: string): Promise<OrderRecoveryStage | null> {
    const { data, error } = await getSupabase().rpc('get_my_order_recovery', { p_order_id: orderId });
    if (error) throw error;
    const stage = (Array.isArray(data) ? data[0] : data)?.stage;
    return stage === 'restaurant_confirmation' || stage === 'kitchen_progress' || stage === 'driver_assignment' ? stage : null;
  },

  async get(id: string): Promise<Order | null> {
    const { data, error } = await getSupabase()
      .from('orders')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? rowToOrder(data) : null;
  },

  list: () => customerOrders('all'),
  listActive: () => customerOrders('active'),
  listPast: () => customerOrders('past'),

  /**
   * Subscribe to order status changes (Realtime postgres_changes).
   *
   * `subscriberKey` MUST be distinct per live subscriber of the SAME order.
   * Three components can watch one order at once: the always-mounted
   * ActiveOrderBanner (tabs layout), the Orders-tab list row, and the tracking
   * screen. Keying the channel only by orderId made all three share the name
   * `order:{id}:status`; the same-named teardown below then had the second
   * subscriber rip out the first's live channel, and its own unsub left the
   * survivors on a dead channel — the banner's status pill froze (showed
   * "Preparing" after delivery) until a tab-change refetch. A per-subscriber
   * suffix keeps each channel independent. The teardown still guards the
   * supabase-js "reuse an already-subscribed channel by name → .on() throws"
   * case for a single subscriber that remounts.
   */
  subscribe(orderId: string, cb: (o: Order) => void, subscriberKey = 'default', onSync?: (status: OrderSyncStatus) => void): () => void {
    const sb = getSupabase();
    const name = `order:${orderId}:status:${subscriberKey}`;
    let closed = false;
    let connected = false;
    // True only once the server confirms that database changes are flowing. A
    // joined channel can still be refused them, and must then keep polling.
    let live = false;
    let refreshNeeded = true;
    let refreshing = false;
    let again = false;
    let eventVersion = 0;

    const refresh = async () => {
      if (closed) return;
      if (refreshing) { again = true; return; } // it may have read too early
      refreshing = true;
      const version = eventVersion;
      try {
        const result = await sb.from('orders').select('*').eq('id', orderId).maybeSingle();
        if (closed || version !== eventVersion) return;
        if (result.error) throw result.error;
        if (result.data) cb(rowToOrder(result.data));
        refreshNeeded = false;
        onSync?.(result.data ? (connected ? 'live' : 'polling') : 'unavailable');
      } catch {
        if (!closed && version === eventVersion) {
          refreshNeeded = true;
          onSync?.('offline');
        }
      } finally {
        refreshing = false;
        if (again) { again = false; void refresh(); }
      }
    };
    const stop = whenSignedIn(sb.realtime, () => {
      // supabase-js returns an EXISTING channel if one with this name is still
      // registered. If a prior channel hasn't finished removeChannel() (async),
      // re-creating it here would hand back an already-subscribed channel, and
      // calling .on('postgres_changes') on it throws
      // "cannot add postgres_changes callbacks ... after subscribe()".
      // Tear down any stale same-named channel first so we always get a fresh one.
      for (const existing of sb.getChannels()) {
        if (existing.topic === `realtime:${name}`) sb.removeChannel(existing);
      }
      const channel = sb.channel(name).on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` },
        (payload) => {
          if (closed) return;
          eventVersion++;
          refreshNeeded = false;
          cb(rowToOrder(payload.new as Parameters<typeof rowToOrder>[0]));
          onSync?.('live');
        },
      ).on('system', {}, (event: { extension?: string; status?: string }) => {
        if (closed || event.extension !== 'postgres_changes') return;
        live = event.status === 'ok';
        if (!live) {
          connected = false;
          onSync?.('polling');
        }
        // Changes start flowing here, after SUBSCRIBED: read what fell in between.
        void refresh();
      }).subscribe((status) => {
        if (closed) return;
        connected = status === 'SUBSCRIBED';
        if (!connected) {
          live = false;
          onSync?.('polling');
        }
        void refresh();
      });
      return () => { void sb.removeChannel(channel); };
    });
    const timer = setInterval(() => {
      if (!live || refreshNeeded) void refresh();
    }, 20_000);
    return () => {
      closed = true;
      clearInterval(timer);
      stop();
    };
  },

  /**
   * Subscribe to the driver's live GPS for an order via Realtime BROADCAST.
   * The driver app broadcasts {lat,lng,heading} on `order:{id}:driver_loc`.
   * Ephemeral — no DB writes. Only subscribe while the tracking screen is open.
   */
  subscribeDriverLocation(orderId: string, cb: (loc: DriverLocation) => void): () => void {
    const sb = getSupabase();
    const name = `order:${orderId}:driver_loc`;
    return whenSignedIn(sb.realtime, () => {
      // Same channel-reuse guard as subscribe(): drop any stale same-named channel
      // so .on() is never called on an already-subscribed instance.
      for (const existing of sb.getChannels()) {
        if (existing.topic === `realtime:${name}`) sb.removeChannel(existing);
      }
      const channel = sb
        // Live GPS is personal location data. Its `orderId` topic is an
        // identifier, not a bearer secret; migration 216 authorizes this private
        // channel against the current customer/order relationship.
        .channel(name, { config: { private: true, broadcast: { self: false } } })
        .on('broadcast', { event: 'loc' }, (msg) => {
          const p = msg.payload as DriverLocation;
          if (p && typeof p.lat === 'number' && typeof p.lng === 'number') cb(p);
        })
        .subscribe();
      return () => { void sb.removeChannel(channel); };
    });
  },

  /**
   * Debug-only "mark delivered" from the customer screen. In the REAL flow the
   * customer cannot force-deliver their own order (status advances via the
   * driver/merchant through advance_order_status, gated by RLS). We keep the
   * method to satisfy the shared repo interface, but it just re-reads the order
   * unchanged so the debug button is a harmless no-op against live data.
   */
  /**
   * Mint (or return) a follow-my-order link for an order the caller placed.
   *
   * Idempotent server-side while unrevoked, so tapping Share twice cannot kill a
   * link already sitting in somebody's chat. See mig 195 for what the recipient
   * is and is not allowed to see.
   */
  async createShare(orderId: string): Promise<string> {
    const { data, error } = await getSupabase().rpc('create_order_share', {
      p_order_id: orderId,
    });
    if (error) throw error;
    return data as string;
  },

  async revokeShare(orderId: string): Promise<void> {
    const { error } = await getSupabase().rpc('revoke_order_share', {
      p_order_id: orderId,
    });
    if (error) throw error;
  },

  /** The live token for this order, or null when it is not being shared. */
  async getShareToken(orderId: string): Promise<string | null> {
    const { data, error } = await getSupabase()
      .from('order_shares')
      .select('token')
      .eq('order_id', orderId)
      .is('revoked_at', null)
      .maybeSingle();
    if (error) throw error;
    return (data?.token as string | undefined) ?? null;
  },

  async forceDelivered(orderId: string): Promise<Order | null> {
    return this.get(orderId);
  },

  /** Customer-initiated cancel (only legal while 'placed' — enforced server-side). */
  async cancel(orderId: string, reason?: string): Promise<void> {
    const { error } = await getSupabase().rpc('advance_order_status', {
      p_order_id: orderId,
      p_new_status: 'cancelled',
      p_note: reason ?? null,
    });
    if (error) throw error;
  },

  async submitReview(
    orderId: string,
    ratingFood: number,
    ratingDelivery: number,
    comment: string,
  ): Promise<Order | null> {
    // Ratings are owner-updatable (legacy orders_owner_update_rating policy).
    const { data, error } = await getSupabase()
      .from('orders')
      .update({ rating_food: ratingFood, rating_delivery: ratingDelivery, rating_comment: comment })
      .eq('id', orderId)
      .select()
      .single();
    if (error) throw error;
    return data ? rowToOrder(data) : null;
  },
};
