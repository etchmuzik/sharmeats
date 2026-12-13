import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { accountErrorMessage, createRider, resetRiderPassword, readyForApproval, type RiderReadiness } from './adminAccounts';

function client(invoke: ReturnType<typeof vi.fn>) {
  return { functions: { invoke } } as unknown as SupabaseClient;
}

describe('adminAccounts', () => {
  it('returns the one-time login on success', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { email: 'rider-1@riders.sharmeats.online', password: 'abc' }, error: null });
    const res = await createRider(client(invoke), { name: 'Omar', phone: '0100', email: ' ', vehicle: 'scooter', plate: '' });
    expect(res).toEqual({ ok: true, email: 'rider-1@riders.sharmeats.online', password: 'abc' });
    expect(invoke).toHaveBeenCalledWith('admin-accounts', {
      body: { action: 'create_rider', name: 'Omar', phone: '0100', email: undefined, vehicle: 'scooter', plate: '' },
    });
  });

  it('explains a refusal from the function in words', async () => {
    const context = new Response(JSON.stringify({ error: 'mfa_required' }), { status: 403 });
    const invoke = vi.fn().mockResolvedValue({ data: null, error: { context } });
    const res = await resetRiderPassword(client(invoke), 'id');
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
    for (const key of Object.keys(row.documents)) {
      for (const status of [undefined, 'pending', 'rejected']) {
        expect(readyForApproval({ ...row, documents: { ...row.documents, [key]: status } })).toBe(false);
      }
    }
  });

  it('does not present an incomplete response as issued credentials', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: {}, error: null });
    expect(await resetRiderPassword(client(invoke), 'id')).toEqual({ ok: false, message: accountErrorMessage('check_login') });
  });

  it('falls back to a general message for an unknown code', () => {
    expect(accountErrorMessage('weird')).toBe('Something went wrong. Please try again.');
    expect(accountErrorMessage(undefined)).toBe('Something went wrong. Please try again.');
  });
});
