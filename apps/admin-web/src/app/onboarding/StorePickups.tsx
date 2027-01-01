'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { safeDisplayError } from '@/lib/displayError';
import type { ServiceReadiness } from '@/lib/onboardingQueue';
import { canRegister, siteLabel, SITE_TYPES, type StorePickup } from '@/lib/storePickups';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useToast } from '../Toast';
import { ShopChecks } from './ShopChecks';
import { PickupPayout } from './PickupPayout';

const field = 'mt-1 w-full rounded-xl border border-line bg-white px-3 py-2 text-base font-normal focus:border-accent';
const button = 'rounded-lg border border-line px-3 py-2 font-bold hover:border-accent hover:text-accent disabled:opacity-40';
const known = {
  MFA_REQUIRED: 'Sign in again with your authenticator code.',
  PICKUP_DRAFT_REQUIRED: 'Only an inactive, closed draft can be registered.',
  PICKUP_ALREADY_LINKED: 'This branch already has a registration or staff link. Check the current record.',
  INVALID_PICKUP_TYPE: 'Choose who operates this pickup site.',
  PROOF_REQUIRED: 'Enter a proof reference of 6 to 160 characters.',
  INVALID_ADDRESS: 'Enter a street address of 6 to 300 characters.',
  INVALID_PHONE: 'Enter an Egyptian mobile number for the site.',
  GEO_OUT_OF_AREA: 'The pin must be inside the service area.',
  PICKUP_ZONE_MISMATCH: 'The pin is in a different zone. Check the selected branch and the actual pickup location.',
  OPERATOR_NOT_ELIGIBLE: 'Check the operator’s verified merchant account again.',
  OPERATOR_PENDING_UPLOADS: 'Resolve this operator’s pending menu uploads first.',
};

type Operator = { operator_profile_id: string; name: string | null; contact: string };

export function PickupRecord({ site }: { site: StorePickup }) {
  return (
    <div className="mt-2 space-y-1 break-words rounded-xl bg-bg p-3">
      <p><strong>{site.site_type && SITE_TYPES[site.site_type]}</strong> · {site.slug}</p>
      <p><bdi>{site.address}</bdi> · {site.phone} · {site.lat}, {site.lng}</p>
      <p>Manager profile · {site.operator_profile_id}</p>
      <p>Proof · <bdi>{site.proof_reference}</bdi></p>
      {!site.registration_current && <p className="font-semibold text-amber-800">Registration needs review. Check the current site and manager against the proof.</p>}
    </div>
  );
}

