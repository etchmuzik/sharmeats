import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveOnboardingPhase, type StaffOnboardingRow } from './onboarding';
import type { MerchantContext } from './types';

type Membership = StaffOnboardingRow & {
  staff_role: string;
  restaurants: { is_open: boolean; is_active?: boolean };
};

export async function loadBrands(client: SupabaseClient, profileId: string) {
  const { data, error } = await client.from('merchant_staff')
    .select('restaurant_id, staff_role, restaurants(name, is_open, is_active, onboarding_status, onboarding_rejection_reason)')
    .eq('profile_id', profileId)
    .order('restaurant_id', { ascending: true });
  if (error || !Array.isArray(data)) throw error ?? new Error('Missing restaurant memberships');
  return resolveBrands(data as unknown as Membership[]);
}

export function resolveBrands(rows: Membership[]) {
  const brands: MerchantContext[] = [];
  for (const row of rows) {
    if (!row.restaurants) throw new Error('Missing restaurant');
    if (resolveOnboardingPhase(row) !== 'active') continue;
    brands.push({
      restaurantId: row.restaurant_id, restaurantName: row.restaurants.name,
      staffRole: row.staff_role, isOpen: row.restaurants.is_open, isActive: row.restaurants.is_active,
    });
  }
  return { brands, first: rows[0] };
}
