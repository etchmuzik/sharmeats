import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { menuStockPollMs, watchMenuStock } from './menuStockRefresh';

export function useMenuStockRefresh<T>(
  scope: string | undefined,
  revision: number,
  read: () => Promise<T>,
  accept: (value: T) => number,
  fail: () => void,
) {
  const handlers = useRef({ scope, revision, read, accept, fail });
  handlers.current = { scope, revision, read, accept, fail };
  useFocusEffect(useCallback(() => {
    if (!scope) return;
    const current = () => handlers.current.scope === scope && handlers.current.revision === revision;
    const watcher = watchMenuStock(
      () => handlers.current.read(),
      value => current() ? handlers.current.accept(value) : menuStockPollMs,
      () => { if (current()) handlers.current.fail(); },
      () => AppState.currentState === 'background' || AppState.currentState === 'inactive',
    );
    const resume = AppState.addEventListener('change', state => { if (state === 'active') void watcher.refresh(); });
    return () => { watcher.stop(); resume.remove(); };
  }, [scope, revision]));
}
