import type { SupabaseClient } from '@supabase/supabase-js';

export interface DispatchAttempt {
  operatorId: string;
  requestId: string;
  orderId: string;
  shortCode: string;
  driverId: string;
  previousOfferId: string | null;
}

export type OfferResult =
  | { kind: 'receipt'; status: string }
  | { kind: 'missing' | 'unknown' }
  | { kind: 'denied'; error: unknown };

function receipt(data: unknown, attempt: DispatchAttempt): OfferResult {
  if (!Array.isArray(data) || data.length > 1) return { kind: 'unknown' };
  if (!data.length) return { kind: 'missing' };
  const row = data[0];
  if (row?.request_id !== attempt.requestId || row.order_id !== attempt.orderId ||
      row.driver_id !== attempt.driverId || !row.assignment_id || typeof row.status !== 'string') return { kind: 'unknown' };
  return { kind: 'receipt', status: row.status };
}

export async function readOffer(client: SupabaseClient, attempt: DispatchAttempt): Promise<OfferResult> {
  try {
    const { data, error } = await client.rpc('get_dispatch_offer_receipt', { p_request_id: attempt.requestId });
    return error ? { kind: 'unknown' } : receipt(data, attempt);
  } catch { return { kind: 'unknown' }; }
}

export async function sendOffer(client: SupabaseClient, attempt: DispatchAttempt, retry = false): Promise<OfferResult> {
  if (retry) {
    const previous = await readOffer(client, attempt);
    if (previous.kind !== 'missing') return previous;
  }
  let denial: unknown;
  try {
    const { data, error } = await client.rpc('dispatch_offer_driver_once', {
      p_request_id: attempt.requestId, p_order_id: attempt.orderId,
      p_driver_id: attempt.driverId, p_previous_offer_id: attempt.previousOfferId,
    });
    if (!error) {
      const confirmed = receipt(data, attempt);
      if (confirmed.kind === 'receipt') return confirmed;
    } else if (error.code === '23514' || error.code === '42501') {
      denial = error;
    }
  } catch { /* A lost write reply still needs a signed receipt check. */ }
  const result = await readOffer(client, attempt);
  return denial && result.kind === 'missing' ? { kind: 'denied', error: denial } : result;
}

// A single read/write transaction reserves one attempt per operator and ticket across tabs.
function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sharmeats-dispatch-offers', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('attempts', { keyPath: ['operatorId','orderId'] })
        .createIndex('operator', 'operatorId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function access<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('attempts', mode);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Could not save the driver offer'));
      operation(tx.objectStore('attempts'), value => { result = value; });
    });
  } finally { db.close(); }
}

export const dispatchAttempts = {
  list(operatorId: string): Promise<DispatchAttempt[]> {
    return access('readonly', (store, done) => {
      const rows = store.index('operator').getAll(operatorId);
      rows.onsuccess = () => done(rows.result);
    });
  },
  reserve(draft: DispatchAttempt): Promise<DispatchAttempt> {
    return access('readwrite', (store, done) => {
      const existing = store.get([draft.operatorId, draft.orderId]);
      existing.onsuccess = () => {
        if (!existing.result) store.add(draft);
        done(existing.result ?? draft);
      };
    });
  },
  remove(attempt: DispatchAttempt): Promise<void> {
    return access('readwrite', (store, done) => {
      const key = [attempt.operatorId, attempt.orderId];
      const existing = store.get(key);
      existing.onsuccess = () => {
        if (existing.result?.requestId === attempt.requestId) store.delete(key);
        done();
      };
    });
  },
};
