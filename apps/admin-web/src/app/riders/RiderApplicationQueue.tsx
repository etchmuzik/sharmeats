'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { type ReadyResult } from '../ResultMessageBar';
import { safeDisplayError } from '@/lib/displayError';
import { useToast } from '../Toast';
import { CHANGE_REFUSED, EditDriver, type Details } from './EditDriver';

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
/** What the admin can confirm with one press. Nothing is chosen for them. */
export const ACCEPT_CHECKS = ['Spoke to them on the phone', 'Met them in person', 'Saw their driving licence', 'Saw their vehicle'];
type Checked = { picked: string[]; other: string };
const NOTHING: Checked = { picked: [], other: '' };
/** The database keeps this with the decision and refuses fewer than 6 characters. */
export const acceptReference = (checked: Checked) =>
  [...ACCEPT_CHECKS.filter(check => checked.picked.includes(check)), checked.other.trim()].filter(Boolean).join('; ');
const accepted = (checked: Checked) => { const { length } = acceptReference(checked); return length >= 6 && length <= 160; };
const btn = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';

export default function RiderApplicationQueue({ refreshToken, onProvision, onResult, loginForm, disabled, deletedDrivers }: {
  refreshToken: number; onProvision: (application: RiderApplication) => void; disabled: boolean;
  /** A decision the applicant should hear about, ready to send on WhatsApp. */
  onResult?: (result: ReadyResult) => void;
  /** The login form for the application being set up, shown on its own card. */
  loginForm?: (application: RiderApplication) => ReactNode;
  /** Drivers an admin deleted but whose records are kept. */
  deletedDrivers?: ReadonlySet<string>;
}) {
  const { toast } = useToast();
  const [rows, setRows] = useState<RiderApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<Record<string,Checked>>({});
  const [asked, setAsked] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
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
    const checked = checks[app.application_id] ?? NOTHING;
    if (status === 'approved' && !accepted(checked)) { setAsked(app.application_id); return; }
    if (status === 'approved' && !window.confirm(`Accept ${app.full_name}? Next you make their login. They cannot deliver until you approve their documents.`)) return;
    if (status === 'rejected' && !window.confirm('Mark this application not accepted? This decision will be visible through their private status link.')) return;
    setBusy(true);
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_review_rider_application', {
        p_application_id: app.application_id, p_status: status, p_reference: status === 'approved' ? acceptReference(checked) : null,
      });
      if (error) throw error;
      toast('Application status saved. No message was sent.', 'success');
      if (status === 'needs_info' || status === 'rejected') {
        onResult?.({ who: app.full_name, phone: app.phone, message: { kind: status === 'rejected' ? 'rider_not_accepted' : 'rider_needs_info' } });
      }
      // Fills in the login form. Making the login stays a separate press.
      if (status === 'approved' && !app.matching_driver_id) onProvision({ ...app, status: 'approved', public_state: 'approved' });
      setAsked(null);
      setChecks(previous => ({ ...previous, [app.application_id]: NOTHING }));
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

  async function change(rpc: string, args: Record<string, unknown>, done: (data: unknown) => string) {
    if (busy || disabled || loading) return;
    setBusy(true);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc(rpc, args);
      if (error) throw error;
      toast(done(data), 'success');
      setEditing(null);
    } catch (error) {
      toast(safeDisplayError(error, { fallback: 'Could not confirm the change. Refresh and check before trying again.', known: CHANGE_REFUSED }), 'error');
    } finally { await load(); setBusy(false); }
  }
  const save = (app: RiderApplication, next: Details) => change('admin_edit_rider_application',
    { p_id: app.application_id, p_name: next.name, p_phone: next.phone, p_area: next.area || null, p_vehicle: next.vehicle },
    data => (data as { review_again?: boolean } | null)?.review_again ? 'Saved. Accept this driver again with the new details.' : 'Saved.');
  function remove(app: RiderApplication) {
    if (window.confirm(`Delete the request from ${app.full_name}? It is erased for good, and their private status link stops working.`)) {
      void change('admin_delete_rider_application', { p_id: app.application_id }, () => 'Request deleted.');
    }
  }

  const visible = rows;
  const blocked = busy || disabled || loading || failed;
  return <section className="rounded-2xl border border-line bg-white p-4 space-y-4" aria-busy={loading || busy}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h2 className="font-bold">Rider applications ({loading || failed ? '…' : total})</h2><p className="mt-1 text-xs text-ink3">Review the applicant’s identity, mobile and vehicle before accepting for onboarding. The private link reflects each status automatically; this is not driver approval. No invitations or messages are sent automatically.</p></div>
      <div className="flex flex-wrap gap-2"><a className={btn} href="https://sharmeats.com/drive/?lang=ar" target="_blank" rel="noopener noreferrer">Application link</a><button type="button" className={btn} onClick={() => void load()} disabled={busy || loading}>Refresh</button></div>
    </div>
    {failed ? <p role="alert" className="text-sm text-red-700">Could not load applications. Verify access and refresh.</p> : loading && !rows.length ? <p role="status" className="text-sm text-ink3">Loading applications…</p> : <>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showClosed} onChange={e => { setOffset(0); setShowClosed(e.target.checked); }} /> Include closed and verified applications</label>
      {!visible.length && <p className="rounded-xl border border-dashed border-line p-4 text-center text-sm text-ink3">No {showClosed ? '' : 'open '}applications.</p>}
      {visible.map(app => <article key={app.application_id} className="rounded-xl border border-line p-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><div className="font-bold break-words">{app.full_name}</div><div className="text-sm text-ink2" dir="ltr">{app.phone} · {app.vehicle} · {areaLabel(app.area)}</div><div className="text-xs text-ink3">Received {new Date(app.created_at).toLocaleString('en-GB',{dateStyle:'medium',timeStyle:'short'})}</div></div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-bold">{LABEL[app.public_state] ?? 'Unknown'}</span>
            {!app.provisioned_driver_id && <>
              <button type="button" className={btn} disabled={blocked} aria-label={`Edit the request from ${app.full_name}`} onClick={() => setEditing(editing === app.application_id ? null : app.application_id)}>Edit</button>
              <button type="button" className="rounded-lg border border-red px-3 py-2 text-sm font-semibold text-red disabled:opacity-50" disabled={blocked} aria-label={`Delete the request from ${app.full_name}`} onClick={() => remove(app)}>Delete</button>
            </>}
          </div>
        </div>
        {editing === app.application_id && !app.provisioned_driver_id && <EditDriver who={app.full_name} busy={blocked}
          start={{ name: app.full_name, phone: app.phone, vehicle: app.vehicle, area: app.area ?? '' }}
          note={app.status === 'approved' ? 'After a new name, number or vehicle you accept this driver again.' : 'Nobody gets a message about this change.'}
          onSave={next => void save(app, next)} onCancel={() => setEditing(null)} />}
        {app.provisioned_driver_id ? <p className="text-sm text-ink2">Login made. Next: they sign in to the Driver app and send three photos. Then <Link className="underline" href="/kyc">check their documents</Link>.</p>
          : app.status === 'rejected' ? null
          : app.status === 'approved' && app.matching_driver_id && deletedDrivers?.has(app.matching_driver_id)
            ? <p className="text-sm text-ink2">This number belongs to a driver you deleted. Press Show deleted drivers below and restore them, then link this request.</p>
          : app.status === 'approved' ? <NextStep app={app} blocked={blocked} form={loginForm?.(app)} onLink={() => void link(app)} onProvision={() => onProvision(app)} onReject={() => void review(app,'rejected')} />
          : <Decision app={app} blocked={blocked} checked={checks[app.application_id] ?? NOTHING} asked={asked === app.application_id}
              onChecked={checked => setChecks(old => ({ ...old, [app.application_id]: checked }))} onReview={status => void review(app,status)} />}
      </article>)}
      {(offset > 0 || offset + visible.length < total) && <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={btn} disabled={blocked || offset===0} onClick={() => setOffset(Math.max(0,offset-100))}>Previous page</button>
        <span className="text-xs text-ink3 self-center">{offset+1}–{offset+visible.length} of {total}</span>
        <button type="button" className={btn} disabled={blocked || offset+visible.length>=total} onClick={() => setOffset(offset+100)}>Next page</button>
      </div>}
    </>}
  </section>;
}

