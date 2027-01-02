'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { readyForApproval, type RiderReadiness } from '@/lib/adminAccounts';
import { groupApplicants, thinMenuWarning, type Applicant, type DocumentRow } from '@/lib/documentReview';
import { safeDisplayError } from '@/lib/displayError';
import { missingForApproval } from '@/lib/onboardingQueue';
import { applicantLine, approvalQuestion, checkAdvice, type PartnerApplicant } from '@/lib/partnerApplicant';
import { changeView, checkedPage, QueuePages, usePartnerPage, usePartnerView, verifiedReview, type PartnerReview } from '@/lib/partnerPages';
import { SignOutButton } from '../SignOutButton';
import { type ReadyResult, ResultMessageBar } from '../ResultMessageBar';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import { ApplicantCard, type ApplicantView, type LastStep } from './ApplicantCard';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

interface RiderRow extends Pick<RiderReadiness, 'login_ok' | 'documents_ok' | 'can_start'> {
  id: string; name: string; phone: string | null; vehicle: string; plate: string | null; is_verified: boolean; last_ping_at: string | null;
}
interface VenueRow {
  id: string; name: string; zone: string | null; address: string | null; phone: string | null; onboarding_status: string; is_active: boolean;
  shown: boolean;
  claim: { contact_name: string; claimant_role: string; contact_phone: string } | null;
  review: PartnerReview | null;
}
interface KycItem { id: string; kind: Applicant['type']; documents: DocumentRow[]; venue: VenueRow | null; rider: RiderRow | null }
interface Entry extends ApplicantView { phone: string | null; asking?: PartnerApplicant | null }

/** Signed links last five minutes; reuse one for four so approving a photo does not reload the others. */
const LINK_SECONDS = 300;
const REUSE_MS = 240_000;

const DECISION_COPY = {
  KYC_INCOMPLETE: 'Every required document must be approved first.',
  PAPERS_DECISION_REQUIRED: 'Decide on the Onboarding page which papers this service must show.',
  DELIVERY_FEES_MISSING: 'Some areas have no delivery fee for this service.',
  DOCUMENT_SUPERSEDED: 'They sent a newer photo of this document. Refresh to see it.',
  REASON_REQUIRED: 'Write a reason they can act on.',
  PAYOUT_REQUIRED: 'A valid payout account and holder are required.',
  TERMS_REQUIRED: 'Partner terms must be accepted.',
  LOCATION_REQUIRED: 'The restaurant still has no pin on the map. The owner adds it on their application page.',
  MERCHANT_LOGIN_REQUIRED: 'An eligible owner or manager with confirmed email is required.',
};

const plain = (value: string | null | undefined) => value?.replace(/_/g, ' ').trim() || null;
const known = (parts: (string | null | undefined)[]) => parts.filter((part): part is string => !!part);

function entryFor(item: KycItem): Entry {
  const [applicant] = groupApplicants(item.documents);
  if (!applicant || applicant.id !== item.id || applicant.type !== item.kind ||
    item.documents.some(doc => doc.subject_id !== item.id || doc.subject_type !== item.kind)) throw new Error('Wrong documents');
  if (item.kind === 'driver') {
    const rider = item.rider;
    if (!rider || rider.id !== item.id) throw new Error('Missing rider');
    const ready: RiderReadiness = { ...rider, driver_id: rider.id,
      documents: Object.fromEntries(applicant.documents.map(d => [d.doc_type, d.status])) };
    const missing = known([
      !ready.login_ok && 'a working rider login',
      !applicant.allApproved && `approved documents (${applicant.documents.filter(d => d.status === 'approved').length} of 3)`,
      applicant.allApproved && ready.login_ok && !readyForApproval(ready) && 'a document file that opens',
    ].map(part => part || null));
    const last: LastStep = rider.is_verified ? { kind: 'done', text: 'This rider is approved.' }
      : { kind: 'decide', missing, label: 'Approve this rider',
        warning: rider.last_ping_at ? 'This rider was approved before. Check why it was removed.' : null };
    return { applicant, name: rider.name, phone: rider.phone, last,
      details: known([rider.phone, plain(rider.vehicle), rider.plate ? `plate ${rider.plate}` : 'no plate saved']) };
  }

  const venue = item.venue;
  if (!venue || venue.id !== item.id) throw new Error('Missing restaurant');
  const { claim, shown, onboarding_status: status } = venue;
  const applied = status === 'submitted' || status === 'rejected';
  const review = verifiedReview(venue.id, venue.review);
  const asking = review?.applicant;
  let last: LastStep;
  let visibleDocs = applicant;
  if (typeof shown !== 'boolean' || claim === undefined) last = { kind: 'unknown' };
  else if (claim) last = { kind: 'claim', shown };
  else if (shown || (venue.is_active && applied)) last = { kind: 'pending', shown, status };
  else if (applied) {
    const own = review?.checklist;
    if (own?.service) visibleDocs = { ...applicant, allApproved: own.docs_decided === true && !own.missing_docs?.length,
      missing: (own.missing_docs ?? []).filter(type => !applicant.documents.some(d => d.doc_type === type)) };
    last = !own || !asking ? { kind: 'unknown' } : {
      kind: 'decide', papersNeeded: own.docs_required !== false,
      advice: `Asking: ${applicantLine(asking)}. ${checkAdvice(asking)}`, missing: missingForApproval(own),
      warning: thinMenuWarning(own.priced_items), label: 'Approve and publish closed', status,
    };
  } else if (status === 'approved') last = { kind: 'done', text: venue.is_active
    ? 'This restaurant is approved and visible to customers.' : 'The owner is linked. Publish it closed in Menu when it is ready.' };
  else if (venue.is_active && status !== 'live') last = { kind: 'unknown' };
  else last = { kind: 'done', text: 'No application or claim is open for this restaurant.' };
  return {
    applicant: visibleDocs, name: venue.name, phone: claim?.contact_phone ?? null, last, asking,
    details: known([claim && `${claim.contact_name} (${claim.claimant_role}) ${claim.contact_phone}`, plain(venue.zone), venue.address, venue.phone]),
  };
}

