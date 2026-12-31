'use client';

import { useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import {
  CATEGORY_LABEL, launchChecks, PRODUCT_CATEGORIES, type LaunchChecklist, type ProductCategory, type ServiceShop, type ShopProduct, type ShopService,
} from '@/lib/onboardingQueue';
import { useToast } from '../Toast';

const BUTTON = 'rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:border-accent hover:text-accent disabled:opacity-40';
const KNOWN = {
  MFA_REQUIRED: 'Sign in again with your authenticator code to do this.',
  OWNER_REQUIRED: 'Only the platform owner’s login can sign off a pharmacy.',
  LICENCE_CHANGED: 'The licence changed. Review the latest document before signing off again.',
  PHARMACY_LICENCE_REQUIRED: 'Add the pharmacy licence to the papers a pharmacy must show first.',
  PAPERS_DECISION_REQUIRED: 'Choose which papers a pharmacy must show first.',
  KYC_INCOMPLETE: 'Approve all of this pharmacy’s papers first.',
  REFERENCE_REQUIRED: 'Write what you checked and where it is kept.',
  PRODUCT_CHANGED: 'A product was changed just now, so nothing was saved. Read it again before you review it.',
  NO_MEDICINE: 'Medicine can’t be sold here.',
};

/** One grocery or pharmacy: what to check before launch, its products and, for a pharmacy, its sign-off. */
export function ShopChecks({ shop, service, onSaved }: { shop: ServiceShop; service: ShopService; onSaved: () => Promise<void> }) {
  const { toast } = useToast();
  const [checks, setChecks] = useState<LaunchChecklist | null>(null);
  const [products, setProducts] = useState<ShopProduct[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  async function load() {
    const supabase = createSupabaseBrowserClient();
    const [list, items] = await Promise.all([
      supabase.rpc('admin_launch_checklist', { p_restaurant_id: shop.id }),
      supabase.rpc('admin_shop_products', { p_restaurant_id: shop.id }),
    ]);
    setFailed(Boolean(list.error || items.error));
    setChecks(list.error ? null : list.data as LaunchChecklist);
    setProducts(items.error ? null : items.data as ShopProduct[]);
    setPicked([]);
  }

  async function save(name: string, args: Record<string, unknown>, done: string) {
    setSaving(true);
    const { error } = await createSupabaseBrowserClient().rpc(name, args);
    if (error) toast(safeDisplayError(error, { fallback: 'Could not save this. Please try again.', known: KNOWN }), 'error');
    else toast(done, 'success');
    await Promise.all([load(), onSaved()]);
    setSaving(false);
  }

  function signOff() {
    const documentId = checks?.licence_document_id;
    if (!documentId) return;
    const reference = window.prompt(`Sign off ${shop.name}?\n\nRead the pharmacy licence first. Write its number, how you checked it and where it is kept. This is saved with your name, and a new licence photo needs a new sign-off.`)?.trim();
    if (reference) void save('admin_sign_off_pharmacy', { p_restaurant_id: shop.id, p_reference: reference, p_licence_document_id: documentId }, 'Signed off.');
  }
  function withdraw() {
    const reason = window.prompt(`Take back the sign-off for ${shop.name}?\n\nIt is hidden from customers at once and needs your approval again. Write the reason.`)?.trim();
    if (reason) void save('admin_withdraw_pharmacy_sign_off', { p_restaurant_id: shop.id, p_reason: reason }, 'Sign-off taken back.');
  }
  // The version each product had on this screen goes with it, so one that changed since is refused.
  const review = (chosen: ShopProduct[], category: ProductCategory | null) => void save('admin_review_products',
    { p_restaurant_id: shop.id, p_products: chosen.map(({ id, version }) => ({ id, version })), p_category: category }, category ? 'Review saved. Now ask the owner to choose Mark available now on their Menu page.' : 'Review taken back. It is off sale, and its restock timer is cleared.');
  const chosen = (products ?? []).filter((product) => picked.includes(product.id));

  return (
    <details className="rounded-2xl border border-line bg-white p-4 text-sm" onToggle={(e) => { if (e.currentTarget.open && !checks) void load(); }}>
      <summary className="cursor-pointer font-bold">{shop.name}: launch checklist{service === 'pharmacy' ? ', sign-off' : ''} and products</summary>
      {failed && <p role="alert" className="mt-2 text-red">Could not load this. <button type="button" className="underline" onClick={() => void load()}>Try again</button></p>}
      {!checks && !failed && <p className="mt-2 text-ink2">Loading…</p>}
      {checks && <ul className="mt-2 space-y-1">
        {launchChecks(checks).map((check) => <li key={check.text} className={check.ok ? '' : 'text-amber-800'}>{check.ok ? 'Ready' : 'To do'}: {check.text}</li>)}
      </ul>}
      {checks && <button type="button" className={`mt-2 ${BUTTON}`} disabled={saving} onClick={() => void load()}>Check again</button>}
      {products && <fieldset disabled={saving} className="mt-4 space-y-3 border-t border-line pt-3">
        <legend className="sr-only">Products</legend>
        {service === 'pharmacy' && <p>{shop.signed_off ? 'Its papers are signed off.' : 'Its papers are not signed off yet, so it can’t open.'}{' '}
          <button type="button" className={BUTTON} disabled={!shop.signed_off && !checks?.licence_document_id} onClick={shop.signed_off ? withdraw : signOff}>{shop.signed_off ? 'Take back sign-off' : 'Sign off papers'}</button>
          {!shop.signed_off && !checks?.licence_document_id && <span className="block">Check again once the latest licence has been uploaded and reviewed.</span>}</p>}
        <p className="text-ink2">{service === 'pharmacy' ? 'Personal care and hygiene only, never medicine.' : 'Never medicine, alcohol, tobacco or vapes.'} A product goes on sale only after you review it, and again after any change to it. Each time, the owner then marks it available on their Menu page.</p>
        {products.length === 0 && <p>No products yet.</p>}
        <ul className="space-y-3">
          {products.map((product) => <li key={product.id} className="flex flex-wrap items-center gap-2">
            {!product.prescription && !product.category && <input type="checkbox" className="h-5 w-5" aria-label={`Choose ${product.name}`} checked={picked.includes(product.id)}
              onChange={(e) => setPicked((now) => e.target.checked ? [...now, product.id] : now.filter((id) => id !== product.id))} />}
            {product.image.startsWith('https://') && <img src={product.image} alt="" loading="lazy" className="h-12 w-12 rounded object-cover" />}
            <span className="min-w-40 flex-1"><strong>{product.name}</strong>{product.unit && `, ${product.unit}`}, EGP {product.price_egp}
              {product.barcode && <>, barcode {product.barcode}</>}
              {product.description && <span className="block text-ink2">{product.description}</span>}
              {product.options.length > 0 && <span className="block text-ink2">Options: {product.options.join(', ')}</span>}
              <span className="block">{product.prescription ? 'Needs a prescription, so it is never sold.'
                : product.category ? `Reviewed as ${CATEGORY_LABEL[product.category].toLowerCase()}, ${product.on_sale ? 'on sale' : 'not on sale until the owner marks it available'}.` : 'Not reviewed, not on sale.'}</span></span>
            {!product.prescription && product.category &&
              <button type="button" className={BUTTON} onClick={() => review([product], null)} aria-label={`Take back review of ${product.name}`}>Take back review</button>}
          </li>)}
        </ul>
        {products.some((product) => !product.prescription && !product.category) && <div role="group" aria-label="Review the chosen products" className="flex flex-wrap items-center gap-2">
          <span>{chosen.length === 0 ? 'Tick what you have looked at, then say what it is:' : `${chosen.length} chosen:`}</span>
          {PRODUCT_CATEGORIES[service].map((category) => <button key={category} type="button" className={BUTTON} disabled={chosen.length === 0 || chosen.length > 100}
            onClick={() => review(chosen, category)}>{CATEGORY_LABEL[category]}</button>)}
          {chosen.length > 100 && <span>Up to 100 at a time.</span>}
        </div>}
      </fieldset>}
    </details>
  );
}
