import { getSupabase } from './supabase';

/**
 * Menu availability ("86-ing") for the kitchen tablet.
 *
 * `menu_items.is_available` is enforced by the place_order RPC (an unavailable
 * item is rejected with ITEM_UNAVAILABLE), so toggling it here instantly stops
 * new orders for a sold-out dish. RLS policy `menu_items_merchant_write`
 * (migration 012) lets a restaurant staffer update their own items.
 */

export interface MenuItem {
  id: string;
  restaurant_id: string;
  section_id: string;
  name: string;
  price_egp: number;
  is_available: boolean;
  sort_order: number;
}

const MENU_ITEM_SELECT = 'id, restaurant_id, section_id, name, price_egp, is_available, sort_order';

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

/** Mark an item in- or out-of-stock ("86" it). RLS scopes this to own items. */
export async function setItemAvailability(itemId: string, available: boolean): Promise<void> {
  const { error } = await getSupabase()
    .from('menu_items')
    .update({ is_available: available })
    .eq('id', itemId).select('id').single();
  if (error) throw error;
}

export interface StockGroup {
  id: string;
  name: string;
  modifier_options: { id: string; name: string; is_available: boolean; restock_at: string | null; sort_order: number }[];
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

export async function setChoiceAvailability(optionId: string, available: boolean, restockAt?: string): Promise<void> {
  const { error } = await getSupabase().rpc('merchant_set_modifier_option_available', { p_option_id: optionId, p_available: available, ...(restockAt && { p_restock_at: restockAt }) });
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
