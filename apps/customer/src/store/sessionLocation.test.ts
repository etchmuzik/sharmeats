import { beforeEach, expect, it, vi } from 'vitest';
import { useSession } from './session';

const storage = vi.hoisted(() => ({
  setItem: vi.fn(async (_key: string, _value: string) => {}),
  removeItem: vi.fn(async () => {}),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage }));
vi.mock('../lib/deviceLocale', () => ({ detectDeviceLanguage: () => 'en' }));

beforeEach(() => {
  vi.clearAllMocks();
  useSession.setState({ isSignedIn: true, phone: '111', selectedAddressId: 'hotel-room' });
});

it('clears the selected address on sign-out before another guest starts browsing', async () => {
  useSession.getState().signOut();
  expect(useSession.getState().selectedAddressId).toBeNull();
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
  await vi.waitFor(() => expect(storage.setItem).toHaveBeenCalledOnce());
  expect(JSON.parse(storage.setItem.mock.calls[0][1])).toMatchObject({ phone: to, selectedAddressId: expected });
});
