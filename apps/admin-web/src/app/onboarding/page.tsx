'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { hasErrorMarker, safeDisplayError } from '@/lib/displayError';
import {
  missingForApproval, PAPER_LABEL, SERVICE_LABEL, type OnboardingQueueRow, type ServiceReadiness, type ShopService,
} from '@/lib/onboardingQueue';
import { thinMenuWarning } from '@/lib/documentReview';
import { signInProblem, type LoginStatus } from '@/lib/loginLinks';
import { InviteLinks } from '@/components/InviteLinks';
import { applicantLine, approvalQuestion, checkAdvice, type PartnerApplicant } from '@/lib/partnerApplicant';
import { changeView, checkedPage, QueuePages, usePartnerPage, usePartnerView, verifiedReview, type PartnerReview } from '@/lib/partnerPages';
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
  menu_files: number;
  unused_files: number;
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

interface QueueItem extends OnboardingQueueRow {
  review: PartnerReview | null;
  docs: QueueRow['docs'];
  logins: LoginStatus[];
  founding: boolean;
  menu_files: number;
  unused_files: number;
}

function queueRow(item: QueueItem): QueueRow {
  const review = verifiedReview(item.id, item.review);
  const check = review?.checklist;
  const papers = check?.required_docs ?? REQUIRED_DOCS;
  const docs = Object.fromEntries(papers.map(t => [t, item.docs[t] ?? 'missing']));
  const problems = item.logins.map(signInProblem);
  return {
    ...item, papers, docs, service: check?.service ?? null, menuItems: check?.priced_items ?? 0,
    missing: check ? missingForApproval(check) : null, applicant: review?.applicant ?? null,
    login: !problems.length ? 'Nobody can sign in for this restaurant yet.' : problems.includes(null) ? null : problems[0],
  };
}

