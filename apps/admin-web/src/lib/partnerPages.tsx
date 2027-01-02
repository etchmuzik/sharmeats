'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PartnerApplicant } from './partnerApplicant';
import type { PartnerChecklist } from './onboardingQueue';

const changed = 'sharmeats:partner-queue';
const pageSize = 25; // migrations 350 and 351
function subscribe(notify: () => void) {
  window.addEventListener('popstate', notify);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener('popstate', notify);
    window.removeEventListener(changed, notify);
  };
}

/** Save only page, tab and record IDs. Back from a detail page restores the queue. */
export function usePartnerView() {
  const search = useSyncExternalStore(subscribe, () => window.location.search, () => '');
  const query = new URLSearchParams(search);
  const page = Number(query.get('page'));
  const kind = query.has('restaurant') ? 'restaurant' : query.has('driver') ? 'driver' : null;
  return {
    key: search, kind, id: kind && query.get(kind), tab: query.get('tab'),
    page: Number.isSafeInteger(page) && page > 0 && page <= 2147483647 ? page - 1 : 0,
  };
}

export function changeView(tab: string | null, page = 0, all = false) {
  const url = new URL(window.location.href);
  if (tab) url.searchParams.set('tab', tab); else url.searchParams.delete('tab');
  if (page) url.searchParams.set('page', String(page + 1)); else url.searchParams.delete('page');
  if (all) for (const key of ['restaurant', 'driver']) url.searchParams.delete(key);
  window.history.replaceState(null, '', url);
  window.dispatchEvent(new Event(changed));
}

const button = 'min-h-[44px] rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
export function QueuePages({ total, busy, label }: { total: number; busy: boolean; label: string }) {
  const { tab, page } = usePartnerView();
  const start = page * pageSize;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-2 text-sm text-ink2">
      <span>{total === 0 ? '0 total' : start >= total ? `${total} total · page no longer available` :
        `${start + 1}–${Math.min(start + pageSize, total)} of ${total}`} · oldest waiting first</span>
      {(page > 0 || total > pageSize) && <>
        <button className={button} disabled={busy || !page} onClick={() => changeView(tab, Math.min(page - 1, Math.max(0, Math.ceil(total / pageSize) - 1)))}>Previous</button>
        <button className={button} disabled={busy || start + pageSize >= total} onClick={() => changeView(tab, page + 1)}>Next</button>
      </>}
    </nav>
  );
}

export interface PartnerPage<T> { total: number; items: T[] }
export function checkedPage<T>(data: PartnerPage<T> | null, page: number) {
  if (!data || !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.items)
    || data.items.length !== Math.min(pageSize, Math.max(0, data.total - page * pageSize))) {
    throw new Error('Incomplete queue');
  }
  return data;
}

export interface PartnerReview {
  id: string;
  applicant: PartnerApplicant;
  checklist: PartnerChecklist;
}

/** A mismatched ID or incomplete response must never enable a decision. */
export function verifiedReview(id: string, review?: PartnerReview | null) {
  const check = review?.checklist;
  const who = review?.applicant;
  if (review?.id !== id || !check || !who || !Array.isArray(who.same_name) || typeof who.checked_in_person !== 'boolean'
    || !Number.isSafeInteger(check.priced_items) || !Number.isSafeInteger(check.docs_approved)
    || [check.terms_accepted, check.payout_ready, check.login_ready, check.location_set, check.docs_required].some(v => typeof v !== 'boolean')
    || (check.service && (!Array.isArray(check.required_docs) || !Array.isArray(check.missing_docs)
      || !Array.isArray(check.fee_gaps) || (check.service === 'pharmacy' && typeof check.signed_off !== 'boolean')))) return null;
  return review;
}

type Request<T> = { key: string; state: 'loading' | 'failed' | 'ready'; data?: T };

/** Ignore out-of-order replies, even for A → B → A. Same-page background
 * refreshes can retain photo elements, but never an active decision. */
export function usePartnerPage<T>(key: string, enabled: boolean, read: (fresh: boolean) => Promise<T>) {
  const [result, setResult] = useState<Request<T>>({ key, state: 'loading' });
  const sequence = useRef({ value: 0 });
  const load = useCallback(async (fresh = false) => {
    const request = ++sequence.current.value;
    setResult(old => ({ key, state: 'loading', data: old.key === key ? old.data : undefined }));
    try {
      const data = await read(fresh);
      if (request === sequence.current.value) setResult({ key, state: 'ready', data });
    } catch {
      if (request === sequence.current.value) setResult({ key, state: 'failed' });
    }
  }, [key, read]);
  useEffect(() => {
    const requests = sequence.current;
    if (enabled) void load();
    return () => { requests.value++; };
  }, [enabled, load]);
  const current = enabled && result.key === key;
  return { load, state: current ? result.state : 'loading', data: current ? result.data : undefined };
}
