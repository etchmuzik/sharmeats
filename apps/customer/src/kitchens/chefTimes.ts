import { cairoLocalToIso } from '../data/kitchens/time';
import { normalizedDate } from './calendar';

export type ChefTime = { time: string; iso: string };
export type TimeQuery = { provider: string; hours: number; slots: ChefTime[] };
export type TimeResult = { query: TimeQuery; available: boolean[] | null };

export function chefTimeUnavailable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'message' in error &&
    /\bCHEF_TIME_UNAVAILABLE\b/i.test(String(error.message));
}

// Half-hour suggestions plus an optional exact minute. Preserve the Cairo
// clock's missing and repeated hour safeguards for every candidate.
export function chefSlots(date: string, extra: string | null, now: number): ChefTime[] {
  const day = normalizedDate(date);
  if (!day) return [];
  const slots: ChefTime[] = [];
  for (let i = 0; i < 48; i++) {
    const time = Math.floor(i / 2).toString().padStart(2, '0') + (i % 2 ? ':30' : ':00');
    const iso = cairoLocalToIso(day, time);
    if (iso && Date.parse(iso) > now) slots.push({ time, iso });
  }
  if (extra && Date.parse(extra) > now && !slots.some(slot => slot.iso === extra)) {
    slots.push({ time: '', iso: extra });
  }
  return slots;
}

// Identity matters even if the user switches back to a previous date.
// Only an explicit yes from the latest complete response enables a start.
export function checkedTimes(query: TimeQuery | null, result: TimeResult | null): boolean[] | null {
  if (!query || result?.query !== query || !Array.isArray(result.available) ||
      result.available.length !== query.slots.length || !result.available.every(t => typeof t === 'boolean')) return null;
  return result.available;
}

export function chefSelection(query: TimeQuery | null, result: TimeResult | null, iso: string | null, now: number) {
  const available = checkedTimes(query, result);
  const index = query?.slots.findIndex(slot => slot.iso === iso) ?? -1;
  return {
    available,
    selected: iso && available?.[index] && Date.parse(iso) > now ? iso : null,
    taken: available?.[index] === false,
  };
}
