'use client';

import { useCallback, useSyncExternalStore } from 'react';

const key = 'dispatch-language';
const changed = 'sharmeats:ops-language';
let temporary: string | null = null;

function stored() {
  if (temporary !== null) return temporary;
  try { return window.localStorage.getItem(key) === 'ar' ? 'ar' : 'en'; }
  catch { return 'en'; }
}

function subscribe(notify: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === key || event.key === null) notify();
  }
  window.addEventListener('storage', onStorage);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(changed, notify);
  };
}

function toggleLanguage() {
  const next = stored() === 'ar' ? 'en' : 'ar';
  try { window.localStorage.setItem(key, next); temporary = null; }
  catch { temporary = next; }
  window.dispatchEvent(new Event(changed));
}

export function useOpsLanguage() {
  const arabic = useSyncExternalStore(subscribe, stored, () => 'en') === 'ar';
  const label = useCallback((en: string, ar: string) => arabic ? ar : en, [arabic]);
  return { arabic, label, toggleLanguage };
}
