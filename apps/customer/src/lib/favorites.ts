/**
 * Favorites — local-first with backend sync.
 *
 * The session store (AsyncStorage) is the instant source of truth so the heart
 * toggles with zero latency and works for guests/offline. In live mode every
 * toggle is mirrored to the `favorites` table (owner-only RLS), and on app
 * start the local and server lists are MERGED (not overwritten).
 *
 * Why merge rather than replace: the old sync called setFavorites(serverIds),
 * which discarded any favourite the server had not seen. That silently lost
 * data in two real cases — a guest who saved restaurants and then signed in
 * with a phone that already had an account (a different auth.uid(), so the
 * server list is someone else's history), and any toggle whose fire-and-forget
 * mirror write failed offline.
 *
 * Why NOT a blind union: a favourite the user deliberately removed on another
 * device is absent from the server list, and looks identical to "never synced"
 * unless we track what the server has actually confirmed. syncedFavoriteIds is
 * that record, so removals stick and only genuinely-unsynced picks are kept.
 */
import { useSession } from '../store/session';
import { db, isBackendLive } from '../data';
import { track } from './analytics';

type Kind = 'restaurant' | 'dish';
type Read = { version: number; changed: Set<string>; listed: Promise<boolean>; done: Promise<void> };
const reads: Partial<Record<Kind, Read>> = {};
const writes = new Map<string, Promise<void>>();
const current = useSession.getState;

function savedState(kind: Kind) {
  const s = current();
  return kind === 'restaurant'
    ? { ids: s.favoriteIds, synced: s.syncedFavoriteIds, removals: s.pendingFavoriteRemovals }
    : { ids: s.favoriteItemIds, synced: s.syncedFavoriteItemIds, removals: s.pendingFavoriteItemRemovals };
}

function noteChange(kind: Kind, id: string) {
  const read = reads[kind];
  if (read?.version === current().favoriteIdentityVersion) read.changed.add(id);
}

function isCurrent(version: number, owner: string) {
  const s = current();
  return s.favoriteIdentityVersion === version && s.favoriteItemsOwner?.id === owner;
}

async function verifiedOwner(version: number) {
  const previous = current().favoriteItemsOwner?.id;
  const owner = await db.auth.currentUserId();
  if (!owner || current().favoriteIdentityVersion !== version) return null;
  const legacyPhone = current().legacyFavoritesPhone;
  let discardLegacy = false;
  if (legacyPhone) {
    const profile = await db.user.getMe();
    if (profile.id !== owner) return null;
    // The OTP flow mirrors its verified number into this profile. Old storage
    // has no UID, so transfer its unsynced choices only for the same phone.
    discardLegacy = !profile.phone || profile.phone.replace(/[^0-9]/g, '') !== legacyPhone.replace(/[^0-9]/g, '');
  }
  const s = current();
  if (s.favoriteIdentityVersion !== version) return null;
  // Another completed identity check can supersede a delayed auth response.
  if (s.favoriteItemsOwner?.id !== previous && s.favoriteItemsOwner?.id !== owner) return null;
  s.bindFavoriteItemsOwner(owner, discardLegacy);
  return owner;
}

// Each restaurant or dish writes in tap order. Unrelated favorites can sync independently.
function writeFavorite(kind: Kind, id: string, on: boolean, verified?: string) {
  const version = current().favoriteIdentityVersion;
  const key = `${version}/${kind}/${id}`;
  const previous = writes.get(key) ?? Promise.resolve();
  const next = previous.then(async () => {
    if (current().favoriteIdentityVersion !== version) return;
    const owner = verified ?? await verifiedOwner(version);
    if (!owner || !isCurrent(version, owner)) return;
    const { ids, synced, removals } = savedState(kind);
    if (on ? !ids.includes(id) || synced.includes(id) : !removals.includes(id)) return;
    if (kind === 'restaurant') {
      await db.user.setFavorite(id, on, owner);
    } else {
      const venue = current().favoriteItemRestaurantIds[id];
      if (on && !venue) return;
      await db.user.setFavoriteItem(id, venue, on, owner);
    }
    if (!isCurrent(version, owner)) return;
    noteChange(kind, id);
    if (kind === 'dish') current().confirmFavoriteItem(id, on);
    else if (on) current().markFavoriteSynced(id);
    else current().clearPendingFavoriteRemoval(id);
  }).catch(() => {
    // An unacknowledged write leaves its individual intent persisted for reconnect.
  });
  writes.set(key, next);
  void next.then(() => { if (writes.get(key) === next) writes.delete(key); });
  return next;
}

