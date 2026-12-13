import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { db, isBackendLive } from '../data';
import { getHandoffContact } from '../data/handoffContact';
import type { Order } from '../data/types';
import { prioritizeUpdates, readOrderReply, type OrderUpdate } from '../lib/orderAttention';
import { useSession } from '../store/session';

const TERMINAL: Order['status'][] = ['delivered', 'cancelled', 'rejected'];

/** Reuse the order stream for requests as well as status. Handoff responses
 * emit an order update even when the stage stays the same (migration 240).
 * No periodic request polling. Stop subscriptions when the screen loses focus. */
export function useOrderUpdates(surface: 'banner' | 'inbox') {
  const owner = useSession(s => s.favoriteIdentityVersion);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ owner: number; items: OrderUpdate[]; failed: boolean } | null>(null);
  const [now, setNow] = useState(Date.now);
  const reload = useCallback(() => setRevision(r => r + 1), []);

  useFocusEffect(useCallback(() => {
    let current = true;
    const subscriptions = new Map<string, () => void>();
    const versions = new Map<string, number>();
    const publish = (order: Order, update: Partial<OrderUpdate>) => {
      setSnapshot(prev => prev && prev.owner === owner ? {
        ...prev, items: prev.items.map(item => item.order.id === order.id ? { order, reply: null, ...update } : item),
      } : prev);
    };
    function remove(id: string) {
      versions.delete(id);
      subscriptions.get(id)?.();
      subscriptions.delete(id);
      setSnapshot(prev => prev && prev.owner === owner
        ? { ...prev, items: prev.items.filter(item => item.order.id !== id) } : prev);
    }
    async function refresh(order: Order) {
      if (!current) return;
      if (TERMINAL.includes(order.status)) return remove(order.id);
      const version = (versions.get(order.id) ?? 0) + 1;
      versions.set(order.id, version);
      try {
        const reply = await readOrderReply(order, db.orders.itemRecovery, isBackendLive ? getHandoffContact : async () => null);
        if (current && versions.get(order.id) === version) publish(order, { reply });
      } catch {
        if (current && versions.get(order.id) === version) publish(order, { unavailable: true });
      }
    }
    setSnapshot(null);
    void db.orders.listActive().then(orders => {
      if (!current) return;
      setSnapshot({ owner, items: orders.map(order => ({ order, reply: null })), failed: false });
      for (const order of orders) {
        void refresh(order);
        const stop = db.orders.subscribe(order.id, updated => {
          if (!current || updated.id !== order.id) return;
          if (updated.userId !== order.userId) return remove(order.id);
          void refresh(updated);
        }, surface, state => {
          if (current && state === 'unavailable') remove(order.id);
        });
        subscriptions.set(order.id, stop);
      }
    }).catch(() => {
      if (current) setSnapshot({ owner, items: [], failed: true });
    });
    const sub = AppState.addEventListener('change', state => { if (state === 'active') reload(); });
    return () => {
      current = false;
      sub.remove();
      subscriptions.forEach(stop => stop());
    };
  }, [owner, revision, surface, reload]));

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
