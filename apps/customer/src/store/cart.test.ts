import { describe, it, expect, beforeEach, vi } from 'vitest';

// AsyncStorage is a native module; mock it so the store is testable in Node.
// vi.mock is hoisted above the imports below by Vitest, so the store picks up
// the mock at import time.
const store: Record<string, string> = {};
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (k: string) => store[k] ?? null),
    setItem: vi.fn(async (k: string, v: string) => {
      store[k] = v;
    }),
    removeItem: vi.fn(async (k: string) => {
      delete store[k];
    }),
  },
}));

// The store gained a `../data` import when server-cart sync landed (Slice D).
// That module pulls in the Supabase client and therefore `react-native`, which
// Vitest cannot parse — so it is mocked here. The mocks double as the assertion
// surface for "did the store call the server, and with what".
//
// `isBackendLive: true` so the sync path actually runs; with the real default
// (mock backend) every server call would be skipped and these tests would pass
// while asserting nothing.
const h = vi.hoisted(() => ({
  calls: [] as string[],
  upsertResult: { ok: true, version: 1, updatedAt: '', expiresAt: '' } as
    | { ok: true; version: number; updatedAt: string; expiresAt: string }
    | { ok: false; conflict: true },
}));

vi.mock('../data', () => ({
  isBackendLive: true,
  db: {
    cart: {
      get: vi.fn(async () => {
        h.calls.push('cart.get');
        return null;
      }),
      upsert: vi.fn(async () => {
        h.calls.push('cart.upsert');
        return h.upsertResult;
      }),
      clear: vi.fn(async () => {
        h.calls.push('cart.clear');
      }),
    },
  },
}));

vi.mock('../lib/analytics', () => ({ track: vi.fn() }));

import { useCart, wouldReplaceBasket } from './cart';
import { wouldExceedLineQuantity } from '../lib/cartQuantity';
import { checkoutSnapshot, lookupCheckoutReceipt } from '../lib/checkoutRecovery';

vi.mock('expo-crypto', async () => {
  const { createHash } = await import('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (algorithm: string, input: string) => createHash(algorithm).update(input).digest('hex'),
  };
});

const STORAGE_KEY = '@sharmeats:cart:v1';

const LINE = {
  itemId: 'i1',
  restaurantId: 'r1',
  restaurantName: 'Test',
  name: 'X',
  basePriceEgp: 10,
  image: '',
  quantity: 1,
  modifierChoices: [],
};

describe('cart hydrate — corrupt/old-format storage must not crash', () => {
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k];
    useCart.setState({ restaurantId: null, restaurantName: null, lines: [], hydrated: false });
  });

  it('hydrates a valid stored cart', async () => {
    store[STORAGE_KEY] = JSON.stringify({
      restaurantId: 'r1',
      restaurantName: 'Test',
      lines: [{ lineId: 'l1', itemId: 'i1', name: 'X', basePriceEgp: 10, quantity: 2, modifierChoices: [] }],
    });
    await useCart.getState().hydrate();
    const s = useCart.getState();
    expect(s.hydrated).toBe(true);
    expect(Array.isArray(s.lines)).toBe(true);
    expect(s.count()).toBe(2);
  });

  it('coerces a non-array `lines` to [] (the TabBar-crash guard)', async () => {
    // Old-format / corrupt data: valid JSON, but lines is not an array.
    store[STORAGE_KEY] = JSON.stringify({ restaurantId: 'r1', restaurantName: 'Test', lines: { bad: true } });
    await useCart.getState().hydrate();
    const s = useCart.getState();
    expect(Array.isArray(s.lines)).toBe(true);
    expect(s.lines).toEqual([]);
    // count()/subtotal() reduce over lines — must not throw on a non-array source.
    expect(() => s.count()).not.toThrow();
    expect(s.count()).toBe(0);
    expect(s.subtotal()).toBe(0);
  });

  it('handles missing `lines` key entirely', async () => {
    store[STORAGE_KEY] = JSON.stringify({ restaurantId: 'r1', restaurantName: 'Test' });
    await useCart.getState().hydrate();
    expect(Array.isArray(useCart.getState().lines)).toBe(true);
  });

  it('handles invalid JSON without throwing', async () => {
    store[STORAGE_KEY] = '{not valid json';
    await expect(useCart.getState().hydrate()).resolves.not.toThrow();
    expect(useCart.getState().hydrated).toBe(true);
    expect(Array.isArray(useCart.getState().lines)).toBe(true);
  });

  it('handles empty storage (first launch)', async () => {
    await useCart.getState().hydrate();
    expect(useCart.getState().hydrated).toBe(true);
    expect(useCart.getState().lines).toEqual([]);
  });
});

