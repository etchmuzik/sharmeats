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

  it('tests only the supplied customer installation through the signed-in RPC', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: 'queued', error: null });
    expect(await userRepoSupabase.requestNotificationTest('ExpoPushToken[test-device]')).toBe('queued');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('request_notification_test', {
      p_app_surface: 'customer', p_token: 'ExpoPushToken[test-device]',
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

describe('customer inbox', () => {
  it('uses server counts, a stable cursor and independent read state', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: 7, error: null });
    expect(await userRepoSupabase.unreadNotificationCount()).toBe(7);
    expect(mocks.rpc).toHaveBeenCalledWith('my_unread_notification_count');
    const queuedAt = '2026-12-13T12:00:00Z';
    await userRepoSupabase.notificationInbox({ queuedAt, id: 'm-1' });
    expect(mocks.rpc).toHaveBeenCalledWith('my_notification_inbox', {
      p_limit: 20, p_before_id: 'm-1', p_before_queued: queuedAt,
    });
    await userRepoSupabase.markNotificationRead('m-1');
    expect(mocks.rpc).toHaveBeenCalledWith('mark_notification_read', { p_message_id: 'm-1' });
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
  });

  it('makes load and read failures distinguishable from an empty or read inbox', async () => {
    mocks.rpc.mockResolvedValue({ error: { message: 'offline' } });
    await expect(userRepoSupabase.notificationInbox()).rejects.toMatchObject({ message: 'offline' });
    await expect(userRepoSupabase.unreadNotificationCount()).rejects.toMatchObject({ message: 'offline' });
    await expect(userRepoSupabase.markNotificationRead('m-1')).rejects.toMatchObject({ message: 'offline' });
  });
});
