/// <reference types="node" />
import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { submitKitchenRequest } from './submit';
import type { ChefRequest, MealRequest } from './types';

const { persisted, save } = vi.hoisted(() => {
  const persisted = new Map<string, string>();
  const save = vi.fn(async (key: string, value: string) => { persisted.set(key, value); });
  return { persisted, save };
});
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => persisted.get(key) ?? null,
  setItem: save,
  removeItem: async (key: string) => { persisted.delete(key); },
} }));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' }, randomUUID: () => randomUUID(),
  digestStringAsync: async (algo: string, input: string) => createHash(algo).update(input).digest('hex'),
}));

const fields = { contact_phone: '+447700900123', location: 'Room 404', details: 'Private instructions' };
const meal = { batch_id: 'batch-one', quantity: 2, ...fields };
const chef = { provider_id: 'chef-one', service_at: '2031-01-01T19:30:00Z', hours: 2, guests: 3, ...fields };
const post = vi.fn(async (data: MealRequest | ChefRequest, _owner: string) => data.request_id);
const myBookings = vi.fn(async (_owner: string): Promise<{ id: string }[]> => []);
const api = { requestMeal: post, requestChef: post, myBookings };

beforeEach(() => { persisted.clear(); vi.clearAllMocks(); });

it.each([meal, chef])('reconciles a lost receipt across restart before repeating a request %#', async draft => {
  post.mockRejectedValueOnce(new Error('timed out after commit'));
  await expect(submitKitchenRequest('account-a', draft, api)).rejects.toThrow('timed out');
  const id = post.mock.calls[0][0].request_id;
  expect([...persisted.keys()]).toEqual([expect.stringMatching(/^kitchen-request:v1:[a-f0-9]{64}$/)]);
  expect([...persisted.values()]).toEqual([id]);
  vi.resetModules();
  const restarted = await import('./submit');
  myBookings.mockResolvedValueOnce([{ id }]);
  await expect(restarted.submitKitchenRequest('account-a', draft, api)).resolves.toBe('recovered');
  expect(myBookings).toHaveBeenCalledWith('account-a');
  expect(post).toHaveBeenCalledTimes(1);
  expect(persisted.size).toBe(0);
  await expect(restarted.submitKitchenRequest('account-a', draft, api)).resolves.toBe('submitted');
  expect(post.mock.calls[1][0].request_id).not.toBe(id);
});

it.each([
  { draft: meal, identity: ['meal', meal.batch_id, meal.quantity] },
  { draft: chef, identity: ['chef', chef.provider_id, chef.service_at, chef.hours, chef.guests] },
])('recovers a pre-phone receipt after a contact edit without sending a duplicate %#', async ({ draft, identity }) => {
  const oldKey = 'kitchen-request:v1:' + createHash('sha256')
    .update(JSON.stringify(['me', ...identity, draft.location, draft.details])).digest('hex');
  const id = randomUUID();
  persisted.set(oldKey, id);
  myBookings.mockResolvedValueOnce([{ id }]);
  const edited = { ...draft, contact_phone: '+447700900456' };
  await expect(submitKitchenRequest('me', edited, api)).resolves.toBe('recovered');
  expect(post).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(persisted.size).toBe(0);
});

it('holds the same request id through lookup failure and a later safe retry', async () => {
  post.mockRejectedValueOnce(new Error('offline'));
  await expect(submitKitchenRequest('me', meal, api)).rejects.toThrow('offline');
  myBookings.mockRejectedValueOnce(new Error('cannot check'));
  await expect(submitKitchenRequest('me', meal, api)).rejects.toThrow('cannot check');
  expect(post).toHaveBeenCalledTimes(1);
  await expect(submitKitchenRequest('me', meal, api)).resolves.toBe('submitted');
  expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
  expect(post.mock.calls[1][1]).toBe('me');
});

it('deduplicates only identical in-flight requests from the same account', async () => {
  await Promise.all([
    submitKitchenRequest('a', meal, api), submitKitchenRequest('a', { ...meal }, api),
    submitKitchenRequest('b', meal, api), submitKitchenRequest('a', { ...meal, quantity: 1 }, api),
    submitKitchenRequest('a', chef, api), submitKitchenRequest('a', { ...chef, guests: 5 }, api),
    submitKitchenRequest('a', { ...chef, location: 'Room 405' }, api),
  ]);
  expect(post).toHaveBeenCalledTimes(6);
  expect(new Set(post.mock.calls.map(([data]) => data.request_id)).size).toBe(6);
  expect(new Set(save.mock.calls.map(([key]) => key)).size).toBe(6);
});

it('fails before sending if identity or safe storage is unavailable and retains ambiguous receipts', async () => {
  await expect(submitKitchenRequest('', meal, api)).rejects.toThrow('AUTH_REQUIRED');
  save.mockRejectedValueOnce(new Error('storage full'));
  await expect(submitKitchenRequest('a', meal, api)).rejects.toThrow('storage full');
  expect(post).not.toHaveBeenCalled();
  post.mockResolvedValueOnce('unrelated');
  await expect(submitKitchenRequest('a', meal, api)).rejects.toThrow('RECEIPT_MISMATCH');
  expect([...persisted.values()]).toEqual([post.mock.calls[0][0].request_id]);
});
