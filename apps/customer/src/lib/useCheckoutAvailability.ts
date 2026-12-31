import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { db } from '../data';
import type { CheckoutDeliverySlot, Restaurant } from '../data/types';
import { upcomingSlots } from './openHours';
import { readWithDeadline } from './readWithDeadline';

interface Snapshot {
  id: string;
  addressId: string | null;
  restaurant: Restaurant | null;
  slots: CheckoutDeliverySlot[] | null;
  slotsComplete: boolean;
  slotsPending: boolean;
}

export function useCheckoutAvailability(id: string | null, addressId: string | null, canSchedule: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [revision, setRevision] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!id) return;
    const request = new AbortController();
    let busy = false;
    let cutoff: ReturnType<typeof setTimeout> | undefined;
    async function refresh(restaurantId: string) {
      if (busy) return;
      busy = true;
      try {
        const restaurant = await readWithDeadline(() => db.restaurants.get(restaurantId), request.signal);
        if (request.signal.aborted) return;
        const canCheckSlots = canSchedule && !!addressId && !!restaurant && restaurant.availability !== null;
        const state = { id: restaurantId, addressId, restaurant };
        const now = restaurant?.availability?.evaluatedAt ?? Date.now();
        setSnapshot(previous => {
          const sameAddress = previous?.id === restaurantId && previous.addressId === addressId && canCheckSlots;
          const retained = sameAddress ? previous.slots?.filter(slot => !slot.available || (slot.prepStartAt ?? 0) > now) ?? null : null;
          return { ...state, slots: retained, slotsComplete: sameAddress && previous.slotsComplete, slotsPending: canCheckSlots };
        });
        if (!canCheckSlots || !restaurant || !addressId) return;
        const started = performance.now();
        const times = upcomingSlots(now);
        const slots = await readWithDeadline(
          () => db.orders.checkoutDeliverySlots(restaurantId, addressId, times), request.signal,
        ).catch(() => null);
        if (request.signal.aborted) return;
        setSnapshot({ ...state, slots, slotsComplete: slots?.length === times.length, slotsPending: false });
        clearTimeout(cutoff);
        // A quoted time stops being feasible when the kitchen would have to start in the past.
        // Use the server clock and elapsed request time so a visitor's device clock can differ.
        const firstCutoff = Math.min(...(slots ?? []).flatMap(row => row.available && row.prepStartAt !== null ? [row.prepStartAt] : []));
        const wait = firstCutoff - now - (performance.now() - started);
        if (Number.isFinite(wait) && wait < 60_000) {
          cutoff = setTimeout(() => {
            if (request.signal.aborted) return;
            setSnapshot(previous => previous && { ...previous, slots: previous.slots?.filter(row => row.prepStartAt !== firstCutoff) ?? null });
            void refresh(restaurantId);
          }, Math.max(0, wait) + 1);
        }
      } catch {
        if (!request.signal.aborted) setSnapshot(previous => ({
          id: restaurantId, addressId,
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
    return () => { request.abort(); clearTimeout(cutoff); clearInterval(timer); resume.remove(); };
  }, [id, addressId, canSchedule, revision]));
  const current = snapshot?.id === id ? snapshot : null;
  const delivery = current?.addressId === addressId && canSchedule ? current : null;
  return {
    restaurant: current?.restaurant ?? null, slots: delivery?.slots ?? null, checked: !!current,
    slotsComplete: delivery?.slotsComplete ?? false, slotsPending: delivery?.slotsPending ?? false,
    retry: () => setRevision(value => value + 1),
  };
}
