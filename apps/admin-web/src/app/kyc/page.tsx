'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { readyForApproval, type RiderReadiness } from '@/lib/adminAccounts';
import { groupApplicants, thinMenuWarning, type Applicant, type DocumentRow } from '@/lib/documentReview';
import { safeDisplayError } from '@/lib/displayError';
import { missingForApproval, type PartnerChecklist } from '@/lib/onboardingQueue';
import { applicantLine, approvalQuestion, checkAdvice, type PartnerApplicant } from '@/lib/partnerApplicant';
import { loadRestaurantClaims, type RestaurantClaimRow } from '@/lib/restaurantClaims';
import { SignOutButton } from '../SignOutButton';
import { type ReadyResult, ResultMessageBar } from '../ResultMessageBar';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import { ApplicantCard, type ApplicantView, type LastStep } from './ApplicantCard';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

interface RiderRow { id: string; name: string; phone: string | null; vehicle: string; plate: string | null; is_verified: boolean; is_active: boolean; last_ping_at: string | null }
interface VenueRow { id: string; name: string; zone: string | null; address: string | null; phone: string | null; onboarding_status: string; is_active: boolean }

/** A view plus what the actions need, so a press never has to look anything up again. */
interface Entry extends ApplicantView { phone: string | null; finished: boolean; asking?: PartnerApplicant | null }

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

