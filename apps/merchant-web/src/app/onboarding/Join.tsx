'use client';

/**
 * What a signed-in account with no restaurant sees.
 *
 * Most Sharm restaurants are already listed (added by the team, hidden, with no
 * owner). So the first question is "find your restaurant": the owner claims the
 * ready listing and an admin approves it. Only if it is not listed do they fill
 * in the full application (Wizard), which creates a new restaurant.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  type ClaimForm, type ClaimableRestaurant, type MyClaim,
  claimErrorToCopy, claimView, emptyClaimForm, listClaimableRestaurants, loadMyClaim,
  requestRestaurantClaim, validateClaimForm, withdrawRestaurantClaim,
} from '@/lib/claims';
import { MerchantApplication } from '../MerchantShell';
import { Wizard } from './Wizard';

type Step =
  | { name: 'loading' }
  | { name: 'error' }
  | { name: 'start'; claim: MyClaim | null }
  | { name: 'search' }
  | { name: 'details'; restaurant: ClaimableRestaurant }
  | { name: 'pending'; claim: MyClaim }
  | { name: 'new' };

const field = 'w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent';

export function Join({ onLinked }: { onLinked: () => void }) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [step, setStep] = useState<Step>({ name: 'loading' });
  // The parent passes a fresh callback each render; keep the poll stable.
  const linked = useRef(onLinked);
  useEffect(() => { linked.current = onLinked; }, [onLinked]);

  const refresh = useCallback(async () => {
    try {
      const claim = await loadMyClaim(supabase);
      if (claim?.status === 'approved') { linked.current(); return; }
      const view = claimView(claim);
      if (view === 'pending' && claim) setStep({ name: 'pending', claim });
      else setStep({ name: 'start', claim: view === 'rejected' ? claim : null });
    } catch {
      setStep({ name: 'error' });
    }
  }, [supabase]);

  useEffect(() => { void refresh(); }, [refresh]);

  // While a claim waits, check every 30 s so approval opens the dashboard.
  useEffect(() => {
    if (step.name !== 'pending') return;
    const t = setInterval(() => { void refresh(); }, 30_000);
    return () => clearInterval(t);
  }, [step.name, refresh]);

  if (step.name === 'loading') {
    return <MerchantApplication signOut><p className="text-ink2" role="status">Loading…</p></MerchantApplication>;
  }
  if (step.name === 'error') {
    return (
      <MerchantApplication signOut>
        <h1 className="text-2xl font-extrabold text-ink">We couldn&apos;t load your account</h1>
        <button type="button" className="rounded-xl bg-accent px-4 py-3 font-semibold text-white"
          onClick={() => { setStep({ name: 'loading' }); void refresh(); }}>Try again</button>
      </MerchantApplication>
    );
  }
  if (step.name === 'new') return <Wizard onSubmitted={onLinked} />;
  if (step.name === 'pending') return <ClaimPending claim={step.claim} onWithdrawn={() => void refresh()} />;
  if (step.name === 'search') {
    return <ClaimSearch onPick={(r) => setStep({ name: 'details', restaurant: r })}
      onNotListed={() => setStep({ name: 'new' })} />;
  }
  if (step.name === 'details') {
    return <ClaimDetails restaurant={step.restaurant} onBack={() => setStep({ name: 'search' })}
      onSent={() => void refresh()} />;
  }

  const rejected = step.claim;
  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">Is your restaurant already on Sharm Eats?</h1>
      <p className="text-sm text-ink2">
        Many Sharm restaurants already have a listing waiting for their owner. Claim yours and you&apos;ll
        manage the menu, hours and orders yourself.
      </p>
      {rejected && (
        <div className="rounded-xl border border-red bg-redsoft p-4 text-sm" role="alert">
          <p className="font-bold text-red">Your claim for {rejected.restaurant_name} was not approved.</p>
          {rejected.decision_reason && <p className="mt-1">{rejected.decision_reason}</p>}
        </div>
      )}
      <button type="button" className="rounded-xl bg-accent px-4 py-3 font-semibold text-white"
        onClick={() => setStep({ name: 'search' })}>Find my restaurant</button>
      <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink"
        onClick={() => setStep({ name: 'new' })}>My restaurant isn&apos;t listed</button>
    </MerchantApplication>
  );
}

function ClaimSearch({ onPick, onNotListed }: {
  onPick: (r: ClaimableRestaurant) => void;
  onNotListed: () => void;
}) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ClaimableRestaurant[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const rows = await listClaimableRestaurants(supabase, query);
        if (!cancelled) { setResults(rows); setError(null); }
      } catch (e: unknown) {
        if (!cancelled) setError(claimErrorToCopy(e instanceof Error ? e.message : ''));
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [supabase, query]);

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">Find your restaurant</h1>
      <label htmlFor="claim-search" className="text-sm font-medium text-ink2">Restaurant name, street or area</label>
      <input id="claim-search" type="search" className={field} value={query} autoComplete="off"
        placeholder="e.g. Fish Mart" onChange={(e) => setQuery(e.target.value)} />
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
      {results === null && !error && <p className="text-sm text-ink2" role="status">Searching…</p>}
      {results !== null && results.length === 0 && (
        <p className="text-sm text-ink2">No unclaimed restaurant matches that name.</p>
      )}
      {results !== null && results.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Restaurants you can claim">
          {results.map((r) => (
            <li key={r.restaurant_id}>
              <button type="button" onClick={() => onPick(r)}
                className="w-full rounded-xl border border-line p-4 text-start hover:border-accent">
                <span className="block font-bold text-ink">{r.name}</span>
                <span className="block text-sm text-ink2">
                  {[r.zone_name ?? r.zone, r.address, r.cuisine_label].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink"
        onClick={onNotListed}>My restaurant isn&apos;t listed</button>
    </MerchantApplication>
  );
}

function ClaimDetails({ restaurant, onBack, onSent }: {
  restaurant: ClaimableRestaurant;
  onBack: () => void;
  onSent: () => void;
}) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [form, setForm] = useState<ClaimForm>(emptyClaimForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<ClaimForm>) => setForm((f) => ({ ...f, ...patch }));

  async function submit() {
    const problem = validateClaimForm(form);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await requestRestaurantClaim(supabase, restaurant.restaurant_id, form);
      onSent();
    } catch (e: unknown) {
      setError(claimErrorToCopy(e instanceof Error ? e.message : ''));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">Claim {restaurant.name}</h1>
      <p className="text-sm text-ink2">
        {[restaurant.zone_name ?? restaurant.zone, restaurant.address].filter(Boolean).join(' · ')}
      </p>
      <p className="text-sm text-ink2">
        Our team checks every claim with the restaurant before giving access, usually by calling its
        listed number.
      </p>
      <form className="merchant-fields flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        <label htmlFor="claim-name" className="text-sm font-medium text-ink2">Your full name</label>
        <input id="claim-name" className={field} value={form.contactName} autoComplete="name"
          onChange={(e) => set({ contactName: e.target.value })} />
        <label htmlFor="claim-phone" className="text-sm font-medium text-ink2">Your phone (+20…)</label>
        <input id="claim-phone" type="tel" className={field} value={form.contactPhone} autoComplete="tel"
          onChange={(e) => set({ contactPhone: e.target.value })} />
        <fieldset className="flex gap-4 text-sm text-ink2">
          <legend className="mb-1 font-medium">Your role</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="claim-role" checked={form.role === 'owner'} onChange={() => set({ role: 'owner' })} />
            Owner
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="claim-role" checked={form.role === 'manager'} onChange={() => set({ role: 'manager' })} />
            Manager
          </label>
        </fieldset>
        <label htmlFor="claim-note" className="text-sm font-medium text-ink2">Anything that helps us confirm it&apos;s you (optional)</label>
        <textarea id="claim-note" className={field} value={form.note} maxLength={500}
          onChange={(e) => set({ note: e.target.value })} />
        <label className="flex items-start gap-2 text-sm text-ink2">
          <input type="checkbox" checked={form.termsAccepted} onChange={(e) => set({ termsAccepted: e.target.checked })} />
          <span>
            I accept the <a className="font-medium text-accent hover:underline" href="https://sharmeats.online/partner-terms"
              target="_blank" rel="noopener noreferrer">partner terms</a> on behalf of this business.
          </span>
        </label>
        {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
        <div className="flex justify-between gap-3">
          <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink" onClick={onBack}>Back</button>
          <button type="submit" disabled={busy} className="rounded-xl bg-accent px-4 py-3 font-semibold text-white disabled:opacity-50">
            {busy ? 'Sending…' : 'Send claim'}
          </button>
        </div>
      </form>
    </MerchantApplication>
  );
}

function ClaimPending({ claim, onWithdrawn }: { claim: MyClaim; onWithdrawn: () => void }) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function withdraw() {
    if (!window.confirm(`Withdraw your claim for ${claim.restaurant_name}?`)) return;
    setBusy(true);
    setError(null);
    try {
      await withdrawRestaurantClaim(supabase, claim.claim_id);
      onWithdrawn();
    } catch (e: unknown) {
      setError(claimErrorToCopy(e instanceof Error ? e.message : ''));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">Your claim for {claim.restaurant_name} is being checked</h1>
      <p className="text-sm text-ink2">
        Our team will confirm with the restaurant and then open your dashboard. This page updates by
        itself once you&apos;re approved.
      </p>
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
      <button type="button" disabled={busy} onClick={() => void withdraw()}
        className="rounded-xl border border-line px-4 py-3 font-semibold text-ink disabled:opacity-50">
        {busy ? 'Withdrawing…' : 'Withdraw claim'}
      </button>
    </MerchantApplication>
  );
}
