import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn();
  const getUser = vi.fn();
  return {
    rpc,
    getUser,
    supabase: {
      auth: { getUser },
      rpc,
      from: vi.fn(),
    },
  };
});

vi.mock('./client', () => ({
  getSupabase: () => mocks.supabase,
}));

import { userRepoSupabase } from './user';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-1' } } });
  mocks.rpc.mockResolvedValue({ error: null });
});

describe('push token ownership', () => {
  it('registers through the server-authoritative token transfer RPC', async () => {
    await userRepoSupabase.registerPushToken('ExponentPushToken[test-device]', 'android', 'd3628b78-b35a-4d15-a48a-c12b9579b682');

    expect(mocks.rpc).toHaveBeenCalledWith('register_app_push_token', {
      p_project_id: 'd3628b78-b35a-4d15-a48a-c12b9579b682',
      p_app_surface: 'customer',
      p_token: 'ExponentPushToken[test-device]',
      p_platform: 'android',
    });
  });

  it('keeps project scope when the registration endpoint is unavailable', async () => {
    mocks.rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } });
    await expect(userRepoSupabase.registerPushToken(
      'ExponentPushToken[test-device]', 'ios', 'd3628b78-b35a-4d15-a48a-c12b9579b682',
    )).rejects.toMatchObject({ code: 'PGRST202' });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});
