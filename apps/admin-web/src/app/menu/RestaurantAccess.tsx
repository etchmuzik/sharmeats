'use client';

import { useCallback, useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { useToast } from '../Toast';
import { newLogin, onboardRestaurant } from '@/lib/adminAccounts';
import { linkIsOpen, phoneOfLogin, signInProblem, type LoginStatus } from '@/lib/loginLinks';
import { LoginCard, type Issued } from '@/components/LoginCard';
import { Field } from './fields';

/** What the database answers when it refuses, in words that say what to do. */
export const RESTAURANT_REFUSED: Record<string, string> = {
  MFA_REQUIRED: 'This needs your authenticator code. Sign out, sign in again with the code, then retry.',
  RESTAURANT_HAS_ORDERS: 'This restaurant has an order in progress. Finish or cancel it first.',
  CLAIM_PENDING: 'An owner’s claim is waiting for this restaurant. Decide it on the Restaurant claims page first.',
  RESTAURANT_REMOVED: 'This restaurant was deleted. Restore it first.',
  RESTAURANT_NOT_FOUND: 'This restaurant is no longer here. Refresh the list.',
  INVALID_PHONE: 'Enter a phone number of 6 to 20 characters.',
  INVALID_ADDRESS: 'Enter the street or a landmark (up to 300 characters). It is needed until there is a map pin.',
  LAST_MANAGER: 'This is the only owner or manager. Hide the restaurant first, or add another owner or manager.',
  LOGIN_NOT_FOUND: 'This login no longer has access. Refresh the page.',
};
const ROLES = [{ value: 'owner', label: 'Owner' }, { value: 'manager', label: 'Manager' }, { value: 'staff', label: 'Staff' }];
interface Login { profile_id: string; email: string; staff_role: string; added_at: string }
const btn = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';

/** Contact details and the people who can sign in for one restaurant. Each has its own Save. */
export function RestaurantAccess({ restaurantId, name }: { restaurantId: string; name: string }) {
  const { toast } = useToast();
  const [contact, setContact] = useState<{ phone: string; address: string } | null>(null);
  const [logins, setLogins] = useState<Login[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signIns, setSignIns] = useState<Map<string, LoginStatus>>(new Map());
  const [issued, setIssued] = useState<Issued | null>(null);
  const [owner, setOwner] = useState({ name: '', phone: '', proof: '' });

  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const [venue, people, status] = await Promise.all([
      supabase.from('restaurants').select('phone, address').eq('id', restaurantId).single(),
      supabase.rpc('admin_restaurant_logins', { p_restaurant_id: restaurantId }),
      supabase.rpc('admin_login_status', { p_kind: 'restaurant' }),
    ]);
    const error = venue.error ?? people.error ?? status.error;
    if (error) {
      setContact(null); setLogins(null);
      setProblem(safeDisplayError(error, { fallback: 'Could not load the contact details and logins. Refresh and try again.', known: RESTAURANT_REFUSED }));
      return;
    }
    setProblem(null);
    setContact({ phone: venue.data?.phone ?? '', address: venue.data?.address ?? '' });
    setLogins((people.data ?? []) as Login[]);
    setSignIns(new Map(((status.data ?? []) as LoginStatus[]).filter(row => row.record_id === restaurantId).map(row => [row.profile_id, row])));
  }, [restaurantId]);
  useEffect(() => { void load(); }, [load]);

  const change = async (rpc: string, args: Record<string, unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    const { error } = await createSupabaseBrowserClient().rpc(rpc, args);
    if (error) toast(safeDisplayError(error, { fallback: 'Could not confirm the change. Refresh and check before trying again.', known: RESTAURANT_REFUSED }), 'error');
    else { toast(done, 'success'); await load(); }
    setBusy(false);
  };

  /** A first login for the owner, made from their mobile number. */
  const generate = async () => {
    if (busy) return;
    setBusy(true); setIssued(null);
    const result = await onboardRestaurant(createSupabaseBrowserClient(), {
      owner_name: owner.name, owner_phone: owner.phone, owner_role: 'owner', proof: owner.proof, restaurant_id: restaurantId,
    });
    if (!result.ok) toast(result.message, 'error');
    else {
      setIssued({ kind: 'restaurant', who: owner.name.trim(), phone: owner.phone, recordId: restaurantId, profileId: result.profileId, email: result.email, linkToken: result.linkToken, password: result.password });
      setOwner({ name: '', phone: '', proof: '' });
    }
    await load();
    setBusy(false);
  };
  const giveLogin = async (login: { profile_id: string; email: string }, who: string, phone: string | null, how: 'link' | 'show') => {
    if (busy) return;
    setBusy(true); setIssued(null);
    const result = await newLogin(createSupabaseBrowserClient(), { kind: 'restaurant', recordId: restaurantId, profileId: login.profile_id }, how);
    if (!result.ok) toast(result.message, 'error');
    else setIssued({ kind: 'restaurant', who, phone, recordId: restaurantId, profileId: login.profile_id, email: result.email, linkToken: result.linkToken, password: result.password });
    await load();
    setBusy(false);
  };
  const newLink = (login: Login) => {
    if (signIns.get(login.profile_id)?.signed_in_at && !window.confirm(`Make a new login for ${login.email}? Their old password stops working and they are signed out until they use the new link.`)) return;
    void giveLogin(login, login.email, phoneOfLogin(login.email), 'link');
  };

  return (
    <section className="space-y-4 rounded-2xl border border-line bg-white p-5">
      <h2 className="text-sm font-bold uppercase tracking-wide text-ink3">Contact and logins</h2>
      {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
      {contact && <form className="space-y-3" onSubmit={e => { e.preventDefault(); void change('admin_edit_restaurant_contact', { p_id: restaurantId, p_phone: contact.phone, p_address: contact.address }, 'Contact details saved.'); }}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Phone" value={contact.phone} onChange={phone => setContact({ ...contact, phone })} />
          <Field label="Address" value={contact.address} onChange={address => setContact({ ...contact, address })} />
        </div>
        <button className={btn} disabled={busy}>Save contact details</button>
      </form>}
      {issued && <LoginCard key={issued.linkToken ?? issued.password} issued={issued} busy={busy} onClose={() => setIssued(null)}
        onShowHere={() => void giveLogin({ profile_id: issued.profileId!, email: issued.email }, issued.who, issued.phone, 'show')} />}
      {logins && (logins.length === 0 ? <form className="space-y-3" onSubmit={e => { e.preventDefault(); void generate(); }}>
        <p className="text-sm text-ink2">Nobody can sign in for this restaurant yet. Check who the owner is, then make their login.</p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Owner’s name" value={owner.name} onChange={next => setOwner({ ...owner, name: next })} />
          <Field label="Owner’s mobile" value={owner.phone} onChange={next => setOwner({ ...owner, phone: next })} />
        </div>
        <Field label="How you checked them (no ID numbers)" value={owner.proof} onChange={next => setOwner({ ...owner, proof: next })} />
        <button className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50" disabled={busy || owner.name.trim().length < 2 || !owner.phone.trim() || owner.proof.trim().length < 6}>Generate login</button>
      </form> : <ul className="space-y-2">
        {logins.map(login => <li key={login.profile_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3">
          <span className="min-w-0 text-sm"><span className="break-all" dir="ltr">{login.email}</span>
            <span className="block text-ink2">{signInProblem(signIns.get(login.profile_id)) ?? 'Has signed in.'}</span></span>
          <span className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={busy} aria-label={`New login link for ${login.email}`} onClick={() => newLink(login)}>New login link</button>
            {linkIsOpen(signIns.get(login.profile_id)) && <button type="button" className={btn} disabled={busy} aria-label={`Cancel the login link of ${login.email}`}
              onClick={() => { setIssued(null); void change('admin_cancel_login_link', { p_profile_id: login.profile_id }, 'Link cancelled. Make a new one when they need it.'); }}>Cancel link</button>}
            <select aria-label={`Role of ${login.email}`} className="rounded-lg border border-line bg-white px-3 py-2 text-sm" disabled={busy} value={login.staff_role}
              onChange={e => void change('admin_change_restaurant_login', { p_restaurant_id: restaurantId, p_profile_id: login.profile_id, p_role: e.target.value }, 'Role saved.')}>
              {ROLES.map(role => <option key={role.value} value={role.value}>{role.label}</option>)}
            </select>
            <button type="button" className="rounded-lg border border-red px-3 py-2 text-sm font-semibold text-red disabled:opacity-50" disabled={busy} aria-label={`Remove ${login.email}`}
              onClick={() => { if (window.confirm(`Remove ${login.email} from ${name}? They can no longer open its dashboard or app.`)) void change('admin_change_restaurant_login', { p_restaurant_id: restaurantId, p_profile_id: login.profile_id, p_role: null }, 'Login removed from this restaurant.'); }}>Remove</button>
          </span>
        </li>)}
      </ul>)}
    </section>
  );
}
