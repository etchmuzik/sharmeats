import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { db } from '../data';
import type { User } from '../data/types';
import { success } from '../haptics';
import { useGoBack } from '../lib/navigation';
import { profileConfirmed, type ProfileChanges } from '../lib/profileChanges';
import { useSession } from '../store/session';

/** Keep failed reads distinct from empty profiles and keep edits on failed saves. */
export function useProfileEditor() {
  const owner = useSession(s => s.favoriteIdentityVersion);
  const goBack = useGoBack('/(tabs)/profile');
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{ owner: number; user: User | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const pending = useRef(false);
  const active = useRef(false);
  const profile = read?.owner === owner ? read.user : undefined;
  useFocusEffect(useCallback(() => {
    let current = true;
    active.current = true;
    setRead(null);
    setSaveFailed(false);
    db.user.getMe()
      .then(user => { if (current) setRead({ owner, user }); })
      .catch(() => { if (current) setRead({ owner, user: null }); });
    return () => { active.current = false; current = false; };
  }, [owner, revision]));

  async function save(changes: ProfileChanges) {
    const current = () => active.current && owner === useSession.getState().favoriteIdentityVersion;
    if (!profile || !current() || pending.current) return;
    if (!Object.keys(changes).length) { goBack(); return; }
    pending.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      const saved = await db.user.update(changes);
      if (!current()) return;
      if (!profileConfirmed(profile, saved, changes)) {
        setSaveFailed(true);
        return;
      }
      success();
      goBack();
    } catch {
      if (current()) setSaveFailed(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return { profile, save, saving, saveFailed, retry: () => setRevision(n => n + 1) };
}
