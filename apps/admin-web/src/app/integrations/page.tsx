'use client';
/**
 * Integrations → Menyo (mig 267).
 *
 * The ops side of the Menyo Pro partnership: the kill switch, outbox health
 * (order events waiting, retrying or dead-lettered on their way to Menyo),
 * every linked restaurant, and the setup checklist. Admin only; every number
 * comes from admin_menyo_overview(), which re-checks the role.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import { menyoVisible } from '@/lib/features';

interface LinkRow {
  restaurantId: string;
  restaurantName: string;
  menyoLinkId: string;
  menyoPlaceName: string | null;
  menyoPlaceCurrency: string | null;
  status: 'active' | 'paused' | 'revoked';
  ordersEnabled: boolean;
  menuSharingEnabled: boolean;
  autoSync: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  connectedAt: string;
  events24h: number;
  dead: number;
}
interface DeadLetter {
  id: string;
  restaurantName: string;
  eventType: string;
  shortCode: string;
  attempts: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  createdAt: string;
}
interface Overview {
  enabled: boolean;
  links: LinkRow[];
  outbox: { pending: number; retrying: number; dead: number; delivered24h: number; oldestDueAt: string | null };
  deadLetters: DeadLetter[];
}

type Phase = { state: 'loading' } | { state: 'unauthorized' } | { state: 'error' } | { state: 'ready' };

const STATUS_CLASS: Record<LinkRow['status'], string> = {
  active: 'border-green-500 text-green-700',
  paused: 'border-amber-500 text-amber-700',
  revoked: 'border-line text-ink2',
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

const SECRETS = [
  ['MENYO_BASE_URL', 'https://www.menyo.pro (www: the apex redirects, and redirects are refused)', 'menyo-merchant, menyo-dispatch'],
  ['MENYO_API_KEY', 'Menyo admin → SharmEats → Create key (scopes: links:claim, links:read, menu:read)', 'menyo-merchant, menyo-dispatch'],
  ['MENYO_WEBHOOK_SECRET', '32+ random chars; same value as SHARMEATS_WEBHOOK_SECRET on Menyo', 'menyo-dispatch'],
  ['MENYO_INBOUND_SECRET', '32+ random chars; same value as MENYO_SHARMEATS_SIGNING_SECRET on Menyo', 'menyo-inbound'],
] as const;

export default function IntegrationsPage() {
  if (!menyoVisible()) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <h1 className="text-2xl font-extrabold">Integrations</h1>
        <p className="mt-2 text-sm">Menyo is on hold. Its background jobs are switched off and its screens are hidden in this build.</p>
        <Link href="/" className="mt-3 inline-block text-sm font-semibold underline">Back to dispatch</Link>
      </main>
    );
  }
  return <MenyoIntegrations />;
}

function MenyoIntegrations() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [data, setData] = useState<Overview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [attachRestaurant, setAttachRestaurant] = useState('');
  const [attachLink, setAttachLink] = useState('');
  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const { data: overview, error } = await supabase.rpc('admin_menyo_overview');
    if (error) {
      setPhase({ state: error.message?.includes('NOT_AUTHORIZED') ? 'unauthorized' : 'error' });
      return;
    }
    setData(overview as Overview);
    setPhase({ state: 'ready' });
  }, []);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase.from('users').select('role').eq('id', session.user.id).maybeSingle();
      if (cancelled) return;
      if ((me?.role as string | undefined) !== 'admin') {
        setPhase({ state: 'unauthorized' });
        return;
      }
      await load();
    })();
    const id = window.setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [router, load]);

  const setEnabled = async (enabled: boolean) => {
    setBusy('switch');
    const { error } = await createSupabaseBrowserClient().rpc('admin_set_menyo_integration', { p_enabled: enabled });
    setBusy(null);
    setConfirmOff(false);
    if (error) toast(safeDisplayError(error, { fallback: 'Could not change the switch' }), 'error');
    else {
      toast(enabled ? 'Menyo integration is live' : 'Menyo integration switched off', 'success');
      await load();
    }
  };

  const deadLetter = async (id: string, action: 'retry' | 'discard') => {
    setBusy(id);
    const { error } = await createSupabaseBrowserClient().rpc('admin_menyo_dead_letter', { p_id: id, p_action: action });
    setBusy(null);
    if (error) toast(safeDisplayError(error, { fallback: 'Could not update the event' }), 'error');
    else {
      toast(action === 'retry' ? 'Queued for another attempt' : 'Discarded', 'success');
      await load();
    }
  };

  const merchantAction = async (restaurantId: string, action: 'apply' | 'disconnect') => {
    if (action === 'disconnect' && !window.confirm('Disconnect this restaurant from Menyo? Orders stop flowing to its Menyo screens.')) return;
    setBusy(`${action}:${restaurantId}`);
    const { data: result, error } = await createSupabaseBrowserClient().functions.invoke('menyo-merchant', { body: { action, restaurantId } });
    setBusy(null);
    if (error) {
      let message = action === 'apply' ? 'Sync failed' : 'Could not disconnect';
      try {
        const body = await (error as { context?: Response }).context?.json();
        if (typeof body?.error?.message === 'string') message = body.error.message;
      } catch {
        /* keep the fallback */
      }
      toast(message, 'error');
    } else {
      const notified = (result as { menyoNotified?: boolean } | null)?.menyoNotified;
      toast(
        action === 'apply'
          ? 'Menu synced from Menyo'
          : notified === false
            ? 'Disconnected here. Menyo could not be told; ask the venue to disconnect on Menyo too.'
            : 'Disconnected',
        'success',
      );
    }
    await load();
  };

  const attach = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('attach');
    const { error } = await createSupabaseBrowserClient().functions.invoke('menyo-merchant', {
      body: { action: 'attach', restaurantId: attachRestaurant.trim(), linkId: attachLink.trim() },
    });
    setBusy(null);
    if (error) {
      let message = 'Could not attach the link';
      try {
        const body = await (error as { context?: Response }).context?.json();
        if (typeof body?.error?.message === 'string') message = body.error.message;
      } catch {
        /* keep the fallback */
      }
      toast(message, 'error');
      return;
    }
    toast('Menyo link attached', 'success');
    setAttachRestaurant('');
    setAttachLink('');
    await load();
  };

  if (phase.state === 'loading') return <Skeleton />;
  if (phase.state === 'unauthorized') {
    return (
      <main className="p-6">
        <p className="text-sm">Admin account required.</p>
        <Link href="/" className="mt-3 inline-block text-sm font-semibold underline">Back to dispatch</Link>
      </main>
    );
  }
  if (phase.state === 'error' || !data) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <p className="text-sm">Could not load the Menyo integration.</p>
        <button className="mt-3 rounded-lg border px-3 py-1 text-sm font-bold" onClick={() => location.reload()}>Retry</button>
      </main>
    );
  }

  const live = data.links.filter((l) => l.status === 'active').length;
  const backlogOld = data.outbox.oldestDueAt && Date.now() - new Date(data.outbox.oldestDueAt).getTime() > 5 * 60_000;

  return (
    <main className="mx-auto max-w-6xl p-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="inline-flex h-9 w-9 items-center justify-center rounded-[28%] bg-gradient-to-br from-[#3b82f6] to-[#4f46e5] text-lg font-black text-white">M</span>
          <h1 className="text-2xl font-extrabold">Menyo integration</h1>
        </div>
        <label className="flex items-center gap-3 rounded-xl border px-3 py-2 text-sm font-bold">
          <span className={`h-2 w-2 rounded-full ${data.enabled ? 'animate-pulse bg-green-600' : 'bg-red-600'}`} />
          {data.enabled ? 'Live' : 'Off'}
          <button
            type="button"
            role="switch"
            aria-checked={data.enabled}
            aria-label="Menyo integration enabled"
            disabled={busy === 'switch'}
            onClick={() => (data.enabled ? setConfirmOff(true) : void setEnabled(true))}
            className={`relative h-6 w-11 rounded-full transition disabled:opacity-50 ${data.enabled ? 'bg-green-600' : 'bg-line'}`}
          >
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${data.enabled ? 'left-[22px]' : 'left-0.5'}`} />
          </button>
        </label>
      </div>
      <p className="mb-5 max-w-3xl text-sm text-ink2">
        Restaurants that also use Menyo get SharmEats orders on Menyo&apos;s kitchen screens and can accept, reject, prepare and ready
        them from Menyo. They can also import their Menyo menu. SharmEats stays the authority for prices, payment and courier steps.
      </p>

      {confirmOff && (
        <div role="alertdialog" aria-label="Confirm switching off" className="mb-5 rounded-xl border border-red-300 bg-red-50 p-4 text-sm">
          <p className="font-bold text-red-800">Switch off for all {live} live restaurants?</p>
          <p className="mt-1 text-red-800">New order events stop being queued and Menyo kitchen steps are refused. Events already queued wait and deliver when you switch back on.</p>
          <div className="mt-3 flex gap-2">
            <button className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-bold text-white" disabled={busy === 'switch'} onClick={() => void setEnabled(false)}>Switch off</button>
            <button className="rounded-lg border px-3 py-1.5 text-xs font-bold" onClick={() => setConfirmOff(false)}>Keep live</button>
          </div>
        </div>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {[
          { label: 'Live restaurants', value: live },
          { label: 'Delivered (24h)', value: data.outbox.delivered24h },
          { label: 'Waiting', value: data.outbox.pending, warn: !!backlogOld },
          { label: 'Retrying', value: data.outbox.retrying, warn: data.outbox.retrying > 0 },
          { label: 'Dead letters', value: data.outbox.dead, danger: data.outbox.dead > 0 },
        ].map((t) => (
          <div key={t.label} className={`rounded-xl border px-4 py-3 text-sm ${t.danger ? 'border-red-300 bg-red-50' : t.warn ? 'border-amber-300 bg-amber-50' : ''}`}>
            <div className="text-xl font-extrabold tabular-nums">{t.value}</div>
            <div className="text-ink2">{t.label}</div>
          </div>
        ))}
      </div>
      {backlogOld && (
        <p className="-mt-3 mb-6 text-xs font-semibold text-amber-800">
          The oldest waiting event has been due since {when(data.outbox.oldestDueAt)}. Check the menyo-dispatch function logs and secrets.
        </p>
      )}

      <section className="mb-8" aria-labelledby="links-heading">
        <h2 id="links-heading" className="mb-2 text-lg font-extrabold">Linked restaurants</h2>
        {data.links.length === 0 ? (
          <p className="rounded-xl border p-4 text-sm text-ink2">
            No restaurant is connected yet. Owners connect from merchant-web → Menu → Connect Menyo with a code from their Menyo settings.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead className="bg-bg text-left text-xs uppercase tracking-wide text-ink2">
                <tr>
                  <th className="px-3 py-2">Restaurant</th>
                  <th className="px-3 py-2">Menyo venue</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Sharing</th>
                  <th className="px-3 py-2">Menu sync</th>
                  <th className="px-3 py-2">Events 24h</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {data.links.map((l) => (
                  <tr key={l.restaurantId} className="border-t align-top">
                    <td className="px-3 py-2">
                      <div className="font-bold">{l.restaurantName}</div>
                      <code className="text-[11px] text-ink2" title="Use this id when linking from Menyo admin">{l.restaurantId}</code>
                    </td>
                    <td className="px-3 py-2">
                      {l.menyoPlaceName ?? '—'}
                      {l.menyoPlaceCurrency && l.menyoPlaceCurrency !== 'EGP' && (
                        <span className="ml-1 rounded border px-1 text-[10px] text-amber-700" title="Prices are converted with the SharmEats FX rate">{l.menyoPlaceCurrency}</span>
                      )}
                    </td>
                    <td className="px-3 py-2"><span className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASS[l.status]}`}>{l.status}</span></td>
                    <td className="px-3 py-2 text-xs text-ink2">
                      Orders {l.ordersEnabled ? 'on' : 'off'} · Menu {l.menuSharingEnabled ? 'on' : 'off'}{l.autoSync ? ' · auto' : ''}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <div>{when(l.lastSyncedAt)}</div>
                      {l.lastSyncError && <div className="max-w-xs text-red-700">{l.lastSyncError}</div>}
                    </td>
                    <td className="px-3 py-2 text-xs tabular-nums">
                      {l.events24h}
                      {l.dead > 0 && <span className="ml-1 font-bold text-red-700">· {l.dead} dead</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {l.status !== 'revoked' && (
                        <>
                          <button
                            className="rounded-lg border px-2 py-1 text-xs font-bold disabled:opacity-50"
                            disabled={!!busy || !data.enabled || !l.menuSharingEnabled}
                            onClick={() => void merchantAction(l.restaurantId, 'apply')}
                          >
                            {busy === `apply:${l.restaurantId}` ? 'Syncing…' : 'Sync menu'}
                          </button>
                          {/* Disconnect stays available with the switch off: leaving must always work. */}
                          <button
                            className="ml-2 rounded-lg px-2 py-1 text-xs font-bold text-red-700 disabled:opacity-50"
                            disabled={!!busy}
                            onClick={() => void merchantAction(l.restaurantId, 'disconnect')}
                          >
                            Disconnect
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mb-8 rounded-xl border p-4" aria-labelledby="attach-heading">
        <h2 id="attach-heading" className="text-sm font-extrabold">Attach a link created by Menyo</h2>
        <p className="mb-3 mt-1 text-xs text-ink2">
          When a Menyo super admin links a venue for assisted onboarding, confirm it here. SharmEats checks the link with Menyo and
          refuses it unless it was made for this exact restaurant.
        </p>
        <form onSubmit={attach} className="flex flex-col gap-2 sm:flex-row">
          <input
            value={attachRestaurant}
            onChange={(e) => setAttachRestaurant(e.target.value)}
            placeholder="SharmEats restaurant id (uuid)"
            aria-label="SharmEats restaurant id"
            className="flex-1 rounded-lg border px-3 py-2 font-mono text-xs"
          />
          <input
            value={attachLink}
            onChange={(e) => setAttachLink(e.target.value)}
            placeholder="Menyo link id"
            aria-label="Menyo link id"
            className="flex-1 rounded-lg border px-3 py-2 font-mono text-xs"
          />
          <button
            type="submit"
            disabled={busy === 'attach' || !data.enabled || !/^[0-9a-f-]{36}$/i.test(attachRestaurant.trim()) || !/^[a-z0-9]{20,40}$/.test(attachLink.trim())}
            className="rounded-lg bg-ink px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
          >
            {busy === 'attach' ? 'Checking with Menyo…' : 'Attach'}
          </button>
        </form>
      </section>

      <section className="mb-8" aria-labelledby="dead-heading">
        <h2 id="dead-heading" className="mb-1 text-lg font-extrabold">Dead letters</h2>
        <p className="mb-2 text-xs text-ink2">Order events Menyo refused permanently or that kept failing for 24 hours. Retry once the cause is fixed.</p>
        {data.deadLetters.length === 0 ? (
          <p className="rounded-xl border p-4 text-sm text-ink2">No permanently failed events. Check pending and retrying events above.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.deadLetters.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-bold">{d.restaurantName} · <a className="underline" href={`/#find=${encodeURIComponent(d.shortCode)}`} target="_blank" rel="noreferrer" title="Find in active dispatch">#{d.shortCode}</a> · <code className="text-xs">{d.eventType}</code></p>
                  <p className="text-xs text-ink2">
                    {when(d.createdAt)} · {d.attempts} attempts · HTTP {d.lastHttpStatus ?? '—'}
                    {d.lastError && <span className="block max-w-2xl truncate text-red-700" title={d.lastError}>{d.lastError}</span>}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button className="rounded-lg border px-2 py-1 text-xs font-bold disabled:opacity-50" disabled={busy === d.id} onClick={() => void deadLetter(d.id, 'retry')}>Retry</button>
                  <button className="rounded-lg px-2 py-1 text-xs font-bold text-ink2 disabled:opacity-50" disabled={busy === d.id} onClick={() => void deadLetter(d.id, 'discard')}>Discard</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="setup-heading" className="rounded-xl border bg-bg p-4">
        <h2 id="setup-heading" className="mb-2 text-sm font-extrabold">Setup checklist (edge-function secrets)</h2>
        <ul className="space-y-1.5 text-xs">
          {SECRETS.map(([name, value, where]) => (
            <li key={name}>
              <code className="font-bold">{name}</code> <span className="text-ink2">· {value} · used by {where}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink2">
          Deploy <code>menyo-inbound</code> and <code>menyo-dispatch</code> with <code>--no-verify-jwt</code> (they authenticate by HMAC / internal secret);
          deploy <code>menyo-merchant</code> normally. See docs/MENYO-INTEGRATION.md.
        </p>
      </section>
    </main>
  );
}
