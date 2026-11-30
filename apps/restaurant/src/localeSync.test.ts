/**
 * [203 P2-03] Merchant staff language must reach public.users.locale, because
 * that column — not AsyncStorage — is what expo-push localizes every push from.
 * Arabic restaurant copy shipped 2026-07-30, but nothing ever wrote the column,
 * so Arabic-selecting staff still received order_placed_merchant, low_rating
 * and settlement_* pushes in English.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const getUser = vi.fn();
const eq = vi.fn();
const limit = vi.fn();
const contains = vi.fn(() => ({ limit }));
const rpc = vi.fn(() => ({ contains }));
const update = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ update }));
let configured = true;

vi.mock('./supabase', () => ({
  getSupabase: () => ({ auth: { getUser }, from, rpc }),
  isSupabaseConfigured: () => configured,
}));

import { syncLocaleToProfile } from './localeSync';

describe('syncLocaleToProfile (restaurant)', () => {
  beforeEach(() => {
    getUser.mockReset();
    eq.mockReset();
    rpc.mockClear();
    contains.mockClear();
    limit.mockReset().mockResolvedValue({ data: [{ restaurant_id: 'kitchen-1' }], error: null });
    update.mockClear();
    from.mockClear();
    configured = true;
  });

  it('writes the chosen locale to the signed-in staffer row', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'staff-1' } } });
    eq.mockResolvedValue({ error: null });

    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith('my_merchant_capabilities');
    expect(contains).toHaveBeenCalledWith('capabilities', ['view_orders']);
    expect(from).toHaveBeenCalledWith('users');
    expect(update).toHaveBeenCalledWith({ locale: 'ar' });
    expect(eq).toHaveBeenCalledWith('id', 'staff-1');
  });

  it('ignores a stale choice after the signed-in user changes', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'another-profile' } } });
    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    { data: [], error: null },
    { data: null, error: { code: '42501' } },
  ])('leaves the profile untouched without confirmed kitchen access', async membership => {
    getUser.mockResolvedValue({ data: { user: { id: 'staff-1' } } });
    limit.mockResolvedValue(membership);
    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('is a no-op when nobody is signed in', async () => {
    getUser.mockResolvedValue({ data: { user: null } });

    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('is a no-op when Supabase is not configured', async () => {
    configured = false;

    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(false);
    expect(getUser).not.toHaveBeenCalled();
  });

  it('reports failure without throwing when the write is rejected', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'staff-1' } } });
    eq.mockResolvedValue({ error: { message: 'permission denied' } });

    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(false);
  });

  it('never throws when the client blows up mid-service', async () => {
    getUser.mockRejectedValue(new Error('network down'));

    // A language tap on a kitchen tablet must never surface an error.
    await expect(syncLocaleToProfile('ar', 'staff-1')).resolves.toBe(false);
  });
});
