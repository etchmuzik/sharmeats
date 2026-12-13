import { describe, expect, it } from 'vitest';
import type { Address } from '../data/types';
import { nearestSavedAddress } from './nearbyAddress';

const here = { lat: 27.91, lng: 34.33 };
const street: Address = { kind: 'street', label: 'Home', id: 'home', isDefault: true };
const hotel: Address = { kind: 'hotel', label: 'Hotel', id: 'hotel', ...here };

describe('nearestSavedAddress', () => {
  it('suggests the closest pin across address types without reordering or changing the default', () => {
    const home = { ...street, ...here, lat: 27.9107 };
    const beach = { kind: 'beach_pin', label: 'Beach', id: 'beach', ...here, lng: 34.3303 } as const;
    const addresses = Object.freeze([Object.freeze(home), Object.freeze(beach)]);
    expect(nearestSavedAddress(addresses, here)).toBe(beach);
  });

  it('preserves list order when several rooms share a pin', () => {
    const anotherRoom = { ...hotel, id: 'second' };
    expect(nearestSavedAddress([hotel, anotherRoom], here)).toBe(hotel);
  });

  it('keeps the suggestion within 100 metres', () => {
    const within = { ...street, ...here, lat: 27.91089 };
    const outside = { ...street, ...here, lat: 27.91091 };
    expect(nearestSavedAddress([within], here)).toBe(within);
    expect(nearestSavedAddress([outside], here)).toBeNull();
  });

  it('skips missing and invalid pins and rejects a bad device fix', () => {
    expect(nearestSavedAddress([], here)).toBeNull();
    expect(nearestSavedAddress([street, { ...hotel, lng: NaN }, { ...hotel, lat: undefined }], here)).toBeNull();
    expect(nearestSavedAddress([{ ...hotel, lat: 90.0001 }], { ...here, lat: 90 })).toBeNull();
    expect(nearestSavedAddress([{ ...hotel, lng: 180 }], { ...here, lng: 180.0001 })).toBeNull();
  });
});
