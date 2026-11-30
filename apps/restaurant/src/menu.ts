import { getSupabase } from './supabase';

/**
 * Menu availability ("86-ing") for the kitchen tablet.
 *
 * The backend computes effective stock at read and checkout time, including
 * timed holds that have expired before the scheduled cleanup runs.
 */

export interface MenuItem {
  id: string;
  restaurant_id: string;
  section_id: string;
  name: string;
  price_egp: number;
  is_available: boolean;
  restock_at: string | null;
  sort_order: number;
}

const MENU_ITEM_SELECT = 'id, restaurant_id, section_id, name, price_egp, is_available:item_in_stock, restock_at, sort_order';

/** All menu items for a restaurant (available and 86'd), ordered for display. */
export async function getMenuItems(restaurantId: string): Promise<MenuItem[]> {
  const { data, error } = await getSupabase()
    .from('menu_items')
    .select(MENU_ITEM_SELECT)
    .eq('restaurant_id', restaurantId)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as MenuItem[];
}

/** Confirm the actual item after both successful and ambiguous write responses. */
export async function setItemAvailability(itemId: string, available: boolean, timer: number | string | null = null) {
  const db = getSupabase();
  let writeError: unknown;
  try {
    const { error } = await db.rpc('merchant_set_menu_item_available', {
      p_item_id: itemId, p_available: available, ...restockArgs(timer),
    });
    writeError = error;
  } catch (error) {
    writeError = error;
  }
  const { data, error } = await db.from('menu_items').select(MENU_ITEM_SELECT).eq('id', itemId).single();
  if (error || !data) throw error ?? writeError ?? new Error('Menu item readback unavailable');
  const item = data as unknown as MenuItem;
  // A lost relative write cannot be distinguished from an older timer on the
  // same dish. Return the readback and let the user see its actual deadline.
  const sameTimer = typeof timer === 'number' ? !writeError && Boolean(item.restock_at)
    : timer && item.restock_at ? Date.parse(timer) === Date.parse(item.restock_at) : timer === item.restock_at;
  return { item, confirmed: item.is_available === available && sameTimer };
}

/** Poll for another tablet's overrides and check a pending timer at its deadline. */
export function menuRefreshDelay(items: MenuItem[], now = Date.now()): number {
  let delay = 60_000;
  for (const item of items) {
    if (item.is_available || !item.restock_at) continue;
    const remaining = Date.parse(item.restock_at) - now;
    if (Number.isFinite(remaining)) delay = Math.min(delay, remaining <= 0 ? 15_000 : remaining + 200);
  }
  return delay;
}

export interface StockGroup {
  id: string;
  name: string;
  modifier_options: { id: string; name: string; is_available: boolean; restock_at: string | null; sort_order: number }[];
}

function restockArgs(timer?: string | number | null) {
  if (typeof timer === 'number') return { p_duration_minutes: timer };
  return timer ? { p_restock_at: timer } : {};
}

export function parseRestockMinutes(input: string): number | null {
  const digits = input.trim().replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660));
  if (!/^\d+$/.test(digits)) return null;
  const value = Number(digits);
  return value >= 1 && value <= 10080 ? value : null;
}

export async function getItemChoices(itemId: string): Promise<StockGroup[]> {
  const { data, error } = await getSupabase().from('modifiers')
    .select('id,name,modifier_options(id,name,is_available:option_in_stock,restock_at,sort_order)')
    .eq('item_id', itemId).order('sort_order').order('id');
  if (error) throw error;
  return ((data ?? []) as StockGroup[]).map(group => ({
    ...group, modifier_options: [...group.modifier_options].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)),
  }));
}

export async function setChoiceAvailability(optionId: string, available: boolean, timer?: string | number): Promise<void> {
  const { error } = await getSupabase().rpc('merchant_set_modifier_option_available', { p_option_id: optionId, p_available: available, ...restockArgs(timer) });
  if (error) throw error;
}

export interface BusyWindow {
  busy_until: string | null;
  busy_extra_minutes: number;
}

export async function getBusyWindow(restaurantId: string): Promise<BusyWindow> {
  const { data, error } = await getSupabase().from('restaurants').select('busy_until,busy_extra_minutes')
    .eq('id', restaurantId).single();
  if (error) throw error;
  return data as BusyWindow;
}

export async function setBusyWindow(restaurantId: string, extra: number, duration: number): Promise<void> {
  const { error } = await getSupabase().rpc('set_busy_mode', {
    p_restaurant_id: restaurantId, p_extra_minutes: extra, p_duration_minutes: duration,
  });
  if (error) throw error;
}
