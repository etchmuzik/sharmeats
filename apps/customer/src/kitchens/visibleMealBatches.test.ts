import { describe, expect, it } from 'vitest';
import { visibleMealBatches } from './visibleMealBatches';
import type { KitchenProvider, MealBatch } from '../data/kitchens/types';

const cook: KitchenProvider = { id: 'c', name: 'Cook', area: 'Hadaba', bio: '', offers_meals: true, offers_chef: false, status: 'approved' };
const batch: MealBatch = { id: 'b', provider_id: 'c', title: 'Lunch', description: '', allergens: '', price_egp: 100,
  portions_left: 4, max_per_customer: 2, customer_remaining: 2, closed: false, cutoff_at: '2026-12-12T08:00:00Z', ready_at: '2026-12-12T10:00:00Z' };
const now = Date.parse('2026-12-12T07:30:00Z');

describe('orderable Home Meals batches', () => {
  it('puts the earliest orderable batch first and excludes unavailable batches', () => {
    const early = { ...batch, id: 'early', ready_at: '2026-12-12T09:30:00Z' };
    const closed = { ...batch, id: 'closed', closed: true };
    const sold = { ...batch, id: 'sold', portions_left: 0 };
    const expired = { ...batch, id: 'expired', cutoff_at: new Date(now).toISOString() };
    const invalid = { ...batch, id: 'invalid', ready_at: 'bad' };
    const impossible = { ...batch, id: 'impossible', ready_at: batch.cutoff_at };
    const unapproved = { ...batch, id: 'unapproved', provider_id: 'p' };
    const list = visibleMealBatches([cook, { ...cook, id: 'p', status: 'pending' }],
      [batch, closed, sold, expired, invalid, impossible, unapproved, early], now);
    expect(list.map(({batch}) => batch.id)).toEqual(['early', 'b']);
  });
});
