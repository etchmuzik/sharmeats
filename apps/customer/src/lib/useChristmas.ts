import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { startsAt, endsAt, isChristmas } from './christmas';

export function useChristmas() {
  const [active, setActive] = useState(() => isChristmas(Date.now()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      const now = Date.now();
      setActive(isChristmas(now));
      if (now >= endsAt) return;
      const next = now < startsAt ? startsAt : endsAt;
      // Native timers use a signed 32-bit delay. Recheck long waits in chunks.
      timer = setTimeout(refresh, Math.min(next - now, 2_000_000_000));
    };
    refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, []);
  return active;
}
