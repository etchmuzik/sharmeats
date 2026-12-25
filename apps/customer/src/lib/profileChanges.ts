import type { User } from '../data/types';

export type ProfileChanges = Partial<Pick<User, 'displayName' | 'email' | 'allergyProfile'>>;

export function contactChanges(user: User, name: string, email: string): ProfileChanges {
  const changes: ProfileChanges = {};
  if (name.trim() !== (user.displayName ?? '')) changes.displayName = name.trim();
  if (email.trim() !== (user.email ?? '')) changes.email = email.trim() || null;
  return changes;
}

export function profileConfirmed(user: User, saved: User, changes: ProfileChanges) {
  if (saved.id !== user.id) return false;
  if (changes.displayName !== undefined && (saved.displayName ?? '') !== changes.displayName) return false;
  if (changes.email !== undefined && (saved.email ?? null) !== changes.email) return false;
  if (changes.allergyProfile) {
    const selected = new Set(changes.allergyProfile);
    const returned = saved.allergyProfile;
    return !!returned && returned.length === selected.size && returned.every(key => selected.has(key));
  }
  return true;
}
