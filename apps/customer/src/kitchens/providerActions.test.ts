import { describe, expect, it } from 'vitest';
import type { KitchenBooking } from '../data/kitchens/types';
import { numericInput, providerActions } from './providerActions';

const at = Date.parse('2026-12-01T11:00:00Z');
const request: KitchenBooking = {
  id: 'test-request', provider_id: 'test-provider', provider_name: 'Cook', kind: 'chef', title: 'Dinner', status: 'requested',
  service_at: new Date(at).toISOString(), hours: 3, guests: 4, quantity: null, location: 'Kitchen',
  details: '', total_egp: null, quote_details: null,
};

describe('provider actions', () => {
  it('offers a single quote before the requested time and preserves that quoted price', () => {
    expect(providerActions(request, at - 1).sendQuote).toBe(true);
    expect(providerActions({ ...request, status: 'quoted' }, at - 1)).toMatchObject({ sendQuote: false, decline: true });
    expect(providerActions(request, at)).toMatchObject({ sendQuote: false, status: 'cancelled', decline: false });
  });
  it('finishes an in-home booking after the entire booked duration', () => {
    const confirmed = { ...request, status: 'confirmed' as const };
    expect(providerActions(confirmed, at - 1).cancel).toBe(true);
    expect(providerActions(confirmed, at)).toMatchObject({ cancel: false, complete: false });
    expect(providerActions(confirmed, at + 3 * 3600000).complete).toBe(true);
  });
  it('confirms portions only before handoff and completes a confirmed meal from handoff time', () => {
    const meal = { ...request, kind: 'meal' as const, hours: null };
    expect(providerActions(meal, at - 1)).toMatchObject({ confirmMeal: true, sendQuote: false });
    expect(providerActions(meal, at).confirmMeal).toBe(false);
    expect(providerActions({ ...meal, status: 'confirmed' }, at).complete).toBe(true);
  });
  it('accepts Arabic or western decimal inputs and rejects silently rounded prices', () => {
    expect(numericInput('٢٣٫٥٠')).toBe(23.5);
    expect(numericInput('23,50')).toBe(23.5);
    for (const invalid of ['23.567', '2e3', '1,234.50', '-10', '']) expect(numericInput(invalid)).toBeNaN();
  });
});
