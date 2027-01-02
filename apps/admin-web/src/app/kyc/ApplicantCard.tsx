'use client';

import Link from 'next/link';
import { useState } from 'react';
import { MIN_REASON, REJECT_REASONS, reasonIn, savedReason, type Applicant, type DocumentRow } from '@/lib/documentReview';

const DOC_LABEL: Record<string, string> = {
  national_id: 'National ID',
  driving_license: 'Driving licence',
  vehicle_reg: 'Vehicle registration',
  commercial_reg: 'Commercial registration',
  tax_card: 'Tax card',
  food_license: 'Food licence',
  pharmacy_license: 'Pharmacy licence',
  pharmacist_license: 'Pharmacist’s licence',
};

/** What the last step needs, worked out by the page from the database's own checks. */
export type LastStep =
  | { kind: 'done'; text: string }
  | { kind: 'claim'; shown: boolean }
  | { kind: 'pending'; shown: boolean; status: string }
  | { kind: 'unknown' }
  | {
    kind: 'decide'; status?: string; missing: string[]; warning: string | null; label: string;
    /** False while restaurants join without papers; what they sent is then extra. */
    papersNeeded?: boolean;
    /** Who is asking and how to check them. */
    advice?: string;
  };

export interface ApplicantView {
  applicant: Applicant;
  name: string;
  /** What they told us, to compare with the papers. */
  details: string[];
  last: LastStep;
}

const STATUS: Record<DocumentRow['status'], string> = {
  approved: 'bg-green-100 text-green-700', rejected: 'bg-red-100 text-red-700', pending: 'bg-amber-100 text-amber-700',
};
const small = 'min-h-[44px] rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-40';

