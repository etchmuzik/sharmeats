import type { OnboardingQueueRow, ShopService } from './onboardingQueue';

export const SITE_TYPES = {
  warehouse: 'Sharm Eats warehouse',
  partner: 'Partner-operated pickup site',
};

/** Admin-only projection from admin_store_pickups. Never identify a site by display name. */
export interface StorePickup {
  restaurant_id: string;
  slug: string;
  name: string;
  vertical_id: ShopService;
  zone: string;
  onboarding_status: string;
  is_active: boolean;
  is_open: boolean;
  registered: boolean;
  registration_current: boolean;
  site_type: keyof typeof SITE_TYPES | null;
  operator_profile_id: string | null;
  proof_reference: string | null;
  address: string | null;
  phone: string | null;
  lat: number | null;
  lng: number | null;
}

export function siteLabel(site: StorePickup) {
  const zone = site.zone.replace(/_/g, ' ').replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  return site.name + ' · ' + zone;
}

export function canRegister(site: StorePickup) {
  return site.registered === false && site.onboarding_status === 'draft'
    && site.is_active === false && site.is_open === false;
}

/** If the private list failed, avoid presenting same-name branches as interchangeable shops. */
export function needsSiteLookup(name: string) {
  return /^Sharm Eats (Groceries|Grocery|Mart|Market|Pharmacy)$/i.test(name.trim());
}

export function pickupIssue(site: StorePickup | undefined, row: OnboardingQueueRow & { service: ShopService | null }, lookupFailed: boolean) {
  if (!site) return lookupFailed && needsSiteLookup(row.name) ? 'Could not verify this pickup site. Reload before approving.' : null;
  if (!site.registered) return 'The pickup site has not been registered.';
  if (!site.registration_current || site.zone !== row.zone || site.vertical_id !== row.service) {
    return 'The pickup details no longer match the registration. Verify them before approval.';
  }
  if (site.onboarding_status !== row.onboarding_status || site.is_active !== false || site.is_open !== false) {
    return 'Verify that the pickup is inactive, closed and still in this queue before approving.';
  }
  return null;
}
