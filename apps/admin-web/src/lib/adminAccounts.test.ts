import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { accountErrorMessage, createRider, newLogin, onboardRestaurant, readyForApproval, type RiderReadiness } from './adminAccounts';

function client(invoke: ReturnType<typeof vi.fn>) {
  return { functions: { invoke } } as unknown as SupabaseClient;
}

describe('adminAccounts', () => {
  it('asks for a link, and never returns a password beside it', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { email: '01000000000@sharmeats.com', link_token: 'abc', driver_id: 'd1' }, error: null });
    const res = await createRider(client(invoke), { name: 'Omar', phone: '0100', email: ' ', vehicle: 'scooter', plate: '' });
    expect(res).toEqual({ ok: true, email: '01000000000@sharmeats.com', linkToken: 'abc', driverId: 'd1' });
    expect(invoke).toHaveBeenCalledWith('admin-accounts', {
      body: { action: 'create_rider', link: true, name: 'Omar', phone: '0100', email: undefined, vehicle: 'scooter', plate: '' },
    });
    await newLogin(client(invoke), { kind: 'restaurant', recordId: 'r1', profileId: 'p1' }, 'link');
    expect(invoke).toHaveBeenLastCalledWith('admin-accounts', { body: { action: 'new_login', link: true, kind: 'restaurant', record_id: 'r1', profile_id: 'p1' } });
  });

  it('shows a password only when it is asked for on the spot', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { email: 'a@b.co', password: 'pw' }, error: null });
    expect(await newLogin(client(invoke), { kind: 'driver', recordId: 'd1' }, 'show')).toEqual({ ok: true, email: 'a@b.co', password: 'pw' });
    expect(invoke.mock.calls[0][1].body.link).toBe(false);
  });

  it('gives a restaurant its link together with whose login it is', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { email: 'a@b.co', link_token: 'abc', restaurant_id: 'r1', profile_id: 'p1' }, error: null });
    expect(await onboardRestaurant(client(invoke), { owner_name: 'Hany', owner_phone: '0100', owner_role: 'owner', proof: 'Met at counter', restaurant_id: 'r1' }))
      .toEqual({ ok: true, email: 'a@b.co', linkToken: 'abc', restaurantId: 'r1', profileId: 'p1' });
  });

  it('explains a refusal from the function in words', async () => {
    const context = new Response(JSON.stringify({ error: 'mfa_required' }), { status: 403 });
    const invoke = vi.fn().mockResolvedValue({ data: null, error: { context } });
    const res = await newLogin(client(invoke), { kind: 'driver', recordId: 'id' }, 'link');
    expect(res).toEqual({ ok: false, message: accountErrorMessage('mfa_required') });
  });

  it('requires a confirmed login, reviewed files and all three latest approvals', () => {
    const row: RiderReadiness = {
      driver_id: 'rider', login_ok: true, documents_ok: true,
      documents: { national_id: 'approved', driving_license: 'approved', vehicle_reg: 'approved' },
    };
    expect(readyForApproval()).toBe(false);
    expect(readyForApproval(row)).toBe(true);
    expect(readyForApproval({ ...row, login_ok: false })).toBe(false);
    expect(readyForApproval({ ...row, documents_ok: false })).toBe(false);
    // Papers can follow later: the database says who may start.
    expect(readyForApproval({ ...row, documents_ok: false, documents: {}, can_start: true })).toBe(true);
    expect(readyForApproval({ ...row, documents_ok: false, documents: {}, can_start: true, login_ok: false })).toBe(false);
    for (const key of Object.keys(row.documents)) {
      for (const status of [undefined, 'pending', 'rejected']) {
        expect(readyForApproval({ ...row, documents: { ...row.documents, [key]: status } })).toBe(false);
      }
    }
  });

  it('does not present an incomplete response as issued credentials', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: {}, error: null });
    expect(await newLogin(client(invoke), { kind: 'driver', recordId: 'id' }, 'link')).toEqual({ ok: false, message: accountErrorMessage('check_login') });
  });

  it('falls back to a general message for an unknown code', () => {
    expect(accountErrorMessage('weird')).toBe('Something went wrong. Please try again.');
    expect(accountErrorMessage(undefined)).toBe('Something went wrong. Please try again.');
  });
});
