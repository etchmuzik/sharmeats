import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'expo-router';
import { useSession } from '../store/session';
import { db } from '../data';
import type { Address, Hotel, Zone } from '../data/types';
import { hasValidPin } from '../lib/nearbyAddress';
import type { LocationPoint } from '../lib/deviceLocation';
import { useDeliveryLocation, useNearbyArea } from './useDeliveryLocation';

type Discovery = {
  origin: LocationPoint | null;
  zone?: Zone;
  address: Address | null;
  hotel: Hotel | null;
  refreshAddress: () => void;
};

const DiscoveryContext = createContext<Discovery>({
  origin: null, address: null, hotel: null, refreshAddress: () => {},
});

export const useDiscoveryLocation = () => useContext(DiscoveryContext);

/** Share one foreground origin across the catalog. Only Home can start a
 * device read. Browse and Cart can reuse it without prompting or polling. */
export function DiscoveryLocation({ children }: { children: ReactNode }) {
  const path = usePathname();
  const hydrated = useSession(s => s.hydrated);
  const selected = useSession(s => s.selectedAddressId);
  const owner = useSession(s => s.phone);
  const [revision, refresh] = useState(0);
  const [saved, setSaved] = useState<{ owner: string | null; address: Address; hotel: Hotel | null } | null>(null);
  const enabled = hydrated && ['/home', '/browse', '/cart'].includes(path);
  const location = useDeliveryLocation(!enabled || selected ? 'off' : path === '/home' ? 'suggest' : 'retain');

  useEffect(() => {
    setSaved(null);
    if (!enabled || !selected) return;
    let current = true;
    db.user.listAddresses().then(async rows => {
      const address = rows.find(row => row.id === selected);
      if (!current || !address) return;
      setSaved({ owner, address, hotel: null });
      if (address.hotelId) {
        const hotel = await db.hotels.get(address.hotelId);
        if (current) setSaved({ owner, address, hotel });
      }
    }).catch(() => {}); // An unavailable address must not substitute a device pin.
    return () => { current = false; };
  }, [enabled, owner, selected, revision]);

  const valid = saved?.owner === owner && saved.address.id === selected ? saved : null;
  const address = valid?.address ?? null;
  const hotel = valid?.hotel ?? null;
  const origin = selected
    ? address && hasValidPin(address) ? address : null
    : location.pin?.point ?? null;
  const area = useNearbyArea(origin);

  return <DiscoveryContext.Provider value={{
    origin, zone: hotel?.zone ?? area ?? undefined, address, hotel,
    refreshAddress: () => refresh(n => n + 1),
  }}>{children}</DiscoveryContext.Provider>;
}
