import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveOnboardingPhase, type StaffOnboardingRow } from './onboarding';
import type { MerchantContext } from './types';

type Membership = StaffOnboardingRow & {
  staff_role: string;
  restaurants: { is_open: boolean; is_active?: boolean };
};

export type Application = Membership & { phase: 'submitted' | 'rejected' };

export async function loadBrands(client: SupabaseClient, profileId: string) {
  const { data, error } = await client.from('merchant_staff')
    .select('restaurant_id, staff_role, restaurants(name, zone, merchant_type, vertical_id, is_open, is_active, onboarding_status, onboarding_rejection_reason)')
    .eq('profile_id', profileId)
    .order('restaurant_id', { ascending: true });
  if (error || !Array.isArray(data)) throw error ?? new Error('Missing restaurant memberships');
  return resolveBrands(data as unknown as Membership[]);
}

export function branchLabel({ name, zone }: StaffOnboardingRow['restaurants']) {
  return zone ? name + ' · ' + zone.replace(/_/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase()) : name;
}

export function resolveBrands(rows: Membership[]) {
  const brands: MerchantContext[] = [];
  const applications: Application[] = [];
  for (const row of rows) {
    if (!row.restaurants) throw new Error('Missing restaurant');
    const phase = resolveOnboardingPhase(row);
    if (phase === 'submitted' || phase === 'rejected') {
      applications.push({ ...row, phase });
      continue;
    }
    brands.push({
      restaurantId: row.restaurant_id, restaurantName: branchLabel(row.restaurants),
      staffRole: row.staff_role, isOpen: row.restaurants.is_open, isActive: row.restaurants.is_active,
    });
  }
  return { brands, applications };
}

// A default is safe only on an unscoped visit. Never open another branch's
// editor or order controls when a supplied ID is empty, stale or unauthorized.
export function branchTarget({ brands, applications }: ReturnType<typeof resolveBrands>, requested: string | null) {
  const brand = requested === null ? brands[0] : brands.find(row => row.restaurantId === requested);
  if (brand) return { state: 'ready', brand } as const;
  const application = requested === null ? applications[0] : applications.find(row => row.restaurant_id === requested);
  if (application) return { state: 'pending', application } as const;
  return requested === null ? { state: 'none' } as const : { state: 'missing' } as const;
}
