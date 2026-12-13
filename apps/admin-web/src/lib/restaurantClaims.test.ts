import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decideErrorCopy, googleMapsLink, loadRestaurantClaims, samePhone } from './restaurantClaims';

describe('googleMapsLink', () => {
  it('builds a Maps link only from a Google place id', () => {
    expect(googleMapsLink('Fish Mart', 'ChIJq7y6Pis7UxQRDus0NlrzrqM')).toBe(
      'https://www.google.com/maps/search/?api=1&query=Fish%20Mart&query_place_id=ChIJq7y6Pis7UxQRDus0NlrzrqM',
    );
    expect(googleMapsLink('Old import', 'https://www.tripadvisor.com/x')).toBeNull();
    expect(googleMapsLink('None', null)).toBeNull();
  });
});

describe('samePhone', () => {
  it('compares Egyptian numbers whatever the formatting', () => {
    expect(samePhone('+20 10 0000 3173', '01000003173')).toBe(true);
    expect(samePhone('+201000003173', '+201000003174')).toBe(false);
    expect(samePhone('', '')).toBe(false);
    expect(samePhone('+201000003173', null)).toBe(false);
  });
});

describe('decideErrorCopy', () => {
  it('explains the refusals an admin can hit', () => {
    expect(decideErrorCopy('ALREADY_CLAIMED')).toMatch(/already has an owner/);
    expect(decideErrorCopy('MFA_REQUIRED: this action needs a second factor')).toMatch(/authenticator/);
    expect(decideErrorCopy('boom')).toBe('Could not update this claim. Please try again.');
  });
});

describe('loadRestaurantClaims', () => {
  it('asks for one status and throws on errors', async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: [{ claim_id: 'c1' }], error: null })
      .mockResolvedValueOnce({ data: null, error: new Error('NOT_AUTHORIZED') });
    const client = { rpc } as unknown as SupabaseClient;
    expect(await loadRestaurantClaims(client, 'pending')).toEqual([{ claim_id: 'c1' }]);
    expect(rpc).toHaveBeenCalledWith('admin_list_restaurant_claims', { p_status: 'pending' });
    await expect(loadRestaurantClaims(client, 'approved')).rejects.toThrow('NOT_AUTHORIZED');
  });
});
