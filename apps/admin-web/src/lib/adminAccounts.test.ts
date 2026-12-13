import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { accountErrorMessage, createRider, linkRestaurantOwner } from './adminAccounts';

function client(invoke: ReturnType<typeof vi.fn>) {
  return { functions: { invoke } } as unknown as SupabaseClient;
}

describe('adminAccounts', () => {
  it('returns the one-time login on success', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { email: 'rider-1@riders.sharmeats.online', password: 'abc' }, error: null });
    const res = await createRider(client(invoke), { name: 'Omar', phone: '0100', email: ' ', vehicle: 'scooter', plate: '' });
    expect(res).toEqual({ ok: true, email: 'rider-1@riders.sharmeats.online', password: 'abc', restaurantName: undefined });
    expect(invoke).toHaveBeenCalledWith('admin-accounts', {
      body: { action: 'create_rider', name: 'Omar', phone: '0100', email: undefined, vehicle: 'scooter', plate: '' },
    });
  });

  it('explains a refusal from the function in words', async () => {
    const context = new Response(JSON.stringify({ error: 'mfa_required' }), { status: 403 });
    const invoke = vi.fn().mockResolvedValue({ data: null, error: { context } });
    const res = await linkRestaurantOwner(client(invoke), 'a@b.co', 'id');
    expect(res).toEqual({ ok: false, message: accountErrorMessage('mfa_required') });
  });

  it('falls back to a general message for an unknown code', () => {
    expect(accountErrorMessage('weird')).toBe('Something went wrong. Please try again.');
    expect(accountErrorMessage(undefined)).toBe('Something went wrong. Please try again.');
  });
});
