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

const field = 'w-full rounded-xl border border-line bg-white px-4 py-3 text-base outline-none focus:border-accent';
const label = 'text-sm font-semibold text-ink2';

export default function OnboardNowPage() {
  const router = useRouter();
  const { toast } = useToast();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [allowed, setAllowed] = useState<boolean | null>(null);

  // Restaurant
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Listing[]>([]);
  const [picked, setPicked] = useState<Listing | null>(null);
  const [isNew, setIsNew] = useState(false);
  // null is a restaurant. Groceries and pharmacies have no listings to search.
  const [service, setService] = useState<ShopService | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [zone, setZone] = useState('');
  const [address, setAddress] = useState('');
  const [geo, setGeo] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);

  // Owner
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [ownerRole, setOwnerRole] = useState<'owner' | 'manager'>('owner');
  const [proof, setProof] = useState('');

  // Payout (optional now)
  const [payoutMethod, setPayoutMethod] = useState<'' | 'wallet' | 'bank'>('');
  const [holder, setHolder] = useState('');
  const [wallet, setWallet] = useState('');
  const [bankName, setBankName] = useState('');
  const [iban, setIban] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [login, setLogin] = useState<IssuedLogin | null>(null);

  // Quick menu
  const [menuText, setMenuText] = useState('');
  const [menuBusy, setMenuBusy] = useState(false);
  const [menuAdded, setMenuAdded] = useState(0);
  const preview = useMemo(() => parseQuickMenu(menuText), [menuText]);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.replace('/login'); return; }
      const { data: me } = await supabase.from('users').select('role').eq('id', session.user.id).single();
      setAllowed(me?.role === 'admin');
      const { data } = await supabase.from('zones').select('id,name_en').eq('is_active', true).order('name_en');
      setZones((data as Zone[]) ?? []);
    })();
  }, [router, supabase]);

  useEffect(() => {
    if (!allowed || picked || isNew) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      const { data, error: e } = await supabase.rpc('list_claimable_restaurants', { p_search: query });
      if (!cancelled) setResults(e ? [] : ((data as Listing[]) ?? []).slice(0, 8));
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [allowed, query, picked, isNew, supabase]);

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
    const result = await onboardRestaurant(supabase, request);
    setBusy(false);
    if (!result.ok) { setError(result.message); return; }
    setIssued({ restaurantId: result.restaurantId, name: picked?.name ?? name });
    setLogin({ kind: 'restaurant', who: ownerName.trim(), phone: ownerPhone, recordId: result.restaurantId, profileId: result.profileId,
      email: result.email, linkToken: result.linkToken, password: result.password });
    toast('Owner login made and linked. The restaurant stays closed.', 'success');
  }

  async function showHere() {
    if (!login || busy) return;
    setBusy(true);
    setError(null);
    const result = await newLogin(supabase, { kind: 'restaurant', recordId: login.recordId, profileId: login.profileId }, 'show');
    setBusy(false);
    if (!result.ok) { setError(result.message); return; }
    setLogin({ ...login, email: result.email, linkToken: result.linkToken, password: result.password });
  }

  async function addMenu() {
    if (!issued || dishCount(preview) === 0) return;
    setMenuBusy(true);
    setError(null);
    try {
      const { data: existing, error: readErr } = await supabase.from('menu_sections')
        .select('id,name,sort_order').eq('restaurant_id', issued.restaurantId);
      if (readErr) throw readErr;
      let order = Math.max(0, ...((existing ?? []) as { sort_order: number }[]).map((s) => s.sort_order + 1));
      let added = 0;
      for (const section of preview.sections) {
        let sectionId = (existing ?? []).find((s: { name: string }) => s.name.toLowerCase() === section.name.toLowerCase())?.id as string | undefined;
        if (!sectionId) {
          const { data, error: e } = await supabase.from('menu_sections')
            .insert({ restaurant_id: issued.restaurantId, name: section.name, sort_order: order++ }).select('id').single();
          if (e || !data) throw e ?? new Error('section');
          sectionId = data.id as string;
        }
        const { error: e } = await supabase.from('menu_items').insert(section.dishes.map((d, i) => ({
          restaurant_id: issued.restaurantId, section_id: sectionId, name: d.name, price_egp: d.price, sort_order: i,
        })));
        if (e) throw e;
        added += section.dishes.length;
      }
      setMenuAdded((n) => n + added);
      setMenuText('');
      toast(`${added} dishes added. Photos and details can be edited on the Menu page.`, 'success');
    } catch {
      setError('Could not save every dish. Open the Menu page to see what was saved before trying again.');
    } finally {
      setMenuBusy(false);
    }
  }

  if (allowed === null) return <main className="min-h-screen bg-bg p-6 text-ink2">Loading…</main>;
  if (!allowed) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg p-6 text-center">
        <div><h1 className="text-xl font-bold">Admin only</h1><div className="mt-4"><SignOutButton /></div></div>
      </main>
    );
  }

  const canSubmit = !busy && ownerName.trim().length >= 2 && ownerPhone.trim() && proof.trim().length >= 6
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
            <InviteLinks kind="restaurant" />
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
                  <button key={r} type="button" onClick={() => setOwnerRole(r)}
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
            <section className="rounded-2xl border border-accent bg-white p-4">
              <h2 className="text-base font-bold">{issued.name} is linked</h2>
              <p className="mt-1 text-sm text-ink2">It stays closed until you approve it and the owner opens it.</p>
              <ol className="mt-3 list-decimal ps-5 text-sm text-ink2">
                <li>The owner opens the link you send, or you show them the login here.</li>
                <li>Owner accepts the partner terms there.</li>
                <li>Owner adds anything their page still asks for.</li>
                <li>You publish from Onboarding.</li>
              </ol>
            </section>

            <section className="flex flex-col gap-3">
              <h2 className="text-base font-bold">4. Menu</h2>
              <p className="text-sm text-ink2">Photograph every page or pick the PDF, and make the dishes later. Or skip it: the owner can send it too.</p>
              <MenuUploadBox restaurantId={issued.restaurantId} />
              <h3 className="mt-2 text-sm font-bold">Or type it now</h3>
              <p className="text-sm text-ink2">One dish per line with its price. A line ending in “:” starts a section. Arabic is fine.</p>
              <textarea className={`${field} min-h-48 font-mono`} value={menuText} onChange={(e) => setMenuText(e.target.value)}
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
              <Link href={`/menu?restaurant=${issued.restaurantId}`} className="text-center text-sm font-semibold text-accent">Open full menu editor</Link>
            </section>

            <button type="button" className="rounded-xl border border-line bg-white px-4 py-3 font-semibold"
              onClick={() => { setIssued(null); setLogin(null); setPicked(null); setIsNew(false); setQuery(''); setName(''); setPhone(''); setZone(''); setAddress(''); setGeo(null);
                setOwnerName(''); setOwnerPhone(''); setProof(''); setPayoutMethod(''); setHolder(''); setWallet(''); setBankName(''); setIban(''); setMenuAdded(0); setError(null); }}>
              Sign up another restaurant
            </button>
          </>
        )}
      </div>
    </main>
  );
}
