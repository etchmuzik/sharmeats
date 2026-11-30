import { expect, it, vi } from 'vitest';
import { userRepoSupabase } from './user';

const { from, getUser } = vi.hoisted(() => ({ from: vi.fn(), getUser: vi.fn() }));
vi.mock('./client', () => ({ getSupabase: () => ({ from, auth: { getUser } }) }));

it('pins reads, inserts and deletions to the original restaurant favorite owner', async () => {
  const order = vi.fn().mockResolvedValue({ data: [{ restaurant_id: 'place' }], error: null });
  const selectOwner = vi.fn().mockReturnValue({ order });
  const deleteVenue = vi.fn().mockResolvedValue({ error: null });
  const deleteOwner = vi.fn().mockReturnValue({ eq: deleteVenue });
  const upsert = vi.fn().mockResolvedValue({ error: null });
  from.mockReturnValue({ select: () => ({ eq: selectOwner }), upsert, delete: () => ({ eq: deleteOwner }) });
  getUser.mockResolvedValue({ data: { user: { id: 'new-account' } } });
  expect(await userRepoSupabase.listFavorites('original-account')).toEqual(['place']);
  await userRepoSupabase.setFavorite('place', true, 'original-account');
  await userRepoSupabase.setFavorite('place', false, 'original-account');
  expect(selectOwner).toHaveBeenCalledWith('user_id', 'original-account');
  expect(upsert).toHaveBeenCalledWith({ user_id: 'original-account', restaurant_id: 'place' },
    { onConflict: 'user_id,restaurant_id', ignoreDuplicates: true });
  expect(deleteOwner).toHaveBeenCalledWith('user_id', 'original-account');
  expect(deleteVenue).toHaveBeenCalledWith('restaurant_id', 'place');
  expect(getUser).not.toHaveBeenCalled();
});