/** The RPC still decides eligibility. Only a verified page can offer a decision. */
export default function OnboardingQueuePage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const { key, tab, page, id } = usePartnerView();
  const filter = tab === 'rejected' ? 'rejected' : 'submitted';
  const [busyId, setBusyId] = useState<string | null>(null);
  const [result, setResult] = useState<ReadyResult | null>(null);
  const [savingPapers, setSavingPapers] = useState(false);
  const [managing, setManaging] = useState(false);
  const read = useCallback(async () => {
    const db = createSupabaseBrowserClient();
    const [queue, setting, owing, readiness, pickups] = await Promise.all([
      db.rpc('admin_onboarding_page', { p_status: filter, p_page: page, p_restaurant_id: id }),
      db.from('platform_settings').select('value').eq('key', 'restaurant_papers_required').maybeSingle(),
      db.rpc('admin_restaurants_missing_papers'),
      db.rpc('admin_service_readiness'),
      db.rpc('admin_store_pickups'),
    ]);
    if (queue.error || setting.error || owing.error || readiness.error ||
      !Array.isArray(owing.data) || !Array.isArray(readiness.data)) throw new Error('Queue unavailable');
    const { total, items } = checkedPage<QueueItem>(queue.data, page);
    if (items.some(row => row.onboarding_status !== filter || (id !== null && row.id !== id))) throw new Error('Wrong queue');
    return {
      total, rows: items.map(queueRow), papersNeeded: setting.data?.value !== false,
      later: owing.data as MissingPapers[], services: readiness.data as ServiceReadiness[],
      sites: pickups.error || !Array.isArray(pickups.data) ? null : pickups.data as StorePickup[],
    };
  }, [filter, id, page]);
  const { load, state, data } = usePartnerPage(key, phase.state === 'ready', read);
  const { rows = [], later = [], services = [], sites, papersNeeded } = data ?? {};
  const byId = new Map(sites?.map(site => [site.restaurant_id, site]));
  const locked = busyId !== null || savingPapers;
  const incomplete = (row: QueueRow) => !row.applicant || row.missing === null || !sites;
  const blocked = (row: QueueRow) => locked || state !== 'ready' || incomplete(row) || !rows.includes(row);

  async function recordFounding(row: QueueRow) {
    if (blocked(row)) return;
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
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_set_restaurant_papers_required', { p_required: needed });
      if (error) toast(safeDisplayError(error, { fallback: 'Could not change this. Please try again.', known: {
        MFA_REQUIRED: 'Sign in again with your authenticator code to change this.',
      } }), 'error');
      else toast(needed ? 'Restaurants need the three papers again.' : 'Restaurants join without papers.', 'success');
    } catch { toast('Could not confirm the paper setting. Check the refreshed rule.', 'error'); }
    finally { await load(); setSavingPapers(false); }
  }

  async function decide(row: QueueRow, decision: 'approve' | 'reject') {
    if (blocked(row) || (decision === 'approve' && row.missing?.length)) return;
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
    try {
      const { error } = await supabase.rpc('approve_restaurant', {
        p_restaurant_id: row.id,
        p_decision: decision,
        p_reason: reason,
      });
      if (error) {
        const m = safeDisplayError(error, { fallback: 'Could not update this application. Please try again.', known: {
          PICKUP_REVIEW_REQUIRED: 'Verify this branch’s current pickup registration before approving.',
          PAYOUT_REQUIRED: 'A valid payout account and holder are required.',
          TERMS_REQUIRED: 'Partner terms must be accepted.',
          LOCATION_REQUIRED: 'The restaurant still has no pin on the map. The owner adds it on their application page.',
          PAPERS_DECISION_REQUIRED: 'Nobody has decided which papers this service must show. Record that under Manage first.',
          DELIVERY_FEES_MISSING: 'Some areas have no delivery fee for this service.',
          SIGNOFF_REQUIRED: 'Sign off this pharmacy’s papers first, in its checklist under Manage.',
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
    } catch {
      toast('Could not confirm the result. Check the refreshed application before trying again.', 'error');
    } finally {
      await load();
      setBusyId(null);
    }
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

      <div className="mx-auto max-w-4xl space-y-3 p-3 [overflow-wrap:anywhere] sm:space-y-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          {(['submitted', 'rejected'] as const).map(value =>
            <button key={value} type="button" disabled={locked} aria-pressed={filter === value}
              onClick={() => { setResult(null); changeView(value); }}
              className={`min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold ${filter === value ? 'bg-accent text-white' : 'border border-line'}`}>
              {value === 'submitted' ? 'Submitted' : 'Rejected'}
            </button>)}
          {id !== null && <button className="min-h-[44px] text-sm underline" disabled={locked} onClick={() => changeView(tab, 0, true)}>All restaurants</button>}
        </div>

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}

        {state === 'failed' ? (
          <p role="alert">Could not verify this queue. <button className="min-h-[44px] underline" onClick={() => void load()}>Retry</button></p>
        ) : state !== 'ready' || !data ? <p role="status">Checking applications…</p> : <>
          {(rows.some(incomplete) || !sites) && <p role="alert">Some checks failed. Decisions on affected applications are paused. <button className="min-h-[44px] underline" onClick={() => void load()}>Retry</button></p>}
          <QueuePages total={data.total} busy={locked} label="Application pages" />
          {data.total === 0 ? (sites && (
            <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
              {id === null ? 'Queue is empty.' : 'This restaurant has no application in this queue. Check the other tab or return to all restaurants.'}
            </div>
          )) : (
            <ul className="flex flex-col gap-3">
              {rows.map((row) => {
                const site = byId.get(row.id);
                const issue = pickupIssue(site, row, sites === null);
                const isPickup = !!site || !!issue;
                const canApprove = !issue && !incomplete(row) && row.missing?.length === 0;
                return (
                  <li key={row.id} className="rounded-2xl border border-line bg-white p-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <p className="min-w-0 font-extrabold [overflow-wrap:anywhere]">{site ? siteLabel(site) : row.name}{row.service && <span className="ms-2 rounded-full border border-line px-2 py-0.5 text-xs font-semibold">{SERVICE_LABEL[row.service]}</span>}</p>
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
                        <button className="min-h-[44px] rounded-lg border p-2 text-xs" disabled={blocked(row)} onClick={() => recordFounding(row)}>
                          Record signed founding agreement
                        </button>}
                    </div>

                    <p className={`mt-3 ${canApprove ? 'text-green-700' : 'text-amber-800'}`}>
                      {issue ?? (incomplete(row) || row.missing === null || (row.missing.length === 0 && !row.applicant)
                        ? 'Could not check what is missing. Reload the page before approving.'
                        : canApprove ? 'Everything is in. Ready to approve.' : `Still missing: ${row.missing.join(', ')}.`)}
                    </p>

                    <p className="mt-2 text-ink2">{row.menu_files === 0 ? 'Menu files: none sent.' : <>
                      <Link className="font-semibold underline" href={`/menu-files/?restaurant=${row.id}`}>Menu files: {row.menu_files}</Link>
                      {row.unused_files ? ` · ${row.unused_files} still to turn into dishes` : ' · dishes made'}
                    </>}</p>
                    {thinMenuWarning(row.menuItems) && row.menuItems > 0 && <p className="mt-1 text-amber-800">{thinMenuWarning(row.menuItems)}</p>}

                    <div className="mt-3 flex flex-wrap gap-3">
                      {((!row.service && papersNeeded !== false) || row.papers.some((t) => row.service || row.docs[t] !== 'missing')) && <Link
                        className="inline-flex min-h-[44px] items-center rounded-lg border border-line px-3 py-1.5 text-sm font-bold hover:border-accent hover:text-accent"
                        href={`/kyc/?restaurant=${row.id}`}
                      >
                        Review docs
                      </Link>}
                      <Link
                        className="inline-flex min-h-[44px] items-center rounded-lg border border-line px-3 py-1.5 text-sm font-bold hover:border-accent hover:text-accent"
                        href={`/menu?restaurant=${row.id}`}
                      >
                        Seed menu
                      </Link>
                      <button
                        className="min-h-[44px] rounded-lg bg-ink px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
                        disabled={!canApprove || blocked(row)}
                        title={canApprove ? '' : 'Finish the missing steps first'}
                        onClick={() => decide(row, 'approve')}
                      >
                        {busyId === row.id ? '…' : 'Approve and publish closed'}
                      </button>
                      <button
                        className="ms-auto min-h-[44px] rounded-lg border border-red-400 px-3 py-2 text-sm font-bold text-red-600 disabled:opacity-40"
                        disabled={blocked(row)}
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
        </>}

        {state === 'ready' && later.length > 0 && (
          <section aria-label="Open without all papers" className="rounded-2xl border border-line bg-white p-4 text-sm">
            <h2 className="font-extrabold">Open without all papers ({later.length})</h2>
            <p className="text-ink2">Customers see these restaurants. Owners can add papers in their dashboard or the Restaurant app, and you approve them later.</p>
            <ul className="mt-3 flex flex-col gap-2">
              {later.map((r) => (
                <li key={r.restaurant_id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
                  <span><strong>{r.name}</strong> · {r.zone} · {r.phone ?? 'no phone'}</span>
                  <span className="text-ink2">{r.approved} of 3 approved{r.waiting > 0 && (
                    <> · <Link href={`/kyc/?restaurant=${r.restaurant_id}`} className="font-bold text-accent underline">{r.waiting} to review</Link></>
                  )}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <button type="button" aria-controls="onboarding-settings" aria-expanded={managing}
          onClick={() => setManaging(open => !open)}
          className="min-h-[44px] w-full rounded-xl border border-line bg-white px-3 py-3 text-start font-semibold">
          <span aria-hidden="true" className="me-2">{managing ? '−' : '+'}</span>
          Manage invitations, papers and pickup sites
        </button>
        <div id="onboarding-settings" hidden={!managing} className="space-y-3">
          <InviteLinks kind="restaurant" />
          {data && <>
            {papersNeeded !== undefined && (
              <section aria-label="Business papers" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4 text-sm">
                <p className="min-w-0 flex-1 basis-64">
                  <strong>{papersNeeded ? 'Restaurants need three approved papers.' : 'Restaurants join without business papers.'}</strong>{' '}
                  <span className="text-ink2">{papersNeeded
                    ? 'Commercial register, tax card and food licence.'
                    : 'Your approval is the check, so call the restaurant first.'}</span>
                </p>
                <button type="button" disabled={locked || state !== 'ready'} onClick={() => void changePapers(!papersNeeded)}
                  className="min-h-[44px] rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent disabled:opacity-40">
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
          </>}
        </div>
      </div>
    </main>
  );
}
