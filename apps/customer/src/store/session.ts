import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { readMoodPreference, type MoodPreference } from '../lib/moodPreference';
import { detectDeviceLanguage } from '../lib/deviceLocale';
import { asSupportedCurrency, type Currency } from '../currency/fx';
import { mergeFavorites } from './favoritesMerge';
import {
  addRecentSearch,
  removeRecentSearch,
  sanitizeRecentSearches,
} from '../lib/recentSearches';
import type { ThemeMode } from '../theme';

const STORAGE_KEY = '@sharmeats:session:v1';

export type Locale = 'en' | 'ar' | 'ru' | 'it' | 'de';
// Re-exported from the fx module rather than redefined: two hand-maintained
// copies of this union had already drifted into existence, and a currency added
// to one but not the other would type-check in isolation and break at runtime.
export type { Currency } from '../currency/fx';
export type { ThemeMode };

const SUPPORTED_LOCALES: readonly string[] = ['en', 'ar', 'ru', 'it', 'de'];

function asSupportedLocale(value: unknown): Locale | null {
  return typeof value === 'string' && SUPPORTED_LOCALES.includes(value) ? (value as Locale) : null;
}

interface SessionState {
  isSignedIn: boolean;
  phone: string | null;
  locale: Locale;
  currency: Currency;
  /**
   * Light/dark preference. Defaults to `system` so the app matches the phone
   * without anyone having to find the setting.
   */
  themeMode: ThemeMode;
  selectedAddressId: string | null;
  /** Legacy GPS grants covered the address editor only. Store consent, never the fix. */
  nearbySuggestionsEnabled: boolean;
  /** Set when the customer turns suggestions off in Settings. An address
   * pin then never turns them back on; only the Settings switch can. */
  nearbySuggestionsDeclined: boolean;
  enableNearbySuggestions: () => void;
  setNearbySuggestions: (enabled: boolean) => void;
  allergyNudgeDismissed: boolean;
  /** Saved restaurant ids. Local-first; synced with the backend in live mode. */
  favoriteIds: string[];
  /**
   * Favourite ids we have CONFIRMED are stored server-side (the mirror write
   * returned OK). Anything in favoriteIds but not here was never persisted for
   * this account — it is either a guest pick made before sign-in, or a mirror
   * write that failed offline.
   *
   * This distinction is what makes the merge safe. A blind union of local and
   * server would resurrect restaurants the user deliberately UN-favourited on
   * another device, because a removal looks identical to "never synced" if you
   * only compare the two lists. Tracking confirmation lets us keep server
   * removals while rescuing genuinely-unsynced picks.
   */
  syncedFavoriteIds: string[];
  /**
   * Favourites the user removed while the DELETE could not reach the server.
   * Without this, un-favouriting a SYNCED restaurant offline is silently undone
   * by the next merge: it is still on the server and still in syncedFavoriteIds,
   * so it looks exactly like a favourite that was never removed. Cleared once
   * the server confirms it is gone.
   */
  pendingFavoriteRemovals: string[];
  /**
   * Whether we have already shown OUR push primer. Distinct from the OS
   * permission state: once someone declines the primer we stop asking, even
   * though the OS would still show its dialog. Nagging is how an app trains
   * people to refuse.
   */
  pushPrimerAsked: boolean;
  /** Saved individual dishes (mig 139). Same local-first + merge model. */
  favoriteItemIds: string[];
  syncedFavoriteItemIds: string[];
  pendingFavoriteItemRemovals: string[];
  /** Persisted identity for both saved lists. Keep the original on-disk key. */
  favoriteItemsOwner: { id: string; guest: boolean } | null;
  favoriteIdentityVersion: number;
  /** Older signed-in storage has a verified phone but no saved account UID. */
  legacyFavoritesPhone: string | null;
  /**
   * menuItemId -> restaurantId for locally-saved dishes. Needed because the
   * server row denormalises restaurant_id behind a composite FK, so an unsynced
   * guest save cannot be uploaded later without knowing which restaurant it
   * came from. Kept as a plain map so it survives AsyncStorage round-tripping.
   */
  favoriteItemRestaurantIds: Record<string, string>;
  /**
   * Queries the user has actually committed to — submitted, or followed
   * through to a result. Never a keystroke prefix (see browse.tsx).
   *
   * Lives HERE, in the identity-scoped blob, rather than under a key of its
   * own, so `transitionIdentity()` already erases it when the device changes
   * hands. Search history is among the most revealing data this app holds: the
   * catalogue includes a pharmacy vertical, so a query can be health
   * information about whoever typed it.
   */
  recentSearches: string[];
  moodPreference: MoodPreference | null;
  setMoodPreference: (value: MoodPreference | null) => void;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  signIn: (phone: string) => void;
  signOut: () => void;
  setLocale: (l: Locale) => void;
  setCurrency: (c: Currency) => void;
  setThemeMode: (m: ThemeMode) => void;
  setSelectedAddressId: (id: string | null) => void;
  dismissAllergyNudge: () => void;
  toggleFavorite: (restaurantId: string, mayHaveReachedServer?: boolean) => void;
  setFavorites: (ids: string[]) => void;
  markFavoriteSynced: (restaurantId: string) => void;
  mergeFavoritesFromServer: (serverIds: string[], changed?: ReadonlySet<string>) => { needsUpload: string[]; needsRemoval: string[] };
  clearPendingFavoriteRemoval: (restaurantId: string) => void;
  markPushPrimerAsked: () => void;
  setFavoriteItemIntent: (id: string, restaurantId: string, on: boolean) => void;
  confirmFavoriteItem: (id: string, on: boolean) => void;
  bindFavoriteItemsOwner: (id: string, discardLegacy?: boolean) => void;
  mergeFavoriteItemsFromServer: (ids: string[], changed: ReadonlySet<string>) => void;
  rememberSearch: (query: string) => void;
  forgetSearch: (query: string) => void;
  clearRecentSearches: () => void;
}