/**
 * Slice D — the local/server clear distinction.
 *
 * This is the invariant most at risk of being "simplified" away later: `clear()`
 * and `clearEverywhere()` look redundant until you remember that identity
 * teardown calls the former on every sign-out. If `clear()` ever starts deleting
 * the server row, handing a phone to a friend silently destroys the owner's
 * basket on all their other devices.
 */
describe('cart clear — local vs server', () => {
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k];
    h.calls.length = 0;
    h.upsertResult = { ok: true, version: 1, updatedAt: '', expiresAt: '' };
    useCart.setState({
      restaurantId: 'r1',
      restaurantName: 'Test',
      lines: [{ lineId: 'l1', ...LINE }],
      hydrated: true,
      serverVersion: 4,
    });
  });

  it('clear() empties the basket locally and NEVER calls the server', async () => {
    useCart.getState().clear();
    expect(useCart.getState().lines).toEqual([]);
    expect(useCart.getState().restaurantId).toBeNull();
    // The whole point: sign-out must not delete the account's stored cart.
    expect(h.calls).not.toContain('cart.clear');
  });

  it('clearEverywhere() empties locally AND retires the server row', async () => {
    await useCart.getState().clearEverywhere();
    expect(useCart.getState().lines).toEqual([]);
    expect(h.calls).toContain('cart.clear');
    // Version resets so the next write starts a fresh row rather than colliding.
    expect(useCart.getState().serverVersion).toBe(0);
  });

  it('clearEverywhere() survives a failing server call', async () => {
    const { db } = await import('../data');
    (db.cart.clear as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
    // Must not reject: by this point the customer's order is already placed.
    await expect(useCart.getState().clearEverywhere()).resolves.toBeUndefined();
    expect(useCart.getState().lines).toEqual([]);
  });
});

describe('cart server sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(store)) delete store[k];
    h.calls.length = 0;
    h.upsertResult = { ok: true, version: 7, updatedAt: '', expiresAt: '' };
    useCart.setState({
      restaurantId: null,
      restaurantName: null,
      lines: [],
      hydrated: true,
      serverVersion: 0,
    });
  });

  it('debounces rapid edits into a single write', async () => {
    const add = useCart.getState().add;
    add(LINE);
    add(LINE);
    add(LINE);
    // Nothing yet — the timer has not fired.
    expect(h.calls).not.toContain('cart.upsert');
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.calls.filter((c) => c === 'cart.upsert')).toHaveLength(1);
  });

  it('records the server version returned by an accepted write', async () => {
    useCart.getState().add(LINE);
    await vi.advanceTimersByTimeAsync(1500);
    expect(useCart.getState().serverVersion).toBe(7);
  });

  it('marks the version unknown on conflict instead of overwriting', async () => {
    h.upsertResult = { ok: false, conflict: true };
    useCart.getState().add(LINE);
    await vi.advanceTimersByTimeAsync(1500);
    // -1 = "re-read before writing again". Critically it is NOT the other
    // device's version, which would let the next write clobber their basket.
    expect(useCart.getState().serverVersion).toBe(-1);
  });

  it('keeps the local basket intact when the server write throws', async () => {
    const { db } = await import('../data');
    (db.cart.upsert as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
    useCart.getState().add(LINE);
    await vi.advanceTimersByTimeAsync(1500);
    // Offline must never cost the customer their basket.
    expect(useCart.getState().lines).toHaveLength(1);
  });

  it('degrades safely when the RPC does not exist yet (migs 168/169 unapplied)', async () => {
    // This client is shipping BEFORE the migrations are applied to production, so
    // upsert_my_cart genuinely does not exist there and PostgREST answers
    // PGRST202. That must be indistinguishable from being offline: basket intact,
    // no throw, version untouched so a later retry still starts from 0.
    const { db } = await import('../data');
    (db.cart.upsert as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('Could not find the function public.upsert_my_cart'), {
        code: 'PGRST202',
      }),
    );
    useCart.getState().add(LINE);
    await expect(vi.advanceTimersByTimeAsync(1500)).resolves.not.toThrow();
    expect(useCart.getState().lines).toHaveLength(1);
    expect(useCart.getState().serverVersion).toBe(0);
  });

  it('mirrors an emptied basket, so the other device stops offering it', async () => {
    useCart.setState({
      restaurantId: 'r1',
      restaurantName: 'Test',
      lines: [{ lineId: 'l1', ...LINE }],
      serverVersion: 0,
    });
    h.calls.length = 0;
    useCart.getState().remove('l1');
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.calls).toContain('cart.upsert');
    expect(useCart.getState().lines).toEqual([]);
  });

  it('waits for an in-flight upsert before clearing, so the old write cannot recreate the cart', async () => {
    const { db } = await import('../data');
    let finishUpsert!: (value: typeof h.upsertResult) => void;
    const pendingUpsert = new Promise<typeof h.upsertResult>((resolve) => {
      finishUpsert = resolve;
    });
    (db.cart.upsert as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      h.calls.push('cart.upsert.pending');
      return pendingUpsert;
    });

    useCart.getState().add(LINE);
    await vi.advanceTimersByTimeAsync(1500);
    const clearing = useCart.getState().clearEverywhere();

    expect(h.calls).not.toContain('cart.clear');
    finishUpsert({ ok: true, version: 9, updatedAt: '', expiresAt: '' });
    await clearing;

    expect(h.calls.indexOf('cart.upsert.pending')).toBeLessThan(h.calls.indexOf('cart.clear'));
    expect(useCart.getState().serverVersion).toBe(0);
    expect(useCart.getState().lines).toEqual([]);
  });

  it('adoptPrepared replaces the basket and records the version', () => {
    useCart.getState().adoptPrepared({
      restaurantId: 'r9',
      restaurantName: 'Adopted',
      lines: [{ lineId: 'old-id', ...LINE, itemId: 'i9' }],
      version: 12,
    });
    const s = useCart.getState();
    expect(s.restaurantId).toBe('r9');
    expect(s.serverVersion).toBe(12);
    expect(s.lines).toHaveLength(1);
    // Fresh lineId, like loadFromOrder — a reused id collides on quantity edits.
    expect(s.lines[0]?.lineId).not.toBe('old-id');
  });
});

