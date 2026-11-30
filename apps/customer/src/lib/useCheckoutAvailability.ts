import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { db } from '../data';
import type { Restaurant, RestaurantAvailability } from '../data/types';
import { upcomingSlots } from './openHours';

interface Snapshot {
  id: string;
  restaurant: Restaurant | null;
  slots: RestaurantAvailability[] | null;
  slotsComplete: boolean;
  slotsPending: boolean;
}

export function useCheckoutAvailability(id: string | null, canSchedule: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!id) return;
    let active = true;
    let busy = false;
    async function refresh(restaurantId: string) {
      if (busy) return;
      busy = true;
      try {
        const restaurant = await db.restaurants.get(restaurantId);
        if (!active) return;
        setSnapshot(previous => ({ id: restaurantId, restaurant,
          slots: previous?.id === restaurantId && restaurant?.availability !== null ? previous.slots : null,
          slotsComplete: previous?.id === restaurantId && previous.slotsComplete && restaurant?.availability !== null,
          slotsPending: canSchedule && !!restaurant && restaurant.availability !== null,
        }));
        if (!canSchedule || !restaurant || restaurant.availability === null) return;
        // The live schedule uses the database clock. Local fixtures declare
        // a static availability and use the simulator clock for sample slots.
        const now = restaurant.availability?.evaluatedAt ?? Date.now();
        const times = upcomingSlots(now);
        const slots = await db.restaurants.availabilitySlots(restaurantId, times).catch(() => null);
        if (active) setSnapshot({ id: restaurantId, restaurant, slots, slotsComplete: slots?.length === times.length, slotsPending: false });
      } catch {
        if (active) setSnapshot(previous => ({
          id: restaurantId,
          restaurant: previous?.id === restaurantId && previous.restaurant ? { ...previous.restaurant, availability: null } : null,
          slots: null, slotsComplete: false, slotsPending: false,
        }));
      } finally {
        busy = false;
      }
    }
    void refresh(id);
    const timer = setInterval(() => { void refresh(id); }, 60_000);
    const resume = AppState.addEventListener('change', state => { if (state === 'active') void refresh(id); });
    return () => { active = false; clearInterval(timer); resume.remove(); };
  }, [id, canSchedule, revision]));
  return {
    restaurant: snapshot?.id === id ? snapshot?.restaurant ?? null : null,
    slots: snapshot?.id === id ? snapshot?.slots ?? null : null,
    checked: snapshot?.id === id,
    slotsComplete: snapshot?.id === id && snapshot.slotsComplete,
    slotsPending: snapshot?.id === id && snapshot.slotsPending,
    retry: () => setRevision(value => value + 1),
  };
}
