import type { Hotel, Zone } from '../data/types';
import type { LocationPoint } from './deviceLocation';
import { metersBetween } from './tracking';

export const SHARM_CENTER: LocationPoint = { lat: 27.9158, lng: 34.3299 };
export type AreaCenter = LocationPoint & { id: Zone };

// Prevent e.g. a tourist planning a stay from attaching their airport or
// home abroad. This only screens device suggestions, never manual addresses.
// Actual coverage, fees and ETAs remain the server's decision at checkout.
export function nearSharm(point: LocationPoint): boolean {
  return metersBetween(SHARM_CENTER, point) <= 35_000;
}

/** A nearby landmark for the UI, not a delivery-zone assignment. */
export function nearbyArea(point: LocationPoint, centers: readonly AreaCenter[]): Zone | null {
  let area: Zone | null = null;
  let best = 3_000;
  for (const center of centers) {
    const distance = metersBetween(point, center);
    if (distance < best) {
      area = center.id;
      best = distance;
    }
  }
  return area;
}

export function suggestedHotels(hotels: readonly Hotel[], area: Zone | null, query: string) {
  // Preserve the directory's order for search results and ties. Rank the
  // entire list before taking five so a local hotel isn't cut off early.
  if (query.trim()) return hotels;
  const ranked = area
    ? [...hotels].sort((a, b) => Number(b.zone === area) - Number(a.zone === area))
    : hotels;
  return ranked.slice(0, 5);
}
