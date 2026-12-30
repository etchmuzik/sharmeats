/**
 * Server FX resolver (Package 05 Slice B).
 *
 * The property chain worth guarding: server rate > cached server rate (aging
 * to stale) > static planning table (ALWAYS stale) — and a stale anything must
 * say so, because the checkout label switches on that flag.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { formatCurrencyAtRate } from './fx';

const storage = new Map<string, string>();
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn((k: string) => Promise.resolve(storage.get(k) ?? null)),
    setItem: vi.fn((k: string, v: string) => {
      storage.set(k, v);
      return Promise.resolve();
    }),
  },
}));

const currentRates = vi.fn();
vi.mock('../data', () => ({ db: { fx: { currentRates: () => currentRates() } } }));

import {
  hydrateFxRates,
  refreshFxRates,
  resolveRate,
  resolveCheckoutRate,
  watchCheckoutRate,
  __resetFxSnapshotForTest,
  __setFxSnapshotForTest,
} from './rates';

const FRESH_EUR = {
  quoteCurrency: 'EUR',
  rate: 55.12,
  source: 'frankfurter.dev',
  effectiveAt: '2026-07-30T08:00:00.000Z',
  staleAfter: '2026-07-30T09:00:00.000Z',
  stale: false,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-30T08:30:00.000Z'));
  storage.clear();
  currentRates.mockReset();
  __resetFxSnapshotForTest();
});
afterEach(() => { vi.useRealTimers(); });

describe('resolution order', () => {
  it('allows a foreground retry after a hung rate request and ignores the late result', async () => {
    let finish!: (rows: typeof FRESH_EUR[]) => void;
    currentRates.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const stalled = refreshFxRates();
    expect(refreshFxRates()).toBe(stalled);
    await vi.advanceTimersByTimeAsync(15_000);
    await stalled;
    expect(resolveCheckoutRate('EUR')).toBeNull();
    currentRates.mockResolvedValueOnce([{ ...FRESH_EUR, rate: 60 }]);
    await refreshFxRates();
    finish([FRESH_EUR]);
    await vi.runAllTimersAsync();
    expect(currentRates).toHaveBeenCalledTimes(2);
    expect(resolveCheckoutRate('EUR')?.rate).toBe(60);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('EGP never resolves — it needs no rate', () => {
    expect(resolveRate('EGP')).toBeNull();
  });

  it('falls back to the static table, ALWAYS stale, before any server contact', () => {
    const r = resolveRate('EUR');
    expect(r?.source).toBe('static');
    expect(r?.stale).toBe(true);
    expect(r?.effectiveAt).toBeNull();
  });

  it('prefers a fetched server rate, fresh and dated', async () => {
    currentRates.mockResolvedValue([FRESH_EUR]);
    await refreshFxRates();
    const r = resolveRate('EUR');
    expect(r).toEqual({
      rate: 55.12,
      source: 'server',
      stale: false,
      effectiveAt: '2026-07-30T08:00:00.000Z',
    });
  });

  it('a SERVER-stale rate still converts but carries the stale flag', async () => {
    currentRates.mockResolvedValue([{ ...FRESH_EUR, stale: true }]);
    await refreshFxRates();
    expect(resolveRate('EUR')?.stale).toBe(true);
    expect(resolveRate('EUR')?.source).toBe('server');
  });
});

describe('checkout estimates', () => {
  it.each([
    { staleAfter: '' }, { staleAfter: 'invalid' }, { staleAfter: '2026-07-30T08:30:00Z' },
    { source: 'baseline:static-table' }, { source: '' }, { rate: 0.019 }, { rate: 5240 },
  ])('declines an invalid or expired observation %o', patch => {
    __setFxSnapshotForTest([{ ...FRESH_EUR, ...patch }], Date.now());
    expect(resolveCheckoutRate('EUR')).toBeNull();
  });

  it('ignores an old cache entry without a deadline and future cache timestamps', async () => {
    for (const [fetchedAt, staleAfter] of [
      ['2026-07-30T08:30:00Z', undefined],
      ['2026-07-30T08:30:01Z', FRESH_EUR.staleAfter],
    ]) {
      __resetFxSnapshotForTest();
      storage.set('@sharmeats:fxRates:v1', JSON.stringify({
        fetchedAt, rates: [{ ...FRESH_EUR, staleAfter }],
      }));
      await hydrateFxRates();
      expect(resolveCheckoutRate('EUR')).toBeNull();
    }
  });

  it('keeps the original EGP total through every display currency and offline expiry', async () => {
    const currencies = ['EUR', 'USD', 'GBP', 'RUB'] as const;
    const prices = [55.12, 48.2, 61.1, 0.51];
    const amountEgp = 330;
    currentRates.mockResolvedValue(currencies.map((quoteCurrency, i) => ({
      ...FRESH_EUR, quoteCurrency, rate: prices[i],
    })));
    await refreshFxRates();
    __resetFxSnapshotForTest();
    await hydrateFxRates();
    currentRates.mockRejectedValue(new Error('offline'));
    await refreshFxRates();
    for (const currency of currencies) {
      const rate = resolveCheckoutRate(currency)?.rate;
      expect(rate).toBe(prices[currencies.indexOf(currency)]);
      expect(formatCurrencyAtRate(amountEgp, currency, rate!)).toContain((330 / rate!).toFixed(2));
      expect(formatCurrencyAtRate(amountEgp, 'EGP', rate!)).toBe('EGP 330');
    }
    vi.advanceTimersByTime(30 * 60 * 1000);
    for (const currency of currencies) expect(resolveCheckoutRate(currency)).toBeNull();
  });

  it('revalidates a visible estimate at expiry, coalesces requests and cancels on blur', async () => {
    const onChange = vi.fn(() => resolveCheckoutRate('EUR')?.rate);
    currentRates.mockResolvedValueOnce([FRESH_EUR]).mockResolvedValueOnce([{
      ...FRESH_EUR, staleAfter: '2026-07-30T10:00:00Z', rate: 55.13,
    }]);
    const stop = watchCheckoutRate('EUR', onChange);
    await refreshFxRates();
    expect(currentRates).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveLastReturnedWith(55.12);
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(onChange.mock.results.map(r => r.value)).toEqual([undefined, 55.12, undefined, 55.13]);
    stop();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(currentRates).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not request rates for an EGP-only checkout', () => {
    watchCheckoutRate('EGP', vi.fn())();
    expect(currentRates).not.toHaveBeenCalled();
  });

  it('does not revive a stale quote when an offline refresh fails at the deadline', async () => {
    const onChange = vi.fn(() => resolveCheckoutRate('EUR'));
    currentRates.mockResolvedValueOnce([FRESH_EUR]).mockRejectedValueOnce(new Error('offline'));
    const stop = watchCheckoutRate('EUR', onChange);
    await refreshFxRates();
    expect(resolveCheckoutRate('EUR')?.rate).toBe(FRESH_EUR.rate);
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(onChange).toHaveLastReturnedWith(null);
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });

  it('restores an estimate after the next approved observation reaches checkout', async () => {
    currentRates.mockResolvedValueOnce([{ ...FRESH_EUR, stale: true }]);
    await refreshFxRates();
    expect(resolveCheckoutRate('EUR')).toBeNull();
    currentRates.mockResolvedValueOnce([FRESH_EUR]);
    const onChange = vi.fn(() => resolveCheckoutRate('EUR')?.rate);
    const stop = watchCheckoutRate('EUR', onChange);
    await refreshFxRates();
    expect(onChange).toHaveLastReturnedWith(FRESH_EUR.rate);
    stop();
  });

  it('only formats a fresh, dated server quote without affecting the EGP charge', () => {
    expect(resolveCheckoutRate('EUR')).toBeNull();
    __setFxSnapshotForTest([FRESH_EUR], Date.now());
    expect(resolveCheckoutRate('EUR')?.rate).toBe(FRESH_EUR.rate);
    expect(resolveCheckoutRate('EGP')).toBeNull();
    __setFxSnapshotForTest([FRESH_EUR], Date.now() - 72 * 60 * 60 * 1000);
    expect(resolveCheckoutRate('EUR')).toBeNull();
  });

  it.each([{ stale: true }, { effectiveAt: '' }, { effectiveAt: 'unknown' }, { effectiveAt: '2999-01-01' }])(
    'hides unusable server metadata %o', patch => {
      __setFxSnapshotForTest([{ ...FRESH_EUR, ...patch }], Date.now());
      expect(resolveCheckoutRate('EUR')).toBeNull();
    });
});

describe('degradation', () => {
  it('a failed refresh keeps the last-known snapshot serving', async () => {
    currentRates.mockResolvedValue([FRESH_EUR]);
    await refreshFxRates();
    currentRates.mockRejectedValue(new Error('offline'));
    await refreshFxRates(); // must not throw
    expect(resolveRate('EUR')?.rate).toBe(55.12);
  });

  it('a successful empty response revokes cached quotes, including after restart', async () => {
    currentRates.mockResolvedValue([FRESH_EUR]);
    await refreshFxRates();
    currentRates.mockResolvedValue([]);
    await refreshFxRates();
    expect(resolveCheckoutRate('EUR')).toBeNull();
    __resetFxSnapshotForTest();
    await hydrateFxRates();
    expect(resolveCheckoutRate('EUR')).toBeNull();
  });

  it('NaN/zero rates never enter the snapshot (the undefinedNaN class of bug)', async () => {
    currentRates.mockResolvedValue([
      { ...FRESH_EUR, rate: Number.NaN },
      { ...FRESH_EUR, quoteCurrency: 'USD', rate: 0 },
    ]);
    await refreshFxRates();
    expect(resolveRate('EUR')?.source).toBe('static'); // fell through
    expect(resolveRate('USD')?.source).toBe('static');
  });

  it('a cache older than the local trust window resolves stale even if the server said fresh', () => {
    const threeDaysAgo = Date.now() - 3 * 24 * 60 * 60 * 1000;
    __setFxSnapshotForTest([{ ...FRESH_EUR, effectiveAt: new Date(threeDaysAgo).toISOString() }], threeDaysAgo);
    const r = resolveRate('EUR');
    expect(r?.source).toBe('server');
    expect(r?.stale).toBe(true); // the flag was computed at fetch time; time passed
  });
});

describe('persistence round-trip', () => {
  it('hydrate restores the last fetch, including its age', async () => {
    currentRates.mockResolvedValue([FRESH_EUR]);
    await refreshFxRates(); // writes the cache
    __resetFxSnapshotForTest();
    expect(resolveRate('EUR')?.source).toBe('static'); // proof of reset
    await hydrateFxRates();
    expect(resolveRate('EUR')?.source).toBe('server');
    expect(resolveRate('EUR')?.rate).toBe(55.12);
  });

  it('a corrupt cache degrades quietly to the static fallback', async () => {
    storage.set('@sharmeats:fxRates:v1', '{not json');
    await hydrateFxRates(); // must not throw
    expect(resolveRate('EUR')?.source).toBe('static');
  });
});
