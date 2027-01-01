import { beforeEach, expect, it, vi } from 'vitest';
import { restaurantsRepoSupabase } from './restaurants';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getSupabase: () => ({ rpc }) }));
beforeEach(() => { rpc.mockReset(); });
it('resolves again for each chosen address without changing the existing basket', async () => {
  rpc.mockResolvedValueOnce({ data: [{ storefront: 'groceries', restaurant_id: 'a' }] })
    .mockResolvedValueOnce({ data: [{ storefront: 'groceries', restaurant_id: 'b' }] });
  expect(await restaurantsRepoSupabase.resolveOwnedStore('groceries', 'hotel')).toBe('a');
  expect(await restaurantsRepoSupabase.resolveOwnedStore('groceries', 'home')).toBe('b');
  expect(rpc.mock.calls).toEqual(['hotel', 'home'].map(p_address_id => [
    'resolve_owned_storefronts', { p_vertical_id: 'grocery', p_address_id },
  ]));
});
it('does not invent a warehouse for a missing pin, unavailable service or network failure', async () => {
  expect(await restaurantsRepoSupabase.resolveOwnedStore('market', '')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: null, error: new Error('offline') });
  expect(await restaurantsRepoSupabase.resolveOwnedStore('pharmacy', 'hotel')).toBeNull();
  expect(rpc).toHaveBeenCalledWith('resolve_owned_storefronts', { p_vertical_id: 'pharmacy', p_address_id: 'hotel' });
  await expect(restaurantsRepoSupabase.resolveOwnedStore('market', 'home')).rejects.toThrow('offline');
});
