import type { MenuItem } from '../data/types';

export const moods = ['beach', 'hungry', 'coffee'] as const;
export type Mood = (typeof moods)[number];
export type MoodPreference = { mood: Mood; under100: boolean };

export function readMoodPreference(input: unknown): MoodPreference | null {
  if (!input || typeof input !== 'object' || !('mood' in input) || !('under100' in input)) return null;
  if (!moods.some(value => value === input.mood) || typeof input.under100 !== 'boolean') return null;
  return { mood: input.mood as Mood, under100: input.under100 };
}

export const moodTerms: Record<Mood, string[]> = {
  beach: ['fish', 'sea bass', 'shrimp', 'سمك', 'جمبري'],
  hungry: ['koshary', 'koshari', 'كشري', 'shawarma', 'شاورما', 'burger'],
  coffee: ['coffee', 'espresso', 'cappuccino', 'قهوة', 'لاتيه'],
};

export function chooseMoodItem(items: MenuItem[], terms: string[], allowedKitchens: Set<string>, under100: boolean) {
  const eligible = items.filter(item => allowedKitchens.has(item.restaurantId) && item.isAvailable &&
    Number.isFinite(item.priceEgp) && item.priceEgp > 0 && (!under100 || item.priceEgp < 100));
  for (const term of terms) {
    const matching = eligible.filter(item => item.name.toLowerCase().includes(term));
    matching.sort((a, b) => a.priceEgp - b.priceEgp || a.id.localeCompare(b.id));
    if (matching.length) return matching[0];
  }
  return null;
}
