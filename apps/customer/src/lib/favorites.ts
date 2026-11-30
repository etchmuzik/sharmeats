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

export function useFavorite(restaurantId: string) {
  const isFav = useSession((s) => s.favoriteIds.includes(restaurantId));

  const toggle = () => {
    const next = !isFav;
    useSession.getState().toggleFavorite(restaurantId);
    track('favorite_toggled', { restaurantId, on: next });
    if (isBackendLive) {
      db.user
        .setFavorite(restaurantId, next)
        .then(() => {
          // Only now do we know the server has it. Un-favouriting drops the id
          // from both lists via toggleFavorite, so nothing to mark on removal.
          if (next) useSession.getState().markFavoriteSynced(restaurantId);
        })
        .catch(() => {
          // Best-effort: local state is already correct, and because this id is
          // NOT marked synced, the next merge will re-upload it instead of
          // dropping it.
        });
    }
  };

  return { isFav, toggle };
}

// Each dish writes in tap order. Different dishes can make progress independently.
const dishWrites = new Map<string, Promise<void>>();
let dishRead: { version: number; changed: Set<string>; done: Promise<void> } | undefined;

function noteDishChange(id: string) {
  if (dishRead?.version === useSession.getState().favoriteIdentityVersion) dishRead.changed.add(id);
}

function writeDish(id: string, on: boolean, ownerId?: string): Promise<void> {
  const version = useSession.getState().favoriteIdentityVersion;
  const key = `${version}/${id}`;
  const previous = dishWrites.get(key) ?? Promise.resolve();
  const write = previous.then(async () => {
    if (version !== useSession.getState().favoriteIdentityVersion) return;
    const owner = ownerId ?? await db.auth.currentUserId();
    if (!owner || version !== useSession.getState().favoriteIdentityVersion) return;
    useSession.getState().bindFavoriteItemsOwner(owner);
    const state = useSession.getState();
    const pending = on
      ? state.favoriteItemIds.includes(id) && !state.syncedFavoriteItemIds.includes(id)
      : state.pendingFavoriteItemRemovals.includes(id);
    if (!pending) return;
    const venue = state.favoriteItemRestaurantIds[id];
    if (on && !venue) return;
    await db.user.setFavoriteItem(id, venue, on, owner);
    const current = useSession.getState();
    if (current.favoriteIdentityVersion === version && current.favoriteItemsOwner?.id === owner) {
      noteDishChange(id);
      current.confirmFavoriteItem(id, on);
    }
  }).catch(() => {
    // The durable intent stays pending until the individual write succeeds.
  });
  dishWrites.set(key, write);
  void write.then(() => { if (dishWrites.get(key) === write) dishWrites.delete(key); });
  return write;
}

export function changeFavoriteItem(id: string, restaurantId: string, on: boolean) {
  noteDishChange(id);
  useSession.getState().setFavoriteItemIntent(id, restaurantId, on);
  track('favorite_toggled', { menuItemId: id, restaurantId, on, kind: 'item' });
  return isBackendLive ? writeDish(id, on) : Promise.resolve();
}

export function useFavoriteItem(menuItemId: string, restaurantId: string) {
  const isFav = useSession((state) => state.favoriteItemIds.includes(menuItemId));
  const toggle = () => changeFavoriteItem(menuItemId, restaurantId,
    !useSession.getState().favoriteItemIds.includes(menuItemId));
  const remove = () => changeFavoriteItem(menuItemId, restaurantId, false);
  return { isFav, toggle, remove };
}

export function syncFavoriteItemsFromServer(): Promise<void> {
  const version = useSession.getState().favoriteIdentityVersion;
  if (!isBackendLive || !useSession.getState().hydrated) return Promise.resolve();
  if (dishRead?.version === version) return dishRead.done;
  const prefix = `${version}/`;
  const changed = new Set([...dishWrites.keys()].filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length)));
  const done = (async () => {
    const owner = await db.auth.currentUserId();
    if (!owner || version !== useSession.getState().favoriteIdentityVersion) return;
    useSession.getState().bindFavoriteItemsOwner(owner);
    const stillCurrent = () => useSession.getState().favoriteIdentityVersion === version &&
      useSession.getState().favoriteItemsOwner?.id === owner;
    try {
      const ids = await db.user.listFavoriteItemIds(owner);
      if (!stillCurrent()) return;
      useSession.getState().mergeFavoriteItemsFromServer(ids, changed);
    } catch {
      // A failed list read carries no information about saved rows. Independent
      // pending saves and removals still have enough information to be replayed.
    }
    if (!stillCurrent()) return;
    const state = useSession.getState();
    await Promise.all([
      ...state.favoriteItemIds.filter(id => !state.syncedFavoriteItemIds.includes(id))
        .map(id => writeDish(id, true, owner)),
      ...state.pendingFavoriteItemRemovals.map(id => writeDish(id, false, owner)),
    ]);
  })().catch(() => { /* The current account could not be verified. */ });
  dishRead = { version, changed, done };
  void done.then(() => { if (dishRead?.done === done) dishRead = undefined; });
  return done;
}

/**
 * Reconcile local and server favourites on app start, then push up anything the
 * server has never seen. Safe to call on every launch and after sign-in.
 * Covers both restaurants and dishes.
 */
export async function syncFavoritesFromServer(): Promise<void> {
  if (!isBackendLive) return;

  const dishes = syncFavoriteItemsFromServer();
  // Restaurants and dishes are reconciled independently: one failing (or the
  // dish table not existing on an older backend) must not abandon the other.
  try {
    const serverIds = await db.user.listFavorites();
    const { needsUpload, needsRemoval } = useSession
      .getState()
      .mergeFavoritesFromServer(serverIds);
    // Upload the rescued guest picks. Each is marked synced only on success, so
    // a failure here leaves it queued for the next launch rather than lost.
    await Promise.all(
      needsUpload.map((id) =>
        db.user
          .setFavorite(id, true)
          .then(() => useSession.getState().markFavoriteSynced(id))
          .catch(() => {}),
      ),
    );
    // Replay removals whose DELETE never landed. Without this the tombstone
    // only hides the row locally and the server copy lives forever, so a
    // reinstall would bring every "removed" favourite back.
    await Promise.all(
      needsRemoval.map((id) =>
        db.user
          .setFavorite(id, false)
          .then(() => useSession.getState().clearPendingFavoriteRemoval(id))
          // Still offline: keep the tombstone and retry next launch.
          .catch(() => {}),
      ),
    );
  } catch {
    // Offline or not signed in yet — keep the local list untouched.
  }

  await dishes;
}
