import { catalogPages, groupedReads } from './catalogPages';
import { readMenuGuide } from './menuGuides';
import { getSupabase } from './client';
import { rowToMenuItem, rowToMenuSection } from './mappers';
import type { ItemFlag, MenuItem, MenuSection, Modifier } from '../types';
import {
  escapeCatalogPattern, matchesDish, type SearchFilter,
  orderCatalogItems,
} from '../../lib/catalogSearch';

/**
 * Load modifier groups + options for a set of menu items and attach them.
 *
 * The item modal needs each item's `modifiers` (with nested `options`) to render
 * choices, and place_order validates selected option ids against the item. The
 * base mapper returns modifiers: [] — hydrate both levels in bounded groups.
 */
async function attachModifiers(items: MenuItem[]): Promise<MenuItem[]> {
  if (items.length === 0) return items;
  const sb = getSupabase();
  const itemIds = items.map((i) => i.id);

  const modRows = await groupedReads(itemIds, group => catalogPages<any>((start, end) =>
    sb.from('modifiers').select('*').in('item_id', group)
      .order('sort_order').order('id').range(start, end)));
  const modifierIds = modRows.map(m => m.id as string);
  const optRows = await groupedReads(modifierIds, group => catalogPages<any>((start, end) =>
    sb.from('modifier_options').select('*,option_in_stock').in('modifier_id', group)
      .order('sort_order').order('id').range(start, end)));

  // Group options by modifier, modifiers by item.
  const optsByModifier = new Map<string, Modifier['options']>();
  for (const o of optRows ?? []) {
    const list = optsByModifier.get(o.modifier_id) ?? [];
    list.push({
      id: o.id,
      name: o.name,
      priceDeltaEgp: o.price_delta_egp,
      ...(o.max_quantity > 1 ? { maxQuantity: o.max_quantity } : {}),
      isDefault: o.is_default ?? undefined,
      isAvailable: o.option_in_stock === true,
      ...(o.restock_at ? { restockAt: o.restock_at } : {}),
      // Presentation extras (mig 016) — drive add-on cards / popular badge.
      icon: o.icon ?? undefined,
      subtitle: o.subtitle ?? undefined,
      popular: o.popular ?? undefined,
      image: o.image ?? undefined,
      addsFlags: o.adds_flags ?? undefined,
    });
    optsByModifier.set(o.modifier_id, list);
  }

  const modsByItem = new Map<string, Modifier[]>();
  for (const m of modRows ?? []) {
    const list = modsByItem.get(m.item_id) ?? [];
    list.push({
      id: m.id,
      name: m.name,
      required: m.required,
      minSelect: m.min_select,
      maxSelect: m.max_select,
      options: optsByModifier.get(m.id) ?? [],
      // Presentation hint (mig 016) — picks the right UI (size/ingredients/addons).
      style: m.style ?? undefined,
      subtitle: m.subtitle ?? undefined,
      step: m.step ?? undefined,
    });
    modsByItem.set(m.item_id, list);
  }

  return items.map((it) => ({ ...it, modifiers: modsByItem.get(it.id) ?? [] }));
}

