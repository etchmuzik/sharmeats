import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { AppState, Keyboard, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { db } from '../data';
import type { Restaurant, SponsoredPlacement, SponsoredSlot } from '../data/types';
import { halfVisible, refreshClosedSponsor, splitSponsor, watchPlacement } from '../lib/sponsoredPlacement';
import { useTabsClearance } from '../navigation/TabsScroll';

type Options = {
  catalog: Restaurant[];
  setCatalog: Dispatch<SetStateAction<Restaurant[]>>;
  results: Restaurant[];
  revision: number;
  enabled: boolean;
};

export function useSponsoredPlacement(slot: SponsoredSlot, { catalog, setCatalog, results, revision, enabled }: Options) {
  const [placement, setPlacement] = useState<SponsoredPlacement | null>(null);
  const { sponsor, regular } = useMemo(() => splitSponsor(results, enabled ? placement : null),
    [results, enabled, placement]);
  const id = sponsor?.id;
  const clearance = useTabsClearance();
  const feed = useRef({ offset: 0, viewport: 0, top: 0, height: 0 });
  const seen = useRef(new Set<string>());
  const active = useRef(false);

  // Pull-to-refresh, resuming the app and toggling filters are the same visit.
  useFocusEffect(useCallback(() => { seen.current.clear(); }, []));
  useFocusEffect(useCallback(() => {
    let stop: (() => void) | undefined;
    function change(state: string) {
      stop?.();
      active.current = state === 'active';
      setPlacement(null);
      stop = active.current
        ? watchPlacement(() => db.restaurants.sponsored(slot), setPlacement)
        : undefined;
    }
    change(AppState.currentState);
    const listener = AppState.addEventListener('change', change);
    return () => {
      active.current = false;
      stop?.();
      listener.remove();
    };
  }, [slot, revision]));

  // Reconcile against the original catalog so changing search, sort or
  // Open now never issues another read. A newer catalog always wins.
  useEffect(() => {
    if (!placement || !active.current) return;
    let current = true;
    void refreshClosedSponsor(catalog, placement, db.restaurants.get).then(fresh => {
      if (current && active.current && fresh) setCatalog(previous => previous === catalog ? fresh : previous);
    }).catch(() => {});
    return () => { current = false; };
  }, [catalog, placement, setCatalog]);

  const view = useCallback(() => {
    if (!id || !active.current || seen.current.has(id)) return;
    seen.current.add(id);
    void db.restaurants.recordSponsoredEvent(id, 'view').catch(() => {});
  }, [id]);

  // Layout alone does not mean visible. Check the actual viewport after
  // scrolling settles, without re-rendering the feed on every scroll frame.
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const check = useCallback(() => {
    if (!id || !active.current || seen.current.has(id)) return;
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      const { top, height, offset, viewport } = feed.current;
      if (!Keyboard.isVisible() && halfVisible(top, height, offset, viewport, clearance)) view();
    }, 500);
  }, [id, clearance, view]);
  useLayoutEffect(() => {
    if (!id) return;
    check();
    const keyboard = Keyboard.addListener('keyboardDidHide', check);
    return () => { clearTimeout(pending.current); keyboard.remove(); };
  }, [id, check]);

  return {
    sponsor,
    regular,
    onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
      feed.current.offset = nativeEvent.contentOffset.y;
      check();
    },
    onViewport({ nativeEvent }: LayoutChangeEvent) {
      feed.current.viewport = nativeEvent.layout.height;
      check();
    },
    onCard({ nativeEvent }: LayoutChangeEvent) {
      feed.current.top = nativeEvent.layout.y;
      feed.current.height = nativeEvent.layout.height;
      check();
    },
    onOpen() {
      if (!id || !active.current) return;
      view(); // A direct tap may be faster than the visibility check.
      void db.restaurants.recordSponsoredEvent(id, 'tap').catch(() => {});
    },
  };
}