type PersistedSession = Pick<
  SessionState,
  | 'isSignedIn'
  | 'phone'
  | 'locale'
  | 'currency'
  | 'themeMode'
  | 'selectedAddressId'
  | 'nearbySuggestionsEnabled'
  | 'nearbySuggestionsDeclined'
  | 'allergyNudgeDismissed'
  | 'favoriteIds'
  | 'syncedFavoriteIds'
  | 'pendingFavoriteRemovals'
  | 'pushPrimerAsked'
  | 'favoriteItemIds'
  | 'syncedFavoriteItemIds'
  | 'pendingFavoriteItemRemovals'
  | 'favoriteItemsOwner'
  | 'favoriteItemRestaurantIds'
  | 'recentSearches'
  | 'moodPreference'
>;

function snapshot(s: SessionState): PersistedSession {
  return {
    isSignedIn: s.isSignedIn,
    phone: s.phone,
    locale: s.locale,
    currency: s.currency,
    themeMode: s.themeMode,
    selectedAddressId: s.selectedAddressId,
    nearbySuggestionsEnabled: s.nearbySuggestionsEnabled,
    nearbySuggestionsDeclined: s.nearbySuggestionsDeclined,
    allergyNudgeDismissed: s.allergyNudgeDismissed,
    favoriteIds: s.favoriteIds,
    syncedFavoriteIds: s.syncedFavoriteIds,
    pendingFavoriteRemovals: s.pendingFavoriteRemovals,
    pushPrimerAsked: s.pushPrimerAsked,
    favoriteItemIds: s.favoriteItemIds,
    syncedFavoriteItemIds: s.syncedFavoriteItemIds,
    pendingFavoriteItemRemovals: s.pendingFavoriteItemRemovals,
    favoriteItemsOwner: s.favoriteItemsOwner,
    favoriteItemRestaurantIds: s.favoriteItemRestaurantIds,
    recentSearches: s.recentSearches,
    moodPreference: s.moodPreference,
  };
}

// Keep a slower earlier write from overwriting a later intent or sign-out.
let storageWrite = Promise.resolve();
function persist(state: PersistedSession) {
  const payload = JSON.stringify(state);
  storageWrite = storageWrite.then(() => AsyncStorage.setItem(STORAGE_KEY, payload)).catch(() => {});
}

