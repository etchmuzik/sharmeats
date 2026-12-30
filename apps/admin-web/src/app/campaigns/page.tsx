'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { SignOutButton } from '../SignOutButton';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import {
  campaignResult, destinationName, destinations, emptyAudienceReason, excludedCount, exclusions, languages,
  type CampaignResult, type Restaurant,
} from './targeting';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

const accepted = {
  text: 'Accepted by push service',
  tone: 'text-green',
  hint: 'The push service accepted the request. Device receipt and display remain unconfirmed.',
};
const deliveryLabels = {
  provider_accepted: accepted,
  unconfirmed: {
    text: 'Push service response unconfirmed',
    tone: 'text-amber',
    hint: 'The request may have gone through. Do not resend this campaign.',
  },
  partly_accepted: {
    text: 'Partly accepted by push service',
    tone: 'text-amber',
    hint: 'The service accepted some requests. Device delivery is unknown. Do not resend the whole campaign.',
  },
  delivered: accepted, // Historical rows used this name for provider acceptance.
  dispatched: { text: 'Sending…', tone: 'text-amber', hint: 'Waiting for the push service response.' },
  failed: { text: 'Failed', tone: 'text-red', hint: 'The push request failed.' },
  not_attempted: { text: 'Not sent', tone: 'text-ink3', hint: 'No eligible customers or push service unavailable.' },
};

interface Campaign {
  id: string;
  title: string;
  body: string;
  segment: string;
  segment_param: string | null;
  target_locale: string | null;
  destination: string;
  recipients: number;
  created_at: string;
  delivery_status?: keyof typeof deliveryLabels | null;
  suppressed_count?: number | null;
  idempotency_key?: string | null;
}

// Keep warnings readable on touch screens as well as in the recovery toast.
function deliveryWarning(status: Campaign['delivery_status']) {
  return status === 'unconfirmed' || status === 'partly_accepted' ? deliveryLabels[status].hint : null;
}

const segments = [
  { key: 'all', label: 'All customers' },
  { key: 'lapsed', label: 'No order in the last N days' },
  { key: 'never_ordered', label: 'Signed up, never ordered' },
  { key: 'zone', label: 'By delivery zone' },
];

const initial = { title: '', body: '', segment: 'all', param: '', locale: '', destination: '/' };
const field = 'w-full min-w-0 rounded-lg border border-line bg-white px-3 py-2 text-base font-normal text-ink disabled:opacity-60';
const label = 'block min-w-0 space-y-1 text-sm font-semibold text-ink2';
const errors = {
  INVALID_DESTINATION: 'Choose an active restaurant or another destination, then preview again.',
  INVALID_SEGMENT: 'Check the audience, zone and language.',
  INVALID_DAYS: 'Enter a whole number of days from 1 to 3,650.',
  INVALID_CAMPAIGN_COPY: 'Add a title of up to 80 characters and a message of up to 180 characters.',
};

function Breakdown({ audience }: { audience: CampaignResult }) {
  const reason = emptyAudienceReason(audience);
  return (
    <div role="status" className="rounded-xl border border-line bg-bg p-4 text-sm">
      <div className="font-bold text-ink">
        {audience.segment_size === 0
          ? 'No customers match this audience.'
          : `${audience.recipients} of ${audience.segment_size} ${audience.segment_size === 1 ? 'customer' : 'customers'} eligible`}
      </div>
      {reason && <p className="mt-1 text-ink2">{reason}</p>}
      <dl className="my-3 grid gap-x-6 gap-y-1 text-ink2 sm:grid-cols-2">
        {exclusions.map(([key, description]) => (
          <div key={key} className="flex items-baseline justify-between gap-3">
            <dt>{description}</dt>
            <dd className="font-semibold tabular-nums text-ink">{audience[key]}</dd>
          </div>
        ))}
      </dl>
      {reason && audience.suppressed_no_token > 0 && (
        <details className="mb-3 text-ink2">
          <summary className="cursor-pointer font-semibold">Which devices qualify?</summary>
          <p className="mt-1">
            A valid notification registration must belong to the same account that opted in.
            For a restaurant link, that customer must also be able to view the restaurant.
            Driver and restaurant apps cannot receive customer offers. Older registrations without an app label
            can still qualify for customers with no driver or restaurant staff profile and no registered
            driver or restaurant app.
          </p>
        </details>
      )}
      <p className="text-xs text-ink3">
        {audience.dry_run && audience.recipients > 0
          ? 'Preview only. Eligibility is checked again when you send.'
          : audience.dry_run ? 'Preview only. No push was queued.' : 'No push was queued.'}
      </p>
    </div>
  );
}

