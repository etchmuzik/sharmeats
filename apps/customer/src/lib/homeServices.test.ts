import { describe, expect, it, vi } from 'vitest';
import type { Restaurant, Vertical } from '../data/types';
import { homeServices, listedHomeServices, reelLanguage, serviceDestination, storeAvailability } from './homeServices';

const food: Vertical = { id: 'food', nameEn: 'Food', nameAr: 'طعام' };
const grocery: Vertical = { id: 'grocery', nameEn: 'Groceries', nameAr: 'بقالة' };
const pharmacy: Vertical = { id: 'pharmacy', nameEn: 'Pharmacy', nameAr: 'صيدلية' };

describe('Home services', () => {
  const open = { isOpen: true, acceptsCash: true, verticalId: 'pharmacy' } as Restaurant;

  it('does not request a hidden pharmacy or infer availability from another category', async () => {
    const list = vi.fn(async () => [open]);
    expect(await storeAvailability('pharmacy', [grocery], list)).toBe(false);
    expect(list).not.toHaveBeenCalled();
    expect(await storeAvailability('grocery', [grocery], list)).toBe(false);
  });

  it('keeps the visible pharmacy independent of a stalled grocery read and ignores a late result', async () => {
    vi.useFakeTimers();
    try {
      const visible = [grocery, pharmacy];
      let finish!: (rows: Restaurant[]) => void;
      const stalled = storeAvailability('grocery', visible, () => new Promise(resolve => { finish = resolve; }));
      expect(await storeAvailability('pharmacy', visible, async () => [open])).toBe(true);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await stalled).toBeUndefined();
      finish([{ ...open, verticalId: 'grocery' }]);
      expect(await stalled).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('distinguishes failed hours and lookup errors from a checked empty or closed shelf', async () => {
    const read = (rows: Restaurant[]) => storeAvailability('pharmacy', [pharmacy], async () => rows);
    expect(await read([{ ...open, availability: null }])).toBeUndefined();
    expect(await storeAvailability('pharmacy', [pharmacy], async () => { throw Error(); })).toBeUndefined();
    expect(await read([])).toBe(false);
    expect(await read([{ ...open, isOpen: false }, { ...open, acceptsCash: false }])).toBe(false);
  });

  it('keeps public entry points on load or failure and does not expose pharmacy', () => {
    expect(homeServices([])).toEqual(['food', 'grocery', 'meals', 'chef']);
    expect(homeServices([food])).toEqual(homeServices([]));
  });

  it('shows each public store once and keeps authorized partner routes and video channels', () => {
    const available = homeServices([food]);
    expect(listedHomeServices(available, true, false)).toEqual(['food', 'meals', 'chef']);
    expect(available).toContain('grocery');
    expect(listedHomeServices(available, false, false)).toEqual(available);
    const partner = homeServices([food, grocery, pharmacy]);
    expect(listedHomeServices(partner, true, true)).toEqual(partner);
    expect(listedHomeServices(homeServices([food, pharmacy]), true, false)).toContain('pharmacy');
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
