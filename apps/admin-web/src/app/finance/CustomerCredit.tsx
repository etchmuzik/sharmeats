'use client';

import { useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { hasErrorMarker, safeDisplayError } from '@/lib/displayError';

type Reason = 'refund' | 'goodwill' | 'adjustment';
type Credit = { id: string; target: string; userId: string; amount: number; reason: Reason; orderId: string | null; note: string | null };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unconfirmed = 'Credit unconfirmed. Retry this same credit to check the receipt.';
const storageError = 'Credit unavailable. Enable browser storage and reload before trying again.';

function restore(key: string): Credit | null | false {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    const saved = JSON.parse(raw) as Credit;
    if (!uuid.test(saved.id) || !uuid.test(saved.userId) || (saved.orderId !== null && !uuid.test(saved.orderId))
      || !Number.isInteger(saved.amount) || saved.amount < 1 || saved.amount > 5000
      || !['goodwill', 'refund', 'adjustment'].includes(saved.reason) || typeof saved.target !== 'string'
      || (saved.note !== null && typeof saved.note !== 'string')) throw new Error('Invalid saved credit');
    return saved;
  } catch { return false; }
}

// Only a fingerprint and the request UUID persist beyond this tab. Keep the
// pending target and internal note in the operator's session until confirmed.
async function decisionKey(operatorId: string, credit: Credit) {
  const details = JSON.stringify([credit.userId, credit.orderId, credit.amount, credit.reason, credit.note]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(details));
  return 'sharmeats:credit:v1:' + operatorId + ':' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
}

