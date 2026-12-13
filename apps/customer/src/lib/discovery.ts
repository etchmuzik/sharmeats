import type { Cuisine, Order, Restaurant } from '../data/types';
import { effectiveIsOpen } from './openHours';

export function discover(restaurants: Restaurant[], zone?: string) {
  // Never imply a delivery quote from a merchant's catalog distance. A known
  // hotel zone only breaks ties between restaurants with the same availability.
  return [...restaurants].sort((a, b) =>
    Number(effectiveIsOpen(b)) - Number(effectiveIsOpen(a)) ||
    (zone ? Number(b.zone === zone) - Number(a.zone === zone) : 0));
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
