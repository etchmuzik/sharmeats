'use client';

import { useState, type FormEvent } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { outstanding, type PaymentState } from '@/lib/settlement';
import type { SettlementStatus } from '@/lib/types';
import { useToast } from '@/app/Toast';

type Props = {
  row: PaymentState & { id: string; status: SettlementStatus };
  kind: 'merchant' | 'driver';
  refresh: () => Promise<void>;
};

export function SettlementAction({ row, kind, refresh }: Props) {
  const remaining = outstanding(row);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  if (remaining === null) return <span className="text-amber-800">{row.accounting_version === 2 ? 'Needs reconciliation' : 'Historical · review only'}</span>;
  if (row.status === 'paid' || remaining === 0) return <span>No balance due</span>;
  const incoming = remaining < 0;
  const direction = incoming ? 'incoming' : 'outgoing';
  const draft = row.status === 'draft';
  const button = 'rounded-lg border border-line px-3 py-1.5 text-xs font-semibold disabled:opacity-50';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || remaining == null) return;
    const data = new FormData(event.currentTarget);
    const amount = Number(data.get('amount'));
    const receipt = String(data.get('receipt') ?? '').trim();
    if (!draft && (!receipt || !Number.isSafeInteger(amount) || amount < 1 || amount > Math.abs(remaining))) {
      toast('Check the receipt and amount against the outstanding balance.', 'error');
      return;
    }
    setBusy(true);
    try {
      const sb = createSupabaseBrowserClient();
      const result = draft
        ? await sb.rpc(kind === 'driver' ? 'finalize_driver_settlement' : 'finalize_settlement', { p_settlement_id: row.id })
        : await sb.rpc('record_settlement_payment', {
            p_kind: kind, p_settlement_id: row.id, p_amount_egp: amount,
            p_direction: direction, p_reference: receipt,
          });
      if (result.error) throw result.error;
      toast(draft ? 'Statement finalized' : 'Receipt recorded. Remaining balance ' + result.data + ' EGP.', 'success');
      setOpen(false);
    } catch {
      toast(draft ? 'Could not confirm approval. Review the refreshed statement.' :
        'Check the receipt and refreshed balance. Use the same reference for any retry.', 'error');
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return <form className="grid min-w-36 gap-2 text-xs" onSubmit={submit}>
    <strong>{incoming ? 'To collect' : 'To pay'} · {Math.abs(remaining).toLocaleString('en-GB')} EGP</strong>
    {draft ? <button className={button} disabled={busy}>Finalize</button> :
      !open ? <button className={button} type="button" onClick={() => setOpen(true)}>Record {incoming ? 'collection' : 'payment'}</button> :
      <>
        <label>Amount {incoming ? 'received' : 'sent'} (EGP)
          <input className="block w-full rounded border p-2" type="number" name="amount" min="1" max={Math.abs(remaining)} step="1" required />
        </label>
        <label>Transfer reference
          <input className="block w-full rounded border p-2" name="receipt" required maxLength={120} />
        </label>
        <span>Record a completed transfer only. This form moves no money.</span>
        <button className={button} disabled={busy}>Save receipt</button>
        <button disabled={busy} type="button" onClick={() => setOpen(false)}>Cancel</button>
      </>}
  </form>;
}
