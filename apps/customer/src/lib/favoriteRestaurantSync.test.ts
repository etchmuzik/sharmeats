import storage from '@react-native-async-storage/async-storage';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSession } from '../store/session';
import { syncFavoriteRestaurantsFromServer, syncFavoritesFromServer, toggleFavoriteRestaurant } from './favorites';

const api = vi.hoisted(() => ({
  getMe: vi.fn<() => Promise<{id: string; phone: string}>>(),
  currentUserId: vi.fn<() => Promise<string | null>>(),
  listFavorites: vi.fn<(owner: string) => Promise<string[]>>(),
  setFavorite: vi.fn<(id: string, on: boolean, owner: string) => Promise<void>>(),
  listFavoriteItemIds: vi.fn(async () => []),
}));
vi.mock('../data', () => ({ isBackendLive: true, db: { user: api, auth: api } }));
vi.mock('./analytics', () => ({ track: vi.fn() }));
vi.mock('./deviceLocale', () => ({ detectDeviceLanguage: () => 'en' }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: vi.fn(async () => null), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}),
} }));

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
const state = useSession.getState;

beforeEach(() => {
  vi.resetAllMocks();
  useSession.setState({ ...useSession.getInitialState(), hydrated: true, isSignedIn: true, phone: '111' });
  api.currentUserId.mockResolvedValue('alice');
  api.listFavorites.mockResolvedValue([]);
  api.listFavoriteItemIds.mockResolvedValue([]);
  api.setFavorite.mockResolvedValue(undefined);
});

it('discards old account reads, acknowledgements and queued operations after switching', async () => {
  const saving = pending<void>();
  const listing = pending<string[]>();
  api.setFavorite.mockReturnValueOnce(saving.promise);
  api.listFavorites.mockReturnValueOnce(listing.promise);
  const save = toggleFavoriteRestaurant('alice-place');
  const oldRead = syncFavoritesFromServer();
  await vi.waitFor(() => expect(api.setFavorite).toHaveBeenCalledWith('alice-place', true, 'alice'));
  const oldDelete = toggleFavoriteRestaurant('alice-place');
  state().signOut();
  state().signIn('222');
  api.currentUserId.mockResolvedValue('bob');
  api.listFavorites.mockResolvedValue(['bob-place']);
  await syncFavoritesFromServer();
  saving.resolve(); listing.resolve(['private-alice-place']);
  await Promise.all([save, oldDelete, oldRead]);
  expect(state().favoriteIds).toEqual(['bob-place']);
  expect(state().syncedFavoriteIds).toEqual(['bob-place']);
  expect(state().pendingFavoriteRemovals).toEqual([]);
  expect(api.setFavorite.mock.calls).toEqual([['alice-place', true, 'alice']]);
});

it('preserves a removal during an unacknowledged save and retries the failed delete', async () => {
  const saving = pending<void>();
  api.setFavorite.mockReturnValueOnce(saving.promise).mockRejectedValueOnce(new Error('offline'));
  const save = toggleFavoriteRestaurant('place');
  await vi.waitFor(() => expect(api.setFavorite).toHaveBeenCalledTimes(1));
  const remove = toggleFavoriteRestaurant('place');
  expect(state().favoriteIds).toEqual([]);
  expect(state().pendingFavoriteRemovals).toEqual(['place']);
  // A list read that predates the INSERT cannot confirm the later DELETE.
  expect(await syncFavoriteRestaurantsFromServer()).toBe(true);
  expect(state().pendingFavoriteRemovals).toEqual(['place']);
  api.setFavorite.mockRejectedValue(new Error('offline'));
  saving.resolve();
  await Promise.all([save, remove, syncFavoritesFromServer()]);
  expect(state().syncedFavoriteIds).toEqual([]);
  expect(state().pendingFavoriteRemovals).toEqual(['place']);
  api.listFavorites.mockRejectedValue(new Error('list offline'));
  api.setFavorite.mockResolvedValue(undefined);
  await syncFavoritesFromServer();
  expect(api.setFavorite).toHaveBeenLastCalledWith('place', false, 'alice');
  expect(state().pendingFavoriteRemovals).toEqual([]);
});

