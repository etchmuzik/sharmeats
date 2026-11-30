import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { db } from '../data';
import type { MenuItem } from '../data/types';
import { chooseMoodItem, moodTerms, type Mood } from '../lib/moodPreference';
import { openRestaurants } from '../lib/openHours';
import { useSession } from '../store/session';

type Pick = { status: 'loading' | 'error' } | { status: 'ready'; item: MenuItem | null; substitute: boolean };

async function pickFor(mood: Mood, under100: boolean) {
  const terms = moodTerms[mood];
  const batches = (words: string[]) => Promise.all(words.map(term => under100
    ? db.menus.searchPriced(term, 100, false)
    : db.menus.search(term, 12)));
  const [restaurants, groups] = await Promise.all([db.restaurants.list({ verticalId: 'food' }), batches(terms)]);
  const available = new Set(openRestaurants(restaurants).map(kitchen => kitchen.id));
  const first = chooseMoodItem(groups.flat(), terms, available, under100);
  if (first || !under100 || mood !== 'beach') return { item: first, substitute: false };
  const alternatives = ['koshary', 'koshari', 'كشري'];
  const item = chooseMoodItem((await batches(alternatives)).flat(), alternatives, available, true);
  return { item, substitute: Boolean(item) };
}

export function useMoodPick(mood: Mood | null, under100: boolean) {
  const locale = useSession(s => s.locale);
  const [attempt, setAttempt] = useState(0);
  const key = [mood, under100, locale, attempt].join('/');
  const [previous, setPrevious] = useState<{ key: string; pick: Pick } | null>(null);
  useFocusEffect(useCallback(() => {
    if (!mood) return;
    let current = true;
    setPrevious({ key, pick: { status: 'loading' } });
    void pickFor(mood, under100).then(result => {
      if (current) setPrevious({ key, pick: { status: 'ready', ...result } });
    }).catch(() => {
      if (current) setPrevious({ key, pick: { status: 'error' } });
    });
    return () => { current = false; };
  }, [key, mood, under100]));
  const pick: Pick = previous?.key === key ? previous.pick : { status: 'loading' };
  return { pick, retry: () => setAttempt(value => value + 1) };
}
