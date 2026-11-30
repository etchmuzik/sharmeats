import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ticketActions } from './ticketActions';
import type { RestaurantOrder } from './orders';

export function useTicketActions(onReceipt: (row: RestaurantOrder) => void, scope: string | ReadonlySet<string> | undefined) {
  const states = useSyncExternalStore(ticketActions.subscribe, ticketActions.snapshot, ticketActions.snapshot);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const includes = useCallback((id: string) => {
    const current = currentScope.current;
    return typeof current === 'string' ? current === id : current?.has(id) === true;
  }, []);
  useEffect(() => ticketActions.onReceipt(row => { if (includes(row.id)) onReceipt(row); }), [includes, onReceipt]);
  const pending = [...states].some(([id, phase]) => phase === 'unconfirmed' && includes(id));
  useFocusEffect(useCallback(() => {
    if (!pending) return;
    const check = () => {
      if (AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
      for (const [id, state] of ticketActions.snapshot()) {
        if (state === 'unconfirmed' && includes(id)) void ticketActions.check(id);
      }
    };
    const timer = setInterval(check, 10_000);
    const resume = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    if (Platform.OS === 'web') window.addEventListener('online', check);
    return () => {
      clearInterval(timer);
      resume.remove();
      if (Platform.OS === 'web') window.removeEventListener('online', check);
    };
  }, [pending, includes]));
  return states;
}
