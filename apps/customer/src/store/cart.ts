import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ALLERGY_KEYS, type AllergyKey, type CartItem, type CartItemModifierChoice } from '../data/types';
import { db, isBackendLive } from '../data';
import { toServerLines } from '../lib/cartSync';
import { track } from '../lib/analytics';
import { newCheckoutId } from '../lib/checkoutId';
import { basketQuantitiesValid, mergeIndex, validLineQuantity } from '../lib/cartQuantity';
import { readCheckoutSnapshot, sameCheckout, type CheckoutSnapshot } from '../lib/checkoutRecovery';

const STORAGE_KEY = '@sharmeats:cart:v1';

interface KitchenDraft {
  kitchenNotes: string;
  aggregateAllergens: AllergyKey[];
  allergyReviewRequired: boolean;
}

interface CartState extends KitchenDraft {
  restaurantId: string | null;
  restaurantName: string | null;
  lines: CartItem[];
  hydrated: boolean;
  checkoutKey: string | null;
  checkoutSnapshot: CheckoutSnapshot | null;
  reserveCheckoutKey: (lines: CartItem[], snapshot?: CheckoutSnapshot | null) => Promise<string>;
  resolveCheckout: (key: string, current: CheckoutSnapshot | null) => 'obsolete' | 'preserved' | 'cleared';
  releaseCheckoutKey: (key: string) => void;

  setKitchenDraft: (lines: CartItem[], patch: Partial<KitchenDraft>) => void;
  hydrate: () => Promise<void>;
  add: (item: {
    itemId: string;
    restaurantId: string;
    restaurantName: string;
    name: string;
    basePriceEgp: number;
    image: string;
    quantity: number;
    modifierChoices: CartItemModifierChoice[];
    notes?: string;
    customerNote?: string;
    allergens?: AllergyKey[];
  }, approved?: CartSnapshot) => boolean;
  updateLine: (
    lineId: string,
    patch: {
      quantity: number;
      modifierChoices: CartItemModifierChoice[];
      notes?: string;
      customerNote?: string;
      basePriceEgp?: number;
      name?: string;
      allergens?: AllergyKey[];
    },
  ) => void;
  /** Replace the cart with all lines from a past order. Same-restaurant lock applies. */
  loadFromOrder: (input: Partial<KitchenDraft> & {
    restaurantId: string;
    restaurantName: string;
    lines: CartItem[];
  }, retainCheckoutKey?: string | null) => void;
  setQuantity: (lineId: string, qty: number) => void;
  remove: (lineId: string) => void;
  /**
   * Drop the LOCAL basket only.
   *
   * Deliberately does NOT touch the server cart (mig 168). Sign-out and identity
   * teardown call this, and an account's saved basket must survive to the next
   * sign-in — deleting it here would turn "hand the phone to a friend" into
   * "lose your basket on every device". Retiring the server row is a separate,
   * explicit act: see `clearEverywhere`.
   */
  clear: () => void;
  /**
   * Empty the basket on this device AND retire the stored server cart.
   *
   * For the two cases where the customer's basket is genuinely finished: a
   * confirmed order placement, and an explicit "empty cart" tap. Never call this
   * from sign-out.
   */
  clearEverywhere: () => Promise<void>;
  count: () => number;
  subtotal: () => number;

  /**
   * Server-cart mirror state. `serverVersion` is the optimistic-concurrency
   * token last confirmed by the server; 0 means "no server cart known".
   */
  serverVersion: number;
  /** Mirror the current basket to the server, coalescing rapid edits. */
  syncToServer: () => void;
  /** Adopt a server cart into the local basket after prepare_cart reconciled it. */
  adoptPrepared: (input: Partial<KitchenDraft> & {
    restaurantId: string;
    restaurantName: string;
    lines: CartItem[];
    version: number;
  }) => void;
  /** Record a server version without changing the basket (in-sync case). */
  setServerVersion: (version: number) => void;
}

/** True when adding from `restaurantId` would throw away the basket's current lines. */
export function wouldReplaceBasket(
  cart: Pick<CartState, 'restaurantId' | 'lines'>,
  restaurantId: string,
): boolean {
  return cart.lines.length > 0 && cart.restaurantId !== restaurantId;
}

type CartSnapshot = Pick<CartState, 'lines' | 'restaurantId' | 'checkoutKey' | 'kitchenNotes' | 'aggregateAllergens' | 'allergyReviewRequired'>;

/** Ignore background server-version writes, but never apply a dialog to a different order. */
export function sameBasket(a: CartSnapshot, b: CartSnapshot) {
  return a.lines === b.lines && a.restaurantId === b.restaurantId && a.checkoutKey === b.checkoutKey
    && a.kitchenNotes === b.kitchenNotes && a.aggregateAllergens === b.aggregateAllergens
    && a.allergyReviewRequired === b.allergyReviewRequired;
}