describe('durable checkout identity', () => {
  it('recovers the same key after an app restart, then creates a new one for an intentional reorder', async () => {
    useCart.getState().clear();
    useCart.getState().add(LINE);
    const cart = useCart.getState();
    const key = await cart.reserveCheckoutKey(cart.lines);
    useCart.setState({ lines: [], restaurantId: null, restaurantName: null, checkoutKey: null, hydrated: false });
    await useCart.getState().hydrate();
    const restored = useCart.getState();
    expect(await restored.reserveCheckoutKey(restored.lines)).toBe(key);
    restored.loadFromOrder({ restaurantId: 'r1', restaurantName: 'Test', lines: restored.lines });
    const reordered = useCart.getState();
    expect(await reordered.reserveCheckoutKey(reordered.lines)).not.toBe(key);
  });

  it('refuses to send an order if the recovery key could not be saved', async () => {
    const storage = (await import('@react-native-async-storage/async-storage')).default;
    useCart.getState().clear();
    useCart.getState().add(LINE);
    const cart = useCart.getState();
    await cart.reserveCheckoutKey(cart.lines);
    vi.mocked(storage.setItem).mockRejectedValueOnce(new Error('disk full'));
    await expect(cart.reserveCheckoutKey(cart.lines)).rejects.toThrow('disk full');
  });
});

it('keeps two extra portions on one meal separate from one extra on each of two meals', () => {
  useCart.setState({ restaurantId: null, restaurantName: null, lines: [] });
  const cheese = { modifierId: 'extras', modifierName: 'Extras', optionId: 'cheese', optionName: 'Cheese', priceDeltaEgp: 15 };
  const meal = { ...LINE, name: 'Lunch', basePriceEgp: 100 };
  useCart.getState().add({ ...meal, quantity: 1, modifierChoices: [{ ...cheese, optionName: '2 × Cheese',
    catalogOptionName: 'Cheese', unitPriceDeltaEgp: 15, quantity: 2, priceDeltaEgp: 30 }] });
  useCart.getState().add({ ...meal, quantity: 1, modifierChoices: [cheese] });
  useCart.getState().add({ ...meal, quantity: 1, modifierChoices: [cheese] });
  expect(useCart.getState().lines.map(line => [line.quantity, line.modifierChoices[0].quantity ?? 1])).toEqual([[1,2],[2,1]]);
  expect(useCart.getState().subtotal()).toBe(360);
});

