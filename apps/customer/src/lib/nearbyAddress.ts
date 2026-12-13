import type { Address } from '../data/types';
import { metersBetween } from './tracking';

type Pin = { lat: number; lng: number };
const NEARBY_METERS = 100;

export function hasValidPin(point: Partial<Pin>): point is Pin {
  return typeof point.lat === 'number' && Math.abs(point.lat) <= 90
    && typeof point.lng === 'number' && Math.abs(point.lng) <= 180;
}

/** Proximity is only a suggestion. Several rooms can share a hotel pin. */
export function nearestSavedAddress(addresses: readonly Address[], point: Pin): Address | null {
  if (!hasValidPin(point)) return null;
  let nearest: Address | null = null;
  let bestDistance = Infinity;
  for (const address of addresses) {
    if (!hasValidPin(address)) continue;
    const distance = metersBetween(point, address);
    if (distance <= NEARBY_METERS && distance < bestDistance) {
      nearest = address;
      bestDistance = distance;
    }
  }
  return nearest;
}
