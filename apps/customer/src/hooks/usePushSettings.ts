import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { isBackendLive } from '../data';
import { getPermissionDecision, requestPushPermission } from '../lib/push';

type Notice = 'ask' | 'blocked' | 'retry' | null;

/** Device permission is independent of both preference switches. Opening the
 * screen or returning from device settings must never trigger the OS prompt. */
export function usePushSettings() {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const requesting = useRef(false);
  const version = useRef(0);

  useFocusEffect(useCallback(() => {
    if (!isBackendLive) return;
    const refresh = async () => {
      // The OS permission sheet itself can generate a resume event.
      if (requesting.current) return;
      const request = ++version.current;
      const next = await getPermissionDecision();
      if (request !== version.current) return;
      setNotice(next === 'settings_only' ? 'blocked' : next === 'may_prompt' ? 'ask' : null);
    };
    void refresh();
    const resume = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { version.current++; resume.remove(); };
  }, []));

  const enable = async () => {
    if (requesting.current || (notice !== 'ask' && notice !== 'retry')) return;
    requesting.current = true;
    version.current++;
    setBusy(true);
    try {
      const registered = await requestPushPermission('settings');
      const next = await getPermissionDecision();
      // A customer can allow the OS prompt even if token registration fails.
      // In that case the same action retries registration without another ask.
      if (next === 'settings_only') setNotice('blocked');
      else if (registered || next === 'unsupported') setNotice(null);
      else setNotice('retry');
    } finally {
      requesting.current = false;
      setBusy(false);
    }
  };

  return { notice, busy, enable };
}
