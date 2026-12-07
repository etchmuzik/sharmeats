/**
 * Drains private.menyo_event_outbox to Menyo, and runs scheduled menu syncs.
 *
 * Called only by the database (trigger nudge + 30 s cron) with the existing
 * x-internal-secret; deploy with --no-verify-jwt. Fails closed: with
 * PUSH_INTERNAL_SECRET unset it refuses everything.
 *
 * Delivery contract (docs/MENYO-INTEGRATION.md §5.3):
 *   2xx                → delivered (Menyo answers 200 for duplicates and for
 *                        events it deliberately skips, e.g. a paused venue)
 *   408, 425, 429, 5xx,
 *   401, network error → retry with backoff (401 = secret mismatch: a config
 *                        problem that a retry survives once fixed)
 *   other 4xx          → dead letter, visible in admin-web → Integrations
 */
import { signatureHeader } from '../_shared/menyo/signature.ts';

export type Outcome = 'delivered' | 'retry' | 'dead';

export function classifyDelivery(status: number | null): Outcome {
  if (status === null) return 'retry';
  if (status >= 200 && status < 300) return 'delivered';
  if (status === 401 || status === 408 || status === 425 || status === 429 || status >= 500) return 'retry';
  return 'dead';
}

export interface OutboxRow {
  id: string;
  payload: unknown;
  attempts: number;
}

export interface DispatchDeps {
  baseUrl: string;
  webhookSecret: string;
  claim: (limit: number) => Promise<OutboxRow[]>;
  complete: (id: string, outcome: Outcome, httpStatus: number | null, error: string | null) => Promise<void>;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  /** Stop claiming new batches after this many ms (edge functions are time-boxed). */
  budgetMs?: number;
  now?: () => number;
}

const BATCH = 25;
const CONCURRENCY = 5;
const TIMEOUT_MS = 8000;

export async function deliverOne(row: OutboxRow, deps: DispatchDeps): Promise<Outcome> {
  const raw = JSON.stringify(row.payload);
  const ts = String(Math.floor((deps.now?.() ?? Date.now()) / 1000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let status: number | null = null;
  let error: string | null = null;
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${deps.baseUrl}/api/partners/sharmeats/v1/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sharmeats-event-id': row.id,
        'x-sharmeats-timestamp': ts,
        'x-sharmeats-signature': await signatureHeader(deps.webhookSecret, ts, raw),
      },
      body: raw,
      signal: controller.signal,
      redirect: 'error',
    });
    status = res.status;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      error = text.slice(0, 300) || `HTTP ${res.status}`;
    } else {
      await res.body?.cancel();
    }
  } catch (err) {
    error = (err as Error)?.name === 'AbortError' ? 'timeout' : `network: ${(err as Error)?.message ?? 'error'}`.slice(0, 300);
  } finally {
    clearTimeout(timer);
  }
  const outcome = classifyDelivery(status);
  await deps.complete(row.id, outcome, status, outcome === 'delivered' ? null : error);
  return outcome;
}

export async function drainOutbox(deps: DispatchDeps): Promise<Record<Outcome, number>> {
  const counts: Record<Outcome, number> = { delivered: 0, retry: 0, dead: 0 };
  const started = deps.now?.() ?? Date.now();
  const budget = deps.budgetMs ?? 40_000;
  while ((deps.now?.() ?? Date.now()) - started < budget) {
    const rows = await deps.claim(BATCH);
    if (rows.length === 0) break;
    for (let i = 0; i < rows.length; i += CONCURRENCY) {
      const outcomes = await Promise.all(rows.slice(i, i + CONCURRENCY).map((row) => deliverOne(row, deps)));
      for (const o of outcomes) counts[o] += 1;
    }
    if (rows.length < BATCH) break;
  }
  return counts;
}