type StoredCart = KitchenDraft & Pick<CartState, 'restaurantId' | 'restaurantName' | 'lines' | 'checkoutKey' | 'checkoutSnapshot'>;

function kitchenDraft(source?: Partial<KitchenDraft>): KitchenDraft {
  const alerts = source?.aggregateAllergens;
  return {
    kitchenNotes: typeof source?.kitchenNotes === 'string' ? source.kitchenNotes : '',
    allergyReviewRequired: source?.allergyReviewRequired === true,
    aggregateAllergens: Array.isArray(alerts) ? ALLERGY_KEYS.filter(key => alerts.includes(key)) : [],
  };
}

let latestSave: Promise<void> = Promise.resolve();

// Serialize local snapshots. A slow older write must never replace a newer
// checkout key after the server has received an order.
function writeCart(): Promise<void> {
  const { restaurantId, restaurantName, lines, checkoutKey, checkoutSnapshot, kitchenNotes, aggregateAllergens, allergyReviewRequired } = useCart.getState();
  const snapshot = JSON.stringify({ restaurantId, restaurantName, lines, checkoutKey, checkoutSnapshot, kitchenNotes, aggregateAllergens, allergyReviewRequired } satisfies StoredCart);
  const write = latestSave.then(() => AsyncStorage.setItem(STORAGE_KEY, snapshot));
  latestSave = write.catch(() => undefined);
  return write;
}

export function waitForLocalCartWrites(): Promise<void> {
  return latestSave;
}

function persist() {
  void writeCart().catch(() => undefined);
}

