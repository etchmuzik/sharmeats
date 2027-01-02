import { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { listStoreProductNames, type StoreCatalogue } from '../data/supabase/storeCatalogues';
import { readWithDeadline } from '../lib/readWithDeadline';
import { editionKey, indexStoreNames, matchStoreNames } from './storeSearch';

type Snapshot = { edition: string; index: ReturnType<typeof indexStoreNames> };

// A settled search can start the read, but continued typing must not restart
// the pages. Cache only the current set of public editions on this Browse tab.
export function useStoreProductSearch(rows: StoreCatalogue[], query: string, enabled: boolean) {
  const edition = editionKey(rows);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [requested, setRequested] = useState<StoreCatalogue[] | null>(null);
  const [failure, setFailure] = useState<StoreCatalogue[] | null>(null);
  const ready = snapshot?.edition === edition;
  useEffect(() => {
    if (enabled && !ready) setRequested(rows);
  }, [enabled, ready, rows]);

  useFocusEffect(useCallback(() => {
    if (requested !== rows || ready || failure === rows) return;
    const request = new AbortController();
    readWithDeadline(() => listStoreProductNames(rows, request.signal), request.signal)
      .then(products => {
        if (!request.signal.aborted) setSnapshot({ edition, index: indexStoreNames(products) });
      })
      .catch(() => {
        if (!request.signal.aborted) setFailure(rows);
      })
      .finally(() => request.abort());
    return () => request.abort();
  }, [requested, rows, ready, failure, edition]));

  const matches = useMemo(() => enabled && snapshot?.edition === edition
    ? matchStoreNames(snapshot.index, query) : [], [enabled, snapshot, edition, query]);
  return { matches, pending: enabled && !ready && failure !== rows, failed: enabled && failure === rows };
}
