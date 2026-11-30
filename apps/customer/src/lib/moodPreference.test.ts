import { describe, expect, it } from 'vitest';
import type { MenuItem } from '../data/types';
import { chooseMoodItem, moodTerms, readMoodPreference } from './moodPreference';

const fish: MenuItem = {
  id: 'fish', restaurantId: 'open', sectionId: 'seafood', name: 'Grilled fish', description: '',
  priceEgp: 155, image: '', flags: [], modifiers: [], isAvailable: true,
};

describe('mood recommendations', () => {
  it('reads an established or malformed session without creating a preference', () => {
    for (const value of [null, undefined, { mood: 'unknown', under100: false }, { mood: 'beach', under100: 'false' }]) {
      expect(readMoodPreference(value)).toBeNull();
    }
    expect(readMoodPreference({ mood: 'hungry', under100: true, staleItemId: 'old' })).toEqual({ mood: 'hungry', under100: true });
  });

  it('excludes hidden kitchens and stale dishes and applies a strict meal budget', () => {
    const valid = { ...fish, id: 'affordable', name: 'سمك مشوي', priceEgp: 90 };
    const items = [fish, { ...fish, priceEgp: 100 }, { ...fish, priceEgp: 9, isAvailable: false },
      { ...fish, priceEgp: 8, restaurantId: 'closed' }, { ...fish, priceEgp: 4, name: 'Fries' }, valid];
    expect(chooseMoodItem(items, moodTerms.beach, new Set(['open']), true)).toBe(valid);
    expect(chooseMoodItem([fish], moodTerms.beach, new Set(['open']), true)).toBeNull();
    expect(chooseMoodItem([fish], moodTerms.beach, new Set(['open']), false)).toBe(fish);
  });

  it('shows no recommendation instead of inventing a menu item or price', () => {
    expect(chooseMoodItem([fish], moodTerms.coffee, new Set(['open']), false)).toBeNull();
    expect(chooseMoodItem([{ ...fish, priceEgp: Number.NaN }], moodTerms.beach, new Set(['open']), false)).toBeNull();
  });
});
