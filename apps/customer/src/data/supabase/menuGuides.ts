import type { MenuItem, MenuSection, Restaurant } from '../types';
import { getSupabase } from './client';
import { rowToRestaurant, type RestaurantRow } from './mappers';

type Guide = Pick<RestaurantRow, 'id' | 'slug' | 'name' | 'zone' | 'cuisines' | 'cuisine_label' | 'cover_image' | 'logo'>;
type Dish = {
  id: string; restaurant_id: string; section_id: string; section: string;
  name: string; price_egp: number; image: string;
};

// Only explicitly published editorial fields. A guide must never inherit a
// private application, delivery offer, operating hours or commercial terms.
export async function listMenuGuides(): Promise<Restaurant[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const { data, error } = await getSupabase().rpc('list_menu_guides').abortSignal(controller.signal);
    if (error) throw error;
    return ((data ?? []) as Guide[]).map(g => ({
      ...rowToRestaurant({
        id: g.id, slug: g.slug, name: g.name, zone: g.zone, cuisines: g.cuisines,
        cuisine_label: g.cuisine_label, logo: g.logo, cover_image: g.cover_image,
        rating: 0, rating_count: 0, prep_time_low: 0, prep_time_high: 0,
        delivery_fee_egp: 0, min_order_egp: 0, distance_meters: 0, tourist_safe: false,
        is_open: false, is_open_24h: false, featured: false, accepts_cash: false,
        promo: null, description: '', phone: null, address: null, website: null,
      }),
      menuOnly: true,
      availability: { isOpen: false, reason: 'paused', evaluatedAt: Date.now(), nextOpenAt: null, scheduleConfigured: false },
    }));
  } finally {
    clearTimeout(timeout);
  }
}

export async function readMenuGuide(restaurantId: string): Promise<{ sections: MenuSection[]; items: MenuItem[] }> {
  const { data, error } = await getSupabase().rpc('menu_guide_items', { p_restaurant_id: restaurantId });
  if (error) throw error;
  const sections = new Map<string, MenuSection>();
  const items: MenuItem[] = [];
  for (const row of (data ?? []) as Dish[]) {
    if (row.restaurant_id !== restaurantId || !Number.isSafeInteger(row.price_egp) || row.price_egp <= 0) continue;
    sections.set(row.section_id, { id: row.section_id, name: row.section });
    items.push({
      id: row.id, name: row.name, sectionId: row.section_id, restaurantId,
      priceEgp: row.price_egp, image: row.image || '', isAvailable: false,
      description: '', modifiers: [], flags: [],
    });
  }
  return { sections: [...sections.values()], items };
}