function RegisterPickup({ site, saving, setSaving, onSaved }: {
  site: StorePickup; saving: boolean; setSaving: (busy: boolean) => void; onSaved: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [operator, setOperator] = useState<Operator | null>(null);
  const [looking, setLooking] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  // A single exact match. Never fetch a directory of staff or create a new account.
  async function findOperator(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (looking || saving || saved) return;
    const contact = String(new FormData(event.currentTarget).get('contact') ?? '').trim();
    setLookupError('');
    setOperator(null);
    if (!contact) return setLookupError('Enter a verified email or mobile number.');
    setLooking(true);
    try {
      const response = await createSupabaseBrowserClient().rpc('admin_store_operator', { p_contact: contact });
      if (response.error) throw response.error;
      if (response.data?.length !== 1 || !response.data[0]?.operator_profile_id) {
        setLookupError('No unique eligible merchant account found. Check the verified sign-in details and any pending claims or menu uploads.');
      } else setOperator({ ...response.data[0], contact });
    } catch (cause) {
      setLookupError(safeDisplayError(cause, { fallback: 'Could not check the operator. Try again.', known }));
    } finally {
      setLooking(false);
    }
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!operator || looking || saving || saved || !canRegister(site)) return;
    const fields = new FormData(event.currentTarget);
    const read = (name: string) => String(fields.get(name) ?? '').trim();
    const kind = read('kind');
    const proof = read('proof'), address = read('address'), phone = read('phone');
    const lat = Number(read('lat')), lng = Number(read('lng'));
    if (kind !== 'warehouse' && kind !== 'partner') return setError(known.INVALID_PICKUP_TYPE);
    if (proof.length < 6 || proof.length > 160) return setError(known.PROOF_REQUIRED);
    if (address.length < 6 || address.length > 300) return setError(known.INVALID_ADDRESS);
    if (!phone) return setError(known.INVALID_PHONE);
    if (!(lat > 0 && lat <= 90 && lng > 0 && lng <= 180)) return setError('Enter both coordinates of the actual pickup site.');
    if (!window.confirm([
      'Submit ' + siteLabel(site) + ' for review?',
      SITE_TYPES[kind] + ' · ' + address + ' · ' + phone,
      'Pin ' + lat + ', ' + lng,
      'Proof · ' + proof,
      'Verified contact · ' + operator.contact,
      'Give ' + (operator.name || 'this operator') + ' (' + operator.operator_profile_id + ') manager access to this branch?',
      'The branch stays inactive and closed. Approval is separate.',
    ].join('\n\n'))) return;
    setSaving(true);
    setError('');
    try {
      const response = await createSupabaseBrowserClient().rpc('admin_register_store_pickup', {
        p_restaurant_id: site.restaurant_id, p_operator_profile_id: operator.operator_profile_id,
        p_site_type: kind, p_proof_reference: proof, p_lat: lat, p_lng: lng, p_address: address, p_phone: phone,
      });
      if (response.error || response.data !== site.restaurant_id) throw response.error;
      setSaved(true);
      toast(siteLabel(site) + ' submitted for review. It stays inactive and closed.', 'success');
    } catch (cause) {
      setError(safeDisplayError(cause, { fallback: 'Could not confirm registration. Check the current record before retrying.', known }));
    } finally {
      // A lost reply may follow a committed registration. Refresh the private record and queue.
      try {
        await onSaved();
      } catch {
        toast('Could not refresh the pickup record. Reload before continuing.', 'error');
      } finally {
        setSaving(false);
      }
    }
  }

  if (saved) return <p role="status">Submitted. Refresh the queue to review this branch.</p>;
  return (
    <>
      <form onSubmit={findOperator} autoComplete="off">
        <fieldset className="flex flex-wrap items-end gap-2" disabled={saving || looking}>
          <label className="min-w-0 flex-1 basis-60 font-semibold">Operator’s verified email or mobile
            <input name="contact" required className={field} onChange={() => { setOperator(null); setLookupError(''); }} />
          </label>
          <button type="submit" className={button}>{looking ? 'Checking…' : 'Find operator'}</button>
        </fieldset>
        {lookupError && <p role="alert" className="mt-2 text-red-600">{lookupError}</p>}
        {operator && <p role="status" className="mt-2 break-words"><strong><bdi>{operator.name || 'No name provided'}</bdi></strong> · {operator.operator_profile_id}</p>}
      </form>
      <form onSubmit={register} autoComplete="off">
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={saving}>
          <legend className="sr-only">Register a pickup site</legend>
          <label className="font-semibold">Site operator
            <select name="kind" required className={field} defaultValue="">
              <option value="">Choose operator type</option>
              {Object.entries(SITE_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="font-semibold">Site mobile number
            <input name="phone" type="tel" required className={field} />
          </label>
          <label className="font-semibold sm:col-span-2">Pickup street address
            <input name="address" required minLength={6} maxLength={300} className={field} />
          </label>
          <p className="text-ink2 sm:col-span-2">Use decimal coordinates from the actual pickup entrance. The pin must be in the selected zone.</p>
          <label className="font-semibold">Latitude
            <input name="lat" type="number" inputMode="decimal" required step="any" min="0" max="90" className={field} />
          </label>
          <label className="font-semibold">Longitude
            <input name="lng" type="number" inputMode="decimal" required step="any" min="0" max="180" className={field} />
          </label>
          <label className="font-semibold sm:col-span-2">Proof of site and operator authorization
            <input name="proof" required minLength={6} maxLength={160} className={field} />
          </label>
          <p className="text-ink2 sm:col-span-2">Check the operator against the signed authorization. Enter the record reference only. Submission grants this operator manager access to this branch. The branch stays inactive and closed until separate review.</p>
          {error && <p role="alert" className="text-red-600 sm:col-span-2">{error}</p>}
          <button type="submit" disabled={!operator || looking || saving} className="rounded-lg bg-ink px-4 py-2 font-bold text-white disabled:opacity-40">
            {saving ? 'Submitting…' : 'Submit pickup for review'}
          </button>
        </fieldset>
      </form>
    </>
  );
}

/** The selected branch may be in the other queue tab. Verify its own checklist. */
function CheckPickupPayout({ site, onSaved }: { site: StorePickup; onSaved: () => Promise<void> }) {
  const { toast } = useToast();
  const [payout, setPayout] = useState<boolean | null>();
  const check = useCallback(async () => {
    setPayout(undefined);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('partner_onboarding_checklist', { p_restaurant_id: site.restaurant_id });
      setPayout(!error && typeof data?.payout_ready === 'boolean' ? data.payout_ready : null);
    } catch {
      setPayout(null);
    }
  }, [site.restaurant_id]);
  useEffect(() => { void check(); }, [check]);
  if (payout === null) return <p role="alert">Could not verify payout status. <button className="underline" onClick={() => void check()}>Check again</button></p>;
  if (payout !== false) return null;
  return <PickupPayout restaurantId={site.restaurant_id} label={siteLabel(site)}
    onSaved={async () => {
      toast('Company account saved for ' + siteLabel(site) + '.', 'success');
      await Promise.all([check(), onSaved()]);
    }} />;
}

export function StorePickups({ sites, services, onSaved }: {
  sites: StorePickup[] | null; services: ServiceReadiness[]; onSaved: () => Promise<void>;
}) {
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const site = sites?.find((candidate) => candidate.restaurant_id === selected);
  const shop = site && services.find((service) => service.service === site.vertical_id)?.shops.find((s) => s.id === site.restaurant_id);

  return (
    <section aria-label="Sharm Eats pickup sites" className="space-y-3 rounded-2xl border border-line bg-white p-4 text-sm">
      <h2 className="font-extrabold">Sharm Eats pickup sites</h2>
      {!sites ? <p role="alert" className="text-amber-800">Could not verify pickup sites. <button className="underline" onClick={() => void onSaved()}>Reload sites</button></p>
        : !sites.length ? <p className="text-ink2">No Sharm Eats branches found.</p>
          : <label className="block font-semibold">Brand and zone
            <select className={field} value={site?.restaurant_id ?? ''} disabled={saving} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Choose a branch</option>
              {sites.map((s) => <option key={s.restaurant_id} value={s.restaurant_id}>{siteLabel(s)} · {s.onboarding_status}</option>)}
            </select>
          </label>}
      {site && (canRegister(site)
        ? <RegisterPickup key={site.restaurant_id} site={site} saving={saving} setSaving={setSaving} onSaved={onSaved} />
        : site.registered ? <PickupRecord site={site} /> : <p>Only an inactive, closed draft can be registered.</p>)}
      {site?.registered === true && site.registration_current === true && site.is_active === false && site.is_open === false
        && (site.onboarding_status === 'submitted' || site.onboarding_status === 'rejected') &&
        <CheckPickupPayout key={site.restaurant_id} site={site} onSaved={onSaved} />}
      {site && shop && <ShopChecks key={shop.id} shop={{ ...shop, name: siteLabel(site) }} service={site.vertical_id} onSaved={onSaved} />}
    </section>
  );
}