export default function DocumentReviewPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const { key, tab: selected, page, id, kind } = usePartnerView();
  const filter = selected === 'all' || kind ? 'all' : 'waiting';
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReadyResult | null>(null);
  const links = useRef(new Map<string, { url: string; at: number }>());
  const photoAttempt = useRef(0);

  const read = useCallback(async (freshLinks: boolean) => {
    const supabase = createSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('admin_kyc_page', {
      p_waiting: filter === 'waiting', p_page: page, p_kind: kind, p_id: id,
    });
    if (error) throw error;
    const { items, total } = checkedPage<KycItem>(data, page);
    if (items.some(row => kind && (row.kind !== kind || row.id !== id)) ||
      !Number.isSafeInteger(data.waiting) || data.waiting < 0 || data.waiting > total ||
      (filter === 'waiting' && data.waiting !== total)) throw new Error('Invalid document page');
    const entries = items.map(entryFor);
    const now = Date.now();
    const wanted = entries.flatMap(entry => entry.applicant.documents.map(d => d.storage_path));
    const stale = wanted.filter(path => freshLinks || now - (links.current.get(path)?.at ?? 0) > REUSE_MS);
    if (stale.length) {
      const signed = await supabase.storage.from('kyc').createSignedUrls(stale, LINK_SECONDS);
      for (const path of stale) links.current.delete(path);
      for (const row of signed.data ?? []) if (row.path && row.signedUrl) links.current.set(row.path, { url: row.signedUrl, at: now });
    }
    if (freshLinks) photoAttempt.current++;
    const urls = Object.fromEntries(wanted.flatMap(path => { const link = links.current.get(path); return link ? [[path, link.url]] : []; }));
    return { entries, total, waiting: data.waiting as number, urls, attempt: photoAttempt.current };
  }, [filter, page, id, kind]);
  const { load, state, data } = usePartnerPage(key, phase.state === 'ready', read);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase.from('users').select('role, display_name').eq('id', session.user.id).single();
      if (cancelled) return;
      if ((me?.role as string | undefined) !== 'admin') setPhase({ state: 'unauthorized' });
      else setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();
    return () => { cancelled = true; };
  }, [router]);

  const ready = phase.state === 'ready';
  useEffect(() => {
    if (!ready) return;
    // Coming back from WhatsApp or another tab is when new photos have arrived.
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [ready, load]);

  /** The rider's own mobile, or the owner's; never the restaurant's public line. */
  const contactFor = async (entry: Entry): Promise<string | null> => {
    if (entry.phone || entry.applicant.type === 'driver') return entry.phone;
    const { data, error } = await createSupabaseBrowserClient().rpc('admin_partner_contact', { p_restaurant_id: entry.applicant.id });
    return error ? null : (data as string | null);
  };

  const review = async (entry: Entry, doc: DocumentRow, approve: boolean, reason: string | null) => {
    if (busy || state !== 'ready' || !data?.entries.includes(entry)) return;
    setBusy(true);
    setResult(null);
    try {
      const { error } = await createSupabaseBrowserClient().rpc('review_kyc_document', {
        p_document_id: doc.id, p_approve: approve, p_note: reason,
      });
      if (error) toast(safeDisplayError(error, { fallback: 'Could not review this document. Refresh and try again.', known: DECISION_COPY }), 'error');
      else {
        toast(approve ? 'Approved' : 'Rejected', 'success');
        if (!approve) setResult({
          who: entry.name, phone: await contactFor(entry),
          message: { kind: 'document_rejected', subject: doc.subject_type, document: doc.doc_type, reason },
        });
      }
    } catch {
      toast('Could not confirm the decision. Check the current status before trying again.', 'error');
    } finally {
      await load();
      setBusy(false);
    }
  };

  const finish = async (entry: Entry) => {
    if (busy || state !== 'ready' || !data?.entries.includes(entry) || entry.last.kind !== 'decide' || entry.last.missing.length) return;
    const rider = entry.applicant.type === 'driver';
    if (!window.confirm(rider
      ? `${entry.last.warning ? entry.last.warning + '\n\n' : ''}Approve ${entry.name} to deliver? They can go online as soon as you do.`
      : `${entry.last.warning ? entry.last.warning + '\n\n' : ''}${approvalQuestion(entry.name, entry.asking ?? null)}`)) return;
    setBusy(true);
    setResult(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = rider
        ? await supabase.rpc('admin_set_driver_state', { p_driver_id: entry.applicant.id, p_verified: true, p_active: true })
        : await supabase.rpc('approve_restaurant', { p_restaurant_id: entry.applicant.id, p_decision: 'approve', p_reason: null });
      if (error) toast(safeDisplayError(error, { fallback: 'Could not approve. Refresh and check what is missing.', known: DECISION_COPY }), 'error');
      else {
        toast(rider ? `${entry.name} can deliver now.` : `${entry.name} is visible and closed. The kitchen opens when ready.`, 'success');
        setResult({ who: entry.name, phone: await contactFor(entry), message: { kind: rider ? 'rider_approved' : 'restaurant_live' } });
      }
    } catch {
      toast('Could not confirm the decision. Check the current status before trying again.', 'error');
    } finally {
      await load();
      setBusy(false);
    }
  };

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <header className="flex items-center justify-between border-b border-line bg-white px-6 py-4">
          <Skeleton className="h-5 w-40" />
        </header>
        <div className="mx-auto max-w-5xl space-y-3 p-6">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-64 w-full" />)}
        </div>
      </main>
    );
  }

  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Admin only</h1>
          <p className="mt-2 text-ink2">Document review requires an admin account.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold">Back to dispatch</Link>
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  const tab = (value: 'waiting' | 'all', label: string) => (
    <button type="button" disabled={busy} onClick={() => { setResult(null); changeView(value, 0, true); }} aria-pressed={filter === value}
      className={`min-h-[44px] rounded-lg px-3.5 py-2 text-sm font-semibold ${filter === value ? 'bg-accent text-white' : 'border border-line'}`}>{label}</button>
  );

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <h1 className="text-lg font-extrabold">KYC</h1>
          <div className="text-xs text-ink3">Documents and final approval, one applicant at a time · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl space-y-3 p-3 [overflow-wrap:anywhere] sm:space-y-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          {tab('waiting', 'To do')}
          {tab('all', 'All')}
          <button type="button" disabled={busy} className="min-h-[44px] rounded-lg border border-line px-3.5 py-2 text-sm disabled:opacity-40" onClick={() => void load(true)}>Refresh</button>
          <Link className="ms-auto text-sm underline" href={kind === 'driver' ? `/riders/?driver=${id}` : '/riders'}>Riders &amp; logins</Link>
        </div>

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}

        {kind && <button disabled={busy} className="min-h-[44px] underline" onClick={() => changeView('all', 0, true)}>All applicants</button>}
        {data && <div className="flex flex-wrap items-center gap-2 text-sm">
          <strong>{data.waiting} to do</strong>
          <QueuePages total={data.total} busy={busy} label="Document pages" />
        </div>}
        {state === 'loading' && <p role="status">Checking documents…</p>}
        {state === 'failed' ? (
          <p role="alert" className="rounded-2xl border border-line bg-white p-6 text-center">Could not verify the documents. Refresh to check the latest decisions.</p>
        ) : !data ? null : data.total === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
            {kind ? 'No current documents for this applicant. They may have been removed or have no uploads.' : filter === 'waiting' ? 'Nothing is waiting for you.' : 'No documents yet.'}
          </div>
        ) : data.entries.map(entry => (
          <ApplicantCard key={entry.applicant.key} view={entry} urls={data.urls} photoAttempt={data.attempt} busy={busy || state !== 'ready'}
            onReview={(doc, approve, reason) => void review(entry, doc, approve, reason)}
            onFinish={() => void finish(entry)} onReload={() => void load(true)} />
        ))}
      </div>
    </main>
  );
}
