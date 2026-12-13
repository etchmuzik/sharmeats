import { beforeEach, expect, it, vi } from 'vitest';
import { useSession } from './session';

const storage = vi.hoisted(() => ({
  getItem: vi.fn<() => Promise<string | null>>(),
  setItem: vi.fn(async (_key: string, _value: string) => {}),
  removeItem: vi.fn(async () => {}),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage }));
vi.mock('../lib/deviceLocale', () => ({ detectDeviceLanguage: () => 'en' }));

beforeEach(() => {
  vi.clearAllMocks();
  useSession.setState({ isSignedIn: true, phone: '111', selectedAddressId: 'hotel-room', nearbySuggestionsEnabled: true, nearbySuggestionsDeclined: false });
});

it('clears the selected address on sign-out before another guest starts browsing', async () => {
  useSession.getState().signOut();
  expect(useSession.getState().selectedAddressId).toBeNull();
  expect(useSession.getState().nearbySuggestionsEnabled).toBe(false);
  useSession.getState().signIn('guest');
  await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
  expect(JSON.parse(storage.setItem.mock.calls[0][1])).toMatchObject({ phone: 'guest', selectedAddressId: null });
});

it.each([
  ['111', '222', null],
  ['111', '111', 'hotel-room'],
  ['guest', '111', 'hotel-room'],
] as const)('updates the delivery selection when signing in from %s to %s', async (from, to, expected) => {
  useSession.setState({ phone: from });
  useSession.getState().signIn(to);
  expect(useSession.getState().selectedAddressId).toBe(expected);
  expect(useSession.getState().nearbySuggestionsEnabled).toBe(expected !== null);
  await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
  expect(JSON.parse(storage.setItem.mock.calls[0][1])).toMatchObject({ phone: to, selectedAddressId: expected });
});

it('requires a new opt-in for legacy sessions and remembers only a boolean', async () => {
  storage.getItem.mockResolvedValueOnce(JSON.stringify({ phone: '111', isSignedIn: true }));
  await useSession.getState().hydrate();
  expect(useSession.getState().nearbySuggestionsEnabled).toBe(false);
  useSession.getState().enableNearbySuggestions();
  await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
  const snapshot = storage.setItem.mock.calls[0][1];
  expect(JSON.parse(snapshot).nearbySuggestionsEnabled).toBe(true);
  useSession.setState({ nearbySuggestionsEnabled: false });
  storage.getItem.mockResolvedValueOnce(snapshot);
  await useSession.getState().hydrate();
  expect(useSession.getState().nearbySuggestionsEnabled).toBe(true);
});

it('lets a customer switch nearby suggestions off and keeps an address pin from re-enabling them', async () => {
  useSession.getState().setNearbySuggestions(false);
  expect(useSession.getState()).toMatchObject({ nearbySuggestionsEnabled: false, nearbySuggestionsDeclined: true });
  useSession.getState().enableNearbySuggestions();
  expect(useSession.getState().nearbySuggestionsEnabled).toBe(false);
  await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalled());
  const snapshot = storage.setItem.mock.calls.at(-1)![1];
  useSession.setState({ nearbySuggestionsDeclined: false });
  storage.getItem.mockResolvedValueOnce(snapshot);
  await useSession.getState().hydrate();
  expect(useSession.getState().nearbySuggestionsDeclined).toBe(true);
  useSession.getState().setNearbySuggestions(true);
  expect(useSession.getState()).toMatchObject({ nearbySuggestionsEnabled: true, nearbySuggestionsDeclined: false });
});

it('forgets the opt-out when another account signs in', () => {
  useSession.getState().setNearbySuggestions(false);
  useSession.getState().signIn('222');
  expect(useSession.getState().nearbySuggestionsDeclined).toBe(false);
});
