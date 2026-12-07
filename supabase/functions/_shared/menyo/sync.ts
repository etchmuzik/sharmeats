/**
 * Fetch → validate → convert → preview or apply, for one linked restaurant.
 * Used by `menyo-merchant` (review + apply) and `menyo-dispatch` (auto-sync).
 *
 * FX policy (decision D5): Menyo prices in another currency are converted with
 * the active SharmEats fx_rates row. A missing or stale rate refuses the sync
 * rather than guessing, because the result is what customers are charged.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { MenyoClient } from './client.ts';
import { convertMenu, diffMenu, menuFingerprint, parseMenyoMenu, type MenuDiff, type SyncWarning } from './menu.ts';

export type SyncOutcome =
  | { ok: true; mode: 'preview'; currency: string; rate: number; diff: MenuDiff; warnings: SyncWarning[]; placeName: string; fingerprint: string }
  | { ok: true; mode: 'apply'; summary: Record<string, unknown>; warnings: SyncWarning[]; unchanged?: boolean }
  | { ok: false; code: string; message: string };

const failure = (code: string, message: string): SyncOutcome => ({ ok: false, code, message });

export async function fxRate(admin: SupabaseClient, currency: string): Promise<{ rate: number } | { error: string; message: string }> {
  if (currency === 'EGP') return { rate: 1 };
  const { data, error } = await admin
    .from('fx_rates')
    .select('rate, stale_after')
    .eq('base_currency', 'EGP')
    .eq('quote_currency', currency)
    .eq('status', 'active')
    .maybeSingle();
  if (error || !data) {
    return { error: 'FX_RATE_MISSING', message: `There is no ${currency}→EGP rate in SharmEats. Ask ops to set one in admin → FX.` };
  }
  if (new Date(data.stale_after).getTime() < Date.now()) {
    return { error: 'FX_RATE_STALE', message: `The ${currency}→EGP rate is out of date. Ask ops to refresh it before syncing.` };
  }
  return { rate: Number(data.rate) };
}

export async function runMenuSync(input: {
  admin: SupabaseClient;
  client: MenyoClient;
  restaurantId: string;
  mode: 'preview' | 'apply';
  /** Auto-sync sends the last ETag so an unchanged menu costs nothing. */
  useEtag?: boolean;
  /** Apply only if the menu still matches the preview a person reviewed. */
  expectedFingerprint?: string;
}): Promise<SyncOutcome> {
  const { admin, client, restaurantId, mode } = input;
  const { data: link } = await admin
    .from('menyo_links')
    .select('menyo_link_id, status, menu_sharing_enabled, last_sync_etag')
    .eq('restaurant_id', restaurantId)
    .maybeSingle();
  if (!link || link.status !== 'active') return failure('MENYO_NOT_CONNECTED', 'This restaurant is not connected to Menyo.');
  if (!link.menu_sharing_enabled) return failure('MENU_SHARING_DISABLED', 'The venue has turned off menu sharing on Menyo.');

  const res = await client.getMenu(link.menyo_link_id, input.useEtag ? link.last_sync_etag : null);
  if (!res.ok) {
    await record(admin, restaurantId, null, null, `${res.code}: ${res.message}`, mode);
    return failure(res.code, res.message);
  }
  if (res.status === 304) {
    await record(admin, restaurantId, res.etag ?? link.last_sync_etag, null, null, mode);
    return { ok: true, mode: 'apply', summary: { unchanged: true }, warnings: [], unchanged: true };
  }
  const parsed = parseMenyoMenu(res.data);
  if (!parsed.ok) {
    await record(admin, restaurantId, null, null, `MENYO_MENU_INVALID: ${parsed.error}`, mode);
    return failure('MENYO_MENU_INVALID', `Menyo sent a menu SharmEats can't read (${parsed.error}).`);
  }
  const fx = await fxRate(admin, parsed.menu.place.currency);
  if ('error' in fx) {
    await record(admin, restaurantId, null, null, `${fx.error}: ${fx.message}`, mode);
    return failure(fx.error, fx.message);
  }
  const { menu, warnings } = convertMenu(parsed.menu, fx.rate);
  const fingerprint = await menuFingerprint(menu);

  if (mode === 'preview') {
    const [sections, items] = await Promise.all([
      admin.from('menu_sections').select('id, name, external_ref').eq('restaurant_id', restaurantId),
      admin.from('menu_items').select('id, section_id, name, price_egp, is_available, description, external_ref').eq('restaurant_id', restaurantId),
    ]);
    if (sections.error || items.error) return failure('CATALOG_UNREADABLE', 'Could not read the current menu.');
    return {
      ok: true,
      mode: 'preview',
      currency: parsed.menu.place.currency,
      rate: fx.rate,
      diff: diffMenu(menu, { sections: sections.data ?? [], items: items.data ?? [] }),
      warnings,
      placeName: parsed.menu.place.name,
      fingerprint,
    };
  }

  if (input.expectedFingerprint && input.expectedFingerprint !== fingerprint) {
    // Not a sync error: nothing was applied, the reviewer just needs the new diff.
    return failure('MENU_CHANGED', "Menyo's menu changed since you reviewed it. Review the new changes, then apply.");
  }

  const { data: summary, error } = await admin.rpc('apply_menyo_menu_sync', { p_restaurant_id: restaurantId, p_menu: menu });
  if (error) {
    const message = (error.message ?? 'Sync failed').replace(/^MENYO_SYNC_INVALID:\s*/, '');
    await record(admin, restaurantId, null, null, `SYNC_FAILED: ${message}`, mode);
    return failure('SYNC_FAILED', message);
  }
  const full = { ...(summary as Record<string, unknown>), warnings: warnings.length };
  await record(admin, restaurantId, res.etag, full, null, mode);
  return { ok: true, mode: 'apply', summary: full, warnings };
}

async function record(
  admin: SupabaseClient,
  restaurantId: string,
  etag: string | null,
  summary: Record<string, unknown> | null,
  error: string | null,
  mode: 'preview' | 'apply',
) {
  // A preview that fails is worth surfacing; a successful preview changes nothing.
  if (mode === 'preview' && !error) return;
  await admin.rpc('menyo_record_sync', { p_restaurant_id: restaurantId, p_etag: etag, p_summary: summary, p_error: error });
}