export default function DocumentReviewPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [filter, setFilter] = useState<'waiting' | 'all'>('waiting');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [photoAttempt, setPhotoAttempt] = useState(0);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ReadyResult | null>(null);
  const links = useRef(new Map<string, { url: string; at: number }>());
  const sequence = useRef(0);

  const load = useCallback(async (freshLinks = false) => {
    const request = ++sequence.current;
    const supabase = createSupabaseBrowserClient();
    try {
      const { data, error } = await supabase.from('kyc_documents')
        .select('id, subject_type, subject_id, doc_type, storage_path, status, review_note, created_at')
        .order('created_at', { ascending: false }).limit(1000);
      if (error || !Array.isArray(data)) throw error ?? new Error('Missing documents');
      const applicants = groupApplicants(data as DocumentRow[]);
      const ids = (type: Applicant['type']) => applicants.filter(a => a.type === type).map(a => a.id);
      const [riderIds, venueIds] = [ids('driver'), ids('restaurant')];

      const [riders, readiness, venues, claims, deleted, closed] = await Promise.all([
        riderIds.length ? supabase.from('drivers').select('id, name, phone, vehicle, plate, is_verified, is_active, last_ping_at').in('id', riderIds) : { data: [], error: null },
        riderIds.length ? supabase.rpc('admin_rider_readiness') : { data: [], error: null },
        venueIds.length ? supabase.from('restaurants').select('id, name, zone, address, phone, onboarding_status, is_active').in('id', venueIds) : { data: [], error: null },
        venueIds.length ? loadRestaurantClaims(supabase, 'pending') : [] as RestaurantClaimRow[],
        riderIds.length ? supabase.rpc('admin_removed_partners', { p_kind: 'driver' }) : { data: [], error: null },
        venueIds.length ? supabase.rpc('admin_removed_partners', { p_kind: 'restaurant' }) : { data: [], error: null },
      ]);
      if (riders.error || readiness.error || venues.error || deleted.error || closed.error) throw riders.error ?? readiness.error ?? venues.error ?? deleted.error ?? closed.error;
      const hidden = new Set([...(deleted.data ?? []), ...(closed.data ?? [])] as string[]);
      const riderById = new Map((riders.data as RiderRow[]).map(row => [row.id, row]));
      const readyById = new Map((readiness.data as RiderReadiness[]).map(row => [row.driver_id, row]));
      const venueById = new Map((venues.data as VenueRow[]).map(row => [row.id, row]));
      const claimByVenue = new Map(claims.map(row => [row.restaurant_id, row]));

      const next = await Promise.all(applicants.map(async (applicant): Promise<Entry | null> => {
        if (applicant.type === 'driver') {
          const rider = riderById.get(applicant.id);
          if (!rider || hidden.has(rider.id)) return null;
          const ready = readyById.get(rider.id);
          const missing = known([
            !ready?.login_ok && 'a working rider login',
            !applicant.allApproved && `approved documents (${applicant.documents.filter(d => d.status === 'approved').length} of 3)`,
            applicant.allApproved && ready?.login_ok && !readyForApproval(ready) && 'a document file that opens',
          ].map(part => part || null));
          const last: LastStep = rider.is_verified ? { kind: 'done', text: 'This rider is approved.' }
            : {
              kind: 'decide', missing, label: 'Approve this rider',
              // Approval is only ever taken away on purpose, or because they sent a new photo.
              warning: rider.last_ping_at ? 'This rider was approved before. Check why it was removed.' : null,
            };
          return {
            applicant, name: rider.name, phone: rider.phone, finished: rider.is_verified || (!!rider.last_ping_at && applicant.waiting === 0), last,
            details: known([rider.phone, plain(rider.vehicle), rider.plate ? `plate ${rider.plate}` : 'no plate saved']),
          };
        }
        const venue = venueById.get(applicant.id);
        if (!venue || hidden.has(venue.id)) return null;
        const claim = claimByVenue.get(venue.id);
        const applied = venue.onboarding_status === 'submitted' || venue.onboarding_status === 'rejected';
        let last: LastStep;
        let asking: PartnerApplicant | null = null;
        let shown = applicant;
        if (venue.is_active) last = { kind: 'done', text: 'This restaurant is approved and visible to customers.' };
        else if (applied) {
          const [{ data: checklist, error: checkError }, who] = await Promise.all([
            supabase.rpc('partner_onboarding_checklist', { p_restaurant_id: venue.id }),
            supabase.rpc('admin_partner_applicant', { p_restaurant_id: venue.id }),
          ]);
          asking = who.error ? null : (who.data as PartnerApplicant | null);
          // A grocery or pharmacy has its own list of papers (migration 333).
          const own = checklist as PartnerChecklist | null;
          if (own?.service) shown = { ...applicant, allApproved: own.docs_decided === true && !own.missing_docs?.length,
            missing: (own.missing_docs ?? []).filter(type => !applicant.documents.some(d => d.doc_type === type)) };
          last = checkError || !checklist || !asking ? { kind: 'unknown' } : {
            kind: 'decide', papersNeeded: (checklist as PartnerChecklist).docs_required !== false,
            advice: `Asking: ${applicantLine(asking)}. ${checkAdvice(asking)}`, missing: missingForApproval(checklist as PartnerChecklist),
            warning: thinMenuWarning((checklist as PartnerChecklist).priced_items), label: 'Approve and publish closed',
          };
        } else if (claim) last = { kind: 'claim' };
        else last = {
          kind: 'done', text: venue.onboarding_status === 'approved'
            ? 'The owner is linked. Publish it closed in Menu when it is ready.' : 'No application or claim is open for this restaurant.',
        };
        return {
          applicant: shown, name: venue.name, phone: claim?.contact_phone ?? null, last, asking,
          finished: last.kind === 'done',
          details: known([claim && `${claim.contact_name} (${claim.claimant_role}) ${claim.contact_phone}`, plain(venue.zone), venue.address, venue.phone]),
        };
      }));
      const found = next.filter((entry): entry is Entry => entry !== null);

      // Only the photos that are shown get a link, and only for a few minutes.
      const now = Date.now();
      const wanted = found.filter(entry => filter === 'all' || entry.applicant.waiting > 0 || !entry.finished)
        .flatMap(entry => entry.applicant.documents.map(d => d.storage_path));
      const stale = wanted.filter(path => freshLinks || now - (links.current.get(path)?.at ?? 0) > REUSE_MS);
      if (stale.length) {
        const signed = await supabase.storage.from('kyc').createSignedUrls(stale, LINK_SECONDS);
        for (const path of stale) links.current.delete(path);
        for (const row of signed.data ?? []) if (row.path && row.signedUrl) links.current.set(row.path, { url: row.signedUrl, at: now });
      }
      if (sequence.current !== request) return;
      // A refresh can return the same signed URL. Retry the image even then.
      if (freshLinks) setPhotoAttempt(request);
      setUrls(Object.fromEntries(wanted.flatMap(path => { const link = links.current.get(path); return link ? [[path, link.url]] : []; })));
      setEntries(found);
      setFailed(false);
    } catch (error) {
      if (sequence.current !== request) return;
      setEntries([]);
      setFailed(true);
      toast(safeDisplayError(error, { fallback: 'Could not load the documents. Refresh, or sign in again with your authenticator code.' }), 'error');
    }
  }, [filter, toast]);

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
    void load();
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
    if (busy) return;
    setBusy(true);
    setResult(null);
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
    await load();
    setBusy(false);
  };

  const finish = async (entry: Entry) => {
    if (busy || entry.last.kind !== 'decide' || entry.last.missing.length) return;
    const rider = entry.applicant.type === 'driver';
    if (!window.confirm(rider
      ? `${entry.last.warning ? entry.last.warning + '\n\n' : ''}Approve ${entry.name} to deliver? They can go online as soon as you do.`
      : `${entry.last.warning ? entry.last.warning + '\n\n' : ''}${approvalQuestion(entry.name, entry.asking ?? null)}`)) return;
    setBusy(true);
    setResult(null);
    const supabase = createSupabaseBrowserClient();
    const { error } = rider
      ? await supabase.rpc('admin_set_driver_state', { p_driver_id: entry.applicant.id, p_verified: true, p_active: true })
      : await supabase.rpc('approve_restaurant', { p_restaurant_id: entry.applicant.id, p_decision: 'approve', p_reason: null });
    if (error) toast(safeDisplayError(error, { fallback: 'Could not approve. Refresh and check what is missing.', known: DECISION_COPY }), 'error');
    else {
      toast(rider ? `${entry.name} can deliver now.` : `${entry.name} is visible and closed. The kitchen opens when ready.`, 'success');
      setResult({ who: entry.name, phone: await contactFor(entry), message: { kind: rider ? 'rider_approved' : 'restaurant_live' } });
    }
    await load();
    setBusy(false);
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

  const shown = entries.filter(entry => filter === 'all' || entry.applicant.waiting > 0 || !entry.finished);
  const tab = (value: 'waiting' | 'all', label: string) => (
    <button type="button" onClick={() => setFilter(value)} aria-pressed={filter === value}
      className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${filter === value ? 'bg-accent text-white' : 'border border-line'}`}>{label}</button>
  );

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <h1 className="text-lg font-extrabold">KYC</h1>
          <div className="text-xs text-ink3">Documents and final approval, one applicant at a time · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl space-y-5 p-6">
        <div className="flex flex-wrap items-center gap-2">
          {tab('waiting', 'To do')}
          {tab('all', 'All')}
          <button type="button" disabled={busy} className="rounded-lg border border-line px-3.5 py-2 text-sm disabled:opacity-40" onClick={() => void load(true)}>Refresh</button>
          <Link className="ms-auto text-sm underline" href="/riders">Riders &amp; logins</Link>
        </div>

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}

        {failed ? (
          <p role="alert" className="rounded-2xl border border-line bg-white p-6 text-center">Could not load the documents. Nothing was approved. Refresh to try again.</p>
        ) : shown.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
            {filter === 'waiting' ? 'Nothing is waiting for you.' : 'No documents yet.'}
          </div>
        ) : shown.map(entry => (
          <ApplicantCard key={entry.applicant.key} view={entry} urls={urls} photoAttempt={photoAttempt} busy={busy}
            onReview={(doc, approve, reason) => void review(entry, doc, approve, reason)}
            onFinish={() => void finish(entry)} onReload={() => void load(true)} />
        ))}
      </div>
    </main>
  );
}