describe('reconciling a pending checkout', () => {
  const snapshot = (address = 'hotel', total = 100) => {
    const { lines, kitchenNotes, aggregateAllergens } = useCart.getState();
    return checkoutSnapshot(address, total, JSON.stringify([lines, kitchenNotes, aggregateAllergens, 'room 512']));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    useCart.getState().clear();
    h.calls.length = 0;
    useCart.getState().add({ ...LINE, basePriceEgp: 100 });
  });

  it('recovers a lost receipt after restart and preserves the changed same-store basket and address', async () => {
    const original = useCart.getState();
    const submitted = await snapshot();
    expect(submitted?.fingerprint).toHaveLength(64);
    const key = await original.reserveCheckoutKey(original.lines, submitted);
    expect(store[STORAGE_KEY]).not.toContain('room 512');
    const lookup = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('first-order');
    expect((await lookupCheckoutReceipt(lookup)).status).toBe('unknown');
    original.setQuantity(original.lines[0].lineId, 2);
    original.add({ ...LINE, basePriceEgp: 100, quantity: 2 });
    const { waitForLocalCartWrites } = await import('./cart');
    await waitForLocalCartWrites();
    useCart.setState({ lines: [], checkoutKey: null, checkoutSnapshot: null });
    await useCart.getState().hydrate();
    const edited = useCart.getState();
    expect(edited.checkoutKey).toBe(key);
    expect(edited.checkoutSnapshot).toEqual(submitted);
    expect(edited.subtotal()).toBe(400);
    expect(await lookupCheckoutReceipt(lookup)).toEqual({ status: 'found', id: 'first-order' });
    const next = await snapshot('beach', 400);
    expect(edited.resolveCheckout(key, next)).toBe('preserved');
    await waitForLocalCartWrites();
    expect(JSON.parse(store[STORAGE_KEY])).toMatchObject({ checkoutKey: null, checkoutSnapshot: null, lines: [{ quantity: 4 }] });
    expect(h.calls).not.toContain('cart.clear');
    const newKey = await edited.reserveCheckoutKey(edited.lines, next);
    expect(newKey).not.toBe(key);
    expect(edited.resolveCheckout(key, submitted)).toBe('obsolete');
    expect(useCart.getState().checkoutKey).toBe(newKey);
  });

  it.each(['address', 'instructions', 'same-price item', 'total'])('keeps an edit to %s', async change => {
    const cart = useCart.getState();
    const key = await cart.reserveCheckoutKey(cart.lines, await snapshot());
    if (change === 'instructions') cart.setKitchenDraft(cart.lines, { kitchenNotes: 'no salt' });
    if (change === 'same-price item') cart.updateLine(cart.lines[0].lineId, { name: 'Y', modifierChoices: [], quantity: 1 });
    const current = await snapshot(change === 'address' ? 'street' : 'hotel', change === 'total' ? 110 : 100);
    expect(cart.resolveCheckout(key, current)).toBe('preserved');
    expect(useCart.getState().lines).toHaveLength(1);
  });

  it('uses the same key after a negative lookup and conservatively handles a late receipt', async () => {
    const first = useCart.getState();
    const key = await first.reserveCheckoutKey(first.lines, await snapshot());
    first.setQuantity(first.lines[0].lineId, 3);
    expect(await lookupCheckoutReceipt(async () => null)).toEqual({ status: 'missing' });
    const edited = useCart.getState();
    const next = await snapshot('hotel', 300);
    expect(await edited.reserveCheckoutKey(edited.lines, next)).toBe(key);
    expect(edited.resolveCheckout(key, next)).toBe('preserved');
    expect(useCart.getState().subtotal()).toBe(300);
  });

  it('only retires a matching basket, preserving drafts with no legacy fingerprint', async () => {
    const cart = useCart.getState();
    const known = await snapshot();
    const old = await cart.reserveCheckoutKey(cart.lines);
    expect(cart.resolveCheckout(old, known)).toBe('preserved');
    const key = await cart.reserveCheckoutKey(cart.lines, known);
    expect(cart.resolveCheckout(key, await snapshot())).toBe('cleared');
    expect(useCart.getState().lines).toEqual([]);
  });
});

