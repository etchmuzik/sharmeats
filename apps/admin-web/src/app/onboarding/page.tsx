'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { hasErrorMarker, safeDisplayError } from '@/lib/displayError';
import {
  loadOnboardingQueue, missingForApproval, PAPER_LABEL, SERVICE_LABEL, type OnboardingQueueRow, type PartnerChecklist, type ServiceReadiness, type ShopService,
} from '@/lib/onboardingQueue';
import { thinMenuWarning } from '@/lib/documentReview';
import { signInProblem, type LoginStatus } from '@/lib/loginLinks';
import { InviteLinks } from '@/components/InviteLinks';
import { applicantLine, approvalQuestion, checkAdvice, type PartnerApplicant } from '@/lib/partnerApplicant';
import { MenuFilesLink } from '@/components/MenuFilesLink';
import { SignOutButton } from '../SignOutButton';
import { type ReadyResult, ResultMessageBar } from '../ResultMessageBar';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import { ServicePapers } from './ServicePapers';
import { ShopChecks } from './ShopChecks';
import { needsSiteLookup, pickupIssue, siteLabel, type StorePickup } from '@/lib/storePickups';
import { PickupRecord, StorePickups } from './StorePickups';

const REQUIRED_DOCS = ['commercial_reg', 'tax_card', 'food_license'] as const;

interface QueueRow extends OnboardingQueueRow {
  docs: Record<string, 'pending' | 'approved' | 'rejected' | 'missing'>;
  /** null when the check could not be read; approval stays disabled then. */
  missing: string[] | null;
  menuItems: number;
  founding: boolean;
  /** What stops the owner from signing in, or null. */
  login: string | null;
  /** null when it could not be read. */
  applicant: PartnerApplicant | null;
  /** null for a restaurant. */
  service: ShopService | null;
  /** The papers this row is asked for. */
  papers: readonly string[];
}

/** An open restaurant whose papers are still to come. Listed only; nothing is blocked. */
interface MissingPapers { restaurant_id: string; name: string; zone: string; phone: string | null; approved: number; waiting: number }

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

/**
 * Restaurant onboarding approval queue — admin-only.
 *
 * Same client-side auth gate + Toast/Skeleton conventions as /kyc: admin only,
 * loads restaurants filtered by onboarding_status, joins kyc_documents +
 * menu_items client-side (mirrors /kyc's per-subject resolution pattern).
 * approve_restaurant and its readiness guard do the real gating —
 * this UI only disables the button as a courtesy; the RPC is the source of truth.
 */
