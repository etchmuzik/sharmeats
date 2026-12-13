import { describe, expect, it } from 'vitest';
import { HOTELS } from '../data/mock/hotels';
import { zonesRepo } from '../data/repositories/zones';
import { nearSharm, nearbyArea, SHARM_CENTER, suggestedHotels } from './deliveryArea';

describe('Location suggestions', () => {
  it('keeps the Sharm corridor and prevents remote fixes from becoming delivery suggestions', () => {
    expect(nearSharm(SHARM_CENTER)).toBe(true);
    expect(nearSharm({ lat: 28.05, lng: 34.43 })).toBe(true);
    expect(nearSharm({ lat: 30.05, lng: 31.25 })).toBe(false);
    expect(nearSharm({ lat: 0, lng: 0 })).toBe(false);
  });

  it('returns a nearby area only with meaningful directory data', async () => {
    const centers = await zonesRepo.centers();
    expect(nearbyArea(SHARM_CENTER, centers)).toBe('naama');
    expect(nearbyArea({ lat: 27.9201, lng: 34.355 }, centers)).toBe('sharks_bay');
    expect(nearbyArea(SHARM_CENTER, [])).toBeNull();
    expect(nearbyArea({ lat: 27.98, lng: 34.25 }, centers)).toBeNull();
  });

  it('brings area hotels into view before truncating, without changing search results', () => {
    const hotels = Object.freeze([...HOTELS]);
    const nearby = suggestedHotels(hotels, 'nabq', '');
    expect(nearby).toHaveLength(5);
    expect(nearby.slice(0, 2).map(h => h.id)).toEqual(['hotel-rixos-premium', 'hotel-jaz-mirabel']);
    expect(suggestedHotels(hotels, null, '')).toEqual(hotels.slice(0, 5));
    expect(suggestedHotels(hotels, 'nabq', 'Hilton')).toBe(hotels);
  });
});