export function CustomerCredit({ operatorId }: { operatorId: string }) {
  const sessionKey = 'sharmeats:credit-form:v1:' + operatorId;
  const [saved] = useState(() => restore(sessionKey));
  const unavailable = saved === false;
  const initial = saved || null;
  const [pending, setPending] = useState(initial);
  const [creditTarget, setCreditTarget] = useState(initial?.target ?? '');
  const [creditAmount, setCreditAmount] = useState(initial?.amount.toString() ?? '');
  const [creditReason, setCreditReason] = useState<Reason>(initial?.reason ?? 'goodwill');
  const [creditNote, setCreditNote] = useState(initial?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(unavailable ? storageError : initial ? unconfirmed : '');
  const inFlight = useRef(false);

  async function issueCredit() {
    if (inFlight.current || unavailable) return;
    const target = creditTarget.trim();
    const amount = Number(creditAmount);
    if (!target) return setNotice('Enter an order code or user ID.');
    if (!Number.isInteger(amount) || amount < 1 || amount > 5000) return setNotice('Amount must be 1–5000 EGP.');
    inFlight.current = true;
    setBusy(true);
    setNotice('');
    let submitted = false;
    try {
      const db = createSupabaseBrowserClient();
      const credit: Credit = pending ?? { id: crypto.randomUUID(), target, userId: target.toLowerCase(),
        orderId: null, amount, reason: creditReason, note: creditNote.trim() || null };
      if (!pending && !uuid.test(target)) {
        const { data, error } = await db.from('orders').select('id,user_id').eq('short_code', target.toUpperCase()).maybeSingle();
        if (error) throw error;
        if (!data || !uuid.test(data.user_id) || !uuid.test(data.id)) return setNotice('No matching order with a customer.');
        credit.userId = data.user_id;
        credit.orderId = data.id;
      }
      const key = await decisionKey(operatorId, credit);
      await navigator.locks.request(key, { ifAvailable: true }, async lock => {
        if (!lock) return setNotice('This credit is being checked in another tab.');
        const existing = localStorage.getItem(key);
        if (existing !== null && !uuid.test(existing)) return setNotice(storageError);
        if (pending && existing && pending.id !== existing) return setNotice('Another credit is pending. Check the ledger before continuing.');
        const decision = { ...credit, id: existing ?? credit.id };
        const retry = !!pending || !!existing;
        const prompt = retry ? 'Check and retry the unconfirmed credit' : 'Issue a new credit';
        if (!window.confirm(prompt + ' of ' + amount + ' EGP for ' + target + ' (' + credit.reason + ')?')) {
          if (pending) setNotice(unconfirmed);
          return;
        }
        localStorage.setItem(key, decision.id);
        sessionStorage.setItem(sessionKey, JSON.stringify(decision));
        setPending(decision);
        submitted = true;
        const { data, error } = await db.rpc('admin_issue_credit_once', {
          p_request_id: decision.id, p_operator_id: operatorId, p_user_id: decision.userId,
          p_amount_egp: decision.amount, p_reason: decision.reason, p_order_id: decision.orderId, p_note: decision.note,
        });
        if (error) {
          // An interrupted request may already have committed. Only these explicit
          // validation failures can release a saved decision without a receipt.
          const rejected = { ORDER_CREDIT_LIMIT_EXCEEDED: 'This exceeds the remaining order credit.',
            ORDER_CREDIT_RECIPIENT_MISMATCH: 'The order and customer do not match.',
            USER_NOT_FOUND: 'Customer not found.', INVALID_AMOUNT: 'Check the credit amount.',
            INVALID_REASON: 'Check the credit reason.' };
          if (error.code === '23514' && Object.keys(rejected).some(marker => hasErrorMarker(error, marker))) {
            sessionStorage.removeItem(sessionKey);
            localStorage.removeItem(key);
            setPending(null);
            setNotice(safeDisplayError(error, { known: rejected }));
            return;
          }
          throw error;
        }
        if (data !== decision.id) throw new Error('Missing receipt');
        sessionStorage.removeItem(sessionKey);
        localStorage.removeItem(key);
        setPending(null);
        setCreditTarget('');
        setCreditAmount('');
        setCreditNote('');
        setNotice('Confirmed ' + amount + ' EGP · Receipt ' + data);
      });
    } catch (error) {
      setNotice(safeDisplayError(error, { known: { REQUEST_CHANGED: 'Credit details changed. Check the ledger with the request ID.' },
        fallback: submitted || pending ? unconfirmed : 'Could not prepare the credit. Check your connection and browser storage.' }));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-white p-5">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink2">Issue customer credit</h2>
        <span className="text-xs text-ink3">refund / goodwill / adjustment · max 5,000 EGP per credit</span>
      </div>
      <fieldset disabled={busy || !!pending || unavailable} className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-semibold">
          <span className="mb-1 block text-ink2">Order code or user ID</span>
          <input
            value={creditTarget}
            onChange={(e) => setCreditTarget(e.target.value)}
            placeholder="e.g. SE-4F2K"
            className="w-44 rounded-lg border border-line px-3 py-2"
          />
        </label>
        <label className="text-sm font-semibold">
          <span className="mb-1 block text-ink2">Amount (EGP)</span>
          <input
            type="number"
            min={1}
            max={5000}
            value={creditAmount}
            onChange={(e) => setCreditAmount(e.target.value)}
            className="w-28 rounded-lg border border-line px-3 py-2"
          />
        </label>
        <label className="text-sm font-semibold">
          <span className="mb-1 block text-ink2">Reason</span>
          <select
            value={creditReason}
            onChange={(e) => setCreditReason(e.target.value as 'refund' | 'goodwill' | 'adjustment')}
            className="rounded-lg border border-line px-3 py-2"
          >
            <option value="goodwill">Goodwill</option>
            <option value="refund">Refund</option>
            <option value="adjustment">Adjustment</option>
          </select>
        </label>
        <label className="grow text-sm font-semibold">
          <span className="mb-1 block text-ink2">Note (internal)</span>
          <input
            value={creditNote}
            onChange={(e) => setCreditNote(e.target.value)}
            placeholder="e.g. cold delivery, order remade"
            className="w-full rounded-lg border border-line px-3 py-2"
          />
        </label>
      </fieldset>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button onClick={issueCredit} disabled={busy || unavailable}
          className="rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
          {busy ? 'Checking the credit…' : pending ? 'Retry same credit' : 'Issue credit'}
        </button>
        <span role="status" className="break-all text-sm">{busy ? 'Checking the credit…' : notice}</span>
        {pending && <span className="break-all text-xs">Request {pending.id}</span>}
      </div>
    </section>
  );
}