export default function CampaignsPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [draft, setDraft] = useState(initial);
  const { title, body, segment, param, locale, destination } = draft;
  const [pending, setPending] = useState<'preview' | 'send' | null>(null);
  const [audience, setAudience] = useState<CampaignResult | null>(null);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [restaurantError, setRestaurantError] = useState(false);
  const [history, setHistory] = useState<Campaign[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const inFlight = useRef(false);
  const draftVersion = useRef(0);
  const historyVersion = useRef(0);
  // An ambiguous send can be retried with its original key, even after editing
  // and reverting the draft. Different copy or targeting always gets a new key.
  const attempts = useRef(new Map<string, string>());
  const update = (change: Partial<typeof draft>) => {
    draftVersion.current++;
    setAudience(null);
    setDraft(prev => ({ ...prev, ...change }));
  };
  const loadHistory = useCallback(async (): Promise<Campaign[] | null> => {
    const version = ++historyVersion.current;
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('recent_push_campaigns', { p_limit: 20 });
      if (error) throw error;
      const recent = (data ?? []) as Campaign[];
      if (version === historyVersion.current) {
        setHistory(recent);
        setHistoryError(false);
      }
      return recent;
    } catch {
      if (version === historyVersion.current) setHistoryError(true);
      return null;
    }
  }, []);

  const loadRestaurants = useCallback(async () => {
    try {
      const { data, error } = await createSupabaseBrowserClient().from('restaurants')
        .select('id, name').eq('is_active', true).order('name');
      if (error) throw error;
      setRestaurants((data ?? []) as Restaurant[]);
      setRestaurantError(false);
    } catch {
      setRestaurantError(true);
    }
  }, []);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (cancelled) return;
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase.from('users').select('role, display_name').eq('id', session.user.id).single();
      if (cancelled) return;
      if (me?.role !== 'admin') {
        setPhase({ state: 'unauthorized' });
        return;
      }
      setPhase({ state: 'ready', displayName: me.display_name ?? 'Admin' });
      void loadHistory();
      void loadRestaurants();
    })().catch(() => {
      if (!cancelled) setPhase({ state: 'unauthorized' });
    });
    const invalidateDraft = () => { draftVersion.current++; };
    const invalidate = () => {
      if (document.visibilityState !== 'hidden') return;
      invalidateDraft();
      setAudience(null);
    };
    document.addEventListener('visibilitychange', invalidate);
    return () => {
      cancelled = true;
      invalidateDraft();
      document.removeEventListener('visibilitychange', invalidate);
    };
  }, [router, loadHistory, loadRestaurants]);

  const canSend = !!(title.trim() && body.trim() && (!audience || audience.recipients > 0));
  const run = async (preview: boolean) => {
    if (inFlight.current || (!preview && !canSend)) return;
    const days = param.trim() || '30';
    if (segment === 'lapsed' && (!/^\d{1,4}$/.test(days) || Number(days) < 1 || Number(days) > 3650)) {
      toast(errors.INVALID_DAYS, 'error');
      return;
    }
    if (segment === 'zone' && !param.trim()) {
      toast('Enter a delivery zone ID.', 'error');
      return;
    }
    const target = destinationName(destination, restaurants);
    const language = languages.find(l => l.value === locale)?.label;
    if (!target || !language) {
      toast(!target ? errors.INVALID_DESTINATION : errors.INVALID_SEGMENT, 'error');
      return;
    }
    const params = {
      p_title: title.trim() || 'preview',
      p_body: body.trim() || 'preview',
      p_segment: segment,
      p_segment_param: segment === 'lapsed' ? days : segment === 'zone' ? param.trim() : null,
      p_locale: locale || null,
      p_destination: destination,
    };
    const signature = JSON.stringify(params);
    const version = draftVersion.current;
    inFlight.current = true;
    let key: string | null = null;
    try {
      const supabase = createSupabaseBrowserClient();
      let reach = audience;
      if (preview || !reach?.dry_run) {
        setPending('preview');
        setAudience(null);
        // Bound the read-only preview, including the initial check on Send.
        // A late preview must never reach confirmation or replace a retry.
        const check = supabase.rpc('send_push_campaign', {
          ...params, p_dry_run: true, p_idempotency_key: null,
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), 15_000);
        });
        const response = await Promise.race([check, deadline]).finally(() => clearTimeout(timer));
        if (version !== draftVersion.current) return;
        if (response === null) {
          toast('Audience preview timed out. No push was queued. Try previewing again.', 'error');
          return;
        }
        const { data, error } = response;
        if (error) throw error;
        reach = campaignResult(data, true);
        setAudience(reach);
      }
      if (preview || !reach.recipients || version !== draftVersion.current) return;
      const group = segments.find(s => s.key === segment)?.label;
      if (!window.confirm(
        `Send “${params.p_title}” now?\n\n${group}${params.p_segment_param ? ' · ' + params.p_segment_param : ''} · ${language}\n${reach.recipients} eligible in the preview · Opens ${target}\n\nEligibility may change. This cannot be undone.`
      )) return;

      setPending('send');
      setAudience(null);
      key = attempts.current.get(signature) ?? crypto.randomUUID();
      attempts.current.set(signature, key);
      const { data, error } = await supabase.rpc('send_push_campaign', {
        ...params, p_dry_run: false, p_idempotency_key: key,
      });
      if (error) throw error;
      const result = campaignResult(data, false);
      attempts.current.delete(signature);
      if (result.recipients === 0) {
        if (excludedCount(result) === result.segment_size) {
          setAudience(result);
          toast('No customers are eligible now. Your draft is saved on this page.', 'info');
        } else {
          toast('Nothing was queued. Check the push service configuration before trying again.', 'error');
        }
      } else {
        toast(`Queued for ${result.recipients} of ${result.segment_size} customers. Check recent campaigns for status.`, 'success');
        setDraft(initial);
      }
      await loadHistory();
    } catch (error) {
      // A dropped response can follow a committed send. Reconcile against
      // the admin history without ever reissuing the send automatically.
      const confirmed = key && (await loadHistory())?.find(c => c.idempotency_key === key);
      if (confirmed) {
        attempts.current.delete(signature);
        const unsent = confirmed.delivery_status === 'not_attempted' || confirmed.delivery_status === 'failed';
        if (!unsent) setDraft(initial);
        const status = confirmed.delivery_status && deliveryLabels[confirmed.delivery_status];
        const warning = deliveryWarning(confirmed.delivery_status);
        toast(warning ? `${status?.text}. ${warning}` : `Campaign recorded. ${status?.text ?? 'Check recent campaigns for status.'}`,
          unsent ? 'error' : 'info');
      } else {
        toast(safeDisplayError(error, {
          known: errors,
          fallback: !key ? 'Could not preview the audience. Try again.' :
            'Send status unknown. Check recent campaigns. Retrying this exact draft here reuses the original request.',
        }), 'error');
      }
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  };

  if (phase.state === 'loading') return <main className="min-h-screen bg-bg p-6"><Skeleton className="h-40 w-full" /></main>;
  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Admin only</h1>
          <p className="mt-2 text-ink2">Push campaigns require an admin account.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold">Back to dispatch</Link>
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <h1 className="text-lg font-extrabold">Campaigns</h1>
          <div className="text-xs text-ink3">Push notifications · {phase.displayName}</div>
        </div>
      </header>
      <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
        <section className="space-y-4 rounded-2xl border border-line bg-white p-5">
          <fieldset disabled={pending !== null} className="min-w-0 space-y-4">
            <label className={label}>
              <span>Title</span>
              <input className={field} value={title} onChange={e => update({ title: e.target.value })}
                dir="auto" maxLength={80} placeholder="Craving koshary?" />
            </label>
            <label className={label}>
              <span>Message</span>
              <textarea className={field} value={body} onChange={e => update({ body: e.target.value })}
                dir="auto" maxLength={180} rows={3} placeholder="Write the notification customers will see." />
            </label>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className={label}>
                <span>Audience</span>
                <select className={field} value={segment} onChange={e => update({ segment: e.target.value, param: '' })}>
                  {segments.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </label>
              <label className={label}>
                <span>Customer language</span>
                <select className={field} value={locale} onChange={e => update({ locale: e.target.value })}>
                  {languages.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
              </label>
              {(segment === 'lapsed' || segment === 'zone') && (
                <label className={label}>
                  <span>{segment === 'zone' ? 'Zone ID' : 'Days since last order'}</span>
                  <input className={field} value={param} onChange={e => update({ param: e.target.value })}
                    inputMode={segment === 'lapsed' ? 'numeric' : 'text'} placeholder={segment === 'lapsed' ? '30' : 'naama'} />
                </label>
              )}
              <label className={label}>
                <span>Open on tap</span>
                <select className={field} value={destination} onChange={e => update({ destination: e.target.value })}>
                  {destinations.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
                  {restaurants.length > 0 && <optgroup label="Active restaurants">
                    {restaurants.map(r => <option key={r.id} value={'/restaurant/' + r.id}>{r.name}</option>)}
                  </optgroup>}
                </select>
              </label>
            </div>
            {restaurantError && <p role="alert" className="text-sm text-red">
              Could not load active restaurants. <button className="underline" onClick={loadRestaurants}>Try again</button>
            </p>}
            <p className="text-xs text-ink3">
              Customers receive the text as written. The language filter selects customers without translating your message.
            </p>
          </fieldset>

          {audience && <Breakdown audience={audience} />}
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => void run(true)} disabled={!!pending}
              className="rounded-lg border border-line px-4 py-2.5 text-sm font-bold text-ink2 disabled:opacity-50">
              {pending === 'preview' ? 'Checking audience…' : 'Preview audience'}
            </button>
            <button onClick={() => void run(false)} disabled={!!pending || !canSend}
              className="rounded-lg bg-accent px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">
              {pending === 'send' ? 'Sending…' : 'Send push'}
            </button>
          </div>
          <p className="text-xs text-ink3">Only customers who opted in to promotions qualify. You’ll confirm the audience before sending.</p>
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-ink2">Recent campaigns</h2>
            <button className="text-sm font-semibold text-sea" disabled={!!pending} onClick={() => void loadHistory()}>Refresh</button>
          </div>
          {historyError && <p role="alert" className="mb-3 text-sm text-red">Could not refresh campaign history.</p>}
          {history?.length === 0 && !historyError && <p className="text-sm text-ink3">No campaigns recorded yet.</p>}
          <div className="space-y-2">
            {history?.map(c => {
              const status = c.delivery_status && deliveryLabels[c.delivery_status];
              const warning = deliveryWarning(c.delivery_status);
              return (
                <article key={c.id} className="grid min-w-0 gap-3 rounded-xl border border-line bg-white p-4 sm:grid-cols-[1fr_auto]">
                  <div className="min-w-0 break-words">
                    <h3 dir="auto" className="font-bold">{c.title}</h3>
                    <p dir="auto" className="text-sm text-ink2">{c.body}</p>
                    <p className="mt-2 text-xs text-ink3">
                      {segments.find(s => s.key === c.segment)?.label ?? c.segment}
                      {c.segment_param && ` · ${c.segment_param}`} · {languages.find(l => l.value === (c.target_locale ?? ''))?.label}
                      {' · '}{destinationName(c.destination ?? '/', restaurants) ?? 'Restaurant'}
                    </p>
                  </div>
                  <div className="text-xs text-ink3 sm:text-right">
                    {status && <p className={`font-semibold ${status.tone}`} title={status.hint}>{status.text}</p>}
                    {warning && <p className="my-1 max-w-xs text-ink2">{warning}</p>}
                    <p>{c.recipients} eligible · {c.suppressed_count ?? 0} excluded</p>
                    <p>{new Date(c.created_at).toLocaleString()}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