export const useSession = create<SessionState>((set, get) => ({
  isSignedIn: false,
  phone: null,
  // Tourist-first: default English. Overridden by device language on first
  // launch (see hydrate) and by the user's explicit choice thereafter.
  locale: 'en',
  currency: 'EGP',
  themeMode: 'system',
  // No fake default: a real (esp. anonymous) user has no saved address until
  // they add one. The old mock id 'a-hotel-hilton' never matches a live row, so
  // it made checkout silently unresolvable. null is the honest empty state and
  // lets checkout show an explicit "add address" CTA.
  selectedAddressId: null,
  nearbySuggestionsEnabled: false,
  nearbySuggestionsDeclined: false,
  allergyNudgeDismissed: false,
  favoriteIds: [],
  syncedFavoriteIds: [],
  pendingFavoriteRemovals: [],
  pushPrimerAsked: false,
  favoriteItemIds: [],
  syncedFavoriteItemIds: [],
  pendingFavoriteItemRemovals: [],
  favoriteItemsOwner: null,
  favoriteIdentityVersion: 0,
  legacyFavoritesPhone: null,
  favoriteItemRestaurantIds: {},
  recentSearches: [],
  moodPreference: null,
  hydrated: false,

  hydrate: async () => {
    const version = get().favoriteIdentityVersion;
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (get().favoriteIdentityVersion !== version) {
        set({ hydrated: true });
        return;
      }
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SessionState>;
        set({
          isSignedIn: parsed.isSignedIn ?? false,
          phone: parsed.phone ?? null,
          // Boundary validation, not casts: persisted values are external data.
          // A corrupted currency used to crash the checkout conversion line
          // (see asSupportedCurrency); an unknown locale rendered raw i18n keys.
          locale: asSupportedLocale(parsed.locale) ?? detectDeviceLanguage(),
          currency: asSupportedCurrency(parsed.currency),
          // A session persisted before dark mode existed has no themeMode.
          // 'system' is the right upgrade: it matches the phone rather than
          // pinning existing users to light forever.
          themeMode: (parsed.themeMode as ThemeMode) ?? 'system',
          selectedAddressId: parsed.selectedAddressId ?? null,
          nearbySuggestionsEnabled: parsed.nearbySuggestionsEnabled === true,
          nearbySuggestionsDeclined: parsed.nearbySuggestionsDeclined === true,
          allergyNudgeDismissed: parsed.allergyNudgeDismissed ?? false,
          favoriteIds: Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds : [],
          // Upgrade path: a session persisted by an older build has no
          // syncedFavoriteIds. Treating those favourites as ALREADY SYNCED is
          // the conservative read — the old build mirrored every toggle to the
          // server, so assuming "unsynced" would re-upload favourites the user
          // may since have removed elsewhere. Worst case we skip rescuing one
          // stale offline toggle; the alternative resurrects deleted data.
          syncedFavoriteIds: Array.isArray(parsed.syncedFavoriteIds)
            ? parsed.syncedFavoriteIds
            : Array.isArray(parsed.favoriteIds)
              ? parsed.favoriteIds
              : [],
          // Must survive a relaunch: an offline removal is most likely to be
          // retried on the NEXT launch, which is precisely when the app has
          // been restarted and in-memory state is gone.
          pendingFavoriteRemovals: Array.isArray(parsed.pendingFavoriteRemovals)
            ? parsed.pendingFavoriteRemovals
            : [],
          pushPrimerAsked: parsed.pushPrimerAsked === true,
          favoriteItemIds: Array.isArray(parsed.favoriteItemIds) ? parsed.favoriteItemIds : [],
          // Item favourites are NEW in this build, so there is no older state to
          // be conservative about: anything present was saved by this build and
          // its synced list is authoritative.
          syncedFavoriteItemIds: Array.isArray(parsed.syncedFavoriteItemIds)
            ? parsed.syncedFavoriteItemIds
            : [],
          pendingFavoriteItemRemovals: Array.isArray(parsed.pendingFavoriteItemRemovals)
            ? parsed.pendingFavoriteItemRemovals.filter((id) => typeof id === 'string')
            : [],
          legacyFavoritesPhone: !parsed.favoriteItemsOwner && parsed.isSignedIn && typeof parsed.phone === 'string' &&
            parsed.phone !== 'guest' && (parsed.favoriteIds?.length || parsed.pendingFavoriteRemovals?.length ||
              parsed.favoriteItemIds?.length || parsed.pendingFavoriteItemRemovals?.length) ? parsed.phone : null,
          favoriteItemsOwner: typeof parsed.favoriteItemsOwner?.id === 'string' &&
            typeof parsed.favoriteItemsOwner.guest === 'boolean' ? parsed.favoriteItemsOwner : null,
          favoriteItemRestaurantIds:
            parsed.favoriteItemRestaurantIds && typeof parsed.favoriteItemRestaurantIds === 'object'
              ? parsed.favoriteItemRestaurantIds
              : {},
          // Sanitised rather than trusted: these strings are rendered into
          // tappable rows, and the blob may come from an older build, a
          // half-written file, or a restored backup.
          recentSearches: sanitizeRecentSearches(parsed.recentSearches),
          moodPreference: readMoodPreference(parsed.moodPreference),
          hydrated: true,
        });
        return;
      }
    } catch {
      /* ignore */
    }
    // No stored session (first launch): pick the device language, tourist-first.
    set(get().favoriteIdentityVersion === version ? { locale: detectDeviceLanguage(), hydrated: true } : { hydrated: true });
  },

  signIn: (phone) => {
    const state = get();
    const wasGuest = !state.isSignedIn || !state.phone || state.phone === 'guest';
    const switchingAccount = !wasGuest && state.phone !== phone;
    const unboundGuest = wasGuest && phone !== 'guest' && !state.favoriteItemsOwner;
    set({
      isSignedIn: true, phone,
      legacyFavoritesPhone: switchingAccount || wasGuest ? null : state.legacyFavoritesPhone,
      favoriteIdentityVersion: state.favoriteIdentityVersion + 1,
      ...(switchingAccount ? {
        selectedAddressId: null,
        nearbySuggestionsEnabled: false,
        nearbySuggestionsDeclined: false,
        favoriteIds: [], syncedFavoriteIds: [], pendingFavoriteRemovals: [],
        favoriteItemIds: [], syncedFavoriteItemIds: [], favoriteItemRestaurantIds: {},
        pendingFavoriteItemRemovals: [], favoriteItemsOwner: null,
      } : unboundGuest ? {
        syncedFavoriteIds: [], pendingFavoriteRemovals: [], pendingFavoriteItemRemovals: [], syncedFavoriteItemIds: [],
      } : {}),
    });
    persist(snapshot(get()));
  },

  signOut: () => {
    // syncedFavoriteIds must clear with favoriteIds: a stale "already synced"
    // list would make the NEXT user's guest picks look uploaded, so the merge
    // would drop them instead of rescuing them.
    set({
      isSignedIn: false,
      phone: null,
      selectedAddressId: null,
      nearbySuggestionsEnabled: false,
      nearbySuggestionsDeclined: false,
      favoriteIds: [],
      syncedFavoriteIds: [],
      pendingFavoriteRemovals: [],
      favoriteItemIds: [],
      syncedFavoriteItemIds: [],
      pendingFavoriteItemRemovals: [],
      favoriteItemsOwner: null,
      favoriteIdentityVersion: get().favoriteIdentityVersion + 1,
      legacyFavoritesPhone: null,
      favoriteItemRestaurantIds: {},
      // In-memory clearing matters as much as the key removal below: a browse
      // screen mounted at sign-out would keep rendering the previous person's
      // search history, and the next write would persist it straight back.
      recentSearches: [],
      moodPreference: null,
    });
    storageWrite = storageWrite.then(() => AsyncStorage.removeItem(STORAGE_KEY)).catch(() => {});
  },

  setMoodPreference: (moodPreference) => {
    set({ moodPreference });
    persist(snapshot(get()));
  },

  setLocale: (locale) => {
    set({ locale });
    persist(snapshot(get()));
  },

  setCurrency: (currency) => {
    set({ currency });
    persist(snapshot(get()));
  },

  setThemeMode: (themeMode) => {
    set({ themeMode });
    persist(snapshot(get()));
  },

  enableNearbySuggestions: () => {
    if (get().nearbySuggestionsEnabled || get().nearbySuggestionsDeclined) return;
    set({ nearbySuggestionsEnabled: true });
    persist(snapshot(get()));
  },

  setNearbySuggestions: (enabled) => {
    set({ nearbySuggestionsEnabled: enabled, nearbySuggestionsDeclined: !enabled });
    persist(snapshot(get()));
  },

  setSelectedAddressId: (id) => {
    set({ selectedAddressId: id });
    persist(snapshot(get()));
  },

  dismissAllergyNudge: () => {
    set({ allergyNudgeDismissed: true });
    persist(snapshot(get()));
  },

  toggleFavorite: (restaurantId, mayHaveReachedServer = false) => {
    const { favoriteIds: current, syncedFavoriteIds, pendingFavoriteRemovals } = get();
    const removing = current.includes(restaurantId);
    const favoriteIds = removing
      ? current.filter((id) => id !== restaurantId)
      : [restaurantId, ...current];

    // A timed-out or in-flight save can have committed before acknowledgement.
    const shouldDelete = removing && (syncedFavoriteIds.includes(restaurantId) || mayHaveReachedServer);
    const pending = pendingFavoriteRemovals.filter(id => id !== restaurantId);
    if (shouldDelete) pending.push(restaurantId);
    set({ favoriteIds, syncedFavoriteIds: syncedFavoriteIds.filter(id => id !== restaurantId), pendingFavoriteRemovals: pending });
    persist(snapshot(get()));
  },

  /**
   * Replace local favorites with the server's list. Used by mock mode and by
   * an explicit reset; live-mode start-up sync uses mergeFavoritesFromServer
   * so a guest's unsynced picks are not silently discarded.
   */
  setFavorites: (ids) => {
    set({ favoriteIds: ids, syncedFavoriteIds: ids });
    persist(snapshot(get()));
  },

  /** Record that a favourite is confirmed stored server-side for this account. */
  markFavoriteSynced: (restaurantId) => {
    const synced = get().syncedFavoriteIds;
    if (synced.includes(restaurantId) || !get().favoriteIds.includes(restaurantId)) return;
    set({ syncedFavoriteIds: [...synced, restaurantId] });
    persist(snapshot(get()));
  },

  /**
   * Reconcile local favourites with the server's list on app start, returning
   * the ids that still need uploading.
   *
   * The rule: the server is authoritative for anything we know it has seen, and
   * local wins only for picks it has never seen.
   *
   *   - in server list            -> keep (authoritative)
   *   - local, never synced       -> KEEP and report for upload (the guest's
   *                                  picks, or a toggle made offline)
   *   - local, synced, now absent -> DROP (a deliberate removal, possibly from
   *                                  another device — resurrecting it would be
   *                                  the bug this function exists to avoid)
   */
  mergeFavoritesFromServer: (ids, changed) => {
    const { favoriteIds, syncedFavoriteIds, pendingFavoriteRemovals } = get();
    const server = changed?.size
      ? [...ids.filter(id => !changed.has(id)), ...syncedFavoriteIds.filter(id => changed.has(id))]
      : ids;
    const { merged, needsUpload, needsRemoval, synced } = mergeFavorites(favoriteIds, server, syncedFavoriteIds, pendingFavoriteRemovals);
    // An earlier INSERT can still commit after a SELECT that showed no row.
    const pending = changed?.size
      ? [...new Set([...needsRemoval, ...pendingFavoriteRemovals.filter(id => changed.has(id))])]
      : needsRemoval;
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
    if (!same(merged, favoriteIds) || !same(synced, syncedFavoriteIds) || !same(pending, pendingFavoriteRemovals)) {
      set({ favoriteIds: merged, syncedFavoriteIds: synced, pendingFavoriteRemovals: pending });
      persist(snapshot(get()));
    }
    return { needsUpload, needsRemoval: pending };
  },

  markPushPrimerAsked: () => {
    if (get().pushPrimerAsked) return;
    set({ pushPrimerAsked: true });
    persist(snapshot(get()));
  },

  clearPendingFavoriteRemoval: (restaurantId) => {
    const pending = get().pendingFavoriteRemovals;
    if (!pending.includes(restaurantId)) return;
    set({ pendingFavoriteRemovals: pending.filter((id) => id !== restaurantId) });
    persist(snapshot(get()));
  },

  bindFavoriteItemsOwner: (id, discardLegacy = false) => {
    const state = get();
    const old = state.favoriteItemsOwner;
    const guest = !state.isSignedIn || !state.phone || state.phone === 'guest';
    if (old?.id === id && old.guest === guest) return;
    const changedOwner = discardLegacy || (old && old.id !== id);
    // OTP may transfer a guest to an existing account. Carry their positive
    // choices, but never issue a previous account's deletions against this one.
    const carryGuestPicks = old?.guest && !guest;
    set({
      favoriteItemsOwner: { id, guest }, legacyFavoritesPhone: null,
      ...(changedOwner ? {
        favoriteIds: carryGuestPicks ? state.favoriteIds : [], syncedFavoriteIds: [], pendingFavoriteRemovals: [],
        favoriteItemIds: carryGuestPicks ? state.favoriteItemIds : [],
        favoriteItemRestaurantIds: carryGuestPicks
          ? Object.fromEntries(Object.entries(state.favoriteItemRestaurantIds)
              .filter(([item]) => state.favoriteItemIds.includes(item)))
          : {},
        pendingFavoriteItemRemovals: [], syncedFavoriteItemIds: [],
      } : {}),
    });
    persist(snapshot(get()));
  },

  setFavoriteItemIntent: (id, restaurantId, on) => {
    const state = get();
    const otherIds = state.favoriteItemIds.filter(item => item !== id);
    const otherRemovals = state.pendingFavoriteItemRemovals.filter(item => item !== id);
    set({
      favoriteItemIds: on ? [id, ...otherIds] : otherIds,
      syncedFavoriteItemIds: state.syncedFavoriteItemIds.filter(item => item !== id),
      pendingFavoriteItemRemovals: on ? otherRemovals : [...otherRemovals, id],
      favoriteItemRestaurantIds: { ...state.favoriteItemRestaurantIds, [id]: restaurantId },
    });
    persist(snapshot(get()));
  },

  confirmFavoriteItem: (id, on) => {
    const state = get();
    if (state.favoriteItemIds.includes(id) !== on) return;
    if (on) {
      if (state.syncedFavoriteItemIds.includes(id)) return;
      set({ syncedFavoriteItemIds: [...state.syncedFavoriteItemIds, id] });
    } else {
      if (!state.pendingFavoriteItemRemovals.includes(id)) return;
      const map = { ...state.favoriteItemRestaurantIds };
      delete map[id];
      set({
        pendingFavoriteItemRemovals: state.pendingFavoriteItemRemovals.filter(item => item !== id),
        favoriteItemRestaurantIds: map,
      });
    }
    persist(snapshot(get()));
  },

  mergeFavoriteItemsFromServer: (ids, changed) => {
    const state = get();
    // A SELECT started before a successful write can return its old rows.
    // Keep the current confirmed state of only the dishes touched during it.
    const server = [
      ...ids.filter(id => !changed.has(id)),
      ...state.syncedFavoriteItemIds.filter(id => changed.has(id)),
    ];
    const { merged, synced } = mergeFavorites(state.favoriteItemIds, server,
      state.syncedFavoriteItemIds, state.pendingFavoriteItemRemovals);
    const map = Object.fromEntries(Object.entries(state.favoriteItemRestaurantIds)
      .filter(([id]) => merged.includes(id) || state.pendingFavoriteItemRemovals.includes(id)));
    set({ favoriteItemIds: merged, syncedFavoriteItemIds: synced, favoriteItemRestaurantIds: map });
    persist(snapshot(get()));
  },

  /**
   * Called only for a query the user COMMITTED to — submitted from the
   * keyboard, or followed through to a result. Never on a keystroke: recording
   * every debounced prefix would fill the list with "piz" and "pizz" and evict
   * the searches worth keeping.
   */
  rememberSearch: (query) => {
    const recentSearches = addRecentSearch(get().recentSearches, query);
    // addRecentSearch returns a copy even when nothing changed (too short, or
    // already newest), so compare before writing to avoid a pointless render
    // and AsyncStorage write on every submit of the same term.
    const current = get().recentSearches;
    if (recentSearches.length === current.length && recentSearches.every((q, i) => q === current[i]))
      return;
    set({ recentSearches });
    persist(snapshot(get()));
  },

  forgetSearch: (query) => {
    set({ recentSearches: removeRecentSearch(get().recentSearches, query) });
    persist(snapshot(get()));
  },

  clearRecentSearches: () => {
    set({ recentSearches: [] });
    persist(snapshot(get()));
  },
}));
