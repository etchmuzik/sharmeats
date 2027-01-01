import { readStoreRoute, storefronts, type Storefront } from '../../lib/ownedStorefronts';
import { catalogPages } from './catalogPages';
import { getSupabase } from './client';
import { availabilitySlots, withAvailability } from './availability';
import { rowToRestaurant, type RestaurantRow } from './mappers';
import type { Cuisine, Restaurant, Review, SponsoredEvent, SponsoredPlacement, SponsoredSlot, VerticalId } from '../types';

/**
 * Exactly the columns rowToRestaurant reads — nothing wider.
 *
 * These four queries used `select('*')`, which made the storefront ask for every
 * column on the table: merchant banking identity (payout_iban / payout_wallet /
 * payout_holder / payout_bank_name / payout_method), the negotiated
 * commission_pct, place_id and the terms-acceptance record. RLS could never have
 * prevented that — restaurants_read (mig 153) is meant to expose every active
 * merchant, so "which rows" is correctly "all of them"; "which columns" is an
 * ACL question, and `*` asked for all of those too.
 *
 * Migration 218 revokes those columns from anon and authenticated. `*` expands
 * to every column in the table, so it fails outright once a single column is
 * ungranted — which is why this list ships FIRST and the migration second. This
 * list works under both the old and new ACL.
 *
 * `vertical_id` is included even though RestaurantRow does not declare it: the
 * mapper reads it through a cast, with a 'food' fallback for older backends.
 */
export const RESTAURANT_COLUMNS =
  'id, slug, name, description, cuisines, cuisine_label, cover_image, logo, logo_url, zone, geo, ' +
  'rating, rating_count, prep_time_low, prep_time_high, delivery_fee_egp, min_order_egp, ' +
  'distance_meters, tourist_safe, is_open, is_open_24h, promo, featured, phone, address, ' +
  'website, merchant_type, vertical_id, accepts_cash';

export const restaurantsRepoSupabase = {
  async sponsored(slot: SponsoredSlot): Promise<SponsoredPlacement | null> {
    const { data, error } = await getSupabase().rpc('active_sponsored_placement', { p_slot: slot });
    if (error) throw error;
    const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
    if (typeof row?.placement_id !== 'string' || !row.placement_id ||
        typeof row.restaurant_id !== 'string' || !row.restaurant_id ||
        !Number.isSafeInteger(row.remaining_seconds) || row.remaining_seconds <= 0) return null;
    return { id: row.placement_id, restaurantId: row.restaurant_id, remainingSeconds: row.remaining_seconds };
  },

  async recordSponsoredEvent(placementId: string, event: SponsoredEvent): Promise<void> {
    const { error } = await getSupabase().rpc('record_sponsored_event', {
      p_placement_id: placementId, p_event: event,
    });
    if (error) throw error;
  },

  async resolveOwnedStore(key: Storefront, addressId: string): Promise<string | null> {
    if (!addressId) return null;
    const { data, error } = await getSupabase().rpc('resolve_owned_storefronts', {
      p_vertical_id: storefronts[key].vertical, p_address_id: addressId,
    });
    if (error) throw error;
    return readStoreRoute(key, data);
  },

  availabilitySlots,
  async list(filter?: { cuisine?: Cuisine; query?: string; verticalId?: VerticalId }): Promise<Restaurant[]> {
    const vertical = filter?.verticalId ?? 'food';
    const data = await catalogPages<RestaurantRow>((start, end) => {
      let q = getSupabase().from('restaurants').select(RESTAURANT_COLUMNS)
        .eq('is_active', true).eq('vertical_id', vertical);
      if (filter?.cuisine) q = q.contains('cuisines', [filter.cuisine]);
      if (filter?.query) q = q.ilike('name', `%${filter.query}%`);
      return q.order('rating', { ascending: false }).order('id').range(start, end).overrideTypes<RestaurantRow[], { merge: false }>();
    });
    return withAvailability(data.map(rowToRestaurant).filter(r => r.verticalId === vertical));
  },

  async listFeatured(): Promise<Restaurant[]> {
    const data = await catalogPages<RestaurantRow>((start, end) => getSupabase()
      .from('restaurants').select(RESTAURANT_COLUMNS)
      .eq('is_active', true).eq('vertical_id', 'food').eq('featured', true)
      .order('rating', { ascending: false }).order('id').range(start, end).overrideTypes<RestaurantRow[], { merge: false }>());
    // The home featured carousel is a food surface; other verticals get their
    // own merchandising when they have the supply to need it.
    return withAvailability(((data ?? []) as unknown as RestaurantRow[])
      .map(rowToRestaurant)
      .filter((r) => r.verticalId === 'food'));
  },

  async get(id: string): Promise<Restaurant | null> {
    const { data, error } = await getSupabase()
      .from('restaurants')
      .select(RESTAURANT_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? (await withAvailability([rowToRestaurant(data as unknown as RestaurantRow)]))[0] : null;
  },

  async getBySlug(slug: string): Promise<Restaurant | null> {
    const { data, error } = await getSupabase()
      .from('restaurants')
      .select(RESTAURANT_COLUMNS)
      .eq('slug', slug)
      .maybeSingle();
    if (error) throw error;
    return data ? (await withAvailability([rowToRestaurant(data as unknown as RestaurantRow)]))[0] : null;
  },

  /**
   * Anonymized public reviews via the get_restaurant_reviews RPC (SECURITY
   * DEFINER — exposes only masked reviewer + ratings, never order details).
   */
  async reviews(restaurantId: string, limit = 20): Promise<Review[]> {
    const { data, error } = await getSupabase().rpc('get_restaurant_reviews', {
      p_restaurant_id: restaurantId,
      p_limit: limit,
    });
    if (error) throw error;
    type Row = {
      rating_food: number;
      rating_delivery: number;
      comment: string | null;
      reviewer: string;
      reviewed_at: string;
    };
    return ((data ?? []) as Row[]).map((r) => ({
      ratingFood: r.rating_food,
      ratingDelivery: r.rating_delivery,
      comment: r.comment ?? undefined,
      reviewer: r.reviewer,
      reviewedAt: new Date(r.reviewed_at).getTime(),
    }));
  },
};
