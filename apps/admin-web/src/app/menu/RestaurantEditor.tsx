'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import {
  CUISINES,
  ZONES,
  type Cuisine,
  type Restaurant,
  type Zone,
} from '@/lib/types';
import { Icon } from '../Icon';
import { useToast } from '../Toast';
import { Field, NumberField, Toggle, TextArea } from './fields';
import { RESTAURANT_REFUSED, RestaurantAccess } from './RestaurantAccess';
import { MenuManager, type MenuGuard } from './MenuManager';
import { ShowClosed } from './ShowClosed';
import { buildAdminRestaurantDetailsPayload } from './restaurantUpdatePayload';

/**
 * Full editor for one restaurant: its details form + its menu (sections/items).
 * Saves write straight to Supabase under admin RLS — live in the app instantly.
 */
export function RestaurantEditor({
  restaurant,
  menuGuard,
  onSaved,
  onDeleted,
}: {
  restaurant: Restaurant;
  menuGuard?: RefObject<MenuGuard | null>;
  onSaved: () => void | Promise<void>;
  onDeleted: () => void;
}) {
  const { toast } = useToast();
  const localGuard = useRef<MenuGuard>(null);
  const guard = menuGuard ?? localGuard;
  // Local editable copy; reset whenever a different restaurant is opened.
  const [form, setForm] = useState<Restaurant>(restaurant);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setForm(restaurant);
  }, [restaurant]);

  const set = <K extends keyof Restaurant>(key: K, value: Restaurant[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const toggleCuisine = (c: Cuisine) =>
    setForm((f) => ({
      ...f,
      cuisines: f.cuisines.includes(c)
        ? f.cuisines.filter((x) => x !== c)
        : [...f.cuisines, c],
    }));

  const save = async () => {
    if (saving) return;
    if (!form.name.trim()) {
      toast('Name is required', 'error');
      return;
    }
    if (!form.cover_image.trim()) {
      toast('Cover image URL is required', 'error');
      return;
    }
    setSaving(true);
    const supabase = createSupabaseBrowserClient();
    // Writes route through an admin-gated definer RPC: direct table UPDATE is
    // deliberately narrowed, and this feature-free endpoint cannot reinterpret
    // a stale Gold carousel value as editorial intent.
    const { error } = await supabase.rpc(
      'admin_update_restaurant_details',
      buildAdminRestaurantDetailsPayload(form),
    );
    if (error) {
      setSaving(false);
      toast(safeDisplayError(error, { fallback: 'Could not save this restaurant. Please try again.', known: {
        KYC_INCOMPLETE: 'Review all three business documents before publishing.',
        MENU_EMPTY: 'Add an available item with a price before publishing.',
        APPROVAL_REQUIRED: 'Review this application in Onboarding first.',
        PAYOUT_REQUIRED: 'Verify the payout account before publishing.',
        TERMS_REQUIRED: 'The restaurant must accept the partner terms.',
        MERCHANT_LOGIN_REQUIRED: form.is_active && !restaurant.is_active
          ? 'It has no owner login yet. To show it meanwhile, use Show it as closed.'
          : 'An eligible owner or manager must open from the kitchen dashboard.',
      } }), 'error');
      return;
    }

    // Feature intent has its own explicit write, separate from ordinary details
    // and from Gold eligibility.
    if (form.featured_manual !== restaurant.featured_manual) {
      const { error: editorialError } = await supabase.rpc(
        'admin_set_restaurant_featured_manual',
        {
          p_id: form.id,
          p_featured_manual: form.featured_manual,
        },
      );
      if (editorialError) {
        // The detail save already succeeded. Refresh before reporting the
        // partial failure so this form never claims its toggle was persisted.
        await onSaved();
        setSaving(false);
        toast(
          safeDisplayError(editorialError, {
            fallback: 'Restaurant details saved, but the editorial feature could not be updated. Please try again.',
          }),
          'error',
        );
        return;
      }
    }

    setSaving(false);
    toast(!form.is_active ? 'Saved. Hidden and closed.' : form.is_open ? 'Saved.' : 'Saved. Visible and closed.', 'success');
    await onSaved();
  };

  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    const supabase = createSupabaseBrowserClient();
    const refused = (error: unknown) => toast(safeDisplayError(error, { fallback: 'Could not confirm the change. Refresh and check before trying again.', known: RESTAURANT_REFUSED }), 'error');
    try {
      const { data: now, error: checkError } = await supabase.rpc('admin_restaurant_delete_preview', { p_id: form.id });
      if (checkError || !now) { refused(checkError); return; }
      const facts = now as { live_orders: number; claim_waiting: boolean; keeps_records: boolean };
      if (facts.live_orders > 0) { toast(RESTAURANT_REFUSED.RESTAURANT_HAS_ORDERS, 'error'); return; }
      if (facts.claim_waiting) { toast(RESTAURANT_REFUSED.CLAIM_PENDING, 'error'); return; }
      if (guard.current && !guard.current.canLeave()) return;
      if (!confirm(facts.keeps_records
        ? `Delete ${form.name}? It has a menu, logins, documents or orders, so it is closed and hidden instead of erased. You can restore it later.`
        : `Delete ${form.name}? It is an empty listing, so it is erased for good.`)) return;
      const { data: result, error } = await supabase.rpc('admin_remove_restaurant', { p_id: form.id });
      if (error) { refused(error); return; }
      toast(result === 'deleted' ? `${form.name} was erased.` : `${form.name} was closed and hidden. Its records are kept.`, 'success');
    } finally { setDeleting(false); }
    onDeleted();
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6 pb-24">
      {/* Quick status row — the things you flip most often */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-white p-4">
        <Toggle
          label="Visible in app"
          checked={form.is_active}
          onChange={(v) => setForm((f) => ({ ...f, is_active: v, is_open: false }))}
        />
        {form.is_open ? (
          <button type="button" className="text-sm font-bold underline" onClick={() => set('is_open', false)}>Pause orders on save</button>
        ) : <span className="text-sm text-ink2">Closed. The owner or manager opens from the kitchen dashboard.</span>}
        <Toggle
          label="Tourist-safe"
          checked={form.tourist_safe}
          onChange={(v) => set('tourist_safe', v)}
        />
        <Toggle
          label="Editorial feature"
          checked={form.featured_manual}
          onChange={(v) => set('featured_manual', v)}
        />
      </div>

      <ShowClosed key={`shown-${restaurant.id}`} restaurantId={restaurant.id} name={restaurant.name} visible={restaurant.is_active}
        unsaved={JSON.stringify(form) !== JSON.stringify(restaurant)} onChanged={onSaved} />

      {/* Details */}
      <section className="space-y-4 rounded-2xl border border-line bg-white p-5">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink3">Details</h2>
        <Field label="Name" value={form.name} onChange={(v) => set('name', v)} required />
        <TextArea
          label="Description"
          value={form.description}
          onChange={(v) => set('description', v)}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Cover image URL"
            value={form.cover_image}
            onChange={(v) => set('cover_image', v)}
            required
            placeholder="https://…"
          />
          <Field
            label="Logo URL"
            value={form.logo ?? ''}
            onChange={(v) => set('logo', v || null)}
            placeholder="https://… (optional)"
          />
        </div>
        {form.cover_image && (
          <div
            className="h-32 w-full rounded-xl bg-sand bg-cover bg-center"
            style={{ backgroundImage: `url(${form.cover_image})` }}
          />
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-sm font-semibold text-ink2">Zone</span>
            <select
              value={form.zone}
              onChange={(e) => set('zone', e.target.value as Zone)}
              className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm"
            >
              {ZONES.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </label>
          <Field
            label="Cuisine label"
            value={form.cuisine_label}
            onChange={(v) => set('cuisine_label', v)}
            placeholder="e.g. Egyptian · Koshary"
          />
        </div>

        <div>
          <span className="mb-1.5 block text-sm font-semibold text-ink2">Cuisines</span>
          <div className="flex flex-wrap gap-2">
            {CUISINES.map((c) => {
              const on = form.cuisines.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => toggleCuisine(c)}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                    on ? 'border-accent bg-accent text-white' : 'border-line text-ink2'
                  }`}
                >
                  {c}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Economics */}
      <section className="space-y-4 rounded-2xl border border-line bg-white p-5">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink3">
          Delivery & timing
        </h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <NumberField
            label="Delivery fee (EGP)"
            value={form.delivery_fee_egp}
            onChange={(v) => set('delivery_fee_egp', v)}
          />
          <NumberField
            label="Min order (EGP)"
            value={form.min_order_egp}
            onChange={(v) => set('min_order_egp', v)}
          />
          <NumberField
            label="Prep min (min)"
            value={form.prep_time_low}
            onChange={(v) => set('prep_time_low', v)}
          />
          <NumberField
            label="Prep max (min)"
            value={form.prep_time_high}
            onChange={(v) => set('prep_time_high', v)}
          />
        </div>
        <Field
          label="Promo banner text"
          value={form.promo ?? ''}
          onChange={(v) => set('promo', v || null)}
          placeholder="e.g. -20% today (optional)"
        />
      </section>

      <RestaurantAccess key={form.id} restaurantId={form.id} name={form.name} />

      {/* Use saved visibility. Editing the toggle alone does not publish or hide a menu. */}
      <MenuManager key={restaurant.id} guard={guard} restaurantId={restaurant.id} listed={restaurant.is_active} />

      {/* Sticky save bar */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white/95 px-6 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between">
          <button
            onClick={remove}
            disabled={deleting}
            className="flex items-center gap-1.5 rounded-lg border border-red px-3.5 py-2 text-sm font-semibold text-red disabled:opacity-60"
          >
            <Icon name="trash" size={15} /> Delete
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-lg bg-accent px-6 py-2.5 text-sm font-bold text-white disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}
