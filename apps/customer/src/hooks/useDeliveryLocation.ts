import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { db } from '../data';
import type { AddressKind } from '../data/types';
import { nearbyArea, nearSharm, type AreaCenter } from '../lib/deliveryArea';
import { locateDevice, type LocationPoint, type LocationResult } from '../lib/deviceLocation';
import { useSession } from '../store/session';

type Pin = { point: LocationPoint; accuracy: number | null };
type LocationError = 'denied' | 'failed' | 'imprecise' | 'outside';

// A deep link to Add must never prompt. Only an in-app "Use my current
// location" tap can arm the next Add screen, and only for this transition.
// No device coordinates in URLs, navigation state or device storage.
let requestUntil = 0;
export function useStartLocatedAddress() {
  const router = useRouter();
  return (kind: AddressKind) => {
    requestUntil = Date.now() + 5_000;
    router.push(`/address/add?kind=${kind}`);
  };
}

/** `manual` is `draft` that never looks on its own: a parcel's two ends must not
 * both start at the sender's own position. */
export function useDeliveryLocation(mode: 'suggest' | 'draft' | 'manual' | 'retain' | 'off') {
  const owner = useSession(s => s.phone);
  const optedIn = useSession(s => s.nearbySuggestionsEnabled);
  const [pin, setPin] = useState<Pin | null>(null);
  const [error, setError] = useState<LocationError | null>(null);
  const [pending, setPending] = useState<'silent' | 'request' | null>(null);
  const request = useRef<AbortController | null>(null);
  const edited = useRef(false);

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setPending(null);
  }, []);

  const placePin = useCallback((point: LocationPoint | null) => {
    // A tap, drag or deliberate removal always wins against a late fix,
    // including one that arrives after a trip to Settings.
    edited.current = true;
    cancel();
    setError(null);
    setPin(point ? { point, accuracy: null } : null);
  }, [cancel]);

  const locate = useCallback(async (intent: 'silent' | 'request') => {
    if (AppState.currentState === 'background') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (intent === 'request') {
      // A failed refresh must not leave an old GPS suggestion ready to save.
      edited.current = false;
      setPin(previous => previous?.accuracy == null ? previous : null);
    }
    if (mode === 'suggest') setPin(null);
    setPending(intent);
    setError(null);
    // Ranking restaurants tolerates an approximate fix. A pin never does.
    const precision = mode === 'suggest' ? 'area' : 'pin';
    const result: LocationResult = await locateDevice(intent, controller.signal, precision);
    if (controller.signal.aborted || result.status === 'cancelled') return;
    request.current = null;
    setPending(null);
    if (result.status === 'located') {
      if (!nearSharm(result.point)) {
        setError('outside');
        return;
      }
      if (mode === 'draft') {
        edited.current = true;
        // An old address-only grant must not silently opt anyone into discovery.
        const session = useSession.getState();
        if (intent === 'request' && session.phone === owner) session.enableNearbySuggestions();
      }
      setPin({ point: result.point, accuracy: result.accuracy });
    } else if (result.status === 'unavailable') {
      if (intent === 'request') setError('failed');
    } else {
      setError(result.status);
    }
  }, [mode, owner]);

  useEffect(() => {
    if (mode === 'off') setPin(null);
  }, [mode]);
  useEffect(() => { setPin(null); }, [owner]);
  // Switching suggestions off in Settings drops any discovery fix at once.
  // The address editor keeps its pin: that read was an explicit tap.
  useEffect(() => {
    if (!optedIn && mode !== 'draft' && mode !== 'manual') setPin(null);
  }, [optedIn, mode]);

  useFocusEffect(useCallback(() => {
    if (mode === 'off' || (mode === 'suggest' && !optedIn)) return;
    const start = () => {
      if (mode === 'retain' || mode === 'manual' || edited.current || request.current || AppState.currentState === 'background') return;
      const explicit = mode === 'draft' && requestUntil > Date.now();
      if (mode === 'draft') requestUntil = 0;
      void locate(explicit ? 'request' : 'silent');
    };
    const stop = () => {
      cancel();
      if (mode !== 'draft' && mode !== 'manual') setPin(null);
    };
    start();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'background') stop();
      if (state === 'active') start();
    });
    // A tab change may reuse a fix. Backgrounding always drops it.
    return () => { listener.remove(); cancel(); };
  }, [mode, owner, cancel, locate, optedIn]));

  return {
    pin: mode === 'off' ? null : pin, optedIn,
    error, locating: !!pending, requesting: pending === 'request', placePin, cancel,
    locate: () => void locate('request'),
  };
}

export function useNearbyArea(point: LocationPoint | null) {
  const [centers, setCenters] = useState<AreaCenter[]>([]);
  const enabled = !!point;
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    db.zones.centers().then(rows => {
      if (active) setCenters(rows);
    }).catch(() => {}); // Optional local hint. Never block a pin on a directory read.
    return () => { active = false; };
  }, [enabled]);
  return point ? nearbyArea(point, centers) : null;
}
