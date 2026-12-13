import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { db, isBackendLive } from '../data';
import { getHandoffContact } from '../data/handoffContact';
import type { Order } from '../data/types';
import { prioritizeUpdates, readOrderReply, type OrderUpdate } from '../lib/orderAttention';
import { useSession } from '../store/session';

const TERMINAL: Order['status'][] = ['delivered', 'cancelled', 'rejected'];
const RETRY_MS = [3_000, 10_000, 20_000];
type Snapshot = { owner: number; items: OrderUpdate[]; failed: boolean };
type Surface = 'banner' | 'inbox';

/** One foreground session. Only retry failed reads, never poll healthy orders.
 * A list refresh may keep order details for the same customer, but replies
 * must be revalidated before we can show a request again. */
function watchOrders(owner: number, surface: Surface, setSnapshot: Dispatch<SetStateAction<Snapshot | null>>) {
  let stopped = false;
  const current = () => !stopped && owner === useSession.getState().favoriteIdentityVersion;
  let listRetry: ReturnType<typeof setTimeout> | undefined;
  const subscriptions = new Map<string, () => void>();
  const retainOrders = (failed: boolean) => {
    setSnapshot(prev => {
      const items = prev?.owner === owner ? prev.items.map(({ order }) => ({ order, reply: null })) : [];
      return failed || items.length ? { owner, failed, items } : null;
    });
  };

  function watch(initial: Order) {
    let order = initial;
    let version = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let unsubscribe: (() => void) | undefined;
    const stop = () => {
      closed = true;
      clearTimeout(retry);
      unsubscribe?.();
    };
    function publish(update: OrderUpdate) {
      setSnapshot(prev => prev?.owner === owner ? {
        ...prev, items: prev.items.map(item => item.order.id === order.id ? update : item),
      } : prev);
    }
    function remove() {
      stop();
      subscriptions.delete(order.id);
      setSnapshot(prev => prev?.owner === owner
        ? { ...prev, items: prev.items.filter(item => item.order.id !== order.id) } : prev);
    }
    async function refresh(updated: Order, attempt = 0) {
      if (!current() || closed || updated.id !== order.id) return;
      if (updated.userId !== order.userId || TERMINAL.includes(updated.status)) return remove();
      clearTimeout(retry);
      const request = ++version;
      order = updated;
      if (request > 1) publish({ order, reply: null });
      try {
        const reply = await readOrderReply(order, db.orders.itemRecovery, isBackendLive ? getHandoffContact : async () => null);
        if (current() && !closed && request === version) publish({ order, reply });
      } catch {
        if (!current() || closed || request !== version) return;
        publish({ order, reply: null, unavailable: true });
        if (attempt < RETRY_MS.length) {
          retry = setTimeout(() => void refresh(order, attempt + 1), RETRY_MS[attempt]);
        }
      }
    }
    subscriptions.set(order.id, stop);
    void refresh(order);
    unsubscribe = db.orders.subscribe(order.id, updated => void refresh(updated), surface, state => {
      if (!current() || closed) return;
      if (state === 'unavailable') return remove();
      if (state === 'offline') {
        // The order adapter retries the status lookup itself. Do not trust
        // an in-flight response about the last known version of this order.
        ++version;
        clearTimeout(retry);
        publish({ order, reply: null, unavailable: true });
      }
    });
    if (closed) unsubscribe();
  }

  async function load(attempt = 0) {
    if (!current()) return;
    try {
      const orders = await db.orders.listActive();
      if (!current()) return;
      setSnapshot({ owner, items: orders.map(order => ({ order, reply: null })), failed: false });
      for (const order of orders) watch(order);
    } catch {
      if (!current()) return;
      subscriptions.forEach(stop => stop());
      subscriptions.clear();
      retainOrders(true);
      if (attempt < RETRY_MS.length) {
        listRetry = setTimeout(() => void load(attempt + 1), RETRY_MS[attempt]);
      }
    }
  }

  retainOrders(false);
  void load();
  return () => {
    stopped = true;
    clearTimeout(listRetry);
    subscriptions.forEach(stop => stop());
  };
}

export function useOrderUpdates(surface: Surface) {
  const owner = useSession(s => s.favoriteIdentityVersion);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [now, setNow] = useState(Date.now);
  const reload = useCallback(() => setRevision(r => r + 1), []);

  useFocusEffect(useCallback(() => {
    let stop: (() => void) | undefined;
    const sync = (state: AppStateStatus | null) => {
      stop?.();
      stop = state === 'active' || state === null ? watchOrders(owner, surface, setSnapshot) : undefined;
    };
    sync(AppState.currentState);
    const sub = AppState.addEventListener('change', sync);
    return () => {
      sub.remove();
      stop?.();
    };
  }, [owner, revision, surface]));

  const data = snapshot?.owner === owner ? snapshot : null;
  useEffect(() => {
    const currentTime = Date.now();
    const next = data?.items.reduce((soonest, item) => {
      const deadline = item.reply?.deadline;
      return deadline && deadline > currentTime ? Math.min(soonest, deadline) : soonest;
    }, Infinity);
    if (!next || !Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), next - currentTime + 20);
    return () => clearTimeout(timer);
  }, [data, now]);
  return {
    updates: prioritizeUpdates(data?.items ?? [], Math.max(now, Date.now())),
    loading: !data,
    failed: !!data && (data.failed || data.items.some(item => item.unavailable)),
    reload,
  };
}
