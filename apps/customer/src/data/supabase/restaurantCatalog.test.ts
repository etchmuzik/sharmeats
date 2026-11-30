import { describe, expect, it, vi } from 'vitest';
import { getSupabase } from './client';
import { restaurantsRepoSupabase } from './restaurants';

vi.mock('./client', () => ({ getSupabase: vi.fn() }));

describe('public restaurant catalog', () => {
  it('requests the July storefront fields for lists and detail lookups', async () => {
    const row = {
      id: 'fixture-venue', slug: 'fixture', name: 'Fixture restaurant', cuisines: ['egyptian'],
      cuisine_label: 'Egyptian', cover_image: 'cover.jpg', logo: null, zone: 'naama',
      rating: 4.5, rating_count: 12, prep_time_low: 15, prep_time_high: 25,
      delivery_fee_egp: 10, min_order_egp: 80, distance_meters: 400, tourist_safe: true,
      is_open: true, is_open_24h: false, promo: null, featured: true,
      description: 'Fixture menu', phone: null, address: null, website: null,
    };
    const list = { data: [row], error: null };
    const query = {
      ...list,
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue(list),
      maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }),
    };
    const select = vi.fn((_columns: string) => query);
    const from = vi.fn(() => ({ select }));
    vi.mocked(getSupabase).mockReturnValue({ from } as unknown as ReturnType<typeof getSupabase>);

    const [catalog, featured, byId, bySlug] = await Promise.all([
      restaurantsRepoSupabase.list(), restaurantsRepoSupabase.listFeatured(),
      restaurantsRepoSupabase.get(row.id), restaurantsRepoSupabase.getBySlug(row.slug),
    ]);

    expect(catalog[0]).toEqual(featured[0]);
    expect(byId).toEqual(bySlug);
    expect(byId).toMatchObject({ id: row.id, cuisineLabel: row.cuisine_label, ratingCount: row.rating_count });
    expect(from.mock.calls).toEqual(Array(4).fill(['restaurants']));
    expect(select).toHaveBeenCalledTimes(4);
    for (const [projection] of select.mock.calls) {
      expect(projection.split(',').sort()).toEqual(Object.keys(row).sort());
    }
  });
});
