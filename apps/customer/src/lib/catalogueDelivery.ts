import type { Restaurant, Vertical } from '../data/types';
import { effectiveIsOpen } from './openHours';
import { ownedStoreKey, storefronts, type Storefront } from './ownedStorefronts';

type Retail = typeof storefronts[Storefront]['vertical'];

// An open shop means we may offer a delivery check. Only the address-specific
// server resolver can select a real menu. Never convert snapshot SKUs to stock.
export async function deliveryCandidates(
  visible: () => Promise<Vertical[]>,
  list: (vertical: Retail) => Promise<Restaurant[]>,
  signal: AbortSignal,
  brand?: Storefront,
): Promise<Storefront[]> {
  const allowed = await visible();
  if (signal.aborted) return [];
  const verticals = new Set(allowed.map(row => row.id));
  const requested = brand ? [storefronts[brand].vertical] : ['grocery', 'pharmacy'] as const;
  const results = await Promise.all(requested.filter(v => verticals.has(v)).map(async vertical => {
    const keys: Storefront[] = [];
    for (const row of await list(vertical)) {
      const key = ownedStoreKey(row);
      if (key && (!brand || key === brand) && row.verticalId === vertical && effectiveIsOpen(row)) keys.push(key);
    }
    return keys;
  }));
  return signal.aborted ? [] : Array.from(new Set(results.flat()));
}
