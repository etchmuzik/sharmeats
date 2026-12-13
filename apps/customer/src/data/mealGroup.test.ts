import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collectGroup, readGroup, type MealGroup } from './mealGroup';

const { rpc, getSession } = vi.hoisted(() => ({ rpc: vi.fn(), getSession: vi.fn() }));
vi.mock('./supabase/client', () => ({ getSupabase: () => ({ rpc, auth: { getSession } }) }));
const owner = 'host';
const room: MealGroup = {
  host: true, revision: 2, invite: '10000000-0000-4000-8000-000000000001',
  restaurant: '20000000-0000-4000-8000-000000000001', requests: [[]], expires: '2027-05-01T12:30:00Z',
};
const token = '30000000-0000-4000-8000-000000000001';
describe('meal group RPC boundary', () => {
  beforeEach(() => {
    rpc.mockReset();
    getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: owner } } } });
  });

  it('requires ownership on each operation, even on replay', async () => {
    getSession.mockResolvedValueOnce({ data: { session: { user: { id: owner } } } })
      .mockResolvedValueOnce({ data: { session: null } });
    rpc.mockRejectedValueOnce(new Error('timeout'));
    await expect(collectGroup(room, owner, token)).rejects.toThrow('GROUP_UNAVAILABLE');
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('recovers an ambiguous result with the original revision and attempt, never a purchase', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'connection lost' } })
      .mockResolvedValueOnce({ data: { collected: true } });
    await collectGroup(room, owner, token);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0]).toEqual(['meal_group', {
      p_action: 'collect', p_invite: room.invite, p_revision: 2, p_attempt: token,
    }]);
    expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
  });

  it('never replays a known revision conflict or silently accepts an empty result', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'GROUP_CHANGED' } }).mockResolvedValueOnce({ data: null });
    await expect(collectGroup(room, owner, token)).rejects.toThrow('GROUP_CHANGED');
    await expect(collectGroup(room, owner, token)).rejects.toThrow('GROUP_UNAVAILABLE');
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('rejects a participant collection and a mismatched invite', async () => {
    await expect(collectGroup({ ...room, host: false }, owner, token)).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: room });
    await expect(readGroup({ p_action: 'open', p_invite: token }, owner)).rejects.toThrow('GROUP_UNAVAILABLE');
  });

  it('accepts successful withdrawal even if a restaurant is no longer visible', async () => {
    rpc.mockResolvedValueOnce({ data: null });
    await expect(readGroup({ p_action: 'withdraw', p_invite: room.invite }, owner)).resolves.toBeNull();
  });
});