export function toggleFavoriteRestaurant(id: string) {
  const on = !current().favoriteIds.includes(id);
  noteChange('restaurant', id);
  current().toggleFavorite(id, isBackendLive);
  track('favorite_toggled', { restaurantId: id, on });
  return isBackendLive ? writeFavorite('restaurant', id, on) : Promise.resolve();
}

export function useFavorite(restaurantId: string) {
  const isFav = useSession(s => s.favoriteIds.includes(restaurantId));
  return { isFav, toggle: () => toggleFavoriteRestaurant(restaurantId) };
}

export function changeFavoriteItem(id: string, restaurantId: string, on: boolean) {
  noteChange('dish', id);
  current().setFavoriteItemIntent(id, restaurantId, on);
  track('favorite_toggled', { menuItemId: id, restaurantId, on, kind: 'item' });
  return isBackendLive ? writeFavorite('dish', id, on) : Promise.resolve();
}

export function useFavoriteItem(menuItemId: string, restaurantId: string) {
  const isFav = useSession(s => s.favoriteItemIds.includes(menuItemId));
  const toggle = () => changeFavoriteItem(menuItemId, restaurantId, !current().favoriteItemIds.includes(menuItemId));
  const remove = () => changeFavoriteItem(menuItemId, restaurantId, false);
  return { isFav, toggle, remove };
}

function reconcile(kind: Kind): Read {
  const version = current().favoriteIdentityVersion;
  const existing = reads[kind];
  if (existing?.version === version) return existing;
  const prefix = `${version}/${kind}/`;
  const changed = new Set([...writes.keys()].filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)));
  let owner: string | null = null;
  const listed = (async () => {
    owner = await verifiedOwner(version);
    if (!owner) return false;
    const ids = kind === 'restaurant' ? await db.user.listFavorites(owner) : await db.user.listFavoriteItemIds(owner);
    if (!isCurrent(version, owner)) return false;
    if (kind === 'restaurant') current().mergeFavoritesFromServer(ids, changed);
    else current().mergeFavoriteItemsFromServer(ids, changed);
    return true;
  })().catch(() => false);
  const done = listed.then(async () => {
    const account = owner;
    if (!account || !isCurrent(version, account)) return;
    // A failing SELECT cannot erase pending work. Each write is owner-scoped.
    const { ids, synced, removals } = savedState(kind);
    await Promise.all([
      ...ids.filter(id => !synced.includes(id)).map(id => writeFavorite(kind, id, true, account)),
      ...removals.map(id => writeFavorite(kind, id, false, account)),
    ]);
  });
  const read = { version, changed, listed, done };
  reads[kind] = read;
  void done.then(() => { if (reads[kind] === read) delete reads[kind]; });
  return read;
}

export function syncFavoriteRestaurantsFromServer(): Promise<boolean> {
  if (!isBackendLive || !current().hydrated) return Promise.resolve(false);
  return reconcile('restaurant').listed;
}

export async function syncFavoriteItemsFromServer(): Promise<void> {
  if (isBackendLive && current().hydrated) await reconcile('dish').done;
}

export async function syncFavoritesFromServer(): Promise<void> {
  if (isBackendLive && current().hydrated) await Promise.all([reconcile('restaurant').done, reconcile('dish').done]);
}
