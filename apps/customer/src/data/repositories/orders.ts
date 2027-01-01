import { consumeMockReward, mockRewardValue } from './rewards';
import type { ItemDecision, ItemRecovery } from '../orderItemRecovery';
import { DEFAULT_USER } from '../mock/user';
import { pickRandomRider } from '../mock/riders';
import { userRepo } from './user';
import { restaurantsRepo } from './restaurants';
import { menusRepo } from './menus';
import { serviceFeeEgp } from '../../lib/serviceFee';
import { checkReorder } from '../../lib/reorderCheck';
import { toOrderPaymentMethod } from '../../lib/payments';
import type {
  Address,
  AllergyKey,
  CartItem,
  CheckoutDeliverySlot,
  CheckoutQuote,
  DropoffPreference,
  Order,
  OrderStatus,
  PaymentMethodKind,
  PreparedCart,
  PreparedCartIssue,
  PreparedCartLine,
} from '../types';

/**
 * Mock promo rules — mirrors the live validate_promo RPC shape so the checkout
 * flow can be exercised offline. WELCOME10: 10% off, capped at EGP 50.
 */
function mockPromoDiscount(code: string | undefined, subtotal: number): number {
  if (!code) return 0;
  if (code.trim().toUpperCase() !== 'WELCOME10') return mockRewardValue(code, subtotal);
  return Math.min(Math.round(subtotal * 0.1), 50);
}

/** Follow-my-order tokens, per order. Mock-only, lost on reload. */
const MOCK_SHARES = new Map<string, string>();

const delay = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

const orders = new Map<string, Order>();
const checkoutReceipts = new Map<string, string>();
const subscribers = new Map<string, Set<(o: Order) => void>>();

function shortCode(): string {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) out += a[Math.floor(Math.random() * a.length)];
  return out;
}

