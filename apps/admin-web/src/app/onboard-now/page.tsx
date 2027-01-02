'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { newLogin, onboardRestaurant, type OnboardRequest } from '@/lib/adminAccounts';
import { SERVICE_LABEL, type ShopService } from '@/lib/onboardingQueue';
import { InviteLinks } from '@/components/InviteLinks';
import { LoginCard, type Issued as IssuedLogin } from '@/components/LoginCard';
import { dishCount, parseQuickMenu } from '@/lib/quickMenu';
import { dishRows } from '@/lib/menuDraft';
import { MenuUploadBox } from '@/components/MenuUploadBox';
import { SignOutButton } from '../SignOutButton';
import { useToast } from '../Toast';

/**
 * Sign up a restaurant on the spot — admin only, built for a phone.
 *
 * Standing in the restaurant: pick its listing (or type a new one), check the
 * owner in person, and one tap makes the owner's login and links it. The
 * restaurant stays hidden and closed. The owner then signs in on their own
 * phone and accepts the partner terms themselves; publication still waits for
 * the Onboarding page's approval, which the database refuses until the terms,
 * payout, map pin and a priced menu exist (and the three business papers, while
 * that setting is on).
 */

interface Listing { restaurant_id: string; name: string; zone_name: string | null; address: string | null }
interface Zone { id: string; name_en: string }
interface Issued { restaurantId: string; name: string }
interface MenuDraft extends Issued { text: string }

function readDrafts(key: string): MenuDraft[] {
  try {
    const drafts: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(drafts) ? drafts.filter(d => d && typeof d.restaurantId === 'string'
      && typeof d.name === 'string' && typeof d.text === 'string') : [];
  } catch { return []; }
}

const field = 'w-full rounded-xl border border-line bg-white px-4 py-3 text-base outline-none focus:border-accent';
const label = 'text-sm font-semibold text-ink2';

export default function OnboardNowPage() {
  const router = useRouter();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [allowed, setAllowed] = useState<boolean | null>(null);

  const [zones, setZones] = useState<Zone[]>([]);
  const [draftKey, setDraftKey] = useState('');
  const [drafts, setDrafts] = useState<MenuDraft[]>([]);
  const [application, setApplication] = useState<{ id: number; resume?: MenuDraft }>({ id: 0 });
  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.replace('/login'); return; }
      const { data: me } = await supabase.from('users').select('role').eq('id', session.user.id).single();
      if (me?.role !== 'admin') { setAllowed(false); return; }
      const key = `sharmeats.signup-menus.${session.user.id}`;
      setDraftKey(key);
      setDrafts(readDrafts(key));
      setAllowed(true);
      const { data } = await supabase.from('zones').select('id,name_en').eq('is_active', true).order('name_en');
      setZones((data as Zone[]) ?? []);
    })();
  }, [router, supabase]);

  if (allowed === null) return <main className="min-h-screen bg-bg p-6 text-ink2">Loading…</main>;
  if (!allowed) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg p-6 text-center">
        <div><h1 className="text-xl font-bold">Admin only</h1><div className="mt-4"><SignOutButton /></div></div>
      </main>
    );
  }

  // Keep only menu text, never login, applicant or payout data. A new component
  // also isolates any late geolocation callbacks from the previous signup.
  function saveDraft(draft: MenuDraft) {
    const other = drafts.filter(d => d.restaurantId !== draft.restaurantId);
    const next = draft.text.trim() ? [...other, draft] : other;
    setDrafts(next);
    try {
      if (next.length) sessionStorage.setItem(draftKey, JSON.stringify(next));
      else sessionStorage.removeItem(draftKey);
    } catch { /* The in-memory copy remains available for this visit. */ }
  }

  return <Application key={application.id} zones={zones} resume={application.resume} drafts={drafts}
    saveDraft={saveDraft} restart={resume => setApplication(a => ({ id: a.id + 1, resume }))} />;
}

