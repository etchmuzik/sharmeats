'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type ReadyResult } from '../ResultMessageBar';
import { useToast } from '../Toast';

export interface RiderApplication {
  application_id: string; full_name: string; phone: string; area: string | null; vehicle: string;
  status: 'new' | 'contacted' | 'needs_info' | 'approved' | 'rejected'; created_at: string; reviewed_at: string | null;
  provisioned_driver_id: string | null; matching_driver_id: string | null;
  public_state: string; total_count: number;
}
const LABEL: Record<string, string> = {
  new: 'Submitted', contacted: 'Under review', needs_info: 'Needs information', approved: 'Accepted for onboarding',
  rejected: 'Not accepted', onboarding: 'Driver onboarding', verified: 'Driver verified',
};
const areaLabel = (area: string | null) => area?.replace(/_/g, ' ') || 'Area not provided';
const btn = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function RiderApplicationQueue({ refreshToken, onProvision, onResult, disabled }: {
  refreshToken: number; onProvision: (application: RiderApplication) => void; disabled: boolean;
  /** A decision the applicant should hear about, ready to send on WhatsApp. */
  onResult?: (result: ReadyResult) => void;
}) {
  const { toast } = useToast();
  const [rows, setRows] = useState<RiderApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [references, setReferences] = useState<Record<string,string>>({});
  const [showClosed, setShowClosed] = useState(false);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true); setFailed(false);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('admin_rider_applications', { p_include_closed:showClosed, p_offset:offset });
      if (sequence.current !== request) return;
      if (error || !Array.isArray(data)) throw error ?? new Error('Missing application list');
      setRows(data as RiderApplication[]);
      setTotal(Number(data[0]?.total_count ?? 0));
    } catch {
      if (sequence.current !== request) return;
      setRows([]); setTotal(0); setFailed(true);
    } finally { if (sequence.current === request) setLoading(false); }
  }, [showClosed, offset]);
  const invalidate = useCallback(() => { sequence.current++; }, []);
  useEffect(() => { void load(); return invalidate; }, [load, refreshToken, invalidate]);

  async function review(app: RiderApplication, status: RiderApplication['status']) {
    if (busy || disabled || loading) return;
    if (status === 'approved' && (!references[app.application_id]?.trim() || references[app.application_id].trim().length < 6)) return;
    if (status === 'approved' && !window.confirm('Accept this application for onboarding? Next you make their login below. They cannot deliver until their documents are approved.')) return;
    if (status === 'rejected' && !window.confirm('Mark this application not accepted? This decision will be visible through their private status link.')) return;
    setBusy(true);
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_review_rider_application', {
        p_application_id: app.application_id, p_status: status, p_reference: status === 'approved' ? references[app.application_id].trim() : null,
      });
      if (error) throw error;
      toast('Application status saved. No message was sent.', 'success');
      if (status === 'needs_info' || status === 'rejected') {
        onResult?.({ who: app.full_name, phone: app.phone, message: { kind: status === 'rejected' ? 'rider_not_accepted' : 'rider_needs_info' } });
      }
      // Fills in the login form. Making the login stays a separate press.
      if (status === 'approved' && !app.matching_driver_id) onProvision({ ...app, status: 'approved', public_state: 'approved' });
      setReferences(previous => ({ ...previous, [app.application_id]: '' }));
    } catch { toast('Could not confirm the application update. Refresh before retrying.', 'error'); }
    finally { await load(); setBusy(false); }
  }

  async function link(app: RiderApplication) {
    if (busy || disabled || loading || !app.matching_driver_id) return;
    if (!window.confirm('Link this accepted application to the matching rider? Verify the applicant’s identity and phone first. This does not approve or switch on the rider.')) return;
    setBusy(true);
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_link_rider_application', {
        p_application_id: app.application_id, p_driver_id: app.matching_driver_id,
      });
      if (error) throw error;
      toast('Application linked. Driver verification is still separate.', 'success');
    } catch { toast('Could not confirm the link. Check the existing rider and refresh before retrying.', 'error'); }
    finally { await load(); setBusy(false); }
  }

  const visible = rows;
  const blocked = busy || disabled || loading || failed;
  return <section className="rounded-2xl border border-line bg-white p-4 space-y-4" aria-busy={loading || busy}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h2 className="font-bold">Rider applications ({loading || failed ? '…' : total})</h2><p className="mt-1 text-xs text-ink3">Review the applicant’s identity, mobile and vehicle before accepting for onboarding. The private link reflects each status automatically; this is not driver approval. No invitations or messages are sent automatically.</p></div>
      <div className="flex flex-wrap gap-2"><a className={btn} href="https://sharmeats.com/drive/?lang=ar" target="_blank" rel="noopener noreferrer">Application link</a><button type="button" className={btn} onClick={() => void load()} disabled={busy || loading}>Refresh</button></div>
    </div>
    {failed ? <p role="alert" className="text-sm text-red-700">Could not load applications. Verify access and refresh.</p> : loading ? <p role="status" className="text-sm text-ink3">Loading applications…</p> : <>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showClosed} onChange={e => { setOffset(0); setShowClosed(e.target.checked); }} /> Include closed and verified applications</label>
      {!visible.length && <p className="rounded-xl border border-dashed border-line p-4 text-center text-sm text-ink3">No {showClosed ? '' : 'open '}applications.</p>}
      {visible.map(app => <article key={app.application_id} className="rounded-xl border border-line p-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><div className="font-bold break-words">{app.full_name}</div><div className="text-sm text-ink2" dir="ltr">{app.phone} · {app.vehicle} · {areaLabel(app.area)}</div><div className="text-xs text-ink3">Received {new Date(app.created_at).toLocaleString('en-GB',{dateStyle:'medium',timeStyle:'short'})}</div></div>
          <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-bold">{LABEL[app.public_state] ?? 'Unknown'}</span>
        </div>
        {app.provisioned_driver_id ? <p className="text-xs text-ink2">Linked to the rider record. Review the required documents and driver readiness below.</p> : app.status === 'rejected' ? null : <>
          <div className="flex flex-wrap gap-2">
            {app.status!=='contacted' && <button className={btn} disabled={blocked} onClick={() => void review(app,'contacted')}>Start review</button>}
            {app.status!=='needs_info' && <button className={btn} disabled={blocked} onClick={() => void review(app,'needs_info')}>Needs information</button>}
            <button className={btn} disabled={blocked} onClick={() => void review(app,'rejected')}>Not accepted</button>
          </div>
          {app.status === 'approved' ? <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-ink2">Verified the applicant? Issue a login privately, or link their existing matching rider.</p>
            {app.matching_driver_id ? <button className={btn} disabled={blocked} onClick={() => void link(app)}>Link existing rider</button> : <button className="rounded-lg bg-accent px-3 py-2 text-sm font-bold text-white disabled:opacity-50" disabled={blocked} onClick={() => onProvision(app)}>Prepare rider login</button>}
          </div> : <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
            <label className="text-sm">Verification reference (case ID or contact check, no sensitive document details)<input className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm" value={references[app.application_id] ?? ''} onChange={e => setReferences(old => ({ ...old,[app.application_id]:e.target.value }))} maxLength={160} /></label>
            <button className="rounded-lg bg-accent px-3 py-2 text-sm font-bold text-white disabled:opacity-50 self-end" disabled={blocked || (references[app.application_id]?.trim().length ?? 0) < 6} onClick={() => void review(app,'approved')}>Accept for onboarding</button>
          </div>}
        </>}
      </article>)}
      {(offset > 0 || offset + visible.length < total) && <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={btn} disabled={blocked || offset===0} onClick={() => setOffset(Math.max(0,offset-100))}>Previous page</button>
        <span className="text-xs text-ink3 self-center">{offset+1}–{offset+visible.length} of {total}</span>
        <button type="button" className={btn} disabled={blocked || offset+visible.length>=total} onClick={() => setOffset(offset+100)}>Next page</button>
      </div>}
    </>}
  </section>;
}