it('uses the latest tap even when two toggles happen before a rerender', async () => {
  const first = toggleFavoriteRestaurant('place');
  const second = toggleFavoriteRestaurant('place');
  await Promise.all([first, second]);
  expect(api.setFavorite.mock.calls).toEqual([['place', false, 'alice']]);
  expect(state().favoriteIds).toEqual([]);
  expect(state().syncedFavoriteIds).toEqual([]);
});

it('ignores a stale list after a confirmed removal and returns verified rows before pending writes', async () => {
  state().setFavorites(['first']);
  const listing = pending<string[]>();
  api.listFavorites.mockReturnValueOnce(listing.promise);
  const read = syncFavoriteRestaurantsFromServer();
  await vi.waitFor(() => expect(api.listFavorites).toHaveBeenCalledWith('alice'));
  await toggleFavoriteRestaurant('first');
  const writing = pending<void>();
  api.setFavorite.mockReturnValueOnce(writing.promise);
  const save = toggleFavoriteRestaurant('later');
  await vi.waitFor(() => expect(api.setFavorite).toHaveBeenCalledWith('later', true, 'alice'));
  listing.resolve(['first', 'other']);
  expect(await read).toBe(true);
  expect(state().favoriteIds).toEqual(['later', 'other']);
  writing.resolve();
  await Promise.all([save, syncFavoritesFromServer()]);
  expect(state().syncedFavoriteIds).toContain('later');
});

it('carries positive guest choices and leaves guest removals on the previous account', async () => {
  state().signOut();
  state().signIn('guest');
  await toggleFavoriteRestaurant('pick');
  api.listFavorites.mockResolvedValue(['pick','removed']);
  await syncFavoritesFromServer();
  api.setFavorite.mockRejectedValueOnce(new Error('offline'));
  await toggleFavoriteRestaurant('removed');
  state().signIn('222');
  api.currentUserId.mockResolvedValue('bob');
  api.listFavorites.mockResolvedValue(['removed']);
  await syncFavoritesFromServer();
  expect(api.setFavorite).toHaveBeenCalledWith('pick', true, 'bob');
  expect(api.setFavorite).not.toHaveBeenCalledWith('removed', false, 'bob');
  expect([...state().favoriteIds].sort()).toEqual(['pick','removed']);
});


it.each([
  ['+20111', true],
  ['+20222', false],
])('checks the previous phone before transferring old signed-in storage to %s', async (phone, sameAccount) => {
  vi.mocked(storage.getItem).mockResolvedValue(JSON.stringify({ isSignedIn: true, phone: '+20 111',
    favoriteIds: ['legacy-pick'], syncedFavoriteIds: [], pendingFavoriteRemovals: ['legacy-deletion'] }));
  await state().hydrate();
  api.getMe.mockResolvedValue({ id: 'alice', phone });
  api.listFavorites.mockResolvedValue(['legacy-deletion']);
  await syncFavoritesFromServer();
  if (sameAccount) {
    expect(state().favoriteIds).toEqual(['legacy-pick']);
    expect(api.setFavorite).toHaveBeenCalledWith('legacy-pick', true, 'alice');
    expect(api.setFavorite).toHaveBeenCalledWith('legacy-deletion', false, 'alice');
  } else {
    expect(state().favoriteIds).toEqual(['legacy-deletion']);
    expect(api.setFavorite).not.toHaveBeenCalled();
  }
});


it('keeps a delayed storage read from restoring the previous account after sign-out', async () => {
  const reading = pending<string>();
  vi.mocked(storage.getItem).mockReturnValueOnce(reading.promise);
  const hydration = state().hydrate();
  state().signOut();
  state().signIn('222');
  reading.resolve(JSON.stringify({ phone: '111', isSignedIn: true, favoriteIds: ['private'] }));
  await hydration;
  expect(state().phone).toBe('222');
  expect(state().favoriteIds).toEqual([]);
  expect(state().hydrated).toBe(true);
});