export const menusRepoSupabase = {
  async restaurantIdsForFlags(flags: ItemFlag[]): Promise<Set<string>> {
    if (flags.length === 0) return new Set();

    // Supabase projects cap a single Data API response (commonly at 1,000
    // rows). Page until exhaustion so a growing catalog never silently drops
    // restaurants beyond that boundary.
    const pageSize = 250;
    const restaurantIds = new Set<string>();
    let afterId: string | null = null;
    for (;;) {
      let query = getSupabase()
        .from('menu_items')
        .select('id,restaurant_id,restaurants!inner(vertical_id)')
        .eq('restaurants.vertical_id', 'food')
        .eq('item_in_stock', true)
        .contains('flags', flags);
      if (afterId) query = query.gt('id', afterId);

      const { data, error } = await query.order('id').limit(pageSize);
      if (error) throw error;

      const page = (data ?? []) as { id: string; restaurant_id: string }[];
      if (page.length === 0) break;
      for (const row of page) restaurantIds.add(row.restaurant_id);
      afterId = page[page.length - 1].id;
    }

    return restaurantIds;
  },

  async searchPriced(term: string, amount: number, inclusive: boolean, filter?: SearchFilter, limit = 24): Promise<MenuItem[]> {
    if (limit <= 0 || filter?.restaurantIds?.size === 0) return [];
    // Apply the budget before limiting the result set. The joined merchant
    // and item remain subject to the same public catalogue RLS as Browse.
    const matches: MenuItem[] = [];
    let offset = 0;
    const pageSize = Math.min(100, limit);
    while (matches.length < limit && !filter?.cancelled?.()) {
      let query = getSupabase().from('menu_items')
        .select('*,item_in_stock,restaurants!inner(vertical_id)').eq('restaurants.vertical_id', 'food')
        .eq('item_in_stock', true);
      query = inclusive ? query.lte('price_egp', amount) : query.lt('price_egp', amount);
      if (term) query = query.ilike('name', '%' + escapeCatalogPattern(term) + '%');
      if (filter?.flags.length) query = query.contains('flags', filter.flags);
      const { data, error } = await query.order('price_egp').order('id').range(offset, offset + pageSize - 1);
      if (error) throw error;
      matches.push(...(data ?? []).map(rowToMenuItem).filter(item => matchesDish(item, filter)));
      if (!data || data.length < pageSize) break;
      offset += pageSize;
    }
    return matches.slice(0, limit);
  },

  async search(query: string, limit = 12, filter?: SearchFilter): Promise<MenuItem[]> {
    const normalized = query.trim();
    if (normalized.length < 2 || limit <= 0 || filter?.restaurantIds?.size === 0) return [];

    // Walk the visibility-scoped cursor until we have enough eligible items.
    // A sold out dish or a filtered merchant must not use a customer result slot.
    const sb = getSupabase();
    const found: MenuItem[] = [];
    const size = Math.min(100, limit);
    let cursor: { name: string; item_id: string } | undefined;
    while (!filter?.cancelled?.()) {
      const response = await sb.rpc('search_catalog', {
        p_query: escapeCatalogPattern(normalized),
        p_vertical: 'food', p_restaurant_id: null, p_limit: size,
        p_after_name: cursor?.name ?? null, p_after_id: cursor?.item_id ?? null,
      });
      if (response.error) throw response.error;
      const page = (response.data ?? []) as { name: string; item_id: string; restaurant_id: string }[];
      if (!page.length || filter?.cancelled?.()) break;
      const ids = page.filter(m => !filter?.restaurantIds || filter.restaurantIds.has(m.restaurant_id)).map(m => m.item_id);
      if (ids.length) {
        const { data, error } = await sb.from('menu_items').select('*,item_in_stock').in('id', ids);
        if (error) throw error;
        const items = (data ?? []).map(rowToMenuItem).filter(item => matchesDish(item, filter));
        found.push(...orderCatalogItems(ids, items));
      }
      if (found.length >= limit || page.length < size) break;
      const last = page[page.length - 1];
      if (!last.name || last.item_id === cursor?.item_id) break;
      cursor = last;
    }
    return found.slice(0, limit);
  },

  async forRestaurant(
    restaurantId: string,
  ): Promise<{ sections: MenuSection[]; items: MenuItem[] }> {
    const sb = getSupabase();
    const [sectionRows, itemRows] = await Promise.all([
      catalogPages<Parameters<typeof rowToMenuSection>[0]>((start, end) =>
        sb.from('menu_sections').select('*').eq('restaurant_id', restaurantId)
          .order('sort_order').order('id').range(start, end)),
      catalogPages<Parameters<typeof rowToMenuItem>[0]>((start, end) =>
        sb.from('menu_items').select('*,item_in_stock').eq('restaurant_id', restaurantId)
          .eq('item_in_stock', true).order('sort_order').order('id').range(start, end)),
    ]);
    // Guides have independent item IDs and never enter the inventory, modifier
    // or cart paths. An active venue always wins during a publication change.
    if (!itemRows.length) return readMenuGuide(restaurantId);
    const items = await attachModifiers(itemRows.map(rowToMenuItem));

    // Drop sections that have no available items. menu_items is filtered to
    // item_in_stock=true above but menu_sections is not, so a section whose
    // items are all sold out would otherwise render as an orphan header (and a
    // dead nav tab). Filtering here keeps the section list and the items in
    // sync for both the menu body and the sticky section tabs.
    const sectionIdsWithItems = new Set(items.map((i) => i.sectionId));
    const sections = sectionRows
      .map(rowToMenuSection)
      .filter((s) => sectionIdsWithItems.has(s.id));

    return { sections, items };
  },

  async getItem(itemId: string): Promise<MenuItem | null> {
    const { data, error } = await getSupabase()
      .from('menu_items')
      .select('*,item_in_stock')
      .eq('id', itemId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const [withMods] = await attachModifiers([rowToMenuItem(data)]);
    return withMods;
  },
};
