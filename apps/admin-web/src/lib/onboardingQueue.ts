/**
 * The onboarding queue includes negotiated commission rates. It must be read
 * through migration 220's MFA-gated exact-projection RPC, never directly from
 * `restaurants`: anonymous Supabase sessions have the authenticated database
 * role and therefore cannot be treated as administrator transport authority.
 */
export type OnboardingQueueStatus = 'submitted' | 'rejected';

export interface OnboardingQueueRow {
  id: string;
  name: string;
  zone: string;
  phone: string | null;
  created_at: string;
  onboarding_status: OnboardingQueueStatus;
  onboarding_rejection_reason: string | null;
  commission_pct: number;
}

interface OnboardingQueueResponse {
  data: OnboardingQueueRow[] | null;
  error: unknown | null;
}

export interface OnboardingQueueLoadResult {
  data: OnboardingQueueRow[];
  error: unknown | null;
}

/** The narrow part of SupabaseClient used here, keeping the sensitive RPC explicit. */
export interface OnboardingQueueClient {
  rpc(
    functionName: 'admin_onboarding_queue',
    args: { p_status: OnboardingQueueStatus },
  ): PromiseLike<OnboardingQueueResponse>;
}

export async function loadOnboardingQueue(
  client: OnboardingQueueClient,
  status: OnboardingQueueStatus,
): Promise<OnboardingQueueLoadResult> {
  const { data, error } = await client.rpc('admin_onboarding_queue', { p_status: status });

  // A real RPC failure must remain distinguishable from an empty queue; callers
  // use `error` to show an operator-visible failure instead of a false all-clear.
  return { data: data ?? [], error };
}

/** What partner_onboarding_checklist (migration 312) returns. */
export interface PartnerChecklist {
  terms_accepted: boolean;
  payout_ready: boolean;
  login_ready: boolean;
  docs_approved: number;
  /** Added by migration 329; an older database always needs the papers. */
  docs_required?: boolean;
  priced_items: number;
  visible: boolean;
  /** Added by migration 316; absent on an older database. */
  location_set?: boolean;
  /** The rest comes with migration 333, and only for a grocery or pharmacy. */
  service?: ShopService;
  sample?: boolean;
  /** False until an admin has recorded which papers this service must show. */
  docs_decided?: boolean;
  required_docs?: string[];
  missing_docs?: string[];
  /** Areas where this service has no delivery fee of its own, or not the same as Food's. */
  fee_gaps?: string[];
  unreviewed_products?: number;
  /** Reviewed, and waiting for the owner to mark them available. */
  reviewed_off_sale?: number;
  /** On sale, but a required group has too few choices in stock to order it. */
  options_sold_out?: number;
  /** Only for a pharmacy. */
  signed_off?: boolean;
  /** Migration 337. Food keeps its existing approval requirements. */
  accepts_cash?: boolean;
}

export type ShopService = 'grocery' | 'pharmacy';
export const SERVICE_LABEL: Record<ShopService, string> = { grocery: 'Grocery', pharmacy: 'Pharmacy' };
export const PAPER_LABEL: Record<string, string> = {
  commercial_reg: 'Commercial reg',
  tax_card: 'Tax card',
  food_license: 'Food licence',
  pharmacy_license: 'Pharmacy licence',
  pharmacist_license: 'Pharmacist’s licence',
};
export const areaList = (zones: readonly string[]) => zones.map((zone) => zone.replace(/_/g, ' ')).join(', ');

/** What admin_service_readiness (migration 333) returns for each service. */
export interface ServiceReadiness {
  service: ShopService;
  stage: string;
  /** null while nobody has decided; an empty list means no papers first. */
  required_docs: string[] | null;
  fee_gaps: string[];
  visible_shops: number;
  /** The real shops, whatever their stage. Sample shops are left out. */
  shops: ServiceShop[];
}
export interface ServiceShop { id: string; name: string; status: string; visible: boolean; signed_off: boolean }

export type ProductCategory = 'food_drink' | 'household' | 'personal_care' | 'hygiene';
export const CATEGORY_LABEL: Record<ProductCategory, string> = {
  food_drink: 'Food and drink', household: 'Household', personal_care: 'Personal care', hygiene: 'Hygiene',
};
/** What a product may be reviewed as. The database has the same list and refuses anything else. */
export const PRODUCT_CATEGORIES: Record<ShopService, readonly ProductCategory[]> = {
  grocery: ['food_drink', 'household', 'personal_care', 'hygiene'], pharmacy: ['personal_care', 'hygiene'],
};

/** What admin_shop_products returns. */
export interface ShopProduct {
  id: string; name: string; description: string; image: string; unit: string | null; barcode: string | null; price_egp: number;
  on_sale: boolean; prescription: boolean; options: string[]; category: ProductCategory | null;
  /** Sent back with the review, so a product that changed in the meantime is refused. */
  version: string;
}

/** What admin_launch_checklist returns. It counts people and names nobody. */
export interface LaunchChecklist {
  shop_alerts: { logins: number; with_alerts: number };
  riders: {
    approved: number; with_alerts: number; near_and_free: number;
    /** Among the nearest 20 dispatch candidates, counted by rider, not phone. */
    near_with_alerts?: number;
    /** Of those, how many could take a positive cash amount under the current policy. */
    near_with_cash_room?: number;
  };
  accepts_cash?: boolean;
  licence_document_id?: string | null;
  pickup: { pin: boolean; inside: boolean };
  radius_m: number;
  areas: { area: string; in_reach: boolean; fee: boolean; dispatch: string }[];
  dispatch: { automatic_areas: number; staffed_areas: number; staff: number; automatic_running: boolean };
  todo: string[];
}

