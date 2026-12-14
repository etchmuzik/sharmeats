import type { Restaurant, SponsoredPlacement } from '../data/types';
import { effectiveIsOpen } from './openHours';

/** An active server slot confirms the kitchen is now open, even if the
 * catalog was loaded before service began. Recheck only a conflicting
 * existing row, never insert a venue missing from the original catalog. */
export async function refreshClosedSponsor(
  catalog: Restaurant[], placement: SponsoredPlacement, read: (id: string) => Promise<Restaurant | null>,
) {
  const stale = catalog.find(r => r.id === placement.restaurantId);
  if (!stale || stale.verticalId !== 'food' || stale.isOwnBrand || effectiveIsOpen(stale)) return null;
  const fresh = await read(stale.id);
  if (!fresh || fresh.id !== stale.id || fresh.verticalId !== 'food' || fresh.isOwnBrand || !effectiveIsOpen(fresh)) {
    return null;
  }
  return catalog.map(r => r === stale ? fresh : r);
}

/** Only promote an already visible, matching result. Preserve the relative
 * order of all the others, and keep the original list for counts and rails. */
export function splitSponsor(restaurants: Restaurant[], placement: SponsoredPlacement | null) {
  const restaurant = placement && restaurants.find(r => r.id === placement.restaurantId);
  if (!restaurant || restaurant.verticalId !== 'food' || restaurant.isOwnBrand || !effectiveIsOpen(restaurant)) {
    return { sponsor: null, regular: restaurants };
  }
  return {
    sponsor: { id: placement.id, restaurant },
    regular: restaurants.filter(r => r.id !== restaurant.id),
  };
}

/** Both the Home child and Browse header report positions relative to the
 * start of their scroll content. Exclude the floating tab bar and tracker. */
export function halfVisible(top: number, height: number, offset: number, viewport: number, clearance: number) {
  const visible = Math.min(top + height, offset + viewport - clearance) - Math.max(top, offset);
  return height > 0 && visible >= height / 2;
}

const refreshMs = 60_000;

/** Time left comes from the server. A slow/hung poll must never extend a
 * slot past its deadline or reinstate a booking after a newer poll. */
export function watchPlacement(
  read: () => Promise<SponsoredPlacement | null>,
  publish: (placement: SponsoredPlacement | null) => void,
) {
  let version = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  async function refresh() {
    const request = ++version;
    const start = performance.now();
    const placement = await read().catch(() => null);
    if (request !== version) return;
    clearTimeout(expiry);
    const remaining = placement ? placement.remainingSeconds * 1000 - (performance.now() - start) : 0;
    if (remaining <= 0) return publish(null);
    publish(placement);
    // Bound the lifetime of a cached response even if connectivity drops.
    expiry = setTimeout(() => publish(null), Math.min(remaining, refreshMs * 2));
  }
  void refresh();
  const poll = setInterval(refresh, refreshMs);
  return () => {
    version++;
    clearInterval(poll);
    clearTimeout(expiry);
  };
}
