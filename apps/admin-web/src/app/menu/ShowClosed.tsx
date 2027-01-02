'use client';

import { useCallback, useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { useToast } from '../Toast';

/** What admin_shown_closed_state answers. */
interface ShownState {
  shown: boolean; note: string | null; blockers: string[]; missing: string[];
  dishes: number; without_photo: number; examples: { name: string; price_egp: number }[];
}

/** The ordinary switch or another page covers these, so the card stays away. */
const NOT_HERE = ['NOT_A_PARTNER_RESTAURANT', 'RESTAURANT_REMOVED', 'ALREADY_VISIBLE', 'ALREADY_APPROVED', 'APPLICATION_REJECTED'];
const WHY_NOT: Record<string, string> = {
  OPENS_BY_ITSELF: 'This restaurant signed up by itself and appears by itself once it is complete.',
  TEST_LISTING: 'This is a test listing, so customers can’t see it.',
  LOCATION_REQUIRED: 'Put it on the map first.',
  MENU_EMPTY: 'Add its dishes with prices first.',
  MENU_GENERATED: 'Some dishes that are switched on came with the June import and are made up. Switch those off and add the real menu first.',
};
const REFUSED: Record<string, string> = {
  ...WHY_NOT,
  MFA_REQUIRED: 'Sign in again with your authenticator code first.',
  NOTE_REQUIRED: 'Write who agreed, in 6 to 160 characters.',
  MENU_CHANGED: 'The menu changed since you opened this page. Check it and try again.',
  ALREADY_VISIBLE: 'Customers already see this restaurant.',
  ALREADY_APPROVED: 'This restaurant is approved. Use Visible in app above.',
};
const MISSING: Record<string, string> = {
  login: 'a login', terms: 'the partner terms', payout: 'payout details', pin: 'the map pin', papers: 'business papers',
};

/** Shows a restaurant we agreed with to customers, closed, before its owner has signed up. */
export function ShowClosed({ restaurantId, name, visible, unsaved, onChanged }: {
  restaurantId: string; name: string; visible: boolean; unsaved: boolean; onChanged: () => void | Promise<void>;
}) {
  const { toast } = useToast();
  const [state, setState] = useState<ShownState | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await createSupabaseBrowserClient().rpc('admin_shown_closed_state', { p_restaurant_id: restaurantId });
    setState(error ? null : data as ShownState | null);
  }, [restaurantId]);
  useEffect(() => { void load(); }, [load, visible]);

  async function change(call: string, args: Record<string, unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    const { error } = await createSupabaseBrowserClient().rpc(call, args);
    if (error) toast(safeDisplayError(error, { fallback: 'Could not confirm the change. Refresh and check before trying again.', known: REFUSED }), 'error');
    else { toast(done, 'success'); setNote(''); await onChanged(); }
    await load();
    setBusy(false);
  }

  if (!state) return null;
  const box = 'space-y-3 rounded-2xl border border-line bg-white p-5 text-sm';

  if (state.shown) {
    const left = state.missing.map((key) => MISSING[key] ?? key);
    return (
      <section aria-label="Shown as closed" className={box}>
        <h2 className="text-base font-bold">Customers see it as closed</h2>
        <p>They can read the menu. Nobody can order until you approve it on Onboarding and the owner opens it.</p>
        <p className="text-ink2">{left.length ? `The owner still has to give: ${left.join(', ')}.` : 'The owner gave everything. Approve it on Onboarding.'}</p>
        {state.note && <p className="text-ink2">Agreed: <bdi>{state.note}</bdi></p>}
        <button type="button" disabled={busy} className="min-h-[44px] rounded-lg border border-line px-4 py-2 font-semibold disabled:opacity-60"
          onClick={() => { if (confirm(`Hide ${name} from customers?`)) void change('admin_hide_partner', { p_restaurant_id: restaurantId }, `${name} is hidden.`); }}>
          Hide from customers
        </button>
      </section>
    );
  }

  if (state.blockers.some((code) => NOT_HERE.includes(code))) return null;
  const why = state.blockers[0];
  return (
    <section aria-label="Show as closed" className={box}>
      <h2 className="text-base font-bold">Show it as closed</h2>
      <p>For a restaurant you agreed with, while its owner signs up. Customers see it as closed and can read the menu. Nobody can order.</p>
      {why ? <p className="font-semibold">{WHY_NOT[why] ?? 'It can’t be shown yet.'}</p> : (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          if (confirm(`Show ${name} to customers as closed, with ${state.dishes} dishes and their prices?`)) {
            void change('admin_show_restaurant_closed', { p_restaurant_id: restaurantId, p_dishes: state.dishes, p_note: note.trim() }, `Customers see ${name} as closed now.`);
          }
        }}>
          <p className="text-ink2">
            Customers will see {state.dishes} dishes{state.without_photo > 0 ? `, ${state.without_photo} without a photo` : ''}. For example:{' '}
            {state.examples.map((dish, i) => <span key={dish.name + i}>{i > 0 && ', '}<bdi>{dish.name}</bdi> {dish.price_egp} EGP</span>)}.
          </p>
          <label className="block">Who agreed, and when
            <input value={note} minLength={6} maxLength={160} onChange={(e) => setNote(e.target.value)} placeholder="Agreed with the owner on 2 January"
              className="mt-1 block min-h-[44px] w-full rounded-lg border border-line bg-white px-3" />
          </label>
          {unsaved && <p className="text-ink2">Save your changes below first.</p>}
          <button type="submit" disabled={busy || unsaved || note.trim().length < 6} className="min-h-[44px] rounded-lg bg-accent px-5 py-2 font-bold text-white disabled:opacity-60">
            {busy ? 'Saving…' : 'Show as closed'}
          </button>
        </form>
      )}
    </section>
  );
}
