import { expect, it, vi } from 'vitest';
import { rewardLabel } from '../../lib/rewardCodes';
import { rewardsRepoSupabase } from './rewards';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getSupabase: () => ({ rpc }) }));

it('lists only wallet instruments through the authenticated caller RPC', async () => {
  rpc.mockResolvedValueOnce({ data: [
    { code: 'LOY-A88473', value_egp: 10 }, { code: 'CR-2B3700', value_egp: 50 },
    { code: 'LOY-A88473', value_egp: 10 }, { code: 'OTHER', value_egp: 1 },
    { code: 'CR-CORRUPT', value_egp: -10 }, { code: 'LOY-EMPTY', value_egp: 0 }, null,
  ] });
  expect(await rewardsRepoSupabase.listCodes()).toEqual([
    { code: 'LOY-A88473', valueEgp: 10 }, { code: 'CR-2B3700', valueEgp: 50 },
  ]);
  expect(rpc).toHaveBeenCalledWith('my_reward_codes');
  expect(rewardLabel('LOY-A88473')).toBe('LOY-…8473');
  expect(rewardLabel('WELCOME10')).toBe('WELCOME10');
});

it('permits manual checkout on an older deployment and distinguishes real read failures', async () => {
  rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } });
  expect(await rewardsRepoSupabase.listCodes()).toBeNull();
  rpc.mockResolvedValueOnce({ error: { code: '42501' } });
  await expect(rewardsRepoSupabase.listCodes()).rejects.toEqual({code: '42501'});
});
