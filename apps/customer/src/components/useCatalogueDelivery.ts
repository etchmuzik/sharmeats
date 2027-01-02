import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { db } from '../data';
import { readWithDeadline } from '../lib/readWithDeadline';
import { useSession } from '../store/session';
import { deliveryCandidates } from '../lib/catalogueDelivery';
import type { Storefront } from '../lib/ownedStorefronts';

export function useCatalogueDelivery(revision: number | null, brand?: Storefront) {
  const identity = useSession(s => s.favoriteIdentityVersion);
  const [result, setResult] = useState<{ identity: typeof identity; keys: Storefront[] } | null>(null);
  useFocusEffect(useCallback(() => {
    if (revision === null) return;
    const request = new AbortController();
    setResult(null);
    readWithDeadline(() => deliveryCandidates(
      () => db.verticals.list(), verticalId => db.restaurants.list({ verticalId }), request.signal, brand,
    ), request.signal).then(keys => {
      if (!request.signal.aborted) setResult({ identity, keys });
    }).catch(() => { request.abort(); });
    return () => request.abort();
  }, [revision, brand, identity]));
  return result && result.identity === identity ? result.keys : undefined;
}

export function useStoreRoute(brand: Storefront) {
  const router = useRouter();
  const addressId = useSession(s => s.selectedAddressId);
  const owner = useSession(s => s.favoriteIdentityVersion);
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'unavailable' | 'failed'>('idle');

  useFocusEffect(useCallback(() => {
    setState('idle');
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [addressId, owner, brand]));

  const chooseAddress = () => router.push('/address/picker');
  async function open() {
    if (active.current) return;
    if (!addressId) { chooseAddress(); return; }
    const request = new AbortController();
    active.current = request;
    const current = () => !request.signal.aborted && useSession.getState().selectedAddressId === addressId &&
      useSession.getState().favoriteIdentityVersion === owner;
    setState('loading');
    try {
      const id = await readWithDeadline(() => db.restaurants.resolveOwnedStore(brand, addressId), request.signal);
      if (!current()) return;
      setState(id ? 'idle' : 'unavailable');
      if (id) router.push({ pathname: '/restaurant/[id]', params: { id } });
    } catch {
      if (current()) setState('failed');
    } finally {
      if (active.current === request) active.current = null;
    }
  }

  const busy = state === 'loading';
  return { state, busy, addressId, chooseAddress, open };
}