/** The launch checklist in plain words. The database decides what is still to do. */
export function launchChecks({ shop_alerts: owners, riders, accepts_cash: cash, pickup, radius_m: radius, areas, dispatch, todo }: LaunchChecklist): { ok: boolean; text: string }[] {
  const open = (...codes: string[]) => codes.some((code) => todo.includes(code));
  const { near_with_alerts: alerted, near_with_cash_room: eligible } = riders;
  const matching = riders.approved > 0 && riders.with_alerts > 0 && riders.near_and_free > 0
    && (alerted ?? 0) > 0 && (eligible ?? 0) > 0
    && !open('RIDER_APPROVED', 'RIDER_ALERTS', 'RIDER_NEAR', 'RIDER_NEAR_ALERTS', 'RIDER_CASH_LIMIT');
  const riderText = alerted == null || eligible == null
    ? 'nearby riders with alerts and cash capacity could not be verified. Update the checklist and check again.'
    : `riders, ${riders.with_alerts} of ${riders.approved} registered for alerts. Nearby and free: ${riders.near_and_free}. With alerts among the nearest ${Math.min(20, riders.near_and_free)}: ${alerted}. Eligible for cash among those: ${eligible}. Dispatch checks the order amount.`;
  const reached = areas.filter((area) => area.in_reach), far = areas.filter((area) => !area.in_reach), free = areas.filter((area) => !area.fee);
  const dispatchText = [
    dispatch.staffed_areas > 0 && `a person offers orders to riders in ${dispatch.staffed_areas} of ${areas.length} areas, and ${dispatch.staff} team ${dispatch.staff === 1 ? 'login' : 'logins'} can do it`,
    dispatch.automatic_areas > 0 && `orders go to riders automatically in ${dispatch.automatic_areas} of ${areas.length} areas, and the automatic offers are ${dispatch.automatic_running ? 'running' : 'stopped'}`,
  ].filter(Boolean).join('; ');
  return [
    { ok: !open('SHOP_ALERTS'), text: `shop alerts, ${owners.with_alerts} of ${owners.logins} shop logins get new orders on a phone` },
    { ok: cash === true && !open('CASH_DISABLED'), text: cash == null ? 'check whether the shop accepts cash on delivery' : 'cash on delivery enabled for this shop' },
    { ok: matching, text: riderText },
    { ok: !open('PICKUP_PIN', 'PICKUP_OUTSIDE'), text: !pickup.pin ? 'pickup, no pin on the map yet' : pickup.inside ? 'pickup, the pin is inside the service area' : 'pickup, the pin is outside the service area' },
    { ok: !open('NO_AREA_IN_REACH'), text: !pickup.pin ? 'addresses, known once the pin is on the map' : `addresses, ${reached.length} of ${areas.length} areas are within ${radius / 1000} km of the shop${far.length ? `. Too far: ${areaList(far.map((area) => area.area))}` : ''}` },
    { ok: !open('AREA_FEES'), text: free.length ? `delivery fees, missing or not the same as Food’s in ${areaList(free.map((area) => area.area))}` : 'delivery fees, the same as Food’s in every area' },
    { ok: !open('DISPATCH_STAFF', 'DISPATCH_AUTOMATIC'), text: `dispatch, ${dispatchText || 'no active areas'}` },
  ];
}

/** Everything approve_restaurant would refuse for, all at once and in plain words. */
export function missingForApproval(checklist: PartnerChecklist): string[] {
  const missing: string[] = [];
  if (!checklist.login_ready) missing.push('an owner or manager login with a confirmed email');
  if (!checklist.terms_accepted) missing.push('accepted partner terms');
  if (!checklist.payout_ready) missing.push('payout details from the owner');
  if (checklist.service && checklist.accepts_cash !== true) {
    missing.push(checklist.accepts_cash === false ? 'cash on delivery enabled for this shop' : 'confirmation that this shop accepts cash on delivery');
  }
  if (!checklist.service) {
    if (checklist.docs_required !== false && checklist.docs_approved < 3) missing.push(`approved documents (${checklist.docs_approved} of 3)`);
  } else if (!checklist.docs_decided) {
    missing.push(`your decision on which papers a ${checklist.service} must show`);
  } else if (checklist.missing_docs?.length) {
    missing.push(`approved papers (${checklist.missing_docs.map((doc) => PAPER_LABEL[doc] ?? doc).join(', ')})`);
  }
  if (checklist.signed_off === false) missing.push('your sign-off of its papers');
  if (checklist.priced_items < 1) missing.push(!checklist.service ? 'at least one available dish with a price'
    : checklist.options_sold_out ? `the required options of ${checklist.options_sold_out === 1 ? 'a product' : `${checklist.options_sold_out} products`} back in stock, by the owner`
      : checklist.reviewed_off_sale ? 'a product you reviewed put back on sale, by the owner on their Menu page'
        : 'at least one product that you have reviewed and the owner has on sale');
  if (checklist.location_set === false) missing.push('the pin on the map');
  if (checklist.fee_gaps?.length) missing.push(`delivery fees that match Food’s for ${areaList(checklist.fee_gaps)}`);
  if (checklist.sample) missing.push('a real shop, because this one is sample data');
  return missing;
}