export default function OnboardingQueuePage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [filter, setFilter] = useState<'submitted' | 'rejected'>('submitted');
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [result, setResult] = useState<ReadyResult | null>(null);
  // null until the setting is read, so the switch never guesses.
  const [papersNeeded, setPapersNeeded] = useState<boolean | null>(null);
  const [savingPapers, setSavingPapers] = useState(false);
  const [later, setLater] = useState<MissingPapers[]>([]);
  const [services, setServices] = useState<ServiceReadiness[]>([]);
  const [sites, setSites] = useState<StorePickup[] | null>();
  const byId = new Map(sites?.map((site) => [site.restaurant_id, site]));

  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const { data: restaurants, error } = await loadOnboardingQueue(supabase, filter);
    if (error) {
      toast('Could not load queue', 'error');
      return;
    }
    const [agreements, removed, setting, owing, signIns, readiness, pickups] = await Promise.all([
      supabase.rpc('admin_founding_recorded'),
      supabase.rpc('admin_removed_partners', { p_kind: 'restaurant' }),
      supabase.from('platform_settings').select('value').eq('key', 'restaurant_papers_required').maybeSingle(),
      supabase.rpc('admin_restaurants_missing_papers'),
      supabase.rpc('admin_login_status', { p_kind: 'restaurant' }),
      supabase.rpc('admin_service_readiness'),
      supabase.rpc('admin_store_pickups'),
    ]);
    setSites(pickups.error || !Array.isArray(pickups.data) ? null : pickups.data as StorePickup[]);
    setServices(readiness.error ? [] : (readiness.data ?? []) as ServiceReadiness[]);
    setLater(owing.error ? [] : (owing.data ?? []) as MissingPapers[]);
    setPapersNeeded(setting.error ? null : (setting.data as { value: unknown } | null)?.value !== false);
    if (agreements.error || removed.error || signIns.error) {
      setRows([]);
      toast('Could not verify the queue. Retry before approving.', 'error');
      return;
    }
    // One person who can sign in is enough to finish the application.
    const problem = (id: string) => {
      const people = ((signIns.data ?? []) as LoginStatus[]).filter((row) => row.record_id === id).map(signInProblem);
      return people.length === 0 ? 'Nobody can sign in for this restaurant yet.' : people.includes(null) ? null : people[0];
    };
    const founding = new Set<string>(agreements.data ?? []);
    const deleted = new Set((removed.data ?? []) as string[]);
    const list = restaurants.filter((r) => !deleted.has(r.id));
    const ids = list.map((r) => r.id);

    const checks = await Promise.all(ids.map(async (id) => {
      const [check, who] = await Promise.all([
        supabase.rpc('partner_onboarding_checklist', { p_restaurant_id: id }),
        supabase.rpc('admin_partner_applicant', { p_restaurant_id: id }),
      ]);
      return [id, {
        missing: check.error || !check.data ? null : missingForApproval(check.data as PartnerChecklist),
        service: (check.data as PartnerChecklist | null)?.service ?? null,
        papers: (check.data as PartnerChecklist | null)?.required_docs ?? REQUIRED_DOCS,
        priced: (check.data as PartnerChecklist | null)?.priced_items ?? 0,
        applicant: who.error ? null : (who.data as PartnerApplicant | null),
      }] as const;
    }));
    const checked = new Map(checks);

    const [docsRes, itemsRes] = ids.length
      ? await Promise.all([
          supabase
            .from('kyc_documents')
            .select('id, subject_id, doc_type, status, created_at')
            .eq('subject_type', 'restaurant')
            .in('subject_id', ids),
          supabase.from('menu_items').select('restaurant_id').in('restaurant_id', ids).eq('is_available', true).gt('price_egp', 0),
        ])
      : [{ data: [] }, { data: [] }];

    if (('error' in docsRes && docsRes.error) || ('error' in itemsRes && itemsRes.error)) {
      setRows([]);
      toast('Could not verify the documents and priced menu. Reload before reviewing.', 'error');
      return;
    }
    setRows(
      list.map((r) => {
        const docs: QueueRow['docs'] = {};
        const check = checked.get(r.id);
        const papers: readonly string[] = check?.papers ?? REQUIRED_DOCS;
        for (const t of papers) docs[t] = 'missing';
        // latest doc per type wins
        const mine = (
          (docsRes.data ?? []) as {
            id: string;
            subject_id: string;
            doc_type: string;
            status: string;
            created_at: string;
          }[]
        )
          .filter((d) => d.subject_id === r.id)
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        for (const d of mine) {
          if (papers.includes(d.doc_type)) {
            docs[d.doc_type] = d.status as 'pending' | 'approved' | 'rejected';
          }
        }
        // A prescription item can't be ordered, so a shop's own count leaves those out.
        const menuItems = check?.service ? check.priced : ((itemsRes.data ?? []) as { restaurant_id: string }[]).filter(
          (m) => m.restaurant_id === r.id,
        ).length;
        return { ...r, docs, papers, service: check?.service ?? null, menuItems, missing: check?.missing ?? null, applicant: check?.applicant ?? null, founding: founding.has(r.id), login: problem(r.id) };
      }),
    );
  }, [filter, toast]);

  async function recordFounding(row: QueueRow) {
    const reference = window.prompt('Reference for the signed founding agreement with ' + row.name + '? Only record written approval received before publication.')?.trim();
    if (!reference) return;
    if (reference.length < 6 || reference.length > 120) return toast('Enter a reference of 6 to 120 characters.', 'error');
    if (!window.confirm('Record 12% for three months from publication, then 15%, for ' + row.name + '? This preserves any applicable loyalty discount.')) return;
    setBusyId(row.id);
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_record_founding_agreement', {
        p_restaurant_id: row.id, p_reference: reference,
      });
      if (error) throw error;
      toast('Written agreement recorded. The rate starts at publication.', 'success');
    } catch {
      toast('Could not confirm the agreement. Verify the record before approval.', 'error');
    } finally {
      await load();
      setBusyId(null);
    }
  }

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase
        .from('users')
        .select('role, display_name')
        .eq('id', session.user.id)
        .single();
      if ((me?.role as string | undefined) !== 'admin') {
        if (!cancelled) setPhase({ state: 'unauthorized' });
        return;
      }
      if (!cancelled) setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function changePapers(needed: boolean) {
    if (!window.confirm(needed
      ? 'Ask restaurants for the commercial register, tax card and food licence again?\n\nFrom now on a restaurant without all three approved can’t be approved. One that customers already see stays open for orders, and stays on your list below until you approve its papers.'
      : 'Stop asking restaurants for business papers?\n\nPapers already sent are kept. You still approve each restaurant yourself.')) return;
    setSavingPapers(true);
    const { error } = await createSupabaseBrowserClient().rpc('admin_set_restaurant_papers_required', { p_required: needed });
    if (error) toast(safeDisplayError(error, { fallback: 'Could not change this. Please try again.', known: {
      MFA_REQUIRED: 'Sign in again with your authenticator code to change this.',
    } }), 'error');
    else toast(needed ? 'Restaurants need the three papers again.' : 'Restaurants join without papers.', 'success');
    await load();
    setSavingPapers(false);
  }

  useEffect(() => {
    if (phase.state === 'ready') load();
  }, [phase.state, load]);

  async function decide(row: QueueRow, decision: 'approve' | 'reject') {
    const supabase = createSupabaseBrowserClient();
    const site = byId.get(row.id);
    const label = site ? siteLabel(site) : row.name;
    const issue = pickupIssue(site, row, sites === null);
    if (decision === 'approve' && issue) return toast(issue, 'error');
    let reason: string | null = null;
    if (decision === 'reject') {
      reason = window.prompt(`Reason for rejecting ${label} (shown to the merchant):`);
      if (!reason?.trim()) return;
    } else if (
      !window.confirm(
        `${thinMenuWarning(row.menuItems) ? thinMenuWarning(row.menuItems) + '\n\n' : ''}${site && row.applicant
          ? `Approve ${label} and publish closed?\n\n${applicantLine(row.applicant)}\n\nConfirm the site, proof and manager match this branch. Opening for orders is separate.`
          : approvalQuestion(row.name, row.applicant)}`,
      )
    ) {
      return;
    }
    setBusyId(row.id);
    setResult(null);
    const { error } = await supabase.rpc('approve_restaurant', {
      p_restaurant_id: row.id,
      p_decision: decision,
      p_reason: reason,
    });
    setBusyId(null);
    if (error) {
      const m = safeDisplayError(error, { fallback: 'Could not update this application. Please try again.', known: {
        PICKUP_REVIEW_REQUIRED: 'Verify this branch’s current pickup registration before approving.',
        PAYOUT_REQUIRED: 'A valid payout account and holder are required.',
        TERMS_REQUIRED: 'Partner terms must be accepted.',
        LOCATION_REQUIRED: 'The restaurant still has no pin on the map. The owner adds it on their application page.',
        PAPERS_DECISION_REQUIRED: 'Nobody has decided which papers this service must show. Record that above first.',
        DELIVERY_FEES_MISSING: 'Some areas have no delivery fee for this service.',
        SIGNOFF_REQUIRED: 'Sign off this pharmacy’s papers first, in its checklist above.',
        CASH_DISABLED: 'Enable cash on delivery before approving this shop.',
        PRODUCT_REVIEW_REQUIRED: 'A product on sale hasn’t been reviewed yet.',
        PHARMACY_PAPERS_REQUIRED: 'Choose which papers a pharmacy must show first.',
        SAMPLE_SHOP: 'This is a sample shop. It can’t be approved.',
        MERCHANT_LOGIN_REQUIRED: 'An eligible owner or manager with confirmed email is required.',
      } });
      toast(
        hasErrorMarker(error, 'KYC_INCOMPLETE')
          ? row.service ? 'Blocked: this shop’s papers aren’t all approved.' : 'Blocked: 3 approved KYC docs required.'
          : hasErrorMarker(error, 'MENU_EMPTY')
            ? 'Blocked: seed the menu first.'
            : hasErrorMarker(error, 'REASON_REQUIRED')
              ? 'A rejection reason is required.'
              : `Failed: ${m}`,
        'error',
      );
      return;
    }
    toast(decision === 'approve' ? `${label} is visible and closed. ${site ? 'Opening for orders is separate.' : 'The kitchen opens when ready.'}` : `${label} rejected`, 'success');
    const contact = await supabase.rpc('admin_partner_contact', { p_restaurant_id: row.id });
    setResult({
      who: label,
      phone: contact.error ? null : (contact.data as string | null),
      message: decision === 'approve' ? { kind: 'restaurant_live' } : { kind: 'restaurant_rejected', reason },
    });
    load();
  }

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <header className="flex items-center justify-between border-b border-line bg-white px-6 py-4">
          <Skeleton className="h-5 w-40" />
        </header>
        <div className="mx-auto max-w-4xl space-y-3 p-6">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      </main>
    );
  }

  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Admin only</h1>
          <p className="mt-2 text-ink2">Restaurant onboarding requires an admin account.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold">
              Back to dispatch
            </Link>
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
          <div className="text-lg font-extrabold">
            Onboarding
          </div>
          <div className="text-xs text-ink3">Restaurant approval queue · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-5 p-6">
        <InviteLinks kind="restaurant" />

        <div className="flex items-center gap-2">
          <button
            onClick={() => setFilter('submitted')}
            className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${
              filter === 'submitted' ? 'bg-accent text-white' : 'border border-line'
            }`}
          >
            Submitted
          </button>
          <button
            onClick={() => setFilter('rejected')}
            className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${
              filter === 'rejected' ? 'bg-accent text-white' : 'border border-line'
            }`}
          >
            Rejected
          </button>
        </div>

        {papersNeeded !== null && (
          <section aria-label="Business papers" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4 text-sm">
            <p className="min-w-0 flex-1 basis-64">
              <strong>{papersNeeded ? 'Restaurants need three approved papers.' : 'Restaurants join without business papers.'}</strong>{' '}
              <span className="text-ink2">{papersNeeded
                ? 'Commercial register, tax card and food licence.'
                : 'Your approval is the check, so call the restaurant first.'}</span>
            </p>
            <button type="button" disabled={savingPapers} onClick={() => void changePapers(!papersNeeded)}
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent disabled:opacity-40">
              {savingPapers ? 'Saving…' : papersNeeded ? 'Stop asking for papers' : 'Ask for papers again'}
            </button>
          </section>
        )}

        {sites !== undefined && <StorePickups sites={sites} services={services} onSaved={load} />}

        {services.map((s) => <div key={s.service} className="space-y-2">
          <ServicePapers key={`${s.required_docs}`} readiness={s} onSaved={load} />
          {s.shops.filter((shop) => !byId.has(shop.id) && (sites !== null || !needsSiteLookup(shop.name)))
            .map((shop) => <ShopChecks key={shop.id} shop={shop} service={s.service} onSaved={load} />)}
        </div>)}

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}

        {rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
            Queue is empty.
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {rows.map((row) => {
              const site = byId.get(row.id);
              const issue = pickupIssue(site, row, sites === null);
              const isPickup = !!site || !!issue;
              const canApprove = !issue && row.missing !== null && row.missing.length === 0 && row.applicant !== null;
              return (
                <li key={row.id} className="rounded-2xl border border-line bg-white p-4 text-sm">
                  <div className="flex items-center justify-between">
                    <p className="font-extrabold">{site ? siteLabel(site) : row.name}{row.service && <span className="ms-2 rounded-full border border-line px-2 py-0.5 text-xs font-semibold">{SERVICE_LABEL[row.service]}</span>}</p>
                    <p className="text-ink2">{new Date(row.created_at).toLocaleDateString()}</p>
                  </div>
                  <p className="text-ink2">
                    {row.zone} · {row.phone ?? 'no phone'}
                  </p>
                  {site?.registered && <PickupRecord site={site} />}
                  {row.login && <p className="mt-1 font-semibold">{row.login}{' '}
                    <Link className="underline" href={`/menu?restaurant=${row.id}`}>Open its logins</Link></p>}
                  <div className="mt-2 rounded-xl bg-bg p-3">
                    {row.applicant ? (
                      <>
                        <p><span className="font-semibold">Asking:</span> <bdi>{applicantLine(row.applicant)}</bdi></p>
                        <p className="mt-1 text-ink2">{isPickup ? 'Check this branch’s operator and pickup details against the signed authorization.' : checkAdvice(row.applicant)}</p>
                      </>
                    ) : <p className="text-amber-800">Could not load who is asking. Reload before approving.</p>}
                  </div>
                  {row.onboarding_rejection_reason && (
                    <p className="mt-1 text-red-600">
                      Rejected: {row.onboarding_rejection_reason}
                    </p>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {row.papers.filter((t) => row.service || papersNeeded !== false || row.docs[t] !== 'missing').map((t) => (
                      <span
                        key={t}
                        className={`rounded-full border px-2 py-0.5 text-xs ${
                          row.docs[t] === 'approved'
                            ? 'border-green-500 text-green-700'
                            : row.docs[t] === 'rejected'
                              ? 'border-red-500 text-red-700'
                              : 'text-ink2'
                        }`}
                      >
                        {PAPER_LABEL[t]}: {row.docs[t]}
                      </span>
                    ))}
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs ${
                        row.menuItems > 0 ? 'border-green-500 text-green-700' : 'text-ink2'
                      }`}
                    >
                      {row.menuItems} available priced items
                    </span>
                    {!isPickup && <span className="text-xs font-semibold">{row.founding
                      ? 'Written founding agreement recorded · 12% for three months from publication, then 15%'
                      : 'Commission ' + row.commission_pct + '% · Standard 15%'}</span>}
                    {!isPickup && !row.founding && row.commission_pct === 15 && filter === 'submitted' &&
                      <button className="rounded-lg border p-2 text-xs" disabled={busyId !== null} onClick={() => recordFounding(row)}>
                        Record signed founding agreement
                      </button>}
                  </div>

                  <p className={`mt-3 ${canApprove ? 'text-green-700' : 'text-amber-800'}`}>
                    {issue ?? (row.missing === null || (row.missing.length === 0 && !row.applicant)
                      ? 'Could not check what is missing. Reload the page before approving.'
                      : canApprove ? 'Everything is in. Ready to approve.' : `Still missing: ${row.missing.join(', ')}.`)}
                  </p>

                  <MenuFilesLink restaurantId={row.id} />
                  {thinMenuWarning(row.menuItems) && row.menuItems > 0 && <p className="mt-1 text-amber-800">{thinMenuWarning(row.menuItems)}</p>}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {((!row.service && papersNeeded !== false) || row.papers.some((t) => row.service || row.docs[t] !== 'missing')) && <Link
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent"
                      href="/kyc"
                    >
                      Review docs
                    </Link>}
                    <Link
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent"
                      href={`/menu?restaurant=${row.id}`}
                    >
                      Seed menu
                    </Link>
                    <button
                      className="rounded-lg bg-ink px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
                      disabled={!canApprove || busyId === row.id}
                      title={canApprove ? '' : 'Finish the missing steps first'}
                      onClick={() => decide(row, 'approve')}
                    >
                      {busyId === row.id ? '…' : 'Approve and publish closed'}
                    </button>
                    <button
                      className="rounded-lg border border-red-400 px-3 py-1.5 text-xs font-bold text-red-600 disabled:opacity-40"
                      disabled={busyId === row.id}
                      onClick={() => decide(row, 'reject')}
                    >
                      Reject
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {later.length > 0 && (
          <section aria-label="Open without all papers" className="rounded-2xl border border-line bg-white p-4 text-sm">
            <h2 className="font-extrabold">Open without all papers ({later.length})</h2>
            <p className="text-ink2">Customers see these restaurants. Owners can add papers in their dashboard or the Restaurant app, and you approve them later.</p>
            <ul className="mt-3 flex flex-col gap-2">
              {later.map((r) => (
                <li key={r.restaurant_id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                  <span><strong>{r.name}</strong> · {r.zone} · {r.phone ?? 'no phone'}</span>
                  <span className="text-ink2">{r.approved} of 3 approved{r.waiting > 0 && (
                    <> · <Link href="/kyc" className="font-bold text-accent underline">{r.waiting} to review</Link></>
                  )}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
