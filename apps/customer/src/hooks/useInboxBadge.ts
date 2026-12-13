import { useCallback, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { db } from '../data';
import { isInboxEnabled } from '../lib/inbox';
import { useSession } from '../store/session';

export function useInboxOwner() {
  return useSession(s => isInboxEnabled() && s.hydrated && s.isSignedIn && s.phone && s.phone !== 'guest'
    ? s.favoriteIdentityVersion : null);
}

/** Reload only while the relevant surface is visible. A push is a hint to
 * refresh, never proof that the inbox gained an unread row. */
export function useInboxRefresh(refresh: () => void, enabled = true) {
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    refresh();
    const resume = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    let pending: ReturnType<typeof setTimeout> | undefined;
    const receipt = Platform.OS === 'web' ? null : Notifications.addNotificationReceivedListener(() => {
      clearTimeout(pending);
      pending = setTimeout(() => { if (AppState.currentState === 'active') refresh(); }, 1000);
    });
    return () => {
      clearTimeout(pending);
      receipt?.remove();
      resume.remove();
    };
  }, [enabled, refresh]));
}

export function useInboxBadge() {
  const owner = useInboxOwner();
  const version = useRef(0);
  const [result, setResult] = useState<{ owner: number; count: number } | null>(null);
  const refresh = useCallback(() => {
    if (owner === null) return;
    const request = ++version.current;
    const current = () => request === version.current && owner === useSession.getState().favoriteIdentityVersion;
    void db.user.unreadNotificationCount().then(count => {
      if (current()) setResult({ owner, count });
    }).catch(() => { if (current()) setResult(null); });
  }, [owner]);
  useInboxRefresh(refresh, owner !== null);
  return { enabled: owner !== null, count: result && result.owner === owner ? result.count : 0 };
}