function makeLineId(): string {
  return `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Coalesce rapid cart edits into one server write.
 *
 * A basket mutates on every +/- tap. Writing each one would burn round trips
 * and, worse, make a device collide with its OWN in-flight write: two writes
 * racing with the same expected version means one comes back
 * CART_VERSION_CONFLICT and the customer is asked to resolve a conflict with
 * themselves. Serialising through one timer avoids that entirely.
 */
const SYNC_DEBOUNCE_MS = 1200;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
/** True while a write is in flight, so a queued edit waits rather than races. */
let syncInFlight = false;
let syncInFlightPromise: Promise<void> | null = null;
/** An edit arrived during a write; run one more pass when it finishes. */
let syncDirty = false;
/** Invalidates responses from writes that began before a destructive clear. */
let syncEpoch = 0;
/** Holds new writes until clear_my_cart has run after any older upsert. */
let serverClearInFlight = false;

export function priceForLine(line: CartItem): number {
  const mods = line.modifierChoices.reduce((acc, c) => acc + c.priceDeltaEgp, 0);
  return (line.basePriceEgp + mods) * line.quantity;
}

export const useCart = create<CartState>((set, get) => ({
  restaurantId: null,
  restaurantName: null,
  lines: [],
  ...kitchenDraft(),
  hydrated: false,
  checkoutKey: null,
  checkoutSnapshot: null,

  reserveCheckoutKey: async (lines, snapshot = null) => {
    const cart = get();
    if (!lines.length || lines !== cart.lines) throw new Error('CART_CHANGED');
    if (!basketQuantitiesValid(lines)) throw new Error('INVALID_QTY');
    const key = cart.checkoutKey ?? newCheckoutId();
    // A missing receipt can race an earlier commit. Never rotate the key or
    // let a second, different payload claim sole ownership of its receipt.
    const ambiguous = cart.checkoutKey && !sameCheckout(cart.checkoutSnapshot, snapshot);
    set({ checkoutKey: key, checkoutSnapshot: ambiguous ? null : snapshot });
    await writeCart();
    if (get().lines !== lines || get().checkoutKey !== key) throw new Error('CART_CHANGED');
    return key;
  },

  releaseCheckoutKey: (key) => {
    if (get().checkoutKey !== key) return;
    set({ checkoutKey: null, checkoutSnapshot: null });
    persist();
  },

  resolveCheckout: (key, current) => {
    const cart = get();
    if (cart.checkoutKey !== key) return 'obsolete';
    if (!sameCheckout(cart.checkoutSnapshot, current)) {
      cart.releaseCheckoutKey(key);
      return 'preserved';
    }
    void cart.clearEverywhere();
    return 'cleared';
  },

  setKitchenDraft: (lines, patch) => {
    const cart = get();
    if (!lines.length || lines !== cart.lines) return;
    const next = kitchenDraft({ ...cart, ...patch });
    set(next);
    persist();
    get().syncToServer();
  },

  hydrate: async () => {
    const initial = get();
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw && get().lines === initial.lines && get().kitchenNotes === initial.kitchenNotes
          && get().aggregateAllergens === initial.aggregateAllergens) {
        const parsed = JSON.parse(raw) as Partial<StoredCart>;
        // Coerce `lines` to an array. If stored data is corrupt/old-format and
        // `lines` is missing or non-array, count()/subtotal() would .reduce() on
        // a non-array and throw during render in the always-mounted TabBar.
        // (Mirrors the Array.isArray guard in session.ts hydrate.)
        const lines = Array.isArray(parsed.lines) ? parsed.lines : [];
        const checkoutKey = typeof parsed.checkoutKey === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(parsed.checkoutKey) ? parsed.checkoutKey : null;
        set({
          ...kitchenDraft(lines.length && parsed.restaurantId ? parsed : undefined),
          restaurantId: parsed.restaurantId ?? null,
          restaurantName: parsed.restaurantName ?? null,
          lines,
          checkoutKey,
          checkoutSnapshot: checkoutKey ? readCheckoutSnapshot(parsed.checkoutSnapshot) : null,
          hydrated: true,
        });
        return;
      }
    } catch {
      /* ignore */
    }
    set({ hydrated: true });
  },

  add: (item, approved) => {
    const current = get();
    // A new venue needs express approval for the exact basket shown to the customer.
    const sameRestaurant = current.restaurantId === item.restaurantId;
    if (approved && !sameBasket(current, approved)) return false;
    if (!approved && wouldReplaceBasket(current, item.restaurantId)) return false;
    const baseLines = sameRestaurant ? current.lines : [];

    const idx = mergeIndex(baseLines, item);
    if (!validLineQuantity(item.quantity) || !validLineQuantity((baseLines[idx]?.quantity ?? 0) + item.quantity)) return false;

    let lines: CartItem[];
    if (idx >= 0) {
      lines = baseLines.map((l, i) =>
        i === idx ? { ...l, quantity: l.quantity + item.quantity } : l,
      );
    } else {
      lines = [
        ...baseLines,
        {
          lineId: makeLineId(),
          itemId: item.itemId,
          restaurantId: item.restaurantId,
          name: item.name,
          basePriceEgp: item.basePriceEgp,
          image: item.image,
          quantity: item.quantity,
          modifierChoices: item.modifierChoices,
          notes: item.notes,
          customerNote: item.customerNote,
          allergens: item.allergens,
        },
      ];
    }
    const next = {
      restaurantId: item.restaurantId,
      restaurantName: item.restaurantName,
      ...(sameRestaurant ? {} : kitchenDraft()),
      checkoutKey: sameRestaurant ? current.checkoutKey : null,
      checkoutSnapshot: sameRestaurant ? current.checkoutSnapshot : null,
      lines,
    };
    set(next);
    persist();
    get().syncToServer();
    return true;
  },

  loadFromOrder: (input, retainCheckoutKey) => {
    const current = get();
    const keepPending = retainCheckoutKey && retainCheckoutKey === current.checkoutKey && input.restaurantId === current.restaurantId;
    // Reset cart entirely with fresh lineIds so quantity edits don't collide with prior lines.
    const lines = input.lines.map((l) => ({
      ...l,
      lineId: makeLineId(),
      restaurantId: input.restaurantId,
    }));
    const next = {
      restaurantId: input.restaurantId,
      restaurantName: input.restaurantName,
      ...kitchenDraft(lines.length ? input : undefined),
      checkoutKey: keepPending ? current.checkoutKey : null,
      checkoutSnapshot: keepPending ? current.checkoutSnapshot : null,
      lines,
    };
    set(next);
    persist();
    get().syncToServer();
  },

  updateLine: (lineId, patch) => {
    if (!validLineQuantity(patch.quantity)) return;
    const current = get();
    const lines = current.lines.map((l) =>
      l.lineId === lineId
        ? {
            ...l,
            quantity: patch.quantity,
            modifierChoices: patch.modifierChoices,
            notes: patch.notes,
            customerNote: patch.customerNote,
            name: patch.name ?? l.name,
            basePriceEgp: patch.basePriceEgp ?? l.basePriceEgp,
            allergens: patch.allergens,
          }
        : l,
    );
    set({ lines });
    persist();
    get().syncToServer();
  },

  setQuantity: (lineId, qty) => {
    const current = get();
    if (qty <= 0) {
      get().remove(lineId);
      return;
    }
    if (!validLineQuantity(qty)) return;
    const lines = current.lines.map((l) => (l.lineId === lineId ? { ...l, quantity: qty } : l));
    set({ lines });
    persist();
    get().syncToServer();
  },

  remove: (lineId) => {
    const current = get();
    const lines = current.lines.filter((l) => l.lineId !== lineId);
    if (lines.length === 0) {
      set({ lines: [], restaurantId: null, restaurantName: null, checkoutKey: null, checkoutSnapshot: null, ...kitchenDraft() });
      persist();
      // An emptied basket is still a state worth mirroring: the other device
      // should not keep offering lines this customer just removed.
      get().syncToServer();
      return;
    }
    set({ lines });
    persist();
    get().syncToServer();
  },

  clear: () => {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = null;
    syncDirty = false;
    syncEpoch += 1;
    set({ serverVersion: 0, lines: [], restaurantId: null, restaurantName: null, checkoutKey: null, checkoutSnapshot: null, ...kitchenDraft() });
    persist();
  },

  clearEverywhere: async () => {
    // Cancel any pending mirror first: letting a debounced write land after the
    // clear would recreate the row we are retiring.
    serverClearInFlight = true;
    const pendingWrite = syncInFlightPromise;
    get().clear();
    const localClear = waitForLocalCartWrites();
    try {
      // An already-issued request cannot be cancelled. Wait for it, then clear
      // so its late commit cannot recreate the row after checkout/empty-cart.
      await Promise.all([localClear, pendingWrite?.catch(() => undefined)]);
      if (isBackendLive) await db.cart.clear();
    } catch {
      // Best-effort. clear_my_cart is idempotent, so the next successful sync or
      // placement retires the row; failing here must not block the customer,
      // whose order has already been placed by this point.
    } finally {
      serverClearInFlight = false;
      if (syncDirty) {
        syncDirty = false;
        get().syncToServer();
      }
    }
  },

  count: () => get().lines.reduce((acc, l) => acc + l.quantity, 0),

  subtotal: () => get().lines.reduce((acc, l) => acc + priceForLine(l), 0),

  serverVersion: 0,

  setServerVersion: (version) => set({ serverVersion: version }),

  adoptPrepared: (input) => {
    // Fresh lineIds for the same reason loadFromOrder does it: reused ids would
    // collide with existing lines during quantity edits.
    const lines = input.lines.map((l) => ({
      ...l,
      lineId: makeLineId(),
      restaurantId: input.restaurantId,
    }));
    const next = {
      restaurantId: input.restaurantId,
      restaurantName: input.restaurantName,
      ...kitchenDraft(lines.length ? input : undefined),
      checkoutKey: null,
      checkoutSnapshot: null,
      lines,
    };
    set({ ...next, serverVersion: input.version });
    persist();
  },

  syncToServer: () => {
    if (!isBackendLive) return;

    if (syncInFlight || serverClearInFlight) {
      // Do not start a second write; note that state moved on and re-run after.
      syncDirty = true;
      return;
    }
    if (syncTimer) clearTimeout(syncTimer);

    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncInFlight = true;
      const writeEpoch = syncEpoch;
      const operation = (async () => {
        try {
          const s = get();
          if (!basketQuantitiesValid(s.lines)) return;
          const expected = s.serverVersion;
          const res = await db.cart.upsert({
            restaurantId: s.restaurantId,
            lines: toServerLines(s.lines),
            kitchenNotes: s.kitchenNotes.trim() || undefined,
            aggregateAllergens: s.allergyReviewRequired ? undefined : s.aggregateAllergens,
            isCurrent: () => syncEpoch === writeEpoch,
            expectedVersion: expected,
          });
          // A clear invalidates this response even though the request itself may
          // already have committed. clearEverywhere waits, then deletes it.
          if (writeEpoch !== syncEpoch) return;
          if (res.ok) {
            set({ serverVersion: res.version });
            track('cart_synced', { lineCount: s.lines.length, version: res.version });
          } else {
            // Another DEVICE wrote first. Do not overwrite it and do not silently
            // adopt it: the resolution belongs to the customer, and the sheet is
            // driven from the cart screen where they can see both baskets. Mark the
            // local version unknown so the next attempt re-reads rather than
            // repeating a write that cannot succeed.
            set({ serverVersion: -1 });
            track('cart_conflict_shown', { reason: 'version' });
          }
        } catch {
          // Offline or transient. The basket is intact locally and AsyncStorage
          // already holds it; the next mutation or app foreground retries.
        } finally {
          syncInFlight = false;
          if (syncDirty && !serverClearInFlight) {
            syncDirty = false;
            get().syncToServer();
          }
        }
      })();
      syncInFlightPromise = operation;
      void operation.then(() => {
        if (syncInFlightPromise === operation) syncInFlightPromise = null;
      });
    }, SYNC_DEBOUNCE_MS);
  },
}));
