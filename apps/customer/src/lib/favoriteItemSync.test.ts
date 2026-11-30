import { beforeEach, expect, it, vi } from 'vitest';
import storage from '@react-native-async-storage/async-storage';
import { useSession } from '../store/session';
import { changeFavoriteItem, syncFavoriteItemsFromServer } from './favorites';

const backend = vi.hoisted(() => ({
  currentUserId: vi.fn<() => Promise<string | null>>(),
  listFavoriteItemIds: vi.fn<(owner: string) => Promise<string[]>>(),
  setFavoriteItem: vi.fn<(id: string, venue: string, on: boolean, owner: string) => Promise<void>>(),
}));
vi.mock('../data', () => ({ isBackendLive: true, db: { user: backend, auth: backend } }));
vi.mock('./analytics', () => ({ track: vi.fn() }));
vi.mock('./deviceLocale', () => ({ detectDeviceLanguage: () => 'en' }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: vi.fn(async () => null), setItem: vi.fn(async () => {}), removeItem: vi.fn(async () => {}),
} }));

const state = () => useSession.getState();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  useSession.setState({ ...useSession.getInitialState(), hydrated: true, isSignedIn: true, phone: '111' });
  backend.currentUserId.mockResolvedValue('alice');
  backend.setFavoriteItem.mockResolvedValue(undefined);
  backend.listFavoriteItemIds.mockResolvedValue([]);
});

it('records a server-only remove immediately and replays it after a restart', async () => {
  backend.setFavoriteItem.mockRejectedValueOnce(new Error('offline'));
  const write = changeFavoriteItem('dish', 'venue', false);
  expect(state().favoriteItemIds).toEqual([]);
  expect(state().pendingFavoriteItemRemovals).toEqual(['dish']);
  await write;
  await vi.waitFor(() => expect(vi.mocked(storage.setItem).mock.calls.at(-1)?.[1]).toContain('"id":"alice"'));
  const previous = vi.mocked(storage.setItem).mock.calls.at(-1)![1];
  useSession.setState(useSession.getInitialState());
  vi.mocked(storage.getItem).mockResolvedValue(previous);
  await state().hydrate();
  expect(state().pendingFavoriteItemRemovals).toEqual(['dish']);
  backend.listFavoriteItemIds.mockResolvedValue(['dish', 'server-only']);
  await syncFavoriteItemsFromServer();
  expect(backend.setFavoriteItem).toHaveBeenLastCalledWith('dish', 'venue', false, 'alice');
  expect(state().favoriteItemIds).toEqual(['server-only']);
  expect(state().pendingFavoriteItemRemovals).toEqual([]);
  expect(state().favoriteItemRestaurantIds).toEqual({});
});

it('uploads a legacy guest save and defaults missing removals to an empty list', async () => {
  vi.mocked(storage.getItem).mockResolvedValue(JSON.stringify({
    favoriteItemIds: ['dish'], favoriteItemRestaurantIds: { dish: 'venue' }, isSignedIn: true, phone: 'guest',
  }));
  await state().hydrate();
  expect(state().pendingFavoriteItemRemovals).toEqual([]);
  await syncFavoriteItemsFromServer();
  expect(backend.setFavoriteItem).toHaveBeenCalledWith('dish', 'venue', true, 'alice');
  expect(state().syncedFavoriteItemIds).toEqual(['dish']);
});

it('retains one failed deletion while independently replaying another despite a failed SELECT', async () => {
  state().setFavoriteItemIntent('a', 'v', false);
  state().setFavoriteItemIntent('b', 'v', false);
  backend.listFavoriteItemIds.mockRejectedValue(new Error('list unavailable'));
  backend.setFavoriteItem.mockImplementation(async id => { if (id === 'a') throw Error('offline'); });
  await syncFavoriteItemsFromServer();
  expect(state().pendingFavoriteItemRemovals).toEqual(['a']);
  expect(backend.setFavoriteItem).toHaveBeenCalledWith('b', 'v', false, 'alice');
});