function Decision({ app, blocked, checked, asked, onChecked, onReview }: {
  app: RiderApplication; blocked: boolean; checked: Checked; asked: boolean;
  onChecked: (checked: Checked) => void; onReview: (status: RiderApplication['status']) => void;
}) {
  const ready = accepted(checked);
  const long = acceptReference(checked).length > 160;
  const toggle = (check: string) => onChecked({ ...checked, picked: checked.picked.includes(check) ? checked.picked.filter(c => c !== check) : [...checked.picked, check] });
  return <div className="space-y-3">
    <fieldset className={'rounded-lg border p-3 ' + (asked && !ready ? 'border-accent' : 'border-line')}>
      <legend className="px-1 text-sm font-semibold">What did you check?</legend>
      <div className="flex flex-wrap gap-2">
        {ACCEPT_CHECKS.map(check => <button key={check} type="button" aria-pressed={checked.picked.includes(check)} disabled={blocked} onClick={() => toggle(check)}
          className={'rounded-full border px-3 py-2 text-sm disabled:opacity-50 ' + (checked.picked.includes(check) ? 'border-ink bg-ink font-semibold text-white' : 'border-line')}>{check}</button>)}
      </div>
      <label className="mt-2 block text-sm">Something else (no ID or licence numbers)
        <input className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm" value={checked.other} maxLength={100} onChange={e => onChecked({ ...checked, other: e.target.value })} />
      </label>
      {asked && !ready && <p role="alert" className="mt-2 text-sm text-red-700">{long ? 'Shorten your own words first.' : 'Choose what you checked first, then accept.'}</p>}
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="w-full rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50 sm:w-auto" disabled={blocked} onClick={() => onReview('approved')}>
        {ready ? 'Accept driver' : 'Accept driver: first choose what you checked'}
      </button>
      {app.status !== 'contacted' && <button type="button" className={btn} disabled={blocked} onClick={() => onReview('contacted')}>Start review</button>}
      {app.status !== 'needs_info' && <button type="button" className={btn} disabled={blocked} onClick={() => onReview('needs_info')}>Needs information</button>}
      <button type="button" className={btn} disabled={blocked} onClick={() => onReview('rejected')}>Not accepted</button>
    </div>
  </div>;
}

function NextStep({ app, blocked, form, onLink, onProvision, onReject }: {
  app: RiderApplication; blocked: boolean; form: ReactNode; onLink: () => void; onProvision: () => void; onReject: () => void;
}) {
  if (form) return <>{form}</>;
  return <div className="space-y-2">
    <p className="text-sm text-ink2">{app.matching_driver_id ? 'Accepted. A rider with this phone number already exists. Next: link them.' : 'Accepted. Next: make their login. After that they send their three documents in the Driver app.'}</p>
    <div className="flex flex-wrap gap-2">
      {app.matching_driver_id ? <button type="button" className={btn} disabled={blocked} onClick={onLink}>Link existing rider</button>
        : <button type="button" className="w-full rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50 sm:w-auto" disabled={blocked} onClick={onProvision}>Make their login</button>}
      <button type="button" className={btn} disabled={blocked} onClick={onReject}>Not accepted</button>
    </div>
  </div>;
}