function makeId(): string {
  return `o-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const STATUS_SEQUENCE: { status: OrderStatus; afterMs: number }[] = [
  { status: 'accepted', afterMs: 6000 },
  { status: 'preparing', afterMs: 14000 },
  { status: 'ready', afterMs: 28000 },
  { status: 'out_for_delivery', afterMs: 36000 },
  { status: 'delivered', afterMs: 90000 },
];

function notify(orderId: string) {
  const o = orders.get(orderId);
  if (!o) return;
  const set = subscribers.get(orderId);
  set?.forEach((cb) => {
    try {
      cb(o);
    } catch {
      /* ignore */
    }
  });
}

function scheduleStatusProgression(orderId: string) {
  STATUS_SEQUENCE.forEach((step) => {
    setTimeout(() => {
      const o = orders.get(orderId);
      if (!o || o.status === 'cancelled' || o.status === 'delivered') return;
      const next: Order = {
        ...o,
        status: step.status,
        history: [...o.history, { status: step.status, at: Date.now() }],
        deliveredAt: step.status === 'delivered' ? Date.now() : o.deliveredAt,
      };
      orders.set(orderId, next);
      notify(orderId);
    }, step.afterMs);
  });
}

export interface CreateOrderInput {
  restaurantId: string;
  restaurantName: string;
  items: CartItem[];
  address: Address;
  payment: { kind: PaymentMethodKind; label: string };
  tipEgp?: number;
  deliveryFeeEgp: number;
  expectedTotalEgp?: number;
  taxRate?: number;
  kitchenNotes?: string;
  /** Driver-facing handoff instruction, distinct from kitchenNotes. */
  dropoffPreference?: DropoffPreference;
  /** Optional free-text elaboration on dropoffPreference. */
  dropoffNote?: string;
  aggregateAllergens?: AllergyKey[];
  scheduledFor?: number;
  /** Optional promo code — the server (or mock rules) revalidates it. */
  promoCode?: string;
  /** Customer contact phone for THIS order — the driver calls this number. */
  customerPhone?: string;
  /**
   * Per-checkout idempotency key (uuid). Stable across retries of the SAME
   * checkout attempt so a double-tap or network retry returns the existing
   * order instead of creating a duplicate. Generated once per checkout screen.
   */
  idempotencyKey?: string;
}

const mockDeliveryMinutes = 30;
const mockTravelMinutes = 5;

export const ordersRepo = {
  async checkoutDeliverySlots(restaurantId: string, addressId: string, times: number[]): Promise<CheckoutDeliverySlot[]> {
    const [restaurant, addresses] = await Promise.all([restaurantsRepo.get(restaurantId), userRepo.listAddresses()]);
    if (!restaurant) throw new Error('MERCHANT_NOT_FOUND');
    if (!addresses.some(address => address.id === addressId)) throw new Error('ADDRESS_NOT_FOUND');
    const now = Date.now();
    return times.map(deliveryAt => {
      const prepStartAt = deliveryAt - mockDeliveryMinutes * 60_000;
      const pickupAt = deliveryAt - mockTravelMinutes * 60_000;
      const reason = !restaurant.isOpen ? 'manual_closed' : prepStartAt < now ? 'too_soon' : 'open';
      return { deliveryAt, prepStartAt, pickupAt, available: reason === 'open', reason };
    });
  },
  async itemRecovery(_orderId: string): Promise<ItemRecovery | null> { return null; },
  async decideItemRecovery(_id: string, _decision: ItemDecision): Promise<ItemRecovery> { throw new Error('No pending kitchen request'); },
  async getRecovery(_orderId: string): Promise<null> { return null; },
  async findCheckoutReceipt(checkoutKey: string): Promise<string | null> {
    return checkoutReceipts.get(checkoutKey) ?? null;
  },
  async submitCheckout(input: CreateOrderInput): Promise<Pick<Order, 'id' | 'totalEgp'>> {
    const { id, totalEgp } = await this.create(input);
    return { id, totalEgp };
  },
  async create(input: CreateOrderInput): Promise<Order> {
    // Keep mock mode subject to the same launch policy as the live adapter.
    // Otherwise a stale local wallet could look safe in development and only
    // fail (or be mislabelled) after the app switches to Supabase.
    toOrderPaymentMethod(input.payment.kind, input.restaurantId);

    // The snapshot must come from the MERCHANT, exactly as mig 157's trigger
    // derives it server-side. Defaults to food only when the fixture is absent.
    const restaurant = await restaurantsRepo.get(input.restaurantId);
    const receipt = input.idempotencyKey && checkoutReceipts.get(input.idempotencyKey);
    const prior = receipt ? orders.get(receipt) : null;
    if (prior) return prior;
    if (restaurant && !restaurant.isOpen) throw new Error('MERCHANT_CLOSED');
    if (input.scheduledFor !== undefined) {
      const [slot] = await this.checkoutDeliverySlots(input.restaurantId, input.address.id, [input.scheduledFor]);
      if (!slot?.available) throw new Error(slot?.reason === 'too_soon' ? 'SCHEDULED_TOO_SOON' : 'SCHEDULED_SLOT_UNAVAILABLE');
    }
    const restaurantVerticalId = restaurant?.verticalId ?? 'food';
    const subtotal = input.items.reduce((acc, ci) => {
      const mods = ci.modifierChoices.reduce((m, c) => m + c.priceDeltaEgp, 0);
      return acc + (ci.basePriceEgp + mods) * ci.quantity;
    }, 0);
    // Tax-inclusive at launch (mirrors place_order's v_tax := 0).
    const tax = Math.round(subtotal * (input.taxRate ?? 0));
    const tip = input.tipEgp ?? 0;
    const discount = mockPromoDiscount(input.promoCode, subtotal);
    // Mock mirrors mig 096: service fee is dark (SERVICE_FEE_PCT=0 => 0).
    const serviceFee = serviceFeeEgp(subtotal);
    const total = Math.max(0, subtotal + input.deliveryFeeEgp + tax + serviceFee + tip - discount);
    if (input.expectedTotalEgp !== undefined && total !== input.expectedTotalEgp) throw new Error('ORDER_PRICE_CHANGED');
    const id = makeId();
    const placedAt = Date.now();
    const slaMinutes = mockDeliveryMinutes;
    const o: Order = {
      id,
      // Mock mirrors mig 157: the vertical is SNAPSHOTTED at placement, taken
      // from the merchant. Hardcoding 'food' made every mock order claim food
      // even for a grocery/pharmacy fixture, so the mock disagreed with the
      // server -- which is how a vertical bug ships while looking fine locally.
      verticalId: restaurantVerticalId,
      shortCode: `SE-${shortCode()}`,
      userId: DEFAULT_USER.id,
      restaurantId: input.restaurantId,
      restaurantName: input.restaurantName,
      addressId: input.address.id,
      addressSnapshot: input.address,
      items: input.items.map(line => ({ ...line, lineTotalEgp:
        (line.basePriceEgp + line.modifierChoices.reduce((sum, choice) => sum + choice.priceDeltaEgp, 0)) * line.quantity,
      })),
      subtotalEgp: subtotal,
      deliveryFeeEgp: input.deliveryFeeEgp,
      taxEgp: tax,
      serviceFeeEgp: serviceFee,
      smallOrderFeeEgp: 0,
      tipEgp: tip,
      totalEgp: total,
      paymentMethodKind: input.payment.kind,
      paymentLabel: input.payment.label,
      paymentStatus: 'pending',
      status: 'placed',
      history: [{ status: 'placed', at: placedAt }],
      placedAt,
      etaAt: input.scheduledFor ?? (placedAt + slaMinutes * 60_000),
      slaMinutes,
      rider: pickRandomRider(),
      kitchenNotes: input.kitchenNotes,
      dropoffPreference: input.dropoffPreference,
      dropoffNote: input.dropoffNote,
      aggregateAllergens: input.aggregateAllergens,
      scheduledFor: input.scheduledFor,
      discountEgp: discount > 0 ? discount : undefined,
      promoCode: discount > 0 ? input.promoCode?.trim().toUpperCase() : undefined,
    };
    if (discount && input.promoCode) consumeMockReward(input.promoCode);
    orders.set(id, o);
    if (input.idempotencyKey) checkoutReceipts.set(input.idempotencyKey, id);
    scheduleStatusProgression(id);
    return delay(o, 200);
  },

  /**
   * Mock has no real payment gateway — card "checkout" is a no-op (returns null
   * so the caller skips opening a browser). Kept to mirror the Supabase adapter.
   */
  async startCardPayment(_orderId: string): Promise<{ checkoutUrl: string } | null> {
    return delay(null);
  },

  async quoteCheckout(restaurantId: string, _addressId: string, subtotal: number, tip: number, promo?: string): Promise<CheckoutQuote> {
    const merchant = await restaurantsRepo.get(restaurantId);
    if (!merchant) throw new Error('MERCHANT_NOT_FOUND');
    const deliveryFeeEgp = merchant.deliveryFeeEgp;
    const serviceFee = serviceFeeEgp(subtotal);
    const discountEgp = mockPromoDiscount(promo, subtotal);
    return {
      deliveryFeeEgp, serviceFeeEgp: serviceFee, smallOrderFeeEgp: 0, discountEgp,
      minimumOrderEgp: merchant.minOrderEgp, belowMinimum: subtotal < merchant.minOrderEgp,
      totalEgp: Math.max(0, subtotal + deliveryFeeEgp + serviceFee + tip - discountEgp),
    };
  },

  /** Mock fee quote — the restaurant's flat fee (live mode asks quote_delivery_fee). */
  async quoteDeliveryFee(
    restaurantId: string,
    _addressId: string,
    _subtotalEgp: number,
  ): Promise<number> {
    const r = await restaurantsRepo.get(restaurantId);
    return delay(r?.deliveryFeeEgp ?? 30);
  },

  /**
   * Mock feasibility — always in range.
   *
   * Deliberate: the mock catalogue has no geography, so any distance answer here
   * would be invented. Returning `true` keeps development unblocked and matches
   * the SQL's own fail-open behaviour when geo is missing (mig 186). Live mode
   * asks `delivery_feasibility`.
   */
  async checkDeliveryFeasibility(
    _restaurantId: string,
    _addressId: string,
  ): Promise<{ inRange: boolean; etaMinutes: number | null }> {
    return delay({ inRange: true, etaMinutes: mockDeliveryMinutes });
  },

  /**
   * Mock cart preparation — mirrors the `prepare_cart` RPC contract (mig 145).
   *
   * Reuses checkReorder rather than reimplementing the reconciliation. Two
   * copies of "what changed since the last order" would drift, and a mock that
   * drifts from the server is exactly how a bug ships while looking correct in
   * development.
   */
  async prepareCart(restaurantId: string, items: CartItem[]): Promise<PreparedCart> {
    const [restaurant, menu] = await Promise.all([
      restaurantsRepo.get(restaurantId),
      menusRepo.forRestaurant(restaurantId),
    ]);
    const issues: PreparedCartIssue[] = [];
    const prepared: PreparedCartLine[] = [];
    for (const [index, original] of items.entries()) {
      const { changes, lines: [line] } = checkReorder([original], menu.items);
      for (const change of changes) {
        const code = { removed: 'ITEM_NOT_FOUND', unavailable: 'ITEM_UNAVAILABLE', modifier_gone: 'MODIFIER_GONE',
          quantity_changed: 'MODIFIER_QUANTITY_CHANGED' } as const;
        if (change.kind === 'removed' || change.kind === 'unavailable' || change.kind === 'modifier_gone' || change.kind === 'quantity_changed') {
          issues.push({ code: code[change.kind], index, itemId: original.itemId, name: original.name });
        }
      }
      if (line) prepared.push({
        index, itemId: line.itemId, name: line.name, image: line.image ?? null,
        unitPriceEgp: line.basePriceEgp, quantity: line.quantity, modifierChoices: line.modifierChoices,
        lineTotalEgp: (line.basePriceEgp + line.modifierChoices.reduce((sum, c) => sum + c.priceDeltaEgp, 0)) * line.quantity,
        notes: line.notes ?? null,
      });
    }

    return delay({
      restaurantId,
      // FAIL CLOSED. `?? true` meant an unknown/absent merchant read as OPEN in
      // mock mode, so a hidden merchant rendered as orderable in development --
      // the opposite of the server's answer, which is how a leak ships while
      // looking fine locally.
      restaurantOpen: restaurant?.isOpen ?? false,
      minimumOrderEgp: restaurant?.minOrderEgp ?? 0,
      lines: prepared,
      issues,
      subtotalEgp: prepared.reduce((a, l) => a + l.lineTotalEgp, 0),
    });
  },

  /** Mock promo validation — mirrors the validate_promo RPC contract (0 = invalid). */
  async validatePromo(code: string, subtotalEgp: number): Promise<number> {
    return delay(mockPromoDiscount(code, subtotalEgp));
  },

  /**
   * Mock driver-location subscription. Emits a gently drifting fake position so
   * the tracking map shows movement in mock mode. Mirrors the Supabase adapter's
   * Realtime Broadcast subscription. Returns an unsubscribe fn.
   */
  subscribeDriverLocation(
    _orderId: string,
    cb: (loc: { lat: number; lng: number; heading?: number; at: number }) => void,
  ): () => void {
    let lat = 27.915;
    let lng = 34.33;
    const iv = setInterval(() => {
      lat += (Math.random() - 0.5) * 0.0008;
      lng += (Math.random() - 0.5) * 0.0008;
      cb({ lat, lng, at: Date.now() });
    }, 3000);
    return () => clearInterval(iv);
  },

  /** Mock cancel — flips the order to cancelled locally. */
  async cancel(orderId: string, _reason?: string): Promise<void> {
    const o = orders.get(orderId);
    if (o) {
      orders.set(orderId, {
        ...o,
        status: 'cancelled',
        history: [...o.history, { status: 'cancelled', at: Date.now() }],
      });
      notify(orderId);
    }
    return delay(undefined);
  },

  async get(id: string): Promise<Order | null> {
    return delay(orders.get(id) ?? null);
  },

  async list(): Promise<Order[]> {
    return delay(Array.from(orders.values()).sort((a, b) => b.placedAt - a.placedAt));
  },

  async listActive(): Promise<Order[]> {
    return delay(
      Array.from(orders.values())
        .filter(
          (o) =>
            o.status !== 'delivered' && o.status !== 'cancelled' && o.status !== 'rejected',
        )
        .sort((a, b) => b.placedAt - a.placedAt),
    );
  },

  async listPast(): Promise<Order[]> {
    return delay(
      Array.from(orders.values())
        .filter((o) => o.status === 'delivered' || o.status === 'cancelled')
        .sort((a, b) => b.placedAt - a.placedAt),
    );
  },

  /** Subscribe to status changes for an order. Returns unsubscribe fn. */
  subscribe(orderId: string, cb: (o: Order) => void): () => void {
    let set = subscribers.get(orderId);
    if (!set) {
      set = new Set();
      subscribers.set(orderId, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  },

  /** Debug: jump an order to delivered immediately. */
  // In-memory share tokens. The mock backend has no server to enforce ownership;
  // the real rules (owner-only, live orders only, revocation) are asserted in
  // supabase/tests/195_order_share_links.test.sql.
  async createShare(orderId: string): Promise<string> {
    const existing = MOCK_SHARES.get(orderId);
    if (existing) return delay(existing);
    const token = Array.from({ length: 32 }, (_, i) => ((orderId.charCodeAt(i % orderId.length) + i * 7) % 16).toString(16)).join('');
    MOCK_SHARES.set(orderId, token);
    return delay(token);
  },

  async revokeShare(orderId: string): Promise<void> {
    MOCK_SHARES.delete(orderId);
    return delay(undefined);
  },

  async getShareToken(orderId: string): Promise<string | null> {
    return delay(MOCK_SHARES.get(orderId) ?? null);
  },

  async forceDelivered(orderId: string): Promise<Order | null> {
    const o = orders.get(orderId);
    if (!o) return null;
    const next: Order = {
      ...o,
      status: 'delivered',
      deliveredAt: Date.now(),
      history: [...o.history, { status: 'delivered', at: Date.now() }],
    };
    orders.set(orderId, next);
    notify(orderId);
    return delay(next);
  },

  async submitReview(
    orderId: string,
    ratingFood: number,
    ratingDelivery: number,
    comment: string,
  ): Promise<Order | null> {
    const o = orders.get(orderId);
    if (!o) return null;
    const next: Order = { ...o, ratingFood, ratingDelivery, ratingComment: comment };
    orders.set(orderId, next);
    return delay(next);
  },
};