describe('cart line limits', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCart.getState().clear();
    h.calls.length = 0;
  });

  it('supports 98 + 1, rejects another unit atomically and keeps distinct customizations separate', () => {
    const cart = useCart.getState();
    expect(cart.add({ ...LINE, quantity: 98 })).toBe(true);
    expect(cart.add(LINE)).toBe(true);
    const full = useCart.getState().lines;
    expect(wouldExceedLineQuantity(full, LINE)).toBe(true);
    expect(cart.add(LINE)).toBe(false);
    cart.setQuantity(full[0].lineId, 100);
    cart.updateLine(full[0].lineId, { quantity: 120, modifierChoices: [] });
    expect(useCart.getState().lines).toBe(full);
    expect(cart.add({ ...LINE, notes: 'separate' })).toBe(true);
    expect(useCart.getState().lines.map(l => l.quantity)).toEqual([99, 1]);
  });

  it('blocks oversized and non-integral additions, including repeated 20-unit merges', () => {
    const cart = useCart.getState();
    for (const quantity of [0, -1, 1.5, NaN, 100, 120]) expect(cart.add({ ...LINE, quantity })).toBe(false);
    for (let i = 0; i < 6; i++) expect(cart.add({ ...LINE, quantity: 20 })).toBe(i < 4);
    expect(cart.count()).toBe(80);
  });

  it('retains a legacy 120-unit line for correction and blocks sync and checkout until corrected', async () => {
    const { waitForLocalCartWrites } = await import('./cart');
    await waitForLocalCartWrites();
    store[STORAGE_KEY] = JSON.stringify({ restaurantId: 'r1', lines: [{ ...LINE, lineId: 'legacy', quantity: 120 }] });
    await useCart.getState().hydrate();
    const cart = useCart.getState();
    expect(cart.count()).toBe(120);
    cart.syncToServer();
    await vi.advanceTimersByTimeAsync(1300);
    expect(h.calls).not.toContain('cart.upsert');
    await expect(cart.reserveCheckoutKey(cart.lines)).rejects.toThrow('INVALID_QTY');
    cart.setQuantity('legacy', 99);
    expect(cart.count()).toBe(99);
    await vi.advanceTimersByTimeAsync(1300);
    expect(h.calls).toContain('cart.upsert');
  });
});

