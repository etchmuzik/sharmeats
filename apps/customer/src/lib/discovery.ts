import type { Cuisine, Order, Restaurant } from '../data/types';
import { hasValidPin } from './nearbyAddress';
import { effectiveIsOpen } from './openHours';
import { metersBetween } from './tracking';

// Only after loading succeeds. A store-free catalog cannot be fixed by
// clearing a customer's search or removing dietary preferences.
export function browseEmptyState(restaurantCount: number, filterCount: number, query: string) {
  if (!restaurantCount) return 'noRestaurants';
  if (filterCount) return 'filtered';
  return query.trim() ? 'query' : 'empty';
}

export function discover(
  restaurants: readonly Restaurant[],
  zone?: string,
  origin?: { lat: number; lng: number } | null,
  approximate = false,
) {
  // Straight-line distances are for discovery only. Keep the catalog intact
  // and hide its static distances when we can locate the customer. An
  // approximate origin still ranks, but its distances would overstate precision.
  const point = origin && hasValidPin(origin) ? origin : null;
  const ranked = restaurants.map(restaurant => ({
    restaurant,
    distance: point && hasValidPin(restaurant) ? metersBetween(point, restaurant) : null,
  }));
  ranked.sort((a, b) =>
    Number(effectiveIsOpen(b.restaurant)) - Number(effectiveIsOpen(a.restaurant)) ||
    (a.distance ?? Number.MAX_SAFE_INTEGER) - (b.distance ?? Number.MAX_SAFE_INTEGER) ||
    (zone ? Number(b.restaurant.zone === zone) - Number(a.restaurant.zone === zone) : 0));
  return ranked.map(({ restaurant, distance }) =>
    point ? { ...restaurant, distanceMeters: approximate ? 0 : Math.round(distance ?? 0) } : restaurant);
}

export function recentMeals(history: Order[], restaurants: Restaurant[]) {
  const open = new Set(restaurants.filter(effectiveIsOpen).map(r => r.id));
  const seen = new Set<string>();
  return history.filter(o => {
    if (o.status !== 'delivered' || !o.items.length || !open.has(o.restaurantId) || seen.has(o.restaurantId)) return false;
    seen.add(o.restaurantId);
    return true;
  }).slice(0, 3);
}

export function mealPeriod(date: Date) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' }).format(date));
  return hour >= 5 && hour < 11 ? 'morning' : hour >= 11 && hour < 16 ? 'lunch' :
    hour >= 16 && hour < 22 ? 'evening' : 'late_night';
}

type CuisineChoice = Cuisine | 'all';

/** Home opens Browse with the chosen cuisine in sight, beside the reset button. */
export function browseChips(choices: readonly CuisineChoice[], category?: string): readonly CuisineChoice[] {
  const selected = choices.find(c => c === category);
  if (!selected || selected === 'all') return choices;
  return ['all', selected, ...choices.filter(c => c !== selected && c !== 'all')];
}

export function homeChips(period?: string): CuisineChoice[] {
  const first = period === 'morning' ? 'breakfast' : period === 'late_night' ? 'pizza' : 'burgers';
  const shortcuts: CuisineChoice[] = [
    'burgers', 'pizza', 'egyptian', 'seafood', 'sushi', 'breakfast', 'street_food', 'sweets', 'italian', 'healthy',
    'cafe', 'asian', 'late_night', 'all',
  ];
  return [first, ...shortcuts.filter(choice => choice !== first)];
}
