'use client';

import { useState, type FormEvent } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

interface Props {
  restaurantId: string;
  label: string;
  onSaved: () => void | Promise<void>;
}

const input = 'mt-1 block w-full rounded-xl border border-line bg-white px-3 py-2 text-base';

// Reset even uncontrolled fields when switching between identically named sites.
export function PickupPayout(props: Props) {
  return <PayeeForm key={props.restaurantId} {...props} />;
}

function PayeeForm({ restaurantId, label, onSaved }: Props) {
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState<'ready' | 'saving' | 'saved' | 'failed'>('ready');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'saving' || status === 'saved' || !method) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (field: string) => String(data.get(field) ?? '').trim();
    const wallet = method === 'wallet';
    const ending = value(wallet ? 'wallet' : 'iban').replace(/\s/g, '').slice(-4);
    const holder = value('holder');
    if (!window.confirm('Save the company ' + method + ' account ending in ' + ending + ' for ' + holder +
      ' at ' + label + '? This form cannot change it later.')) return;
    setStatus('saving');
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_set_store_pickup_payee', {
        p_restaurant_id: restaurantId, p_holder: holder,
        p_wallet: wallet ? value('wallet') : null,
        p_bank_name: wallet ? null : value('bank'), p_iban: wallet ? null : value('iban'),
      });
      if (error) throw error;
    } catch {
      setStatus('failed');
      return;
    }
    form.reset();
    setStatus('saved');
    try { await onSaved(); } catch { /* The save succeeded. A refresh is safe. */ }
  }

  if (status === 'saved') return <p role="status">Company account saved. Refresh the checklist if it still shows as missing.</p>;
  return (
    <details className="rounded-xl border border-line bg-white p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Add company payout details</summary>
      <p className="mt-2 text-ink2">Use the verified Sharm Eats account for {label}. This keeps the store under company ownership and sends no payment.</p>
      <form autoComplete="off" onSubmit={submit}>
        <fieldset disabled={status === 'saving'} className="mt-3 grid gap-3">
          <label>Company account holder<input name="holder" required minLength={2} maxLength={120} className={input} /></label>
          <label>Payout method
            <select required className={input} value={method} onChange={e => setMethod(e.target.value)}>
              <option value="">Choose a method</option>
              <option value="wallet">Mobile wallet</option>
              <option value="bank">Bank account</option>
            </select>
          </label>
          {method === 'wallet' && <label>Wallet mobile<input required name="wallet" type="tel" maxLength={25} className={input} /></label>}
          {method === 'bank' && <>
            <label>Bank name<input required name="bank" minLength={2} maxLength={120} className={input} /></label>
            <label>Egyptian IBAN<input required name="iban" minLength={29} maxLength={42} className={input} /></label>
          </>}
          {status === 'failed' && <p role="alert" className="text-red-700">Could not confirm the save. Refresh the checklist and verify the account details and admin sign-in before retrying.</p>}
          <button type="submit" className="rounded-xl bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">
            {status === 'saving' ? 'Saving…' : 'Save company account'}
          </button>
        </fieldset>
      </form>
    </details>
  );
}