describe('basket-scoped kitchen briefing', () => {
  const receipt = { restaurantId: 'r1', restaurantName: 'Kitchen', lines: [{ ...LINE, lineId: 'old' }],
    kitchenNotes: 'صلصة منفصلة', aggregateAllergens: ['sesame', 'dairy'] as const };
  const rebuild = () => useCart.getState().loadFromOrder({ ...receipt, aggregateAllergens: [...receipt.aggregateAllergens] });

  beforeEach(() => {
    vi.useFakeTimers();
    useCart.getState().clear();
  });

  it('restores reviewed notes and warnings after restart while preserving the submission identity', async () => {
    rebuild();
    const basket = useCart.getState();
    const key = await basket.reserveCheckoutKey(basket.lines);
    basket.setKitchenDraft(basket.lines, { kitchenNotes: 'في علبة منفصلة', aggregateAllergens: ['sesame'] });
    const { waitForLocalCartWrites } = await import('./cart');
    await waitForLocalCartWrites();
    useCart.setState({ lines: [], kitchenNotes: '', aggregateAllergens: [], checkoutKey: null });
    await useCart.getState().hydrate();
    const restored = useCart.getState();
    expect(restored).toMatchObject({ kitchenNotes: 'في علبة منفصلة', aggregateAllergens: ['sesame'], allergyReviewRequired: false, checkoutKey: key });
    restored.setQuantity(restored.lines[0].lineId, 2);
    expect(await useCart.getState().reserveCheckoutKey(useCart.getState().lines)).toBe(key);
    await vi.advanceTimersByTimeAsync(1300);
    const { db } = await import('../data');
    expect(db.cart.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ kitchenNotes: 'في علبة منفصلة', aggregateAllergens: ['sesame'] }));
  });

  it('requires current, explicit consent before replacing a different restaurant basket', () => {
    rebuild();
    const old = useCart.getState();
    const other = { ...LINE, restaurantId: 'other' };
    expect(old.add(other)).toBe(false);
    expect(useCart.getState().lines).toBe(old.lines);
    old.setKitchenDraft(old.lines, { kitchenNotes: 'new note' });
    expect(old.add(other, old)).toBe(false);
    const approved = useCart.getState();
    expect(approved.kitchenNotes).toBe('new note');
    approved.setServerVersion(8);
    expect(approved.add(other, approved)).toBe(true);
    expect(useCart.getState()).toMatchObject({ restaurantId: 'other', kitchenNotes: '', aggregateAllergens: [] });
  });

  it('rejects a stale edit or delayed disk read after switching venue, replacing a same-venue basket or emptying it', async () => {
    rebuild();
    const old = useCart.getState();
    const storage = (await import('@react-native-async-storage/async-storage')).default;
    let resolveRead!: (raw: string) => void;
    vi.mocked(storage.getItem).mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
    const reading = old.hydrate();
    old.add({ ...LINE, restaurantId: 'other' }, old);
    resolveRead(JSON.stringify(old));
    await reading;
    old.setKitchenDraft(old.lines, { kitchenNotes: 'late' });
    expect(useCart.getState()).toMatchObject({ restaurantId: 'other', kitchenNotes: '', aggregateAllergens: [] });
    rebuild();
    const found = useCart.getState();
    found.loadFromOrder({ restaurantId: 'r1', restaurantName: 'Kitchen', lines: found.lines });
    found.setKitchenDraft(found.lines, { aggregateAllergens: ['nuts'] });
    expect(useCart.getState()).toMatchObject({ restaurantId: 'r1', kitchenNotes: '', aggregateAllergens: [], allergyReviewRequired: false });
    rebuild();
    useCart.getState().remove(useCart.getState().lines[0].lineId);
    expect(useCart.getState()).toMatchObject({ restaurantId: null, kitchenNotes: '', aggregateAllergens: [] });
  });

  it('keeps unverified remote allergies pending until explicit review and never copies the previous local defaults', async () => {
    rebuild();
    useCart.getState().adoptPrepared({ restaurantId:'r1', restaurantName:'Kitchen', lines:receipt.lines,
      version:4, kitchenNotes:'New kitchen note', allergyReviewRequired:true });
    const restored = useCart.getState();
    expect(restored).toMatchObject({ kitchenNotes:'New kitchen note', aggregateAllergens:[], allergyReviewRequired:true });
    restored.setKitchenDraft(restored.lines, { aggregateAllergens:['nuts'] });
    await vi.advanceTimersByTimeAsync(1300);
    const { db } = await import('../data');
    expect(db.cart.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ aggregateAllergens: undefined }));
    restored.setKitchenDraft(restored.lines, { allergyReviewRequired:false });
    await vi.advanceTimersByTimeAsync(1300);
    expect(db.cart.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ aggregateAllergens:['nuts'] }));
    restored.clear();
    expect(useCart.getState()).toMatchObject({ restaurantId:null, kitchenNotes:'', aggregateAllergens:[], allergyReviewRequired:false });
  });
});

describe('adding from another restaurant', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCart.getState().clear();
  });

  it('leaves the basket alone and asks first when it holds another restaurant\'s lines', () => {
    expect(useCart.getState().add(LINE)).toBe(true);
    const before = useCart.getState();
    expect(useCart.getState().add({ ...LINE, itemId: 'i2', restaurantId: 'r2', restaurantName: 'Other' })).toBe(false);
    const after = useCart.getState();
    expect(after.restaurantId).toBe('r1');
    expect(after.lines).toBe(before.lines);
    expect(after.restaurantName).toBe('Test');
  });

  it('replaces the basket once the customer confirms', () => {
    useCart.getState().add(LINE);
    expect(useCart.getState().add({ ...LINE, itemId: 'i2', restaurantId: 'r2', restaurantName: 'Other' }, useCart.getState())).toBe(true);
    const cart = useCart.getState();
    expect(cart.restaurantId).toBe('r2');
    expect(cart.restaurantName).toBe('Other');
    expect(cart.lines.map(l => l.itemId)).toEqual(['i2']);
  });

  it('needs no confirmation for an empty basket or the same restaurant', () => {
    expect(useCart.getState().add({ ...LINE, restaurantId: 'r2' })).toBe(true);
    expect(useCart.getState().add({ ...LINE, itemId: 'i3', restaurantId: 'r2' })).toBe(true);
    expect(useCart.getState().lines).toHaveLength(2);
  });

  it('wouldReplaceBasket only flags a non-empty basket from a different restaurant', () => {
    expect(wouldReplaceBasket({ restaurantId: null, lines: [] }, 'r1')).toBe(false);
    expect(wouldReplaceBasket({ restaurantId: 'r1', lines: [{ ...LINE, lineId: 'a' }] }, 'r1')).toBe(false);
    expect(wouldReplaceBasket({ restaurantId: 'r1', lines: [{ ...LINE, lineId: 'a' }] }, 'r2')).toBe(true);
  });
});
