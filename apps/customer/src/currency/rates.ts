/**
 * Server FX rates: fetch, cache, resolve (Package 05 Slice B).
 *
 * The static table in fx.ts had silently been the only rate source since
 * Phase-0 — never updated, labeled "indicative" but with no freshness at all.
 * Mig 182 gives rates a server home with real staleness metadata; this module
 * is the client half:
 *
 *   * revalidation at app start and foreign-currency checkout pulls
 *     `current_fx_rates` and persists it to AsyncStorage;
 *   * the LAST KNOWN server rates hydrate synchronously usable state, so a
 *     plane-mode launch still shows the most recent real rate, honestly dated;
 *   * `resolveRate()` is the ONE lookup the formatters use. It prefers server
 *     rates (fresh or stale-but-labeled) and falls back to the static planning
 *     table only when no server rate has EVER been seen — flagged
 *     `source: 'static'` so the UI can refuse to present it as current.
 *
 * Checkout only shows a conversion for a dated, fresh server rate. Display
 * only: nothing here can influence an EGP charge.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { db } from '../data';
import { readWithDeadline } from '../lib/readWithDeadline';
import type { ServerFxRate } from '../data/types';
import { type Currency, RATES_PER_UNIT_STATIC } from './fx';

const CACHE_KEY = '@sharmeats:fxRates:v1';

/** How long a cached-but-unrefreshed rate stays trusted as "fresh" locally.
 * The server's own stale flag wins when present; this guards the offline case
 * where the cache itself ages without any server contact. */
const LOCAL_TRUST_MS = 48 * 60 * 60 * 1000;

export interface ResolvedRate {
  /** EGP per 1 unit. */
  rate: number;
  /** 'server' (live fetch or cache) or 'static' (Phase-0 planning table). */
  source: 'server' | 'static';
  /** True when the rate must be presented as approximate/dated, never current. */
  stale: boolean;
  /** ISO time the rate became effective; null for the static fallback. */
  effectiveAt: string | null;
}

interface CacheShape {
  fetchedAt: string;
  rates: ServerFxRate[];
}

let snapshot: Map<string, ServerFxRate> = new Map();
let snapshotFetchedAt: number | null = null;
let pending: Promise<void> | undefined;
const listeners = new Set<() => void>();

function apply(rates: ServerFxRate[], fetchedAtMs: number): void {
  const next = new Map<string, ServerFxRate>();
  for (const r of rates) {
    // NaN rates (PostgREST numeric parsing, corrupted cache) never enter the
    // snapshot — resolveRate then falls back rather than rendering NaN.
    // Use the same broad safety bounds as the observation writer in migration 182.
    if (r && Number.isFinite(r.rate) && r.rate >= 0.05 && r.rate <= 500) next.set(r.quoteCurrency, r);
  }
  snapshot = next;
  snapshotFetchedAt = fetchedAtMs;
  for (const notify of listeners) notify();
}

/** Load the last persisted server response. Safe to call before any network. */
export async function hydrateFxRates(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw || snapshotFetchedAt !== null) return; // a network result already won
    const parsed = JSON.parse(raw) as Partial<CacheShape>;
    if (!Array.isArray(parsed.rates)) return;
    const fetchedAt = Date.parse(parsed.fetchedAt ?? '');
    apply(parsed.rates, Number.isFinite(fetchedAt) ? fetchedAt : 0);
  } catch {
    // A corrupt cache degrades to the static fallback; it must never throw
    // into app startup.
  }
}

/** Fetch fresh rates; on failure the existing snapshot (or fallback) stands. */
export function refreshFxRates(): Promise<void> {
  return pending ??= fetchRates().finally(() => { pending = undefined; });
}

async function fetchRates(): Promise<void> {
  try {
    // Release the shared pending request if offline. A late result cannot
    // replace an observation fetched by the next foreground refresh.
    const rates = await readWithDeadline(() => db.fx.currentRates());
    // A successful empty response means the server withdrew all quotes.
    // Unlike a transport failure it must also invalidate our cached rates.
    const now = Date.now();
    apply(rates, now);
    AsyncStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ fetchedAt: new Date(now).toISOString(), rates } satisfies CacheShape),
    ).catch(() => {});
  } catch {
    // Offline: cached quotes expire at the earlier of the server and local
    // deadlines. Deliberately quiet — a conversion hint must
    // never surface a network error.
  }
}

function deadline(rate: ServerFxRate): number {
  const fetched = snapshotFetchedAt;
  if (fetched === null || fetched > Date.now() || rate.stale !== false ||
      typeof rate.staleAfter !== 'string' || typeof rate.effectiveAt !== 'string' ||
      typeof rate.source !== 'string' || !rate.source.trim() || rate.source === 'baseline:static-table') return 0;
  const starts = Date.parse(rate.effectiveAt);
  const ends = Date.parse(rate.staleAfter);
  if (!Number.isFinite(starts) || !Number.isFinite(ends) || starts > fetched) return 0;
  return Math.min(ends, fetched + LOCAL_TRUST_MS);
}

export function resolveRate(currency: Currency): ResolvedRate | null {
  if (currency === 'EGP') return null; // EGP needs no rate, by definition

  const server = snapshot.get(currency);
  if (server) {
    return {
      rate: server.rate,
      source: 'server',
      stale: Date.now() >= deadline(server),
      effectiveAt: server.effectiveAt || null,
    };
  }

  const staticRate = RATES_PER_UNIT_STATIC[currency];
  if (!staticRate) return null;
  // The planning table is ALWAYS stale by definition — it has no effective
  // date and no freshness. It exists so a first launch in a dead zone still
  // shows an order of magnitude, clearly labeled approximate.
  return { rate: staticRate, source: 'static', stale: true, effectiveAt: null };
}

/** While checkout is visible, retire its estimate even when no other UI state changes. */
export function watchCheckoutRate(currency: Currency, notify: () => void): () => void {
  if (currency === 'EGP') return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    clearTimeout(timer);
    const rate = snapshot.get(currency);
    const remaining = rate ? deadline(rate) - Date.now() : 0;
    if (remaining > 0) timer = setTimeout(() => {
      update();
      void refreshFxRates();
    }, remaining);
    notify();
  };
  listeners.add(update);
  update();
  void refreshFxRates();
  return () => {
    clearTimeout(timer);
    listeners.delete(update);
  };
}

/** Keep static, expired and undated estimates out of the payment summary. */
export function resolveCheckoutRate(currency: Currency): ResolvedRate | null {
  const rate = resolveRate(currency);
  if (!rate || rate.source !== 'server' || rate.stale !== false || typeof rate.effectiveAt !== 'string') return null;
  const effectiveAt = Date.parse(rate.effectiveAt);
  return Number.isFinite(effectiveAt) && effectiveAt <= Date.now() ? rate : null;
}

/** Test seam. */
export function __setFxSnapshotForTest(rates: ServerFxRate[], fetchedAtMs: number | null): void {
  apply(rates, fetchedAtMs ?? Date.now());
  snapshotFetchedAt = fetchedAtMs;
}

export function __resetFxSnapshotForTest(): void {
  snapshot = new Map();
  snapshotFetchedAt = null;
}
