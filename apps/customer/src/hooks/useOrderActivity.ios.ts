import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { isRunningInExpoGo, requireOptionalNativeModule } from 'expo';
import { usePathname } from 'expo-router';
import { db } from '../data';
import type { Order } from '../data/types';
import { translateForLocale } from '../i18n';
import { useSession } from '../store/session';
import { liveDelivery, nextActivityRead, syncActivity } from '../lib/liveDelivery';

function getActivity() {
  // Expo Go and binaries built before we added the extension have no factory.
  // Never evaluate expo-widgets or SwiftUI until the native module is present.
  try {
    if (isRunningInExpoGo() || !requireOptionalNativeModule('ExpoWidgets')) return null;
    return (require('../lib/orderLiveActivity.ios') as typeof import('../lib/orderLiveActivity.ios')).orderActivity;
  } catch {
    return null;
  }
}

export function useOrderActivity() {
  const hydrated = useSession(s => s.hydrated);
  const identity = useSession(s => s.favoriteIdentityVersion);
  const signedIn = useSession(s => s.isSignedIn && !!s.phone && s.phone !== 'guest');
  const locale = useSession(s => s.locale);
  // A checkout lands on the receipt, including when another order is active.
  const receipt = usePathname().match(/^\/order\/[^/]+$/)?.[0];
  const queue = useRef(Promise.resolve());
  const lastStarted = useRef<string | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    const factory = getActivity();
    if (!factory) return;
    let disposed = false;
    let revision = 0;
    let watched: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const current = () => !disposed && useSession.getState().favoriteIdentityVersion === identity;
    function render(order: Order | null) {
      const snapshot = order && liveDelivery(order, locale, (key, vars) => translateForLocale(locale, key, vars), Date.now());
      queue.current = queue.current.then(async () => {
        if (!current() || !factory) return;
        const next = snapshot && order ? order.id : null;
        // Respect manual dismissal. The order id stays in JS memory only.
        await syncActivity(factory, snapshot, !!next && lastStarted.current !== next);
        lastStarted.current = next;
      }).catch(() => {
        // Disabled, unsupported or rate-limited. In-app tracking stays available.
      });
    }

    if (!signedIn) {
      render(null);
      return () => { disposed = true; };
    }

    function schedule(order?: Order) {
      clearTimeout(timer);
      if (!current() || AppState.currentState !== 'active') return;
      const delay = nextActivityRead(order?.scheduledFor ?? order?.etaAt, Date.now());
      timer = setTimeout(() => void refresh(), delay);
    }
    async function refresh() {
      if (!current() || AppState.currentState !== 'active') return;
      clearTimeout(timer);
      const token = ++revision;
      try {
        const [order] = await db.orders.listActive();
        if (!current() || revision !== token) return;
        render(order ?? null);
        if (order) schedule(order);
        if ((order?.id ?? null) === watched) return;
        unsubscribe?.();
        watched = order?.id ?? null;
        if (!order) return;
        const onEnd = () => {
          if (!current() || watched !== order.id) return;
          ++revision;
          watched = null;
          unsubscribe?.();
          render(null);
          void refresh();
        };
        unsubscribe = db.orders.subscribe(order.id, updated => {
          if (!current() || updated.id !== watched) return;
          if (['delivered', 'cancelled', 'rejected'].includes(updated.status)) return onEnd();
          ++revision;
          render(updated);
          schedule(updated);
        }, 'live-activity', status => {
          if (status === 'unavailable') onEnd();
        });
      } catch {
        // Retry transient initial failures too. Failed reads never renew freshness.
        if (current() && revision === token) schedule();
      }
    }
    void refresh();
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else clearTimeout(timer);
    });
    return () => {
      disposed = true;
      foreground.remove();
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [hydrated, signedIn, locale, identity, receipt]);
}