it('serializes a save followed by a remove and rejects the stale save confirmation', async () => {
  const first = deferred<void>();
  backend.setFavoriteItem.mockReturnValueOnce(first.promise);
  const save = changeFavoriteItem('dish', 'v', true);
  await vi.waitFor(() => expect(backend.setFavoriteItem).toHaveBeenCalledTimes(1));
  const remove = changeFavoriteItem('dish', 'v', false);
  backend.setFavoriteItem.mockRejectedValueOnce(new Error('offline'));
  first.resolve();
  await Promise.all([save, remove]);
  expect(backend.setFavoriteItem.mock.calls.map(([, , on]) => on)).toEqual([true, false]);
  expect(state().syncedFavoriteItemIds).toEqual([]);
  expect(state().pendingFavoriteItemRemovals).toEqual(['dish']);
});

it('preserves a resave when an older DELETE and a stale list read overlap', async () => {
  const first = deferred<void>();
  backend.setFavoriteItem.mockReturnValueOnce(first.promise);
  const remove = changeFavoriteItem('dish', 'v', false);
  await vi.waitFor(() => expect(backend.setFavoriteItem).toHaveBeenCalledTimes(1));
  const save = changeFavoriteItem('dish', 'v', true);
  backend.listFavoriteItemIds.mockResolvedValue(['dish', 'other']);
  const read = syncFavoriteItemsFromServer();
  await vi.waitFor(() => expect(state().favoriteItemIds).toContain('other'));
  first.resolve();
  await Promise.all([remove, save, read]);
  expect(backend.setFavoriteItem.mock.calls.map(([, , on]) => on)).toEqual([false, true]);
  expect([...state().syncedFavoriteItemIds].sort()).toEqual(['dish', 'other']);
});

it('ignores stale server rows returned after a confirmed removal', async () => {
  const response = deferred<string[]>();
  backend.listFavoriteItemIds.mockReturnValueOnce(response.promise);
  const read = syncFavoriteItemsFromServer();
  await vi.waitFor(() => expect(backend.listFavoriteItemIds).toHaveBeenCalled());
  await changeFavoriteItem('dish', 'v', false);
  response.resolve(['dish', 'other']);
  await read;
  expect(state().favoriteItemIds).toEqual(['other']);
});

it('drops old reads and write completions when the device changes accounts', async () => {
  const first = deferred<void>();
  const list = deferred<string[]>();
  backend.setFavoriteItem.mockReturnValueOnce(first.promise);
  backend.listFavoriteItemIds.mockReturnValueOnce(list.promise);
  const save = changeFavoriteItem('dish', 'v', true);
  const read = syncFavoriteItemsFromServer();
  await vi.waitFor(() => expect(backend.setFavoriteItem).toHaveBeenCalledWith('dish', 'v', true, 'alice'));
  state().signOut();
  state().signIn('222');
  backend.currentUserId.mockResolvedValue('bob');
  await syncFavoriteItemsFromServer();
  first.resolve();
  list.resolve(['dish']);
  await Promise.all([save, read]);
  expect(state().favoriteItemsOwner?.id).toBe('bob');
  expect(state().syncedFavoriteItemIds).toEqual([]);
  expect(state().favoriteItemIds).toEqual([]);
  expect(backend.setFavoriteItem.mock.calls).toEqual([['dish', 'v', true, 'alice']]);
});

it('transfers guest saves upon verification and leaves guest removals behind', async () => {
  useSession.setState({ isSignedIn: true, phone: 'guest' });
  await changeFavoriteItem('save', 'venue', true);
  backend.setFavoriteItem.mockRejectedValueOnce(new Error('offline'));
  await changeFavoriteItem('remove', 'venue', false);
  state().signIn('222');
  backend.currentUserId.mockResolvedValue('bob');
  backend.listFavoriteItemIds.mockResolvedValue(['remove']);
  await syncFavoriteItemsFromServer();
  expect(backend.setFavoriteItem).toHaveBeenCalledWith('save', 'venue', true, 'bob');
  expect(backend.setFavoriteItem).not.toHaveBeenCalledWith('remove', 'venue', false, 'bob');
  expect([...state().favoriteItemIds].sort()).toEqual(['remove', 'save']);
});
