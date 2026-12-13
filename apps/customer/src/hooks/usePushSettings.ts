import type { NotificationTestResult } from '@sharmeats/notification-taps';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { isBackendLive } from '../data';
import { getPermissionDecision, requestPushPermission, testPushOnDevice } from '../lib/push';
import type { PermissionDecision } from '../lib/pushPermission';
import { useSession } from '../store/session';

type Notice = 'ask' | 'blocked' | 'retry' | 'ready' | null;

function permissionNotice(decision: PermissionDecision): Notice {
  switch (decision) {
    case 'register': return 'ready';
    case 'may_prompt': return 'ask';
    case 'settings_only': return 'blocked';
    case 'unsupported': return null;
  }
}

function signedInOwner(session: ReturnType<typeof useSession.getState>) {
  return session.hydrated && session.isSignedIn && session.phone && session.phone !== 'guest'
    ? session.favoriteIdentityVersion : null;
}

/** Device permission is independent of both preference switches. Opening the
 * screen or returning from device settings must never trigger the OS prompt. */
export function usePushSettings() {
  const owner = useSession(signedInOwner);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ owner: number; status: NotificationTestResult }>();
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
      setNotice(permissionNotice(next));
      if (next !== 'register') setResult(undefined);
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
      if (!registered && (next === 'register' || next === 'may_prompt')) setNotice('retry');
      else setNotice(permissionNotice(next));
    } finally {
      requesting.current = false;
      setBusy(false);
    }
  };

  const testResult = result?.owner === owner ? result.status : null;
  const coolingDown = testResult === 'queued' || testResult === 'rate_limited';
  useEffect(() => {
    if (!coolingDown) return;
    const timer = setTimeout(() => setResult(undefined), 60_000);
    return () => clearTimeout(timer);
  }, [coolingDown]);

  const canTest = isBackendLive && owner !== null && notice === 'ready';
  const test = async () => {
    if (!canTest || requesting.current || coolingDown) return;
    const current = () => signedInOwner(useSession.getState()) === owner;
    requesting.current = true;
    version.current++;
    setResult(undefined);
    setBusy(true);
    try {
      const status = await testPushOnDevice(current);
      if (!current()) return;
      if (status === 'settings_only' || status === 'may_prompt' || status === 'unsupported') {
        setNotice(permissionNotice(status));
      } else {
        setResult({ owner, status });
      }
    } catch {
      if (current()) setResult({ owner, status: 'unavailable' });
    } finally {
      requesting.current = false;
      setBusy(false);
    }
  };

  return { notice: notice === 'ready' ? null : notice, busy, enable, canTest, test, testResult, coolingDown };
}