function RejectForm({ busy, onReject, onCancel }: { busy: boolean; onReject: (reason: string) => void; onCancel: () => void }) {
  const [own, setOwn] = useState('');
  return (
    <div className="mt-3 space-y-2 rounded-xl border border-red-300 p-3">
      <p className="text-sm font-semibold">What should they fix? They see this in Arabic and English.</p>
      <div className="flex flex-wrap gap-2">
        {REJECT_REASONS.map(reason => (
          <button key={reason.label} type="button" disabled={busy} className={small} onClick={() => onReject(savedReason(reason))}>
            {reason.label}
          </button>
        ))}
      </div>
      <label className="block text-sm">Or write it yourself
        <input className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm" dir="auto" maxLength={300}
          value={own} onChange={e => setOwn(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <button type="button" disabled={busy || own.trim().length < MIN_REASON} onClick={() => onReject(own.trim())}
          className="min-h-[44px] rounded-lg border border-red-300 px-3 py-1.5 text-sm font-bold text-red-600 disabled:opacity-40">Send this reason</button>
        <button type="button" className={small} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/**
 * Everything about one applicant in one place: what they told us, their three
 * documents side by side, and the last step. Each photo still has to open and be
 * approved on its own, and the last step is a separate, confirmed press.
 */
export function ApplicantCard({ view, urls, photoAttempt, busy, onReview, onFinish, onReload }: {
  view: ApplicantView;
  urls: Record<string, string>;
  photoAttempt: number;
  busy: boolean;
  onReview: (doc: DocumentRow, approve: boolean, reason: string | null) => void;
  onFinish: () => void;
  onReload: () => void;
}) {
  const { applicant, last } = view;
  const onboarding = `/onboarding/?restaurant=${applicant.id}${'status' in last && last.status === 'rejected' ? '&tab=rejected' : ''}`;
  const [loaded, setLoaded] = useState<Record<string, { url: string; attempt: number; ok: boolean }>>({});
  const [rejecting, setRejecting] = useState<string | null>(null);

  // Only a successful preview of this version of the current document counts.
  const opened = (doc: DocumentRow) => {
    const result = loaded[doc.id];
    return result?.attempt === photoAttempt && result.url === urls[doc.storage_path] ? result.ok : undefined;
  };
  const failed = applicant.documents.some(doc => !urls[doc.storage_path] || opened(doc) === false);
  const papersNeeded = last.kind !== 'decide' || last.papersNeeded !== false;
  const photosReady = !papersNeeded || (applicant.allApproved && applicant.documents.every(doc => opened(doc) === true));
  const photoHelp = failed || !applicant.allApproved
    ? 'Refresh to check every current photo before approving.'
    : 'Waiting for every photo to open. Select Refresh if a photo is stuck.';

  return (
    <article aria-label={view.name} className="rounded-2xl border border-line bg-white p-4">
      <header>
        <h2 className="font-bold">{view.name} <span className="text-xs font-normal text-ink3">({applicant.type === 'driver' ? 'rider' : 'restaurant'})</span></h2>
        <p className="text-sm text-ink2">{view.details.join(' · ')}</p>
        <p className="mt-1 text-xs text-ink3">Check that the name, the type of document and the date on each paper match.</p>
      </header>

      <div className="mt-3 grid gap-3 md:grid-cols-3">
        {applicant.documents.map(doc => {
          const url = urls[doc.storage_path];
          const record = (ok: boolean) => setLoaded(current => ({
            ...current, [doc.id]: { url, attempt: photoAttempt, ok },
          }));
          return (
            <section key={doc.id} aria-label={DOC_LABEL[doc.doc_type] ?? doc.doc_type} className="rounded-xl border border-line p-3">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold">{DOC_LABEL[doc.doc_type] ?? doc.doc_type}</h3>
                <span className={'rounded-full px-2 py-0.5 text-xs font-bold ' + STATUS[doc.status]}>{doc.status}</span>
              </div>
              {doc.status === 'rejected' && doc.review_note && <p className="mt-1 text-xs text-ink3">{reasonIn(doc.review_note, false)}</p>}
              {url && (
                <a href={url} target="_blank" rel="noreferrer" className="mt-2 block" title="Open full size">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img key={photoAttempt} src={url} alt={DOC_LABEL[doc.doc_type] ?? doc.doc_type}
                    onLoad={() => record(true)}
                    onError={() => record(false)}
                    className="h-48 w-full rounded-lg border border-line object-contain" />
                </a>
              )}
              {(!url || opened(doc) === false) && (
                <button type="button" onClick={onReload} className="mt-2 text-sm underline">Photo did not open. Load it again</button>
              )}
              {doc.status === 'pending' && rejecting !== doc.id && (
                <div className="mt-3 flex flex-wrap justify-between gap-3">
                  <button type="button" disabled={busy || !url || !opened(doc)} onClick={() => onReview(doc, true, null)}
                    className="min-h-[44px] rounded-lg bg-green-600 px-3 py-1.5 text-sm font-bold text-white disabled:opacity-40">Approve</button>
                  <button type="button" disabled={busy} onClick={() => setRejecting(doc.id)}
                    className="min-h-[44px] rounded-lg border border-red-300 px-3 py-1.5 text-sm font-bold text-red-600 disabled:opacity-40">Reject</button>
                </div>
              )}
              {doc.status === 'pending' && rejecting === doc.id && (
                <RejectForm busy={busy} onCancel={() => setRejecting(null)}
                  onReject={reason => { setRejecting(null); onReview(doc, false, reason); }} />
              )}
            </section>
          );
        })}
        {applicant.missing.map(type => (
          <section key={type} className="rounded-xl border border-dashed border-line p-3 text-sm text-ink3">
            {DOC_LABEL[type] ?? type}: {papersNeeded ? 'not sent yet' : 'not sent, and not needed'}
          </section>
        ))}
      </div>

      <footer className="mt-4 border-t border-line pt-3 text-sm">
        {last.kind === 'done' && <p className="text-green-700">{last.text}</p>}
        {last.kind === 'unknown' && <p className="text-amber-800">Could not check the last step. Refresh before approving.</p>}
        {(last.kind === 'claim' || last.kind === 'pending') && last.shown && (
          <p className="font-semibold text-amber-800">Listed closed · approval pending</p>
        )}
        {last.kind === 'pending' && (
          <p className="text-ink2">{last.status === 'submitted' || last.status === 'rejected'
            ? <>Review this application on <Link className="underline" href={onboarding}>Onboarding</Link>.</>
            : <>Waiting for the owner to apply. <Link className="underline" href={`/menu/?restaurant=${applicant.id}`}>Check listing</Link></>}</p>
        )}
        {last.kind === 'claim' && (
          <p className="text-ink2">This owner is claiming an existing listing. Finish on <Link className="underline" href={`/claims/?restaurant=${applicant.id}`}>Restaurant claims</Link>.</p>
        )}
        {last.kind === 'decide' && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className={last.missing.length || !photosReady ? 'text-amber-800' : 'text-green-700'}>
                {last.missing.length ? `Still missing: ${last.missing.join(', ')}.` : photosReady ? 'Everything is in. Ready for the last step.' : photoHelp}
              </p>
              {last.warning && <p className="text-amber-800">{last.warning}</p>}
              {last.advice && <p className="text-ink2">{last.advice}</p>}
              {applicant.type === 'restaurant' && (
                <p className="text-ink3">Commission starts at the standard 15%. Record a signed rate on <Link className="underline" href={onboarding}>Onboarding</Link> before this step.</p>
              )}
            </div>
            <button type="button" disabled={busy || last.missing.length > 0 || !photosReady} onClick={onFinish}
              className="min-h-[44px] rounded-lg bg-ink px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{last.label}</button>
          </div>
        )}
      </footer>
    </article>
  );
}