function Application({ zones, resume, drafts, saveDraft, restart }: {
  zones: Zone[];
  resume?: MenuDraft;
  drafts: MenuDraft[];
  saveDraft: (draft: MenuDraft) => void;
  restart: (resume?: MenuDraft) => void;
}) {
  const { toast } = useToast();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  // Restaurant
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Listing[]>([]);
  const [picked, setPicked] = useState<Listing | null>(null);
  const [isNew, setIsNew] = useState(false);
  // null is a restaurant. Groceries and pharmacies have no listings to search.
  const [service, setService] = useState<ShopService | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [zone, setZone] = useState('');
  const [address, setAddress] = useState('');
  const [geo, setGeo] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);

  // Owner
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [ownerRole, setOwnerRole] = useState<'owner' | 'manager' | null>(null);
  const [proof, setProof] = useState('');

  // Payout (optional now)
  const [payoutMethod, setPayoutMethod] = useState<'' | 'wallet' | 'bank'>('');
  const [holder, setHolder] = useState('');
  const [wallet, setWallet] = useState('');
  const [bankName, setBankName] = useState('');
  const [iban, setIban] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(resume ?? null);
  const [login, setLogin] = useState<IssuedLogin | null>(null);

  // Quick menu
  const [menuText, setMenuText] = useState(resume?.text ?? '');
  const [uploading, setUploading] = useState(false);
  const [menuBusy, setMenuBusy] = useState(false);
  const [menuAdded, setMenuAdded] = useState(0);
  const preview = useMemo(() => parseQuickMenu(menuText), [menuText]);

  useEffect(() => {
    if (issued || picked || isNew) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const { data, error: e } = await supabase.rpc('list_claimable_restaurants', { p_search: query });
      if (!cancelled) setResults(e ? [] : ((data as Listing[]) ?? []).slice(0, 8));
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [issued, query, picked, isNew, supabase]);

  function locate() {
    if (!navigator.geolocation) { setError('This phone cannot share its location. Write the street or landmark instead.'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setLocating(false); setGeo({ lat: Number(p.coords.latitude.toFixed(6)), lng: Number(p.coords.longitude.toFixed(6)) }); },
      () => { setLocating(false); setError('Could not read the location. Write the street or landmark instead; the owner can set the map pin on their own phone.'); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  async function submit() {
    if (!ownerRole || busy) return;
    setError(null);
    const request: OnboardRequest = {
      owner_name: ownerName, owner_phone: ownerPhone, owner_role: ownerRole, proof,
      ...(picked ? { restaurant_id: picked.restaurant_id, phone: phone || undefined }
        : { service: service ?? undefined, name, phone: phone || undefined, zone, lat: geo?.lat, lng: geo?.lng, address: address || undefined }),
      ...(payoutMethod ? {
        payout_method: payoutMethod, payout_holder: holder,
        ...(payoutMethod === 'wallet' ? { payout_wallet: wallet } : { payout_bank_name: bankName, payout_iban: iban }),
      } : {}),
    };
    setBusy(true);
    const result = await onboardRestaurant(supabase, request).catch(() => ({
      ok: false as const, message: 'Could not confirm the login. Check this restaurant before trying again.',
    }));
    setBusy(false);
    if (!result.ok) { setError(result.message); return; }
    setIssued({ restaurantId: result.restaurantId, name: picked?.name ?? name });
    setMenuText(drafts.find(d => d.restaurantId === result.restaurantId)?.text ?? '');
    setLogin({ kind: 'restaurant', who: ownerName.trim(), phone: ownerPhone, recordId: result.restaurantId, profileId: result.profileId,
      email: result.email, linkToken: result.linkToken, password: result.password });
    toast('Owner login made and linked. The restaurant stays closed.', 'success');
  }

  async function showHere() {
    if (!login || busy) return;
    setBusy(true);
    setError(null);
    const result = await newLogin(supabase, { kind: 'restaurant', recordId: login.recordId, profileId: login.profileId }, 'show')
      .catch(() => ({ ok: false as const, message: 'Could not verify this login. Check the account before trying again.' }));
    setBusy(false);
    if (!result.ok) { setError(result.message); return; }
    setLogin({ ...login, email: result.email, linkToken: result.linkToken, password: result.password });
  }

  function changeMenu(text: string) {
    if (!issued) return;
    setMenuText(text);
    saveDraft({ restaurantId: issued.restaurantId, name: issued.name, text });
  }

  async function addMenu() {
    if (!issued || menuBusy || !dishCount(preview)) return;
    const { rows, problems } = dishRows(preview);
    if (problems.length) { setError(problems[0]); return; }
    if (preview.skipped.length) { setError('Correct or remove the unpriced lines before saving.'); return; }
    setMenuBusy(true);
    setError(null);
    try {
      // As on Menu files, use one transaction. A lost reply can be checked
      // against this restaurant, and a retry cannot duplicate existing dishes.
      const { data, error } = await supabase.rpc('import_merchant_menu', {
        p_restaurant_id: issued.restaurantId, p_rows: rows,
      });
      if (error || data?.items_created !== rows.length) throw error ?? new Error('Unconfirmed import');
      setMenuAdded(n => n + rows.length);
      changeMenu('');
      toast(`${rows.length} dishes added. Photos and details can be edited on the Menu page.`, 'success');
    } catch {
      setError(`Could not confirm the import for ${issued.name}. Check the full menu before trying again. Your draft stays with this restaurant.`);
    } finally {
      setMenuBusy(false);
    }
  }

  const canSubmit = !busy && ownerRole && ownerName.trim().length >= 2 && ownerPhone.trim() && proof.trim().length >= 6
    && (picked || (isNew && name.trim().length >= 2 && zone && (geo || address.trim().length >= 5)));

  return (
    <main className="min-h-screen bg-bg pb-16">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-4 py-3 backdrop-blur">
        <Link href="/" className="text-sm font-semibold text-ink2">Dispatch</Link>
        <h1 className="text-lg font-extrabold">Sign up a restaurant</h1>
        <Link href="/onboarding" className="text-sm font-semibold text-accent">Queue</Link>
      </header>

      <div className="mx-auto flex max-w-lg flex-col gap-6 p-4">
        {!issued && (
          <>
            {!!drafts.length && !picked && !isNew && !query && !ownerName && !ownerPhone && !proof && !ownerRole && !payoutMethod && (
              <section className="space-y-2 rounded-xl border border-line bg-white p-3">
                <h2 className="font-bold">Unfinished menus in this tab</h2>
                {drafts.map(draft => <button key={draft.restaurantId} type="button" className="block min-h-11 text-start font-semibold text-accent"
                  onClick={() => restart(draft)}>Resume menu for {draft.name} · {draft.restaurantId.slice(-8)}</button>)}
              </section>
            )}
            <InviteLinks kind="restaurant" />
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-6">
            <section className="flex flex-col gap-3">
              <h2 className="text-base font-bold">1. Which {service ? 'shop' : 'restaurant'}?</h2>
              <div className="flex gap-2">
                {([null, 'grocery', 'pharmacy'] as const).map((s) => (
                  <button key={s ?? 'food'} type="button" aria-pressed={service === s}
                    onClick={() => { setService(s); setPicked(null); setIsNew(s !== null); }}
                    className={`flex-1 rounded-xl border border-line px-3 py-2 font-semibold ${service === s ? 'bg-ink text-white' : 'bg-white'}`}>
                    {s ? SERVICE_LABEL[s] : 'Restaurant'}
                  </button>
                ))}
              </div>
              {service && <p className="text-sm text-ink2">It stays hidden. The Onboarding page shows what a {service} still needs before you can approve it.</p>}
              {picked ? (
                <div className="flex items-center justify-between rounded-xl border border-accent bg-white p-4">
                  <div><p className="font-bold">{picked.name}</p><p className="text-sm text-ink2">{[picked.zone_name, picked.address].filter(Boolean).join(' · ')}</p></div>
                  <button type="button" className="text-sm font-semibold text-accent" onClick={() => setPicked(null)}>Change</button>
                </div>
              ) : isNew ? (
                <>
                  <label className={label} htmlFor="r-name">{service ? 'Shop' : 'Restaurant'} name</label>
                  <input id="r-name" className={field} value={name} onChange={(e) => setName(e.target.value)} />
                  <label className={label} htmlFor="r-zone">Area</label>
                  <select id="r-zone" className={field} value={zone} onChange={(e) => setZone(e.target.value)}>
                    <option value="">Pick the area…</option>
                    {zones.map((z) => <option key={z.id} value={z.id}>{z.name_en}</option>)}
                  </select>
                  <button type="button" onClick={locate} disabled={locating}
                    className="rounded-xl border border-line bg-white px-4 py-3 font-semibold disabled:opacity-50">
                    {locating ? 'Reading location…' : geo ? `Location saved (${geo.lat}, ${geo.lng}). Tap to redo` : 'Use my location (stand inside)'}
                  </button>
                  <label className={label} htmlFor="r-address">Street or landmark (needed if there is no location)</label>
                  <input id="r-address" className={field} value={address} onChange={(e) => setAddress(e.target.value)} />
                  {!service && <button type="button" className="text-sm font-semibold text-ink2" onClick={() => setIsNew(false)}>Search listings instead</button>}
                </>
              ) : (
                <>
                  <input className={field} type="search" placeholder="Search listings by name or area" value={query}
                    onChange={(e) => setQuery(e.target.value)} aria-label="Search listings" />
                  <ul className="flex flex-col gap-2">
                    {results.map((r) => (
                      <li key={r.restaurant_id}>
                        <button type="button" onClick={() => setPicked(r)}
                          className="w-full rounded-xl border border-line bg-white p-3 text-start hover:border-accent">
                          <span className="block font-bold">{r.name}</span>
                          <span className="block text-sm text-ink2">{[r.zone_name, r.address].filter(Boolean).join(' · ')}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="rounded-xl border border-dashed border-line px-4 py-3 font-semibold"
                    onClick={() => { setIsNew(true); setName(query); }}>Not listed: add a new restaurant</button>
                </>
              )}
              {(picked || isNew) && (
                <>
                  <label className={label} htmlFor="r-phone">Restaurant phone (optional, owner’s mobile is used if empty)</label>
                  <input id="r-phone" type="tel" className={field} value={phone} onChange={(e) => setPhone(e.target.value)} />
                </>
              )}
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="text-base font-bold">2. Owner or manager</h2>
              <label className={label} htmlFor="o-name">Full name</label>
              <input id="o-name" className={field} value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
              <label className={label} htmlFor="o-phone">Mobile (their login)</label>
              <input id="o-phone" type="tel" inputMode="tel" className={field} placeholder="010…" value={ownerPhone} onChange={(e) => setOwnerPhone(e.target.value)} />
              <div className="flex gap-2">
                {(['owner', 'manager'] as const).map((r) => (
                  <button key={r} type="button" aria-pressed={ownerRole === r} onClick={() => setOwnerRole(r)}
                    className={`flex-1 rounded-xl border border-line px-4 py-2 font-semibold ${ownerRole === r ? 'bg-ink text-white' : 'bg-white'}`}>
                    {r === 'owner' ? 'Owner' : 'Manager'}
                  </button>
                ))}
              </div>
              <label className={label} htmlFor="o-proof">How you checked them</label>
              <input id="o-proof" className={field} placeholder="e.g. Met at the counter, staff confirmed the owner" value={proof} onChange={(e) => setProof(e.target.value)} />
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="text-base font-bold">3. Payout (can wait)</h2>
              <div className="flex gap-2">
                {([['', 'Later'], ['wallet', 'Wallet'], ['bank', 'Bank']] as const).map(([m, l]) => (
                  <button key={m} type="button" onClick={() => setPayoutMethod(m)}
                    className={`flex-1 rounded-xl border border-line px-3 py-2 font-semibold ${payoutMethod === m ? 'bg-ink text-white' : 'bg-white'}`}>{l}</button>
                ))}
              </div>
              {payoutMethod && (
                <>
                  <input className={field} placeholder="Account holder name" aria-label="Account holder name" value={holder} onChange={(e) => setHolder(e.target.value)} />
                  {payoutMethod === 'wallet' ? (
                    <input className={field} type="tel" placeholder="Wallet number 010…" aria-label="Wallet number" value={wallet} onChange={(e) => setWallet(e.target.value)} />
                  ) : (
                    <>
                      <input className={field} placeholder="Bank name" aria-label="Bank name" value={bankName} onChange={(e) => setBankName(e.target.value)} />
                      <input className={field} placeholder="IBAN (EG…)" aria-label="IBAN" value={iban} onChange={(e) => setIban(e.target.value)} />
                    </>
                  )}
                </>
              )}
            </section>
            </fieldset>
            {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
            <button type="button" disabled={!canSubmit} onClick={() => void submit()}
              className="rounded-xl bg-accent px-4 py-4 text-lg font-bold text-white disabled:opacity-40">
              {busy ? 'Making the login…' : 'Generate login'}
            </button>
            <p className="text-xs text-ink2">This links the login to the restaurant, which stays closed. The owner accepts the partner terms on their own phone.</p>
          </>
        )}

        {issued && (
          <>
            {login && <LoginCard key={login.linkToken ?? login.password} issued={login} busy={busy} onShowHere={() => void showHere()} onClose={() => setLogin(null)} />}
            {!resume && <section className="rounded-2xl border border-accent bg-white p-4">
              <h2 className="text-base font-bold">{issued.name} is linked</h2>
              <p className="mt-1 text-sm text-ink2">It stays closed until you approve it and the owner opens it.</p>
              <ol className="mt-3 list-decimal ps-5 text-sm text-ink2">
                <li>The owner opens the link you send, or you show them the login here.</li>
                <li>Owner accepts the partner terms there.</li>
                <li>Owner adds anything their page still asks for.</li>
                <li>You publish from Onboarding.</li>
              </ol>
            </section>}

            <section className="flex flex-col gap-3">
              <h2 className="text-base font-bold">4. Menu · <bdi>{issued.name}</bdi></h2>
              {resume && !menuAdded && <p role="status" className="text-sm text-ink2">Draft restored. Check the full menu for dishes already saved before adding them.</p>}
              <p className="text-sm text-ink2">Photograph every page or pick the PDF, and make the dishes later. Or skip it: the owner can send it too.</p>
              <MenuUploadBox key={issued.restaurantId} restaurantId={issued.restaurantId} onBusy={setUploading} />
              <h3 className="mt-2 text-sm font-bold">Or type it now</h3>
              <p className="text-sm text-ink2">One dish per line with its price. A line ending in “:” starts a section. Arabic is fine.</p>
              <textarea className={`${field} min-h-48 font-mono`} value={menuText} disabled={menuBusy} onChange={(e) => changeMenu(e.target.value)}
                placeholder={'Sandwiches:\nFoul - 15\nطعمية ٢٠\nDrinks:\nTea 10'} aria-label="Quick menu" />
              <p className="text-sm text-ink2">
                {dishCount(preview)} dishes in {preview.sections.length} sections ready
                {preview.skipped.length > 0 && `, ${preview.skipped.length} lines without a price (lines ${preview.skipped.map((s) => s.line).join(', ')})`}
                {menuAdded > 0 && `. ${menuAdded} saved so far.`}
              </p>
              {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
              <button type="button" disabled={menuBusy || dishCount(preview) === 0} onClick={() => void addMenu()}
                className="rounded-xl bg-accent px-4 py-3 font-bold text-white disabled:opacity-40">
                {menuBusy ? 'Saving…' : `Add ${dishCount(preview)} dishes`}
              </button>
              <Link href={`/menu?restaurant=${encodeURIComponent(issued.restaurantId)}`} className="text-center text-sm font-semibold text-accent">Open full menu editor</Link>
            </section>

            {menuText.trim() && <p className="text-sm text-ink2">This draft stays with {issued.name}. You can resume it here when you start another signup.</p>}
            <button type="button" disabled={busy || menuBusy || uploading}
              className="rounded-xl border border-line bg-white px-4 py-3 font-semibold disabled:opacity-40"
              onClick={() => restart()}>
              Sign up another restaurant
            </button>
          </>
        )}
      </div>
    </main>
  );
}
