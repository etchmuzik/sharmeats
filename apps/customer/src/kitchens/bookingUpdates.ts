import type { KitchenBooking } from '../data/kitchens/types';
import type { KitchenResult } from '../data/kitchens/submit';

export const BOOKING_REFRESH_MS = 30_000;

export function submissionFeedback(result: KitchenResult, current: boolean, viewingBookings: boolean) {
  if (current) return { notice: result, action: 'open' } as const;
  return {
    notice: result === 'recovered' ? result : 'sentElsewhere',
    action: viewingBookings ? 'refresh' : 'stay',
  } as const;
}

// One subscription per focused My requests screen. Schedule from completion
// so slow reads cannot pile up. A background response cannot replace newer data.
export function watchBookings(
  read: () => Promise<KitchenBooking[]>,
  onResult: (entries: KitchenBooking[], checkedAt: number) => void,
  onError: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let generation = 0;
  let pending = false;
  let stopped = false;
  const refresh = async () => {
    const ticket = ++generation;
    try {
      const entries = await read();
      if (ticket !== generation) return;
      const checkedAt = Date.now();
      pending = entries.some(row =>
        (row.status === 'requested' || row.status === 'quoted') && Date.parse(row.service_at) > checkedAt);
      onResult(entries, checkedAt);
    } catch {
      if (ticket === generation) onError();
    }
    if (ticket === generation && pending) timer = setTimeout(refresh, BOOKING_REFRESH_MS);
  };
  return {
    setActive(next: boolean) {
      if (stopped || active === next) return;
      active = next;
      generation++;
      clearTimeout(timer);
      if (active) void refresh();
    },
    stop() {
      stopped = true;
      generation++;
      clearTimeout(timer);
    },
  };
}
