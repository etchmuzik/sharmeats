'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  type ReviewStatus, claimReady, type ClaimStatus, type RestaurantClaimRow,
  decideErrorCopy, googleMapsLink, loadRestaurantClaims, samePhone,
} from '@/lib/restaurantClaims';
import { MenuFilesLink } from '@/components/MenuFilesLink';
import { SignOutButton } from '../SignOutButton';
import { type ReadyResult, ResultMessageBar } from '../ResultMessageBar';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

const FILTERS: { key: ClaimStatus; label: string }[] = [
  { key: 'pending', label: 'Waiting' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'withdrawn', label: 'Withdrawn' },
];

/**
 * Restaurant claims — admin-only.
 *
 * An owner found their existing listing at sign-up and asked to manage it.
 * Before approving, call the number on the listing (from Google) and confirm
 * the person. Approving gives them the restaurant dashboard only; the
 * restaurant stays hidden from customers until it is switched on separately.
 */
export default function RestaurantClaimsPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [filter, setFilter] = useState<ClaimStatus>('pending');
  const [rows, setRows] = useState<RestaurantClaimRow[] | null>(null);
  const [reviews, setReviews] = useState<Record<string, ReviewStatus>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [result, setResult] = useState<ReadyResult | null>(null);

  const load = useCallback(async () => {
    try {
      const client = createSupabaseBrowserClient();
      const claims = await loadRestaurantClaims(client, filter);
      setRows(claims);
      setReviews({});
      if (filter === 'pending') {
        const entries = await Promise.all(claims.map(async row => {
          const { data } = await client.rpc('claim_review_status', { p_claim_id: row.claim_id });
          return [row.claim_id, data] as const;
        }));
        setReviews(Object.fromEntries(entries));
      }
    } catch (e: unknown) {
      setRows([]);
      const message = String((e as { message?: string } | null)?.message ?? '');
      const copy = decideErrorCopy(message);
      toast(copy.startsWith('Could not update') ? 'Could not load claims. Please try again.' : copy, 'error');
    }
  }, [filter, toast]);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.replace('/login'); return; }
      const { data: me } = await supabase
        .from('users').select('role, display_name').eq('id', session.user.id).single();
      if ((me?.role as string | undefined) !== 'admin') {
        if (!cancelled) setPhase({ state: 'unauthorized' });
        return;
      }
      if (!cancelled) setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();
    return () => { cancelled = true; };
  }, [router]);

  useEffect(() => {
    if (phase.state === 'ready') { setRows(null); void load(); }
  }, [phase.state, load]);

  async function verify(row: RestaurantClaimRow) {
    const ref = window.prompt(`Confirm ${row.contact_name} is authorized by ${row.restaurant_name} using independent business records. Enter the verification case reference only (6–160 characters). This allows submission of evidence without granting access.`);
    if (!ref?.trim()) return;
    setBusyId(row.claim_id);
    const { error } = await createSupabaseBrowserClient().rpc('admin_verify_claim_authority', {
      p_claim_id: row.claim_id, p_reference: ref.trim(),
    });
    setBusyId(null);
    if (error) { toast(decideErrorCopy(error.message), 'error'); return; }
    toast('Authority recorded. The applicant can submit documents and payout details.', 'success');
    void load();
  }

  async function decide(row: RestaurantClaimRow, approve: boolean) {
    let reason: string | null = null;
    if (approve) {
      if (!window.confirm(
        `Give ${row.contact_name} (${reviews[row.claim_id]?.email ?? row.claimant_email ?? 'no email'}) ${row.claimant_role} access to ${row.restaurant_name}?\n\n`
        + 'Confirm you checked the documents and payout holder against the authorization. The restaurant stays hidden and closed.',
      )) return;
    } else {
      reason = window.prompt(`Why are you turning down this claim for ${row.restaurant_name}? The claimant will see this.`);
      if (!reason?.trim()) return;
    }
    setBusyId(row.claim_id);
    setResult(null);
    const { error } = await createSupabaseBrowserClient().rpc('admin_decide_restaurant_claim', {
      p_claim_id: row.claim_id,
      p_approve: approve,
      p_reason: reason,
    });
    setBusyId(null);
    if (error) { toast(decideErrorCopy(error.message), 'error'); return; }
    toast(approve ? `${row.contact_name} can now manage ${row.restaurant_name}` : 'Claim turned down', 'success');
    setResult({
      who: row.contact_name, phone: row.contact_phone,
      message: approve ? { kind: 'claim_approved' } : { kind: 'claim_rejected', reason },
    });
    void load();
  }

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <div className="mx-auto max-w-4xl space-y-3 p-6">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      </main>
    );
  }

  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Admin only</h1>
          <p className="mt-2 text-ink2">Restaurant claims need an admin account.</p>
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
          <h1 className="text-lg font-extrabold">Restaurant claims</h1>
          <div className="text-xs text-ink3">Owners asking to manage an existing listing · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-5 p-6">
        <p className="rounded-xl border border-line bg-white p-4 text-sm text-ink2">
          Verify signing authority against independent business records. A matching phone alone is insufficient.
          Record a case reference to unlock uploads, then review the documents, payout and priced menu.
          Approval grants dashboard access only. Publish the listing closed in Menu when ready. The kitchen then opens for orders.
          <button className="ms-2 underline" onClick={() => void load()}>Refresh checks</button>
        </p>

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Claim status">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
              className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${filter === f.key ? 'bg-accent text-white' : 'border border-line'}`}>
              {f.label}
            </button>
          ))}
        </div>

        {rows === null ? (
          <Skeleton className="h-24 w-full" />
        ) : rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">No claims here.</div>
        ) : (
          <ul className="flex flex-col gap-3">
            {rows.map((row) => {
              const review = reviews[row.claim_id];
              const maps = googleMapsLink(row.restaurant_name, row.listing_place_id);
              const phoneMatches = samePhone(row.contact_phone, row.listing_phone);
              return (
                <li key={row.claim_id} className="rounded-2xl border border-line bg-white p-4 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-extrabold">{row.restaurant_name}</p>
                    <p className="text-ink2">{new Date(row.created_at).toLocaleString()}</p>
                  </div>
                  <p className="text-ink2">
                    {[row.restaurant_zone, row.restaurant_address].filter(Boolean).join(' · ')}
                    {row.restaurant_is_active ? ' · visible to customers' : ' · hidden from customers'}
                  </p>
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                    <dt className="text-ink3">Claimant</dt>
                    <dd>{row.contact_name} · {row.claimant_role} · {reviews[row.claim_id]?.email ?? row.claimant_email ?? 'no email'}</dd>
                    <dt className="text-ink3">Their phone</dt>
                    <dd>
                      {row.contact_phone}
                      {phoneMatches && <span className="ms-2 rounded-full border border-green-500 px-2 text-xs text-green-700">matches listing</span>}
                    </dd>
                    <dt className="text-ink3">Listing phone</dt>
                    <dd>
                      {row.listing_phone ?? 'none on file'}
                      {maps && <> · <a className="font-semibold text-accent underline" href={maps} target="_blank" rel="noopener noreferrer">Google listing</a></>}
                    </dd>
                    {row.note && (<><dt className="text-ink3">Note</dt><dd>{row.note}</dd></>)}
                    {row.decision_reason && (<><dt className="text-ink3">Reason</dt><dd>{row.decision_reason}</dd></>)}
                  </dl>
                  {row.status === 'pending' && <MenuFilesLink restaurantId={row.restaurant_id} />}
                  {row.status === 'pending' && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <p className="w-full text-ink2">
                        {row.restaurant_is_active ? 'Visible listing. Resolve with operations before access changes.' :
                          !review ? 'Readiness unavailable. Refresh checks.' : !review.account_ready ? 'Account or terms need review.' :
                          review.verified ? `Authority checked · ${Object.values(review.docs).filter(s => s === 'approved').length}/3 documents approved · ${review.payout_ready ? 'Payout ' + review.method + ' · ' + review.holder + ' ••••' + review.last4 : 'Payout missing'} · ${review.priced_menu ? 'Priced menu ready' : 'Add priced menu'}` :
                          'Verify independent evidence before requesting uploads.'}
                      </p>
                      <Link href={`/menu?restaurant=${row.restaurant_id}`} className="underline">Menu and visibility</Link>
                      <Link href="/kyc" className="underline">Review documents</Link>
                      {!review?.verified && <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold disabled:opacity-40"
                        disabled={!!busyId || row.restaurant_has_staff || row.restaurant_is_active || !review?.account_ready}
                        onClick={() => void verify(row)}>Record authority check</button>}
                      <button type="button"
                        className="rounded-lg bg-ink px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
                        disabled={!!busyId || row.restaurant_has_staff || row.restaurant_is_active || !claimReady(review)}
                        title={row.restaurant_has_staff ? 'This restaurant already has an owner account' : ''}
                        onClick={() => void decide(row, true)}>
                        {busyId === row.claim_id ? '…' : 'Approve'}
                      </button>
                      <button type="button"
                        className="rounded-lg border border-red-400 px-3 py-1.5 text-xs font-bold text-red-600 disabled:opacity-40"
                        disabled={busyId === row.claim_id}
                        onClick={() => void decide(row, false)}>
                        Turn down
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </main>
  );
}
