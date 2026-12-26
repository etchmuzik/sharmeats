import { describe, expect, it } from 'vitest';
import type { Vertical } from '../data/types';
import { homeServices, reelLanguage, serviceDestination } from './homeServices';

const food: Vertical = { id: 'food', nameEn: 'Food', nameAr: 'طعام' };
const grocery: Vertical = { id: 'grocery', nameEn: 'Groceries', nameAr: 'بقالة' };
const pharmacy: Vertical = { id: 'pharmacy', nameEn: 'Pharmacy', nameAr: 'صيدلية' };

describe('Home services', () => {
  it('keeps public entry points on load or failure and does not expose pharmacy', () => {
    expect(homeServices([])).toEqual(['food', 'grocery', 'meals', 'chef']);
    expect(homeServices([food])).toEqual(homeServices([]));
  });

  it('reflects only the extra categories returned for the current account', () => {
    expect(homeServices([food, grocery])).toEqual(['food', 'grocery', 'meals', 'chef']);
    expect(homeServices([food, pharmacy])).toEqual(['food', 'grocery', 'pharmacy', 'meals', 'chef']);
    expect(homeServices([food, grocery, pharmacy, grocery])).toEqual(['food', 'grocery', 'pharmacy', 'meals', 'chef']);
    expect(homeServices([food, { ...food, id: 'flowers' } as unknown as Vertical])).toEqual(homeServices([]));
  });

  it('opens the same ordering flow from the card and from the video action', () => {
    expect(serviceDestination('food')).toBe('/(tabs)/browse');
    for (const service of ['meals', 'chef'] as const) {
      expect(serviceDestination(service)).toEqual({ pathname: '/kitchens', params: { service } });
    }
    for (const id of ['grocery', 'pharmacy'] as const) {
      expect(serviceDestination(id)).toEqual({ pathname: '/vertical/[id]', params: { id } });
    }
  });

  it('selects Arabic clips in Arabic and English clips for other UI languages', () => {
    expect(reelLanguage('ar')).toBe('ar');
    for (const locale of ['en', 'de', 'ru', 'it'] as const) expect(reelLanguage(locale)).toBe('en');
  });
});
