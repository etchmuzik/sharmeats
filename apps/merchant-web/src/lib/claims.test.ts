import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  claimErrorToCopy, claimView, emptyClaimForm, listClaimableRestaurants, loadMyClaim,
  requestRestaurantClaim, validateClaimForm, type MyClaim,
} from './claims';
import { MERCHANT_TERMS_VERSION } from './onboarding';

const claim = (status: MyClaim['status']): MyClaim => ({
  claim_id: 'c1', status, restaurant_id: 'r1', restaurant_name: 'Ayosha',
  decision_reason: status === 'rejected' ? 'Could not confirm' : null, created_at: '2026-12-13T08:00:00Z',
});

function fakeClient(result: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue(result);
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('validateClaimForm', () => {
  const ok = { ...emptyClaimForm, contactName: 'Amr Said', contactPhone: '+201000000000', termsAccepted: true };
  it('accepts a complete form', () => expect(validateClaimForm(ok)).toBeNull());
  it('needs a name, a phone and the terms', () => {
    expect(validateClaimForm({ ...ok, contactName: ' A ' })).toMatch(/name/);
    expect(validateClaimForm({ ...ok, contactPhone: '123' })).toMatch(/phone/);
    expect(validateClaimForm({ ...ok, termsAccepted: false })).toMatch(/terms/);
    expect(validateClaimForm({ ...ok, note: 'x'.repeat(501) })).toMatch(/500/);
  });
});

describe('claimView', () => {
  it('routes by the latest claim', () => {
    expect(claimView(null)).toBe('choose');
    expect(claimView(claim('pending'))).toBe('pending');
    expect(claimView(claim('rejected'))).toBe('rejected');
    expect(claimView(claim('withdrawn'))).toBe('choose');
  });
});

describe('claimErrorToCopy', () => {
  it('maps server codes to plain copy and never leaks raw messages', () => {
    expect(claimErrorToCopy('ALREADY_CLAIMED')).toMatch(/already has an owner/);
    expect(claimErrorToCopy('CLAIM_PENDING')).toMatch(/Withdraw it first/);
    expect(claimErrorToCopy('relation "x" does not exist')).toBe('Something went wrong. Please try again.');
  });
});

describe('RPC wrappers', () => {
  it('sends a trimmed claim with the current terms version', async () => {
    const { client, rpc } = fakeClient({ data: 'c9', error: null });
    const id = await requestRestaurantClaim(client, 'r1', {
      contactName: '  Amr  ', contactPhone: ' +201000000000 ', role: 'manager', note: '  ', termsAccepted: true,
    });
    expect(id).toBe('c9');
    expect(rpc).toHaveBeenCalledWith('request_restaurant_claim', {
      p_restaurant_id: 'r1', p_contact_name: 'Amr', p_contact_phone: '+201000000000',
      p_claimant_role: 'manager', p_note: null, p_terms_version: MERCHANT_TERMS_VERSION,
    });
  });

  it('sends an empty search as null', async () => {
    const { client, rpc } = fakeClient({ data: [], error: null });
    await listClaimableRestaurants(client, '   ');
    expect(rpc).toHaveBeenCalledWith('list_claimable_restaurants', { p_search: null });
  });

  it('returns the latest claim or null, and throws on errors', async () => {
    expect(await loadMyClaim(fakeClient({ data: [], error: null }).client)).toBeNull();
    expect(await loadMyClaim(fakeClient({ data: [claim('pending')], error: null }).client)).toMatchObject({ claim_id: 'c1' });
    await expect(loadMyClaim(fakeClient({ data: null, error: { message: 'AUTH_REQUIRED' } }).client)).rejects.toThrow('AUTH_REQUIRED');
  });
});
