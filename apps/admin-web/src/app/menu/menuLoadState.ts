import type { MenuItem, MenuSection } from '@/lib/types';

export type MenuLoadState = {
  sections: MenuSection[];
  items: MenuItem[];
  loading: boolean;
  loadError: boolean;
};

type MenuReadResult<T> = {
  data: T[] | null;
  error: unknown | null;
};

export const initialMenuLoadState: MenuLoadState = {
  sections: [],
  items: [],
  loading: true,
  loadError: false,
};

/**
 * Starts a refresh without throwing away the menu that was last confirmed by
 * Supabase. A transient read failure can then be retried without impersonating
 * an empty restaurant menu.
 */
export function startMenuLoad(state: MenuLoadState): MenuLoadState {
  return { ...state, loading: true, loadError: false };
}

const sampleNames = new Set(['test', 'test item', 'demo', 'placeholder', 'اختبار', 'تجربة']);

/** This snapshot describes the editor's stock flags. Timed restocks, opening
 * hours and customer eligibility are checked separately at checkout. */
export function menuStockAdvisory(menu: MenuLoadState, restaurantId: string): string | null {
  if (menu.loading || menu.loadError) return null;
  if (menu.sections.some(s => s.restaurant_id !== restaurantId) ||
      menu.items.some(i => i.restaurant_id !== restaurantId)) return null;

  const sections = new Set(menu.sections.map(s => s.id));
  const priced = menu.items.filter(i => sections.has(i.section_id) && i.is_available
    && Number.isFinite(i.price_egp) && i.price_egp > 0);
  if (!priced.length) {
    return 'No item in a menu section is marked In stock with a price above zero. Check prices and stock with the shop.';
  }
  if (priced.every(i => sampleNames.has(i.name.trim().toLowerCase()))) {
    return 'All priced items marked In stock look like test entries. Verify the menu with the shop or turn off “Visible in app” and save.';
  }
  return null;
}

/**
 * Treat the section and item reads as one atomic menu snapshot. If either one
 * fails, retain the previous snapshot and let the UI present a retry action.
 */
export function finishMenuLoad(
  state: MenuLoadState,
  sectionsResult: MenuReadResult<MenuSection>,
  itemsResult: MenuReadResult<MenuItem>,
): MenuLoadState {
  if (sectionsResult.error || itemsResult.error || !Array.isArray(sectionsResult.data) || !Array.isArray(itemsResult.data)) {
    return { ...state, loading: false, loadError: true };
  }

  return {
    sections: sectionsResult.data,
    items: itemsResult.data,
    loading: false,
    loadError: false,
  };
}
